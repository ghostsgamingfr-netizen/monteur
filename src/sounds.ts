/**
 * Bruitages et ambiances fabriqués dans le navigateur (synthèse Web Audio) :
 * rien à télécharger, aucun problème de droits.
 */

export interface SoundDef {
  id: string;
  label: string;
  group: 'fx' | 'ambiance';
  duration: number;
  render: (ctx: OfflineAudioContext) => void;
}

const SR = 44100;

function noise(ctx: BaseAudioContext, dur: number, color: 'white' | 'brown' = 'white') {
  const buf = ctx.createBuffer(2, Math.ceil(dur * ctx.sampleRate), ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      if (color === 'brown') {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else d[i] = w;
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  return src;
}

function env(ctx: BaseAudioContext, points: [number, number][]) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(points[0][1], points[0][0]);
  for (const [t, v] of points.slice(1)) g.gain.linearRampToValueAtTime(v, t);
  return g;
}

function tone(ctx: BaseAudioContext, type: OscillatorType, freq: [number, number][], gain: [number, number][], out: AudioNode) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq[0][1], freq[0][0]);
  for (const [t, f] of freq.slice(1)) o.frequency.exponentialRampToValueAtTime(f, t);
  const g = env(ctx, gain);
  o.connect(g).connect(out);
  o.start(0);
  o.stop(gain[gain.length - 1][0] + 0.01);
}

function filtered(ctx: BaseAudioContext, type: BiquadFilterType, freq: [number, number][], q = 1) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(freq[0][1], freq[0][0]);
  for (const [t, v] of freq.slice(1)) f.frequency.exponentialRampToValueAtTime(v, t);
  return f;
}

