import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '../store';
import {
  Clip,
  MIN_CLIP,
  MediaClip,
  SHAPE_LABELS,
  ShapeKind,
  TRACK_LABELS,
  Track,
  categoryOf,
  clipDuration,
  clipEnd,
  formatTime,
  mainClips,
  projectDuration,
  resolveOverlap,
  speedOf,
  transitionDuration,
} from '../types';
import { beatsOnTimeline } from '../beat';
import { syncCutsToBeats, timelineBeats } from '../edits';
import { analyzeBeats } from '../jobs';
import { MEDIA_DRAG_TYPE, importFiles, mediaKindDragType } from './MediaBin';
import { Waveform } from './Waveform';
import { toast } from '../toast';
import { EFFECT_DRAG_TYPE, dragging, effectApplies, whyNot } from '../effects';

const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const PAD = 16;
const RULER_H = 26;
const ROW_H: Record<Track['kind'], number> = { text: 30, overlay: 36, video: 60, audio: 44 };
const SNAP_PX = 8;
const STICKERS: [string, string][] = [
  ['🔥', 'Feu'],
  ['😂', 'Rire'],
  ['😍', 'Cœurs'],
  ['😱', 'Choc'],
  ['👀', 'Regard'],
  ['💯', 'Cent'],
  ['❤️', 'Cœur'],
  ['👍', 'Pouce'],
  ['✨', 'Étincelles'],
  ['🎉', 'Fête'],
  ['⚡', 'Éclair'],
  ['👉', 'Ici'],
  ['⭐', 'Étoile'],
  ['🤯', 'Explosion'],
  ['💀', 'Mort de rire'],
  ['🚀', 'Fusée'],
];

type Drag =
  | { kind: 'scrub' }
  | { kind: 'main-move'; id: string; startX: number; dx: number; active: boolean }
  | { kind: 'free-move'; id: string; startX: number; origStart: number; origTrack: string; active: boolean; key: string }
  | { kind: 'trim'; id: string; side: 'in' | 'out'; startX: number; orig: Clip; key: string };

