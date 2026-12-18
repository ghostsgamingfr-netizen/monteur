/**
 * Étalonnage d'une image sur la carte graphique (WebGL2) : balance des blancs, trois roues de couleur
 * (ombres, tons moyens, hautes lumières), exposition et LUT 3D (.cube).
 * Utilisé par le compositeur : même rendu dans l'aperçu et à l'export.
 */
import { Grade, Lut } from './types';

export const DEFAULT_GRADE: Grade = {
  exposure: 0,
  temperature: 0,
  tint: 0,
  shadows: { x: 0, y: 0 },
  midtones: { x: 0, y: 0 },
  highlights: { x: 0, y: 0 },
  lutId: null,
  lutAmount: 1,
};

export function isNeutral(g: Grade | undefined): boolean {
  if (!g) return true;
  const w = (p: { x: number; y: number }) => Math.abs(p.x) < 1e-3 && Math.abs(p.y) < 1e-3;
  return !g.exposure && !g.temperature && !g.tint && w(g.shadows) && w(g.midtones) && w(g.highlights) && !(g.lutId && g.lutAmount > 0);
}

/** Point d'une roue (disque de rayon 1) → décalage RGB de moyenne nulle. Rouge en haut, comme sur les roues classiques. */
export function wheelOffset(p: { x: number; y: number }, strength = 0.18): [number, number, number] {
  const r = Math.min(1, Math.hypot(p.x, p.y));
  if (r < 1e-4) return [0, 0, 0];
  const a = Math.atan2(-p.y, p.x); // angle écran → angle mathématique
  const hue = (k: number) => Math.cos(a - (Math.PI / 2 + (k * 2 * Math.PI) / 3));
  return [hue(0) * r * strength, hue(-1) * r * strength, hue(1) * r * strength];
}

const VS = `#version 300 es
in vec2 p;
out vec2 uv;
void main() { uv = vec2((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
out vec4 o;
uniform sampler2D img;
uniform sampler3D lut;
uniform float useLut, lutAmount, lutSize, exposure, temperature, tint;
uniform vec3 sh, mi, hi;
void main() {
  vec4 c = texture(img, uv);
  vec3 col = c.a > 0.0 ? c.rgb / c.a : c.rgb;
  col *= exp2(exposure);
  col *= vec3(1.0 + 0.12 * temperature, 1.0 - 0.12 * tint, 1.0 - 0.12 * temperature);
  float l = dot(clamp(col, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
  float ws = 1.0 - smoothstep(0.0, 0.55, l);
  float wh = smoothstep(0.45, 1.0, l);
  float wm = 1.0 - abs(l - 0.5) * 2.0;
  col += sh * ws + mi * max(wm, 0.0) + hi * wh;
  col = clamp(col, 0.0, 1.0);
  if (useLut > 0.5) col = mix(col, texture(lut, col * ((lutSize - 1.0) / lutSize) + 0.5 / lutSize).rgb, lutAmount);
  o = vec4(col * c.a, c.a);
}`;

interface GL {
  gl: WebGL2RenderingContext;
  canvas: OffscreenCanvas | HTMLCanvasElement;
  prog: WebGLProgram;
  tex: WebGLTexture;
  lutTex: WebGLTexture;
  lutKey: string | null;
  u: Record<string, WebGLUniformLocation | null>;
}

let state: GL | null | undefined;

function init(): GL | null {
  try {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(16, 16) : document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) return null;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const lutTex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, lutTex);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const u: GL['u'] = {};
    for (const n of ['img', 'lut', 'useLut', 'lutAmount', 'lutSize', 'exposure', 'temperature', 'tint', 'sh', 'mi', 'hi']) u[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(u.img, 0);
    gl.uniform1i(u.lut, 1);
    return { gl, canvas, prog, tex, lutTex, lutKey: null, u };
  } catch (e) {
    console.warn('Étalonnage indisponible (WebGL2) :', e);
    return null;
  }
}

/**
 * Renvoie l'image étalonnée (un canvas à dessiner tout de suite : il est réutilisé au prochain appel),
 * ou l'image d'origine si l'étalonnage est neutre ou impossible.
 */
