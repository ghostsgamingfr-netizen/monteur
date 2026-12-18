import { useEffect, useState } from 'react';
import { useEditor } from './store';
import { Aspect, projectDuration } from './types';
import { importFiles } from './components/MediaBin';
import { LeftPanel } from './components/LeftPanel';
import { Preview } from './components/Preview';
import { Timeline } from './components/Timeline';
import { Inspector } from './components/Inspector';
import { ExportDialog } from './components/ExportDialog';
import { flushSave, startPersistence, useProjectInfo } from './persist';
import { toast } from './toast';
import { Toast } from './components/Toast';
import { ProjectsDialog } from './components/ProjectsDialog';
import { WhatsNew } from './components/WhatsNew';
import { HelpDialog } from './components/HelpDialog';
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

  const projectName = useProjectInfo((s) => s.name);
  const [projects, setProjects] = useState(false);
  const [help, setHelp] = useState(false);

  // Reprise du dernier projet, puis sauvegarde automatique
  useEffect(() => {
    startPersistence(setSaveError)
      .catch((e) => setSaveError(`Impossible de reprendre le projet précédent : ${e instanceof Error ? e.message : e}`))
      .finally(() => setReady(true));
  }, []);

  // Fichiers lâchés n'importe où (hors rushes et timeline, qui ont leur propre dépôt) : on les importe
  // au lieu de laisser le navigateur ouvrir le fichier et quitter le montage.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length || e.defaultPrevented) return; // déjà pris par les rushes ou la timeline
      e.preventDefault();
      importFiles(e.dataTransfer.files).then(() => toast('Ajouté aux rushes'));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  // Raccourcis clavier
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t instanceof Element && t.closest('input, select, textarea, dialog')) return;
      const s = useEditor.getState();
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        e.shiftKey ? s.redo() : s.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        s.redo();
      } else if (mod && e.altKey && k === 'c') {
        e.preventDefault();
        if (s.copyLook()) toast('Effets copiés : sélectionne d’autres clips puis Ctrl+Alt+V');
      } else if (mod && e.altKey && k === 'v') {
        e.preventDefault();
        if (!s.look) toast('Copie d’abord les effets d’un clip (Ctrl+Alt+C)');
        else {
          const n = s.pasteLook();
          toast(n ? `Effets collés sur ${n} clip${n > 1 ? 's' : ''}` : 'Ces effets ne vont pas sur ce genre de clip');
        }
      } else if (mod && k === 'c') {
        const n = s.copySelection();
        if (n) toast(`${n} clip${n > 1 ? 's' : ''} copié${n > 1 ? 's' : ''}`);
      } else if (mod && k === 'x') {
        const n = s.cutSelection();
        if (n) toast(`${n} clip${n > 1 ? 's' : ''} coupé${n > 1 ? 's' : ''} : Ctrl+V pour coller`);
      } else if (mod && k === 'v') {
        if (s.clipboard) {
          e.preventDefault();
          s.paste();
        }
      } else if (mod && k === 'd') {
        e.preventDefault();
        s.duplicateSelection();
      } else if (mod && k === 'a') {
        e.preventDefault();
        s.selectAll();
      } else if (mod) {
        return;
      } else if (e.key === '?') {
        e.preventDefault();
        setHelp(true);
      } else if (e.key === ' ') {
        e.preventDefault();
        s.setPlaying(!s.playing);
      } else if (k === 's') {
        s.split();
      } else if (k === 't') {
        s.addText();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedIds.length > 1) {
        s.deleteClips(s.selectedIds);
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
        <button className="project-btn" onClick={() => setProjects(true)} title="Tes projets : nouveau, ouvrir, dupliquer, enregistrer dans un fichier">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></svg>
          <span>{projectName || 'Projet'}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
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
        <button className="icon-btn" aria-label="Raccourcis, aide et signaler un problème (?)" title="Raccourcis, aide et signaler un problème (?)" onClick={() => setHelp(true)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 014.6 1.3c0 1.7-2.1 2.2-2.1 3.7M12 17.5v.01" /></svg>
        </button>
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

      {projects && <ProjectsDialog onClose={() => setProjects(false)} />}
      <Toast />
      {help && <HelpDialog onClose={() => setHelp(false)} />}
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
        <LeftPanel />
        <Preview />
        <Inspector />
      </main>
      <Timeline />

      {exporting && <ExportDialog onClose={() => setExporting(false)} />}
    </div>
  );
}
