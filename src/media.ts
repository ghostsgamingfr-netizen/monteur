import { ALL_FORMATS, AudioBufferSink, BlobSource, CanvasSink, Input, InputAudioTrack } from 'mediabunny';
import { IMAGE_DURATION, MediaItem, uid } from './types';

export const PEAKS_PER_SEC = 50;

async function canvasToBlob(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob | null> {
  return canvas instanceof HTMLCanvasElement
    ? new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.8))
    : canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

/** Amplitude maximale par tranche de 1/50 s, pour dessiner la forme d'onde. */
async function computePeaks(track: InputAudioTrack, duration: number): Promise<Float32Array> {
  const peaks = new Float32Array(Math.max(1, Math.ceil(duration * PEAKS_PER_SEC)));
  const sink = new AudioBufferSink(track);
  for await (const { buffer, timestamp } of sink.buffers()) {
    const data = buffer.getChannelData(0);
    const sr = buffer.sampleRate;
    const step = Math.max(1, Math.floor(sr / PEAKS_PER_SEC / 8)); // on n'a pas besoin de tous les échantillons
    for (let i = 0; i < data.length; i += step) {
      const idx = Math.floor((timestamp + i / sr) * PEAKS_PER_SEC);
      if (idx < 0 || idx >= peaks.length) continue;
      const v = Math.abs(data[i]);
      if (v > peaks[idx]) peaks[idx] = v;
    }
  }
  // normalisation pour que les sons faibles restent visibles
  let max = 0;
  for (const v of peaks) max = Math.max(max, v);
  if (max > 0) for (let i = 0; i < peaks.length; i++) peaks[i] /= max;
  return peaks;
}

// ——— Images fixes ———

const bitmaps = new Map<string, ImageBitmap>();
const loading = new Map<string, Promise<ImageBitmap>>();

/** Image décodée d'un média image (gardée en mémoire). */
export function loadBitmap(m: MediaItem): Promise<ImageBitmap> {
  const ready = bitmaps.get(m.id);
  if (ready) return Promise.resolve(ready);
  let p = loading.get(m.id);
  if (!p) {
    p = createImageBitmap(m.file).then((b) => {
      bitmaps.set(m.id, b);
      loading.delete(m.id);
      return b;
    });
    loading.set(m.id, p);
  }
  return p;
}
/** Version immédiate : null tant que l'image n'est pas décodée. */
export const cachedBitmap = (id: string) => bitmaps.get(id) ?? null;

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
export const isImageFile = (f: File) => f.type.startsWith('image/') || IMAGE_EXT.test(f.name);

async function importImage(file: File): Promise<MediaItem> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error("cette image ne peut pas être lue par ce navigateur");
  }
  const scale = Math.min(1, 192 / bmp.width, 108 / bmp.height);
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  const thumbBlob = await c.convertToBlob({ type: 'image/png' });
  const id = uid();
  bitmaps.set(id, bmp);
  return {
    id,
    kind: 'image',
    file,
    url: URL.createObjectURL(file),
    name: file.name,
    duration: IMAGE_DURATION,
    width: bmp.width,
    height: bmp.height,
    hasAudio: false,
    thumb: URL.createObjectURL(thumbBlob),
    thumbBlob,
    peaks: null,
    peaksPerSec: PEAKS_PER_SEC,
  };
}

// ——— Analyse (tempo, sous-titres, Claude) ———

/** Son d'un média, mixé en mono et rééchantillonné, entre deux instants. */
export async function decodeMono(m: MediaItem, sampleRate: number, from = 0, to = m.duration): Promise<Float32Array> {
  const input = new Input({ source: new BlobSource(m.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error(`${m.name} n'a pas de son`);
    const len = Math.max(1, Math.ceil((to - from) * sampleRate));
    const octx = new OfflineAudioContext(1, len, sampleRate);
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(from, to)) {
      const node = octx.createBufferSource();
      node.buffer = buffer;
      node.connect(octx.destination);
      const at = timestamp - from;
      if (at >= 0) node.start(at);
      else if (-at < buffer.duration) node.start(0, -at);
    }
    const out = await octx.startRendering();
    return out.getChannelData(0);
  } finally {
    input.dispose();
  }
}

/** Quelques images d'un rush, en JPEG base64 (pour que Claude puisse les regarder). */
export async function grabFrames(m: MediaItem, times: number[], maxSide = 384): Promise<{ time: number; data: string }[]> {
  const toB64 = async (canvas: HTMLCanvasElement | OffscreenCanvas) => {
    const blob = await canvasToBlob(canvas);
    if (!blob) return '';
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  if (m.kind === 'image') {
    const bmp = await loadBitmap(m);
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#808080'; // fond gris pour voir la transparence
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    return [{ time: 0, data: await toB64(c) }];
  }
  if (m.kind !== 'video') return [];
  const input = new Input({ source: new BlobSource(m.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const k = Math.min(1, maxSide / Math.max(m.width, m.height));
    const sink = new CanvasSink(track, { width: Math.max(2, Math.round(m.width * k)), height: Math.max(2, Math.round(m.height * k)), fit: 'fill' });
    const out: { time: number; data: string }[] = [];
    for (const t of times) {
      const w = await sink.getCanvas(Math.max(0, Math.min(t, m.duration - 0.01)));
      if (w) out.push({ time: t, data: await toB64(w.canvas) });
    }
    return out;
  } finally {
    input.dispose();
  }
}

/** Lit un fichier vidéo, audio ou image : durée, taille, son, miniature et forme d'onde. */
export async function importMediaFile(file: File): Promise<MediaItem> {
  if (isImageFile(file)) return importImage(file);
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if (!video && !audio) throw new Error("ce fichier n'est ni une vidéo ni un son");
    if (video && !(await video.canDecode())) throw new Error('le format vidéo de ce fichier ne peut pas être lu par ce navigateur');
    const audioOk = !!audio && (await audio.canDecode());
    if (!video && !audioOk) throw new Error('le format audio de ce fichier ne peut pas être lu par ce navigateur');
    const duration = await input.computeDuration();

    let thumbBlob: Blob | null = null;
    if (video) {
      try {
        const sink = new CanvasSink(video, { width: 192, height: 108, fit: 'cover' });
        const wrapped = await sink.getCanvas(Math.min(duration * 0.1, 1));
        if (wrapped) thumbBlob = await canvasToBlob(wrapped.canvas);
      } catch {
        // pas de miniature : ce n'est pas bloquant
      }
    }

    let peaks: Float32Array | null = null;
    if (audioOk) {
      try {
        peaks = await computePeaks(audio!, duration);
      } catch {
        peaks = null;
      }
    }

    return {
      id: uid(),
      kind: video ? 'video' : 'audio',
      file,
      url: URL.createObjectURL(file),
      name: file.name,
      duration,
      width: video?.displayWidth ?? 0,
      height: video?.displayHeight ?? 0,
      hasAudio: audioOk,
      thumb: thumbBlob ? URL.createObjectURL(thumbBlob) : '',
      thumbBlob,
      peaks,
      peaksPerSec: PEAKS_PER_SEC,
    };
  } finally {
    input.dispose();
  }
}
