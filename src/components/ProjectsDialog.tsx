import { useEffect, useRef, useState } from 'react';
import {
  ProjectMeta,
  createProject,
  deleteProject,
  duplicateProject,
  exportProjectFile,
  importProjectFile,
  listProjects,
  openProject,
  projectThumb,
  renameProject,
  useProjectInfo,
} from '../persist';
import { formatTime } from '../types';

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const sizeLabel = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`);

export function ProjectsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const currentId = useProjectInfo((s) => s.id);
  const [list, setList] = useState<ProjectMeta[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => setList(await listProjects());

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    void refresh();
  }, []);

  // miniatures
  useEffect(() => {
    if (!list) return;
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const next: Record<string, string> = {};
      for (const p of list) {
        const u = await projectThumb(p);
        if (u) {
          urls.push(u);
          next[p.id] = u;
        }
      }
      if (alive) setThumbs(next);
    })();
    return () => {
      alive = false;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [list]);

  const act = async (label: string, fn: () => Promise<unknown>, close = false) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      if (close) onClose();
      else await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <dialog
      ref={ref}
      className="export-dialog projects-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="projects-head">
        <h2>Projets</h2>
        <div className="projects-head-actions">
          <button className="btn ghost small-btn" disabled={!!busy} onClick={() => fileRef.current?.click()}>
            Ouvrir un fichier projet…
          </button>
          <button className="btn primary small-btn" disabled={!!busy} onClick={() => act('Création…', () => createProject(), true)}>
            Nouveau projet
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".monteur"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void act(`Ouverture de ${f.name}…`, () => importProjectFile(f), true);
          }}
        />
      </div>
      <p className="muted small">
        Tes projets restent dans ce navigateur. Pour en envoyer un sur un autre PC, enregistre-le dans un fichier (vidéos comprises), puis ouvre ce fichier là-bas.
      </p>

      {busy && (
        <div className="projects-busy" role="status">
          {busy}
        </div>
      )}
      {error && (
        <div className="msg notice error" role="alert">
          {error}
        </div>
      )}

      <ul className="projects-list">
        {list?.map((p) => (
          <li key={p.id} className={p.id === currentId ? 'current' : ''}>
            <button className="project-thumb" disabled={!!busy} onClick={() => act('Ouverture…', () => openProject(p.id), true)} aria-label={`Ouvrir ${p.name}`}>
              {thumbs[p.id] ? <img src={thumbs[p.id]} alt="" /> : <span>{p.aspect}</span>}
            </button>
            <div className="project-info">
              <div className="project-name">
                {p.name}
                {p.id === currentId && <span className="badge">ouvert</span>}
              </div>
              <div className="muted small">
                {p.clipCount ? `${formatTime(p.duration, false)} · ${p.clipCount} clip${p.clipCount > 1 ? 's' : ''}` : 'vide'} · {p.aspect} · modifié {ago(p.modified)}
              </div>
            </div>
            <div className="project-actions">
              {p.id !== currentId && (
                <button className="link-btn" disabled={!!busy} onClick={() => act('Ouverture…', () => openProject(p.id), true)}>
                  Ouvrir
                </button>
              )}
              <button
                className="link-btn"
                disabled={!!busy}
                onClick={() => {
                  const name = window.prompt('Nouveau nom du projet', p.name);
                  if (name) void act('Renommage…', () => renameProject(p.id, name));
                }}
              >
                Renommer
              </button>
              <button className="link-btn" disabled={!!busy} onClick={() => act('Copie…', () => duplicateProject(p.id))}>
                Dupliquer
              </button>
              <button
                className="link-btn"
                disabled={!!busy}
                onClick={() =>
                  act('Préparation du fichier…', async () => {
                    const { blob, fileName } = await exportProjectFile(p.id);
                    download(blob, fileName);
                    setError(null);
                    setBusy(`Fichier prêt (${sizeLabel(blob.size)}) : regarde tes téléchargements.`);
                    await new Promise((r) => setTimeout(r, 2500));
                  })
                }
              >
                Enregistrer dans un fichier
              </button>
              <button
                className="link-btn danger"
                disabled={!!busy}
                onClick={() => {
                  if (window.confirm(`Supprimer « ${p.name} » ? Le montage et les fichiers dont aucun autre projet ne se sert seront effacés de ce navigateur. C'est définitif.`))
                    void act('Suppression…', () => deleteProject(p.id));
                }}
              >
                Supprimer
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="dialog-actions">
        <button className="btn ghost" onClick={onClose} disabled={!!busy}>
          Fermer
        </button>
      </div>
    </dialog>
  );
}
