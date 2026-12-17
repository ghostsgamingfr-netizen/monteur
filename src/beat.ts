/**
 * Détection du tempo et des temps forts d'une musique, entièrement dans le navigateur.
 * Enveloppe d'attaques (flux spectral) → tempo par autocorrélation → placement des temps
 * par programmation dynamique (méthode d'Ellis).
 */
import { decodeMono } from './media';
import { MediaItem } from './types';

const SR = 22050;
const N = 1024;
const HOP = 441; // 50 analyses par seconde
const FPS = SR / HOP;

/** FFT radix-2 en place (re, im de taille puissance de 2). */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** Force des attaques, 50 valeurs par seconde. */
function onsetEnvelope(x: Float32Array): Float32Array {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
  const env = new Float32Array(frames);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const bins = N / 2;
  let prev = new Float32Array(bins);
  let cur = new Float32Array(bins);
  for (let f = 0; f < frames; f++) {
    const o = f * HOP;
    for (let i = 0; i < N; i++) {
      re[i] = x[o + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    let flux = 0;
    for (let k = 1; k < bins; k++) {
      cur[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      const d = cur[k] - prev[k];
      if (d > 0) flux += d;
    }
    // la première analyse n'a rien à quoi se comparer : pas d'attaque
    env[f] = f === 0 ? 0 : flux;
    [prev, cur] = [cur, prev];
  }
  // retire la tendance (moyenne glissante sur ~0,5 s) et normalise
  const half = Math.round(FPS * 0.25);
  const out = new Float32Array(frames);
  let sum = 0;
  let sumSq = 0;
  for (let f = 0; f < frames; f++) {
    let m = 0;
    let c = 0;
    for (let k = Math.max(0, f - half); k <= Math.min(frames - 1, f + half); k++) {
      m += env[k];
      c++;
    }
    out[f] = Math.max(0, env[f] - m / c);
    sum += out[f];
    sumSq += out[f] * out[f];
  }
  const mean = sum / Math.max(1, frames);
  const std = Math.sqrt(Math.max(1e-12, sumSq / Math.max(1, frames) - mean * mean));
  for (let f = 0; f < frames; f++) out[f] /= std;
  return out;
}

/** Période des temps (en analyses), par autocorrélation pondérée autour de 120 BPM. */
function estimatePeriod(env: Float32Array): number {
  const minLag = Math.floor((60 * FPS) / 190);
  const maxLag = Math.ceil((60 * FPS) / 65);
  let best = Math.round((60 * FPS) / 120);
  let bestScore = -Infinity;
  const scores: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let acc = 0;
    for (let i = lag; i < env.length; i++) acc += env[i] * env[i - lag];
    acc /= env.length - lag;
    const bpm = (60 * FPS) / lag;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    scores[lag] = acc * w;
    if (scores[lag] > bestScore) {
      bestScore = scores[lag];
      best = lag;
    }
  }
  // affinage entre deux valeurs entières
  const a = scores[best - 1] ?? scores[best];
  const b = scores[best];
  const c = scores[best + 1] ?? scores[best];
  const den = a - 2 * b + c;
  return den < 0 ? best + (0.5 * (a - c)) / den : best;
}

/** Place les temps : chaque temps doit tomber sur une attaque, à environ une période du précédent. */
function trackBeats(env: Float32Array, period: number): number[] {
  const n = env.length;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const tight = 100;
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    const lo = Math.max(0, Math.round(t - 2 * period));
    const hi = Math.round(t - period / 2);
    for (let p = lo; p <= hi; p++) {
      const pen = Math.log((t - p) / period);
      const v = score[p] - tight * pen * pen;
      if (v > best || arg < 0) {
        best = v;
        arg = p;
      }
    }
    score[t] = env[t] + (arg >= 0 ? Math.max(0, best) : 0);
    back[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // part du meilleur score dans la dernière période
  let end = n - 1;
  for (let t = Math.max(0, Math.floor(n - period)); t < n; t++) if (score[t] > score[end]) end = t;
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]) {
    beats.push(t);
    if (back[t] < 0) break;
  }
  return beats.reverse().map((f) => (f * HOP + N / 2) / SR);
}

export interface BeatResult {
  bpm: number;
  beats: number[]; // secondes, dans le média
}

export async function detectBeats(m: MediaItem): Promise<BeatResult> {
  if (!m.hasAudio) throw new Error(`${m.name} n'a pas de son`);
  const x = await decodeMono(m, SR);
  const env = onsetEnvelope(x);
  if (env.length < FPS * 2) throw new Error('le son est trop court pour trouver un tempo');
  const period = estimatePeriod(env);
  const beats = trackBeats(env, period);
  return { bpm: Math.round(((60 * FPS) / period) * 10) / 10, beats: beats.map((b) => Math.round(b * 1000) / 1000) };
}

/** Temps forts d'un clip musique, ramenés sur la timeline. */
export function beatsOnTimeline(clip: { start: number; in: number; out: number; speed?: number }, beats: number[]): number[] {
  const sp = clip.speed ?? 1;
  return beats.filter((b) => b >= clip.in && b <= clip.out).map((b) => clip.start + (b - clip.in) / sp);
}
