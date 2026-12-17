/**
 * La conversation avec Claude : envoie la demande au relais local, exécute les outils qu'il
 * appelle dans l'éditeur, et recommence jusqu'à ce qu'il ait fini.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { create } from 'zustand';
import { useEditor } from '../store';
import { Project } from '../types';
import { projectState } from './state';
import { TOOLS, runTool } from './tools';

type Message = Anthropic.Beta.BetaMessage;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

export type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'action'; summary: string; error?: boolean; running?: boolean }
  | { kind: 'notice'; text: string; tone: 'info' | 'error' | 'setup' };

interface ClaudeState {
  entries: Entry[];
  busy: boolean;
  /** projet avant la dernière demande, pour tout annuler d'un coup */
  before: Project | null;
  changed: boolean;
}

export const useClaude = create<ClaudeState>(() => ({ entries: [], busy: false, before: null, changed: false }));

const MAX_STEPS = 60; // appels à Claude par demande, garde-fou

const SYSTEM = `Tu es le monteur vidéo intégré à « Monteur », un logiciel de montage dans le navigateur pour des vidéos courtes (Reels, TikTok, Shorts) et des clips. L'utilisateur te parle en français ; réponds en français, en tutoyant, simplement et sans jargon technique.

Tu travailles directement dans son projet avec les outils fournis : chaque action apparaît tout de suite à l'écran et l'utilisateur peut tout annuler. Fais le travail demandé plutôt que de le décrire. Si la demande est vraiment ambiguë au point de rendre le résultat inutile, pose une seule question courte ; sinon, choisis une option raisonnable et dis-la.

Comment est fait un projet :
- Piste principale « v1 » : les plans vidéo/images s'enchaînent bout à bout, leur position se recalcule toute seule ; on change l'ordre avec deplacer_clip. Les transitions (transition.kind : dissolve, black, white, slide, zoom ; duration en secondes) se mettent sur le clip qui arrive.
- Pistes d'incrustation « o1 », « o2 » : images, logos, vidéos en petit (image dans l'image) et formes, placées librement dans le temps, au-dessus de la vidéo principale. « transform » : x, y = centre (0 à 1 dans l'image finale), scale = taille par rapport à l'image, rotation (degrés), opacity, fit (contain/cover), kenBurns (zoom lent).
- Pistes texte « t1 » (premier plan), « t2 » ; textes placés librement. style.x / style.y = centre du texte (0 à 1), size = hauteur des lettres en fraction de la hauteur de l'image (0,05 = gros titre), anim = entrée (none, fade, pop, slide, typewriter, zoom, words, karaoke), animOut = sortie.
- Pistes son « a1 » (musique), « a2 » (voix, bruitages). Volume 1 = normal, 0 = muet, jusqu'à 2.
- Un clip média a in/out (secondes dans le rush) et speed (0,25 à 4 ; 2 = accéléré) ; sa durée à l'écran est (out - in) / speed.
- fx : brightness, contrast, saturation (1 = normal), filter (none, bw, sepia, vintage, warm, cold, vivid), blur (0 à 30), vignette (0 à 1). frame : border (fraction de la largeur), color, radius, shadow.
- Les rushes ont une catégorie (Intro, Outro, Plan principal, Plans de coupe, Musique, Voix, Logos ou catégories créées), des étoiles, une note et parfois des points d'entrée/sortie choisis par l'utilisateur : respecte-les, ce sont ses meilleurs moments.

Méthode :
- L'état du projet est joint à chaque message de l'utilisateur (balise <etat_projet>) ; après tes propres modifications, appuie-toi sur les réponses des outils ou relis-le avec lire_projet.
- Regarde les rushes (voir_rush) avant de les choisir ou de les ranger quand leur nom ne suffit pas.
- Pour un format vertical, garde les textes importants entre y = 0,15 et y = 0,8 (les interfaces des réseaux sociaux couvrent le haut et le bas) et pas trop près des bords.
- Après un montage ou un ajout de textes, vérifie le résultat avec voir_apercu à un ou deux instants clés et corrige ce qui ne va pas (texte illisible ou coupé, plan mal cadré).
- Une accroche forte dans les 2 premières secondes et des plans courts (1 à 3 s) marchent bien sur les réseaux, sauf si l'utilisateur veut autre chose.
- Termine par un résumé court de ce que tu as fait (2 à 4 phrases), sans liste d'ids.`;

