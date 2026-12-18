/**
 * Presse-papiers de la timeline : copier, couper, coller, dupliquer des clips,
 * et copier-coller les effets d'un clip sur d'autres.
 * Fonctions pures sur le projet ; le store s'occupe de l'annulation et de la sélection.
 */
import {
  Clip,
  MediaClip,
  Project,
  ShapeClip,
  TextClip,
  Track,
  clipDuration,
  clipEnd,
  mainClips,
  mainTrack,
  nextTrackName,
  normalize,
  resolveOverlap,
  sortTracks,
  uid,
} from './types';

const clone = <T,>(v: T): T => structuredClone(v);

/** Les clips à copier : la sélection, plus le son détaché des vidéos copiées. */
export function collectClips(p: Project, ids: string[]): Clip[] {
  const set = new Set(ids);
  for (const c of p.clips) if (c.type === 'media' && c.linkedTo && set.has(c.linkedTo)) set.add(c.id);
  return p.clips.filter((c) => set.has(c.id)).map(clone);
}

/**
 * Colle des clips à l'instant `at`, en gardant leurs écarts.
 * Les clips de la vidéo principale sont insérés à la coupe la plus proche ; les autres vont sur leur piste
 * (ou une autre piste du même genre qui a de la place, ou une nouvelle piste).
 */
export function pasteClips(p: Project, clips: Clip[], at: number, mediaIds: Set<string>): { project: Project; ids: string[] } {
  const usable = clips.filter((c) => c.type !== 'media' || mediaIds.has(c.mediaId));
  if (!usable.length) return { project: p, ids: [] };
  const mainId = mainTrack(p).id;
  const kindOf = (trackId: string) => p.tracks.find((t) => t.id === trackId)?.kind;
  const base = Math.min(...usable.map((c) => c.start));
  const newId = new Map(usable.map((c) => [c.id, uid()]));

  // 1. vidéo principale : insertion à la coupe la plus proche de `at`
  const mainCopies = usable
    .filter((c): c is MediaClip => c.type === 'media' && c.trackId === mainId)
    .map((c) => ({ ...c, id: newId.get(c.id)! }));
  let project = p;
  if (mainCopies.length) {
    const main = mainClips(p);
    let index = 0;
    while (index < main.length && main[index].start + clipDuration(main[index]) / 2 < at) index++;
    const order = [...main.slice(0, index), ...mainCopies, ...main.slice(index)];
    const others = p.clips.filter((c) => c.trackId !== mainId);
    project = normalize({ ...p, clips: [...order, ...others] });
  }

  // 2. le reste, sur des pistes libres
  let tracks = [...project.tracks];
  const placed: Clip[] = [];
  const startOf = (c: Clip): number => {
    if (c.type === 'media' && c.linkedTo) {
      const v = project.clips.find((x) => x.id === newId.get(c.linkedTo!));
      if (v) return v.start + (c.linkOffset ?? 0);
    }
    return at + (c.start - base);
  };
  for (const c of usable) {
    if (c.trackId === mainId && c.type === 'media') continue;
    const kind = kindOf(c.trackId) ?? (c.type === 'text' ? 'text' : c.type === 'shape' ? 'overlay' : 'audio');
    const dur = clipDuration(c);
    const want = Math.max(0, startOf(c));
    const current = { ...project, tracks, clips: [...project.clips, ...placed] };
    const candidates = [tracks.find((t) => t.id === c.trackId), ...tracks.filter((t) => t.kind === kind && t.id !== c.trackId)].filter(
      (t): t is Track => !!t && t.kind === kind,
    );
    // de préférence la place exacte ; sinon la plus proche sur la piste d'origine
    let track = candidates.find((t) => resolveOverlap(current, '', t.id, want, dur) === want);
    const start = want;
    if (!track && kind !== 'video') {
      track = { id: uid(), kind, name: nextTrackName(tracks, kind), muted: false };
      tracks = sortTracks([...tracks, track]);
    }
    if (!track) continue;
    const link = c.type === 'media' && c.linkedTo ? newId.get(c.linkedTo) : undefined;
    if (c.type === 'media' && c.linkedTo && !link) {
      // son détaché copié sans sa vidéo : il devient un son indépendant
      placed.push({ ...c, id: newId.get(c.id)!, trackId: track.id, start, linkedTo: undefined, linkOffset: undefined });
    } else {
      placed.push({ ...c, id: newId.get(c.id)!, trackId: track.id, start, ...(link ? { linkedTo: link } : {}) } as Clip);
    }
  }
  // une vidéo copiée sans son son détaché retrouve son son
  const pastedIds = new Set(newId.values());
  const allClips = [...project.clips, ...placed].map((c) =>
    c.type === 'media' && c.audioDetached && pastedIds.has(c.id) && !placed.some((x) => x.type === 'media' && x.linkedTo === c.id)
      ? { ...c, audioDetached: undefined }
      : c,
  );
  return { project: normalize({ ...project, tracks, clips: allClips }), ids: [...pastedIds] };
}

/** Fin de la sélection : là où coller un duplicata. */
export function selectionEnd(p: Project, ids: string[]): number {
  const cs = p.clips.filter((c) => ids.includes(c.id));
  return cs.length ? Math.max(...cs.map(clipEnd)) : 0;
}

// ——— Effets ———

export type Look =
  | { type: 'media'; fx: MediaClip['fx']; grade: MediaClip['grade']; frame: MediaClip['frame']; transform: MediaClip['transform']; volume: number; fadeIn: number; fadeOut: number }
  | { type: 'text'; style: Omit<TextClip['style'], 'x' | 'y'> }
  | { type: 'shape'; look: Pick<ShapeClip, 'color' | 'opacity' | 'stroke' | 'radius' | 'anim'> };

export const LOOK_LABELS: Record<Look['type'], string> = { media: 'effets d’image', text: 'style de texte', shape: 'style de forme' };

/** Ce qu'on copie avec « Copier les effets » (jamais le contenu ni la position du texte). */
export function lookOf(c: Clip): Look {
  if (c.type === 'text') {
    const { x: _x, y: _y, ...style } = c.style;
    return { type: 'text', style: clone(style) };
  }
  if (c.type === 'shape') return { type: 'shape', look: { color: c.color, opacity: c.opacity, stroke: c.stroke, radius: c.radius, anim: c.anim } };
  return { type: 'media', fx: clone(c.fx), grade: clone(c.grade), frame: clone(c.frame), transform: clone(c.transform), volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut };
}

/** Applique un « look » aux clips du même genre. Renvoie le nombre de clips modifiés. */
export function applyLook(p: Project, ids: string[], look: Look, isVisual: (c: MediaClip) => boolean): { project: Project; count: number } {
  let count = 0;
  const clips = p.clips.map((c) => {
    if (!ids.includes(c.id) || c.type !== look.type) return c;
    count++;
    if (c.type === 'text' && look.type === 'text') return { ...c, style: { ...c.style, ...clone(look.style) } };
    if (c.type === 'shape' && look.type === 'shape') return { ...c, ...look.look };
    if (c.type === 'media' && look.type === 'media') {
      const sound = { volume: look.volume, fadeIn: Math.min(look.fadeIn, clipDuration(c)), fadeOut: Math.min(look.fadeOut, clipDuration(c)) };
      return isVisual(c) ? { ...c, ...sound, fx: clone(look.fx), grade: clone(look.grade), frame: clone(look.frame), transform: clone(look.transform) } : { ...c, ...sound };
    }
    return c;
  });
  return { project: { ...p, clips }, count };
}
