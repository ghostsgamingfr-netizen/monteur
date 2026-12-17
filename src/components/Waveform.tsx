import { memo } from 'react';

/** Forme d'onde d'un extrait (from → to, en secondes du média), en barres verticales. */
export const Waveform = memo(function Waveform({
  peaks,
  perSec,
  from,
  to,
  bars,
}: {
  peaks: Float32Array;
  perSec: number;
  from: number;
  to: number;
  bars: number;
}) {
  const n = Math.max(1, Math.min(600, Math.floor(bars)));
  const span = Math.max(1e-3, to - from);
  let d = '';
  for (let i = 0; i < n; i++) {
    const a = Math.floor((from + (span * i) / n) * perSec);
    const b = Math.max(a + 1, Math.floor((from + (span * (i + 1)) / n) * perSec));
    let v = 0;
    for (let k = a; k < b && k < peaks.length; k++) v = Math.max(v, peaks[k]);
    const h = Math.max(0.04, v) * 46;
    d += `M${i + 0.5} ${50 - h}V${50 + h}`;
  }
  return (
    <svg className="waveform" viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} strokeWidth={0.6} />
    </svg>
  );
});
