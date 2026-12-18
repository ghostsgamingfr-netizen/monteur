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
    if (c.shape === 'adjust') return null; // couvre toute l'image : on ne l'attrape pas à la souris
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

/** Guides d'alignement affichés pendant un déplacement (en pixels de l'image). */
let guideLines: { x?: number; y?: number }[] = [];
/** Taille d'une poignée et distance de la poignée de rotation, en pixels d'écran. */
const HANDLE_PX = 6;
const ROT_PX = 26;

/** Coins et poignée de rotation d'un cadre (en pixels de l'image). `u` : pixels de l'image par pixel d'écran. */
function handlesOf(b: Box, u: number) {
  const pad = u * 4;
  const a = (b.rotation * Math.PI) / 180;
  const at = (lx: number, ly: number) => ({ x: b.cx + lx * Math.cos(a) - ly * Math.sin(a), y: b.cy + lx * Math.sin(a) + ly * Math.cos(a) });
  const hw = b.w / 2 + pad;
  const hh = b.h / 2 + pad;
  return {
    corners: [at(-hw, -hh), at(hw, -hh), at(hw, hh), at(-hw, hh)],
    rot: at(0, -hh - ROT_PX * u),
    top: at(0, -hh),
  };
}

type Drag =
  | { mode: 'move'; id: string; dx: number; dy: number; key: string; b: Box }
  | { mode: 'scale'; id: string; key: string; orig: Clip; b: Box; d0: number }
  | { mode: 'rotate'; id: string; key: string; orig: Clip; b: Box };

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
  const drag = useRef<Drag | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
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
      // guides d'alignement
      const u = h / Math.max(1, canvasRef.current?.getBoundingClientRect().height ?? h); // pixels de l'image par pixel d'écran
      ctx.save();
      ctx.strokeStyle = '#ff3df2';
      ctx.lineWidth = u;
      for (const g of guideLines) {
        ctx.beginPath();
        if (g.x !== undefined) {
          ctx.moveTo(g.x, 0);
          ctx.lineTo(g.x, h);
        } else if (g.y !== undefined) {
          ctx.moveTo(0, g.y);
          ctx.lineTo(w, g.y);
        }
        ctx.stroke();
      }
      ctx.restore();
      const b = boxOf(ctx, c, s.project, s.media, s.playhead, w, h);
      if (!b) return;
      const hd = handlesOf(b, u);
      ctx.save();
      ctx.strokeStyle = '#ff8a3d';
      ctx.lineWidth = u * 1.5;
      ctx.setLineDash([u * 5, u * 4]);
      ctx.beginPath();
      hd.corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(hd.top.x, hd.top.y);
      ctx.lineTo(hd.rot.x, hd.rot.y);
      ctx.stroke();
      ctx.fillStyle = '#fff';
      for (const p of hd.corners) {
        ctx.beginPath();
        ctx.rect(p.x - HANDLE_PX * u, p.y - HANDLE_PX * u, HANDLE_PX * 2 * u, HANDLE_PX * 2 * u);
        ctx.fill();
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(hd.rot.x, hd.rot.y, HANDLE_PX * 1.1 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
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

  /** pixels de l'image par pixel d'écran */
  const unit = () => H / Math.max(1, canvasRef.current!.getBoundingClientRect().height);

  /** Poignée du clip sélectionné sous le pointeur. */
  const handleAt = (pt: { x: number; y: number }) => {
    const c = project.clips.find((x) => x.id === selected);
    if (!c || playing) return null;
    const visible = [...activeTexts(project, playhead), ...activeOverlays(project, playhead)];
    if (!visible.some((x) => x.id === c.id)) return null;
    const b = boxOf(canvasRef.current!.getContext('2d')!, c, project, media, playhead, W, H);
    if (!b) return null;
    const u = unit();
    const hd = handlesOf(b, u);
    const near = (p: { x: number; y: number }) => Math.hypot(p.x - pt.x, p.y - pt.y) <= HANDLE_PX * 1.8 * u;
    if (near(hd.rot)) return { c, b, mode: 'rotate' as const };
    if (hd.corners.some(near)) return { c, b, mode: 'scale' as const };
    return null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (playing) return;
    const ctx = canvasRef.current!.getContext('2d')!;
    const pt = toImage(e);
    const h = handleAt(pt);
    if (h) {
      canvasRef.current!.setPointerCapture(e.pointerId);
      const key = `${h.mode}:${h.c.id}:${Date.now()}`;
      drag.current =
        h.mode === 'scale'
          ? { mode: 'scale', id: h.c.id, key, orig: h.c, b: h.b, d0: Math.max(1, Math.hypot(pt.x - h.b.cx, pt.y - h.b.cy)) }
          : { mode: 'rotate', id: h.c.id, key, orig: h.c, b: h.b };
      return;
    }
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
    drag.current = { mode: 'move', id: hit.c.id, dx: pt.x - hit.b.cx, dy: pt.y - hit.b.cy, key: `pos:${hit.c.id}:${Date.now()}`, b: hit.b };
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
    if (!d) {
      if (!playing) {
        const h = handleAt(toImage(e));
        setCursor(h ? (h.mode === 'rotate' ? 'grab' : 'nwse-resize') : undefined);
      }
      return;
    }
    const c = project.clips.find((x) => x.id === d.id);
    if (!c) return;
    const pt = toImage(e);

    if (d.mode === 'scale') {
      const k = Math.max(0.05, Math.hypot(pt.x - d.b.cx, pt.y - d.b.cy) / d.d0);
      const o = d.orig;
      if (o.type === 'text' && c.type === 'text') updateClip(d.id, { style: { ...c.style, size: Math.min(0.3, Math.max(0.012, o.style.size * k)) } }, d.key);
      else if (o.type === 'shape') updateClip(d.id, { w: Math.min(1.5, Math.max(0.02, o.w * k)), h: Math.min(1.5, Math.max(0.005, o.h * k)) }, d.key);
      else if (o.type === 'media' && c.type === 'media') {
        const tr = transformOf(o, true);
        updateClip(d.id, { transform: { ...transformOf(c, true), scale: Math.min(3, Math.max(0.03, tr.scale * k)) } }, d.key);
      }
      return;
    }

    if (d.mode === 'rotate') {
      let deg = (Math.atan2(pt.y - d.b.cy, pt.x - d.b.cx) * 180) / Math.PI + 90;
      if (deg > 180) deg -= 360;
      // aimant tous les 15°, sauf avec Alt
      const near = Math.round(deg / 15) * 15;
      if (!e.altKey && Math.abs(deg - near) < 4) deg = near;
      deg = Math.round(deg);
      if (c.type === 'text') updateClip(d.id, { style: { ...c.style, rotation: deg } }, d.key);
      else if (c.type === 'shape') updateClip(d.id, { rotation: deg }, d.key);
      else updateClip(d.id, { transform: { ...transformOf(c, true), rotation: deg } }, d.key);
      return;
    }

    let x = (pt.x - d.dx) / W;
    let y = (pt.y - d.dy) / H;
    // guides magnétiques : centre de l'image, marges, bords et centres des autres éléments (Alt pour désactiver)
    guideLines = [];
    if (!e.altKey) {
      const ctx = canvasRef.current!.getContext('2d')!;
      const others = [...activeTexts(project, playhead), ...activeOverlays(project, playhead)]
        .filter((o) => o.id !== c.id)
        .map((o) => boxOf(ctx, o, project, media, playhead, W, H))
        .filter((b): b is Box => !!b && b.w < W * 0.98);
      const xs = [W / 2, W * 0.05, W * 0.95, ...others.flatMap((b) => [b.cx, b.cx - b.w / 2, b.cx + b.w / 2])];
      const ys = [H / 2, H * 0.05, H * 0.95, ...others.flatMap((b) => [b.cy, b.cy - b.h / 2, b.cy + b.h / 2])];
      const tol = unit() * 6;
      const snap = (pos: number, half: number, lines: number[]) => {
        let best: { d: number; pos: number; line: number } | null = null;
        for (const line of lines)
          for (const off of [0, -half, half]) {
            const dd = Math.abs(pos + off - line);
            if (dd < tol && (!best || dd < best.d)) best = { d: dd, pos: line - off, line };
          }
        return best;
      };
      const sx = snap(x * W, d.b.w / 2, xs);
      const sy = snap(y * H, d.b.h / 2, ys);
      if (sx) {
        x = sx.pos / W;
        guideLines.push({ x: sx.line });
      }
      if (sy) {
        y = sy.pos / H;
        guideLines.push({ y: sy.line });
      }
    }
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
          onPointerUp={() => {
            drag.current = null;
            guideLines = [];
            engine.current?.refresh();
          }}
          onPointerCancel={() => {
            drag.current = null;
            guideLines = [];
            engine.current?.refresh();
          }}
          onPointerLeave={() => !drag.current && setCursor(undefined)}
          style={{ cursor }}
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
        <VuMeter engine={engine} playing={playing} />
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

// ——— Vumètre ———

/** Niveau du son pendant la lecture (gauche / droite), avec maintien des crêtes. Rouge = ça sature. */
function VuMeter({ engine, playing }: { engine: React.RefObject<PreviewEngine | null>; playing: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bars = [...el.querySelectorAll('b')] as HTMLElement[];
    const holds = [...el.querySelectorAll('u')] as HTMLElement[];
    const level = [0, 0];
    const peak = [0, 0];
    const peakAt = [0, 0];
    let raf = 0;
    // échelle en décibels : -48 dB à gauche, 0 dB à droite
    const pos = (v: number) => Math.max(0, Math.min(1, 1 + (20 * Math.log10(Math.max(v, 1e-5))) / 48));
    const loop = () => {
      const now = performance.now();
      const lv = engine.current?.levels() ?? [0, 0];
      let clipped = false;
      for (let ch = 0; ch < 2; ch++) {
        const p = pos(lv[ch]);
        level[ch] = p > level[ch] ? p : Math.max(p, level[ch] - 0.02);
        if (p >= peak[ch] || now - peakAt[ch] > 1200) {
          peak[ch] = p;
          peakAt[ch] = now;
        }
        if (lv[ch] >= 0.99) clipped = true;
        bars[ch].style.width = `${level[ch] * 100}%`;
        holds[ch].style.left = `calc(${peak[ch] * 100}% - 2px)`;
      }
      el.classList.toggle('clip', clipped);
      if (playing || level[0] > 0 || level[1] > 0) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [engine, playing]);
  return (
    <div className="vu" ref={ref} title="Niveau du son (rouge : ça sature, baisse le volume)" aria-hidden="true">
      <i>
        <b />
        <u />
      </i>
      <i>
        <b />
        <u />
      </i>
    </div>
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
