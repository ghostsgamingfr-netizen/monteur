import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../store';
import { resolveOverlap } from '../types';
import { importMediaFile } from '../media';
import { SOUNDS, SoundDef, renderSound } from '../sounds';
import { setPreviewMuted } from '../playback';
import { toast } from '../toast';

function setCategory(mediaId: string, cat: string) {
  const st = useEditor.getState();
  if (st.project.categories.some((c) => c.id === cat)) st.updateRush(mediaId, { category: cat });
}

/** Met un son sur la timeline à l'instant donné, sur une piste son libre (créée si besoin). */
export function placeAudio(mediaId: string, start: number, preferVoice = false) {
  const st = useEditor.getState();
  const m = st.media.find((x) => x.id === mediaId);
  if (!m) return;
  const tracks = st.project.tracks.filter((t) => t.kind === 'audio');
  const ordered = preferVoice ? [...tracks].sort((a, b) => Number(/voix/i.test(b.name)) - Number(/voix/i.test(a.name))) : [...tracks].reverse();
  let track = ordered.find((t) => resolveOverlap(st.project, '', t.id, start, m.duration) === start);
  if (!track) {
    const id = st.addTrack('audio');
    track = useEditor.getState().project.tracks.find((t) => t.id === id);
  }
  if (track) useEditor.getState().addMediaClip(mediaId, { trackId: track.id, start });
}

