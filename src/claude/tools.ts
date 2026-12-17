/**
 * Outils que Claude peut utiliser dans l'éditeur. Ils s'exécutent dans la page, sur le même
 * store que l'interface : chaque action est visible tout de suite et annulable (Ctrl+Z).
 */
import type Anthropic from '@anthropic-ai/sdk';
import { useEditor } from '../store';
import { analyzeBeats, analyzeSpeech } from '../jobs';
import { grabFrames } from '../media';
import { syncCutsToBeats, subtitlesForClip, timelineBeats } from '../edits';
import { transformOf } from '../render';
import {
  ASPECT_SIZES,
  Aspect,
  CATEGORY_COLORS,
  Clip,
  DEFAULT_FRAME,
  DEFAULT_FX,
  FILTER_LABELS,
  MIN_CLIP,
  MediaClip,
  Project,
  SHAPE_LABELS,
  ShapeKind,
  TEXT_PRESETS,
  TRANSITION_LABELS,
  TextStyle,
  clipDuration,
  emptyRush,
  mainClips,
  resolveOverlap,
  uid,
} from '../types';
import { projectState } from './state';
import { renderStills } from './still';

type Tool = Anthropic.Beta.BetaTool;
type Schema = Record<string, unknown>;
export type ToolContent = Anthropic.Beta.BetaToolResultBlockParam['content'];

export interface ToolOutcome {
  content: ToolContent;
  /** phrase courte pour l'historique de la conversation */
  summary: string;
  isError?: boolean;
}

class ToolError extends Error {}

// ——— Définitions ———

const num = (description: string, extra: Schema = {}) => ({ type: 'number', description, ...extra });
const str = (description: string, extra: Schema = {}) => ({ type: 'string', description, ...extra });
const obj = (properties: Record<string, Schema>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });

const PRESET_KEYS = Object.keys(TEXT_PRESETS);

