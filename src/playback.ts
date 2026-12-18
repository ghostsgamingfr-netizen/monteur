/**
 * Moteur de l'aperçu : garde un élément <video>/<audio> par clip actif, les cale sur
 * l'horloge de la timeline, règle leur volume via Web Audio et dessine l'image sur un canvas.
 */
import { useEditor } from './store';
import { ASPECT_SIZES, MediaClip, gainAt, isActive, mediaTime, projectDuration, speedOf } from './types';
import { FrameGetter, renderFrame } from './render';
import { cachedBitmap, loadBitmap } from './media';
import { duckEnvelope, duckFactor, voiceChain, voiceKey } from './audiofx';

interface Slot {
  el: HTMLMediaElement;
  mediaId: string;
  gain: GainNode | null;
  src: MediaElementAudioSourceNode | null;
  chain: { input: AudioNode; output: AudioNode } | null;
  chainKey: string;
}

/** Prochaine image : requestAnimationFrame, ou un minuteur si l'onglet est en arrière-plan (rAF y est suspendu). */
function nextFrame(fn: () => void): () => void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    fn();
  };
  const raf = requestAnimationFrame(run);
  const timer = setTimeout(run, 50);
  return () => {
    done = true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
  };
}

let previewMuted = false;
/** Coupe le son de l'aperçu (pendant l'enregistrement d'une voix off). */
export function setPreviewMuted(m: boolean) {
  previewMuted = m;
}

const PRELOAD = 1.0; // on prépare un clip 1 s avant son début
const MAX_DRIFT = 0.25;