export function Timeline() {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const zoom = useEditor((s) => s.zoom);
  const playhead = useEditor((s) => s.playhead);
  const selected = useEditor((s) => s.selectedClipId);
  const selectedIds = useEditor((s) => s.selectedIds);
  const [menu, setMenu] = useState<{ x: number; y: number; at: number; clipId: string | null } | null>(null);
  const snapping = useEditor((s) => s.snapping);
  const st = useEditor.getState();

  const scrollRef = useRef<HTMLDivElement>(null);
  const headersRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const tracksRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [, force] = useState(0);
  const rerender = () => force((n) => n + 1);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [dropGhost, setDropGhost] = useState<{ trackId: string; start: number; dur: number } | null>(null);
  const [beatMsg, setBeatMsg] = useState<string | null>(null);
  const [fxTarget, setFxTarget] = useState<{ id: string; ok: boolean } | null>(null);
  const [beatBusy, setBeatBusy] = useState(false);

  const { tracks, clips } = project;
  const main = useMemo(() => mainClips(project), [project]);
  const total = projectDuration(project);
  const beats = useMemo(() => timelineBeats(project), [project]);
  const contentWidth = Math.max(total * zoom + PAD + 400, scrollRef.current?.clientWidth ?? 0);

  const rows = useMemo(() => {
    let top = 0;
    return tracks.map((t) => {
      const r = { track: t, top, h: ROW_H[t.kind] };
      top += r.h;
      return r;
    });
  }, [tracks]);
  const tracksHeight = rows.reduce((s, r) => s + r.h, 0);

  const tickStep = TICK_STEPS.find((s) => s * zoom >= 80) ?? 600;
  const ticks: number[] = [];
  for (let t = 0; t * zoom < contentWidth; t += tickStep) ticks.push(t);

  // ——— Conversions ———
  const xToTime = (clientX: number) => {
    const el = scrollRef.current!;
    return Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft - PAD) / zoom);
  };
  const rowAt = (clientY: number) => {
    const y = clientY - tracksRef.current!.getBoundingClientRect().top;
    return rows.find((r) => y >= r.top && y < r.top + r.h)?.track ?? null;
  };
  const mainIndexAt = (clientX: number) => {
    const t = xToTime(clientX);
    let i = 0;
    while (i < main.length && main[i].start + clipDuration(main[i]) / 2 < t) i++;
    return i;
  };

  /** Aimante un instant sur les bords des autres clips et la tête de lecture. */
  const snap = (t: number, selfId: string) => {
    if (!snapping) return t;
    const pts = [0, playhead, ...beats];
    for (const c of clips) if (c.id !== selfId) pts.push(c.start, clipEnd(c));
    let best = t;
    let bestD = SNAP_PX / zoom;
    for (const p of pts) {
      const d = Math.abs(p - t);
      if (d < bestD) {
        best = p;
        bestD = d;
      }
    }
    return best;
  };

  /** Limites libres autour d'un clip sur sa piste. */
  const neighbours = (c: Clip) => {
    let prevEnd = 0;
    let nextStart = Infinity;
    for (const o of clips) {
      if (o.trackId !== c.trackId || o.id === c.id) continue;
      if (clipEnd(o) <= c.start + 1e-6) prevEnd = Math.max(prevEnd, clipEnd(o));
      if (o.start >= clipEnd(c) - 1e-6) nextStart = Math.min(nextStart, o.start);
    }
    return { prevEnd, nextStart };
  };

  // ——— Gestes ———
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'scrub') return st.seek(xToTime(e.clientX));

    if (d.kind === 'main-move') {
      d.dx = e.clientX - d.startX;
      if (!d.active && Math.abs(d.dx) > 4) d.active = true;
      if (d.active) setDropIndex(mainIndexAt(e.clientX));
      return rerender();
    }

    if (d.kind === 'free-move') {
      const dx = e.clientX - d.startX;
      if (!d.active && Math.abs(dx) < 4) return;
      d.active = true;
      const c = clips.find((x) => x.id === d.id);
      if (!c) return;
      const dur = clipDuration(c);
      const row = rowAt(e.clientY);
      const trackId = row && row.kind === tracks.find((t) => t.id === d.origTrack)!.kind && !row.main ? row.id : c.trackId;
      let start = d.origStart + dx / zoom;
      const s1 = snap(start, c.id);
      const s2 = snap(start + dur, c.id) - dur;
      start = Math.abs(s1 - start) <= Math.abs(s2 - start) ? s1 : s2;
      const ok = resolveOverlap(project, c.id, trackId, start, dur);
      if (ok !== null) st.updateClip(c.id, { start: ok, trackId }, d.key);
      return;
    }

    if (d.kind === 'trim') {
      const o = d.orig;
      const delta = (e.clientX - d.startX) / zoom;
      const isMain = tracks.find((t) => t.id === o.trackId)?.main;
      const { prevEnd, nextStart } = isMain ? { prevEnd: 0, nextStart: Infinity } : neighbours(o);
      if (o.type === 'media') {
        const m = media.find((x) => x.id === o.mediaId);
        const max = m?.duration ?? o.out;
        const sp = speedOf(o);
        if (d.side === 'in') {
          let newIn = Math.min(Math.max(0, o.in + delta * sp), o.out - MIN_CLIP);
          if (!isMain) {
            let start = o.start + (newIn - o.in) / sp;
            start = snap(start, o.id);
            start = Math.max(start, prevEnd, o.start - o.in / sp);
            newIn = Math.min(o.in + (start - o.start) * sp, o.out - MIN_CLIP);
            st.updateClip(o.id, { in: newIn, start: o.start + (newIn - o.in) / sp }, d.key);
          } else st.updateClip(o.id, { in: newIn }, d.key);
        } else {
          let newOut = Math.max(Math.min(max, o.out + delta * sp), o.in + MIN_CLIP);
          if (!isMain) {
            const end = Math.min(snap(o.start + (newOut - o.in) / sp, o.id), nextStart);
            newOut = Math.max(Math.min(max, o.in + (end - o.start) * sp), o.in + MIN_CLIP);
          }
          st.updateClip(o.id, { out: newOut }, d.key);
        }
      } else {
        const end0 = clipEnd(o);
        if (d.side === 'in') {
          const start = Math.min(Math.max(snap(o.start + delta, o.id), prevEnd), end0 - MIN_CLIP);
          st.updateClip(o.id, { start, duration: end0 - start }, d.key);
        } else {
          const end = Math.max(Math.min(snap(end0 + delta, o.id), nextStart), o.start + MIN_CLIP);
          st.updateClip(o.id, { duration: end - o.start }, d.key);
        }
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'main-move') {
      if (d.active && dropIndex !== null) st.moveMainClip(d.id, dropIndex);
      else st.seek(xToTime(e.clientX));
    } else if (d?.kind === 'free-move' && !d.active) {
      st.seek(xToTime(e.clientX));
    }
    setDropIndex(null);
    rerender();
  };

  const startScrub = (e: React.PointerEvent) => {
    scrollRef.current!.setPointerCapture(e.pointerId);
    drag.current = { kind: 'scrub' };
    st.seek(xToTime(e.clientX));
  };

  // ——— Glisser depuis la bibliothèque ou le bureau ———
  const dragKind = (types: readonly string[]) =>
    types.includes(mediaKindDragType('audio'))
      ? 'audio'
      : types.includes(mediaKindDragType('video'))
        ? 'video'
        : types.includes(mediaKindDragType('image'))
          ? 'image'
          : types.includes('Files')
            ? 'files'
            : null;

  /** Le clip sous le pointeur (pour y déposer un effet). */
  const clipAt = (clientX: number, clientY: number) => {
    const row = rowAt(clientY);
    const t = xToTime(clientX);
    return row ? clips.find((c) => c.trackId === row.id && c.start <= t && clipEnd(c) > t) ?? null : null;
  };

  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(EFFECT_DRAG_TYPE)) {
      e.preventDefault();
      const c = clipAt(e.clientX, e.clientY);
      const fx = dragging.effect;
      const ok = !!(c && fx && effectApplies(project, media, fx, c));
      e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
      if (c?.id !== fxTarget?.id || ok !== fxTarget?.ok) setFxTarget(c ? { id: c.id, ok } : null);
      return;
    }
    const kind = dragKind(e.dataTransfer.types);
    if (!kind) return;
    e.preventDefault();
    const row = rowAt(e.clientY);
    if (row?.kind === 'overlay' && kind !== 'audio') {
      setDropIndex(null);
      setDropGhost({ trackId: row.id, start: xToTime(e.clientX), dur: 0 });
    } else if (kind === 'audio' || (kind === 'video' && row?.kind === 'audio')) {
      const track = row?.kind === 'audio' ? row : tracks.find((t) => t.kind === 'audio')!;
      setDropIndex(null);
      setDropGhost({ trackId: track.id, start: xToTime(e.clientX), dur: 0 });
    } else {
      setDropGhost(null);
      setDropIndex(mainIndexAt(e.clientX));
    }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const effectId = e.dataTransfer.getData(EFFECT_DRAG_TYPE);
    if (effectId) {
      setFxTarget(null);
      const c = clipAt(e.clientX, e.clientY);
      const fx = dragging.effect;
      dragging.effect = null;
      if (!c || !fx) return;
      const s = useEditor.getState();
      // déposé sur un clip de la sélection : l'effet va sur toute la sélection
      const ids = s.selectedIds.includes(c.id) ? s.selectedIds : [c.id];
      const n = s.applyEffect(effectId, ids);
      if (!n) toast(whyNot(fx));
      else {
        if (!s.selectedIds.includes(c.id)) s.select(c.id);
        toast(`${fx.label} : appliqué${n > 1 ? ` à ${n} clips` : ''}`);
      }
      return;
    }
    const row = rowAt(e.clientY);
    const time = xToTime(e.clientX);
    const idx = mainIndexAt(e.clientX);
    setDropIndex(null);
    setDropGhost(null);
    const place = (mediaId: string) => {
      const m = useEditor.getState().media.find((x) => x.id === mediaId);
      if (!m) return;
      if (row?.kind === 'overlay' && m.kind !== 'audio') st.addMediaClip(m.id, { trackId: row.id, start: time });
      else if (m.kind === 'audio' || (row?.kind === 'audio' && m.hasAudio)) {
        st.addMediaClip(m.id, { trackId: row?.kind === 'audio' ? row.id : undefined, start: time });
      } else st.addMediaClip(m.id, { index: idx });
    };
    const id = e.dataTransfer.getData(MEDIA_DRAG_TYPE);
    if (id) return place(id);
    if (e.dataTransfer.files.length) {
      const before = useEditor.getState().media.length;
      await importFiles(e.dataTransfer.files);
      useEditor
        .getState()
        .media.slice(before)
        .reverse()
        .forEach((m) => place(m.id));
    }
  };

  const syncBeats = async () => {
    setBeatMsg(null);
    try {
      let list = timelineBeats(useEditor.getState().project);
      if (!list.length) {
        const music = clips.find((c): c is MediaClip => c.type === 'media' && tracks.find((t) => t.id === c.trackId)?.kind === 'audio');
        if (!music) return flash('Ajoute d’abord une musique sur une piste audio.');
        setBeatBusy(true);
        await analyzeBeats(music.mediaId);
        list = timelineBeats(useEditor.getState().project);
      }
      const s = useEditor.getState();
      const { project: next, moved } = syncCutsToBeats(s.project, s.media, list);
      if (moved) s.edit(() => next);
      flash(moved ? `${moved} coupe${moved > 1 ? 's' : ''} calée${moved > 1 ? 's' : ''} sur le beat` : 'Les coupes sont déjà sur le beat');
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBeatBusy(false);
    }
  };
  const flash = (msg: string) => {
    setBeatMsg(msg);
    window.setTimeout(() => setBeatMsg((cur) => (cur === msg ? null : cur)), 4000);
  };

  const d0 = drag.current;
  const selectedClip = clips.find((c) => c.id === selected);
  const mainBoundaryX = (i: number) => PAD + (i < main.length ? main[i].start : main.length ? clipEnd(main[main.length - 1]) : 0) * zoom;

  const renderClip = (c: Clip, track: Track, rowH: number) => {
    const m = c.type === 'media' ? media.find((x) => x.id === c.mediaId) : undefined;
    const width = Math.max(2, clipDuration(c) * zoom);
    const moving = d0?.kind === 'main-move' && d0.id === c.id && d0.active;
    const cls = c.type === 'text' ? 'text' : c.type === 'shape' ? 'shape' : track.kind;
    const cat = c.type === 'media' ? categoryOf(project, c.mediaId) : null;
    const clipBeats = c.type === 'media' && track.kind === 'audio' ? beatsOnTimeline(c, project.rushes[c.mediaId]?.beats ?? []) : [];
    const sp = c.type === 'media' ? speedOf(c) : 1;
    return (
      <div
        key={c.id}
        className={`clip ${cls} ${c.id === selected ? 'selected' : selectedIds.includes(c.id) ? 'selected also' : ''} ${moving ? 'moving' : ''} ${c.type === 'media' && m?.kind === 'video' && m.hasAudio && m.peaks && track.kind !== 'audio' ? 'has-wave' : ''} ${c.type === 'media' && c.linkedTo ? 'linked' : ''} ${fxTarget?.id === c.id ? (fxTarget.ok ? 'drop-target' : 'drop-refused') : ''}`}
        style={{
          left: PAD + c.start * zoom,
          width,
          height: rowH - 6,
          transform: moving ? `translateX(${d0.dx}px)` : undefined,
          backgroundImage: (track.kind === 'video' || track.kind === 'overlay') && m?.thumb ? `url(${m.thumb})` : undefined,
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!useEditor.getState().selectedIds.includes(c.id)) st.select(c.id);
          setMenu({ x: e.clientX, y: e.clientY, at: xToTime(e.clientX), clipId: c.id });
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (e.button !== 0) return;
          if (e.shiftKey || e.ctrlKey || e.metaKey) return st.select(c.id, 'toggle');
          scrollRef.current?.setPointerCapture(e.pointerId);
          if (!selectedIds.includes(c.id) || selectedIds.length < 2) st.select(c.id);
          else useEditor.setState({ selectedClipId: c.id });
          drag.current = track.main
            ? { kind: 'main-move', id: c.id, startX: e.clientX, dx: 0, active: false }
            : { kind: 'free-move', id: c.id, startX: e.clientX, origStart: c.start, origTrack: c.trackId, active: false, key: `move:${c.id}:${Date.now()}` };
        }}
      >
        {track.kind === 'audio' && c.type === 'media' && m?.peaks && (
          <Waveform peaks={m.peaks} perSec={m.peaksPerSec} from={c.in} to={c.out} bars={width / 3} />
        )}
        {(track.kind === 'video' || track.kind === 'overlay') && c.type === 'media' && m?.kind === 'video' && m.hasAudio && m.peaks && (
          <div className={`clip-wave ${c.audioDetached ? 'off' : ''}`} title={c.audioDetached ? 'Son détaché sur une piste son' : undefined}>
            {!c.audioDetached && <Waveform peaks={m.peaks} perSec={m.peaksPerSec} from={c.in} to={c.out} bars={width / 3} />}
          </div>
        )}
        {cat && <i className="clip-cat" style={{ background: cat.color }} title={cat.name} />}
        {clipBeats.map((b) => (
          <i key={b} className="clip-beat" style={{ left: (b - c.start) * zoom }} />
        ))}
        {c.type === 'shape' && <i className="clip-swatch" style={{ background: c.color }} />}
        <span className="clip-label">
          {c.type === 'media' && c.linkedTo ? '🔗 ' : ''}
          {c.type === 'text' ? c.text.split('\n')[0] || '(texte vide)' : c.type === 'shape' ? SHAPE_LABELS[c.shape] : m?.name ?? 'média manquant'}
          {c.type === 'media' && c.volume !== 1 && m?.hasAudio ? ` · ${Math.round(c.volume * 100)} %` : ''}
          {sp !== 1 ? ` · ×${sp}` : ''}
        </span>
        {(['in', 'out'] as const).map((side) => (
          <span
            key={side}
            className={`handle ${side}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.button !== 0) return;
              scrollRef.current?.setPointerCapture(e.pointerId);
              st.select(c.id);
              drag.current = { kind: 'trim', id: c.id, side, startX: e.clientX, orig: c, key: `trim:${c.id}:${Date.now()}` };
            }}
          />
        ))}
      </div>
    );
  };

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="tl-toolbar">
        <button className="tool" onClick={() => st.split()} disabled={!clips.length} title="Couper à la tête de lecture (S)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12" /></svg>
          Couper <kbd>S</kbd>
        </button>
        <button
          className="tool"
          onClick={() => (selectedIds.length > 1 ? st.deleteClips(selectedIds) : selectedClip && st.deleteClip(selectedClip.id))}
          disabled={!selectedClip}
          title="Supprimer les clips sélectionnés (Suppr)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
          Supprimer
        </button>
        <button className="tool" onClick={() => st.addText()} title="Ajouter un texte à la tête de lecture (T)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 6V4h14v2M12 4v16M9 20h6" /></svg>
          Texte <kbd>T</kbd>
        </button>
        <select
          className="tool tool-select"
          aria-label="Ajouter une forme, un élément ou un autocollant"
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            if (v.startsWith('emoji:')) {
              st.addText({ text: v.slice(6), style: { size: 0.11, background: null, outline: false, shadow: true, anim: 'pop', animOut: 'pop' } });
            } else if (v === 'progress') {
              // toute la vidéo, en bas
              st.addShape('progress', { start: 0, duration: Math.max(1, projectDuration(useEditor.getState().project)) });
            } else st.addShape(v as ShapeKind);
          }}
        >
          <option value="">Ajouter…</option>
          <optgroup label="Formes">
            {(['rect', 'circle', 'band', 'frame', 'arrow'] as ShapeKind[]).map((k) => (
              <option key={k} value={k}>
                {SHAPE_LABELS[k]}
              </option>
            ))}
          </optgroup>
          <optgroup label="Éléments">
            <option value="progress">Barre de progression</option>
            <option value="countdown">Compte à rebours</option>
            <option value="adjust">Calque d'effets</option>
          </optgroup>
          <optgroup label="Autocollants">
            {STICKERS.map(([emoji, name]) => (
              <option key={emoji} value={`emoji:${emoji}`}>
                {emoji} {name}
              </option>
            ))}
          </optgroup>
        </select>
        <select
          className="tool tool-select"
          aria-label="Ajouter une piste"
          value=""
          onChange={(e) => {
            if (e.target.value) st.addTrack(e.target.value as keyof typeof TRACK_LABELS);
          }}
        >
          <option value="">+ Piste…</option>
          <option value="text">Piste texte</option>
          <option value="overlay">Piste d'incrustation</option>
          <option value="audio">Piste son</option>
        </select>
        <button className="tool" onClick={syncBeats} disabled={beatBusy || main.length === 0} title="Place chaque coupe de la vidéo sur le temps fort de la musique le plus proche">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
          {beatBusy ? 'Analyse…' : 'Caler sur le beat'}
        </button>
        <button className={`tool ${snapping ? 'on' : ''}`} aria-pressed={snapping} onClick={() => st.setSnapping(!snapping)} title="Aimanter les clips entre eux">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 3v8a6 6 0 0012 0V3M6 7h4M14 7h4" /></svg>
          Aimant
        </button>
        <div className="spacer" />
        {beatMsg && (
          <span className="tl-info" role="status">
            {beatMsg}
          </span>
        )}
        {selectedIds.length > 1 && !beatMsg && <span className="tl-info">{selectedIds.length} clips sélectionnés</span>}
        {selectedClip && selectedIds.length < 2 && !beatMsg && (
          <span className="tl-info">
            {formatTime(selectedClip.start)} → {formatTime(clipEnd(selectedClip))} ({clipDuration(selectedClip).toFixed(2)} s)
          </span>
        )}
        <label className="zoom">
          Zoom
          <input type="range" min={8} max={400} value={zoom} onChange={(e) => st.setZoom(Number(e.target.value))} />
        </label>
        <button
          className="tool"
          disabled={!total}
          onClick={() => st.setZoom(((scrollRef.current?.clientWidth ?? 800) - PAD * 2 - 40) / Math.max(total, 1))}
        >
          Tout voir
        </button>
      </div>

      <div className="tl-body">
        <div className="tl-headers" ref={headersRef}>
          <div className="tl-headers-inner" style={{ paddingTop: RULER_H, height: RULER_H + tracksHeight }}>
          {rows.map(({ track, h }, i) => {
            const sameKind = tracks.filter((t) => t.kind === track.kind);
            const canRemove = !track.main && sameKind.length > 1;
            const canUp = tracks[i - 1]?.kind === track.kind;
            const canDown = tracks[i + 1]?.kind === track.kind;
            const count = clips.filter((c) => c.trackId === track.id).length;
            return (
            <div key={track.id} className={`tl-header ${track.kind}`} style={{ height: h }}>
              <span className="dot" />
              {renaming === track.id ? (
                <input
                  className="tl-rename"
                  defaultValue={track.name}
                  autoFocus
                  aria-label="Nom de la piste"
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    st.renameTrack(track.id, e.target.value);
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <span className="tl-header-name" title="Double-clic pour renommer" onDoubleClick={() => setRenaming(track.id)}>
                  {track.name}
                </span>
              )}
              {!track.main && (
                <span className="tl-track-tools">
                  <button aria-label={`Monter ${track.name}`} title="Monter la piste" disabled={!canUp} onClick={() => st.moveTrack(track.id, -1)}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
                  </button>
                  <button aria-label={`Descendre ${track.name}`} title="Descendre la piste" disabled={!canDown} onClick={() => st.moveTrack(track.id, 1)}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                  <button
                    aria-label={`Supprimer ${track.name}`}
                    title={canRemove ? 'Supprimer la piste' : `Il faut garder au moins une piste ${TRACK_LABELS[track.kind as keyof typeof TRACK_LABELS].toLowerCase()}`}
                    disabled={!canRemove}
                    onClick={() => {
                      if (count && !window.confirm(`Supprimer « ${track.name} » et ${count > 1 ? `ses ${count} clips` : 'son clip'} ? (Ctrl+Z pour annuler)`)) return;
                      st.removeTrack(track.id);
                    }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                </span>
              )}
              <button
                className={`mute ${track.muted ? 'on' : ''}`}
                aria-pressed={track.muted}
                aria-label={track.kind === 'text' || track.kind === 'overlay' ? `Masquer ${track.name}` : `Couper le son de ${track.name}`}
                title={track.kind === 'text' || track.kind === 'overlay' ? 'Masquer la piste' : 'Couper le son'}
                onClick={() => st.setTrackMuted(track.id, !track.muted)}
              >
                {track.kind === 'text' || track.kind === 'overlay' ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">{track.muted ? <path d="M3 3l18 18M10.6 6.1A10 10 0 0122 12a17 17 0 01-2.6 3.4M6.6 6.6A17 17 0 002 12s4 7 10 7a9.5 9.5 0 004.4-1.1" /> : <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>}</svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4z" />{track.muted ? <path d="M22 9l-6 6M16 9l6 6" /> : <path d="M15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14" />}</svg>
                )}
              </button>
            </div>
            );
          })}
          </div>
        </div>

        <div
          className="tl-scroll"
          ref={scrollRef}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDragOver={onDragOver}
          onDragLeave={() => {
            setDropIndex(null);
            setDropGhost(null);
            setFxTarget(null);
          }}
          onDrop={onDrop}
          onScroll={(e) => {
            if (headersRef.current) headersRef.current.scrollTop = e.currentTarget.scrollTop;
          }}
          onWheel={(e) => {
            if (e.ctrlKey) {
              e.preventDefault();
              st.setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
            }
          }}
        >
          <div className="tl-content" style={{ width: contentWidth, height: RULER_H + tracksHeight }}>
            <div className="tl-ruler" style={{ height: RULER_H }} onPointerDown={startScrub}>
              {ticks.map((t) => (
                <div key={t} className="tick" style={{ left: PAD + t * zoom }}>
                  {formatTime(t, tickStep < 1)}
                </div>
              ))}
            </div>

            <div className="tl-tracks" ref={tracksRef}>
              {rows.map(({ track, top, h }) => (
                <div
                  key={track.id}
                  className={`tl-row ${track.kind} ${track.muted ? 'muted' : ''}`}
                  style={{ top, height: h }}
                  onPointerDown={(e) => {
                    if (e.target === e.currentTarget && e.button === 0) {
                      st.select(null);
                      startScrub(e);
                    }
                  }}
                  onContextMenu={(e) => {
                    if (e.target !== e.currentTarget) return;
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, at: xToTime(e.clientX), clipId: null });
                  }}
                >
                  {track.main && main.length === 0 && <div className="tl-empty">Glisse une vidéo ici</div>}
                  {clips.filter((c) => c.trackId === track.id).map((c) => renderClip(c, track, h))}
                  {track.main &&
                    main.slice(1).map((c, k) => {
                      const prev = main[k];
                      const td = transitionDuration(prev, c);
                      return (
                        <button
                          key={`tr-${c.id}`}
                          className={`transition-dot ${c.transition ? 'on' : ''} ${c.id === selected ? 'sel' : ''}`}
                          style={{ left: PAD + (c.start + td / 2) * zoom - 9 }}
                          title={c.transition ? 'Modifier la transition' : 'Ajouter une transition'}
                          aria-label={c.transition ? 'Modifier la transition' : 'Ajouter une transition'}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => {
                            if (!c.transition) st.updateClip(c.id, { transition: { kind: 'dissolve', duration: 0.5 } } as Partial<MediaClip>);
                            st.select(c.id);
                          }}
                        />
                      );
                    })}
                  {dropGhost?.trackId === track.id && <div className="drop-marker" style={{ left: PAD + dropGhost.start * zoom - 2 }} />}
                  {track.main && dropIndex !== null && <div className="drop-marker" style={{ left: mainBoundaryX(dropIndex) - 2 }} />}
                </div>
              ))}
            </div>

            <div className="playhead" style={{ left: PAD + playhead * zoom }}>
              <span
                className="playhead-knob"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  startScrub(e);
                }}
              />
            </div>
          </div>
        </div>
      </div>
      {menu && <ClipMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}

/** Menu du clic droit sur un clip ou sur une piste vide. */
function ClipMenu({ menu, onClose }: { menu: { x: number; y: number; at: number; clipId: string | null }; onClose: () => void }) {
  const s = useEditor.getState();
  const clip = s.project.clips.find((c) => c.id === menu.clipId);
  const m = clip?.type === 'media' ? s.media.find((x) => x.id === clip.mediaId) : undefined;
  const n = s.selectedIds.length;
  const plural = n > 1 ? `les ${n} clips` : 'le clip';
  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };
  type Item = { label: string; keys?: string; fn: () => void; danger?: boolean; off?: boolean } | 'sep';
  const items: Item[] = clip
    ? [
        { label: `Copier ${plural}`, keys: 'Ctrl+C', fn: () => s.copySelection() && toast(n > 1 ? `${n} clips copiés` : 'Clip copié') },
        { label: `Couper ${plural}`, keys: 'Ctrl+X', fn: () => s.cutSelection() },
        { label: 'Dupliquer', keys: 'Ctrl+D', fn: () => s.duplicateSelection() },
        { label: 'Coller à la tête de lecture', keys: 'Ctrl+V', fn: () => s.paste(), off: !s.clipboard },
        'sep',
        { label: 'Copier les effets', keys: 'Ctrl+Alt+C', fn: () => s.copyLook() && toast('Effets copiés'), off: n > 1 },
        {
          label: n > 1 ? `Coller les effets sur ${n} clips` : 'Coller les effets',
          keys: 'Ctrl+Alt+V',
          fn: () => {
            const k = s.pasteLook();
            toast(k ? `Effets collés sur ${k} clip${k > 1 ? 's' : ''}` : 'Ces effets ne vont pas sur ce genre de clip');
          },
          off: !s.look,
        },
        ...(clip.type === 'media' && m?.kind === 'video' && m.hasAudio && n < 2
          ? [
              clip.audioDetached
                ? { label: 'Rattacher le son', fn: () => s.reattachAudio(clip.id) }
                : { label: 'Détacher le son', fn: () => s.detachAudio(clip.id) },
            ]
          : []),
        ...(clip.type === 'media' && clip.linkedTo ? [{ label: 'Remettre le son dans la vidéo', fn: () => s.reattachAudio(clip.id) }] : []),
        { label: 'Couper ici', keys: 'S', fn: () => s.split(clip.id, menu.at), off: n > 1 },
        'sep',
        { label: `Supprimer ${plural}`, keys: 'Suppr', danger: true, fn: () => (n > 1 ? s.deleteClips(s.selectedIds) : s.deleteClip(clip.id)) },
      ]
    : [
        { label: 'Coller ici', keys: 'Ctrl+V', fn: () => s.paste(menu.at), off: !s.clipboard },
        { label: 'Tout sélectionner', keys: 'Ctrl+A', fn: () => s.selectAll(), off: !s.project.clips.length },
      ];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const W = 250;
  const H = items.length * 30;
  return (
    <div className="ctx-backdrop" onPointerDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div
        className="ctx-menu"
        role="menu"
        style={{ left: Math.min(menu.x, window.innerWidth - W - 8), top: Math.min(menu.y, window.innerHeight - H - 8), width: W }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {items.map((it, i) =>
          it === 'sep' ? (
            <hr key={i} />
          ) : (
            <button key={i} role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.off} onClick={run(it.fn)} autoFocus={i === 0}>
              <span>{it.label}</span>
              {it.keys && <kbd>{it.keys}</kbd>}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
