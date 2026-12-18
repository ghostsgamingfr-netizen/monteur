export type Aspect = '9:16' | '1:1' | '16:9';

// ——— Médias importés ———

export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaItem {
  id: string;
  kind: MediaKind;
  file: File;
  url: string; // object URL, pour l'aperçu
  name: string;
  duration: number; // secondes (une image n'a pas de durée propre : IMAGE_DURATION)
  width: number; // 0 pour un fichier audio
  height: number;
  hasAudio: boolean;
  thumb: string; // object URL d'une miniature ('' si aucune)
  thumbBlob: Blob | null;
  peaks: Float32Array | null; // amplitude max par tranche, pour la forme d'onde
  peaksPerSec: number;
}

/** Une image fixe peut être étirée aussi longtemps qu'on veut. */
export const IMAGE_DURATION = 3600;
export const DEFAULT_IMAGE_CLIP = 4;

// ——— Rangement des rushes ———

export interface Category {
  id: string;
  name: string;
  color: string;
}

export interface TranscriptSegment {
  start: number; // secondes, dans le média
  end: number;
  text: string;
}

/** Infos de rangement et d'analyse d'un rush (dans le projet, donc annulables et sauvegardées). */
export interface RushInfo {
  category: string | null; // id de catégorie
  stars: number; // 0..5
  note: string;
  markIn: number | null; // points d'entrée/sortie choisis dans la visionneuse
  markOut: number | null;
  bpm?: number;
  beats?: number[]; // instants des temps forts, dans le média
  transcript?: TranscriptSegment[];
}

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'intro', name: 'Intro', color: '#ff8a3d' },
  { id: 'main', name: 'Plan principal', color: '#9cc8ff' },
  { id: 'broll', name: 'Plans de coupe', color: '#7fd49b' },
  { id: 'outro', name: 'Outro', color: '#ff5c8a' },
  { id: 'music', name: 'Musique', color: '#c792ff' },
  { id: 'voice', name: 'Voix', color: '#ffd23f' },
  { id: 'logos', name: 'Logos', color: '#5ee0d6' },
];
export const CATEGORY_COLORS = ['#ff8a3d', '#9cc8ff', '#7fd49b', '#ff5c8a', '#c792ff', '#ffd23f', '#5ee0d6', '#f2f2f2', '#ff6b4a'];

export const emptyRush = (): RushInfo => ({ category: null, stars: 0, note: '', markIn: null, markOut: null });

// ——— Projet ———

export type TrackKind = 'video' | 'overlay' | 'audio' | 'text';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  /** Piste principale aimantée : les clips s'enchaînent sans trou. */
  main?: boolean;
}

export type TransitionKind = 'dissolve' | 'black' | 'white' | 'slide' | 'zoom';

export interface Transition {
  kind: TransitionKind;
  duration: number;
}

export type FilterKind = 'none' | 'bw' | 'sepia' | 'vintage' | 'warm' | 'cold' | 'vivid';

/** Effets d'image d'un clip vidéo ou image. */
export interface VideoFx {
  brightness: number; // 1 = normal
  contrast: number;
  saturation: number;
  filter: FilterKind;
  blur: number; // en millièmes de la hauteur de l'image
  vignette: number; // 0..1
}

/** Cadre autour d'un clip (surtout pour les incrustations). */
export interface Frame {
  border: number; // épaisseur en fraction de la hauteur (0 = aucun)
  color: string;
  radius: number; // arrondi des coins, fraction de la hauteur
  shadow: boolean;
}

/**
 * Position d'un clip image/vidéo. x, y : centre (0..1). scale : 1 = l'image tient dans le cadre
 * (ou le remplit si fit = 'cover'). Sur la piste principale, scale > 1 fait un zoom (punch-in).
 */
export interface Transform {
  x: number;
  y: number;
  scale: number;
  rotation: number; // degrés
  opacity: number;
  fit: 'contain' | 'cover';
  kenBurns: boolean; // zoom lent pendant le clip
}