export class PreviewEngine {
  private slots = new Map<string, Slot>();
  private free: Slot[] = [];
  private audio: AudioContext | null = null;
  private master: GainNode | null = null;
  private meters: AnalyserNode[] = [];
  private cancelTick: (() => void) | null = null;
  private clockOrigin = 0; // performance.now() quand t = timeOrigin
  private timeOrigin = 0;
  private lastWritten = -1;
  private drawQueued = false;
  playing = false;
  /** appelée après chaque image dessinée (overlay de sélection) */
  onDraw: ((ctx: CanvasRenderingContext2D, W: number, H: number) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {}

  private get state() {
    return useEditor.getState();
  }

  private ensureAudio() {
    if (this.audio) return;
    this.audio = new AudioContext();
    this.master = this.audio.createGain();
    this.master.connect(this.audio.destination);
    // vumètre : un analyseur par canal
    const split = this.audio.createChannelSplitter(2);
    this.master.connect(split);
    this.meters = [0, 1].map((ch) => {
      const a = this.audio!.createAnalyser();
      a.fftSize = 1024;
      split.connect(a, ch);
      return a;
    });
    this.slots.forEach((s) => this.connect(s));
    this.free.forEach((s) => this.connect(s));
  }

  private connect(s: Slot) {
    if (!this.audio || s.gain) return;
    s.src = this.audio.createMediaElementSource(s.el);
    s.gain = this.audio.createGain();
    s.src.connect(s.gain).connect(this.master!);
  }

  /** Branche (ou enlève) le traitement de la voix du clip sur cet élément. */
  private route(s: Slot, clip: MediaClip) {
    const key = voiceKey(clip.voice);
    if (!this.audio || !s.src || !s.gain || s.chainKey === key) return;
    s.src.disconnect();
    s.chain?.output.disconnect();
    s.chain = voiceChain(this.audio, clip.voice);
    if (s.chain) {
      s.src.connect(s.chain.input);
      s.chain.output.connect(s.gain);
    } else s.src.connect(s.gain);
    s.chainKey = key;
  }

  /** Niveaux crêtes gauche/droite (0..1) pour le vumètre. */
  levels(): [number, number] {
    if (!this.meters.length || !this.playing) return [0, 0];
    const buf = new Float32Array(1024);
    return this.meters.map((a) => {
      a.getFloatTimeDomainData(buf);
      let m = 0;
      for (const v of buf) m = Math.max(m, Math.abs(v));
      return m;
    }) as [number, number];
  }

  private slotFor(clip: MediaClip): Slot | null {
    let s = this.slots.get(clip.id);
    if (s) return s;
    const m = this.state.media.find((x) => x.id === clip.mediaId);
    if (!m) return null;
    const i = this.free.findIndex((f) => f.mediaId === m.id);
    if (i >= 0) {
      s = this.free.splice(i, 1)[0];
    } else {
      const el = document.createElement(m.kind === 'video' ? 'video' : 'audio');
      el.preload = 'auto';
      el.preservesPitch = false; // comme à l'export : un ralenti grave le son
      if (el instanceof HTMLVideoElement) el.playsInline = true;
      el.src = m.url;
      el.addEventListener('seeked', () => this.requestDraw());
      el.addEventListener('loadeddata', () => this.requestDraw());
      s = { el, mediaId: m.id, gain: null, src: null, chain: null, chainKey: '' };
      this.connect(s);
    }
    this.slots.set(clip.id, s);
    return s;
  }

  private release(clipId: string) {
    const s = this.slots.get(clipId);
    if (!s) return;
    s.el.pause();
    this.slots.delete(clipId);
    this.free.push(s);
    // on ne garde pas trop d'éléments inutilisés
    while (this.free.length > 6) {
      const old = this.free.shift()!;
      old.el.removeAttribute('src');
      old.el.load();
    }
  }

  /** Cale tous les éléments sur l'instant t. */
  private sync(t: number) {
    const { project, media } = this.state;
    const wanted = new Set<string>();
    const env = duckEnvelope(project, media);
    if (this.master) this.master.gain.value = previewMuted ? 0 : 1;
    for (const c of project.clips) {
      if (c.type !== 'media') continue;
      const m = media.find((x) => x.id === c.mediaId);
      if (!m) continue;
      const active = isActive(c, t);
      const soon = !active && t < c.start && c.start - t < PRELOAD;
      if (!active && !soon) continue;
      if (m.kind === 'image') {
        if (!cachedBitmap(m.id)) loadBitmap(m).then(() => (this.playing ? null : this.requestDraw())).catch(() => {});
        continue;
      }
      wanted.add(c.id);
      const s = this.slotFor(c);
      if (!s) continue;
      const el = s.el;
      const rate = speedOf(c);
      if (el.playbackRate !== rate) el.playbackRate = rate;
      const target = active ? mediaTime(c, t - c.start) : c.in;
      const g = active ? gainAt(project, c, t - c.start) * duckFactor(c, t, env) : 0;
      this.route(s, c);
      if (s.gain) s.gain.gain.value = g;
      else el.volume = Math.min(1, g);

      if (this.playing && active) {
        if (el.paused) {
          el.currentTime = target;
          el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - target) > MAX_DRIFT) {
          el.currentTime = target;
        }
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - target) > 0.02) el.currentTime = target;
      }
    }
    for (const id of [...this.slots.keys()]) if (!wanted.has(id)) this.release(id);
  }

  private getFrame: FrameGetter = (clip) => {
    const bmp = cachedBitmap(clip.mediaId);
    if (bmp) return { img: bmp, w: bmp.width, h: bmp.height };
    const s = this.slots.get(clip.id);
    const el = s?.el;
    if (!(el instanceof HTMLVideoElement) || el.readyState < 2 || !el.videoWidth) return null;
    return { img: el, w: el.videoWidth, h: el.videoHeight };
  };

  draw() {
    this.drawQueued = false;
    const { project, playhead } = this.state;
    const ctx = this.canvas.getContext('2d')!;
    const { w: W, h: H } = ASPECT_SIZES[project.aspect];
    const k = this.canvas.width / W;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const t = this.playing ? this.now() : playhead;
    renderFrame(ctx, project, t, W, H, this.getFrame, this.playing ? null : this.state.selectedClipId);
    this.onDraw?.(ctx, W, H);
  }

  requestDraw() {
    if (this.drawQueued || this.playing) return;
    this.drawQueued = true;
    nextFrame(() => this.draw());
  }

  /** À l'arrêt : se placer sur la tête de lecture. */
  refresh() {
    if (this.playing) return;
    this.sync(this.state.playhead);
    this.requestDraw();
  }

  private now() {
    return this.timeOrigin + (performance.now() - this.clockOrigin) / 1000;
  }

  play() {
    if (this.playing) return;
    this.ensureAudio();
    this.audio?.resume();
    this.playing = true;
    this.timeOrigin = this.state.playhead;
    this.clockOrigin = performance.now();
    this.lastWritten = this.timeOrigin;
    const tick = () => {
      if (!this.playing) return;
      const s = this.state;
      // la tête de lecture a été déplacée pendant la lecture
      if (Math.abs(s.playhead - this.lastWritten) > 1e-3) {
        this.timeOrigin = s.playhead;
        this.clockOrigin = performance.now();
      }
      const total = projectDuration(s.project);
      let t = this.now();
      if (t >= total) {
        t = total;
        this.lastWritten = t;
        s.seek(t);
        s.setPlaying(false);
        return;
      }
      this.sync(t);
      this.draw();
      this.lastWritten = t;
      s.seek(t);
      this.cancelTick = nextFrame(tick);
    };
    this.cancelTick = nextFrame(tick);
  }

  pause() {
    this.playing = false;
    this.cancelTick?.();
    this.slots.forEach((s) => s.el.pause());
    this.refresh();
  }

  destroy() {
    this.pause();
    [...this.slots.values(), ...this.free].forEach((s) => {
      s.el.removeAttribute('src');
      s.el.load();
    });
    this.slots.clear();
    this.free = [];
    this.audio?.close();
  }
}

