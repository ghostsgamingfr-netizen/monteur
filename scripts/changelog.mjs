/** Lit CHANGELOG.md : [{ version, date, notes }], la plus récente d'abord (sans « À venir »). */
import { readFileSync } from 'node:fs';

export function readChangelog(file = 'CHANGELOG.md') {
  const text = readFileSync(file, 'utf8');
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      const m = /^(\d+\.\d+\.\d+)(?:\s+[—-]\s+(\S+))?/.exec(h[1]);
      cur = m ? { version: m[1], date: m[2] ?? null, notes: [] } : null;
      if (cur) out.push(cur);
      continue;
    }
    const item = /^\s*[-*]\s+(.+)$/.exec(line);
    if (cur && item) cur.notes.push(item[1].trim());
  }
  return out;
}

/** Lignes de la section « À venir ». */
export function upcoming(text) {
  const m = /^##\s+À venir\s*$([\s\S]*?)(?=^##\s)/m.exec(text);
  return m ? m[1].split(/\r?\n/).filter((l) => /^\s*[-*]\s+\S/.test(l)) : [];
}
