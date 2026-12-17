/**
 * Sauvegarde automatique dans le navigateur (IndexedDB) : le projet et les fichiers importés.
 * Les fichiers sont écrits une seule fois, à l'import ; le projet à chaque modification.
 */
import { useEditor } from './store';
import { MediaItem, Project } from './types';

const DB = 'monteur';
const VERSION = 1;

type StoredMedia = Omit<MediaItem, 'url' | 'thumb'>;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('media', { keyPath: 'id' });
      req.result.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function loadSaved(): Promise<{ project: Project; media: MediaItem[] } | null> {
  const db = await open();
  const project = (await tx<Project>(db, 'kv', 'readonly', (s) => s.get('project'))) ?? null;
  const stored = ((await tx<StoredMedia[]>(db, 'media', 'readonly', (s) => s.getAll())) ?? []) as StoredMedia[];
  if (!project) return null;
  const media: MediaItem[] = stored.map((m) => ({
    ...m,
    url: URL.createObjectURL(m.file),
    thumb: m.thumbBlob ? URL.createObjectURL(m.thumbBlob) : '',
  }));
  return { project, media };
}

/** Démarre la sauvegarde automatique. Renvoie une fonction pour l'arrêter. */
let flushPending: (() => Promise<void>) | null = null;

/** Enregistre tout de suite ce qui attend encore (avant de recharger la page). */
export async function flushSave() {
  await flushPending?.();
}

export function startAutosave(onError: (msg: string) => void): () => void {
  let timer = 0;
  let savedMedia = new Set(useEditor.getState().media.map((m) => m.id));
  const dbp = open();

  const saveProject = async () => {
    try {
      const db = await dbp;
      await tx(db, 'kv', 'readwrite', (s) => s.put(useEditor.getState().project, 'project'));
    } catch (e) {
      onError(`Sauvegarde du projet impossible : ${e instanceof Error ? e.message : e}`);
    }
  };

  flushPending = async () => {
    clearTimeout(timer);
    await saveProject();
  };

  const unsub = useEditor.subscribe((state, prev) => {
    if (state.project !== prev.project) {
      clearTimeout(timer);
      timer = window.setTimeout(saveProject, 600);
    }
    if (state.media !== prev.media) {
      const ids = new Set(state.media.map((m) => m.id));
      const added = state.media.filter((m) => !savedMedia.has(m.id));
      const removed = [...savedMedia].filter((id) => !ids.has(id));
      savedMedia = ids;
      (async () => {
        try {
          const db = await dbp;
          for (const m of added) {
            const { url: _u, thumb: _t, ...rest } = m;
            await tx(db, 'media', 'readwrite', (s) => s.put(rest));
          }
          for (const id of removed) await tx(db, 'media', 'readwrite', (s) => s.delete(id));
        } catch (e) {
          onError(`Impossible d'enregistrer un fichier dans le navigateur (espace disque ?) : ${e instanceof Error ? e.message : e}`);
        }
      })();
      clearTimeout(timer);
      timer = window.setTimeout(saveProject, 600);
    }
  });
  return () => {
    clearTimeout(timer);
    flushPending = null;
    unsub();
  };
}

export async function clearSaved() {
  const db = await open();
  await tx(db, 'kv', 'readwrite', (s) => s.clear());
  await tx(db, 'media', 'readwrite', (s) => s.clear());
}
