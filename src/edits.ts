/**
 * Montages automatiques, utilisés par les boutons de l'éditeur et par Claude.
 */
import { beatsOnTimeline } from './beat';
import {
  MIN_CLIP,
  MediaClip,
  MediaItem,
  Project,
  TEXT_PRESETS,
  TextClip,
  TextStyle,
  TranscriptSegment,
  DEFAULT_TEXT_STYLE,
  clipEnd,
  mainClips,
  normalize,
  resolveOverlap,
  speedOf,
  transitionDuration,
  uid,
} from './types';

/** Temps forts de toutes les musiques analysées, ramenés sur la timeline (triés). */
export function timelineBeats(p: Project): number[] {
  const out: number[] = [];
  for (const c of p.clips) {
    if (c.type !== 'media') continue;
    const track = p.tracks.find((t) => t.id === c.trackId);
    if (track?.kind !== 'audio') continue;
    const beats = p.rushes[c.mediaId]?.beats;
    if (beats?.length) out.push(...beatsOnTimeline(c, beats));
  }
  return out.sort((a, b) => a - b);
}

/**
 * Déplace chaque coupe de la piste principale sur le temps fort le plus proche
 * (un temps sur `every`). Renvoie le projet modifié et le nombre de coupes déplacées.
 */
export function syncCutsToBeats(p: Project, media: MediaItem[], beats: number[], every = 1): { project: Project; moved: number } {
  const grid = beats.filter((_, i) => i % Math.max(1, Math.round(every)) === 0);
  if (!grid.length) return { project: p, moved: 0 };
  let proj = normalize(p);
  let moved = 0;
  const ids = mainClips(proj).map((c) => c.id);
  ids.forEach((id, i) => {
    const list = mainClips(proj);
    const c = list.find((x) => x.id === id)!;
    const next = list[i + 1];
    const m = media.find((x) => x.id === c.mediaId);
    const maxOut = m?.duration ?? c.out;
    const sp = speedOf(c);
    const half = next ? transitionDuration(c, next) / 2 : 0;
    const boundary = clipEnd(c) - half; // milieu de la transition, ou la coupe franche
    const minEnd = c.start + Math.max(MIN_CLIP, 0.3);
    const options = grid
      .filter((b) => b - half >= minEnd)
      .map((b) => ({ b, out: c.out + (b - boundary) * sp }))
      .filter((o) => o.out <= maxOut + 1e-6 && o.out >= c.in + MIN_CLIP)
      .sort((x, y) => Math.abs(x.b - boundary) - Math.abs(y.b - boundary));
    const best = options[0];
    if (!best || Math.abs(best.b - boundary) < 0.01) return;
    proj = normalize({ ...proj, clips: proj.clips.map((x) => (x.id === id ? ({ ...x, out: best.out } as MediaClip) : x)) });
    moved++;
  });
  return { project: proj, moved };
}

/** Découpe un texte en petits morceaux de sous-titre, répartis dans le temps selon leur longueur. */
function chunkSegment(s: TranscriptSegment, maxWords: number, maxDur: number): TranscriptSegment[] {
  const words = s.text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const totalChars = words.reduce((n, w) => n + w.length + 1, 0);
  const dur = s.end - s.start;
  const out: TranscriptSegment[] = [];
  let t = s.start;
  let cur: string[] = [];
  let curStart = t;
  words.forEach((w, i) => {
    cur.push(w);
    t += (dur * (w.length + 1)) / totalChars;
    const last = i === words.length - 1;
    if (last || cur.length >= maxWords || t - curStart >= maxDur || /[.!?,;:]$/.test(w)) {
      out.push({ start: curStart, end: t, text: cur.join(' ') });
      cur = [];
      curStart = t;
    }
  });
  return out;
}

/**
 * Pose des sous-titres sur une piste texte à partir de la transcription d'un rush,
 * pour la partie utilisée par le clip. Renvoie le projet et le nombre de sous-titres créés.
 */
export function subtitlesForClip(
  p: Project,
  clip: MediaClip,
  segments: TranscriptSegment[],
  opts: { preset?: string; trackId?: string; maxWords?: number; style?: Partial<TextStyle> } = {},
): { project: Project; count: number } {
  const track = p.tracks.find((t) => t.id === opts.trackId && t.kind === 'text') ?? [...p.tracks].reverse().find((t) => t.kind === 'text');
  if (!track) return { project: p, count: 0 };
  const preset = TEXT_PRESETS[opts.preset ?? 'subtitle']?.style ?? TEXT_PRESETS.subtitle.style;
  const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...preset, ...opts.style };
  const sp = speedOf(clip);
  let proj = p;
  let count = 0;
  const pieces = segments.flatMap((s) => chunkSegment(s, opts.maxWords ?? 5, 2.6));
  for (const s of pieces) {
    const a = Math.max(s.start, clip.in);
    const b = Math.min(s.end, clip.out);
    if (b - a < 0.15) continue;
    const start = clip.start + (a - clip.in) / sp;
    const dur = Math.max(0.4, (b - a) / sp);
    const at = resolveOverlap(proj, '', track.id, start, dur);
    if (at === null || Math.abs(at - start) > 0.3) continue;
    const t: TextClip = { id: uid(), type: 'text', trackId: track.id, start: at, duration: dur, text: s.text, style: { ...style } };
    proj = { ...proj, clips: [...proj.clips, t] };
    count++;
  }
  return { project: proj, count };
}