const DEFS: Omit<Tool, 'eager_input_streaming'>[] = [
  {
    name: 'lire_projet',
    description: "Renvoie l'état actuel complet du projet (pistes, clips avec leurs ids et horaires, rushes avec catégories/notes/points d'entrée-sortie). À utiliser après plusieurs modifications pour repartir d'un état sûr.",
    input_schema: obj({}),
  },
  {
    name: 'voir_rush',
    description: "Montre des images d'un rush vidéo ou image, pour savoir ce qu'il contient avant de le placer ou de le ranger. Sans instants, prend 4 images réparties sur la partie choisie du rush.",
    input_schema: obj({ media_id: str('id du rush'), instants: { type: 'array', items: { type: 'number' }, maxItems: 8, description: 'instants dans le rush (secondes)' } }, ['media_id']),
  },
  {
    name: 'voir_apercu',
    description: "Rend des images du montage tel qu'il sera exporté (vidéo, incrustations, textes) aux instants demandés, pour vérifier la composition et la lisibilité des textes.",
    input_schema: obj({ instants: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 4, description: 'instants sur la timeline (secondes)' } }, ['instants']),
  },
  {
    name: 'ajouter_clip',
    description:
      "Ajoute un rush à la timeline. Vidéo ou image : sur la piste principale 'v1' (position = rang dans l'enchaînement, à la fin par défaut) ou sur une piste d'incrustation 'o1'/'o2' (à l'instant 'debut'). Son : sur 'a1' (musique) ou 'a2' (voix) à l'instant 'debut'. Sans entree/sortie, utilise les points choisis par l'utilisateur dans la visionneuse, sinon le rush entier (4 s pour une image). Renvoie l'id du clip.",
    input_schema: obj(
      {
        media_id: str('id du rush'),
        piste: str("id de la piste (v1, o1, o2, a1, a2). Par défaut : v1 pour une vidéo/image, a1 pour un son"),
        position: { type: 'integer', minimum: 0, description: 'rang sur la piste principale (0 = premier)' },
        debut: num('instant de départ sur la timeline, pour les pistes libres (secondes)'),
        entree: num('début dans le rush (secondes)'),
        sortie: num('fin dans le rush (secondes) ; pour une image, sa durée à l’écran'),
      },
      ['media_id'],
    ),
  },
  {
    name: 'modifier_clip',
    description:
      "Change des réglages d'un clip. 'changements' accepte les champs du clip tels qu'ils apparaissent dans l'état du projet. Média : in, out, speed, volume, fadeIn, fadeOut, transition ({kind, duration} ou null), fx, transform, frame, start et trackId (pistes libres seulement). Texte : text, start, duration, trackId, style (fusionné avec le style actuel). Forme : start, duration, trackId, color, opacity, x, y, w, h, stroke, radius, rotation, anim. Les objets fx, transform, frame et style sont fusionnés : n'envoie que ce qui change.",
    input_schema: obj({ clip_id: str('id du clip'), changements: { type: 'object', description: 'champs à modifier' } }, ['clip_id', 'changements']),
  },
  {
    name: 'supprimer_clips',
    description: 'Supprime des clips de la timeline (les rushes restent dans la bibliothèque).',
    input_schema: obj({ clip_ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['clip_ids']),
  },
  {
    name: 'couper',
    description: "Coupe un clip en deux à un instant de la timeline. Renvoie l'id de la seconde moitié. Sans clip_id, coupe le clip de la piste principale à cet instant.",
    input_schema: obj({ instant: num('instant sur la timeline (secondes)'), clip_id: str('id du clip à couper') }, ['instant']),
  },
  {
    name: 'deplacer_clip',
    description: "Change l'ordre d'un clip de la piste principale (position 0 = premier). Les clips se recollent automatiquement.",
    input_schema: obj({ clip_id: str('id du clip'), position: { type: 'integer', minimum: 0 } }, ['clip_id', 'position']),
  },
  {
    name: 'ajouter_texte',
    description: `Ajoute un texte (titre, accroche, sous-titre…) sur une piste texte. Préréglages de style : ${PRESET_KEYS.map((k) => `${k} (${TEXT_PRESETS[k].label})`).join(', ')}. 'style' complète ou remplace des champs du style.`,
    input_schema: obj(
      {
        texte: str('le texte ; \\n pour un retour à la ligne'),
        debut: num('instant de départ (secondes)'),
        duree: num('durée (secondes)'),
        preset: str('préréglage de style', { enum: PRESET_KEYS }),
        style: { type: 'object', description: 'champs de style (font, size, color, background, outline, glow, x, y, anim, animOut…)' },
        piste: str('t1 (au premier plan) ou t2'),
      },
      ['texte', 'debut', 'duree'],
    ),
  },
  {
    name: 'ajouter_forme',
    description: "Ajoute une forme sur une piste d'incrustation : rect, circle, band (bandeau pleine largeur), frame (cadre autour de toute l'image), arrow (flèche). 'proprietes' : color, opacity, x, y, w, h, stroke (0 = pleine), radius, rotation, anim.",
    input_schema: obj(
      {
        forme: str('type de forme', { enum: Object.keys(SHAPE_LABELS) }),
        debut: num('instant de départ (secondes)'),
        duree: num('durée (secondes)'),
        proprietes: { type: 'object' },
        piste: str('o1 ou o2'),
      },
      ['forme', 'debut', 'duree'],
    ),
  },
  {
    name: 'ranger_rushes',
    description: "Range des rushes : catégorie (nom ou id ; une catégorie inconnue est créée ; null pour retirer), étoiles 0 à 5, commentaire, points d'entrée/sortie (secondes, null pour effacer).",
    input_schema: obj(
      {
        rushes: {
          type: 'array',
          minItems: 1,
          items: obj(
            {
              media_id: str('id du rush'),
              categorie: { type: ['string', 'null'] },
              etoiles: { type: 'integer', minimum: 0, maximum: 5 },
              note: str('commentaire'),
              entree: { type: ['number', 'null'] },
              sortie: { type: ['number', 'null'] },
            },
            ['media_id'],
          ),
        },
      },
      ['rushes'],
    ),
  },
  {
    name: 'regler_piste',
    description: "Masque/affiche une piste texte ou d'incrustation, ou coupe/remet le son d'une piste audio ou vidéo.",
    input_schema: obj({ track_id: str('id de la piste'), muted: { type: 'boolean', description: 'true = masquée / sans son' } }, ['track_id', 'muted']),
  },
  {
    name: 'changer_format',
    description: "Change le format de la vidéo : 9:16 (Reels, TikTok, Shorts), 1:1 (carré) ou 16:9 (YouTube).",
    input_schema: obj({ format: str('format', { enum: ['9:16', '1:1', '16:9'] }) }, ['format']),
  },
  {
    name: 'analyser_tempo',
    description: "Détecte le tempo (BPM) et les temps forts d'un rush sonore. Renvoie les instants des temps forts, dans le rush (secondes).",
    input_schema: obj({ media_id: str('id du rush') }, ['media_id']),
  },
  {
    name: 'caler_sur_beat',
    description: "Place chaque coupe de la piste principale sur le temps fort de la musique le plus proche (la musique de la piste a1/a2 est analysée si besoin). 'tous_les' : un temps sur N (2 ou 4 pour des plans plus longs).",
    input_schema: obj({ tous_les: { type: 'integer', minimum: 1, maximum: 8 } }),
  },
  {
    name: 'transcrire',
    description: "Transcrit la parole d'un rush (reconnaissance vocale dans le navigateur ; le premier usage télécharge le modèle, ça peut prendre une minute). Renvoie les phrases avec leurs instants dans le rush.",
    input_schema: obj({ media_id: str('id du rush') }, ['media_id']),
  },
  {
    name: 'sous_titres',
    description: "Crée des sous-titres synchronisés pour un clip de la timeline à partir de sa parole (transcrit le rush si besoin).",
    input_schema: obj({ clip_id: str('id du clip qui contient la parole'), preset: str('style', { enum: PRESET_KEYS }), piste: str('t1 ou t2 (t2 par défaut)') }, ['clip_id']),
  },
];

