import { create } from 'zustand';
import {
  Aspect,
  CATEGORY_COLORS,
  Clip,
  DEFAULT_IMAGE_CLIP,
  DEFAULT_TEXT_STYLE,
  MediaClip,
  MediaItem,
  MIN_CLIP,
  OVERLAY_FRAME,
  OVERLAY_TRANSFORM,
  Project,
  RushInfo,
  ShapeClip,
  ShapeKind,
  TextClip,
  TextStyle,
  clipDuration,
  defaultProject,
  defaultShape,
  emptyRush,
  isActive,
  mainClips,
  mainTrack,
  mediaTime,
  migrateProject,
  normalize,
  projectDuration,
  resolveOverlap,
  uid,
} from './types';

export interface AddClipOptions {
  index?: number; // place sur la piste principale
  trackId?: string;
  start?: number; // instant sur une piste libre
  in?: number;
  out?: number;
  /** ne change pas la sélection (actions de Claude) */
  silent?: boolean;
}

interface EditorState {
  project: Project;
  media: MediaItem[];
  playhead: number;
  playing: boolean;
  selectedClipId: string | null;
  /** rush ouvert dans la visionneuse */
  selectedMediaId: string | null;
  zoom: number; // pixels par seconde
  snapping: boolean;
  past: Project[];
  future: Project[];

  addMedia: (m: MediaItem) => void;
  removeMedia: (id: string) => void;
  /**
   * Ajoute un média : vidéo/image → piste principale (à l'index donné) ou incrustation,
   * audio → piste audio à l'instant donné. Renvoie l'id du clip créé.
   */
  addMediaClip: (mediaId: string, opts?: AddClipOptions) => string | null;
  addText: (opts?: { text?: string; start?: number; duration?: number; trackId?: string; style?: Partial<TextStyle>; silent?: boolean }) => string | null;
  addShape: (kind: ShapeKind, opts?: { start?: number; duration?: number; trackId?: string; patch?: Partial<ShapeClip>; silent?: boolean }) => string | null;
  /**
   * Modifie un clip. `key` regroupe les modifications rapprochées en une seule étape d'annulation
   * (glisser, curseurs…).
   */
  updateClip: (id: string, patch: Partial<MediaClip> | Partial<TextClip> | Partial<ShapeClip>, key?: string) => void;
  /** Modification libre et annulable du projet (utilisée par les outils de Claude). */
  edit: (fn: (p: Project) => Project, key?: string) => void;
  updateRush: (mediaId: string, patch: Partial<RushInfo>, key?: string) => void;
  addCategory: (name: string, color?: string) => string;
  renameCategory: (id: string, name: string) => void;
  removeCategory: (id: string) => void;
  moveMainClip: (id: string, toIndex: number) => void;
  /** Coupe à la tête de lecture, ou le clip donné à l'instant donné. Renvoie l'id de la 2e moitié. */
  split: (clipId?: string, at?: number) => string | null;
  deleteClip: (id: string) => void;
  setTrackMuted: (trackId: string, muted: boolean) => void;
  setAspect: (a: Aspect) => void;
  undo: () => void;
  redo: () => void;
  loadProject: (p: Project, media: MediaItem[]) => void;
  newProject: () => void;

  seek: (t: number) => void;
  setPlaying: (p: boolean) => void;
  select: (id: string | null) => void;
  selectMedia: (id: string | null) => void;
  setZoom: (z: number) => void;
  setSnapping: (s: boolean) => void;
}

const HISTORY_LIMIT = 200;
const COALESCE_MS = 1500;
let lastKey: string | null = null;
let lastTime = 0;

