/**
 * Bibliothèque d'effets : des réglages tout prêts qu'on glisse sur un clip de la timeline
 * (ou qu'on applique d'un clic à la sélection). Chaque effet ne fait que modifier les réglages
 * existants du clip : tout reste modifiable ensuite dans l'inspecteur, et annulable.
 */
import {
  BLEND_LABELS,
  BlendMode,
  Clip,
  MASK_LABELS,
  MaskShape,
  DEFAULT_FX,
  FilterKind,
  MAIN_TRANSFORM,
  MediaItem,
  Project,
  TextAnim,
  TextAnimOut,
  TransitionKind,
  VideoFx,
  clipDuration,
  mainClips,
  mainTrack,
} from './types';
import { DEFAULT_GRADE, GRADE_PRESETS } from './grade';

export type EffectGroup = 'transition' | 'look' | 'grade' | 'motion' | 'mask' | 'blend' | 'text-in' | 'text-out' | 'sound';

export const EFFECT_GROUPS: Record<EffectGroup, string> = {
  transition: 'Transitions',
  look: 'Looks',
  grade: 'Étalonnage',
  motion: 'Cadrage et mouvement',
  mask: 'Masques',
  blend: 'Fusion',
  'text-in': 'Entrée du texte',
  'text-out': 'Sortie du texte',
  sound: 'Son',
};

/** Ce qu'il faut savoir d'un clip pour décider si un effet s'y applique. */
interface Ctx {
  c: Clip;
  media?: MediaItem;
  isMain: boolean;
  isFirst: boolean;
  isOverlay: boolean;
}

export interface Effect {
  id: string;
  group: EffectGroup;
  label: string;
  hint: string;
  /** couleur de la vignette (dégradé) */
  swatch: string;
  applies: (x: Ctx) => boolean;
  apply: (c: Clip) => Partial<Clip>;
}

const visual = ({ c, media }: Ctx) => c.type === 'media' && media?.kind !== 'audio';
const overlayVisual = (x: Ctx) => visual(x) && x.isOverlay;
/** les looks vont aussi sur un calque d'effets */
const lookable = (x: Ctx) => visual(x) || (x.c.type === 'shape' && x.c.shape === 'adjust');
const text = ({ c }: Ctx) => c.type === 'text';
const audible = ({ c, media }: Ctx) => c.type === 'media' && !!media?.hasAudio && !c.audioDetached;

const transition = (kind: TransitionKind, label: string, hint: string, swatch: string): Effect => ({
  id: `tr-${kind}`,
  group: 'transition',
  label,
  hint: `${hint} Se pose sur le clip qui arrive.`,
  swatch,
  applies: ({ c, isMain, isFirst }) => c.type === 'media' && isMain && !isFirst,
  apply: (c) => ({ transition: { kind, duration: c.type === 'media' && c.transition ? c.transition.duration : 0.5 } }),
});

const look = (id: string, label: string, hint: string, swatch: string, fx: Partial<VideoFx>): Effect => ({
  id: `look-${id}`,
  group: 'look',
  label,
  hint,
  swatch,
  applies: lookable,
  apply: () => ({ fx: { ...DEFAULT_FX, ...fx } }),
});

const filter = (f: FilterKind) => ({ filter: f });

const textIn = (anim: TextAnim, label: string, hint: string): Effect => ({
  id: `in-${anim}`,
  group: 'text-in',
  label,
  hint,
  swatch: 'linear-gradient(135deg,#ff9a5a,#ffcf6b)',
  applies: text,
  apply: (c) => (c.type === 'text' ? { style: { ...c.style, anim } } : {}),
});

const textOut = (animOut: TextAnimOut, label: string, hint: string): Effect => ({
  id: `out-${animOut}`,
  group: 'text-out',
  label,
  hint,
  swatch: 'linear-gradient(135deg,#ffcf6b,#ff7a8a)',
  applies: text,
  apply: (c) => (c.type === 'text' ? { style: { ...c.style, animOut } } : {}),
});

const transformOf = (c: Clip) => (c.type === 'media' ? { ...MAIN_TRANSFORM, ...c.transform } : MAIN_TRANSFORM);