/** Mode de fusion d'une incrustation avec ce qu'il y a dessous. */
export type BlendMode = 'normal' | 'screen' | 'multiply' | 'overlay' | 'soft-light' | 'lighten' | 'darken' | 'difference';

export const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  screen: 'Écran (éclaircit)',
  multiply: 'Produit (assombrit)',
  overlay: 'Incrustation (contraste)',
  'soft-light': 'Lumière douce',
  lighten: 'Éclaircir',
  darken: 'Obscurcir',
  difference: 'Différence',
};

export type MaskShape = 'circle' | 'rect' | 'heart' | 'star' | 'diamond';

export const MASK_LABELS: Record<MaskShape, string> = {
  circle: 'Cercle',
  rect: 'Rectangle arrondi',
  heart: 'Cœur',
  star: 'Étoile',
  diamond: 'Losange',
};

/** Masque : ne garde qu'une forme de l'image, aux bords plus ou moins adoucis. */
export interface Mask {
  shape: MaskShape;
  feather: number; // 0 = bord net … 1 = très doux
  size: number; // 1 = la forme touche les bords de l'image
}

export interface VoiceFx {
  clear?: boolean; // égaliseur + compresseur pour une voix nette et présente
  denoise?: boolean; // coupe le grondement et le souffle
}

/** Étalonnage (voir grade.ts). Les roues : un point dans un disque de rayon 1. */
export interface Grade {
  exposure: number; // en diaphragmes, -2..2
  temperature: number; // -1 froid … 1 chaud
  tint: number; // -1 vert … 1 magenta
  shadows: { x: number; y: number };
  midtones: { x: number; y: number };
  highlights: { x: number; y: number };
  lutId: string | null;
  lutAmount: number; // 0..1
}

/** LUT 3D importée (.cube), en octets RGB encodés en base64. */
export interface Lut {
  id: string;
  name: string;
  size: number;
  data: string;
}

interface ClipBase {
  id: string;
  trackId: string;
  start: number; // position sur la timeline (s). Calculée pour la piste principale.
}

export interface MediaClip extends ClipBase {
  type: 'media';
  mediaId: string;
  in: number; // début dans le média (s)
  out: number; // fin dans le média (s)
  volume: number; // 1 = 100 %
  fadeIn: number; // fondu du son (s)
  fadeOut: number;
  speed?: number; // 1 = vitesse normale
  /** Transition avec le clip précédent (piste principale seulement). */
  transition?: Transition;
  fx?: VideoFx;
  transform?: Transform;
  frame?: Frame;
  /** vidéo principale : bandes remplies par la même image floutée (vidéo horizontale en vertical) */
  backdrop?: 'blur';
  grade?: Grade;
  /** traitement de la voix (voir audiofx.ts) */
  voice?: VoiceFx;
  /** 0..1 : baisse automatique de ce son quand quelqu'un parle (musique) */
  duck?: number;
  blend?: BlendMode;
  mask?: Mask;
  /** le son de cette vidéo a été détaché sur une piste son (il n'est plus joué ici) */
  audioDetached?: boolean;
  /** son détaché : clip vidéo auquel il reste calé, et son décalage par rapport à lui (s) */
  linkedTo?: string;
  linkOffset?: number;
}

export type TextFont = 'Space Grotesk' | 'Inter' | 'Anton' | 'Playfair Display' | 'Permanent Marker';
export type TextAnim = 'none' | 'pop' | 'fade' | 'slide' | 'zoom' | 'typewriter' | 'words' | 'karaoke';
export type TextAnimOut = 'none' | 'fade' | 'pop' | 'slide';

