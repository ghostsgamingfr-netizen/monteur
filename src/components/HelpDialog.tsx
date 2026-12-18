import { useEffect, useRef } from 'react';
import { APP_VERSION } from '../version';
import { toast } from '../toast';

const ISSUES_URL = 'https://github.com/ghostsgamingfr-netizen/monteur/issues/new';

const SHORTCUTS: [string, [string, string][]][] = [
  [
    'Lecture',
    [
      ['Espace', 'Lecture / pause'],
      ['← →', 'Image précédente / suivante'],
      ['Maj + ← →', 'Une seconde en arrière / en avant'],
      ['Début', 'Revenir au début'],
    ],
  ],
  [
    'Montage',
    [
      ['S', 'Couper le clip sous la tête de lecture'],
      ['T', 'Ajouter un texte'],
      ['Suppr', 'Supprimer la sélection'],
      ['Ctrl + Z', 'Annuler'],
      ['Ctrl + Y', 'Rétablir'],
    ],
  ],
  [
    'Sélection et presse-papiers',
    [
      ['Maj + clic', 'Ajouter ou retirer un clip de la sélection'],
      ['Ctrl + A', 'Tout sélectionner'],
      ['Échap', 'Tout désélectionner'],
      ['Ctrl + C / X / V', 'Copier / couper / coller à la tête de lecture'],
      ['Ctrl + D', 'Dupliquer'],
      ['Ctrl + Alt + C', 'Copier les effets du clip'],
      ['Ctrl + Alt + V', 'Coller les effets sur la sélection'],
      ['Clic droit', 'Toutes les actions sur un clip'],
    ],
  ],
  [
    'Rushes',
    [
      ['I / O', 'Marquer l’entrée / la sortie dans la visionneuse'],
      ['Ctrl + molette', 'Zoomer la timeline'],
      ['?', 'Afficher cette aide'],
    ],
  ],
];

/** Navigateur et système, lus dans l'identifiant du navigateur (rien de personnel). */
export function environment() {
  const ua = navigator.userAgent;
  const browser =
    ua.match(/(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/)?.slice(1).join(' ').replace('Edg', 'Edge').replace('OPR', 'Opera').replace('Version', 'Safari') ?? 'inconnu';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'inconnu';
  return { browser, os, webcodecs: 'VideoEncoder' in window };
}

function reportText() {
  const env = environment();
  return [
    '**Ce qui s’est passé :**',
    '',
    '',
    '**Ce que tu attendais :**',
    '',
    '',
    '**Pour le refaire :**',
    '1. ',
    '',
    '---',
    `Monteur ${APP_VERSION} · ${env.browser} · ${env.os}${env.webcodecs ? '' : ' · sans WebCodecs'}`,
  ].join('\n');
}

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const report = () => {
    const url = `${ISSUES_URL}?${new URLSearchParams({ title: '', body: reportText(), labels: 'bug' })}`;
    window.open(url, '_blank', 'noopener');
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reportText());
      toast('Modèle de rapport copié : colle-le dans ton message');
    } catch {
      toast('Copie impossible dans ce navigateur');
    }
  };

  return (
    <dialog
      ref={ref}
      className="export-dialog help-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <h2>Raccourcis et aide</h2>
      <div className="help-grid">
        {SHORTCUTS.map(([title, rows]) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {rows.map(([k, v]) => (
                <div key={k}>
                  <dt>
                    <kbd>{k}</kbd>
                  </dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <section className="help-report">
        <h3>Un souci ?</h3>
        <p className="muted small">
          Décris ce qui s’est passé : le rapport contient déjà la version de Monteur, ton navigateur et ton système (rien d’autre). Il faut un compte GitHub ; sinon, copie le modèle et
          envoie-le par message.
        </p>
        <div className="help-report-actions">
          <button className="btn primary" onClick={report}>
            Signaler un problème
          </button>
          <button className="btn ghost" onClick={copy}>
            Copier le modèle
          </button>
        </div>
      </section>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose} autoFocus>
          Fermer
        </button>
      </div>
    </dialog>
  );
}