/** Envoie une requête au relais et renvoie le message final ; le texte arrive au fil de l'eau. */
async function callClaude(messages: MessageParam[], signal: AbortSignal, onText: (t: string) => void): Promise<Message> {
  let res: Response;
  try {
    res = await fetch('/api/claude', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system: SYSTEM, tools: TOOLS, messages }),
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new RelayError('connection', "Impossible de joindre le relais local. Le serveur « npm run dev » tourne-t-il toujours ?");
  }
  if (!res.ok || !res.body) {
    throw new RelayError(
      'relay',
      res.status === 404
        ? "Claude n'est disponible qu'en lançant l'éditeur avec « npm run dev » (le relais local n'existe pas dans la version construite)."
        : `Le relais local a répondu ${res.status}.`,
    );
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let final: Message | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line) as { type: 'text'; text: string } | { type: 'message'; message: Message } | { type: 'error'; code: string; message: string };
      if (ev.type === 'text') onText(ev.text);
      else if (ev.type === 'message') final = ev.message;
      else throw new RelayError(ev.code, ev.message);
    }
  }
  if (!final) throw new RelayError('stream', 'La réponse de Claude a été coupée.');
  return final;
}

class RelayError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function explain(e: RelayError): Entry {
  switch (e.code) {
    case 'auth':
    case 'setup':
      return { kind: 'notice', tone: 'setup', text: 'Claude n’est pas encore connecté à ton compte API.' };
    case 'permission':
      return { kind: 'notice', tone: 'error', text: `Ce compte API n'a pas accès à ce modèle (${e.message}).` };
    case 'rate_limit':
      return { kind: 'notice', tone: 'error', text: 'Trop de demandes d’un coup pour ton compte API : attends une minute et réessaie.' };
    case 'bad_request':
      return {
        kind: 'notice',
        tone: 'error',
        text: /credit|balance/i.test(e.message) ? 'Ton compte API n’a plus de crédit : recharge-le dans la console Claude (Billing).' : `Requête refusée : ${e.message}`,
      };
    default:
      return { kind: 'notice', tone: 'error', text: e.message };
  }
}

// ——— État de la conversation (côté API) ———

let history: MessageParam[] = [];
let controller: AbortController | null = null;

const set = useClaude.setState;
const push = (e: Entry) => set((s) => ({ entries: [...s.entries, e] }));
const patchLast = (fn: (e: Entry) => Entry) =>
  set((s) => {
    const entries = [...s.entries];
    entries[entries.length - 1] = fn(entries[entries.length - 1]);
    return { entries };
  });

/** Ajoute un message utilisateur (fusionné avec le précédent s'il était déjà de l'utilisateur). */
function pushUser(content: Anthropic.Beta.BetaContentBlockParam[]) {
  const last = history[history.length - 1];
  if (last?.role === 'user' && Array.isArray(last.content)) {
    const prev = last.content as Anthropic.Beta.BetaContentBlockParam[];
    history = [...history.slice(0, -1), { role: 'user', content: [...prev, ...content] }];
  } else history = [...history, { role: 'user', content }];
}

/** Si la conversation s'est arrêtée au milieu d'appels d'outils, répond à ceux restés sans réponse. */
function closeDanglingTools(reason: string) {
  const last = history[history.length - 1];
  if (last?.role !== 'assistant' || !Array.isArray(last.content)) return;
  const ids = (last.content as Anthropic.Beta.BetaContentBlockParam[]).filter((b) => b.type === 'tool_use').map((b) => (b as { id: string }).id);
  if (ids.length) pushUser(ids.map((id) => ({ type: 'tool_result' as const, tool_use_id: id, content: reason, is_error: true })));
}

