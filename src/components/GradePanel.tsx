import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store';
import { Grade, uid } from '../types';
import { DEFAULT_GRADE, GRADE_PRESETS, isNeutral, parseCube, wheelOffset } from '../grade';
import { toast } from '../toast';

type Point = { x: number; y: number };

/** Réglages d'étalonnage d'un clip (vidéo, image ou calque d'effets). */
export function GradeControls({ clipId, grade }: { clipId: string; grade: Grade | undefined }) {
  const g: Grade = { ...DEFAULT_GRADE, ...grade };
  const luts = useEditor((s) => s.project.luts);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<Grade>, key: string) => useEditor.getState().updateClip(clipId, { grade: { ...g, ...patch } }, `${key}:${clipId}`);

  const importLut = async (file: File) => {
    try {
      const lut = parseCube(await file.text(), file.name.replace(/\.cube$/i, ''), uid());
      useEditor.getState().edit((p) => ({ ...p, luts: { ...p.luts, [lut.id]: lut } }));
      set({ lutId: lut.id, lutAmount: 1 }, 'lut');
      toast(`LUT « ${lut.name} » importée`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="grade">
      <div className="grade-presets">
        {GRADE_PRESETS.map((p) => (
          <button key={p.id} className="grade-preset" onClick={() => useEditor.getState().updateClip(clipId, { grade: { ...DEFAULT_GRADE, lutId: g.lutId, lutAmount: g.lutAmount, ...p.grade } })}>
            <i style={{ background: p.swatch }} />
            {p.label}
          </button>
        ))}
      </div>
      <Row label="Exposition" value={g.exposure} min={-2} max={2} step={0.05} fmt={(v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`} onChange={(v) => set({ exposure: v }, 'exp')} />
      <Row label="Température" value={g.temperature} min={-1} max={1} step={0.01} fmt={(v) => (v === 0 ? 'neutre' : v < 0 ? `froid ${Math.round(-v * 100)}` : `chaud ${Math.round(v * 100)}`)} onChange={(v) => set({ temperature: v }, 'temp')} track="linear-gradient(90deg,#4a8cff,#ddd,#ffa040)" />
      <Row label="Teinte" value={g.tint} min={-1} max={1} step={0.01} fmt={(v) => (v === 0 ? 'neutre' : v < 0 ? `vert ${Math.round(-v * 100)}` : `magenta ${Math.round(v * 100)}`)} onChange={(v) => set({ tint: v }, 'tint')} track="linear-gradient(90deg,#3fbf5f,#ddd,#d94fd9)" />
      <div className="wheels">
        <Wheel label="Ombres" value={g.shadows} onChange={(v) => set({ shadows: v }, 'wsh')} />
        <Wheel label="Tons moyens" value={g.midtones} onChange={(v) => set({ midtones: v }, 'wmi')} />
        <Wheel label="Lumières" value={g.highlights} onChange={(v) => set({ highlights: v }, 'whi')} />
      </div>
      <label className="insp-field">
        <span className="insp-label">LUT</span>
        <div className="insp-row">
          <select
            className="grow"
            value={g.lutId ?? ''}
            onChange={(e) => {
              if (e.target.value === '+') fileRef.current?.click();
              else set({ lutId: e.target.value || null }, 'lut');
            }}
          >
            <option value="">Aucune</option>
            {Object.values(luts ?? {}).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
            <option value="+">Importer un fichier .cube…</option>
          </select>
        </div>
      </label>
      <input
        ref={fileRef}
        type="file"
        accept=".cube"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importLut(f);
        }}
      />
      {g.lutId && <Row label="Intensité de la LUT" value={g.lutAmount} min={0} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)} %`} onChange={(v) => set({ lutAmount: v }, 'luta')} />}
      <Histogram />
      {!isNeutral(grade) && (
        <button className="chip" onClick={() => useEditor.getState().updateClip(clipId, { grade: undefined })}>
          Réinitialiser l'étalonnage
        </button>
      )}
    </div>
  );
}

function Row({ label, value, min, max, step, fmt, onChange, track }: { label: string; value: number; min: number; max: number; step: number; fmt: (v: number) => string; onChange: (v: number) => void; track?: string }) {
  return (
    <label className="insp-field grade-row">
      <span className="insp-label">
        {label} <b>{fmt(value)}</b>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={track ? { background: track } : undefined}
        className={track ? 'tinted' : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(0)}
        title="Double-clic pour remettre à zéro"
      />
    </label>
  );
}

/** Roue de couleur : glisser le point vers une couleur pour la renforcer (double-clic : neutre). */
function Wheel({ label, value, onChange }: { label: string; value: Point; onChange: (p: Point) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const R = 38;
  const set = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    let x = ((e.clientX - r.left) / r.width) * 2 - 1;
    let y = ((e.clientY - r.top) / r.height) * 2 - 1;
    const d = Math.hypot(x, y);
    if (d > 1) {
      x /= d;
      y /= d;
    }
    // aimant au centre
    if (Math.hypot(x, y) < 0.06) x = y = 0;
    onChange({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
  };
  const [r, gg, b] = wheelOffset(value, 1);
  const dot = `rgb(${Math.round(128 + r * 127)},${Math.round(128 + gg * 127)},${Math.round(128 + b * 127)})`;
  return (
    <div className="wheel">
      <svg
        ref={ref}
        viewBox="-40 -40 80 80"
        role="slider"
        aria-label={`Roue ${label}`}
        aria-valuetext={value.x || value.y ? 'teintée' : 'neutre'}
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture(e.pointerId);
          set(e);
        }}
        onPointerMove={(e) => e.buttons && set(e)}
        onDoubleClick={() => onChange({ x: 0, y: 0 })}
      >
        <circle r={R} className="wheel-disc" />
        <circle r={R * 0.5} className="wheel-ring" />
        <line x1={-R} x2={R} y1={0} y2={0} className="wheel-ring" />
        <line y1={-R} y2={R} x1={0} x2={0} className="wheel-ring" />
        <circle cx={value.x * R} cy={value.y * R} r={5} fill={dot} stroke="#fff" strokeWidth={1.5} />
      </svg>
      <span>{label}</span>
    </div>
  );
}

/** Histogramme de l'image affichée dans l'aperçu (rouge, vert, bleu). */
function Histogram() {
  const ref = useRef<HTMLCanvasElement>(null);
  const project = useEditor((s) => s.project);
  const playhead = useEditor((s) => s.playhead);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // l'aperçu se redessine juste après ce rendu : on attend une image
    const id = window.setTimeout(() => setTick((n) => n + 1), 120);
    return () => clearTimeout(id);
  }, [project, playhead]);
  useEffect(() => {
    const src = document.querySelector<HTMLCanvasElement>('.preview-canvas');
    const out = ref.current;
    if (!src || !out || !src.width) return;
    const sw = 160;
    const sh = Math.max(1, Math.round((src.height / src.width) * sw));
    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const t = tmp.getContext('2d', { willReadFrequently: true })!;
    t.drawImage(src, 0, 0, sw, sh);
    const d = t.getImageData(0, 0, sw, sh).data;
    const bins = [new Float32Array(64), new Float32Array(64), new Float32Array(64)];
    for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) bins[c][d[i + c] >> 2]++;
    const max = Math.max(1, ...bins.flatMap((b) => Array.from(b.subarray(1, 63))));
    const o = out.getContext('2d')!;
    o.clearRect(0, 0, out.width, out.height);
    o.globalCompositeOperation = 'lighter';
    ['#ff4d4d', '#4dff6a', '#4d8dff'].forEach((col, c) => {
      o.fillStyle = col;
      o.globalAlpha = 0.6;
      o.beginPath();
      o.moveTo(0, out.height);
      for (let i = 0; i < 64; i++) o.lineTo((i / 63) * out.width, out.height - Math.min(1, bins[c][i] / max) * out.height);
      o.lineTo(out.width, out.height);
      o.fill();
    });
  }, [tick]);
  return (
    <div className="histogram">
      <span className="insp-label">Histogramme</span>
      <canvas ref={ref} width={256} height={64} aria-label="Histogramme des couleurs de l'image affichée" />
    </div>
  );
}