export const useEditor = create<EditorState>((set, get) => {
  /** Applique une modification annulable au projet. */
  const commit = (fn: (p: Project) => Project, key?: string, extra?: Partial<EditorState>) => {
    const now = performance.now();
    const coalesce = !!key && key === lastKey && now - lastTime < COALESCE_MS;
    lastKey = key ?? null;
    lastTime = now;
    set((s) => {
      const project = normalize(fn(s.project));
      const total = projectDuration(project);
      return {
        project,
        past: coalesce ? s.past : [...s.past, s.project].slice(-HISTORY_LIMIT),
        future: [],
        playhead: Math.min(s.playhead, total),
        ...extra,
      };
    });
  };

  const restore = (project: Project) => {
    lastKey = null;
    set((s) => ({
      project,
      playhead: Math.min(s.playhead, projectDuration(project)),
      selectedClipId: project.clips.some((c) => c.id === s.selectedClipId) ? s.selectedClipId : null,
    }));
  };

  return {
    project: defaultProject(),
    media: [],
    playhead: 0,
    playing: false,
    selectedClipId: null,
    selectedMediaId: null,
    zoom: 60,
    snapping: true,
    past: [],
    future: [],

    addMedia: (m) => set((s) => ({ media: [...s.media, m] })),
    removeMedia: (id) => {
      if (get().project.clips.some((c) => c.type === 'media' && c.mediaId === id)) return;
      const m = get().media.find((x) => x.id === id);
      if (m) {
        URL.revokeObjectURL(m.url);
        if (m.thumb) URL.revokeObjectURL(m.thumb);
      }
      set((s) => ({ media: s.media.filter((x) => x.id !== id), selectedMediaId: s.selectedMediaId === id ? null : s.selectedMediaId }));
    },

    addMediaClip: (mediaId, opts = {}) => {
      const { media, project, playhead } = get();
      const m = media.find((x) => x.id === mediaId);
      if (!m) return null;
      const rush = project.rushes[mediaId];
      let cin = opts.in ?? (m.kind === 'image' ? 0 : rush?.markIn ?? 0);
      let cout = opts.out ?? (m.kind === 'image' ? DEFAULT_IMAGE_CLIP : rush?.markOut ?? m.duration);
      cin = Math.max(0, Math.min(cin, m.duration - MIN_CLIP));
      cout = Math.min(m.duration, Math.max(cout, cin + MIN_CLIP));
      const base: Omit<MediaClip, 'trackId' | 'start'> = {
        id: uid(),
        type: 'media',
        mediaId,
        in: cin,
        out: cout,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
      };
      const extra = opts.silent ? undefined : { selectedClipId: base.id, selectedMediaId: null };
      const target = opts.trackId ? project.tracks.find((t) => t.id === opts.trackId) : undefined;
      const visual = m.kind !== 'audio';

      if (visual && (!target || target.main)) {
        const main = mainTrack(project);
        const list = mainClips(project);
        const index = Math.max(0, Math.min(opts.index ?? list.length, list.length));
        const clip: MediaClip = { ...base, trackId: main.id, start: 0 };
        commit(
          (p) => {
            // insérer à la bonne place parmi les clips de la piste principale
            const before = list[index];
            const clips = [...p.clips];
            const at = before ? clips.findIndex((c) => c.id === before.id) : clips.length;
            clips.splice(at, 0, clip);
            return { ...p, clips };
          },
          undefined,
          extra,
        );
        return clip.id;
      }

      if (visual && target?.kind === 'overlay') {
        const dur = cout - cin;
        const start = resolveOverlap(project, '', target.id, opts.start ?? playhead, dur);
        if (start === null) return null;
        const clip: MediaClip = { ...base, trackId: target.id, start, transform: { ...OVERLAY_TRANSFORM }, frame: m.kind === 'video' ? { ...OVERLAY_FRAME } : undefined };
        commit((p) => ({ ...p, clips: [...p.clips, clip] }), undefined, extra);
        return clip.id;
      }

      if (!m.hasAudio) return null;
      const track = target?.kind === 'audio' ? target : project.tracks.find((t) => t.kind === 'audio')!;
      const dur = cout - cin;
      const start = resolveOverlap(project, '', track.id, opts.start ?? playhead, dur);
      if (start === null) return null;
      const clip: MediaClip = { ...base, trackId: track.id, start };
      commit((p) => ({ ...p, clips: [...p.clips, clip] }), undefined, extra);
      return clip.id;
    },

    addText: (opts = {}) => {
      const { project, playhead } = get();
      const dur = Math.max(MIN_CLIP, opts.duration ?? 3);
      const at = opts.start ?? playhead;
      const make = (trackId: string, start: number): TextClip => ({
        id: uid(),
        type: 'text',
        trackId,
        start,
        duration: dur,
        text: opts.text ?? 'Ton texte',
        style: { ...DEFAULT_TEXT_STYLE, ...opts.style },
      });
      const candidates = project.tracks.filter((t) => t.kind === 'text' && (!opts.trackId || t.id === opts.trackId));
      let clip: TextClip | null = null;
      for (const track of candidates) {
        const start = resolveOverlap(project, '', track.id, at, dur);
        if (start !== null && Math.abs(start - at) < 0.01) {
          clip = make(track.id, start);
          break;
        }
      }
      if (!clip) {
        // pas de place à cet instant : au plus près sur la première piste texte
        const track = candidates[0];
        const start = track ? resolveOverlap(project, '', track.id, at, dur) : null;
        if (start === null) return null;
        clip = make(track.id, start);
      }
      const c = clip;
      commit((p) => ({ ...p, clips: [...p.clips, c] }), undefined, opts.silent ? undefined : { selectedClipId: c.id, selectedMediaId: null });
      return c.id;
    },

    addShape: (kind, opts = {}) => {
      const { project, playhead } = get();
      const def = { ...defaultShape(kind), ...opts.patch };
      const dur = Math.max(MIN_CLIP, opts.duration ?? def.duration);
      const at = opts.start ?? playhead;
      const tracks = project.tracks.filter((t) => t.kind === 'overlay' && (!opts.trackId || t.id === opts.trackId));
      for (const exact of [true, false]) {
        for (const track of tracks) {
          const start = resolveOverlap(project, '', track.id, at, dur);
          if (start === null || (exact && Math.abs(start - at) > 0.01)) continue;
          const clip: ShapeClip = { ...def, type: 'shape', shape: kind, duration: dur, id: uid(), trackId: track.id, start };
          commit((p) => ({ ...p, clips: [...p.clips, clip] }), undefined, opts.silent ? undefined : { selectedClipId: clip.id, selectedMediaId: null });
          return clip.id;
        }
      }
      return null;
    },

    updateClip: (id, patch, key) =>
      commit((p) => ({
        ...p,
        clips: p.clips.map((c) => (c.id === id ? ({ ...c, ...patch } as Clip) : c)),
      }), key),

    edit: (fn, key) => commit(fn, key),

    updateRush: (mediaId, patch, key) =>
      commit((p) => ({ ...p, rushes: { ...p.rushes, [mediaId]: { ...(p.rushes[mediaId] ?? emptyRush()), ...patch } } }), key),

    addCategory: (name, color) => {
      const { categories } = get().project;
      const id = uid();
      const col = color ?? CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length];
      commit((p) => ({ ...p, categories: [...p.categories, { id, name: name.trim() || 'Catégorie', color: col }] }));
      return id;
    },

    renameCategory: (id, name) =>
      commit((p) => ({ ...p, categories: p.categories.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name } : c)) })),

    removeCategory: (id) =>
      commit((p) => ({
        ...p,
        categories: p.categories.filter((c) => c.id !== id),
        rushes: Object.fromEntries(Object.entries(p.rushes).map(([k, r]) => [k, r.category === id ? { ...r, category: null } : r])),
      })),

    moveMainClip: (id, toIndex) => {
      const list = mainClips(get().project);
      const from = list.findIndex((c) => c.id === id);
      if (from < 0) return;
      const target = toIndex > from ? toIndex - 1 : toIndex;
      if (target === from) return;
      commit((p) => {
        const order = [...list];
        const [moved] = order.splice(from, 1);
        order.splice(target, 0, moved);
        const others = p.clips.filter((c) => !list.some((x) => x.id === c.id));
        return { ...p, clips: [...order, ...others] };
      });
    },

    split: (clipId, at) => {
      const { project, playhead, selectedClipId } = get();
      const t = at ?? playhead;
      let target: Clip | undefined;
      if (clipId) target = project.clips.find((c) => c.id === clipId);
      else {
        const sel = project.clips.find((c) => c.id === selectedClipId);
        const main = mainClips(project).filter((c) => isActive(c, t));
        target = sel && isActive(sel, t) ? sel : main[main.length - 1];
      }
      if (!target || !isActive(target, t)) return null;
      const local = t - target.start;
      if (local < MIN_CLIP || clipDuration(target) - local < MIN_CLIP) return null;
      let left: Clip, right: Clip;
      if (target.type === 'media') {
        const cut = mediaTime(target, local);
        left = { ...target, out: cut, fadeOut: 0 };
        right = { ...target, id: uid(), in: cut, start: t, fadeIn: 0, transition: undefined };
      } else {
        left = { ...target, duration: local };
        right = { ...target, id: uid(), start: t, duration: target.duration - local };
      }
      const tid = target.id;
      commit(
        (p) => {
          const clips = [...p.clips];
          const i = clips.findIndex((c) => c.id === tid);
          clips.splice(i, 1, left, right);
          return { ...p, clips };
        },
        undefined,
        clipId ? undefined : { selectedClipId: right.id },
      );
      return right.id;
    },

    deleteClip: (id) =>
      commit(
        (p) => ({ ...p, clips: p.clips.filter((c) => c.id !== id) }),
        undefined,
        { selectedClipId: get().selectedClipId === id ? null : get().selectedClipId },
      ),

    setTrackMuted: (trackId, muted) =>
      commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, muted } : t)) })),

    setAspect: (aspect) => {
      if (aspect !== get().project.aspect) commit((p) => ({ ...p, aspect }));
    },

    undo: () => {
      const { past, project } = get();
      if (!past.length) return;
      set((s) => ({ past: s.past.slice(0, -1), future: [project, ...s.future] }));
      restore(past[past.length - 1]);
    },

    redo: () => {
      const { future, project } = get();
      if (!future.length) return;
      set((s) => ({ future: s.future.slice(1), past: [...s.past, project] }));
      restore(future[0]);
    },

    loadProject: (project, media) =>
      set({ project: normalize(migrateProject(project)), media, past: [], future: [], playhead: 0, playing: false, selectedClipId: null, selectedMediaId: null }),

    newProject: () => {
      get().media.forEach((m) => {
        URL.revokeObjectURL(m.url);
        if (m.thumb) URL.revokeObjectURL(m.thumb);
      });
      set({ project: defaultProject(), media: [], past: [], future: [], playhead: 0, playing: false, selectedClipId: null, selectedMediaId: null });
    },

    seek: (t) => set((s) => ({ playhead: Math.max(0, Math.min(t, projectDuration(s.project))) })),
    setPlaying: (playing) => {
      const { project, playhead } = get();
      const total = projectDuration(project);
      if (playing && total === 0) return;
      if (playing && playhead >= total - 0.01) set({ playhead: 0 });
      set({ playing });
    },
    select: (selectedClipId) => set(selectedClipId ? { selectedClipId, selectedMediaId: null } : { selectedClipId }),
    selectMedia: (selectedMediaId) => set(selectedMediaId ? { selectedMediaId, selectedClipId: null } : { selectedMediaId }),
    setZoom: (zoom) => set({ zoom: Math.max(8, Math.min(400, zoom)) }),
    setSnapping: (snapping) => set({ snapping }),
  };
});
