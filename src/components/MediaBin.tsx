import { useMemo, useRef, useState } from 'react';
import { useEditor } from '../store';
import { importMediaFile } from '../media';
import { Category, MediaItem, formatTime, mainTrack } from '../types';
import { Waveform } from './Waveform';

export const MEDIA_DRAG_TYPE = 'application/x-monteur-media';
/** Permet de savoir le type du média pendant le survol (getData est vide avant le lâcher). */
export const mediaKindDragType = (kind: string) => `application/x-monteur-kind-${kind}`;

/** Importe des fichiers et renvoie les messages d'erreur éventuels. */
export async function importFiles(files: FileList | File[], category: string | null = null): Promise<string[]> {
  const errors: string[] = [];
  for (const file of Array.from(files)) {
    try {
      const m = await importMediaFile(file);
      const s = useEditor.getState();
      s.addMedia(m);
      if (category) s.updateRush(m.id, { category });
    } catch (e) {
      errors.push(`${file.name} : ${e instanceof Error ? e.message : 'import impossible'}`);
    }
  }
  return errors;
}

type Sort = 'import' | 'category' | 'duration' | 'stars' | 'name';
const SORTS: Record<Sort, string> = { import: "Ordre d'import", category: 'Catégorie', duration: 'Durée', stars: 'Étoiles', name: 'Nom' };
const NONE = '__none';

function Stars({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span className="media-stars" aria-label={`${n} étoile${n > 1 ? 's' : ''}`}>
      {'★'.repeat(n)}
    </span>
  );
}