export const SOUNDS: SoundDef[] = [
  {
    id: 'whoosh',
    label: 'Whoosh',
    group: 'fx',
    duration: 0.9,
    render: (ctx) => {
      const n = noise(ctx, 0.9);
      const f = filtered(ctx, 'bandpass', [[0, 300], [0.45, 2500], [0.9, 500]], 1.2);
      n.connect(f).connect(env(ctx, [[0, 0], [0.45, 0.9], [0.9, 0]])).connect(ctx.destination);
      n.start();
    },
  },
  {
    id: 'swipe',
    label: 'Glissé rapide',
    group: 'fx',
    duration: 0.35,
    render: (ctx) => {
      const n = noise(ctx, 0.35);
      const f = filtered(ctx, 'highpass', [[0, 800], [0.3, 5000]], 0.8);
      n.connect(f).connect(env(ctx, [[0, 0], [0.08, 0.7], [0.35, 0]])).connect(ctx.destination);
      n.start();
    },
  },
  {
    id: 'pop',
    label: 'Pop',
    group: 'fx',
    duration: 0.25,
    render: (ctx) => tone(ctx, 'sine', [[0, 900], [0.12, 180]], [[0, 0], [0.005, 0.9], [0.2, 0]], ctx.destination),
  },
  {
    id: 'click',
    label: 'Clic',
    group: 'fx',
    duration: 0.08,
    render: (ctx) => {
      const n = noise(ctx, 0.08);
      n.connect(filtered(ctx, 'highpass', [[0, 2000]])).connect(env(ctx, [[0, 0.9], [0.03, 0]])).connect(ctx.destination);
      n.start();
      tone(ctx, 'square', [[0, 1800]], [[0, 0.15], [0.02, 0]], ctx.destination);
    },
  },
  {
    id: 'ding',
    label: 'Ding',
    group: 'fx',
    duration: 1.6,
    render: (ctx) => {
      tone(ctx, 'sine', [[0, 1318]], [[0, 0], [0.005, 0.5], [1.5, 0]], ctx.destination);
      tone(ctx, 'sine', [[0, 2637]], [[0, 0], [0.005, 0.18], [0.8, 0]], ctx.destination);
    },
  },
  {
    id: 'success',
    label: 'Réussite',
    group: 'fx',
    duration: 0.9,
    render: (ctx) => {
      [523, 659, 784, 1046].forEach((f, i) => {
        const t = i * 0.09;
        tone(ctx, 'triangle', [[0, f]], [[0, 0], [t, 0], [t + 0.01, 0.35], [t + 0.5, 0]], ctx.destination);
      });
    },
  },
  {
    id: 'error',
    label: 'Erreur',
    group: 'fx',
    duration: 0.6,
    render: (ctx) => {
      tone(ctx, 'square', [[0, 220]], [[0, 0], [0.01, 0.25], [0.22, 0.25], [0.25, 0]], ctx.destination);
      tone(ctx, 'square', [[0, 165]], [[0, 0], [0.3, 0], [0.31, 0.25], [0.55, 0]], ctx.destination);
    },
  },
  {
    id: 'impact',
    label: 'Impact',
    group: 'fx',
    duration: 1.4,
    render: (ctx) => {
      tone(ctx, 'sine', [[0, 120], [0.6, 35]], [[0, 0], [0.005, 1], [1.3, 0]], ctx.destination);
      const n = noise(ctx, 0.4, 'brown');
      n.connect(filtered(ctx, 'lowpass', [[0, 1200], [0.3, 200]])).connect(env(ctx, [[0, 1], [0.35, 0]])).connect(ctx.destination);
      n.start();
    },
  },
  {
    id: 'riser',
    label: 'Montée',
    group: 'fx',
    duration: 3,
    render: (ctx) => {
      const n = noise(ctx, 3);
      n.connect(filtered(ctx, 'bandpass', [[0, 200], [2.9, 6000]], 2)).connect(env(ctx, [[0, 0], [2.85, 0.8], [3, 0]])).connect(ctx.destination);
      n.start();
      tone(ctx, 'sawtooth', [[0, 110], [2.9, 880]], [[0, 0], [2.85, 0.12], [3, 0]], ctx.destination);
    },
  },
  {
    id: 'shutter',
    label: 'Appareil photo',
    group: 'fx',
    duration: 0.3,
    render: (ctx) => {
      for (const t of [0, 0.11]) {
        const n = noise(ctx, 0.3);
        n.connect(filtered(ctx, 'bandpass', [[0, 3000]], 0.8)).connect(env(ctx, [[0, 0], [t, 0], [t + 0.003, 0.9], [t + 0.05, 0]])).connect(ctx.destination);
        n.start();
      }
    },
  },
  {
    id: 'beep',
    label: 'Bip censure',
    group: 'fx',
    duration: 0.6,
    render: (ctx) => tone(ctx, 'sine', [[0, 1000]], [[0, 0], [0.01, 0.5], [0.58, 0.5], [0.6, 0]], ctx.destination),
  },
  {
    id: 'rain',
    label: 'Pluie',
    group: 'ambiance',
    duration: 20,
    render: (ctx) => {
      const n = noise(ctx, 20);
      n.connect(filtered(ctx, 'lowpass', [[0, 5000]])).connect(filtered(ctx, 'highpass', [[0, 400]])).connect(env(ctx, [[0, 0], [1, 0.35], [19, 0.35], [20, 0]])).connect(ctx.destination);
      n.start();
      // gouttes
      for (let i = 0; i < 120; i++) {
        const t = 0.5 + Math.random() * 19;
        tone(ctx, 'sine', [[0, 2000 + Math.random() * 3000]], [[0, 0], [t, 0], [t + 0.002, 0.05], [t + 0.03, 0]], ctx.destination);
      }
    },
  },
  {
    id: 'wind',
    label: 'Vent',
    group: 'ambiance',
    duration: 20,
    render: (ctx) => {
      const n = noise(ctx, 20, 'brown');
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = 3;
      f.frequency.setValueAtTime(300, 0);
      for (let t = 2; t <= 20; t += 2) f.frequency.linearRampToValueAtTime(200 + Math.random() * 600, t);
      n.connect(f).connect(env(ctx, [[0, 0], [2, 0.9], [18, 0.9], [20, 0]])).connect(ctx.destination);
      n.start();
    },
  },
  {
    id: 'calm',
    label: 'Nappe calme',
    group: 'ambiance',
    duration: 20,
    render: (ctx) => {
      const chords = [
        [220, 277, 330, 440],
        [196, 247, 294, 392],
        [175, 220, 262, 349],
        [196, 247, 294, 392],
      ];
      chords.forEach((ch, i) => {
        const t = i * 5;
        for (const f of ch) {
          for (const det of [-3, 3]) {
            const o = ctx.createOscillator();
            o.type = 'triangle';
            o.frequency.value = f;
            o.detune.value = det;
            const g = env(ctx, [[0, 0], [t, 0], [t + 1.5, 0.05], [t + 4.5, 0.05], [t + 6, 0]]);
            o.connect(g).connect(ctx.destination);
            o.start(t);
            o.stop(Math.min(20, t + 6));
          }
        }
      });
    },
  },
  {
    id: 'tension',
    label: 'Tension',
    group: 'ambiance',
    duration: 20,
    render: (ctx) => {
      tone(ctx, 'sawtooth', [[0, 55]], [[0, 0], [3, 0.12], [17, 0.12], [20, 0]], filtered(ctx, 'lowpass', [[0, 400]]).connect(ctx.destination) as AudioNode);
      tone(ctx, 'sine', [[0, 58.3]], [[0, 0], [3, 0.2], [17, 0.2], [20, 0]], ctx.destination);
      for (let t = 0; t < 20; t += 1) tone(ctx, 'sine', [[0, 60], [0.2, 40]], [[0, 0], [t, 0], [t + 0.01, 0.5], [t + 0.3, 0]], ctx.destination);
    },
  },
  {
    id: 'city',
    label: 'Ville',
    group: 'ambiance',
    duration: 20,
    render: (ctx) => {
      const n = noise(ctx, 20, 'brown');
      n.connect(filtered(ctx, 'lowpass', [[0, 700]])).connect(env(ctx, [[0, 0], [1.5, 0.8], [18.5, 0.8], [20, 0]])).connect(ctx.destination);
      n.start();
      for (let i = 0; i < 4; i++) {
        const t = 2 + i * 4.5 + Math.random();
        const n2 = noise(ctx, 20, 'brown');
        n2.connect(filtered(ctx, 'bandpass', [[0, 150], [t, 150], [t + 1.5, 500], [t + 3, 150]], 2)).connect(env(ctx, [[0, 0], [t, 0], [t + 1.5, 0.9], [t + 3, 0]])).connect(ctx.destination);
        n2.start();
      }
    },
  },
];

/** Encode un AudioBuffer en WAV 16 bits. */
export function toWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels;
  const len = buf.length * ch * 2;
  const view = new DataView(new ArrayBuffer(44 + len));
  const str = (o: number, s: string) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  view.setUint32(4, 36 + len, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, ch, true);
  view.setUint32(24, buf.sampleRate, true);
  view.setUint32(28, buf.sampleRate * ch * 2, true);
  view.setUint16(32, ch * 2, true);
  view.setUint16(34, 16, true);
  str(36, 'data');
  view.setUint32(40, len, true);
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < buf.length; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      view.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  return new Blob([view], { type: 'audio/wav' });
}

/** Fabrique le son et le renvoie sous forme de fichier WAV. */
export async function renderSound(def: SoundDef): Promise<File> {
  const ctx = new OfflineAudioContext(2, Math.ceil(def.duration * SR), SR);
  def.render(ctx);
  const buf = await ctx.startRendering();
  // on évite la saturation
  let peak = 0;
  for (let c = 0; c < 2; c++) for (const v of buf.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  if (peak > 0.89) for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= 0.89 / peak;
  }
  return new File([toWav(buf)], `${def.label}.wav`, { type: 'audio/wav' });
}
