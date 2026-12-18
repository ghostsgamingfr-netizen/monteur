import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store';
import { ASPECT_SIZES, Clip, MediaItem, Project, formatTime, projectDuration } from '../types';
import { PreviewEngine } from '../playback';
import { activeOverlays, activeTexts, layoutText, mediaRect, shapeRect, transformOf } from '../render';

type Ctx2D = CanvasRenderingContext2D;
interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

/** Cadre d'un élément déplaçable de l'aperçu (texte, incrustation, forme). */
function boxOf(ctx: Ctx2D, c: Clip, p: Project, media: MediaItem[], t: number, W: number, H: number): Box | null {
  if (c.type === 'text') {
    const b = layoutText(ctx, c, W, H).box;
    return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, w: b.w, h: b.h, rotation: c.style.rotation ?? 0 };
  }
  if (c.type === 'shape') {
    const r = shapeRect(c, W, H);
    return { ...r, rotation: c.rotation };
  }
  const track = p.tracks.find((x) => x.id === c.trackId);
  if (track?.kind !== 'overlay') return null;
  const m = media.find((x) => x.id === c.mediaId);
  if (!m || !m.width) return null;
  const r = mediaRect(c, m.width, m.height, t - c.start, W, H, true);
  return { cx: r.cx, cy: r.cy, w: r.w, h: r.h, rotation: r.rotation };
}

/** Le point est-il dans le cadre (en tenant compte de la rotation) ? */
function inside(b: Box, x: number, y: number, pad: number) {
  const a = (-b.rotation * Math.PI) / 180;
  const dx = x - b.cx;
  const dy = y - b.cy;
  const lx = dx * Math.cos(a) - dy * Math.sin(a);
  const ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= b.w / 2 + pad && Math.abs(ly) <= b.h / 2 + pad;
}

const FRAME = 1 / 30;

