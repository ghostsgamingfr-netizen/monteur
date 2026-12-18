/**
 * Compositeur commun à l'aperçu et à l'export : une image de la timeline à l'instant t.
 * Ce qu'on voit dans l'aperçu est donc exactement ce qui sera exporté.
 * Ordre des calques : vidéo principale → incrustations (images, vidéos, formes) → textes.
 */
import {
  DEFAULT_FX,
  DEFAULT_FRAME,
  MAIN_TRANSFORM,
  Mask,
  MaskShape,
  MediaClip,
  OVERLAY_TRANSFORM,
  Project,
  ShapeClip,
  TextClip,
  Transform,
  VideoFx,
  clipDuration,
  isActive,
  mainClips,
  transitionDuration,
} from './types';
import { gradeImage } from './grade';

export interface Frame {
  img: CanvasImageSource;
  w: number;
  h: number;
}
export type FrameGetter = (clip: MediaClip) => Frame | null;

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const easeOutBack = (x: number) => 1 + 2.70158 * Math.pow(x - 1, 3) + 1.70158 * Math.pow(x - 1, 2);
const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function setSpacing(ctx: Ctx, px: number) {
  (ctx as unknown as { letterSpacing: string }).letterSpacing = `${px}px`;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ——— Clips image / vidéo ———

/** Échelle actuelle du canvas : les ombres (flou, décalage) l'ignorent, il faut la compenser. */
function shadowScale(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) {
  const m = ctx.getTransform();
  return Math.hypot(m.a, m.b) || 1;
}

export function transformOf(c: MediaClip, overlay: boolean): Transform {
  return { ...(overlay ? OVERLAY_TRANSFORM : MAIN_TRANSFORM), ...c.transform };
}

/** Rectangle occupé par un clip image/vidéo (centre, taille) en pixels de l'image. */
export function mediaRect(c: MediaClip, fw: number, fh: number, lt: number, W: number, H: number, overlay: boolean) {
  const tr = transformOf(c, overlay);
  const s0 = tr.fit === 'cover' ? Math.max(W / fw, H / fh) : Math.min(W / fw, H / fh);
  const d = Math.max(clipDuration(c), 0.01);
  const kb = tr.kenBurns ? 1 + 0.12 * clamp01(lt / d) : 1;
  const s = s0 * tr.scale * kb;
  return { cx: tr.x * W, cy: tr.y * H, w: fw * s, h: fh * s, rotation: tr.rotation, opacity: tr.opacity };
}

/** `k` : échelle du canvas (le flou d'un filtre ignore la transformation, comme les ombres). */
function filterString(fx: VideoFx, H: number, k = 1): string {
  const parts: string[] = [];
  if (fx.brightness !== 1) parts.push(`brightness(${fx.brightness})`);
  if (fx.contrast !== 1) parts.push(`contrast(${fx.contrast})`);
  if (fx.saturation !== 1) parts.push(`saturate(${fx.saturation})`);
  switch (fx.filter) {
    case 'bw':
      parts.push('grayscale(1)', 'contrast(1.1)');
      break;
    case 'sepia':
      parts.push('sepia(0.9)');
      break;
    case 'vintage':
      parts.push('sepia(0.45)', 'contrast(0.9)', 'saturate(0.8)', 'brightness(1.05)');
      break;
    case 'warm':
      parts.push('sepia(0.2)', 'saturate(1.15)');
      break;
    case 'cold':
      parts.push('saturate(0.9)', 'hue-rotate(-8deg)');
      break;
    case 'vivid':
      parts.push('saturate(1.5)', 'contrast(1.1)');
      break;
  }
  if (fx.blur > 0) parts.push(`blur(${((fx.blur / 1000) * H * k).toFixed(1)}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

/** Image + filtre + teinte chaude/froide + vignettage, dans le rectangle donné. */
function paintImage(g: Ctx, img: CanvasImageSource, fx: VideoFx, x: number, y: number, w: number, h: number, H: number, k: number, a: number) {
  g.filter = filterString(fx, H, k);
  g.drawImage(img, x, y, w, h);
  g.filter = 'none';
  tint(g, fx, x, y, w, h, a);
}

function tint(g: Ctx, fx: VideoFx, x: number, y: number, w: number, h: number, a: number) {
  const op = g.globalCompositeOperation;
  if (fx.filter === 'warm' || fx.filter === 'cold') {
    g.globalCompositeOperation = 'soft-light';
    g.globalAlpha = a * 0.35;
    g.fillStyle = fx.filter === 'warm' ? '#ff9a3c' : '#3c8cff';
    g.fillRect(x, y, w, h);
    g.globalCompositeOperation = op;
    g.globalAlpha = a;
  }
  if (fx.vignette > 0) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const gr = g.createRadialGradient(cx, cy, Math.min(w, h) * 0.25, cx, cy, Math.hypot(w, h) / 2);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(1, `rgba(0,0,0,${0.85 * fx.vignette})`);
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
  }
}

let currentLuts: Project['luts'];

// Calques de travail réutilisés (masques, calques d'effets)
const layers: (OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D)[] = [];
function layerCtx(i: number, w: number, h: number) {
  let g = layers[i];
  if (!g) {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    g = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    layers[i] = g;
  }
  if (g.canvas.width !== w || g.canvas.height !== h) {
    g.canvas.width = w;
    g.canvas.height = h;
  } else {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  return g;
}

/** Tracé d'une forme de masque centrée dans un rectangle w × h. */
export function maskPath(g: Ctx | Path2D, shape: MaskShape, w: number, h: number, size: number) {
  const cx = w / 2;
  const cy = h / 2;
  const s = Math.min(w, h) * size;
  const ctx = g as CanvasRenderingContext2D;
  if (!(g instanceof Path2D)) ctx.beginPath();
  switch (shape) {
    case 'circle':
      g.ellipse(cx, cy, s / 2, s / 2, 0, 0, Math.PI * 2);
      break;
    case 'rect': {
      const rw = w * size;
      const rh = h * size;
      const r = Math.min(rw, rh) * 0.12;
      const x = cx - rw / 2;
      const y = cy - rh / 2;
      g.moveTo(x + r, y);
      g.arcTo(x + rw, y, x + rw, y + rh, r);
      g.arcTo(x + rw, y + rh, x, y + rh, r);
      g.arcTo(x, y + rh, x, y, r);
      g.arcTo(x, y, x + rw, y, r);
      g.closePath();
      break;
    }
    case 'diamond':
      g.moveTo(cx, cy - s / 2);
      g.lineTo(cx + s / 2, cy);
      g.lineTo(cx, cy + s / 2);
      g.lineTo(cx - s / 2, cy);
      g.closePath();
      break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const r = (i % 2 ? 0.22 : 0.5) * s;
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const px = cx + r * Math.cos(ang);
        const py = cy + r * Math.sin(ang) + s * 0.04;
        if (i) g.lineTo(px, py);
        else g.moveTo(px, py);
      }
      g.closePath();
      break;
    case 'heart': {
      const x = cx - s / 2;
      const y = cy - s / 2;
      const P = (u: number, v: number) => [x + u * s, y + v * s] as const;
      g.moveTo(...P(0.5, 0.25));
      g.bezierCurveTo(...P(0.5, 0.22), ...P(0.45, 0.08), ...P(0.25, 0.08));
      g.bezierCurveTo(...P(0, 0.08), ...P(0, 0.35), ...P(0, 0.35));
      g.bezierCurveTo(...P(0, 0.52), ...P(0.17, 0.72), ...P(0.5, 0.92));
      g.bezierCurveTo(...P(0.83, 0.72), ...P(1, 0.52), ...P(1, 0.35));
      g.bezierCurveTo(...P(1, 0.35), ...P(1, 0.08), ...P(0.75, 0.08));
      g.bezierCurveTo(...P(0.55, 0.08), ...P(0.5, 0.22), ...P(0.5, 0.25));
      g.closePath();
      break;
    }
  }
}

function applyMask(g: Ctx, m: Mask, w: number, h: number, k: number) {
  const feather = Math.max(0, Math.min(1, m.feather)) * 0.06 * Math.min(w, h);
  g.globalCompositeOperation = 'destination-in';
  g.globalAlpha = 1;
  // le bord adouci reste à l'intérieur de la forme
  const size = Math.max(0.05, m.size - (feather * 2.2) / Math.min(w, h));
  if (feather > 0) g.filter = `blur(${(feather * k).toFixed(1)}px)`;
  maskPath(g, m.shape, w, h, size);
  g.fillStyle = '#000';
  g.fill();
  g.filter = 'none';
  g.globalCompositeOperation = 'source-over';
}

/** Fond flou : la même image, agrandie pour remplir le cadre, floutée et assombrie. */
function drawBackdrop(ctx: Ctx, f: Frame, W: number, H: number, alpha: number, dx: number) {
  const s = Math.max(W / f.w, H / f.h) * 1.1;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.filter = `blur(${(H * 0.03 * shadowScale(ctx)).toFixed(1)}px) brightness(0.7) saturate(1.15)`;
  ctx.drawImage(f.img, (W - f.w * s) / 2 + dx, (H - f.h * s) / 2, f.w * s, f.h * s);
  ctx.restore();
}

/** Calque d'effets : applique ses effets à tout ce qui a déjà été dessiné. */
function drawAdjust(ctx: Ctx, s: ShapeClip, lt: number, H: number, still: boolean) {
  const fx = { ...DEFAULT_FX, ...s.fx };
  const an = still ? { alpha: 1 } : shapeAnim(s, lt, H);
  const alpha = an.alpha * s.opacity;
  if (alpha <= 0) return;
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const k = shadowScale(ctx);
  const g = layerCtx(1, cw, ch);
  g.drawImage(ctx.canvas, 0, 0);
  const src = gradeImage(g.canvas, cw, ch, s.grade, currentLuts);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.filter = filterString(fx, H, k);
  ctx.drawImage(src, 0, 0, cw, ch);
  ctx.filter = 'none';
  tint(ctx, fx, 0, 0, cw, ch, alpha);
  ctx.restore();
}

interface TransOpts {
  alpha?: number;
  scale?: number;
  dx?: number;
}

/** Dessine un clip image/vidéo avec sa position, ses effets et son cadre. */
function drawVisual(ctx: Ctx, c: MediaClip, f: Frame, lt: number, W: number, H: number, overlay: boolean, t: TransOpts = {}) {
  const { alpha = 1, scale = 1, dx = 0 } = t;
  const r = mediaRect(c, f.w, f.h, lt, W, H, overlay);
  const a = alpha * r.opacity;
  if (a <= 0) return;
  // étalonnage d'abord (sur la carte graphique), puis tout le reste comme d'habitude
  const graded = gradeImage(f.img, f.w, f.h, c.grade, currentLuts);
  if (graded !== f.img) f = { ...f, img: graded };
  if (!overlay && c.backdrop === 'blur') drawBackdrop(ctx, f, W, H, alpha, dx);
  const fx = { ...DEFAULT_FX, ...c.fx };
  const fr = { ...DEFAULT_FRAME, ...c.frame };
  const w = r.w * scale;
  const h = r.h * scale;
  const x = -w / 2;
  const y = -h / 2;
  const radius = fr.radius * H;

  ctx.save();
  ctx.globalAlpha = a;
  ctx.translate(r.cx + dx, r.cy);
  if (r.rotation) ctx.rotate((r.rotation * Math.PI) / 180);

  if (fr.shadow && !c.mask) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    const k = shadowScale(ctx);
    ctx.shadowBlur = H * 0.03 * k;
    ctx.shadowOffsetY = H * 0.008 * k;
    ctx.fillStyle = '#000';
    roundRect(ctx, x, y, w, h, radius);
    ctx.fill();
    ctx.restore();
  }

  const k = shadowScale(ctx);
  const blend = overlay && c.blend && c.blend !== 'normal' ? (c.blend as GlobalCompositeOperation) : null;

  if (c.mask) {
    // l'image passe par un calque à part, découpé par le masque aux bords adoucis
    const pw = Math.max(1, Math.ceil(w * k));
    const ph = Math.max(1, Math.ceil(h * k));
    const g = layerCtx(0, pw, ph);
    g.setTransform(k, 0, 0, k, 0, 0);
    paintImage(g, f.img, fx, 0, 0, w, h, H, k, 1);
    applyMask(g, c.mask, w, h, k);
    ctx.save();
    if (fr.shadow) ctx.filter = `drop-shadow(0 ${(H * 0.008 * k).toFixed(1)}px ${(H * 0.015 * k).toFixed(1)}px rgba(0,0,0,0.55))`;
    if (blend) ctx.globalCompositeOperation = blend;
    ctx.drawImage(g.canvas, 0, 0, pw, ph, x, y, w, h);
    ctx.restore();
    ctx.restore();
    return;
  }

  ctx.save();
  if (radius > 0) {
    roundRect(ctx, x, y, w, h, radius);
    ctx.clip();
  }
  if (blend) ctx.globalCompositeOperation = blend;
  paintImage(ctx, f.img, fx, x, y, w, h, H, k, a);
  ctx.restore();

  if (fr.border > 0) {
    const bw = fr.border * H;
    ctx.lineWidth = bw;
    ctx.strokeStyle = fr.color;
    roundRect(ctx, x - bw / 2, y - bw / 2, w + bw, h + bw, radius + bw / 2);
    ctx.stroke();
  }
  ctx.restore();
}

function veil(ctx: Ctx, W: number, H: number, color: string, alpha: number) {
  if (alpha <= 0) return;
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;
}

/** Piste principale : un clip, ou deux pendant une transition. */
function drawMain(ctx: Ctx, p: Project, t: number, W: number, H: number, get: FrameGetter) {
  const list = mainClips(p);
  const active = list.filter((c) => isActive(c, t));
  if (!active.length) return;
  const draw = (c: MediaClip, f: Frame | null, o?: TransOpts) => f && drawVisual(ctx, c, f, t - c.start, W, H, false, o);
  if (active.length === 1) {
    draw(active[0], get(active[0]));
    return;
  }
  const [a, b] = active.slice(-2);
  const d = transitionDuration(a, b) || 1e-6;
  const prog = clamp01((t - b.start) / d);
  const fa = get(a);
  const fb = get(b);
  const e = easeInOut(prog);
  switch (b.transition?.kind) {
    case 'black':
    case 'white': {
      const color = b.transition.kind === 'black' ? '#000' : '#fff';
      if (prog < 0.5) {
        draw(a, fa);
        veil(ctx, W, H, color, prog * 2);
      } else {
        draw(b, fb);
        veil(ctx, W, H, color, (1 - prog) * 2);
      }
      break;
    }
    case 'slide':
      draw(a, fa, { dx: -e * W });
      draw(b, fb, { dx: (1 - e) * W });
      break;
    case 'zoom':
      draw(a, fa, { scale: 1 + e * 0.6, alpha: 1 - e });
      draw(b, fb, { scale: 1.4 - 0.4 * e, alpha: e });
      break;
    default: // fondu enchaîné
      draw(a, fa);
      draw(b, fb, { alpha: e });
  }
}

// ——— Formes ———

/** Animation d'entrée/sortie commune aux formes. */
function shapeAnim(s: ShapeClip, lt: number, H: number) {
  const pin = clamp01(lt / 0.3);
  const pout = clamp01((s.duration - lt) / 0.25);
  switch (s.anim) {
    case 'fade':
      return { alpha: pin * pout, scale: 1, dy: 0 };
    case 'pop':
      return { alpha: Math.min(1, pin * 3) * pout, scale: 0.5 + 0.5 * easeOutBack(pin), dy: 0 };
    case 'slide':
      return { alpha: pin * pout, scale: 1, dy: (1 - easeInOut(pin)) * H * 0.05 };
    default:
      return { alpha: 1, scale: 1, dy: 0 };
  }
}

export function shapeRect(s: ShapeClip, W: number, H: number) {
  return { cx: s.x * W, cy: s.y * H, w: s.w * W, h: s.h * H };
}

export function drawShape(ctx: Ctx, s: ShapeClip, lt: number, W: number, H: number, still = false) {
  if (s.shape === 'adjust') return drawAdjust(ctx, s, lt, H, still);
  const an = still ? { alpha: 1, scale: 1, dy: 0 } : shapeAnim(s, lt, H);
  const alpha = an.alpha * s.opacity;
  if (alpha <= 0) return;
  const r = shapeRect(s, W, H);
  const lw = s.stroke * H;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(r.cx, r.cy + an.dy);
  ctx.rotate((s.rotation * Math.PI) / 180);
  ctx.scale(an.scale, an.scale);
  ctx.fillStyle = s.color;
  ctx.strokeStyle = s.color;
  ctx.lineWidth = lw;
  ctx.lineJoin = 'round';
  const x = -r.w / 2;
  const y = -r.h / 2;
  switch (s.shape) {
    case 'circle':
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(1, r.w / 2 - lw / 2), Math.max(1, r.h / 2 - lw / 2), 0, 0, Math.PI * 2);
      if (lw > 0) ctx.stroke();
      else ctx.fill();
      break;
    case 'arrow': {
      const head = Math.min(r.w * 0.4, r.h * 1.6);
      const shaft = r.h * 0.38;
      ctx.beginPath();
      ctx.moveTo(x, -shaft / 2);
      ctx.lineTo(x + r.w - head, -shaft / 2);
      ctx.lineTo(x + r.w - head, y);
      ctx.lineTo(x + r.w, 0);
      ctx.lineTo(x + r.w - head, -y);
      ctx.lineTo(x + r.w - head, shaft / 2);
      ctx.lineTo(x, shaft / 2);
      ctx.closePath();
      if (lw > 0) ctx.stroke();
      else ctx.fill();
      break;
    }
    case 'progress': {
      // barre qui se remplit pendant la durée du clip
      const prog = clamp01(lt / Math.max(s.duration, 0.01));
      const rad = s.radius * H;
      ctx.globalAlpha = alpha * 0.25;
      roundRect(ctx, x, y, r.w, r.h, rad);
      ctx.fill();
      ctx.globalAlpha = alpha;
      if (prog > 0) {
        roundRect(ctx, x, y, r.w * prog, r.h, rad);
        ctx.fill();
      }
      break;
    }
    case 'countdown': {
      const left = Math.max(0, s.duration - lt);
      const n = Math.ceil(left - 1e-6);
      const rad = Math.min(r.w, r.h) / 2;
      const ring = Math.max(lw, H * 0.004);
      ctx.lineWidth = ring;
      ctx.globalAlpha = alpha * 0.25;
      ctx.beginPath();
      ctx.arc(0, 0, rad - ring / 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha;
      const frac = left - Math.floor(left - 1e-6); // part restante de la seconde en cours
      ctx.beginPath();
      ctx.arc(0, 0, rad - ring / 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.font = `700 ${Math.round(rad * 1.1)}px "Space Grotesk", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(n), 0, rad * 0.05);
      break;
    }
    case 'frame': {
      const b = Math.max(lw, 1);
      ctx.lineWidth = b;
      roundRect(ctx, x + b / 2, y + b / 2, r.w - b, r.h - b, s.radius * H);
      ctx.stroke();
      break;
    }
    default: // rectangle et bandeau
      roundRect(ctx, x + lw / 2, y + lw / 2, r.w - lw, r.h - lw, s.radius * H);
      if (lw > 0) ctx.stroke();
      else ctx.fill();
  }
  ctx.restore();
}

