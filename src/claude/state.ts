/**
 * Résumé du projet envoyé à Claude (compact, avec les mêmes noms de champs que les outils).
 */
import { Clip, MediaItem, Project, clipDuration, clipEnd, projectDuration } from '../types';

const r2 = (x: number) => Math.round(x * 100) / 100;

function clipSummary(c: Clip, media: MediaItem[]) {
  const base = { id: c.id, trackId: c.trackId, type: c.type, start: r2(c.start), end: r2(clipEnd(c)) };
  if (c.type === 'media') {
    const m = media.find((x) => x.id === c.mediaId);
    return {
      ...base,
      mediaId: c.mediaId,
      rush: m?.name,
      in: r2(c.in),
      out: r2(c.out),
      ...(c.speed && c.speed !== 1 ? { speed: c.speed } : {}),
      ...(m?.hasAudio ? { volume: r2(c.volume), fadeIn: c.fadeIn, fadeOut: c.fadeOut } : {}),
      ...(c.transition ? { transition: c.transition } : {}),
      ...(c.fx ? { fx: c.fx } : {}),
      ...(c.transform ? { transform: c.transform } : {}),
      ...(c.frame ? { frame: c.frame } : {}),
    };
  }
  if (c.type === 'text') {
    const s = c.style;
    return { ...base, text: c.text, style: { font: s.font, size: s.size, color: s.color, background: s.background, outline: s.outline, glow: s.glow, x: r2(s.x), y: r2(s.y), anim: s.anim, animOut: s.animOut } };
  }
  return { ...base, shape: c.shape, color: c.color, opacity: c.opacity, x: c.x, y: c.y, w: c.w, h: c.h, stroke: c.stroke, anim: c.anim };
}

export function projectState(p: Project, media: MediaItem[], playhead: number) {
  return {
    aspect: p.aspect,
    duration: r2(projectDuration(p)),
    playhead: r2(playhead),
    tracks: p.tracks.map((t) => ({ id: t.id, kind: t.kind, name: t.name, muted: t.muted, ...(t.main ? { main: true } : {}) })),
    categories: p.categories.map((c) => ({ id: c.id, name: c.name })),
    rushes: media.map((m) => {
      const r = p.rushes[m.id];
      const cat = r?.category ? p.categories.find((c) => c.id === r.category)?.name : undefined;
      const transcript = r?.transcript?.map((s) => s.text).join(' ');
      return {
        id: m.id,
        name: m.name,
        kind: m.kind,
        ...(m.kind !== 'image' ? { duration: r2(m.duration) } : {}),
        ...(m.kind !== 'audio' ? { size: `${m.width}x${m.height}` } : {}),
        ...(m.kind === 'video' ? { hasAudio: m.hasAudio } : {}),
        ...(cat ? { category: cat } : {}),
        ...(r?.stars ? { stars: r.stars } : {}),
        ...(r?.note ? { note: r.note } : {}),
        ...(r?.markIn != null ? { markIn: r2(r.markIn) } : {}),
        ...(r?.markOut != null ? { markOut: r2(r.markOut) } : {}),
        ...(r?.bpm ? { bpm: r.bpm, beatCount: r.beats?.length } : {}),
        ...(transcript !== undefined ? { transcript: transcript.length > 400 ? `${transcript.slice(0, 400)}…` : transcript } : {}),
        usedInTimeline: p.clips.some((c) => c.type === 'media' && c.mediaId === m.id),
      };
    }),
    clips: p.clips.map((c) => clipSummary(c, media)),
    clipCount: p.clips.length,
    totalClipSeconds: r2(p.clips.reduce((s, c) => s + clipDuration(c), 0)),
  };
}
