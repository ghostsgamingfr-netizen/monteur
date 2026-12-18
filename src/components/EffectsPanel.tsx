import { useMemo, useState } from 'react';
import { useEditor } from '../store';
import { toast } from '../toast';
import { EFFECTS, EFFECT_DRAG_TYPE, EFFECT_GROUPS, Effect, EffectGroup, dragging, effectApplies, loadFavorites, saveFavorites, whyNot } from '../effects';

/** Bibliothèque d'effets : glisser sur un clip, ou cliquer pour l'appliquer à la sélection. */
export function EffectsPanel() {
  const [query, setQuery] = useState('');
  const [favs, setFavs] = useState(loadFavorites);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const project = useEditor((s) => s.previewBase ?? s.project);
  const media = useEditor((s) => s.media);
  const selectedIds = useEditor((s) => s.selectedIds);
  const selection = useMemo(() => project.clips.filter((c) => selectedIds.includes(c.id)), [project, selectedIds]);

  const fits = (e: Effect) => selection.some((c) => effectApplies(project, media, e, c));
  const q = query.trim().toLowerCase();
  const shown = EFFECTS.filter((e) => !q || `${e.label} ${e.hint} ${EFFECT_GROUPS[e.group]}`.toLowerCase().includes(q));

  const toggleFav = (id: string) => {
    const next = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id];
    setFavs(next);
    saveFavorites(next);
  };

  const apply = (e: Effect) => {
    const st = useEditor.getState();
    if (!st.selectedIds.length) return toast('Sélectionne un clip, ou glisse l’effet dessus');
    const n = st.applyEffect(e.id);
    toast(n ? `${e.label} : appliqué à ${n} clip${n > 1 ? 's' : ''}` : whyNot(e));
  };

  const card = (e: Effect) => {
    const fav = favs.includes(e.id);
    const ok = !selection.length || fits(e);
    return (
      <div
        key={e.id}
        className={`fx-card ${ok ? '' : 'dim'}`}
        draggable
        title={`${e.hint}\nGlisse-le sur un clip, ou clique pour l'appliquer à la sélection.`}
        onDragStart={(ev) => {
          useEditor.getState().previewEffect(null);
          dragging.effect = e;
          ev.dataTransfer.setData(EFFECT_DRAG_TYPE, e.id);
          ev.dataTransfer.effectAllowed = 'copy';
        }}
        onDragEnd={() => (dragging.effect = null)}
        onPointerEnter={() => selection.length && fits(e) && useEditor.getState().previewEffect(e.id)}
        onPointerLeave={() => useEditor.getState().previewEffect(null)}
      >
        <button className="fx-apply" onClick={() => apply(e)} aria-label={`Appliquer ${e.label}`}>
          <i className="fx-swatch" style={{ background: e.swatch }} />
          <span className="fx-label">{e.label}</span>
        </button>
        <button
          className={`fx-fav ${fav ? 'on' : ''}`}
          aria-pressed={fav}
          aria-label={fav ? `Retirer ${e.label} des favoris` : `Ajouter ${e.label} aux favoris`}
          title={fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
          onClick={() => toggleFav(e.id)}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill={fav ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" /></svg>
        </button>
      </div>
    );
  };

  const favList = shown.filter((e) => favs.includes(e.id));
  const groups = Object.keys(EFFECT_GROUPS) as EffectGroup[];
  return (
    <div className="effects-panel">
      <input className="fx-search" type="search" placeholder="Chercher un effet" aria-label="Chercher un effet" value={query} onChange={(e) => setQuery(e.target.value)} />
      <p className="muted small fx-help">
        {selection.length
          ? `Survole un effet pour le voir sur ${selection.length > 1 ? 'les clips sélectionnés' : 'le clip sélectionné'}, clique pour l’appliquer.`
          : 'Glisse un effet sur un clip de la timeline, ou sélectionne un clip puis clique sur l’effet.'}
      </p>
      {favList.length > 0 && (
        <section className="fx-group">
          <h3>Favoris</h3>
          <div className="fx-grid">{favList.map(card)}</div>
        </section>
      )}
      {groups.map((g) => {
        const list = shown.filter((e) => e.group === g);
        if (!list.length) return null;
        const collapsed = !q && open[g] === false;
        return (
          <section key={g} className="fx-group">
            <h3>
              <button className="fx-group-btn" aria-expanded={!collapsed} onClick={() => setOpen({ ...open, [g]: collapsed })}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true" style={{ transform: collapsed ? 'rotate(-90deg)' : undefined }}><path d="M6 9l6 6 6-6" /></svg>
                {EFFECT_GROUPS[g]}
                <span className="muted">{list.length}</span>
              </button>
            </h3>
            {!collapsed && <div className="fx-grid">{list.map(card)}</div>}
          </section>
        );
      })}
      {!shown.length && <p className="muted small">Aucun effet ne correspond.</p>}
    </div>
  );
}
