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
  TrackKind,
  clipDuration,
  nextTrackName,
  defaultProject,
  defaultShape,
  emptyRush,
  clipEnd,
  isActive,
  mainClips,
  mainTrack,
  mediaTime,
  migrateProject,
  normalize,
  projectDuration,
  resolveOverlap,
  sortTracks,
  uid,
  speedOf,
} from './types';
import { speechRanges } from './audiofx';
import { applyEffect as applyEffectTo, effectById } from './effects';
import { Look, applyLook, collectClips, lookOf, pasteClips, selectionEnd } from './clipboard';

export interface AddClipOptions {
  index?: number; // place sur la piste principale
  trackId?: string;
  start?: number; // instant sur une piste libre
  /** sur la première piste d'incrustation qui a de la place */
  overlay?: boolean;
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
  /** Met le son d'une vidéo sur une piste son (calé sur la vidéo). Renvoie l'id du clip son. */
  detachAudio: (clipId: string) => string | null;
  /** Remet le son détaché dans sa vidéo (le clip son est supprimé). */
  reattachAudio: (clipId: string) => void;
  /** Coupe à la tête de lecture, ou le clip donné à l'instant donné. Renvoie l'id de la 2e moitié. */
  split: (clipId?: string, at?: number) => string | null;
  deleteClip: (id: string) => void;
  /** Retire les silences d'un clip (il est découpé en morceaux recollés). Renvoie le temps gagné, ou null. */
  removeSilences: (clipId: string) => number | null;
  /** Allonge ou raccourcit une musique pour qu'elle finisse avec la vidéo (en boucle si besoin). */
  fitMusic: (clipId: string) => boolean;
  setTrackMuted: (trackId: string, muted: boolean) => void;
  /** Ajoute une piste (en haut de son groupe ; en bas pour le son). Renvoie son id. */
  addTrack: (kind: Exclude<TrackKind, 'video'>) => string;
  /** Supprime une piste et ses clips (jamais la vidéo principale, ni la dernière piste d'un genre). */
  removeTrack: (trackId: string) => void;
  renameTrack: (trackId: string, name: string) => void;
  /** Monte (-1) ou descend (+1) une piste dans son groupe. */
  moveTrack: (trackId: string, dir: -1 | 1) => void;
  setAspect: (a: Aspect) => void;
  undo: () => void;
  redo: () => void;
  loadProject: (p: Project, media: MediaItem[]) => void;

  seek: (t: number) => void;
  setPlaying: (p: boolean) => void;
  /** `toggle` : ajoute ou retire le clip de la sélection (Maj/Ctrl + clic). */
  select: (id: string | null, mode?: 'toggle') => void;
  /** Tous les clips sélectionnés (le clip principal `selectedClipId` en fait partie). */
  selectedIds: string[];
  selectAll: () => void;
  /** Supprime plusieurs clips d'un coup (et le son détaché des vidéos supprimées). */
  deleteClips: (ids: string[]) => void;
  clipboard: Clip[] | null;
  copySelection: () => number;
  cutSelection: () => number;
  /** Colle à la tête de lecture (ou à l'instant donné). Renvoie le nombre de clips collés. */
  paste: (at?: number) => number;
  duplicateSelection: () => number;
  /** Applique un effet de la bibliothèque aux clips donnés (par défaut la sélection). Renvoie le nombre de clips touchés. */
  applyEffect: (effectId: string, ids?: string[]) => number;
  /** Aperçu d'un effet survolé, sans l'enregistrer (null pour revenir au projet). */
  previewEffect: (effectId: string | null, ids?: string[]) => void;
  /** Projet réel pendant l'aperçu d'un effet. */
  previewBase: Project | null;
  look: Look | null;
  copyLook: () => boolean;
  /** Applique les effets copiés à la sélection. Renvoie le nombre de clips modifiés. */
  pasteLook: () => number;
  selectMedia: (id: string | null) => void;
  setZoom: (z: number) => void;
  setSnapping: (s: boolean) => void;
}

