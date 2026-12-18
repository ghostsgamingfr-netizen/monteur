/**
 * Traitements du son communs à l'aperçu et à l'export : voix claire, réduction du bruit,
 * baisse automatique de la musique quand quelqu'un parle, volume homogène.
 */
import { MediaClip, MediaItem, Project, VoiceFx, mediaTime } from './types';

// ——— Voix claire et réduction du bruit ———

export function voiceKey(v: VoiceFx | undefined) {
  return v ? `${v.clear ? 'c' : ''}${v.denoise ? 'd' : ''}` : '';
}

/** Chaîne de traitement d'une voix (null si aucun traitement). */
export function voiceChain(ctx: BaseAudioContext, v: VoiceFx | undefined): { input: AudioNode; output: AudioNode } | null {
  if (!v || (!v.clear && !v.denoise)) return null;
  const nodes: AudioNode[] = [];
  const biquad = (type: BiquadFilterType, freq: number, gain = 0, q = 0.7) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.gain.value = gain;
    f.Q.value = q;
    nodes.push(f);
  };
  if (v.denoise) {
    biquad('highpass', 110); // grondement, vent, clim
    biquad('lowpass', 8500); // souffle
    biquad('notch', 50, 0, 12); // ronflement électrique (50 Hz)
  }
  if (v.clear) {
    if (!v.denoise) biquad('highpass', 80);
    biquad('peaking', 250, -3, 1); // moins de « boue »
    biquad('peaking', 3200, 4, 1); // présence
    biquad('highshelf', 9000, 2); // air
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -26;
    comp.knee.value = 8;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.005;
    comp.release.value = 0.2;
    nodes.push(comp);
    const makeup = ctx.createGain();
    makeup.gain.value = 1.6;
    nodes.push(makeup);
  }
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  return { input: nodes[0], output: nodes[nodes.length - 1] };
}

// ——— La musique baisse quand quelqu'un parle ———

export const DUCK_RATE = 20; // points par seconde
const SPEECH_LEVEL = 0.14; // niveau (pic normalisé) au-dessus duquel on considère qu'il y a une voix

const cache = new WeakMap<Project, { media: MediaItem[]; env: Float32Array | null }>();

/** Activité des voix sur la timeline (0..1), lissée, ou null si aucun son n'est à baisser. */
export function duckEnvelope(p: Project, media: MediaItem[]): Float32Array | null {
  const hit = cache.get(p);
  if (hit && hit.media === media) return hit.env;
  const env = computeEnvelope(p, media);
  cache.set(p, { media, env });
  return env;
}

function computeEnvelope(p: Project, media: MediaItem[]): Float32Array | null {
  const clips = p.clips.filter((c): c is MediaClip => c.type === 'media');
  if (!clips.some((c) => (c.duck ?? 0) > 0)) return null;
  const muted = new Set(p.tracks.filter((t) => t.muted).map((t) => t.id));
  const end = Math.max(0, ...p.clips.map((c) => c.start + (c.type === 'media' ? (c.out - c.in) / (c.speed ?? 1) : c.duration)));
  const n = Math.ceil(end * DUCK_RATE) + 2;
  const raw = new Float32Array(n);
  for (const c of clips) {
    if ((c.duck ?? 0) > 0 || c.audioDetached || c.volume <= 0 || muted.has(c.trackId)) continue;
    const m = media.find((x) => x.id === c.mediaId);
    if (!m?.hasAudio || !m.peaks) continue;
    const d = (c.out - c.in) / (c.speed ?? 1);
    for (let i = Math.floor(c.start * DUCK_RATE); i < Math.min(n, Math.ceil((c.start + d) * DUCK_RATE)); i++) {
      const mt = mediaTime(c, i / DUCK_RATE - c.start);
      const k = Math.floor(mt * m.peaksPerSec);
      if (k >= 0 && k < m.peaks.length && m.peaks[k] * Math.min(1, c.volume) >= SPEECH_LEVEL) raw[i] = 1;
    }
  }
  // on comble les petits trous entre les mots (0,4 s), puis montée rapide et descente lente
  const fill = Math.round(0.4 * DUCK_RATE);
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    if (raw[i]) {
      if (i - last <= fill) for (let j = last + 1; j < i; j++) raw[j] = 1;
      last = i;
    }
  }
  const env = new Float32Array(n);
  let v = 0;
  for (let i = 0; i < n; i++) {
    v = raw[i] ? Math.min(1, v + 1 / (0.15 * DUCK_RATE)) : Math.max(0, v - 1 / (0.6 * DUCK_RATE));
    env[i] = v;
  }
  // anticipation : la musique commence à baisser juste avant la voix
  for (let i = n - 2; i >= 0; i--) env[i] = Math.max(env[i], env[i + 1] - 1 / (0.15 * DUCK_RATE));
  return env;
}

