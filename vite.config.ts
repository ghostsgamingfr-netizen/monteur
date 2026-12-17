import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { claudeRelay } from './server/claude-relay';
import { readChangelog } from './scripts/changelog.mjs';

// Claude dans l'éditeur : désactivé pour le moment (passer à true pour rebrancher le relais local).
const CLAUDE_ENABLED = false;

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig(({ mode }) => {
  // La clé de l'API Claude est lue dans .env (jamais envoyée à la page : seul le relais local s'en sert).
  const env = loadEnv(mode, process.cwd(), '');
  if (env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;
  const changelog = readChangelog();
  return {
    // sur GitHub Pages le site est servi sous /<dépôt>/ (fourni par la publication automatique)
    base: process.env.BASE_PATH ?? '/',
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __CHANGELOG__: JSON.stringify(changelog),
    },
    plugins: [
      react(),
      ...(CLAUDE_ENABLED ? [claudeRelay()] : []),
      {
        // version.json : l'éditeur en ligne le consulte pour savoir si une nouvelle version est sortie
        name: 'monteur-version',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: pkg.version, notes: changelog[0]?.version === pkg.version ? changelog[0].notes : [] }) });
        },
      },
    ],
    server: { port: 5173 },
    worker: { format: 'es' },
    // préparée dès le démarrage, sinon la page se recharge à la première transcription
    optimizeDeps: { include: ['@huggingface/transformers'] },
  };
});
