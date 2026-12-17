/**
 * Images du montage à un instant donné, rendues comme à l'export (pour que Claude vérifie son travail).
 */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { ASPECT_SIZES, MediaClip, MediaItem, Project, isActive, mediaTime } from '../types';
import { Frame, renderFrame } from '../render';
import { loadBitmap } from '../media';

async function canvasToB64(c: OffscreenCanvas): Promise<string> {
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function renderStills(p: Project, media: MediaItem[], times: number[], maxSide = 640): Promise<{ time: number; data: string }[]> {
  const { w: W, h: H } = ASPECT_SIZES[p.aspect];
  const k = maxSide / Math.max(W, H);
  const canvas = new OffscreenCanvas(Math.round(W * k), Math.round(H * k));
  const ctx = canvas.getContext('2d')!;
  const inputs = new Map<string, Input>();
  const out: { time: number; data: string }[] = [];
  try {
    for (const t of times) {
      const frames = new Map<string, Frame>();
      for (const c of p.clips) {
        if (c.type !== 'media' || !isActive(c, t)) continue;
        const m = media.find((x) => x.id === c.mediaId);
        if (!m || m.kind === 'audio') continue;
        if (m.kind === 'image') {
          const b = await loadBitmap(m);
          frames.set(c.id, { img: b, w: b.width, h: b.height });
          continue;
        }
        let input = inputs.get(m.id);
        if (!input) {
          input = new Input({ source: new BlobSource(m.file), formats: ALL_FORMATS });
          inputs.set(m.id, input);
        }
        const track = await input.getPrimaryVideoTrack();
        if (!track) continue;
        const w = await new CanvasSink(track).getCanvas(mediaTime(c as MediaClip, t - c.start));
        if (w) frames.set(c.id, { img: w.canvas, w: w.canvas.width, h: w.canvas.height });
      }
      ctx.setTransform(k, 0, 0, k, 0, 0);
      renderFrame(ctx, p, t, W, H, (c) => frames.get(c.id) ?? null);
      out.push({ time: t, data: await canvasToB64(canvas) });
    }
  } finally {
    inputs.forEach((i) => i.dispose());
  }
  return out;
}
