import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  WrappedCanvas,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
import { MediaClip, MediaItem, Project, clipDuration, gainAt, isActive, mediaTime, projectDuration, speedOf } from './types';
import { Frame, renderFrame } from './render';
import { loadBitmap } from './media';
import { duckEnvelope, duckFactor, normalizeLoudness, voiceChain } from './audiofx';

export interface ExportOptions {
  project: Project;
  media: MediaItem[];
  width: number;
  height: number;
  fps: number;
  onProgress: (ratio: number, step: string) => void;
  signal: AbortSignal;
  /** ramène le son à -14 LUFS (volume standard des réseaux) */
  normalize?: boolean;
}

const SAMPLE_RATE = 48000;
const GAIN_POINTS_PER_SEC = 60;

class Cancelled extends Error {}
export const isCancelled = (e: unknown) => e instanceof Cancelled;

/** Charge les polices utilisées par les textes avant de dessiner. */
async function loadFonts(p: Project) {
  const fonts = new Set(p.clips.flatMap((c) => (c.type === 'text' ? [`${c.style.weight} 40px "${c.style.font}"`] : [])));
  await Promise.all([...fonts].map((f) => document.fonts.load(f).catch(() => null)));
  await document.fonts.ready;
}

/**
 * Rend le projet en MP4, entièrement dans le navigateur (WebCodecs via Mediabunny).
 * Images : même compositeur que l'aperçu. Son : mixage de toutes les pistes dans un OfflineAudioContext.
 */