/** Facteur de volume dû à la baisse automatique, à l'instant t de la timeline. */
export function duckFactor(c: MediaClip, t: number, env: Float32Array | null): number {
  const depth = c.duck ?? 0;
  if (!depth || !env) return 1;
  const i = Math.max(0, Math.min(env.length - 1, t * DUCK_RATE));
  const a = env[Math.floor(i)];
  const b = env[Math.min(env.length - 1, Math.floor(i) + 1)];
  return 1 - depth * (a + (b - a) * (i - Math.floor(i)));
}

// ——— Volume homogène ———

/** Volume perçu approximatif (LUFS intégré simplifié, avec seuils de silence). */
export function loudness(buf: AudioBuffer): number {
  const block = Math.round(buf.sampleRate * 0.4);
  const step = Math.round(block / 4);
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  const powers: number[] = [];
  for (let s = 0; s + block <= buf.length; s += step) {
    let sum = 0;
    for (const d of chans) for (let i = s; i < s + block; i++) sum += d[i] * d[i];
    powers.push(sum / block);
  }
  const lufs = (ms: number) => -0.691 + 10 * Math.log10(ms || 1e-12);
  const abs = powers.filter((p) => lufs(p) > -70);
  if (!abs.length) return -70;
  const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
  const rel = abs.filter((p) => lufs(p) > lufs(mean) - 10);
  return lufs(rel.reduce((a, b) => a + b, 0) / Math.max(1, rel.length));
}

/** Ramène le mixage à un volume standard des réseaux (-14 LUFS), avec un limiteur contre la saturation. */
export async function normalizeLoudness(buf: AudioBuffer, target = -14): Promise<AudioBuffer> {
  const L = loudness(buf);
  if (L <= -69) return buf;
  const gain = Math.max(0.1, Math.min(8, Math.pow(10, (target - L) / 20)));
  const ctx = new OfflineAudioContext(buf.numberOfChannels, buf.length, buf.sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  g.gain.value = gain;
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -2;
  lim.knee.value = 0;
  lim.ratio.value = 20;
  lim.attack.value = 0.002;
  lim.release.value = 0.08;
  src.connect(g).connect(lim).connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  for (let c = 0; c < out.numberOfChannels; c++) {
    const d = out.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] = Math.max(-0.98, Math.min(0.98, d[i]));
  }
  return out;
}

// ——— Suppression des silences ———

/**
 * Passages parlés d'un extrait (en temps du média), d'après la forme d'onde.
 * Les silences de plus de `minSilence` secondes sont retirés, en gardant une petite marge autour des mots.
 */
export function speechRanges(peaks: Float32Array, pps: number, from: number, to: number, minSilence = 0.5, pad = 0.12): [number, number][] {
  const a = Math.max(0, Math.floor(from * pps));
  const b = Math.min(peaks.length, Math.ceil(to * pps));
  if (b - a < 2) return [[from, to]];
  const vals = Array.from(peaks.subarray(a, b)).sort((x, y) => x - y);
  const loud = vals[Math.floor(vals.length * 0.95)] || 0;
  const quiet = vals[Math.floor(vals.length * 0.1)] || 0;
  if (loud < 0.02) return []; // rien d'audible
  const thr = Math.max(0.015, quiet + (loud - quiet) * 0.12);
  const ranges: [number, number][] = [];
  let start = -1;
  let lastLoud = -1;
  for (let i = a; i < b; i++) {
    if (peaks[i] >= thr) {
      if (start < 0) start = i;
      else if ((i - lastLoud) / pps > minSilence) {
        ranges.push([start, lastLoud + 1]);
        start = i;
      }
      lastLoud = i;
    }
  }
  if (start >= 0) ranges.push([start, lastLoud + 1]);
  const out: [number, number][] = [];
  for (const [s, e] of ranges) {
    const r: [number, number] = [Math.max(from, s / pps - pad), Math.min(to, e / pps + pad)];
    const prev = out[out.length - 1];
    if (prev && r[0] <= prev[1]) prev[1] = r[1];
    else if (r[1] - r[0] >= 0.15) out.push(r);
  }
  return out;
}