export function gradeImage(img: CanvasImageSource, w: number, h: number, g: Grade | undefined, luts: Record<string, Lut> | undefined): CanvasImageSource {
  if (!g || isNeutral(g)) return img;
  if (state === undefined) state = init();
  if (!state) return img;
  const { gl, canvas, u } = state;
  // taille de travail plafonnée (l'image est de toute façon redimensionnée au dessin)
  const k = Math.min(1, 1920 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * k));
  const ch = Math.max(1, Math.round(h * k));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  gl.viewport(0, 0, cw, ch);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, state.tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img as TexImageSource);
  } catch {
    return img;
  }
  const lut = g.lutId ? luts?.[g.lutId] : undefined;
  if (lut && state.lutKey !== lut.id) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, state.lutTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); // interdit pour une texture 3D venant d'un tableau
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, lut.size, lut.size, lut.size, 0, gl.RGB, gl.UNSIGNED_BYTE, decodeLut(lut));
    state.lutKey = lut.id;
  }
  gl.uniform1f(u.useLut, lut ? 1 : 0);
  gl.uniform1f(u.lutAmount, g.lutAmount);
  gl.uniform1f(u.lutSize, lut?.size ?? 2);
  gl.uniform1f(u.exposure, g.exposure);
  gl.uniform1f(u.temperature, g.temperature);
  gl.uniform1f(u.tint, g.tint);
  gl.uniform3fv(u.sh, wheelOffset(g.shadows, 0.15));
  gl.uniform3fv(u.mi, wheelOffset(g.midtones, 0.12));
  gl.uniform3fv(u.hi, wheelOffset(g.highlights, 0.12));
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return canvas;
}

// ——— LUT .cube ———

const lutCache = new Map<string, Uint8Array>();
function decodeLut(l: Lut): Uint8Array {
  let d = lutCache.get(l.id);
  if (!d) {
    const bin = atob(l.data);
    d = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) d[i] = bin.charCodeAt(i);
    lutCache.set(l.id, d);
  }
  return d;
}

/** Lit un fichier .cube (LUT 3D, rouge qui varie le plus vite) et le compacte en octets base64. */
export function parseCube(text: string, name: string, id: string): Lut {
  let size = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'LUT_3D_SIZE') size = Number(parts[1]);
    else if (key === 'LUT_1D_SIZE') throw new Error('Ce fichier est une LUT 1D : seules les LUT 3D (.cube) sont prises en charge.');
    else if (key === 'DOMAIN_MIN') min = parts.slice(1, 4).map(Number);
    else if (key === 'DOMAIN_MAX') max = parts.slice(1, 4).map(Number);
    else if (/^[-+.\d]/.test(parts[0]) && parts.length >= 3) values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (!size || size < 2 || size > 65) throw new Error('Fichier .cube illisible (LUT_3D_SIZE manquant ou invalide).');
  if (values.length < size ** 3 * 3) throw new Error(`Fichier .cube incomplet : ${values.length / 3} couleurs au lieu de ${size ** 3}.`);
  const bytes = new Uint8Array(size ** 3 * 3);
  for (let i = 0; i < bytes.length; i++) {
    const c = i % 3;
    const v = (values[i] - min[c]) / (max[c] - min[c] || 1);
    bytes[i] = Math.round(Math.max(0, Math.min(1, v)) * 255);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { id, name, size, data: btoa(bin) };
}

// ——— Préréglages ———

export const GRADE_PRESETS: { id: string; label: string; swatch: string; grade: Partial<Grade> }[] = [
  { id: 'teal-orange', label: 'Bleu-orange', swatch: 'linear-gradient(135deg,#1d6f7a,#f08a3c)', grade: { shadows: { x: -0.45, y: 0.55 }, highlights: { x: 0.35, y: -0.5 }, temperature: 0.1 } },
  { id: 'golden', label: 'Heure dorée', swatch: 'linear-gradient(135deg,#7a4a1d,#ffcf6b)', grade: { temperature: 0.6, highlights: { x: 0.3, y: -0.6 }, exposure: 0.05 } },
  { id: 'night', label: 'Nuit', swatch: 'linear-gradient(135deg,#0b1a3a,#4a6fa5)', grade: { temperature: -0.7, exposure: -0.35, shadows: { x: -0.2, y: 0.6 } } },
  { id: 'matrix', label: 'Vert numérique', swatch: 'linear-gradient(135deg,#06210f,#7fd49b)', grade: { tint: -0.6, midtones: { x: -0.55, y: -0.2 }, shadows: { x: -0.3, y: 0 } } },
  { id: 'pastel', label: 'Pastel', swatch: 'linear-gradient(135deg,#f7c6d9,#bfe3f2)', grade: { exposure: 0.15, shadows: { x: 0.25, y: 0.3 }, highlights: { x: -0.2, y: 0.2 } } },
  { id: 'warm-film', label: 'Pellicule chaude', swatch: 'linear-gradient(135deg,#5a3720,#e6b17a)', grade: { temperature: 0.35, tint: 0.15, shadows: { x: 0.2, y: -0.45 } } },
];