export interface TextStyle {
  font: TextFont;
  size: number; // hauteur de police en fraction de la hauteur de l'image
  weight: 400 | 700;
  uppercase: boolean;
  color: string;
  background: string | null; // bandeau derrière le texte
  outline: boolean;
  outlineColor: string;
  outlineWidth: number; // en fraction de la taille de police
  shadow: boolean;
  glow: string | null; // lueur (effet néon)
  highlight: string; // couleur du mot en cours (karaoké)
  letterSpacing: number; // en fraction de la taille de police
  rotation: number; // degrés
  x: number; // centre, 0..1
  y: number;
  anim: TextAnim;
  animOut: TextAnimOut;
}

export interface TextClip extends ClipBase {
  type: 'text';
  text: string;
  duration: number;
  style: TextStyle;
}

export type ShapeKind = 'rect' | 'circle' | 'band' | 'frame' | 'arrow' | 'adjust' | 'progress' | 'countdown';

export interface ShapeClip extends ClipBase {
  type: 'shape';
  shape: ShapeKind;
  duration: number;
  color: string;
  opacity: number;
  x: number; // centre 0..1
  y: number;
  w: number; // fraction de la largeur
  h: number; // fraction de la hauteur
  stroke: number; // 0 = plein ; sinon épaisseur du trait (fraction de la hauteur)
  radius: number; // fraction de la hauteur
  rotation: number;
  anim: 'none' | 'fade' | 'pop' | 'slide';
  /** calque d'effets : effets appliqués à tout ce qui est en dessous */
  fx?: VideoFx;
  grade?: Grade;
}

export type Clip = MediaClip | TextClip | ShapeClip;

export interface Project {
  aspect: Aspect;
  tracks: Track[];
  clips: Clip[];
  categories: Category[];
  rushes: Record<string, RushInfo>;
  /** LUT importées pour l'étalonnage */
  luts?: Record<string, Lut>;
}

// ——— Constantes et aides ———

export const MIN_CLIP = 0.1;
export const MAX_GAIN = 2;

export const TRANSITION_LABELS: Record<TransitionKind, string> = {
  dissolve: 'Fondu enchaîné',
  black: 'Passage au noir',
  white: 'Flash blanc',
  slide: 'Glissement',
  zoom: 'Zoom',
};

export const FILTER_LABELS: Record<FilterKind, string> = {
  none: 'Aucun',
  bw: 'Noir et blanc',
  sepia: 'Sépia',
  vintage: 'Vintage',
  warm: 'Chaud',
  cold: 'Froid',
  vivid: 'Éclatant',
};

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  rect: 'Rectangle',
  circle: 'Cercle',
  band: 'Bandeau',
  frame: 'Cadre',
  arrow: 'Flèche',
  adjust: "Calque d'effets",
  progress: 'Barre de progression',
  countdown: 'Compte à rebours',
};

export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: 'Space Grotesk',
  size: 0.055,
  weight: 700,
  uppercase: true,
  color: '#ffffff',
  background: null,
  outline: true,
  outlineColor: '#000000',
  outlineWidth: 0.16,
  shadow: true,
  glow: null,
  highlight: '#ffd23f',
  letterSpacing: 0,
  rotation: 0,
  x: 0.5,
  y: 0.72,
  anim: 'pop',
  animOut: 'fade',
};

