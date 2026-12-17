/**
 * Relais local entre la page et l'API Claude, branché sur le serveur de développement Vite.
 * La clé (ANTHROPIC_API_KEY dans .env, ou la connexion `ant auth login`) reste sur le PC :
 * la page n'y a jamais accès, elle parle seulement à /api/claude.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const MODEL = 'claude-opus-5-5';
const MAX_BODY = 40 * 1024 * 1024; // les images envoyées à Claude passent par ici

interface RelayBody {
  system: string;
  tools: Anthropic.Beta.BetaToolUnion[];
  messages: Anthropic.Beta.BetaMessageParam[];
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('requête trop grosse'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** N'accepte que les appels venant de la page de l'éditeur elle-même (pas d'un autre site). */
function sameOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    return host === req.headers.host;
  } catch {
    return false;
  }
}

function errorCode(e: unknown): { code: string; message: string } {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof Anthropic.AuthenticationError) return { code: 'auth', message };
  if (e instanceof Anthropic.PermissionDeniedError) return { code: 'permission', message };
  if (e instanceof Anthropic.RateLimitError) return { code: 'rate_limit', message };
  if (e instanceof Anthropic.BadRequestError) return { code: 'bad_request', message };
  if (e instanceof Anthropic.APIConnectionError) return { code: 'connection', message };
  if (e instanceof Anthropic.APIError) return { code: 'api', message };
  // pas une erreur de l'API : identifiants absents, ou réponse coupée (on peut réessayer)
  if (/auth|api.?key|credential/i.test(message)) return { code: 'setup', message };
  return { code: 'stream', message };
}

export function claudeRelay(): Plugin {
  let client: Anthropic | null = null;

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'GET' && req.url?.startsWith('/status')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ model: MODEL, keyInEnv: !!process.env.ANTHROPIC_API_KEY }));
      return;
    }
    if (req.method !== 'POST' || !sameOrigin(req) || !String(req.headers['content-type']).includes('application/json')) {
      res.statusCode = 403;
      res.end();
      return;
    }
    const body = JSON.parse(await readBody(req)) as RelayBody;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
    const send = (o: unknown) => res.write(JSON.stringify(o) + '\n');

    let stream: ReturnType<Anthropic['beta']['messages']['stream']> | null = null;
    res.on('close', () => {
      if (!res.writableEnded) stream?.abort();
    });
    try {
      client ??= new Anthropic();
      stream = client.beta.messages.stream({
        model: MODEL,
        max_tokens: 64000,
        system: body.system,
        tools: body.tools,
        messages: body.messages,
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        // si Claude refuse pour une raison de sécurité, l'API réessaie sur un modèle de repli
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      stream.on('text', (text: string) => send({ type: 'text', text }));
      const message = await stream.finalMessage();
      send({ type: 'message', message });
    } catch (e) {
      if (e instanceof Anthropic.APIUserAbortError) return;
      send({ type: 'error', ...errorCode(e) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  };

  return {
    name: 'monteur-claude-relay',
    configureServer(server) {
      server.middlewares.use('/api/claude', (req, res) => {
        handle(req, res).catch((e) => {
          if (!res.headersSent) res.statusCode = 500;
          res.end(JSON.stringify({ type: 'error', code: 'relay', message: e instanceof Error ? e.message : String(e) }));
        });
      });
    },
  };
}
