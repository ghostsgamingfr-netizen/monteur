/**
 * Reconnaissance de la parole (Whisper) dans un Web Worker, pour ne pas figer l'interface.
 * Le modèle est téléchargé une fois depuis Hugging Face, puis gardé en cache par le navigateur.
 */
import { pipeline } from '@huggingface/transformers';

type Asr = (audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string; chunks?: { text: string; timestamp: [number, number | null] }[] }>;

const MODEL = 'onnx-community/whisper-base';
let asr: Promise<Asr> | null = null;

function load(): Promise<Asr> {
  if (!asr) {
    const progress_callback = (e: { status: string; file?: string; progress?: number; loaded?: number; total?: number }) => {
      if (e.status === 'progress') self.postMessage({ type: 'progress', file: e.file, progress: e.progress ?? 0 });
    };
    const make = (device: 'webgpu' | 'wasm') =>
      pipeline('automatic-speech-recognition', MODEL, {
        device,
        dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
        progress_callback,
      }) as unknown as Promise<Asr>;
    const hasGpu = 'gpu' in navigator;
    asr = (hasGpu ? make('webgpu').catch(() => make('wasm')) : make('wasm')).catch((e) => {
      asr = null;
      throw e;
    });
  }
  return asr;
}

self.onmessage = async (ev: MessageEvent<{ id: number; audio: Float32Array; language: string }>) => {
  const { id, audio, language } = ev.data;
  try {
    const run = await load();
    self.postMessage({ type: 'status', id, status: 'transcribing' });
    const out = await run(audio, { language, task: 'transcribe', return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 });
    self.postMessage({ type: 'done', id, chunks: out.chunks ?? [{ text: out.text, timestamp: [0, audio.length / 16000] }] });
  } catch (e) {
    self.postMessage({ type: 'error', id, message: e instanceof Error ? e.message : String(e) });
  }
};