// ——— Textes ———

export interface TextLayout {
  lines: string[];
  fontPx: number;
  lineH: number;
  font: string;
  spacing: number; // px entre les lettres
  /** cadre du bloc de texte, en pixels de l'image (sans rotation) */
  box: { x: number; y: number; w: number; h: number };
}

/** Découpe le texte en lignes et calcule son cadre (sert aussi à attraper le texte à la souris). */
export function layoutText(ctx: Ctx, c: TextClip, W: number, H: number): TextLayout {
  const s = c.style;
  const fontPx = Math.max(4, s.size * H);
  const font = `${s.weight} ${fontPx}px "${s.font}", sans-serif`;
  const spacing = (s.letterSpacing ?? 0) * fontPx;
  ctx.font = font;
  setSpacing(ctx, spacing);
  const raw = s.uppercase ? c.text.toUpperCase() : c.text;
  const maxW = W * 0.88;
  const lines: string[] = [];
  for (const para of raw.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(tryLine).width > maxW) {
        lines.push(line);
        line = word;
      } else line = tryLine;
    }
    lines.push(line);
  }
  const lineH = fontPx * 1.18;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width), fontPx * 0.5);
  const h = lineH * lines.length;
  setSpacing(ctx, 0);
  return { lines, fontPx, lineH, font, spacing, box: { x: s.x * W - w / 2, y: s.y * H - h / 2, w, h } };
}