/** Les outils, prêts à envoyer (entrées transmises au fil de l'eau). */
export const TOOLS: Tool[] = DEFS.map((d) => ({ ...d, eager_input_streaming: true }));

// ——— Validation des paramètres ———

function typeOk(v: unknown, t: string): boolean {
  switch (t) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'array':
      return Array.isArray(v);
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'null':
      return v === null;
    default:
      return true;
  }
}

function validate(v: unknown, s: Schema, path = 'entrée'): string | null {
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? (s.type as string[]) : [s.type as string];
  if (types.length && !types.some((t) => typeOk(v, t))) return `${path} : type attendu ${types.join(' ou ')}`;
  if (s.enum && !(s.enum as unknown[]).includes(v)) return `${path} : valeur parmi ${(s.enum as unknown[]).join(', ')}`;
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) return `${path} : minimum ${s.minimum}`;
    if (typeof s.maximum === 'number' && v > s.maximum) return `${path} : maximum ${s.maximum}`;
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) return `${path} : au moins ${s.minItems} élément(s)`;
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) return `${path} : au plus ${s.maxItems} éléments`;
    if (s.items) for (let i = 0; i < v.length; i++) {
      const e = validate(v[i], s.items as Schema, `${path}[${i}]`);
      if (e) return e;
    }
  }
  if (typeOk(v, 'object') && s.properties) {
    const o = v as Record<string, unknown>;
    for (const r of (s.required as string[]) ?? []) if (o[r] === undefined) return `${path} : « ${r} » manquant`;
    const props = s.properties as Record<string, Schema>;
    for (const [k, val] of Object.entries(o)) {
      if (!props[k]) {
        if (s.additionalProperties === false) return `${path} : champ inconnu « ${k} »`;
        continue;
      }
      const e = validate(val, props[k], `${path}.${k}`);
      if (e) return e;
    }
  }
  return null;
}

// ——— Exécution ———

const S = () => useEditor.getState();
const r2 = (x: number) => Math.round(x * 100) / 100;
const json = (o: unknown) => JSON.stringify(o);

