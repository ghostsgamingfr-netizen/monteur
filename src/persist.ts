/**
 * Sauvegarde dans le navigateur (IndexedDB) : plusieurs projets, et les fichiers importés.
 * Un fichier n'est écrit qu'une fois, à l'import, et peut servir à plusieurs projets (doublons) ;
 * il n'est effacé que quand plus aucun projet ne s'en sert.
 */
import { create } from 'zustand';
import { useEditor } from './store';
import { MediaItem, Project, defaultProject, mainClips, projectDuration, uid } from './types';

const DB = 'monteur';
const VERSION = 2;

export type StoredMedia = Omit<MediaItem, 'url' | 'thumb'>;

export interface ProjectRecord {
  id: string;
  name: string;
  created: number;
  modified: number;
  project: Project;
  mediaIds: string[];
  /** rush dont la miniature représente le projet */
  thumbMediaId: string | null;
  duration: number;
}

export type ProjectMeta = Omit<ProjectRecord, 'project'> & { clipCount: number; aspect: Project['aspect'] };

/** Projet ouvert. */
export const useProjectInfo = create<{ id: string | null; name: string }>(() => ({ id: null, name: '' }));

// ——— Base de données ———

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      const t = req.transaction!;
      if (e.oldVersion < 1) {
        db.createObjectStore('media', { keyPath: 'id' });
        db.createObjectStore('kv');
      }
      if (e.oldVersion < 2) {
        const projects = db.createObjectStore('projects', { keyPath: 'id' });
        // reprend le projet unique des versions précédentes
        const kv = t.objectStore('kv');
        const get = kv.get('project');
        get.onsuccess = () => {
          const old = get.result as Project | undefined;
          if (!old) return;
          const keys = t.objectStore('media').getAllKeys();
          keys.onsuccess = () => {
            const now = Date.now();
            const rec: ProjectRecord = {
              id: uid(),
              name: 'Mon projet',
              created: now,
              modified: now,
              project: old,
              mediaIds: keys.result as string[],
              thumbMediaId: firstVisualMedia(old),
              duration: projectDuration(old),
            };
            projects.put(rec);
            kv.put(rec.id, 'current');
            kv.delete('project');
          };
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string | string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t);
        t.oncomplete = () => resolve(req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

const getRecord = (id: string) => tx<ProjectRecord>('projects', 'readonly', (t) => t.objectStore('projects').get(id));
const putRecord = (r: ProjectRecord) => tx('projects', 'readwrite', (t) => t.objectStore('projects').put(r));
const allRecords = async () => ((await tx<ProjectRecord[]>('projects', 'readonly', (t) => t.objectStore('projects').getAll())) ?? []) as ProjectRecord[];
const setCurrent = (id: string) => tx('kv', 'readwrite', (t) => t.objectStore('kv').put(id, 'current'));

function firstVisualMedia(p: Project): string | null {
  const c = mainClips(p)[0] ?? p.clips.find((x) => x.type === 'media');
  return c && c.type === 'media' ? c.mediaId : null;
}

export function hydrate(m: StoredMedia): MediaItem {
  return { ...m, url: URL.createObjectURL(m.file), thumb: m.thumbBlob ? URL.createObjectURL(m.thumbBlob) : '' };
}

export const dehydrate = (m: MediaItem): StoredMedia => {
  const { url: _u, thumb: _t, ...rest } = m;
  return rest;
};

async function loadMedia(ids: string[]): Promise<MediaItem[]> {
  const out: MediaItem[] = [];
  await tx('media', 'readonly', (t) => {
    const s = t.objectStore('media');
    for (const id of ids) {
      const r = s.get(id);
      r.onsuccess = () => r.result && out.push(hydrate(r.result as StoredMedia));
    }
  });
  // garde l'ordre d'import
  return ids.map((id) => out.find((m) => m.id === id)).filter((m): m is MediaItem => !!m);
}

/** Efface les fichiers dont plus aucun projet ne se sert. */
async function dropUnused(candidates: string[]) {
  if (!candidates.length) return;
  const used = new Set((await allRecords()).flatMap((r) => r.mediaIds));
  const unused = candidates.filter((id) => !used.has(id));
  if (unused.length) await tx('media', 'readwrite', (t) => unused.forEach((id) => t.objectStore('media').delete(id)));
}

// ——— Sauvegarde automatique du projet ouvert ———

let onError: (msg: string) => void = () => {};
let stopAutosave: (() => void) | null = null;
let flushPending: (() => Promise<void>) | null = null;

/** Enregistre tout de suite ce qui attend encore (avant de recharger ou de changer de projet). */
export async function flushSave() {
  await flushPending?.();
}

function startAutosave() {
  let timer = 0;
  let savedMedia = new Set(useEditor.getState().media.map((m) => m.id));
  let created = Date.now();
  const id = useProjectInfo.getState().id!;
  void getRecord(id).then((r) => r && (created = r.created));

  const saveProject = async () => {
    try {
      const { previewBase, project: shown, media } = useEditor.getState();
      const project = previewBase ?? shown; // jamais l'aperçu d'un effet survolé
      await putRecord({
        id,
        name: useProjectInfo.getState().name,
        created,
        modified: Date.now(),
        project,
        mediaIds: media.map((m) => m.id),
        thumbMediaId: firstVisualMedia(project) ?? media.find((m) => m.kind !== 'audio')?.id ?? null,
        duration: projectDuration(project),
      });
    } catch (e) {
      onError(`Sauvegarde du projet impossible : ${e instanceof Error ? e.message : e}`);
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = window.setTimeout(saveProject, 600);
  };

  flushPending = async () => {
    clearTimeout(timer);
    await saveProject();
  };

  const unsubEditor = useEditor.subscribe((state, prev) => {
    if (state.project !== prev.project) schedule();
    if (state.media !== prev.media) {
      const ids = new Set(state.media.map((m) => m.id));
      const added = state.media.filter((m) => !savedMedia.has(m.id));
      const removed = [...savedMedia].filter((x) => !ids.has(x));
      savedMedia = ids;
      (async () => {
        try {
          if (added.length) await tx('media', 'readwrite', (t) => added.forEach((m) => t.objectStore('media').put(dehydrate(m))));
          await flushPending?.(); // le projet doit lâcher les fichiers retirés avant qu'on vérifie s'ils servent encore
          await dropUnused(removed);
        } catch (e) {
          onError(`Impossible d'enregistrer un fichier dans le navigateur (espace disque ?) : ${e instanceof Error ? e.message : e}`);
        }
      })();
      schedule();
    }
  });
  const unsubName = useProjectInfo.subscribe((s, p) => s.name !== p.name && schedule());

  stopAutosave = () => {
    clearTimeout(timer);
    flushPending = null;
    unsubEditor();
    unsubName();
  };
}

/** Remplace le projet affiché, en coupant la sauvegarde pendant l'échange. */
async function show(rec: ProjectRecord, media: MediaItem[]) {
  await flushSave();
  stopAutosave?.();
  stopAutosave = null;
  useEditor.getState().media.forEach((m) => {
    URL.revokeObjectURL(m.url);
    if (m.thumb) URL.revokeObjectURL(m.thumb);
  });
  useEditor.getState().loadProject(rec.project, media);
  useProjectInfo.setState({ id: rec.id, name: rec.name });
  await setCurrent(rec.id);
  startAutosave();
}

function blankRecord(name: string): ProjectRecord {
  const now = Date.now();
  return { id: uid(), name, created: now, modified: now, project: defaultProject(), mediaIds: [], thumbMediaId: null, duration: 0 };
}

async function nextName(base: string) {
  const names = new Set((await allRecords()).map((r) => r.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

// ——— Actions ———

/** Au démarrage : rouvre le dernier projet (ou en crée un) et lance la sauvegarde automatique. */
let started: Promise<void> | null = null;

export function startPersistence(report: (msg: string) => void) {
  onError = report;
  // une seule fois, même si l'interface démarre deux fois (mode développement)
  started ??= start();
  return started;
}

async function start() {
  const current = (await tx<string>('kv', 'readonly', (t) => t.objectStore('kv').get('current'))) ?? null;
  let rec = current ? await getRecord(current) : undefined;
  if (!rec) rec = (await allRecords()).sort((a, b) => b.modified - a.modified)[0];
  if (!rec) {
    rec = blankRecord('Mon projet');
    await putRecord(rec);
  }
  await show(rec, await loadMedia(rec.mediaIds));
}

export async function listProjects(): Promise<ProjectMeta[]> {
  return (await allRecords())
    .map(({ project, ...r }) => ({ ...r, clipCount: project.clips.length, aspect: project.aspect }))
    .sort((a, b) => b.modified - a.modified);
}

/** Miniature d'un projet (object URL à libérer), ou null. */
export async function projectThumb(meta: ProjectMeta): Promise<string | null> {
  if (!meta.thumbMediaId) return null;
  const m = await tx<StoredMedia>('media', 'readonly', (t) => t.objectStore('media').get(meta.thumbMediaId!));
  return m?.thumbBlob ? URL.createObjectURL(m.thumbBlob) : null;
}

export async function openProject(id: string) {
  if (id === useProjectInfo.getState().id) return;
  await flushSave();
  const rec = await getRecord(id);
  if (!rec) throw new Error('projet introuvable');
  await show(rec, await loadMedia(rec.mediaIds));
}

export async function createProject(name?: string) {
  await flushSave();
  const rec = blankRecord(name?.trim() || (await nextName('Nouveau projet')));
  await putRecord(rec);
  await show(rec, []);
}

export async function renameProject(id: string, name: string) {
  name = name.trim();
  if (!name) return;
  if (id === useProjectInfo.getState().id) {
    useProjectInfo.setState({ name });
    await flushSave();
    return;
  }
  const rec = await getRecord(id);
  if (rec) await putRecord({ ...rec, name });
}

export async function duplicateProject(id: string) {
  await flushSave();
  const rec = await getRecord(id);
  if (!rec) return;
  const now = Date.now();
  await putRecord({ ...rec, id: uid(), name: await nextName(`${rec.name} (copie)`), created: now, modified: now });
}

export async function deleteProject(id: string) {
  await flushSave();
  const rec = await getRecord(id);
  if (!rec) return;
  const isCurrent = id === useProjectInfo.getState().id;
  if (isCurrent) {
    // ouvre un autre projet avant d'effacer celui-ci
    const other = (await allRecords()).filter((r) => r.id !== id).sort((a, b) => b.modified - a.modified)[0];
    stopAutosave?.();
    stopAutosave = null;
    if (other) await show(other, await loadMedia(other.mediaIds));
    else {
      const blank = blankRecord('Mon projet');
      await putRecord(blank);
      await show(blank, []);
    }
  }
  await tx('projects', 'readwrite', (t) => t.objectStore('projects').delete(id));
  await dropUnused(rec.mediaIds);
}

// ——— Fichier projet (.monteur) : le projet et ses fichiers dans un seul fichier ———

const MAGIC = 'MONTEUR1';

interface FileHeader {
  format: 1;
  appVersion: string;
  name: string;
  project: Project;
  media: (Omit<StoredMedia, 'file' | 'thumbBlob' | 'peaks'> & { fileName: string; fileType: string; size: number; thumbSize: number; thumbType: string; peaksLen: number })[];
}

/** Rassemble un projet et ses fichiers dans un seul fichier, à télécharger. */
export async function exportProjectFile(id: string): Promise<{ blob: Blob; fileName: string }> {
  await flushSave();
  const rec = await getRecord(id);
  if (!rec) throw new Error('projet introuvable');
  const media = (await loadMedia(rec.mediaIds)).map(dehydrate);
  const parts: BlobPart[] = [];
  const header: FileHeader = {
    format: 1,
    appVersion: __APP_VERSION__,
    name: rec.name,
    project: rec.project,
    media: media.map(({ file, thumbBlob, peaks, ...m }) => {
      parts.push(file);
      if (thumbBlob) parts.push(thumbBlob);
      if (peaks) parts.push(new Uint8Array(peaks.buffer as ArrayBuffer, peaks.byteOffset, peaks.byteLength));
      return { ...m, fileName: file.name, fileType: file.type, size: file.size, thumbSize: thumbBlob?.size ?? 0, thumbType: thumbBlob?.type ?? '', peaksLen: peaks?.length ?? 0 };
    }),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, json.length, true);
  const safe = rec.name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'projet';
  return { blob: new Blob([MAGIC, len, json, ...parts], { type: 'application/octet-stream' }), fileName: `${safe}.monteur` };
}

/** Ouvre un fichier .monteur comme un nouveau projet. */
export async function importProjectFile(file: File) {
  const head = await file.slice(0, 12).arrayBuffer();
  if (new TextDecoder().decode(head.slice(0, 8)) !== MAGIC) throw new Error("ce fichier n'est pas un projet Monteur");
  const jsonLen = new DataView(head).getUint32(8, true);
  const header = JSON.parse(await file.slice(12, 12 + jsonLen).text()) as FileHeader;
  let pos = 12 + jsonLen;
  const take = (n: number) => {
    const b = file.slice(pos, pos + n);
    pos += n;
    return b;
  };
  const existing = new Set(((await tx<IDBValidKey[]>('media', 'readonly', (t) => t.objectStore('media').getAllKeys())) ?? []) as string[]);
  const stored: StoredMedia[] = [];
  for (const m of header.media) {
    const { fileName, fileType, size, thumbSize, thumbType, peaksLen, ...rest } = m;
    const fileBlob = take(size);
    const thumbBlob = thumbSize ? new Blob([take(thumbSize)], { type: thumbType }) : null;
    const peaks = peaksLen ? new Float32Array(await take(peaksLen * 4).arrayBuffer()) : null;
    if (existing.has(m.id)) continue; // déjà dans ce navigateur
    stored.push({ ...rest, file: new File([fileBlob], fileName, { type: fileType }), thumbBlob, peaks });
  }
  if (stored.length) await tx('media', 'readwrite', (t) => stored.forEach((m) => t.objectStore('media').put(m)));
  await flushSave();
  const now = Date.now();
  const rec: ProjectRecord = {
    id: uid(),
    name: await nextName(header.name || 'Projet importé'),
    created: now,
    modified: now,
    project: header.project,
    mediaIds: header.media.map((m) => m.id),
    thumbMediaId: firstVisualMedia(header.project),
    duration: projectDuration(header.project),
  };
  await putRecord(rec);
  await show(rec, await loadMedia(rec.mediaIds));
}
