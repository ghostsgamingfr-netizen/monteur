/**
 * Compositeur commun à l'aperçu et à l'export : une image de la timeline à l'instant t.
 * Ce qu'on voit dans l'aperçu est donc exactement ce qui sera exporté.
 * Ordre des calques : vidéo principale → incrustations (images, vidéos, formes) → textes.
 */
import {
  DEFAULT_FX,
  DEFAULT_FRAME,
  MAIN_TRANSFORM,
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

function filterString(fx: VideoFx, H: number): string {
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
  if (fx.blur > 0) parts.push(`blur(${((fx.blur / 1000) * H).toFixed(1)}px)`);
  return parts.length ? parts.join(' ') : 'none';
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

  if (fr.shadow) {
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

  ctx.save();
  if (radius > 0) {
    roundRect(ctx, x, y, w, h, radius);
    ctx.clip();
  }
  ctx.filter = filterString(fx, H);
  ctx.drawImage(f.img, x, y, w, h);
  ctx.filter = 'none';
  if (fx.filter === 'warm' || fx.filter === 'cold') {
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = a * 0.35;
    ctx.fillStyle = fx.filter === 'warm' ? '#ff9a3c' : '#3c8cff';
    ctx.fillRect(x, y, w, h);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = a;
  }
  if (fx.vignette > 0) {
    const g = ctx.createRadialGradient(0, 0, Math.min(w, h) * 0.25, 0, 0, Math.hypot(w, h) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${0.85 * fx.vignette})`);
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  }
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