const mediaOrThrow = (id: string) => {
  const m = S().media.find((x) => x.id === id);
  if (!m) throw new ToolError(`rush « ${id} » introuvable`);
  return m;
};
const clipOrThrow = (id: string) => {
  const c = S().project.clips.find((x) => x.id === id);
  if (!c) throw new ToolError(`clip « ${id} » introuvable`);
  return c;
};
const trackOf = (p: Project, c: Clip) => p.tracks.find((t) => t.id === c.trackId)!;

function images(list: { time: number; data: string }[], label: (t: number) => string): ToolContent {
  return list.flatMap((f) => [
    { type: 'text' as const, text: label(f.time) },
    { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: f.data } },
  ]);
}

const MEDIA_KEYS = ['in', 'out', 'start', 'trackId', 'volume', 'fadeIn', 'fadeOut', 'speed', 'transition', 'fx', 'transform', 'frame'];
const TEXT_KEYS = ['text', 'start', 'duration', 'trackId', 'style'];
const SHAPE_KEYS = ['start', 'duration', 'trackId', 'color', 'opacity', 'x', 'y', 'w', 'h', 'stroke', 'radius', 'rotation', 'anim'];
const NUMERIC = new Set(['in', 'out', 'start', 'volume', 'fadeIn', 'fadeOut', 'speed', 'duration', 'opacity', 'x', 'y', 'w', 'h', 'stroke', 'radius', 'rotation']);

/** Applique les changements demandés à un clip, avec garde-fous. */
function applyChanges(p: Project, c: Clip, ch: Record<string, unknown>): Clip {
  const allowed = c.type === 'media' ? MEDIA_KEYS : c.type === 'text' ? TEXT_KEYS : SHAPE_KEYS;
  for (const [k, v] of Object.entries(ch)) {
    if (!allowed.includes(k)) throw new ToolError(`champ « ${k} » non modifiable sur ce clip. Champs possibles : ${allowed.join(', ')}`);
    if (NUMERIC.has(k) && !(typeof v === 'number' && Number.isFinite(v))) throw new ToolError(`« ${k} » doit être un nombre`);
  }
  const track = trackOf(p, c);
  const next: Record<string, unknown> = { ...c };
  for (const [k, v] of Object.entries(ch)) {
    if (k === 'fx') next.fx = { ...DEFAULT_FX, ...(c as MediaClip).fx, ...(v as object) };
    else if (k === 'transform') next.transform = { ...transformOf(c as MediaClip, track.kind === 'overlay'), ...(v as object) };
    else if (k === 'frame') next.frame = { ...DEFAULT_FRAME, ...(c as MediaClip).frame, ...(v as object) };
    else if (k === 'style') next.style = { ...(c as { style: TextStyle }).style, ...(v as object) };
    else if (k === 'transition') {
      if (v === null) next.transition = undefined;
      else {
        const t = v as { kind?: string; duration?: number };
        if (!t.kind || !(t.kind in TRANSITION_LABELS)) throw new ToolError(`transition.kind parmi ${Object.keys(TRANSITION_LABELS).join(', ')}`);
        next.transition = { kind: t.kind, duration: Math.max(0.1, Math.min(2, t.duration ?? 0.5)) };
      }
    } else next[k] = v;
  }
  if (c.type === 'media') {
    const m = mediaOrThrow(c.mediaId);
    const n = next as unknown as MediaClip;
    if (n.speed !== undefined) n.speed = n.speed === 1 ? undefined : Math.max(0.1, Math.min(8, n.speed));
    n.in = Math.max(0, Math.min(n.in, m.duration - MIN_CLIP));
    n.out = Math.min(m.duration, Math.max(n.out, n.in + MIN_CLIP));
    n.volume = Math.max(0, Math.min(2, n.volume));
    if (n.fx && !(n.fx.filter in FILTER_LABELS)) throw new ToolError(`fx.filter parmi ${Object.keys(FILTER_LABELS).join(', ')}`);
    if (track.main && n.transition && mainClips(p)[0]?.id === c.id) n.transition = undefined;
    if (!track.main && n.transition) throw new ToolError('les transitions ne vont que sur la piste principale');
  } else (next as { duration: number }).duration = Math.max(MIN_CLIP, (next as { duration: number }).duration);

  // position sur la timeline
  if (track.main) {
    if ('start' in ch || 'trackId' in ch) throw new ToolError("sur la piste principale, la position est calculée automatiquement : utilise deplacer_clip pour changer l'ordre");
  } else if ('start' in ch || 'trackId' in ch || 'duration' in ch || 'in' in ch || 'out' in ch || 'speed' in ch) {
    const target = p.tracks.find((t) => t.id === next.trackId);
    if (!target || target.kind !== track.kind || target.main) throw new ToolError(`piste « ${String(next.trackId)} » impossible pour ce clip (il faut une piste « ${track.kind} »)`);
    const n = next as unknown as Clip;
    const start = resolveOverlap(p, c.id, target.id, n.start, clipDuration(n));
    if (start === null) throw new ToolError(`pas de place sur la piste ${target.id} à cet endroit`);
    n.start = start;
  }
  return next as unknown as Clip;
}

