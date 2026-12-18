import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store';
import { ASPECT_SIZES, formatTime, projectDuration } from '../types';
import { exportProject, isCancelled } from '../export';

type Phase = { kind: 'idle' } | { kind: 'running'; ratio: number; step: string } | { kind: 'done'; url: string; size: number } | { kind: 'error'; message: string };

const QUALITIES = { '1080': 1, '720': 720 / 1080 } as const;

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const project = useEditor((s) => s.project);
  const aspect = project.aspect;

  const [quality, setQuality] = useState<keyof typeof QUALITIES>('1080');
  const [fps, setFps] = useState(30);
  const [normalize, setNormalize] = useState(() => localStorage.getItem('monteur.normaliser') !== 'non');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const abort = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const base = ASPECT_SIZES[aspect];
  const k = QUALITIES[quality];
  // les encodeurs veulent des dimensions paires
  const width = Math.round((base.w * k) / 2) * 2;
  const height = Math.round((base.h * k) / 2) * 2;

  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
    return () => {
      abort.current?.abort();
    };
  }, []);

  useEffect(() => () => {
    if (phase.kind === 'done') URL.revokeObjectURL(phase.url);
  }, [phase]);

  const start = async () => {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase({ kind: 'running', ratio: 0, step: 'Préparation' });
    try {
      const { media } = useEditor.getState();
      const blob = await exportProject({
        project,
        media,
        width,
        height,
        fps,
        normalize,
        signal: ctrl.signal,
        onProgress: (ratio, step) => setPhase({ kind: 'running', ratio, step }),
      });
      setPhase({ kind: 'done', url: URL.createObjectURL(blob), size: blob.size });
    } catch (e) {
      if (isCancelled(e)) setPhase({ kind: 'idle' });
      else setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const close = () => {
    abort.current?.abort();
    onClose();
  };

  return (
    <dialog ref={dialogRef} className="export-dialog" onCancel={(e) => { e.preventDefault(); close(); }}>
      <h2>Exporter la vidéo</h2>
      <p className="muted">
        Durée {formatTime(projectDuration(project))} · format {aspect} · rendu dans ton navigateur, rien n'est envoyé sur internet.
      </p>

      <div className="field-row">
        <label>
          Qualité
          <select value={quality} disabled={phase.kind === 'running'} onChange={(e) => setQuality(e.target.value as keyof typeof QUALITIES)}>
            <option value="1080">Haute ({ASPECT_SIZES[aspect].w}×{ASPECT_SIZES[aspect].h})</option>
            <option value="720">Moyenne ({Math.round((base.w * 720) / 2160) * 2}×{Math.round((base.h * 720) / 2160) * 2})</option>
          </select>
        </label>
        <label>
          Images par seconde
          <select value={fps} disabled={phase.kind === 'running'} onChange={(e) => setFps(Number(e.target.value))}>
            <option value={24}>24</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </label>
      </div>

      <label className="check-row">
        <input
          type="checkbox"
          checked={normalize}
          disabled={phase.kind === 'running'}
          onChange={(e) => {
            setNormalize(e.target.checked);
            localStorage.setItem('monteur.normaliser', e.target.checked ? 'oui' : 'non');
          }}
        />
        <span>
          Volume homogène <span className="muted small">(−14 LUFS, le niveau attendu par TikTok, Instagram et YouTube)</span>
        </span>
      </label>

      {phase.kind === 'running' && (
        <div className="progress-box">
          <div className="progress-head">
            <span>{phase.step}</span>
            <span>{Math.round(phase.ratio * 100)} %</span>
          </div>
          <div className="progress"><div style={{ width: `${phase.ratio * 100}%` }} /></div>
        </div>
      )}
      {phase.kind === 'error' && <div className="errors" role="alert">Export impossible : {phase.message}</div>}
      {phase.kind === 'done' && (
        <div className="done-box">
          Vidéo prête ({(phase.size / 1e6).toFixed(1)} Mo).
          <video src={phase.url} controls />
        </div>
      )}

      <div className="dialog-actions">
        <button className="btn ghost" onClick={close}>
          {phase.kind === 'running' ? 'Annuler' : 'Fermer'}
        </button>
        {phase.kind === 'done' ? (
          <a className="btn primary" href={phase.url} download="montage.mp4">
            Télécharger le MP4
          </a>
        ) : (
          <button className="btn primary" onClick={start} disabled={phase.kind === "running" || !projectDuration(project)}>
            {phase.kind === 'error' ? 'Réessayer' : 'Lancer l’export'}
          </button>
        )}
      </div>
    </dialog>
  );
}
