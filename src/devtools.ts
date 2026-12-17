/**
 * Outils de développement (chargés seulement avec `npm run dev`) :
 * fabrique une vidéo de test avec un compteur et un bip, pour essayer l'éditeur sans rushes.
 *   window.__monteur.makeTestVideo(6, '#3d64a3')
 */
import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_MEDIUM } from 'mediabunny';
import { useEditor } from './store';
import { importFiles } from './components/MediaBin';

async function makeTestVideo(seconds = 6, color = '#3d64a3', name = 'test.mp4', w = 640, h = 360) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const video = new CanvasSource(canvas, { codec: 'avc', bitrate: QUALITY_MEDIUM });
  const audio = new AudioBufferSource({ codec: 'aac', bitrate: QUALITY_MEDIUM });
  output.addVideoTrack(video, { frameRate: 30 });
  output.addAudioTrack(audio);
  await output.start();
  for (let f = 0; f < seconds * 30; f++) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 72px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${name} ${(f / 30).toFixed(1)}s`, w / 2, h / 2 + 24);
    await video.add(f / 30, 1 / 30);
  }
  const sr = 48000;
  const buf = new AudioBuffer({ numberOfChannels: 2, length: seconds * sr, sampleRate: sr });
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] = (i % sr) < sr * 0.1 ? 0.3 * Math.sin((2 * Math.PI * 660 * i) / sr) : 0;
  }
  await audio.add(buf);
  await output.finalize();
  const file = new File([output.target.buffer!], name, { type: 'video/mp4' });
  return importFiles([file]);
}

/** Un son de test : une note qui monte, pour vérifier la musique et les fondus. */
async function makeTestAudio(seconds = 8, name = "musique.wav") {
  const sr = 44100;
  const n = seconds * sr;
  const data = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o: number, s: string) => [...s].forEach((ch, i) => data.setUint8(o + i, ch.charCodeAt(0)));
  w(0, "RIFF"); data.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, sr, true); data.setUint32(28, sr * 2, true);
  data.setUint16(32, 2, true); data.setUint16(34, 16, true); w(36, "data"); data.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const beat = (t % 0.5) < 0.12 ? 1 : 0.25;
    data.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * (220 + 30 * t) * t) * 0.4 * beat * 32767), true);
  }
  return importFiles([new File([data.buffer], name, { type: "audio/wav" })]);
}

/** Une image PNG transparente (faux logo) pour tester les incrustations. */
async function makeTestImage(name = 'logo.png', w = 400, h = 200) {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.arc(h / 2, h / 2, h * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${h * 0.32}px sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText('LOGO', h * 1.02, h / 2);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return importFiles([new File([blob], name, { type: 'image/png' })]);
}

(window as unknown as { __monteur: unknown }).__monteur = { useEditor, makeTestVideo, makeTestAudio, makeTestImage };
