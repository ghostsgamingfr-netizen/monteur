import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store';
import { analyzeBeats, analyzeSpeech, beatJobKey, speechJobKey, useJobs } from '../jobs';
import { MediaItem, emptyRush, formatTime, mainTrack } from '../types';
import { Waveform } from './Waveform';

/**
 * Visionneuse d'un rush : lecture, points d'entrée/sortie (touches I et O),
 * catégorie, étoiles, note, analyse du tempo et de la parole.
 */
export function RushInspector({ m }: { m: MediaItem }) {
  const rush = useEditor((s) => s.project.rushes[m.id]) ?? emptyRush();
  const categories = useEditor((s) => s.project.categories);
  const st = useEditor.getState();
  const beatJob = useJobs((s) => s.jobs[beatJobKey(m.id)]);
  const speechJob = useJobs((s) => s.jobs[speechJobKey(m.id)]);
  const el = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isImage = m.kind === 'image';
  const dur = isImage ? 0 : m.duration;
  const markIn = rush.markIn ?? 0;
  const markOut = rush.markOut ?? dur;

  useEffect(() => {
    setTime(rush.markIn ?? 0);
    setPlaying(false);
    setError(null);
    if (el.current) el.current.currentTime = rush.markIn ?? 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id]);

  // suivi de la lecture (et arrêt au point de sortie)
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = el.current;
      if (!v) return;
      setTime(v.currentTime);
      if (rush.markOut !== null && v.currentTime >= rush.markOut) {
        v.pause();
        v.currentTime = rush.markOut;
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const timer = setInterval(tick, 100); // si l'onglet est en arrière-plan
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, [playing, rush.markOut]);

  const seek = (t: number) => {
    const v = el.current;
    const x = Math.max(0, Math.min(dur, t));
    if (v) v.currentTime = x;
    setTime(x);
  };

  const toggle = () => {
    const v = el.current;
    if (!v) return;
    if (v.paused) {
      if (rush.markOut !== null && v.currentTime >= rush.markOut - 0.05) v.currentTime = markIn;
      v.play().then(() => setPlaying(true)).catch(() => {});
      useEditor.getState().setPlaying(false);
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  const setIn = () => {
    const t = el.current?.currentTime ?? time;
    st.updateRush(m.id, { markIn: t, markOut: rush.markOut !== null && rush.markOut <= t + 0.1 ? null : rush.markOut });
  };
  const setOut = () => {
    const t = el.current?.currentTime ?? time;
    st.updateRush(m.id, { markOut: t, markIn: rush.markIn !== null && rush.markIn >= t - 0.1 ? null : rush.markIn });
  };

  // raccourcis de la visionneuse : I, O, Espace, flèches
  const keys = useRef({ toggle, setIn, setOut, seek, time });
  keys.current = { toggle, setIn, setOut, seek, time };
  useEffect(() => {
    if (isImage) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea, dialog') || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      const K = keys.current;
      if (k === 'i') K.setIn();
      else if (k === 'o') K.setOut();
      else if (e.key === ' ') K.toggle();
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') K.seek(K.time + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30));
      else return;
      e.preventDefault();
      e.stopImmediatePropagation(); // la timeline ne réagit pas pendant qu'on visionne un rush
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isImage, m.id]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const pct = (t: number) => `${(dur ? t / dur : 0) * 100}%`;
  const main = mainTrack(useEditor.getState().project).id;

  return (
    <>
      <div className="insp-meta">
        {m.name}
        <span>{isImage ? `${m.width}×${m.height}` : formatTime(m.duration)}</span>
      </div>

      <div className={`viewer ${m.kind}`}>
        {m.kind === 'video' && <video ref={el} src={m.url} playsInline preload="auto" onClick={toggle} onPause={() => setPlaying(false)} onLoadedData={() => seek(time)} />}
        {m.kind === 'audio' && (
          <>
            <audio ref={el} src={m.url} preload="auto" onPause={() => setPlaying(false)} />
            {m.peaks && <Waveform peaks={m.peaks} perSec={m.peaksPerSec} from={0} to={m.duration} bars={90} />}
          </>
        )}
        {isImage && <img src={m.url} alt={m.name} />}
      </div>

      {!isImage && (
        <>
          <div className="viewer-bar">
            <button className="round small" aria-label={playing ? 'Pause' : 'Lecture du rush'} onClick={toggle}>
              {playing ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
              )}
            </button>
            <div className="scrub">
              <div className="scrub-range" style={{ left: pct(markIn), width: `calc(${pct(markOut)} - ${pct(markIn)})` }} />
              {rush.beats?.map((b) => (
                <i key={b} className="scrub-beat" style={{ left: pct(b) }} />
              ))}
              <input type="range" aria-label="Position dans le rush" min={0} max={dur} step={0.01} value={time} onChange={(e) => seek(Number(e.target.value))} />
            </div>
            <span className="timecode small">{formatTime(time)}</span>
          </div>
          <div className="insp-row">
            <button className="chip grow" onClick={setIn} title="Point d'entrée à la position actuelle (I)">
              Entrée <kbd>I</kbd>
            </button>
            <button className="chip grow" onClick={setOut} title="Point de sortie à la position actuelle (O)">
              Sortie <kbd>O</kbd>
            </button>
            <button className="chip" onClick={() => st.updateRush(m.id, { markIn: null, markOut: null })} disabled={rush.markIn === null && rush.markOut === null} title="Reprendre le rush entier">
              Effacer
            </button>
          </div>
          <p className="muted small selection-info">
            {rush.markIn === null && rush.markOut === null ? 'Rush entier' : `Sélection : ${formatTime(markIn)} → ${formatTime(markOut)} (${(markOut - markIn).toFixed(2)} s)`}
            {' · '}Espace pour lire, ← → pour avancer image par image
          </p>
        </>
      )}

      <div className="insp-row">
        {m.kind === 'audio' ? (
          <button className="btn primary grow small-btn" onClick={() => st.addMediaClip(m.id)}>
            Ajouter à la timeline
          </button>
        ) : (
          <>
            <button className="btn primary grow small-btn" onClick={() => st.addMediaClip(m.id, { trackId: main })}>
              Ajouter à la timeline
            </button>
            <button className="btn ghost small-btn" onClick={() => st.addMediaClip(m.id, { trackId: 'o1' })} title="Par-dessus la vidéo principale (logo, image dans l'image…)">
              En incrustation
            </button>
          </>
        )}
      </div>

      <div className="insp-sep" />
      <div className="insp-field">
        <span className="insp-label">Catégorie</span>
        <div className="cat-pick">
          {categories.map((c) => (
            <button
              key={c.id}
              className={`cat-chip ${rush.category === c.id ? 'on' : ''}`}
              aria-pressed={rush.category === c.id}
              onClick={() => st.updateRush(m.id, { category: rush.category === c.id ? null : c.id })}
            >
              <i style={{ background: c.color }} />
              {c.name}
            </button>
          ))}
        </div>
      </div>
      <div className="insp-field">
        <span className="insp-label">Note</span>
        <div className="stars" role="group" aria-label="Note du rush">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} className={n <= rush.stars ? 'on' : ''} aria-label={`${n} étoile${n > 1 ? 's' : ''}`} onClick={() => st.updateRush(m.id, { stars: rush.stars === n ? 0 : n })}>
              ★
            </button>
          ))}
        </div>
      </div>
      <label className="insp-field">
        <span className="insp-label">Commentaire</span>
        <textarea rows={2} placeholder="Ex. : meilleure prise, bon sourire à 0:04" value={rush.note} onChange={(e) => st.updateRush(m.id, { note: e.target.value }, `note:${m.id}`)} />
      </label>

      {m.hasAudio && (
        <>
          <div className="insp-sep" />
          <div className="insp-field">
            <span className="insp-label">Analyse</span>
            <div className="insp-row">
              <button className="chip grow" disabled={!!beatJob} onClick={() => run(() => analyzeBeats(m.id))}>
                {beatJob ? 'Analyse…' : rush.bpm ? `Tempo : ${rush.bpm} BPM` : 'Détecter le tempo'}
              </button>
              <button className="chip grow" disabled={!!speechJob} onClick={() => run(() => analyzeSpeech(m.id))}>
                {speechJob ? 'Transcription…' : rush.transcript ? 'Retranscrire' : 'Transcrire la parole'}
              </button>
            </div>
            {rush.beats && !beatJob && <p className="muted small">{rush.beats.length} temps forts trouvés : les coupes peuvent s'y caler (bouton « Beat » de la timeline).</p>}
            {speechJob && (
              <div className="progress-box">
                <div className="progress-head small">
                  <span>{speechJob.label}</span>
                  <span>{speechJob.ratio !== null ? `${Math.round(speechJob.ratio * 100)} %` : ''}</span>
                </div>
                <div className="progress">
                  <div style={{ width: `${(speechJob.ratio ?? 0.05) * 100}%` }} />
                </div>
              </div>
            )}
            {error && <div className="errors">{error}</div>}
          </div>
          {rush.transcript && (
            <div className="transcript" aria-label="Transcription">
              {rush.transcript.length === 0 && <p className="muted small">Aucune parole détectée.</p>}
              {rush.transcript.map((s, i) => (
                <button key={i} onClick={() => seek(s.start)} className={time >= s.start && time < s.end ? 'on' : ''}>
                  <span>{formatTime(s.start, false)}</span>
                  {s.text}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