export const EFFECTS: Effect[] = [
  transition('dissolve', 'Fondu enchaîné', 'Les deux plans se mélangent.', 'linear-gradient(90deg,#3d64a3,#c792ff)'),
  transition('black', 'Passage au noir', 'L’image passe par le noir.', 'linear-gradient(90deg,#3d64a3,#000,#c792ff)'),
  transition('white', 'Flash blanc', 'Un éclair blanc entre les deux plans.', 'linear-gradient(90deg,#3d64a3,#fff,#c792ff)'),
  transition('slide', 'Glissement', 'Le nouveau plan pousse l’ancien.', 'linear-gradient(90deg,#3d64a3 50%,#c792ff 50%)'),
  transition('zoom', 'Zoom', 'Le nouveau plan arrive en zoomant.', 'radial-gradient(circle,#c792ff 30%,#3d64a3 70%)'),

  look('bw', 'Noir et blanc', 'Image en noir et blanc.', 'linear-gradient(135deg,#222,#ddd)', filter('bw')),
  look('sepia', 'Sépia', 'Ton brun de vieille photo.', 'linear-gradient(135deg,#704214,#e6c79c)', filter('sepia')),
  look('vintage', 'Vintage', 'Couleurs passées et coins sombres.', 'linear-gradient(135deg,#6b4e3d,#d9b38c)', { filter: 'vintage', vignette: 0.35 }),
  look('warm', 'Chaud', 'Lumière dorée.', 'linear-gradient(135deg,#ff8a3d,#ffd27a)', filter('warm')),
  look('cold', 'Froid', 'Ambiance bleutée.', 'linear-gradient(135deg,#2b5876,#9cc8ff)', filter('cold')),
  look('vivid', 'Éclatant', 'Couleurs plus vives.', 'linear-gradient(135deg,#ff2d75,#2dd4ff)', filter('vivid')),
  look('cine', 'Ciné', 'Contraste fort, couleurs retenues, bords assombris.', 'linear-gradient(135deg,#0f2027,#2c5364,#d4a373)', { contrast: 1.15, saturation: 0.85, vignette: 0.45 }),
  look('punchy', 'Contrasté', 'Image plus dure et saturée.', 'linear-gradient(135deg,#000,#ff5c8a)', { contrast: 1.3, saturation: 1.15 }),
  look('faded', 'Délavé', 'Doux, pastel, un peu lavé.', 'linear-gradient(135deg,#b8c6db,#f5e6e8)', { contrast: 0.85, saturation: 0.7, brightness: 1.06 }),
  look('dream', 'Rêve', 'Lumineux et légèrement flou.', 'linear-gradient(135deg,#fbc2eb,#a6c1ee)', { brightness: 1.08, saturation: 1.1, blur: 2 }),
  look('none', 'Sans look', 'Enlève tous les effets d’image.', 'linear-gradient(135deg,#555,#999)', {}),

  ...GRADE_PRESETS.map(
    (g): Effect => ({
      id: `grade-${g.id}`,
      group: 'grade',
      label: g.label,
      hint: 'Étalonnage tout prêt (température et roues de couleur), à affiner dans l’inspecteur.',
      swatch: g.swatch,
      applies: lookable,
      apply: (c) => ({ grade: { ...DEFAULT_GRADE, ...(c.type !== 'text' ? { lutId: c.grade?.lutId ?? null, lutAmount: c.grade?.lutAmount ?? 1 } : {}), ...g.grade } }),
    }),
  ),
  {
    id: 'grade-none',
    group: 'grade',
    label: 'Sans étalonnage',
    hint: 'Enlève l’étalonnage du clip.',
    swatch: 'linear-gradient(135deg,#555,#999)',
    applies: lookable,
    apply: () => ({ grade: undefined }),
  },

  {
    id: 'mo-kenburns',
    group: 'motion',
    label: 'Zoom lent',
    hint: 'L’image avance doucement pendant tout le clip (effet Ken Burns).',
    swatch: 'radial-gradient(circle,#7fd49b 20%,#2b5876 75%)',
    applies: visual,
    apply: (c) => ({ transform: { ...transformOf(c), kenBurns: true } }),
  },
  {
    id: 'mo-punch',
    group: 'motion',
    label: 'Zoom avant',
    hint: 'Recadre plus serré (+15 %), pour rythmer un plan fixe.',
    swatch: 'radial-gradient(circle,#2b5876 35%,#7fd49b 36%)',
    applies: visual,
    apply: (c) => ({ transform: { ...transformOf(c), scale: 1.15 } }),
  },
  {
    id: 'mo-cover',
    group: 'motion',
    label: 'Remplir le cadre',
    hint: 'L’image remplit tout le format, quitte à rogner les bords.',
    swatch: 'linear-gradient(135deg,#2b5876,#7fd49b)',
    applies: visual,
    apply: (c) => ({ transform: { ...transformOf(c), fit: 'cover' } }),
  },
  {
    id: 'mo-contain',
    group: 'motion',
    label: 'Image entière',
    hint: 'Montre toute l’image, avec des bandes si besoin.',
    swatch: 'linear-gradient(180deg,#000 20%,#2b5876 20% 80%,#000 80%)',
    applies: visual,
    apply: (c) => ({ transform: { ...transformOf(c), fit: 'contain' } }),
  },
  {
    id: 'mo-backdrop',
    group: 'motion',
    label: 'Fond flou',
    hint: 'Vidéo horizontale en vertical : les bandes noires sont remplies par la même image floutée.',
    swatch: 'linear-gradient(180deg,#5d7aa8 0 22%,#2b5876 22% 78%,#5d7aa8 78%)',
    applies: (x) => visual(x) && x.isMain,
    apply: (c) => ({ backdrop: 'blur', transform: { ...transformOf(c), fit: 'contain' } }),
  },
  {
    id: 'mo-reset',
    group: 'motion',
    label: 'Sans mouvement',
    hint: 'Remet la position, la taille et le zoom d’origine.',
    swatch: 'linear-gradient(135deg,#555,#999)',
    applies: visual,
    apply: () => ({ transform: undefined, backdrop: undefined }),
  },

  ...(['circle', 'heart', 'star', 'rect', 'diamond'] as MaskShape[]).map(
    (shape): Effect => ({
      id: `mask-${shape}`,
      group: 'mask',
      label: MASK_LABELS[shape],
      hint: `Ne garde qu'une forme ${MASK_LABELS[shape].toLowerCase()} de l'incrustation, aux bords adoucis.`,
      swatch: shape === 'circle' ? 'radial-gradient(circle,#c792ff 45%,transparent 47%),#1a1d26' : 'linear-gradient(135deg,#c792ff,#ff8fab)',
      applies: overlayVisual,
      apply: (c) => ({ mask: { feather: 0.3, size: 1, ...(c.type === 'media' ? c.mask : undefined), shape } }),
    }),
  ),
  {
    id: 'mask-none',
    group: 'mask',
    label: 'Sans masque',
    hint: 'Montre toute l’incrustation.',
    swatch: 'linear-gradient(135deg,#555,#999)',
    applies: overlayVisual,
    apply: () => ({ mask: undefined }),
  },

  ...(['screen', 'multiply', 'overlay', 'soft-light', 'normal'] as BlendMode[]).map(
    (blend): Effect => ({
      id: `blend-${blend}`,
      group: 'blend',
      label: BLEND_LABELS[blend].replace(/ \(.*\)$/, ''),
      hint:
        blend === 'screen'
          ? 'Le noir disparaît : idéal pour les effets de lumière, fumée, particules sur fond noir.'
          : blend === 'multiply'
            ? 'Le blanc disparaît : idéal pour un logo ou un dessin sur fond blanc.'
            : blend === 'normal'
              ? 'L’incrustation est posée telle quelle.'
              : 'Mélange l’incrustation avec l’image en dessous.',
      swatch: blend === 'screen' ? 'linear-gradient(135deg,#000,#ffd27a)' : blend === 'multiply' ? 'linear-gradient(135deg,#fff,#3d64a3)' : 'linear-gradient(135deg,#3d64a3,#ff8a3d)',
      applies: overlayVisual,
      apply: () => ({ blend: blend === 'normal' ? undefined : blend }),
    }),
  ),

  textIn('pop', 'Pop', 'Le texte apparaît en rebondissant.'),
  textIn('fade', 'Fondu', 'Le texte apparaît en douceur.'),
  textIn('slide', 'Montée', 'Le texte monte en apparaissant.'),
  textIn('zoom', 'Zoom arrière', 'Le texte arrive de très près.'),
  textIn('typewriter', 'Machine à écrire', 'Lettre par lettre.'),
  textIn('words', 'Mot par mot', 'Les mots arrivent un à un.'),
  textIn('karaoke', 'Karaoké', 'Le mot en cours change de couleur.'),
  textIn('none', 'Sans entrée', 'Le texte est là d’un coup.'),
  textOut('fade', 'Fondu', 'Le texte disparaît en douceur.'),
  textOut('pop', 'Rétrécit', 'Le texte rapetisse et disparaît.'),
  textOut('slide', 'Monte', 'Le texte s’en va vers le haut.'),
  textOut('none', 'Sans sortie', 'Le texte disparaît d’un coup.'),

  {
    id: 'snd-in',
    group: 'sound',
    label: 'Fondu d’entrée',
    hint: 'Le son monte en 1 seconde.',
    swatch: 'linear-gradient(90deg,#0d2a1a,#7fd49b)',
    applies: audible,
    apply: (c) => ({ fadeIn: Math.min(1, clipDuration(c) / 2) }),
  },
  {
    id: 'snd-out',
    group: 'sound',
    label: 'Fondu de sortie',
    hint: 'Le son descend sur la dernière seconde.',
    swatch: 'linear-gradient(90deg,#7fd49b,#0d2a1a)',
    applies: audible,
    apply: (c) => ({ fadeOut: Math.min(1, clipDuration(c) / 2) }),
  },
  {
    id: 'snd-both',
    group: 'sound',
    label: 'Fondus doux',
    hint: 'Petit fondu d’une demi-seconde au début et à la fin.',
    swatch: 'linear-gradient(90deg,#0d2a1a,#7fd49b,#0d2a1a)',
    applies: audible,
    apply: (c) => ({ fadeIn: Math.min(0.5, clipDuration(c) / 3), fadeOut: Math.min(0.5, clipDuration(c) / 3) }),
  },
  {
    id: 'snd-mute',
    group: 'sound',
    label: 'Muet',
    hint: 'Coupe le son de ce clip.',
    swatch: 'linear-gradient(135deg,#3a1d24,#ff8fab)',
    applies: audible,
    apply: () => ({ volume: 0 }),
  },
];

