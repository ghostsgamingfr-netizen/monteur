import { useEffect, useRef, useState } from 'react';
import { Entry, ask, resetConversation, stop, undoClaude, useClaude } from './agent';

const IDEAS = [
  'Range mes rushes dans les bonnes catégories',
  'Fais un montage de 20 secondes calé sur la musique',
  'Ajoute une accroche percutante au début',
  'Ajoute des sous-titres sur la vidéo qui parle',
  'Donne un look cinéma à toutes les vidéos',
];

function SetupHelp() {
  return (
    <div className="claude-setup">
      <p>Pour que Claude puisse monter, connecte le logiciel à ton compte de la console Claude (l’usage est facturé sur ce compte, pas sur un abonnement claude.ai). Au choix :</p>
      <ol>
        <li>
          <b>Connexion par navigateur</b> : dans un terminal, lance <code>ant auth login</code>, valide dans l’onglet qui s’ouvre, puis relance <code>npm run dev</code>.
        </li>
        <li>
          <b>Clé d’API</b> : copie <code>.env.example</code> en <code>.env</code> à la racine du projet, colle ta clé après <code>ANTHROPIC_API_KEY=</code>, puis relance <code>npm run dev</code>.
        </li>
      </ol>
      <p className="muted">La clé reste sur ton PC : seul le petit relais local du serveur s’en sert, la page n’y a jamais accès.</p>
    </div>
  );
}

function Item({ e }: { e: Entry }) {
  switch (e.kind) {
    case 'user':
      return <div className="msg user">{e.text}</div>;
    case 'assistant':
      return e.text.trim() ? <div className="msg assistant">{e.text.trim()}</div> : null;
    case 'action':
      return (
        <div className={`msg action${e.error ? ' error' : ''}${e.running ? ' running' : ''}`}>
          <i aria-hidden="true" />
          {e.summary}
        </div>
      );
    case 'notice':
      return e.tone === 'setup' ? (
        <div className="msg notice setup">
          <b>{e.text}</b>
          <SetupHelp />
        </div>
      ) : (
        <div className={`msg notice ${e.tone}`} role={e.tone === 'error' ? 'alert' : undefined}>
          {e.text}
        </div>
      );
  }
}

export function ClaudePanel() {
  const { entries, busy, changed } = useClaude();
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current;
    if (el && entries.length) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const send = (t = text) => {
    if (!t.trim() || busy) return;
    setText('');
    void ask(t.trim());
  };

  return (
    <div className="claude">
      <div className="claude-list" ref={listRef} aria-live="polite">
        {entries.length === 0 ? (
          <div className="claude-empty">
            <p>
              Demande-moi un montage, je le fais directement dans ton projet : choisir et couper les rushes, caler sur la musique, ajouter textes, sous-titres et effets.
              Tout reste annulable.
            </p>
            <div className="claude-ideas">
              {IDEAS.map((i) => (
                <button key={i} className="chip" onClick={() => send(i)}>
                  {i}
                </button>
              ))}
            </div>
          </div>
        ) : (
          entries.map((e, i) => <Item key={i} e={e} />)
        )}
        {busy && <div className="msg thinking">Claude travaille…</div>}
      </div>

      {!busy && changed && (
        <div className="claude-undo">
          <button className="btn small-btn" onClick={undoClaude}>
            Annuler ce que Claude vient de faire
          </button>
        </div>
      )}

      <form
        className="claude-input"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          value={text}
          rows={3}
          placeholder="Ex. : fais un reel de 15 s avec les meilleurs plans, une accroche et la musique"
          aria-label="Message pour Claude"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="claude-actions">
          <button type="button" className="btn ghost small-btn" onClick={resetConversation} disabled={!entries.length}>
            Nouvelle conversation
          </button>
          {busy ? (
            <button type="button" className="btn small-btn" onClick={stop}>
              Arrêter
            </button>
          ) : (
            <button type="submit" className="btn primary small-btn" disabled={!text.trim()}>
              Envoyer
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