export function Preview() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [zone, setZoneState] = useState<SafeZone>(() => (localStorage.getItem('monteur.zones') as SafeZone) || 'none');
  const setZone = (z: SafeZone) => {
    setZoneState(z);
    localStorage.setItem('monteur.zones', z);
  };
  const stageRef = useRef<HTMLDivElement>(null);
  const engine = useRef<PreviewEngine | null>(null);
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const playhead = useEditor((s) => s.playhead);
  const playing = useEditor((s) => s.playing);
  const selected = useEditor((s) => s.selectedClipId);
  const { setPlaying, seek, select, updateClip } = useEditor.getState();
  const drag = useRef<{ id: string; dx: number; dy: number; key: string } | null>(null);
  const wheelKey = useRef('');

  const { w: W, h: H } = ASPECT_SIZES[project.aspect];
  const total = projectDuration(project);

  // Création du moteur et cadre de sélection des textes
  useEffect(() => {
    const e = new PreviewEngine(canvasRef.current!);
    e.onDraw = (ctx) => {
      const s = useEditor.getState();
      const c = s.project.clips.find((x) => x.id === s.selectedClipId);
      if (!c || e.playing) return;
      const visible = [...activeTexts(s.project, s.playhead), ...activeOverlays(s.project, s.playhead)];
      if (!visible.some((x) => x.id === c.id)) return;
      const { w, h } = ASPECT_SIZES[s.project.aspect];
      const b = boxOf(ctx, c, s.project, s.media, s.playhead, w, h);
      if (!b) return;
      const pad = h * 0.01;
      ctx.save();
      ctx.translate(b.cx, b.cy);
      ctx.rotate((b.rotation * Math.PI) / 180);
      ctx.setLineDash([h * 0.008, h * 0.006]);
      ctx.lineWidth = h * 0.0025;
      ctx.strokeStyle = '#ff8a3d';
      ctx.strokeRect(-b.w / 2 - pad, -b.h / 2 - pad, b.w + pad * 2, b.h + pad * 2);
      ctx.restore();
    };
    engine.current = e;
    document.fonts.ready.then(() => e.refresh());
    return () => e.destroy();
  }, []);

  // Taille du canvas = taille affichée × densité de l'écran
  useEffect(() => {
    const stage = stageRef.current!;
    const ro = new ResizeObserver(() => {
      const c = canvasRef.current!;
      const box = stage.getBoundingClientRect();
      const scale = Math.min(box.width / W, box.height / H);
      const cssW = Math.max(1, Math.floor(W * scale));
      const cssH = Math.max(1, Math.floor(H * scale));
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
      setBox({ w: cssW, h: cssH });
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
      engine.current?.refresh();
    });
    ro.observe(stage);
    return () => ro.disconnect();
  }, [W, H]);

  useEffect(() => {
    if (playing) engine.current?.play();
    else engine.current?.pause();
  }, [playing]);

  useEffect(() => {
    engine.current?.refresh();
  }, [project, media, playhead, selected]);

  /** Coordonnées souris → pixels de l'image du projet. */
  const toImage = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (playing) return;
    const ctx = canvasRef.current!.getContext('2d')!;
    const pt = toImage(e);
    // premier plan d'abord : textes, puis incrustations et formes
    const candidates: Clip[] = [...activeTexts(project, playhead).reverse(), ...activeOverlays(project, playhead).reverse()];
    let hit: { c: Clip; b: Box } | null = null;
    for (const c of candidates) {
      const b = boxOf(ctx, c, project, media, playhead, W, H);
      if (b && inside(b, pt.x, pt.y, H * 0.015)) {
        hit = { c, b };
        break;
      }
    }
    if (!hit) return;
    select(hit.c.id);
    canvasRef.current!.setPointerCapture(e.pointerId);
    drag.current = { id: hit.c.id, dx: pt.x - hit.b.cx, dy: pt.y - hit.b.cy, key: `pos:${hit.c.id}:${Date.now()}` };
  };

  /** Molette sur l'élément sélectionné : change sa taille. */
  const onWheel = (e: React.WheelEvent) => {
    if (playing) return;
    const c = project.clips.find((x) => x.id === selected);
    if (!c) return;
    const k = e.deltaY < 0 ? 1.06 : 1 / 1.06;
    if (wheelKey.current.split('|')[0] !== c.id) wheelKey.current = `${c.id}|${Date.now()}`;
    const key = `wheel:${wheelKey.current}`;
    if (c.type === 'text') updateClip(c.id, { style: { ...c.style, size: Math.min(0.2, Math.max(0.015, c.style.size * k)) } }, key);
    else if (c.type === 'shape') updateClip(c.id, { w: Math.min(1, Math.max(0.02, c.w * k)), h: Math.min(1, Math.max(0.01, c.h * k)) }, key);
    else if (project.tracks.find((t) => t.id === c.trackId)?.kind === 'overlay') {
      const tr = transformOf(c, true);
      updateClip(c.id, { transform: { ...tr, scale: Math.min(2, Math.max(0.03, tr.scale * k)) } }, key);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const c = project.clips.find((x) => x.id === d.id);
    if (!c) return;
    const pt = toImage(e);
    let x = (pt.x - d.dx) / W;
    let y = (pt.y - d.dy) / H;
    // aimant sur le centre
    if (Math.abs(x - 0.5) < 0.02) x = 0.5;
    if (Math.abs(y - 0.5) < 0.012) y = 0.5;
    x = Math.min(1, Math.max(0, x));
    y = Math.min(1, Math.max(0, y));
    if (c.type === 'text') {
      // le cadre du texte est centré sur sa position
      updateClip(d.id, { style: { ...c.style, x: Math.min(0.98, Math.max(0.02, x)), y: Math.min(0.98, Math.max(0.02, y)) } }, d.key);
    } else if (c.type === 'shape') updateClip(d.id, { x, y }, d.key);
    else updateClip(d.id, { transform: { ...transformOf(c, true), x, y } }, d.key);
  };

  return (
    <section className="preview" aria-label="Aperçu">
      <div className="preview-stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          className="preview-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onWheel={onWheel}
        />
        {project.clips.length === 0 && <div className="preview-empty">Ajoute une vidéo à la timeline pour commencer</div>}
        {zone !== 'none' && project.aspect === '9:16' && box.w > 0 && <SafeZones zone={zone} w={box.w} h={box.h} />}
      </div>
      <div className="transport">
        <button className="round" aria-label="Image précédente" onClick={() => seek(playhead - FRAME)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M19 5L9 12l10 7z" /><path d="M5 5v14" /></svg>
        </button>
        <button className="round play" aria-label={playing ? 'Pause' : 'Lecture'} onClick={() => setPlaying(!playing)} disabled={total === 0}>
          {playing ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
          )}
        </button>
        <button className="round" aria-label="Image suivante" onClick={() => seek(playhead + FRAME)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 5l10 7-10 7z" /><path d="M19 5v14" /></svg>
        </button>
        <span className="timecode">
          {formatTime(playhead)} / {formatTime(total)}
        </span>
        <select
          className="zones-select"
          value={project.aspect === '9:16' ? zone : 'none'}
          disabled={project.aspect !== '9:16'}
          onChange={(e) => setZone(e.target.value as SafeZone)}
          aria-label="Zones de sécurité"
          title={project.aspect === '9:16' ? 'Montre où l’appli cache ta vidéo (boutons, légende…) pour ne rien y mettre d’important' : 'Les zones de sécurité concernent le format vertical 9:16'}
        >
          <option value="none">Zones : aucune</option>
          {Object.entries(SAFE_ZONES).map(([k, z]) => (
            <option key={k} value={k}>
              Zones {z.label}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

// ——— Zones de sécurité (format 9:16, en pixels d'une image 1080 × 1920, valeurs approximatives) ———

type SafeZone = 'none' | keyof typeof SAFE_ZONES;
const SAFE_ZONES = {
  tiktok: { label: 'TikTok', top: 150, bottom: 420, right: 150, rightFrom: 640, left: 0 },
  reels: { label: 'Reels', top: 220, bottom: 400, right: 130, rightFrom: 900, left: 0 },
  shorts: { label: 'Shorts', top: 140, bottom: 380, right: 150, rightFrom: 820, left: 0 },
} as const;

/** Masque les endroits couverts par l'interface de l'appli (onglets, boutons, légende). */
function SafeZones({ zone, w, h }: { zone: Exclude<SafeZone, 'none'>; w: number; h: number }) {
  const z = SAFE_ZONES[zone];
  const W = 1080;
  const H = 1920;
  return (
    <div className="safe-zones" style={{ width: w, height: h }} aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <rect x={0} y={0} width={W} height={z.top} />
        <rect x={0} y={H - z.bottom} width={W} height={z.bottom} />
        <rect x={W - z.right} y={z.rightFrom} width={z.right} height={H - z.bottom - z.rightFrom} />
        <path d={`M40 ${z.top}H${W - 40}M40 ${H - z.bottom}H${W - z.right}V${z.rightFrom}`} className="edge" />
      </svg>
      <span className="safe-label">Interface {z.label} (approximatif)</span>
    </div>
  );
}