const HISTORY_LIMIT = 200;
const COALESCE_MS = 1500;
let lastKey: string | null = null;
let lastTime = 0;

export const useEditor = create<EditorState>((set, get) => {
  /** La sélection, sans les clips qui n'existent plus. */
  const currentSelection = () => {
    const { selectedIds, selectedClipId, project } = get();
    const ids = selectedIds.includes(selectedClipId ?? '') || !selectedClipId ? selectedIds : [...selectedIds, selectedClipId];
    return ids.filter((id) => project.clips.some((c) => c.id === id));
  };

  /** Applique une modification annulable au projet. */
  const commit = (fn: (p: Project) => Project, key?: string, extra?: Partial<EditorState>) => {
    const base = get().previewBase;
    if (base) set({ project: base, previewBase: null });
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

      if (visual && opts.overlay && !target) {
        // première piste d'incrustation libre à cet instant, sinon la plus proche
        const at = opts.start ?? playhead;
        const overlays = project.tracks.filter((t) => t.kind === 'overlay');
        const free = overlays.find((t) => resolveOverlap(project, '', t.id, at, cout - cin) === at) ?? overlays[0];
        if (!free) return null;
        return get().addMediaClip(mediaId, { ...opts, overlay: false, trackId: free.id });
      }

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
        clips: p.clips.map((c) => {
          if (c.id !== id) return c;
          const next = { ...c, ...patch } as Clip;
          // un son détaché qu'on déplace garde son lien : on change seulement son décalage
          if (next.type === 'media' && next.linkedTo && 'start' in patch) {
            const v = p.clips.find((x) => x.id === next.linkedTo);
            if (v) next.linkOffset = next.start - v.start;
          }
          return next;
        }),
      }), key),

    detachAudio: (clipId) => {
      const { project, media } = get();
      const v = project.clips.find((c): c is MediaClip => c.id === clipId && c.type === 'media');
      const m = v && media.find((x) => x.id === v.mediaId);
      if (!v || !m?.hasAudio || m.kind !== 'video' || v.audioDetached) return null;
      const dur = clipDuration(v);
      const audioTracks = project.tracks.filter((t) => t.kind === 'audio');
      let track = audioTracks.find((t) => resolveOverlap(project, '', t.id, v.start, dur) === v.start);
      const id = uid();
      commit(
        (p) => {
          let tracks = p.tracks;
          if (!track) {
            track = { id: uid(), kind: 'audio', name: nextTrackName(p.tracks, 'audio'), muted: false };
            tracks = sortTracks([...p.tracks, track]);
          }
          const a: MediaClip = {
            id,
            type: 'media',
            mediaId: v.mediaId,
            trackId: track.id,
            start: v.start,
            in: v.in,
            out: v.out,
            speed: v.speed,
            volume: v.volume,
            fadeIn: v.fadeIn,
            fadeOut: v.fadeOut,
            linkedTo: v.id,
            linkOffset: 0,
          };
          return { ...p, tracks, clips: [...p.clips.map((c) => (c.id === v.id ? { ...v, audioDetached: true } : c)), a] };
        },
        undefined,
        { selectedClipId: id, selectedMediaId: null },
      );
      return id;
    },

    reattachAudio: (clipId) => {
      const { project } = get();
      const c = project.clips.find((x): x is MediaClip => x.id === clipId && x.type === 'media');
      if (!c) return;
      // depuis la vidéo ou depuis le son détaché
      const videoId = c.linkedTo ?? c.id;
      const audioIds = new Set(project.clips.filter((x) => x.type === 'media' && x.linkedTo === videoId).map((x) => x.id));
      commit(
        (p) => ({
          ...p,
          clips: p.clips
            .filter((x) => !audioIds.has(x.id))
            .map((x) => (x.id === videoId && x.type === 'media' ? { ...x, audioDetached: undefined } : x)),
        }),
        undefined,
        { selectedClipId: videoId },
      );
    },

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
      // le son détaché de cette vidéo est coupé au même endroit ; sa 2e moitié suit la 2e moitié de la vidéo
      const linked = project.clips.find((c): c is MediaClip => c.type === 'media' && c.linkedTo === tid && isActive(c, t) && t - c.start >= MIN_CLIP && clipEnd(c) - t >= MIN_CLIP);
      let aLeft: MediaClip | null = null;
      let aRight: MediaClip | null = null;
      if (linked) {
        const cut = mediaTime(linked, t - linked.start);
        aLeft = { ...linked, out: cut, fadeOut: 0 };
        aRight = { ...linked, id: uid(), in: cut, start: t, fadeIn: 0, linkedTo: right.id, linkOffset: 0 };
      }
      commit(
        (p) => {
          const clips = [...p.clips];
          const i = clips.findIndex((c) => c.id === tid);
          clips.splice(i, 1, left, right);
          if (linked && aLeft && aRight) {
            const j = clips.findIndex((c) => c.id === linked.id);
            clips.splice(j, 1, aLeft, aRight);
          }
          return { ...p, clips };
        },
        undefined,
        clipId ? undefined : { selectedClipId: right.id },
      );
      return right.id;
    },

    removeSilences: (clipId) => {
      const { project, media } = get();
      const c = project.clips.find((x): x is MediaClip => x.id === clipId && x.type === 'media');
      const m = c && media.find((x) => x.id === c.mediaId);
      if (!c || !m?.peaks || !m.hasAudio) return null;
      const ranges = speechRanges(m.peaks, m.peaksPerSec, c.in, c.out);
      if (!ranges.length) return null;
      const before = clipDuration(c);
      const rate = speedOf(c);
      const isMain = project.tracks.find((t) => t.id === c.trackId)?.main;
      let at = c.start;
      const pieces: MediaClip[] = ranges.map(([a, b], i) => {
        const piece: MediaClip = { ...c, audioDetached: undefined, linkedTo: undefined, linkOffset: undefined, id: i === 0 ? c.id : uid(), in: a, out: b, start: at, fadeIn: i === 0 ? c.fadeIn : 0.02, fadeOut: i === ranges.length - 1 ? c.fadeOut : 0.02, transition: i === 0 ? c.transition : undefined };
        at += (b - a) / rate;
        return piece;
      });
      const after = pieces.reduce((n, x) => n + clipDuration(x), 0);
      if (before - after < 0.1) return 0;
      commit((p) => {
        const clips: Clip[] = [];
        for (const x of p.clips) {
          if (x.id === c.id) clips.push(...pieces);
          // un son détaché de cette vidéo ne pourrait plus suivre : on le supprime (le son reste dans la vidéo)
          else if (!(x.type === 'media' && x.linkedTo === c.id)) clips.push(x);
        }
        // hors piste principale : on décale ce qui suit sur la même piste
        const gained = before - after;
        const end = c.start + before;
        return {
          ...p,
          clips: isMain
            ? clips
            : clips.map((x) => (x.trackId === c.trackId && x.start >= end - 1e-6 && !pieces.some((q) => q.id === x.id) ? { ...x, start: x.start - gained } : x)),
        };
      });
      return before - after;
    },

    fitMusic: (clipId) => {
      const { project, media } = get();
      const c = project.clips.find((x): x is MediaClip => x.id === clipId && x.type === 'media');
      const m = c && media.find((x) => x.id === c.mediaId);
      if (!c || !m) return false;
      const main = mainClips(project);
      const videoEnd = main.length ? Math.max(...main.map(clipEnd)) : Math.max(0, ...project.clips.filter((x) => x.trackId !== c.trackId).map(clipEnd));
      const next = Math.min(Infinity, ...project.clips.filter((x) => x.trackId === c.trackId && x.start > c.start + 1e-6).map((x) => x.start));
      const goal = Math.min(videoEnd, next) - c.start;
      if (goal < MIN_CLIP) return false;
      const rate = speedOf(c);
      const fade = Math.min(2, goal / 4);
      const loops: MediaClip[] = [];
      let at = c.start;
      let left = goal;
      let first = true;
      while (left > MIN_CLIP && loops.length < 50) {
        const from = first ? c.in : 0;
        const avail = (m.duration - from) / rate;
        const d = Math.min(avail, left);
        loops.push({ ...c, id: first ? c.id : uid(), start: at, in: from, out: from + d * rate, fadeIn: first ? c.fadeIn : 0.3, fadeOut: 0.3 });
        at += d;
        left -= d;
        first = false;
      }
      loops[loops.length - 1].fadeOut = Math.min(fade, clipDuration(loops[loops.length - 1]) / 2);
      commit((p) => {
        const clips: Clip[] = [];
        for (const x of p.clips) {
          if (x.id === c.id) clips.push(...loops);
          else clips.push(x);
        }
        return { ...p, clips };
      });
      return true;
    },

    deleteClip: (id) =>
      commit(
        // supprimer une vidéo supprime aussi son son détaché
        (p) => ({ ...p, clips: p.clips.filter((c) => c.id !== id && !(c.type === 'media' && c.linkedTo === id)) }),
        undefined,
        { selectedClipId: get().selectedClipId === id ? null : get().selectedClipId },
      ),

    setTrackMuted: (trackId, muted) =>
      commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, muted } : t)) })),

    addTrack: (kind) => {
      const id = uid();
      commit((p) => {
        const track = { id, kind, name: nextTrackName(p.tracks, kind), muted: false };
        const tracks = [...p.tracks];
        const first = tracks.findIndex((t) => t.kind === kind);
        const last = tracks.map((t) => t.kind).lastIndexOf(kind);
        // texte et incrustation : au premier plan de leur groupe ; son : en dessous
        tracks.splice(kind === 'audio' ? last + 1 : first < 0 ? 0 : first, 0, track);
        return { ...p, tracks: sortTracks(tracks) };
      });
      return id;
    },

    removeTrack: (trackId) => {
      const { project, selectedClipId } = get();
      const track = project.tracks.find((t) => t.id === trackId);
      if (!track || track.main || project.tracks.filter((t) => t.kind === track.kind).length < 2) return;
      const gone = new Set(project.clips.filter((c) => c.trackId === trackId).map((c) => c.id));
      commit(
        (p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== trackId), clips: p.clips.filter((c) => c.trackId !== trackId) }),
        undefined,
        { selectedClipId: selectedClipId && gone.has(selectedClipId) ? null : selectedClipId },
      );
    },

    renameTrack: (trackId, name) =>
      commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, name: name.trim() || t.name } : t)) })),

    moveTrack: (trackId, dir) => {
      const { tracks } = get().project;
      const i = tracks.findIndex((t) => t.id === trackId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= tracks.length || tracks[j].kind !== tracks[i].kind) return;
      commit((p) => {
        const next = [...p.tracks];
        [next[i], next[j]] = [next[j], next[i]];
        return { ...p, tracks: next };
      });
    },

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


    seek: (t) => set((s) => ({ playhead: Math.max(0, Math.min(t, projectDuration(s.project))) })),
    setPlaying: (playing) => {
      const { project, playhead } = get();
      const total = projectDuration(project);
      if (playing && total === 0) return;
      if (playing && playhead >= total - 0.01) set({ playhead: 0 });
      set({ playing });
    },
    select: (id, mode) => {
      if (!id) return set({ selectedClipId: null, selectedIds: [] });
      if (mode !== 'toggle') return set({ selectedClipId: id, selectedIds: [id], selectedMediaId: null });
      const cur = currentSelection();
      if (cur.includes(id)) {
        const rest = cur.filter((x) => x !== id);
        return set({ selectedIds: rest, selectedClipId: rest[rest.length - 1] ?? null });
      }
      set({ selectedIds: [...cur, id], selectedClipId: id, selectedMediaId: null });
    },
    selectedIds: [],
    selectAll: () => {
      const ids = get().project.clips.map((c) => c.id);
      set({ selectedIds: ids, selectedClipId: ids[ids.length - 1] ?? null, selectedMediaId: null });
    },

    deleteClips: (ids) => {
      const gone = new Set(ids);
      commit(
        (p) => ({ ...p, clips: p.clips.filter((c) => !gone.has(c.id) && !(c.type === 'media' && c.linkedTo && gone.has(c.linkedTo))) }),
        undefined,
        { selectedClipId: null, selectedIds: [] },
      );
    },

    clipboard: null,
    copySelection: () => {
      const ids = currentSelection();
      if (!ids.length) return 0;
      const clips = collectClips(get().project, ids);
      set({ clipboard: clips });
      return ids.length;
    },
    cutSelection: () => {
      const n = get().copySelection();
      if (n) get().deleteClips(currentSelection());
      return n;
    },
    paste: (at) => {
      const { clipboard, project, media, playhead } = get();
      if (!clipboard?.length) return 0;
      const res = pasteClips(project, clipboard, at ?? playhead, new Set(media.map((m) => m.id)));
      if (!res.ids.length) return 0;
      commit(() => res.project, undefined, { selectedIds: res.ids, selectedClipId: res.ids[0], selectedMediaId: null });
      return res.ids.length;
    },
    duplicateSelection: () => {
      const ids = currentSelection();
      if (!ids.length) return 0;
      const { project, media } = get();
      const res = pasteClips(project, collectClips(project, ids), selectionEnd(project, ids), new Set(media.map((m) => m.id)));
      if (!res.ids.length) return 0;
      commit(() => res.project, undefined, { selectedIds: res.ids, selectedClipId: res.ids[0], selectedMediaId: null });
      return res.ids.length;
    },

    applyEffect: (effectId, ids) => {
      get().previewEffect(null);
      const e = effectById(effectId);
      const targets = ids ?? currentSelection();
      if (!e || !targets.length) return 0;
      const res = applyEffectTo(get().project, get().media, e, targets);
      if (res.count) commit(() => res.project);
      return res.count;
    },
    previewBase: null,
    previewEffect: (effectId, ids) => {
      const base = get().previewBase;
      if (!effectId) {
        if (base) set({ project: base, previewBase: null });
        return;
      }
      const e = effectById(effectId);
      const project = base ?? get().project;
      const targets = ids ?? currentSelection();
      if (!e || !targets.length) return;
      const res = applyEffectTo(project, get().media, e, targets);
      set({ project: res.count ? normalize(res.project) : project, previewBase: project });
    },

    look: null,
    copyLook: () => {
      const c = get().project.clips.find((x) => x.id === get().selectedClipId);
      if (!c) return false;
      set({ look: lookOf(c) });
      return true;
    },
    pasteLook: () => {
      const { look, project, media } = get();
      const ids = currentSelection();
      if (!look || !ids.length) return 0;
      const isVisual = (c: MediaClip) => media.find((m) => m.id === c.mediaId)?.kind !== 'audio';
      const res = applyLook(project, ids, look, isVisual);
      if (res.count) commit(() => res.project);
      return res.count;
    },
    selectMedia: (selectedMediaId) => set(selectedMediaId ? { selectedMediaId, selectedClipId: null } : { selectedMediaId }),
    setZoom: (zoom) => set({ zoom: Math.max(8, Math.min(400, zoom)) }),
    setSnapping: (snapping) => set({ snapping }),
  };
});

// Quand un autre geste change le clip sélectionné (ajout, coupe, Claude…), la multi-sélection repart de lui.
useEditor.subscribe((s, prev) => {
  if (s.selectedClipId === prev.selectedClipId) return;
  if (s.selectedClipId && s.selectedIds.includes(s.selectedClipId)) return;
  useEditor.setState({ selectedIds: s.selectedClipId ? [s.selectedClipId] : [] });
});
