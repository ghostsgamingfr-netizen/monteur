import { useEffect, useState } from 'react';
import { useEditor } from './store';
import { Aspect, projectDuration } from './types';
import { MediaBin } from './components/MediaBin';
import { Preview } from './components/Preview';
import { Timeline } from './components/Timeline';
import { Inspector } from './components/Inspector';
import { ExportDialog } from './components/ExportDialog';
import { clearSaved, flushSave, loadSaved, startAutosave } from './persist';
import { WhatsNew } from './components/WhatsNew';
import { APP_VERSION, unseenReleases, useUpdateCheck } from './version';

const ASPECTS: Aspect[] = ['9:16', '1:1', '16:9'];
const supported = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';

export default function App() {
  const aspect = useEditor((s) => s.project.aspect);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const hasClips = useEditor((s) => projectDuration(s.project) > 0);
  const { setAspect, undo, redo } = useEditor.getState();
  const [exporting, setExporting] = useState(false);
  const [ready, setReady] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // après une mise à jour, montre une fois ce qui a changé
  const [news, setNews] = useState<'all' | ReturnType<typeof unseenReleases> | null>(() => {
    const r = unseenReleases();
    return r.length ? r : null;
  });
  const remote = useUpdateCheck();

  // Reprise du dernier projet, puis sauvegarde automatique
  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    loadSaved()
      .then((saved) => {
        if (!cancelled && saved) useEditor.getState().loadProject(saved.project, saved.media);
      })
      .catch((e) => setSaveError(`Impossible de reprendre le projet précédent : ${e instanceof Error ? e.message : e}`))
      .finally(() => {
        if (cancelled) return;
        stop = startAutosave(setSaveError);
        setReady(true);
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  // Raccourcis clavier
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, select, textarea, dialog')) return;
      const s = useEditor.getState();
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        e.shiftKey ? s.redo() : s.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        s.redo();
      } else if (mod) {
        return;
      } else if (e.key === ' ') {
        e.preventDefault();
        s.setPlaying(!s.playing);
      } else if (k === 's') {
        s.split();
      } else if (k === 't') {
        s.addText();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedClipId) {
        s.deleteClip(s.selectedClipId);
      } else if (e.key === 'Escape') {
        s.select(null);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 1 / 30;
        s.seek(s.playhead + (e.key === 'ArrowLeft' ? -step : step));
      } else if (e.key === 'Home') {
        s.seek(0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Empêche le navigateur d'ouvrir un fichier lâché à côté des zones prévues
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  const newProject = async () => {
    if (!window.confirm('Commencer un nouveau projet ? Le montage actuel et ses fichiers importés seront effacés de ce navigateur.')) return;
    useEditor.getState().newProject();
    await clearSaved().catch(() => {});
  };

  if (!ready) return <div className="loading">Chargement du projet…</div>;

  const update = async () => {
    await flushSave().catch(() => {});
    location.reload();
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">Monteur</div>
        <button className="version-btn" onClick={() => setNews('all')} title="Voir les nouveautés de chaque version">
          v{APP_VERSION}
        </button>
        <div className="divider" />
        <button className="link-btn" onClick={newProject}>
          Nouveau projet
        </button>
        <span className="muted small">Sauvegarde automatique dans ce navigateur</span>
        <div className="spacer" />
        <div className="segmented" role="group" aria-label="Format de la vidéo">
          {ASPECTS.map((a) => (
            <button key={a} className={a === aspect ? 'on' : ''} aria-pressed={a === aspect} onClick={() => setAspect(a)}>
              {a}
            </button>
          ))}
        </div>
        <button className="icon-btn" aria-label="Annuler (Ctrl+Z)" title="Annuler (Ctrl+Z)" onClick={undo} disabled={!canUndo}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 14L4 9l5-5" /><path d="M4 9h11a5 5 0 010 10h-3" /></svg>
        </button>
        <button className="icon-btn" aria-label="Rétablir (Ctrl+Y)" title="Rétablir (Ctrl+Y)" onClick={redo} disabled={!canRedo}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 14l5-5-5-5" /><path d="M20 9H9a5 5 0 000 10h3" /></svg>
        </button>
        <button className="btn primary" onClick={() => setExporting(true)} disabled={!hasClips || !supported}>
          Exporter
        </button>
      </header>

      {remote && (
        <div className="banner update" role="status">
          <span>
            <b>La version {remote.version} est disponible.</b>
            {remote.notes.length ? ` ${remote.notes.slice(0, 2).join(' · ')}${remote.notes.length > 2 ? '…' : ''}` : ''}
          </span>
          <div className="spacer" />
          <button className="btn primary small-btn" onClick={update}>
            Mettre à jour
          </button>
        </div>
      )}

      {news && <WhatsNew releases={news === 'all' ? undefined : news} onClose={() => setNews(null)} />}

      {!supported && (
        <div className="banner" role="alert">
          Ton navigateur ne gère pas WebCodecs : l'import et l'export ne marcheront pas. Utilise Chrome ou Edge à jour.
        </div>
      )}
      {saveError && (
        <div className="banner" role="alert">
          {saveError}
          <button className="link-btn" onClick={() => setSaveError(null)}>
            Fermer
          </button>
        </div>
      )}

      <main className="workspace">
        <MediaBin />
        <Preview />
        <Inspector />
      </main>
      <Timeline />

      {exporting && <ExportDialog onClose={() => setExporting(false)} />}
    </div>
  );
}