export async function exportProject(opts: ExportOptions): Promise<Blob> {
  const { project, media, fps, onProgress, signal } = opts;
  const W = opts.width;
  const H = opts.height;
  const total = projectDuration(project);
  if (total <= 0) throw new Error('La timeline est vide.');
  const check = () => {
    if (signal.aborted) throw new Cancelled('Export annulé');
  };

  const inputs = new Map<string, Input>();
  const inputFor = (m: MediaItem) => {
    let i = inputs.get(m.id);
    if (!i) {
      i = new Input({ source: new BlobSource(m.file), formats: ALL_FORMATS });
      inputs.set(m.id, i);
    }
    return i;
  };
  const mediaOf = (c: MediaClip) => {
    const m = media.find((x) => x.id === c.mediaId);
    if (!m) throw new Error('Un clip pointe vers un média supprimé.');
    return m;
  };

  let output: Output | null = null;
  try {
    await loadFonts(project);

    // ——— 1. Mixage du son ———
    onProgress(0, 'Mixage du son');
    const audible = project.clips.filter((c): c is MediaClip => c.type === 'media' && mediaOf(c).hasAudio && c.volume > 0 && !c.audioDetached);
    let mix: AudioBuffer | null = null;
    if (audible.length) {
      const octx = new OfflineAudioContext(2, Math.ceil(total * SAMPLE_RATE), SAMPLE_RATE);
      const env = duckEnvelope(project, media);
      for (const c of audible) {
        const track = await inputFor(mediaOf(c)).getPrimaryAudioTrack();
        if (!track) continue;
        const d = clipDuration(c);
        // courbe de volume (fondus, transitions, piste coupée)
        const n = Math.max(2, Math.ceil(d * GAIN_POINTS_PER_SEC));
        const curve = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const lt = (d * i) / (n - 1);
          curve[i] = gainAt(project, c, lt) * duckFactor(c, c.start + lt, env);
        }
        if (curve.every((v) => v === 0)) continue;
        const gain = octx.createGain();
        gain.gain.value = curve[0];
        gain.gain.setValueCurveAtTime(curve, c.start, d);
        gain.connect(octx.destination);
        const chain = voiceChain(octx, c.voice);
        if (chain) chain.output.connect(gain);
        const input = chain ? chain.input : gain;

        const sink = new AudioBufferSink(track);
        const rate = speedOf(c);
        for await (const { buffer, timestamp } of sink.buffers(c.in, c.out)) {
          check();
          const from = Math.max(timestamp, c.in);
          const skip = from - timestamp;
          const dur = Math.min(buffer.duration - skip, c.out - from);
          if (dur <= 0) continue;
          const node = octx.createBufferSource();
          node.buffer = buffer;
          node.playbackRate.value = rate; // ralenti / accéléré (le son change de hauteur)
          node.connect(input);
          node.start(c.start + (from - c.in) / rate, skip, dur);
        }
      }
      mix = await octx.startRendering();
      check();
      if (opts.normalize) {
        onProgress(0, 'Volume homogène');
        mix = await normalizeLoudness(mix);
        check();
      }
    }

    // ——— 2. Encodeur ———
    const videoCodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H });
    if (!videoCodec) throw new Error('Ce navigateur ne sait pas encoder de vidéo. Essaie avec Chrome ou Edge à jour.');
    const audioCodec = mix ? await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: SAMPLE_RATE }) : null;

    output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    const videoSource = new CanvasSource(canvas, { codec: videoCodec, bitrate: QUALITY_HIGH });
    output.addVideoTrack(videoSource, { frameRate: fps });
    let audioSource: AudioBufferSource | null = null;
    if (mix && audioCodec) {
      audioSource = new AudioBufferSource({ codec: audioCodec, bitrate: QUALITY_HIGH });
      output.addAudioTrack(audioSource);
    }
    await output.start();

    let audioSent = 0;
    const sendAudioUntil = async (t: number) => {
      if (!audioSource || !mix) return;
      while (audioSent < Math.min(t, total)) {
        const end = Math.min(audioSent + 1, total);
        const from = Math.round(audioSent * SAMPLE_RATE);
        const to = Math.min(Math.round(end * SAMPLE_RATE), mix.length);
        if (to > from) {
          const chunk = new AudioBuffer({ numberOfChannels: 2, length: to - from, sampleRate: SAMPLE_RATE });
          for (let ch = 0; ch < 2; ch++) chunk.copyToChannel(mix.getChannelData(ch).subarray(from, to), ch);
          await audioSource.add(chunk);
        }
        audioSent = end;
      }
    };

    // ——— 3. Images ———
    // Chaque clip vidéo a son propre décodeur, qui avance image par image tant que le clip est visible.
    const totalFrames = Math.max(1, Math.round(total * fps));
    // tous les clips vidéo ou image (piste principale et incrustations)
    const visualClips = project.clips.filter((c): c is MediaClip => c.type === 'media' && mediaOf(c).kind !== 'audio');
    const videoClips = visualClips.filter((c) => mediaOf(c).kind === 'video');
    const stills = new Map<string, Frame>();
    for (const c of visualClips) {
      const m = mediaOf(c);
      if (m.kind === 'image' && !stills.has(m.id)) {
        const bmp = await loadBitmap(m);
        stills.set(m.id, { img: bmp, w: bmp.width, h: bmp.height });
      }
    }
    type Reader = { it: AsyncIterator<WrappedCanvas | null>; current: WrappedCanvas | null };
    const readers = new Map<string, Reader>();
    const frameOf = new Map<string, Frame | null>();

    const openReader = async (c: MediaClip): Promise<Reader> => {
      const track = await inputFor(mediaOf(c)).getPrimaryVideoTrack();
      if (!track) throw new Error(`${mediaOf(c).name} n'a pas de piste vidéo.`);
      const sink = new CanvasSink(track, { poolSize: 3 });
      const stamps: number[] = [];
      for (let f = Math.max(0, Math.floor(c.start * fps) - 1); f <= Math.ceil((c.start + clipDuration(c)) * fps) + 1; f++) {
        if (isActive(c, f / fps)) stamps.push(mediaTime(c, f / fps - c.start));
      }
      return { it: sink.canvasesAtTimestamps(stamps)[Symbol.asyncIterator](), current: null };
    };

    for (let f = 0; f < totalFrames; f++) {
      check();
      const t = f / fps;
      frameOf.clear();
      for (const c of videoClips) {
        if (!isActive(c, t)) {
          const r = readers.get(c.id);
          if (r && t >= c.start) {
            await r.it.return?.();
            readers.delete(c.id);
          }
          continue;
        }
        let r = readers.get(c.id);
        if (!r) {
          r = await openReader(c);
          readers.set(c.id, r);
        }
        const next = await r.it.next();
        if (!next.done) r.current = next.value;
        const w = r.current;
        frameOf.set(c.id, w ? { img: w.canvas, w: w.canvas.width, h: w.canvas.height } : null);
      }
      renderFrame(ctx, project, t, W, H, (c) => stills.get(c.mediaId) ?? frameOf.get(c.id) ?? null);
      await videoSource.add(t, 1 / fps);
      await sendAudioUntil(t + 1 / fps + 0.5);
      if (f % 5 === 0) onProgress(f / totalFrames, 'Rendu des images');
    }
    for (const r of readers.values()) await r.it.return?.();
    await sendAudioUntil(total);

    onProgress(1, 'Finalisation');
    await output.finalize();
    const buffer = (output.target as BufferTarget).buffer;
    if (!buffer) throw new Error("L'export n'a rien produit.");
    return new Blob([buffer], { type: 'video/mp4' });
  } catch (e) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => {});
    throw e;
  } finally {
    inputs.forEach((i) => i.dispose());
  }
}