const WORD_STEP = 0.14; // apparition mot à mot

export function drawText(ctx: Ctx, c: TextClip, lt: number, W: number, H: number, still = false) {
  const s = c.style;
  const L = layoutText(ctx, c, W, H);
  const cx = s.x * W;
  const cy = s.y * H;
  const IN = 0.35;
  const OUT = 0.25;
  const pin = clamp01(lt / IN);
  const pout = clamp01((c.duration - lt) / OUT);
  let alpha = 1;
  let scale = 1;
  let dy = 0;
  let lines = L.lines;
  const anim = still ? 'none' : s.anim;
  switch (anim) {
    case 'pop':
      scale = 0.5 + 0.5 * easeOutBack(pin);
      alpha = Math.min(1, pin * 3);
      break;
    case 'fade':
      alpha = pin;
      break;
    case 'slide':
      dy = (1 - easeInOut(pin)) * H * 0.04;
      alpha = pin;
      break;
    case 'zoom':
      scale = 1.6 - 0.6 * easeInOut(pin);
      alpha = pin;
      break;
    case 'typewriter': {
      const total = L.lines.join('').length;
      let shown = Math.floor(lt / 0.045);
      if (shown < total) {
        lines = L.lines.map((l) => {
          const part = l.slice(0, Math.max(0, shown));
          shown -= l.length;
          return part;
        });
      }
      break;
    }
  }
  if (!still) {
    switch (s.animOut ?? 'fade') {
      case 'fade':
        alpha *= pout;
        break;
      case 'pop':
        scale *= 0.6 + 0.4 * pout;
        alpha *= pout;
        break;
      case 'slide':
        dy -= (1 - pout) * H * 0.04;
        alpha *= pout;
        break;
    }
  }
  if (alpha <= 0) return;

  // mot à mot / karaoké : position de chaque mot
  const perWord = anim === 'words' || anim === 'karaoke';
  const wordCount = L.lines.reduce((n, l) => n + l.split(' ').filter(Boolean).length, 0);
  const karaokeStep = c.duration / Math.max(1, wordCount);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy + dy);
  if (s.rotation) ctx.rotate((s.rotation * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.font = L.font;
  setSpacing(ctx, L.spacing);
  ctx.textBaseline = 'middle';
  const top = -L.box.h / 2;

  const paint = (text: string, x: number, y: number, color: string, wordScale = 1) => {
    if (!text) return;
    ctx.save();
    if (wordScale !== 1) {
      ctx.translate(x, y);
      ctx.scale(wordScale, wordScale);
      ctx.translate(-x, -y);
    }
    if (s.outline && s.outlineWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = L.fontPx * s.outlineWidth;
      ctx.strokeStyle = s.outlineColor || '#000';
      ctx.strokeText(text, x, y);
    }
    if (s.glow) {
      ctx.shadowColor = s.glow;
      ctx.shadowBlur = L.fontPx * 0.5 * shadowScale(ctx);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      ctx.shadowBlur = L.fontPx * 0.18 * shadowScale(ctx);
    } else if (s.shadow && !s.outline && !s.background) {
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = L.fontPx * 0.25 * shadowScale(ctx);
    }
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  };

  let wordIndex = 0;
  lines.forEach((line, i) => {
    const y = top + L.lineH * (i + 0.5);
    const full = L.lines[i];
    const fullW = ctx.measureText(full).width;
    if (s.background && line) {
      const padX = L.fontPx * 0.3;
      ctx.fillStyle = s.background;
      roundRect(ctx, -fullW / 2 - padX, y - L.lineH / 2, fullW + padX * 2, L.lineH, L.fontPx * 0.18);
      ctx.fill();
    }
    if (!perWord) {
      ctx.textAlign = 'center';
      paint(line, 0, y, s.color);
      return;
    }
    ctx.textAlign = 'left';
    const space = ctx.measureText(' ').width;
    let x = -fullW / 2;
    for (const word of full.split(' ')) {
      if (!word) continue;
      const ww = ctx.measureText(word).width;
      const k = wordIndex++;
      if (anim === 'words') {
        const lw = lt - k * WORD_STEP;
        if (lw >= 0) {
          const p = clamp01(lw / 0.18);
          ctx.globalAlpha = alpha * Math.min(1, p * 2);
          paint(word, x, y, s.color, 0.6 + 0.4 * easeOutBack(p));
          ctx.globalAlpha = alpha;
        }
      } else {
        const activeWord = Math.min(wordCount - 1, Math.floor(lt / karaokeStep));
        const on = k === activeWord;
        paint(word, x, y, on ? s.highlight || '#ffd23f' : s.color, on ? 1.08 : 1);
      }
      x += ww + space;
    }
  });
  setSpacing(ctx, 0);
  ctx.restore();
}

// ——— Ordre des calques ———

/** Les textes visibles à l'instant t, du fond vers le premier plan. */
export function activeTexts(p: Project, t: number): TextClip[] {
  const order = p.tracks.filter((tr) => tr.kind === 'text' && !tr.muted).map((tr) => tr.id).reverse();
  return order.flatMap((id) => p.clips.filter((c): c is TextClip => c.type === 'text' && c.trackId === id && isActive(c, t)));
}

/** Les incrustations (images, vidéos, formes) visibles à l'instant t, du fond vers le premier plan. */
export function activeOverlays(p: Project, t: number): (MediaClip | ShapeClip)[] {
  const order = p.tracks.filter((tr) => tr.kind === 'overlay' && !tr.muted).map((tr) => tr.id).reverse();
  return order.flatMap((id) =>
    p.clips.filter((c): c is MediaClip | ShapeClip => c.type !== 'text' && c.trackId === id && isActive(c, t)),
  );
}

/** `stillId` : clip affiché sans animation (celui qu'on est en train de modifier, à l'arrêt). */
export function renderFrame(ctx: Ctx, p: Project, t: number, W: number, H: number, get: FrameGetter, stillId?: string | null) {
  currentLuts = p.luts;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  drawMain(ctx, p, t, W, H, get);
  for (const c of activeOverlays(p, t)) {
    if (c.type === 'shape') drawShape(ctx, c, t - c.start, W, H, c.id === stillId);
    else {
      const f = get(c);
      if (f) drawVisual(ctx, c, f, t - c.start, W, H, true);
    }
  }
  for (const c of activeTexts(p, t)) drawText(ctx, c, t - c.start, W, H, c.id === stillId);
}
