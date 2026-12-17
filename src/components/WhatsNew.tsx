import { useEffect, useRef } from 'react';
import { APP_VERSION, CHANGELOG } from '../version';

type Release = (typeof CHANGELOG)[number];

const formatDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : null);

/** Fenêtre « Nouveautés » : les versions données, ou tout l'historique. */
export function WhatsNew({ releases, onClose }: { releases?: Release[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const list = releases?.length ? releases : CHANGELOG;
  const updated = !!releases?.length;
  return (
    <dialog
      ref={ref}
      className="export-dialog whats-new"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h2>{updated ? `Monteur est passé en version ${APP_VERSION}` : 'Nouveautés'}</h2>
      <div className="releases">
        {list.map((r) => (
          <section key={r.version}>
            <h3>
              Version {r.version}
              {r.version === APP_VERSION && !updated ? <span className="badge">actuelle</span> : null}
              {r.date ? <span className="muted small">{formatDate(r.date)}</span> : null}
            </h3>
            <ul>
              {r.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="dialog-actions">
        <button className="btn primary" onClick={onClose} autoFocus>
          OK
        </button>
      </div>
    </dialog>
  );
}
