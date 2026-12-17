# Monteur — éditeur vidéo web

**En ligne : https://ghostsgamingfr-netizen.github.io/monteur/** (Chrome ou Edge). Rien à installer : les projets restent dans le navigateur de chacun.

V3 : tout ce qu'il y avait en V2 (multipiste, textes animés, son, transitions, formats 9:16 / 1:1 / 16:9, sauvegarde automatique, export MP4), plus :

- **Rushes rangés** : catégories (Intro, Outro, Plan principal, Plans de coupe, Musique, Voix, Logos, et les tiennes), étoiles, note, recherche et tri ; visionneuse avec points d'entrée/sortie (I / O).
- **Images** (PNG, JPG, WebP… transparence comprise) et **pistes d'incrustation** pour logos, image dans l'image et formes (rectangle, cercle, bandeau, cadre, flèche).
- **Effets d'image** : filtres (N&B, sépia, vintage, chaud, froid, éclatant), luminosité, contraste, saturation, flou, vignettage ; cadrage (zoom, position, rotation, opacité, zoom lent « Ken Burns ») ; **cadres** (bordure, coins arrondis, ombre) ; **vitesse** (0,25× à 4×).
- **Effets de texte** : 6 styles tout prêts, contour, ombre, lueur néon, espacement, rotation, animations d'entrée (mot à mot, karaoké, zoom…) et de sortie.
- **Tempo** : détection des temps forts d'une musique et « Caler sur le beat » pour placer les coupes dessus.
- **Sous-titres automatiques** : reconnaissance vocale dans le navigateur (Whisper ; le modèle, environ 100 Mo, se télécharge au premier usage puis reste en cache).
- **Claude dans l'éditeur** (onglet « Claude », désactivé pour le moment) : il range les rushes, les regarde, monte, coupe, ajoute textes, formes, effets, sous-titres, cale sur la musique et vérifie le résultat en regardant l'aperçu. Tout reste annulable (bouton « Annuler ce que Claude vient de faire », ou Ctrl+Z).

Stack : React + TypeScript + Vite, Zustand (état + historique), [Mediabunny](https://mediabunny.dev) (lecture et encodage via WebCodecs), Transformers.js (Whisper), SDK TypeScript d'Anthropic (dans le relais local).

## Lancer

```
npm install
npm run dev
```

Puis ouvrir http://localhost:5173 dans **Chrome ou Edge** (WebCodecs requis).

## Versions et mises à jour

- Le numéro de version est dans `package.json` et s'affiche à côté du logo ; un clic dessus montre les nouveautés de chaque version.
- Les nouveautés s'écrivent dans [CHANGELOG.md](CHANGELOG.md), sous `## À venir`, au fil du travail.
- Pour sortir une version :
  ```
  npm run release -- patch    # corrections : 3.0.0 → 3.0.1
  npm run release -- minor    # nouveautés : 3.0.0 → 3.1.0
  npm run release -- major    # grosse étape : 3.0.0 → 4.0.0
  ```
  Le script numérote la section « À venir », vérifie que tout se construit, enregistre, étiquette (`v3.1.0`) et envoie sur GitHub. GitHub met alors le site en ligne et crée une « Release » avec les nouveautés et un zip du site (onglet Actions pour suivre).
- Les personnes qui ont l'éditeur ouvert voient un bandeau « La version … est disponible » (vérifié toutes les 10 minutes et quand on revient sur l'onglet) ; « Mettre à jour » enregistre le projet et recharge. Après la mise à jour, une fenêtre montre ce qui a changé.

## Connecter Claude

**Désactivé pour le moment.** Pour le réactiver, passe `CLAUDE_ENABLED` à `true` dans `vite.config.ts` (relais local) et dans `src/components/Inspector.tsx` (onglet « Claude »), puis suis les étapes ci-dessous.

Claude passe par un petit relais intégré au serveur `npm run dev` (`server/claude-relay.ts`) : les identifiants restent sur ton PC, la page n'y a jamais accès. L'usage est facturé sur ton compte de la [console Claude](https://platform.claude.com), pas sur un abonnement claude.ai. Au choix :

1. **Connexion par navigateur** : `ant auth login` dans un terminal (outil en ligne de commande d'Anthropic), valide dans l'onglet qui s'ouvre, puis relance `npm run dev`.
2. **Clé d'API** : copie `.env.example` en `.env`, colle ta clé après `ANTHROPIC_API_KEY=`, puis relance `npm run dev`. (`.env` est exclu de git.)

Modèle : Claude Opus 5.5, effort « medium ». Si Claude refuse une demande pour une raison de sécurité, l'API la repasse automatiquement à un modèle de repli (`fallbacks: "default"`).

Claude ne fonctionne qu'avec `npm run dev` : la version construite (`npm run build`) n'a pas de relais.

## Raccourcis

| Touche | Action |
|---|---|
| Espace | Lecture / pause |
| S | Couper le clip sélectionné (ou la vidéo) à la tête de lecture |
| T | Ajouter un texte |
| Échap | Désélectionner |
| Suppr | Supprimer le clip sélectionné |
| Ctrl+Z / Ctrl+Y | Annuler / rétablir |
| ← / → | Image précédente / suivante (Maj : 1 s) |
| Ctrl + molette | Zoom de la timeline |
| Molette sur l'aperçu | Taille du texte, de l'incrustation ou de la forme sélectionnés |
| I / O (visionneuse) | Point d'entrée / de sortie du rush |

## Organisation

- `src/types.ts` : modèle du projet (clips, rushes, catégories, effets, formats)
- `src/store.ts` : état de l'éditeur et historique
- `src/media.ts` : import, miniatures, images, extraction d'images et de son
- `src/render.ts` : compositeur commun à l'aperçu, à l'export et aux images envoyées à Claude
- `src/playback.ts` : moteur de l'aperçu (éléments média, volumes Web Audio, horloge)
- `src/export.ts` : rendu MP4 (images + mixage du son)
- `src/beat.ts`, `src/transcribe.ts`, `src/whisper.worker.ts` : tempo et reconnaissance vocale
- `src/edits.ts`, `src/jobs.ts` : calage sur le beat, sous-titres, analyses en cours
- `src/claude/` : conversation avec Claude (`agent.ts`), ses outils (`tools.ts`), état du projet envoyé (`state.ts`), aperçus (`still.ts`), panneau (`ClaudePanel.tsx`)
- `server/claude-relay.ts` : relais local vers l'API Claude
- `src/persist.ts` : sauvegarde automatique (IndexedDB)
- `src/components/` : bibliothèque, visionneuse, aperçu, timeline, réglages, export
- `src/devtools.ts` : en mode dev, `window.__monteur.makeTestVideo()`, `makeTestAudio()` et `makeTestImage()` créent des fichiers de test