export const effectById = (id: string) => EFFECTS.find((e) => e.id === id);

function ctxOf(p: Project, media: MediaItem[], c: Clip): Ctx {
  const main = mainClips(p);
  return {
    c,
    media: c.type === 'media' ? media.find((m) => m.id === c.mediaId) : undefined,
    isMain: c.trackId === mainTrack(p).id,
    isFirst: main[0]?.id === c.id,
    isOverlay: p.tracks.find((t) => t.id === c.trackId)?.kind === 'overlay',
  };
}

export function effectApplies(p: Project, media: MediaItem[], e: Effect, c: Clip) {
  return e.applies(ctxOf(p, media, c));
}

/** Applique un effet aux clips où il a un sens. Renvoie le projet modifié et le nombre de clips touchés. */
export function applyEffect(p: Project, media: MediaItem[], e: Effect, ids: string[]): { project: Project; count: number } {
  let count = 0;
  const clips = p.clips.map((c) => {
    if (!ids.includes(c.id) || !e.applies(ctxOf(p, media, c))) return c;
    count++;
    return { ...c, ...e.apply(c) } as Clip;
  });
  return { project: { ...p, clips }, count };
}

/** Pourquoi un effet ne va pas sur ce clip (pour le message). */
export function whyNot(e: Effect): string {
  switch (e.group) {
    case 'transition':
      return 'Une transition se pose sur un clip de la piste Vidéo qui suit un autre clip.';
    case 'look':
    case 'grade':
      return 'Un look va sur une vidéo, une image ou un calque d’effets.';
    case 'motion':
      return 'Cet effet va sur une vidéo ou une image (le fond flou : sur la piste Vidéo).';
    case 'mask':
    case 'blend':
      return 'Cet effet va sur une image ou une vidéo posée sur une piste d’incrustation.';
    case 'text-in':
    case 'text-out':
      return 'Cet effet va sur un texte.';
    case 'sound':
      return 'Cet effet va sur un clip qui a du son.';
  }
}

// ——— Favoris (gardés dans ce navigateur) ———

const FAV_KEY = 'monteur.effets-favoris';
export function loadFavorites(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function saveFavorites(ids: string[]) {
  localStorage.setItem(FAV_KEY, JSON.stringify(ids));
}

/** Type de données du glisser-déposer d'un effet. */
export const EFFECT_DRAG_TYPE = 'application/x-monteur-effect';
/** L'effet en cours de glisser (dataTransfer n'est pas lisible pendant le survol). */
export const dragging: { effect: Effect | null } = { effect: null };