export function resetConversation() {
  controller?.abort();
  history = [];
  set({ entries: [], busy: false, before: null, changed: false });
}

export function stop() {
  controller?.abort();
}

/** Remet le projet comme avant la dernière demande (annulable avec Ctrl+Z). */
export function undoClaude() {
  const { before } = useClaude.getState();
  if (!before) return;
  useEditor.getState().edit(() => before);
  set({ changed: false, before: null });
  push({ kind: 'notice', tone: 'info', text: 'Modifications de Claude annulées (Ctrl+Y pour les rétablir).' });
}

export async function ask(text: string) {
  if (useClaude.getState().busy || !text.trim()) return;
  const st = useEditor.getState();
  const before = st.project;
  controller = new AbortController();
  const signal = controller.signal;
  set({ busy: true, before, changed: false });
  push({ kind: 'user', text });

  const selected = st.project.clips.find((c) => c.id === st.selectedClipId);
  const context = {
    ...projectState(st.project, st.media, st.playhead),
    ...(selected ? { clip_selectionne: selected.id } : {}),
    ...(st.selectedMediaId ? { rush_ouvert: st.selectedMediaId } : {}),
  };
  pushUser([{ type: 'text', text: `<etat_projet>\n${JSON.stringify(context)}\n</etat_projet>\n\n${text}` }]);

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      let streaming = false;
      const msg = await callClaude(history, signal, (t) => {
        if (!streaming) {
          push({ kind: 'assistant', text: '' });
          streaming = true;
        }
        patchLast((e) => (e.kind === 'assistant' ? { ...e, text: e.text + t } : e));
      });

      if (msg.stop_reason === 'refusal') {
        push({ kind: 'notice', tone: 'error', text: 'Claude a refusé cette demande. Reformule-la autrement.' });
        break;
      }
      history = [...history, { role: 'assistant', content: msg.content }];

      if (msg.stop_reason === 'pause_turn') continue;

      const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (msg.stop_reason === 'max_tokens') {
        if (!calls.length) {
          push({ kind: 'notice', tone: 'error', text: 'La réponse était trop longue et a été coupée.' });
          break;
        }
        // l'appel d'outil en cours d'écriture est incomplet : on le signale et Claude recommence
        pushUser(calls.map((c) => ({ type: 'tool_result' as const, tool_use_id: c.id, content: 'Réponse coupée (limite de longueur) : recommence cet appel en plus petit.', is_error: true })));
        continue;
      }
      if (!calls.length) break; // end_turn : Claude a fini

      const results: ToolResult[] = [];
      for (const call of calls) {
        if (signal.aborted) {
          results.push({ type: 'tool_result', tool_use_id: call.id, content: "Interrompu par l'utilisateur.", is_error: true });
          continue;
        }
        push({ kind: 'action', summary: call.name.replace(/_/g, ' '), running: true });
        const out = await runTool(call.name, call.input);
        patchLast(() => ({ kind: 'action', summary: out.summary, error: out.isError }));
        results.push({ type: 'tool_result', tool_use_id: call.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
      }
      pushUser(results);
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (step === MAX_STEPS - 1) push({ kind: 'notice', tone: 'info', text: 'Claude s’est arrêté après beaucoup d’étapes : demande-lui de continuer si besoin.' });
    }
  } catch (e) {
    closeDanglingTools("Interrompu par l'utilisateur.");
    if (signal.aborted) push({ kind: 'notice', tone: 'info', text: 'Arrêté.' });
    else if (e instanceof RelayError) push(explain(e));
    else push({ kind: 'notice', tone: 'error', text: `Erreur : ${e instanceof Error ? e.message : String(e)}` });
  } finally {
    controller = null;
    set({ busy: false, changed: useEditor.getState().project !== before });
  }
}