/** Onglet « Sons » : bruitages et ambiances fabriqués dans le navigateur, et voix off au micro. */
export function SoundsPanel() {
  const [busy, setBusy] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const files = useRef(new Map<string, File>());

  const fileFor = async (s: SoundDef) => {
    let f = files.current.get(s.id);
    if (!f) {
      f = await renderSound(s);
      files.current.set(s.id, f);
    }
    return f;
  };

  const listen = async (s: SoundDef) => {
    const f = await fileFor(s);
    audioRef.current?.pause();
    const a = new Audio(URL.createObjectURL(f));
    audioRef.current = a;
    a.onended = () => URL.revokeObjectURL(a.src);
    void a.play();
  };

  const add = async (s: SoundDef) => {
    setBusy(s.id);
    try {
      const st = useEditor.getState();
      // le même bruitage n'est importé qu'une fois dans les rushes
      let m = st.media.find((x) => x.name === `${s.label}.wav` && x.kind === 'audio');
      if (!m) {
        m = await importMediaFile(await fileFor(s));
        st.addMedia(m);
        if (s.group === 'ambiance') setCategory(m.id, 'music');
      }
      placeAudio(m.id, useEditor.getState().playhead);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const group = (g: SoundDef['group'], title: string) => (
    <div className="fx-group">
      <h3>{title}</h3>
      <ul className="sound-list">
        {SOUNDS.filter((s) => s.group === g).map((s) => (
          <li key={s.id}>
            <button className="sound-play" onClick={() => void listen(s)} aria-label={`Écouter ${s.label}`} title="Écouter">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
            </button>
            <span className="grow">{s.label}</span>
            <span className="muted small">{s.duration < 1 ? `${Math.round(s.duration * 1000)} ms` : `${s.duration} s`}</span>
            <button className="btn ghost small-btn" disabled={busy === s.id} onClick={() => void add(s)} title="Ajouter à la tête de lecture">
              + Ajouter
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="sounds-panel">
      <VoiceOver />
      {group('fx', 'Bruitages')}
      {group('ambiance', 'Ambiances (20 s)')}
      <p className="muted small">Ces sons sont fabriqués dans ton navigateur : libres de droits, rien n'est téléchargé.</p>
    </div>
  );
}

// ——— Voix off ———

type Rec = { kind: 'idle' } | { kind: 'count'; n: number } | { kind: 'rec'; since: number };

function VoiceOver() {
  const [rec, setRec] = useState<Rec>({ kind: 'idle' });
  const [mute, setMute] = useState(true);
  const [level, setLevel] = useState(0);
  const [, tick] = useState(0);
  const session = useRef<{ stream: MediaStream; recorder: MediaRecorder | null; start: number; chunks: Blob[]; stop: () => void } | null>(null);

  useEffect(() => () => session.current?.stop(), []);
  useEffect(() => {
    if (rec.kind !== 'rec') return;
    const id = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [rec.kind]);

  const begin = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      toast("Micro inaccessible : autorise-le dans la barre d'adresse du navigateur.");
      return;
    }
    // niveau du micro
    const ac = new AudioContext();
    const an = ac.createAnalyser();
    an.fftSize = 512;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(512);
    let raf = 0;
    const meter = () => {
      an.getFloatTimeDomainData(buf);
      let m = 0;
      for (const v of buf) m = Math.max(m, Math.abs(v));
      setLevel(m);
      raf = requestAnimationFrame(meter);
    };
    meter();
    const s = {
      stream,
      recorder: null as MediaRecorder | null,
      start: useEditor.getState().playhead,
      chunks: [] as Blob[],
      stop: () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        void ac.close();
        setPreviewMuted(false);
      },
    };
    session.current = s;
    for (let n = 3; n > 0; n--) {
      setRec({ kind: 'count', n });
      await new Promise((r) => setTimeout(r, 1000));
      if (session.current !== s) return; // annulé
    }
    const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    s.recorder = r;
    r.ondataavailable = (e) => e.data.size && s.chunks.push(e.data);
    r.onstop = () => void finish(s);
    s.start = useEditor.getState().playhead;
    setPreviewMuted(mute);
    r.start(250);
    useEditor.getState().setPlaying(true);
    setRec({ kind: 'rec', since: performance.now() });
  };

  const end = () => {
    const s = session.current;
    if (!s) return;
    useEditor.getState().setPlaying(false);
    if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
    else {
      s.stop();
      session.current = null;
    }
    setRec({ kind: 'idle' });
  };

  const finish = async (s: NonNullable<typeof session.current>) => {
    s.stop();
    session.current = null;
    const type = s.recorder?.mimeType || 'audio/webm';
    const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
    const n = useEditor.getState().media.filter((m) => m.name.startsWith('Voix off')).length + 1;
    const file = new File(s.chunks, `Voix off ${n}.${ext}`, { type });
    try {
      const m = await importMediaFile(file);
      const st = useEditor.getState();
      st.addMedia(m);
      setCategory(m.id, 'voice');
      placeAudio(m.id, s.start, true);
      toast(`Voix off ajoutée (${m.duration.toFixed(1)} s).`);
    } catch (e) {
      toast(`Enregistrement illisible : ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const elapsed = rec.kind === 'rec' ? (performance.now() - rec.since) / 1000 : 0;
  return (
    <div className="fx-group voiceover">
      <h3>Voix off</h3>
      {rec.kind === 'idle' ? (
        <>
          <button className="btn primary small-btn rec-btn" onClick={() => void begin()}>
            <i className="rec-dot" /> Enregistrer au micro
          </button>
          <label className="check-row small">
            <input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} />
            <span>Couper le son du montage pendant l'enregistrement</span>
          </label>
          <p className="muted small">La vidéo défile depuis la tête de lecture pendant que tu parles. La voix est posée au bon endroit sur une piste son.</p>
        </>
      ) : (
        <>
          <div className="rec-status" role="status">
            {rec.kind === 'count' ? (
              <b className="rec-count">{rec.n}</b>
            ) : (
              <>
                <i className="rec-dot live" /> Enregistrement… {elapsed.toFixed(0)} s
              </>
            )}
          </div>
          <div className="mic-level" aria-hidden="true">
            <b style={{ width: `${Math.min(100, Math.max(0, 1 + Math.log10(Math.max(level, 1e-4)) / 2.5) * 100)}%` }} />
          </div>
          <button className="btn ghost small-btn" onClick={end}>
            {rec.kind === 'count' ? 'Annuler' : 'Arrêter'}
          </button>
        </>
      )}
    </div>
  );
}
