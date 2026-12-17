/**
 * Sortir une nouvelle version :  npm run release -- patch | minor | major
 *   patch : corrections (3.0.0 → 3.0.1) · minor : nouveautés (3.0.0 → 3.1.0) · major : grosse étape (3.0.0 → 4.0.0)
 * Donne un numéro à la section « À venir » du CHANGELOG, vérifie que tout se construit,
 * puis enregistre, étiquette et envoie sur GitHub, qui met le site en ligne tout seul.
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { upcoming } from './changelog.mjs';

const kind = process.argv[2];
if (!['patch', 'minor', 'major'].includes(kind)) {
  console.error('Usage : npm run release -- patch | minor | major');
  process.exit(1);
}
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();

if (out('git status --porcelain')) {
  console.error('Il reste des modifications non enregistrées : enregistre-les (git commit) avant de sortir une version.');
  process.exit(1);
}

let changelog = readFileSync('CHANGELOG.md', 'utf8');
const notes = upcoming(changelog);
if (!notes.length) {
  console.error('La section « ## À venir » du CHANGELOG.md est vide : écris-y les nouveautés (une ligne « - … » chacune).');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const [a, b, c] = pkg.version.split('.').map(Number);
const next = kind === 'major' ? `${a + 1}.0.0` : kind === 'minor' ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
const today = new Date().toISOString().slice(0, 10);

changelog = changelog.replace(/^##\s+À venir\s*$/m, `## À venir\n\n## ${next} — ${today}`);
writeFileSync('CHANGELOG.md', changelog);
pkg.version = next;
writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
lock.version = next;
if (lock.packages?.['']) lock.packages[''].version = next;
writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');

try {
  run('npm run build');
} catch {
  run('git checkout -- CHANGELOG.md package.json package-lock.json');
  console.error('La construction a échoué : rien n’a été publié.');
  process.exit(1);
}

run('git add CHANGELOG.md package.json package-lock.json');
run(`git commit -m "Version ${next}"`);
run(`git tag v${next}`);
run('git push');
run(`git push origin v${next}`);
console.log(`\nVersion ${next} envoyée. GitHub la met en ligne dans quelques minutes.`);
