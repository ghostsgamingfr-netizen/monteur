/**
 * Analyses longues (tempo, transcription) : une seule à la fois par rush,
 * progression visible partout, résultat rangé dans les infos du rush.
 */
import { create } from 'zustand';
import { useEditor } from './store';
import { detectBeats } from './beat';
import { transcribe } from './transcribe';
import { TranscriptSegment } from './types';

export interface Job {
  label: string;
  ratio: number | null;
}

export const useJobs = create<{ jobs: Record<string, Job> }>(() => ({ jobs: {} }));

const running = new Map<string, Promise<unknown>>();

function setJob(key: string, job: Job | null) {
  useJobs.setState((s) => {
    const jobs = { ...s.jobs };
    if (job) jobs[key] = job;
    else delete jobs[key];
    return { jobs };
  });
}

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const cur = running.get(key) as Promise<T> | undefined;
  if (cur) return cur;
  const p = fn().finally(() => {
    running.delete(key);
    setJob(key, null);
  });
  running.set(key, p);
  return p;
}

const mediaById = (id: string) => {
  const m = useEditor.getState().media.find((x) => x.id === id);
  if (!m) throw new Error('rush introuvable');
  return m;
};

export const beatJobKey = (id: string) => `beats:${id}`;
export const speechJobKey = (id: string) => `speech:${id}`;

export function analyzeBeats(mediaId: string): Promise<{ bpm: number; beats: number[] }> {
  return once(beatJobKey(mediaId), async () => {
    setJob(beatJobKey(mediaId), { label: 'Détection du tempo', ratio: null });
    const r = await detectBeats(mediaById(mediaId));
    useEditor.getState().updateRush(mediaId, { bpm: r.bpm, beats: r.beats });
    return r;
  });
}

export function analyzeSpeech(mediaId: string): Promise<TranscriptSegment[]> {
  return once(speechJobKey(mediaId), async () => {
    setJob(speechJobKey(mediaId), { label: 'Préparation', ratio: null });
    const segs = await transcribe(mediaById(mediaId), (label, ratio) => setJob(speechJobKey(mediaId), { label, ratio }));
    useEditor.getState().updateRush(mediaId, { transcript: segs });
    return segs;
  });
}
