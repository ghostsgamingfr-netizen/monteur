/**
 * Transcription d'un rush (sous-titres automatiques), avec Whisper dans le navigateur.
 */
import { decodeMono } from './media';
import { MediaItem, TranscriptSegment } from './types';

let worker: Worker | null = null;
let nextId = 1;

export type TranscribeProgress = (step: string, ratio: number | null) => void;

export async function transcribe(m: MediaItem, onProgress: TranscribeProgress = () => {}, language = 'french'): Promise<TranscriptSegment[]> {
  if (!m.hasAudio) throw new Error(`${m.name} n'a pas de son`);
  onProgress('Lecture du son', null);
  const audio = await decodeMono(m, 16000);
  worker ??= new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  const id = nextId++;
  onProgress('Chargement du modèle de reconnaissance (une seule fois)', null);
  const chunks = await new Promise<{ text: string; timestamp: [number, number | null] }[]>((resolve, reject) => {
    const files = new Map<string, number>();
    const onMsg = (ev: MessageEvent) => {
      const d = ev.data;
      if (d.type === 'progress') {
        files.set(d.file ?? '', d.progress ?? 0);
        const vals = [...files.values()];
        onProgress('Téléchargement du modèle', vals.reduce((a, b) => a + b, 0) / vals.length / 100);
        return;
      }
      if (d.id !== id) return;
      if (d.type === 'status') onProgress('Transcription en cours', null);
      else {
        w.removeEventListener('message', onMsg);
        if (d.type === 'done') resolve(d.chunks);
        else reject(new Error(d.message));
      }
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, audio, language }, [audio.buffer]);
  });
  return chunks
    .map((c) => ({
      start: Math.round(c.timestamp[0] * 100) / 100,
      end: Math.round((c.timestamp[1] ?? Math.min(m.duration, c.timestamp[0] + 3)) * 100) / 100,
      text: c.text.trim(),
    }))
    // pas de parole : « ... », « [Musique] », « (rires) »…
    .filter((s) => /\p{L}/u.test(s.text) && !/^[[(*♪].*[\])*♪]$/u.test(s.text) && s.end > s.start);
}