/** Styles de texte prêts à l'emploi. */
export const TEXT_PRESETS: Record<string, { label: string; style: Partial<TextStyle> }> = {
  tiktok: { label: 'TikTok', style: { font: 'Space Grotesk', weight: 700, uppercase: true, color: '#ffffff', background: null, outline: true, outlineColor: '#000000', outlineWidth: 0.18, glow: null, letterSpacing: 0, anim: 'pop', animOut: 'fade' } },
  neon: { label: 'Néon', style: { font: 'Inter', weight: 700, uppercase: true, color: '#fdf3ff', background: null, outline: false, glow: '#ff3df2', letterSpacing: 0.06, anim: 'fade', animOut: 'fade' } },
  cinema: { label: 'Titre ciné', style: { font: 'Playfair Display', weight: 400, uppercase: true, color: '#f4efe6', background: null, outline: false, shadow: true, glow: null, letterSpacing: 0.25, anim: 'fade', animOut: 'fade', size: 0.045 } },
  subtitle: { label: 'Sous-titre', style: { font: 'Inter', weight: 700, uppercase: false, color: '#ffffff', background: '#000000b3', outline: false, glow: null, letterSpacing: 0, anim: 'none', animOut: 'none', size: 0.038, y: 0.8 } },
  karaoke: { label: 'Mot à mot', style: { font: 'Anton', weight: 400, uppercase: true, color: '#ffffff', background: null, outline: true, outlineColor: '#000000', outlineWidth: 0.16, glow: null, highlight: '#ffd23f', letterSpacing: 0.02, anim: 'karaoke', animOut: 'none', size: 0.06 } },
  marker: { label: 'Feutre', style: { font: 'Permanent Marker', weight: 400, uppercase: false, color: '#ffd23f', background: null, outline: true, outlineColor: '#1a1a1a', outlineWidth: 0.12, glow: null, letterSpacing: 0, rotation: -4, anim: 'pop', animOut: 'pop' } },
};

export const DEFAULT_FX: VideoFx = { brightness: 1, contrast: 1, saturation: 1, filter: 'none', blur: 0, vignette: 0 };
export const DEFAULT_FRAME: Frame = { border: 0, color: '#ffffff', radius: 0, shadow: false };
export const MAIN_TRANSFORM: Transform = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, fit: 'contain', kenBurns: false };
export const OVERLAY_TRANSFORM: Transform = { x: 0.7, y: 0.28, scale: 0.4, rotation: 0, opacity: 1, fit: 'contain', kenBurns: false };
export const OVERLAY_FRAME: Frame = { border: 0.004, color: '#ffffff', radius: 0.012, shadow: true };

export function defaultShape(kind: ShapeKind): Omit<ShapeClip, 'id' | 'trackId' | 'start'> {
  const base = { type: 'shape' as const, shape: kind, duration: 3, color: '#ff8a3d', opacity: 1, x: 0.5, y: 0.5, w: 0.4, h: 0.15, stroke: 0, radius: 0.01, rotation: 0, anim: 'pop' as const };
  switch (kind) {
    case 'circle':
      return { ...base, w: 0.25, h: 0.25, stroke: 0.006, color: '#ff3b3b' };
    case 'band':
      return { ...base, w: 1, h: 0.1, y: 0.85, color: '#000000', opacity: 0.6, radius: 0, anim: 'slide' };
    case 'frame':
      return { ...base, w: 1, h: 1, stroke: 0.02, color: '#ffffff', radius: 0, anim: 'fade' };
    case 'arrow':
      return { ...base, w: 0.3, h: 0.08, color: '#ffd23f' };
    case 'adjust':
      return { ...base, w: 1, h: 1, anim: 'none', color: '#c792ff', fx: { ...DEFAULT_FX, filter: 'bw' } };
    case 'progress':
      return { ...base, w: 1, h: 0.012, y: 0.994, radius: 0, anim: 'none', color: '#ff8a3d', duration: 10 };
    case 'countdown':
      return { ...base, w: 0.22, h: 0.22, y: 0.4, color: '#ffffff', stroke: 0.008, anim: 'fade', duration: 5 };
    default:
      return base;
  }
}

export const DEFAULT_TRACKS: Track[] = [
  { id: 't1', kind: 'text', name: 'Texte 1', muted: false },
  { id: 't2', kind: 'text', name: 'Texte 2', muted: false },
  { id: 'o1', kind: 'overlay', name: 'Incrustation 1', muted: false },
  { id: 'o2', kind: 'overlay', name: 'Incrustation 2', muted: false },
  { id: 'v1', kind: 'video', name: 'Vidéo', muted: false, main: true },
  { id: 'a1', kind: 'audio', name: 'Musique', muted: false },
  { id: 'a2', kind: 'audio', name: 'Voix / son', muted: false },
];

