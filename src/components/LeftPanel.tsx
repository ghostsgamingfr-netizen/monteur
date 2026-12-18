import { useState } from 'react';
import { MediaBin } from './MediaBin';
import { EffectsPanel } from './EffectsPanel';

/** Colonne de gauche : les rushes, ou la bibliothèque d'effets. */
export function LeftPanel() {
  const [tab, setTab] = useState<'rushes' | 'effects'>('rushes');
  return (
    <div className="panel left-panel">
      <div className="left-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'rushes'} className={tab === 'rushes' ? 'on' : ''} onClick={() => setTab('rushes')}>
          Rushes
        </button>
        <button role="tab" aria-selected={tab === 'effects'} className={tab === 'effects' ? 'on' : ''} onClick={() => setTab('effects')}>
          Effets
        </button>
      </div>
      {tab === 'rushes' ? <MediaBin /> : <EffectsPanel />}
    </div>
  );
}
