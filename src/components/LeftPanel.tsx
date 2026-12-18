import { useState } from 'react';
import { MediaBin } from './MediaBin';
import { EffectsPanel } from './EffectsPanel';
import { SoundsPanel } from './SoundsPanel';

/** Colonne de gauche : les rushes, la bibliothèque d'effets ou les sons. */
export function LeftPanel() {
  const [tab, setTab] = useState<'rushes' | 'effects' | 'sounds'>('rushes');
  return (
    <div className="panel left-panel">
      <div className="left-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'rushes'} className={tab === 'rushes' ? 'on' : ''} onClick={() => setTab('rushes')}>
          Rushes
        </button>
        <button role="tab" aria-selected={tab === 'effects'} className={tab === 'effects' ? 'on' : ''} onClick={() => setTab('effects')}>
          Effets
        </button>
        <button role="tab" aria-selected={tab === 'sounds'} className={tab === 'sounds' ? 'on' : ''} onClick={() => setTab('sounds')}>
          Sons
        </button>
      </div>
      {tab === 'rushes' ? <MediaBin /> : tab === 'effects' ? <EffectsPanel /> : <SoundsPanel />}
    </div>
  );
}