async function execute(name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
  const st = S();
  switch (name) {
    case 'lire_projet':
      return { content: json(projectState(st.project, st.media, st.playhead)), summary: 'Lecture du projet' };

    case 'voir_rush': {
      const m = mediaOrThrow(input.media_id as string);
      if (m.kind === 'audio') throw new ToolError("c'est un son : utilise analyser_tempo ou transcrire");
      const r = st.project.rushes[m.id] ?? emptyRush();
      const a = r.markIn ?? 0;
      const b = r.markOut ?? m.duration;
      const times = (input.instants as number[] | undefined) ?? [0.08, 0.36, 0.64, 0.92].map((f) => r2(a + (b - a) * f));
      const frames = await grabFrames(m, m.kind === 'image' ? [0] : times);
      return { content: images(frames, (t) => (m.kind === 'image' ? `${m.name} (image ${m.width}×${m.height})` : `${m.name} à ${t.toFixed(2)} s`)), summary: `Regarde ${m.name}` };
    }

    case 'voir_apercu': {
      const times = (input.instants as number[]).map((t) => Math.max(0, t));
      const stills = await renderStills(st.project, st.media, times);
      return { content: images(stills, (t) => `Montage à ${t.toFixed(2)} s (${st.project.aspect}, ${ASPECT_SIZES[st.project.aspect].w}×${ASPECT_SIZES[st.project.aspect].h})`), summary: `Vérifie l'aperçu à ${times.map((t) => `${t.toFixed(1)} s`).join(', ')}` };
    }

    case 'ajouter_clip': {
      const m = mediaOrThrow(input.media_id as string);
      const trackId = (input.piste as string | undefined) ?? (m.kind === 'audio' ? 'a1' : st.project.tracks.find((t) => t.main)!.id);
      const track = st.project.tracks.find((t) => t.id === trackId);
      if (!track) throw new ToolError(`piste « ${trackId} » introuvable`);
      if (m.kind === 'audio' && track.kind !== 'audio') throw new ToolError('un son va sur une piste audio (a1, a2)');
      if (m.kind !== 'audio' && track.kind === 'text') throw new ToolError('une vidéo ou une image va sur v1, o1 ou o2');
      const id = st.addMediaClip(m.id, { trackId, index: input.position as number | undefined, start: input.debut as number | undefined, in: input.entree as number | undefined, out: input.sortie as number | undefined, silent: true });
      if (!id) throw new ToolError(`impossible d'ajouter ${m.name} sur ${trackId} (pas de place à cet instant, ou rush sans son pour une piste audio)`);
      const c = clipOrThrow(id);
      return { content: json({ clip_id: id, start: r2(c.start), end: r2(c.start + clipDuration(c)) }), summary: `Ajoute ${m.name} sur ${track.name}` };
    }

    case 'modifier_clip': {
      const c = clipOrThrow(input.clip_id as string);
      const ch = input.changements as Record<string, unknown>;
      let updated: Clip | null = null;
      st.edit((p) => {
        updated = applyChanges(p, c, ch);
        return { ...p, clips: p.clips.map((x) => (x.id === c.id ? updated! : x)) };
      });
      const after = clipOrThrow(c.id);
      return { content: json({ ok: true, clip: { id: after.id, trackId: after.trackId, start: r2(after.start), end: r2(after.start + clipDuration(after)) } }), summary: `Modifie ${Object.keys(ch).join(', ')}` };
    }

    case 'supprimer_clips': {
      const ids = input.clip_ids as string[];
      const missing = ids.filter((id) => !st.project.clips.some((c) => c.id === id));
      if (missing.length === ids.length) throw new ToolError(`clips introuvables : ${missing.join(', ')}`);
      st.edit((p) => ({ ...p, clips: p.clips.filter((c) => !ids.includes(c.id)) }));
      if (ids.includes(st.selectedClipId ?? '')) st.select(null);
      return { content: json({ deleted: ids.length - missing.length, missing }), summary: `Supprime ${ids.length - missing.length} clip(s)` };
    }

    case 'couper': {
      const t = input.instant as number;
      let clipId = input.clip_id as string | undefined;
      if (!clipId) {
        const hit = mainClips(st.project).filter((c) => t >= c.start && t < c.start + clipDuration(c));
        clipId = hit[hit.length - 1]?.id;
        if (!clipId) throw new ToolError(`aucun clip sur la piste principale à ${t} s`);
      }
      const c = clipOrThrow(clipId);
      const right = st.split(c.id, t);
      if (!right) throw new ToolError(`impossible de couper ${clipId} à ${t} s (hors du clip, ou trop près d'un bord)`);
      return { content: json({ left: clipId, right }), summary: `Coupe à ${t.toFixed(2)} s` };
    }

    case 'deplacer_clip': {
      const c = clipOrThrow(input.clip_id as string);
      const list = mainClips(st.project);
      const from = list.findIndex((x) => x.id === c.id);
      if (from < 0) throw new ToolError("ce clip n'est pas sur la piste principale ; pour une piste libre, change son « start » avec modifier_clip");
      const to = Math.min(list.length - 1, input.position as number);
      st.moveMainClip(c.id, to > from ? to + 1 : to);
      return { content: json({ order: mainClips(S().project).map((x) => x.id) }), summary: `Déplace un clip en position ${to + 1}` };
    }

    case 'ajouter_texte': {
      const preset = input.preset ? TEXT_PRESETS[input.preset as string]?.style : undefined;
      const style = { ...preset, ...(input.style as Partial<TextStyle> | undefined) };
      const id = st.addText({ text: input.texte as string, start: input.debut as number, duration: input.duree as number, trackId: input.piste as string | undefined, style, silent: true });
      if (!id) throw new ToolError('pas de place sur les pistes texte à cet instant');
      const c = clipOrThrow(id);
      return { content: json({ clip_id: id, trackId: c.trackId, start: r2(c.start) }), summary: `Ajoute le texte « ${String(input.texte).slice(0, 40)} »` };
    }

    case 'ajouter_forme': {
      const kind = input.forme as ShapeKind;
      const id = st.addShape(kind, { start: input.debut as number, duration: input.duree as number, trackId: input.piste as string | undefined, patch: input.proprietes as object | undefined, silent: true });
      if (!id) throw new ToolError("pas de place sur les pistes d'incrustation à cet instant");
      return { content: json({ clip_id: id, trackId: clipOrThrow(id).trackId }), summary: `Ajoute une forme (${SHAPE_LABELS[kind]})` };
    }

    case 'ranger_rushes': {
      const items = input.rushes as { media_id: string; categorie?: string | null; etoiles?: number; note?: string; entree?: number | null; sortie?: number | null }[];
      items.forEach((it) => mediaOrThrow(it.media_id));
      const created: string[] = [];
      st.edit((p) => {
        const categories = [...p.categories];
        const rushes = { ...p.rushes };
        for (const it of items) {
          const r = { ...(rushes[it.media_id] ?? emptyRush()) };
          if (it.categorie !== undefined) {
            if (it.categorie === null) r.category = null;
            else {
              const q = it.categorie.trim().toLowerCase();
              let cat = categories.find((c) => c.id === it.categorie || c.name.toLowerCase() === q);
              if (!cat) {
                cat = { id: uid(), name: it.categorie.trim(), color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length] };
                categories.push(cat);
                created.push(cat.name);
              }
              r.category = cat.id;
            }
          }
          if (it.etoiles !== undefined) r.stars = it.etoiles;
          if (it.note !== undefined) r.note = it.note;
          if (it.entree !== undefined) r.markIn = it.entree;
          if (it.sortie !== undefined) r.markOut = it.sortie;
          rushes[it.media_id] = r;
        }
        return { ...p, categories, rushes };
      });
      return { content: json({ ok: true, rangés: items.length, categories_creees: created }), summary: `Range ${items.length} rush${items.length > 1 ? 'es' : ''}` };
    }

    case 'regler_piste': {
      const t = st.project.tracks.find((x) => x.id === input.track_id);
      if (!t) throw new ToolError(`piste « ${String(input.track_id)} » introuvable`);
      st.setTrackMuted(t.id, input.muted as boolean);
      return { content: json({ ok: true }), summary: `${input.muted ? 'Coupe' : 'Rétablit'} la piste ${t.name}` };
    }

    case 'changer_format':
      st.setAspect(input.format as Aspect);
      return { content: json({ ok: true, size: ASPECT_SIZES[input.format as Aspect] }), summary: `Passe en ${input.format as string}` };

    case 'analyser_tempo': {
      const m = mediaOrThrow(input.media_id as string);
      const r = await analyzeBeats(m.id);
      return { content: json({ bpm: r.bpm, nombre_de_temps: r.beats.length, temps: r.beats.slice(0, 200) }), summary: `Tempo de ${m.name} : ${r.bpm} BPM` };
    }

    case 'caler_sur_beat': {
      let beats = timelineBeats(st.project);
      if (!beats.length) {
        const music = st.project.clips.find((c): c is MediaClip => c.type === 'media' && trackOf(st.project, c).kind === 'audio');
        if (!music) throw new ToolError("il n'y a pas de musique sur une piste audio");
        await analyzeBeats(music.mediaId);
        beats = timelineBeats(S().project);
      }
      const s = S();
      const { project, moved } = syncCutsToBeats(s.project, s.media, beats, (input.tous_les as number | undefined) ?? 1);
      if (moved) s.edit(() => project);
      return { content: json({ coupes_deplacees: moved, ordre: mainClips(S().project).map((c) => ({ id: c.id, start: r2(c.start), end: r2(c.start + clipDuration(c)) })) }), summary: `Cale ${moved} coupe(s) sur le beat` };
    }

    case 'transcrire': {
      const m = mediaOrThrow(input.media_id as string);
      const segs = await analyzeSpeech(m.id);
      return { content: json({ segments: segs }), summary: `Transcrit ${m.name}` };
    }

    case 'sous_titres': {
      const c = clipOrThrow(input.clip_id as string);
      if (c.type !== 'media') throw new ToolError("ce clip n'est pas une vidéo ou un son");
      const segs = st.project.rushes[c.mediaId]?.transcript ?? (await analyzeSpeech(c.mediaId));
      let count = 0;
      S().edit((p) => {
        const cur = p.clips.find((x) => x.id === c.id) as MediaClip | undefined;
        if (!cur) return p;
        const r = subtitlesForClip(p, cur, segs, { preset: input.preset as string | undefined, trackId: input.piste as string | undefined });
        count = r.count;
        return r.project;
      });
      return { content: json({ sous_titres_crees: count }), summary: `Crée ${count} sous-titre(s)` };
    }
  }
  throw new ToolError(`outil inconnu : ${name}`);
}

export async function runTool(name: string, input: unknown): Promise<ToolOutcome> {
  const def = DEFS.find((d) => d.name === name);
  if (!def) return { content: `outil inconnu : ${name}`, summary: name, isError: true };
  const problem = validate(input, def.input_schema as Schema);
  if (problem) return { content: json({ INVALID_INPUT: problem }), summary: `${name} : paramètres invalides`, isError: true };
  try {
    return await execute(name, input as Record<string, unknown>);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { content: `Erreur : ${message}`, summary: `${name} : ${message}`, isError: true };
  }
}