export function MediaBin() {
  const media = useEditor((s) => s.media);
  const clips = useEditor((s) => s.project.clips);
  const categories = useEditor((s) => s.project.categories);
  const rushes = useEditor((s) => s.project.rushes);
  const selectedMedia = useEditor((s) => s.selectedMediaId);
  const st = useEditor.getState();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [filter, setFilter] = useState<string | null>(null); // id de catégorie, NONE, ou null = tous
  const [sort, setSort] = useState<Sort>('import');
  const [query, setQuery] = useState('');
  const [chipOver, setChipOver] = useState<string | null>(null);

  const handle = async (files: FileList | File[]) => {
    setBusy(true);
    // importés directement dans la catégorie affichée
    setErrors(await importFiles(files, filter && filter !== NONE ? filter : null));
    setBusy(false);
  };

  const catOf = (m: MediaItem): Category | null => {
    const id = rushes[m.id]?.category;
    return id ? categories.find((c) => c.id === id) ?? null : null;
  };

  const counts = useMemo(() => {
    const n: Record<string, number> = { [NONE]: 0 };
    for (const m of media) {
      const id = rushes[m.id]?.category;
      const key = id && categories.some((c) => c.id === id) ? id : NONE;
      n[key] = (n[key] ?? 0) + 1;
    }
    return n;
  }, [media, rushes, categories]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = media.filter((m) => {
      const cat = rushes[m.id]?.category ?? null;
      const known = cat && categories.some((c) => c.id === cat) ? cat : null;
      if (filter === NONE && known) return false;
      if (filter && filter !== NONE && known !== filter) return false;
      if (q && !m.name.toLowerCase().includes(q) && !(rushes[m.id]?.note ?? '').toLowerCase().includes(q)) return false;
      return true;
    });
    const catIndex = (m: MediaItem) => {
      const i = categories.findIndex((c) => c.id === rushes[m.id]?.category);
      return i < 0 ? 999 : i;
    };
    const durOf = (m: MediaItem) => (m.kind === 'image' ? 0 : m.duration);
    switch (sort) {
      case 'category':
        return [...list].sort((a, b) => catIndex(a) - catIndex(b));
      case 'duration':
        return [...list].sort((a, b) => durOf(b) - durOf(a));
      case 'stars':
        return [...list].sort((a, b) => (rushes[b.id]?.stars ?? 0) - (rushes[a.id]?.stars ?? 0));
      case 'name':
        return [...list].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      default:
        return list;
    }
  }, [media, rushes, categories, filter, sort, query]);

  const addCategory = () => {
    const name = window.prompt('Nom de la nouvelle catégorie');
    if (name?.trim()) setFilter(st.addCategory(name));
  };

  const editCategory = (c: Category) => {
    const name = window.prompt(`Renommer « ${c.name} » (laisse vide pour supprimer la catégorie)`, c.name);
    if (name === null) return;
    if (name.trim()) st.renameCategory(c.id, name);
    else if (window.confirm(`Supprimer la catégorie « ${c.name} » ? Les rushes restent, ils seront juste sans catégorie.`)) {
      st.removeCategory(c.id);
      if (filter === c.id) setFilter(null);
    }
  };

  /** Lâcher un rush sur une catégorie le range dedans. */
  const chipDrop = (key: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
      e.preventDefault();
      setChipOver(key);
    },
    onDragLeave: () => setChipOver(null),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(MEDIA_DRAG_TYPE);
      setChipOver(null);
      if (!id) return;
      e.preventDefault();
      st.updateRush(id, { category: key === NONE ? null : key });
    },
  });

  const addToTimeline = (m: MediaItem) => {
    const cat = catOf(m);
    // un logo ou une image de la catégorie « Logos » va en incrustation
    if (m.kind === 'image' && cat?.id === 'logos') st.addMediaClip(m.id, { trackId: 'o1' });
    else st.addMediaClip(m.id, m.kind === 'audio' ? {} : { trackId: mainTrack(useEditor.getState().project).id });
  };

  return (
    <aside className="panel media-bin" aria-label="Rushes">
      <div className="bin-head">
        <div className="panel-title">Rushes</div>
        <span className="muted small">{media.length ? `${media.length} fichier${media.length > 1 ? 's' : ''}` : ''}</span>
      </div>
      <button
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          if (e.dataTransfer.files.length) handle(e.dataTransfer.files);
        }}
      >
        {busy ? 'Import en cours…' : 'Importer des fichiers'}
        <span>vidéos, sons et images · MP4, MOV, MP3, WAV, PNG, JPG…</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="video/*,audio/*,image/*"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) handle(e.target.files);
          e.target.value = '';
        }}
      />
      {errors.length > 0 && (
        <div className="errors" role="alert">
          {errors.map((er) => (
            <div key={er}>{er}</div>
          ))}
        </div>
      )}

      <div className="cat-filters" role="group" aria-label="Filtrer par catégorie">
        <button className={`cat-chip ${filter === null ? 'on' : ''}`} aria-pressed={filter === null} onClick={() => setFilter(null)}>
          Tous <span>{media.length}</span>
        </button>
        {categories.map((c) => (
          <button
            key={c.id}
            className={`cat-chip ${filter === c.id ? 'on' : ''} ${chipOver === c.id ? 'drop' : ''}`}
            aria-pressed={filter === c.id}
            onClick={() => setFilter(filter === c.id ? null : c.id)}
            onDoubleClick={() => editCategory(c)}
            {...chipDrop(c.id)}
          >
            <i style={{ background: c.color }} />
            {c.name} <span>{counts[c.id] ?? 0}</span>
          </button>
        ))}
        <button className={`cat-chip ${filter === NONE ? 'on' : ''} ${chipOver === NONE ? 'drop' : ''}`} aria-pressed={filter === NONE} onClick={() => setFilter(filter === NONE ? null : NONE)} {...chipDrop(NONE)}>
          Sans catégorie <span>{counts[NONE] ?? 0}</span>
        </button>
        <button className="cat-chip add" onClick={addCategory} aria-label="Nouvelle catégorie" title="Nouvelle catégorie">
          +
        </button>
      </div>

      {media.length > 0 && (
        <div className="bin-tools">
          <input type="search" placeholder="Chercher (nom, note)" aria-label="Chercher un rush" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Trier les rushes" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            {Object.entries(SORTS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="media-grid">
        {shown.map((m) => {
          const used = clips.some((c) => c.type === 'media' && c.mediaId === m.id);
          const cat = catOf(m);
          const rush = rushes[m.id];
          const marked = rush && (rush.markIn !== null || rush.markOut !== null) && m.kind !== 'image';
          return (
            <div
              key={m.id}
              className={`media-card ${selectedMedia === m.id ? 'selected' : ''}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(MEDIA_DRAG_TYPE, m.id);
                e.dataTransfer.setData(mediaKindDragType(m.kind), '');
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => st.selectMedia(m.id)}
              title={`${m.name}${m.kind !== 'audio' ? ` — ${m.width}×${m.height}` : ''}${m.kind !== 'image' && !m.hasAudio ? ' — sans son' : ''}${rush?.note ? `\n${rush.note}` : ''}`}
            >
              <div className={`media-thumb ${m.kind}`} style={{ backgroundImage: m.thumb ? `url(${m.thumb})` : undefined, borderColor: cat?.color }}>
                {m.kind === 'audio' && m.peaks && <Waveform peaks={m.peaks} perSec={m.peaksPerSec} from={0} to={m.duration} bars={40} />}
                <span className="media-dur">{m.kind === 'image' ? 'Image' : formatTime(m.duration, false)}</span>
                {marked && <span className="media-marked" title="Entrée/sortie choisies dans la visionneuse">I/O</span>}
                <button
                  className="media-add"
                  aria-label={`Ajouter ${m.name} à la timeline`}
                  onClick={(e) => {
                    e.stopPropagation();
                    addToTimeline(m);
                  }}
                >
                  +
                </button>
                {!used && (
                  <button
                    className="media-remove"
                    aria-label={`Retirer ${m.name} de la bibliothèque`}
                    onClick={(e) => {
                      e.stopPropagation();
                      st.removeMedia(m.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="media-name">
                {m.kind === 'audio' ? '♪ ' : ''}
                {m.name}
              </div>
              <div className="media-meta">
                {cat ? (
                  <span className="media-cat" style={{ color: cat.color }}>
                    <i style={{ background: cat.color }} />
                    {cat.name}
                  </span>
                ) : (
                  <span className="media-cat none">Sans catégorie</span>
                )}
                <Stars n={rush?.stars ?? 0} />
              </div>
            </div>
          );
        })}
      </div>
      {media.length > 0 && shown.length === 0 && <p className="hint">Aucun rush dans ce filtre.</p>}
      {media.length > 0 && <p className="hint">Clique sur un rush pour le visionner, choisir son entrée/sortie et le ranger. Glisse-le sur une catégorie pour le classer (double-clic sur une catégorie pour la renommer), ou sur la timeline.</p>}
    </aside>
  );
}