export function defaultProject(): Project {
  return {
    aspect: '9:16',
    tracks: DEFAULT_TRACKS.map((t) => ({ ...t })),
    clips: [],
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    rushes: {},
  };
}

/** Ordre des groupes de pistes, de haut en bas (= du premier plan vers le fond). */
const TRACK_RANK: Record<TrackKind, number> = { text: 0, overlay: 1, video: 2, audio: 3 };
export const sortTracks = (tracks: Track[]) => [...tracks].sort((a, b) => TRACK_RANK[a.kind] - TRACK_RANK[b.kind]);

export const TRACK_LABELS: Record<Exclude<TrackKind, 'video'>, string> = { text: 'Texte', overlay: 'Incrustation', audio: 'Son' };

/** Nom libre pour une nouvelle piste : « Texte 3 », « Son 4 »… */
export function nextTrackName(tracks: Track[], kind: Exclude<TrackKind, 'video'>) {
  const base = TRACK_LABELS[kind];
  const used = new Set(tracks.map((t) => t.name));
  for (let i = tracks.filter((t) => t.kind === kind).length + 1; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Met à niveau un projet enregistré par une version précédente. */
export function migrateProject(p: Partial<Project>): Project {
  const tracks = [...(p.tracks ?? DEFAULT_TRACKS)];
  const hadKinds = new Set(tracks.map((t) => t.kind));
  for (const def of DEFAULT_TRACKS) {
    if (tracks.some((t) => t.id === def.id)) continue;
    // les pistes sont modifiables : on n'ajoute que les genres apparus dans une version plus récente
    if (p.tracks && hadKinds.has(def.kind)) continue;
    // les pistes d'incrustation vont juste au-dessus de la vidéo principale
    const at = def.kind === 'overlay' ? tracks.findIndex((t) => t.main) : tracks.length;
    tracks.splice(at < 0 ? tracks.length : at, 0, { ...def });
  }
  const clips = (p.clips ?? []).map((c) => (c.type === 'text' ? { ...c, style: { ...DEFAULT_TEXT_STYLE, ...c.style } } : c));
  return {
    aspect: p.aspect ?? '9:16',
    tracks: sortTracks(tracks),
    clips,
    categories: p.categories ?? DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    rushes: p.rushes ?? {},
  };
}

export const speedOf = (c: MediaClip) => c.speed ?? 1;
export const clipDuration = (c: Clip) => (c.type === 'media' ? (c.out - c.in) / speedOf(c) : c.duration);
export const clipEnd = (c: Clip) => c.start + clipDuration(c);
/** Instant dans le média qui correspond à l'instant local lt du clip. */
export const mediaTime = (c: MediaClip, lt: number) => c.in + lt * speedOf(c);
/** Même règle partout (aperçu, export) pour savoir si un clip est visible à l'instant t. */
export const isActive = (c: Clip, t: number) => t >= c.start - 1e-9 && t < clipEnd(c) - 1e-9;

export const mainTrack = (p: Project) => p.tracks.find((t) => t.main)!;
export const mainClips = (p: Project) => {
  const id = mainTrack(p).id;
  return p.clips.filter((c): c is MediaClip => c.trackId === id && c.type === 'media');
};

export const projectDuration = (p: Project) => p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);

export const rushOf = (p: Project, mediaId: string): RushInfo => p.rushes[mediaId] ?? emptyRush();
export const categoryOf = (p: Project, mediaId: string) => {
  const id = p.rushes[mediaId]?.category;
  return id ? p.categories.find((c) => c.id === id) ?? null : null;
};

/** Durée réelle d'une transition (limitée par la longueur des deux clips). */
export function transitionDuration(prev: MediaClip, cur: MediaClip): number {
  if (!cur.transition) return 0;
  return Math.max(0, Math.min(cur.transition.duration, clipDuration(prev) / 2, clipDuration(cur) / 2));
}

/** Recalcule la position des clips de la piste principale (enchaînés, chevauchés par les transitions). */
export function normalize(p: Project): Project {
  const mainId = mainTrack(p).id;
  let t = 0;
  let prev: MediaClip | null = null;
  const clips = p.clips.map((c) => {
    if (c.trackId !== mainId || c.type !== 'media') return c;
    let start = t;
    let transition = c.transition;
    if (!prev) transition = undefined; // le premier clip n'a pas de transition
    else start = t - transitionDuration(prev, { ...c, transition });
    const next: MediaClip = { ...c, start, transition };
    t = start + clipDuration(next);
    prev = next;
    return next;
  });
  // les sons détachés suivent leur vidéo
  const byId = new Map(clips.map((c) => [c.id, c]));
  const linked = clips.map((c) => {
    if (c.type !== 'media' || !c.linkedTo) return c;
    const v = byId.get(c.linkedTo);
    return v ? { ...c, start: Math.max(0, v.start + (c.linkOffset ?? 0)) } : c;
  });
  return { ...p, clips: linked };
}

/**
 * Volume d'un clip média à l'instant local lt (secondes depuis son début),
 * fondus et transitions compris. Sert à l'aperçu et à l'export.
 */
export function gainAt(p: Project, c: MediaClip, lt: number): number {
  const track = p.tracks.find((t) => t.id === c.trackId);
  if (!track || track.muted || c.audioDetached) return 0;
  const d = clipDuration(c);
  let g = c.volume;
  if (c.fadeIn > 0 && lt < c.fadeIn) g *= Math.max(0, lt / c.fadeIn);
  if (c.fadeOut > 0 && lt > d - c.fadeOut) g *= Math.max(0, (d - lt) / c.fadeOut);
  if (track.main) {
    const list = mainClips(p);
    const i = list.findIndex((x) => x.id === c.id);
    if (i > 0) {
      const tin = transitionDuration(list[i - 1], c);
      if (tin > 0 && lt < tin) g *= lt / tin;
    }
    if (i >= 0 && i < list.length - 1) {
      const tout = transitionDuration(c, list[i + 1]);
      if (tout > 0 && lt > d - tout) g *= (d - lt) / tout;
    }
  }
  return Math.max(0, Math.min(MAX_GAIN, g));
}

/** Place un clip libre sans chevaucher les autres clips de sa piste ; null si impossible. */
export function resolveOverlap(p: Project, clipId: string, trackId: string, desired: number, dur: number): number | null {
  const others = p.clips
    .filter((c) => c.trackId === trackId && c.id !== clipId)
    .map((c) => [c.start, clipEnd(c)] as const)
    .sort((a, b) => a[0] - b[0]);
  const fits = (s: number) => s >= -1e-9 && others.every(([a, b]) => s + dur <= a + 1e-6 || s >= b - 1e-6);
  desired = Math.max(0, desired);
  if (fits(desired)) return desired;
  const candidates = others.flatMap(([a, b]) => [a - dur, b]).filter(fits);
  if (!candidates.length) return null;
  return candidates.reduce((best, s) => (Math.abs(s - desired) < Math.abs(best - desired) ? s : best));
}

export const ASPECT_SIZES: Record<Aspect, { w: number; h: number }> = {
  '9:16': { w: 1080, h: 1920 },
  '1:1': { w: 1080, h: 1080 },
  '16:9': { w: 1920, h: 1080 },
};

export function formatTime(t: number, withFrames = true): string {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const base = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  if (!withFrames) return base;
  const cs = Math.floor((t % 1) * 100);
  return `${base}.${String(cs).padStart(2, '0')}`;
}

export const uid = () => Math.random().toString(36).slice(2, 10);
