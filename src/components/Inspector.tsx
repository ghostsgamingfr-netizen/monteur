import { useState } from 'react';
import { useEditor } from '../store';
import { toast } from '../toast';
import { analyzeSpeech, speechJobKey, useJobs } from '../jobs';
import { subtitlesForClip } from '../edits';
import { transformOf } from '../render';
import {
  DEFAULT_FRAME,
  BLEND_LABELS,
  BlendMode,
  DEFAULT_FX,
  MASK_LABELS,
  MaskShape,
  FILTER_LABELS,
  FilterKind,
  Frame,
  MAX_GAIN,
  MediaClip,
  SHAPE_LABELS,
  ShapeClip,
  TEXT_PRESETS,
  TRANSITION_LABELS,
  TextAnim,
  TextAnimOut,
  TextClip,
  TextFont,
  TextStyle,
  Transform,
  TransitionKind,
  VideoFx,
  clipDuration,
  mainClips,
  speedOf,
} from '../types';
import { RushInspector } from './RushInspector';
import { GradeControls } from './GradePanel';
import { ClaudePanel } from '../claude/ClaudePanel';

const FONTS: TextFont[] = ['Space Grotesk', 'Inter', 'Anton', 'Playfair Display', 'Permanent Marker'];
const ANIMS: Record<TextAnim, string> = {
  none: 'Aucune',
  pop: 'Pop',
  fade: 'Fondu',
  slide: 'Montée',
  zoom: 'Zoom arrière',
  typewriter: 'Machine à écrire',
  words: 'Mot par mot',
  karaoke: 'Karaoké (mot en couleur)',
};
const ANIMS_OUT: Record<TextAnimOut, string> = { none: 'Aucune', fade: 'Fondu', pop: 'Rétrécit', slide: 'Monte' };
const COLORS = ['#ffffff', '#ffd23f', '#ff8a3d', '#ff5c8a', '#7fd49b', '#9cc8ff', '#111111'];
const BACKGROUNDS: (string | null)[] = [null, '#000000cc', '#ffffff', '#ff8a3d', '#ffd23f', '#5b3df5'];
const GLOWS: (string | null)[] = [null, '#ff3df2', '#3dd6ff', '#7dff6b', '#ffd23f', '#ffffff'];
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const FRAME_PRESETS: Record<string, { label: string; frame: Frame }> = {
  none: { label: 'Aucun', frame: { border: 0, color: '#ffffff', radius: 0, shadow: false } },
  thin: { label: 'Fin', frame: { border: 0.004, color: '#ffffff', radius: 0.012, shadow: true } },
  polaroid: { label: 'Polaroïd', frame: { border: 0.018, color: '#f6f3ea', radius: 0.002, shadow: true } },
  round: { label: 'Arrondi', frame: { border: 0, color: '#ffffff', radius: 0.04, shadow: true } },
  neon: { label: 'Néon', frame: { border: 0.006, color: '#ff3df2', radius: 0.02, shadow: true } },
};

function Slider(props: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <label className="insp-field">
      <span className="insp-label">
        {props.label}
        <span className="insp-value">{props.format(props.value)}</span>
      </span>
      <input type="range" min={props.min} max={props.max} step={props.step} value={props.value} onChange={(e) => props.onChange(Number(e.target.value))} />
    </label>
  );
}

function Swatches(props: { label: string; values: (string | null)[]; value: string | null; onChange: (v: string | null) => void; custom?: boolean }) {
  return (
    <div className="insp-field">
      <span className="insp-label">{props.label}</span>
      <div className="swatches">
        {props.values.map((v) => (
          <button
            key={v ?? 'none'}
            className={`swatch ${props.value === v ? 'on' : ''} ${v ? '' : 'none'}`}
            style={{ background: v ?? undefined }}
            aria-label={v ? `${props.label} ${v}` : `${props.label} : aucun`}
            onClick={() => props.onChange(v)}
          />
        ))}
        {props.custom !== false && <input type="color" aria-label={`${props.label} : autre couleur`} value={(props.value ?? '#ffffff').slice(0, 7)} onChange={(e) => props.onChange(e.target.value)} />}
      </div>
    </div>
  );
}

/** Section repliable, pour ne pas noyer le panneau. */
function Section({ title, children, open = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details className="insp-section" open={open}>
      <summary>{title}</summary>
      <div className="insp-section-body">{children}</div>
    </details>
  );
}

const pct = (v: number) => `${Math.round(v * 100)} %`;
const deg = (v: number) => `${Math.round(v)}°`;
const sec = (v: number) => `${v.toFixed(2)} s`;

// ——— Texte ———

function TextInspector({ c }: { c: TextClip }) {
  const { updateClip } = useEditor.getState();
  const setStyle = (patch: Partial<TextStyle>, key: string) => updateClip(c.id, { style: { ...c.style, ...patch } }, `${key}:${c.id}`);
  const s = c.style;
  return (
    <>
      <label className="insp-field">
        <span className="insp-label">Texte</span>
        <textarea rows={3} value={c.text} onChange={(e) => updateClip(c.id, { text: e.target.value }, `text:${c.id}`)} />
      </label>
      <div className="insp-field">
        <span className="insp-label">Style prêt à l'emploi</span>
        <div className="preset-grid">
          {Object.entries(TEXT_PRESETS).map(([k, p]) => (
            <button key={k} className="chip" onClick={() => updateClip(c.id, { style: { ...s, ...p.style, x: s.x, y: p.style.y ?? s.y } })}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="insp-row">
        <label className="insp-field grow">
          <span className="insp-label">Police</span>
          <select value={s.font} onChange={(e) => setStyle({ font: e.target.value as TextFont }, 'font')}>
            {FONTS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
        <button className={`chip ${s.weight === 700 ? 'on' : ''}`} aria-pressed={s.weight === 700} onClick={() => setStyle({ weight: s.weight === 700 ? 400 : 700 }, 'weight')} title="Gras">
          <b>G</b>
        </button>
        <button className={`chip ${s.uppercase ? 'on' : ''}`} aria-pressed={s.uppercase} onClick={() => setStyle({ uppercase: !s.uppercase }, 'upper')} title="Majuscules">
          AA
        </button>
      </div>
      <Slider label="Taille" value={s.size} min={0.02} max={0.15} step={0.002} format={(v) => `${Math.round(v * 1000)}`} onChange={(v) => setStyle({ size: v }, 'size')} />
      <Swatches label="Couleur" values={COLORS} value={s.color} onChange={(v) => setStyle({ color: v ?? '#ffffff' }, 'color')} />
      <Swatches label="Fond" values={BACKGROUNDS} value={s.background} onChange={(v) => setStyle({ background: v }, 'bg')} custom={false} />

      <Section title="Effets du texte">
        <div className="insp-row">
          <button className={`chip grow ${s.outline ? 'on' : ''}`} aria-pressed={s.outline} onClick={() => setStyle({ outline: !s.outline }, 'outline')}>
            Contour
          </button>
          <button className={`chip grow ${s.shadow ? 'on' : ''}`} aria-pressed={s.shadow} onClick={() => setStyle({ shadow: !s.shadow }, 'shadow')}>
            Ombre
          </button>
        </div>
        {s.outline && (
          <>
            <Swatches label="Couleur du contour" values={['#000000', '#ffffff', '#ff3df2', '#5b3df5', '#ff8a3d']} value={s.outlineColor} onChange={(v) => setStyle({ outlineColor: v ?? '#000000' }, 'ocolor')} />
            <Slider label="Épaisseur du contour" value={s.outlineWidth} min={0.02} max={0.35} step={0.01} format={(v) => `${Math.round(v * 100)}`} onChange={(v) => setStyle({ outlineWidth: v }, 'owidth')} />
          </>
        )}
        <Swatches label="Lueur (néon)" values={GLOWS} value={s.glow} onChange={(v) => setStyle({ glow: v }, 'glow')} />
        <Slider label="Espacement des lettres" value={s.letterSpacing} min={0} max={0.5} step={0.01} format={(v) => `${Math.round(v * 100)}`} onChange={(v) => setStyle({ letterSpacing: v }, 'spacing')} />
        <Slider label="Inclinaison" value={s.rotation} min={-30} max={30} step={1} format={deg} onChange={(v) => setStyle({ rotation: v }, 'rot')} />
      </Section>

      <div className="insp-field">
        <span className="insp-label">Position (ou glisse le texte dans l'aperçu)</span>
        <div className="insp-row">
          {[
            ['Haut', 0.18],
            ['Milieu', 0.5],
            ['Bas', 0.78],
          ].map(([label, y]) => (
            <button key={label} className="chip grow" onClick={() => setStyle({ x: 0.5, y: y as number }, 'pos')}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="insp-row">
        <label className="insp-field grow">
          <span className="insp-label">Entrée</span>
          <select value={s.anim} onChange={(e) => setStyle({ anim: e.target.value as TextAnim }, 'anim')}>
            {Object.entries(ANIMS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="insp-field grow">
          <span className="insp-label">Sortie</span>
          <select value={s.animOut} onChange={(e) => setStyle({ animOut: e.target.value as TextAnimOut }, 'animout')}>
            {Object.entries(ANIMS_OUT).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      {s.anim === 'karaoke' && <Swatches label="Couleur du mot en cours" values={['#ffd23f', '#ff8a3d', '#7fd49b', '#ff5c8a', '#9cc8ff']} value={s.highlight} onChange={(v) => setStyle({ highlight: v ?? '#ffd23f' }, 'hl')} />}
      <Slider label="Durée" value={c.duration} min={0.3} max={15} step={0.1} format={(v) => `${v.toFixed(1)} s`} onChange={(v) => updateClip(c.id, { duration: v }, `dur:${c.id}`)} />
    </>
  );
}

// ——— Image / vidéo ———

function VisualSections({ c, overlay }: { c: MediaClip; overlay: boolean }) {
  const { updateClip } = useEditor.getState();
  const tr = transformOf(c, overlay);
  const fx: VideoFx = { ...DEFAULT_FX, ...c.fx };
  const fr: Frame = { ...DEFAULT_FRAME, ...c.frame };
  const setTr = (patch: Partial<Transform>, key: string) => updateClip(c.id, { transform: { ...tr, ...patch } }, `${key}:${c.id}`);
  const setFx = (patch: Partial<VideoFx>, key: string) => updateClip(c.id, { fx: { ...fx, ...patch } }, `${key}:${c.id}`);
  const setFr = (patch: Partial<Frame>, key: string) => updateClip(c.id, { frame: { ...fr, ...patch } }, `${key}:${c.id}`);
  return (
    <>
      <Section title="Cadrage et position" open={overlay}>
        <div className="segmented full" role="group" aria-label="Remplissage">
          <button className={tr.fit === 'contain' ? 'on' : ''} aria-pressed={tr.fit === 'contain'} onClick={() => setTr({ fit: 'contain' }, 'fit')}>
            Image entière
          </button>
          <button className={tr.fit === 'cover' ? 'on' : ''} aria-pressed={tr.fit === 'cover'} onClick={() => setTr({ fit: 'cover' }, 'fit')}>
            Remplir le cadre
          </button>
        </div>
        <Slider label={overlay ? 'Taille' : 'Zoom'} value={tr.scale} min={overlay ? 0.05 : 0.5} max={overlay ? 1.5 : 3} step={0.01} format={pct} onChange={(v) => setTr({ scale: v }, 'scale')} />
        <Slider label="Horizontal" value={tr.x} min={0} max={1} step={0.005} format={pct} onChange={(v) => setTr({ x: v }, 'x')} />
        <Slider label="Vertical" value={tr.y} min={0} max={1} step={0.005} format={pct} onChange={(v) => setTr({ y: v }, 'y')} />
        <Slider label="Rotation" value={tr.rotation} min={-180} max={180} step={1} format={deg} onChange={(v) => setTr({ rotation: v }, 'rot')} />
        <Slider label="Opacité" value={tr.opacity} min={0} max={1} step={0.01} format={pct} onChange={(v) => setTr({ opacity: v }, 'op')} />
        {!overlay && (
          <button
            className={`chip ${c.backdrop === 'blur' ? 'on' : ''}`}
            aria-pressed={c.backdrop === 'blur'}
            onClick={() => updateClip(c.id, { backdrop: c.backdrop === 'blur' ? undefined : 'blur' })}
            title="Remplit les bandes noires avec la même image, floutée (vidéo horizontale dans un format vertical)"
          >
            Fond flou dans les bandes
          </button>
        )}
        <div className="insp-row">
          <button className={`chip grow ${tr.kenBurns ? 'on' : ''}`} aria-pressed={tr.kenBurns} onClick={() => setTr({ kenBurns: !tr.kenBurns }, 'kb')} title="Zoom lent pendant toute la durée du clip">
            Zoom lent (Ken Burns)
          </button>
          <button className="chip" onClick={() => updateClip(c.id, { transform: undefined })}>
            Recentrer
          </button>
        </div>
      </Section>

      <Section title="Effets d'image">
        <label className="insp-field">
          <span className="insp-label">Filtre</span>
          <select value={fx.filter} onChange={(e) => setFx({ filter: e.target.value as FilterKind }, 'filter')}>
            {Object.entries(FILTER_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <Slider label="Luminosité" value={fx.brightness} min={0.3} max={2} step={0.01} format={pct} onChange={(v) => setFx({ brightness: v }, 'bri')} />
        <Slider label="Contraste" value={fx.contrast} min={0.3} max={2} step={0.01} format={pct} onChange={(v) => setFx({ contrast: v }, 'con')} />
        <Slider label="Saturation" value={fx.saturation} min={0} max={2.5} step={0.01} format={pct} onChange={(v) => setFx({ saturation: v }, 'sat')} />
        <Slider label="Flou" value={fx.blur} min={0} max={20} step={0.5} format={(v) => v.toFixed(1)} onChange={(v) => setFx({ blur: v }, 'blur')} />
        <Slider label="Vignettage" value={fx.vignette} min={0} max={1} step={0.01} format={pct} onChange={(v) => setFx({ vignette: v }, 'vig')} />
        <button className="chip" onClick={() => updateClip(c.id, { fx: undefined })}>
          Réinitialiser les effets
        </button>
      </Section>

      <Section title="Étalonnage">
        <GradeControls clipId={c.id} grade={c.grade} />
      </Section>

      {overlay && (
        <Section title="Fusion et masque">
          <label className="insp-field">
            <span className="insp-label">Mode de fusion</span>
            <select value={c.blend ?? 'normal'} onChange={(e) => updateClip(c.id, { blend: e.target.value === 'normal' ? undefined : (e.target.value as BlendMode) })}>
              {Object.entries(BLEND_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="insp-field">
            <span className="insp-label">Masque</span>
            <select
              value={c.mask?.shape ?? 'none'}
              onChange={(e) =>
                updateClip(c.id, { mask: e.target.value === 'none' ? undefined : { feather: 0.3, size: 1, ...c.mask, shape: e.target.value as MaskShape } })
              }
            >
              <option value="none">Aucun</option>
              {Object.entries(MASK_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {c.mask && (
            <>
              <Slider label="Taille du masque" value={c.mask.size} min={0.2} max={1.4} step={0.01} format={pct} onChange={(v) => updateClip(c.id, { mask: { ...c.mask!, size: v } }, `msize:${c.id}`)} />
              <Slider label="Bords adoucis" value={c.mask.feather} min={0} max={1} step={0.01} format={pct} onChange={(v) => updateClip(c.id, { mask: { ...c.mask!, feather: v } }, `mfeather:${c.id}`)} />
            </>
          )}
        </Section>
      )}

      <Section title="Cadre" open={overlay}>
        <div className="preset-grid">
          {Object.entries(FRAME_PRESETS).map(([k, p]) => (
            <button key={k} className="chip" onClick={() => updateClip(c.id, { frame: { ...p.frame } })}>
              {p.label}
            </button>
          ))}
        </div>
        <Slider label="Bordure" value={fr.border} min={0} max={0.03} step={0.001} format={(v) => `${Math.round(v * 1000)}`} onChange={(v) => setFr({ border: v }, 'border')} />
        {fr.border > 0 && <Swatches label="Couleur de la bordure" values={['#ffffff', '#000000', '#ff8a3d', '#ffd23f', '#ff3df2', '#9cc8ff']} value={fr.color} onChange={(v) => setFr({ color: v ?? '#ffffff' }, 'fcolor')} />}
        <Slider label="Coins arrondis" value={fr.radius} min={0} max={0.1} step={0.002} format={(v) => `${Math.round(v * 1000)}`} onChange={(v) => setFr({ radius: v }, 'radius')} />
        <button className={`chip ${fr.shadow ? 'on' : ''}`} aria-pressed={fr.shadow} onClick={() => setFr({ shadow: !fr.shadow }, 'fshadow')}>
          Ombre portée
        </button>
      </Section>
    </>
  );
}

function SubtitleButton({ c }: { c: MediaClip }) {
  const job = useJobs((s) => s.jobs[speechJobKey(c.mediaId)]);
  const [preset, setPreset] = useState('subtitle');
  const [msg, setMsg] = useState<string | null>(null);
  const run = async () => {
    setMsg(null);
    try {
      const s0 = useEditor.getState();
      const segs = s0.project.rushes[c.mediaId]?.transcript ?? (await analyzeSpeech(c.mediaId));
      const s = useEditor.getState();
      const clip = s.project.clips.find((x) => x.id === c.id);
      if (!clip || clip.type !== 'media') return;
      let count = 0;
      s.edit((p) => {
        const r = subtitlesForClip(p, clip, segs, { preset });
        count = r.count;
        return r.project;
      });
      setMsg(count ? `${count} sous-titres ajoutés sur la piste texte.` : "Aucune parole trouvée dans ce clip (ou plus de place sur la piste texte).");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="insp-field">
      <span className="insp-label">Sous-titres automatiques</span>
      <div className="insp-row">
        <select className="grow" aria-label="Style des sous-titres" value={preset} onChange={(e) => setPreset(e.target.value)}>
          {Object.entries(TEXT_PRESETS).map(([k, p]) => (
            <option key={k} value={k}>
              {p.label}
            </option>
          ))}
        </select>
        <button className="chip on" onClick={run} disabled={!!job}>
          {job ? `${job.label}${job.ratio !== null ? ` ${Math.round(job.ratio * 100)} %` : '…'}` : 'Créer'}
        </button>
      </div>
      {msg && <p className="muted small">{msg}</p>}
    </div>
  );
}

function MediaInspector({ c, isMain, isFirst, overlay }: { c: MediaClip; isMain: boolean; isFirst: boolean; overlay: boolean }) {
  const { updateClip } = useEditor.getState();
  const m = useEditor((s) => s.media.find((x) => x.id === c.mediaId));
  const d = clipDuration(c);
  const visual = m?.kind !== 'audio';
  return (
    <>
      <div className="insp-meta">
        {m?.name}
        <span>{d.toFixed(2)} s</span>
      </div>
      {m?.kind === 'image' && (
        <Slider label="Durée à l'écran" value={c.out - c.in} min={0.3} max={30} step={0.1} format={(v) => `${v.toFixed(1)} s`} onChange={(v) => updateClip(c.id, { out: c.in + v }, `imgdur:${c.id}`)} />
      )}
      {m && m.kind !== 'image' && (
        <label className="insp-field">
          <span className="insp-label">Vitesse</span>
          <select value={speedOf(c)} onChange={(e) => updateClip(c.id, { speed: Number(e.target.value) === 1 ? undefined : Number(e.target.value) })}>
            {SPEEDS.map((v) => (
              <option key={v} value={v}>
                {v === 1 ? 'Normale' : `${v < 1 ? 'Ralenti' : 'Accéléré'} ×${v}`}
              </option>
            ))}
          </select>
        </label>
      )}
      {visual && <VisualSections c={c} overlay={overlay} />}
      {m?.kind === 'video' && m.hasAudio && (
        <div className="insp-row detach-row">
          {c.audioDetached ? (
            <>
              <span className="muted small">Le son est sur une piste son.</span>
              <button className="btn ghost small-btn" onClick={() => useEditor.getState().reattachAudio(c.id)} title="Supprime le son détaché et remet le son dans la vidéo">
                Rattacher le son
              </button>
            </>
          ) : c.linkedTo ? (
            <>
              <span className="muted small">🔗 Son détaché d'une vidéo : il la suit quand tu la déplaces.</span>
              <button className="btn ghost small-btn" onClick={() => useEditor.getState().reattachAudio(c.id)}>
                Remettre dans la vidéo
              </button>
            </>
          ) : (
            <button
              className="btn ghost small-btn"
              onClick={() => useEditor.getState().detachAudio(c.id)}
              title="Met le son de cette vidéo sur une piste son, pour le couper, le décaler ou le régler à part"
            >
              Détacher le son
            </button>
          )}
        </div>
      )}
      {m?.hasAudio && !c.audioDetached ? (
        <Section title="Son" open={!visual}>
          <Slider label="Volume" value={c.volume} min={0} max={MAX_GAIN} step={0.01} format={pct} onChange={(v) => updateClip(c.id, { volume: v }, `vol:${c.id}`)} />
          <Slider label="Fondu à l'entrée" value={c.fadeIn} min={0} max={Math.min(5, d)} step={0.05} format={sec} onChange={(v) => updateClip(c.id, { fadeIn: v }, `fin:${c.id}`)} />
          <Slider label="Fondu à la sortie" value={c.fadeOut} min={0} max={Math.min(5, d)} step={0.05} format={sec} onChange={(v) => updateClip(c.id, { fadeOut: v }, `fout:${c.id}`)} />
          <div className="chips">
            <button
              className={`chip${c.voice?.clear ? ' on' : ''}`}
              aria-pressed={!!c.voice?.clear}
              onClick={() => updateClip(c.id, { voice: { ...c.voice, clear: !c.voice?.clear } })}
              title="Égaliseur et compresseur : une voix plus nette, plus présente et plus régulière"
            >
              Voix claire
            </button>
            <button
              className={`chip${c.voice?.denoise ? ' on' : ''}`}
              aria-pressed={!!c.voice?.denoise}
              onClick={() => updateClip(c.id, { voice: { ...c.voice, denoise: !c.voice?.denoise } })}
              title="Coupe le grondement (vent, clim), le souffle et le ronflement électrique"
            >
              Réduire le bruit
            </button>
          </div>
          <Slider
            label="Baisse quand quelqu'un parle"
            value={c.duck ?? 0}
            min={0}
            max={0.9}
            step={0.05}
            format={(v) => (v ? `−${Math.round(v * 100)} %` : 'non')}
            onChange={(v) => updateClip(c.id, { duck: v || undefined }, `duck:${c.id}`)}
          />
          <div className="insp-row wrap">
            <button
              className="btn ghost small-btn"
              title="Découpe le clip pour enlever les blancs de plus d'une demi-seconde"
              onClick={() => {
                const g = useEditor.getState().removeSilences(c.id);
                toast(g === null ? 'Pas de passage parlé trouvé dans ce clip.' : g === 0 ? 'Aucun silence à couper.' : `Silences coupés : ${g.toFixed(1)} s en moins.`);
              }}
            >
              Couper les silences
            </button>
            {m?.kind === 'audio' && (
              <button
                className="btn ghost small-btn"
                title="Coupe ou répète la musique pour qu'elle s'arrête avec la vidéo, avec un fondu à la fin"
                onClick={() => {
                  if (!useEditor.getState().fitMusic(c.id)) toast('Rien à ajuster : la vidéo est trop courte.');
                }}
              >
                Ajuster à la durée de la vidéo
              </button>
            )}
          </div>
        </Section>
      ) : (
        m?.kind === 'video' && !m.hasAudio && <p className="muted small">Ce fichier n'a pas de son.</p>
      )}
      {isMain && !isFirst && (
        <>
          <label className="insp-field">
            <span className="insp-label">Transition avec le clip précédent</span>
            <select
              value={c.transition?.kind ?? 'none'}
              onChange={(e) => {
                const v = e.target.value;
                updateClip(c.id, { transition: v === 'none' ? undefined : { kind: v as TransitionKind, duration: c.transition?.duration ?? 0.5 } });
              }}
            >
              <option value="none">Aucune (coupe franche)</option>
              {Object.entries(TRANSITION_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {c.transition && (
            <Slider
              label="Durée de la transition"
              value={c.transition.duration}
              min={0.1}
              max={2}
              step={0.05}
              format={sec}
              onChange={(v) => updateClip(c.id, { transition: { ...c.transition!, duration: v } }, `trd:${c.id}`)}
            />
          )}
        </>
      )}
      {m?.hasAudio && !c.audioDetached && <SubtitleButton c={c} />}
    </>
  );
}

// ——— Formes ———

/** Calque d'effets : ses effets s'appliquent à tout ce qui est en dessous, pendant sa durée. */
function AdjustInspector({ c }: { c: ShapeClip }) {
  const { updateClip } = useEditor.getState();
  const fx: VideoFx = { ...DEFAULT_FX, ...c.fx };
  const setFx = (patch: Partial<VideoFx>, key: string) => updateClip(c.id, { fx: { ...fx, ...patch } }, `${key}:${c.id}`);
  return (
    <>
      <div className="insp-meta">
        Calque d'effets
        <span>{c.duration.toFixed(2)} s</span>
      </div>
      <p className="muted small">Ses effets s'appliquent à tout ce qui est en dessous (vidéo et incrustations des pistes plus basses) pendant sa durée. Étire-le sur la timeline.</p>
      <label className="insp-field">
        <span className="insp-label">Filtre</span>
        <select value={fx.filter} onChange={(e) => setFx({ filter: e.target.value as FilterKind }, 'filter')}>
          {Object.entries(FILTER_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <Slider label="Intensité" value={c.opacity} min={0} max={1} step={0.01} format={pct} onChange={(v) => updateClip(c.id, { opacity: v }, `op:${c.id}`)} />
      <Slider label="Luminosité" value={fx.brightness} min={0.3} max={2} step={0.01} format={pct} onChange={(v) => setFx({ brightness: v }, 'bri')} />
      <Slider label="Contraste" value={fx.contrast} min={0.3} max={2} step={0.01} format={pct} onChange={(v) => setFx({ contrast: v }, 'con')} />
      <Slider label="Saturation" value={fx.saturation} min={0} max={2.5} step={0.01} format={pct} onChange={(v) => setFx({ saturation: v }, 'sat')} />
      <Slider label="Flou" value={fx.blur} min={0} max={20} step={0.5} format={(v) => v.toFixed(1)} onChange={(v) => setFx({ blur: v }, 'blur')} />
      <Slider label="Vignettage" value={fx.vignette} min={0} max={1} step={0.01} format={pct} onChange={(v) => setFx({ vignette: v }, 'vig')} />
      <Section title="Étalonnage">
        <GradeControls clipId={c.id} grade={c.grade} />
      </Section>
      <label className="insp-field">
        <span className="insp-label">Apparition</span>
        <select value={c.anim} onChange={(e) => updateClip(c.id, { anim: e.target.value as ShapeClip['anim'] })}>
          <option value="none">Directe</option>
          <option value="fade">Fondu</option>
        </select>
      </label>
    </>
  );
}

function ShapeInspector({ c }: { c: ShapeClip }) {
  const { updateClip } = useEditor.getState();
  const set = (patch: Partial<ShapeClip>, key: string) => updateClip(c.id, patch, `${key}:${c.id}`);
  if (c.shape === 'adjust') return <AdjustInspector c={c} />;
  return (
    <>
      <div className="insp-meta">
        {SHAPE_LABELS[c.shape]}
        <span>{c.duration.toFixed(2)} s</span>
      </div>
      <Swatches label="Couleur" values={['#ff8a3d', '#ffd23f', '#ff3b3b', '#ffffff', '#000000', '#5b3df5', '#7fd49b']} value={c.color} onChange={(v) => set({ color: v ?? '#ffffff' }, 'color')} />
      <Slider label="Opacité" value={c.opacity} min={0.05} max={1} step={0.01} format={pct} onChange={(v) => set({ opacity: v }, 'op')} />
      {c.shape !== 'frame' && (
        <div className="segmented full" role="group" aria-label="Remplissage de la forme">
          <button className={c.stroke === 0 ? 'on' : ''} aria-pressed={c.stroke === 0} onClick={() => set({ stroke: 0 }, 'stroke')}>
            Pleine
          </button>
          <button className={c.stroke > 0 ? 'on' : ''} aria-pressed={c.stroke > 0} onClick={() => set({ stroke: c.stroke || 0.006 }, 'stroke')}>
            Contour
          </button>
        </div>
      )}
      {(c.stroke > 0 || c.shape === 'frame') && (
        <Slider label="Épaisseur du trait" value={c.stroke} min={0.001} max={0.06} step={0.001} format={(v) => `${Math.round(v * 1000)}`} onChange={(v) => set({ stroke: v }, 'stroke')} />
      )}
      <Slider label="Largeur" value={c.w} min={0.02} max={1} step={0.005} format={pct} onChange={(v) => set({ w: v }, 'w')} />
      <Slider label="Hauteur" value={c.h} min={0.01} max={1} step={0.005} format={pct} onChange={(v) => set({ h: v }, 'h')} />
      <Slider label="Horizontal" value={c.x} min={0} max={1} step={0.005} format={pct} onChange={(v) => set({ x: v }, 'x')} />
      <Slider label="Vertical" value={c.y} min={0} max={1} step={0.005} format={pct} onChange={(v) => set({ y: v }, 'y')} />
      <Slider label="Rotation" value={c.rotation} min={-180} max={180} step={1} format={deg} onChange={(v) => set({ rotation: v }, 'rot')} />
      {(c.shape === 'rect' || c.shape === 'band' || c.shape === 'frame') && (
        <Slider label="Coins arrondis" value={c.radius} min={0} max={0.1} step={0.002} format={(v) => `${Math.round(v * 1000)}`} onChange={(v) => set({ radius: v }, 'radius')} />
      )}
      <label className="insp-field">
        <span className="insp-label">Animation</span>
        <select value={c.anim} onChange={(e) => set({ anim: e.target.value as ShapeClip['anim'] }, 'anim')}>
          <option value="none">Aucune</option>
          <option value="fade">Fondu</option>
          <option value="pop">Pop</option>
          <option value="slide">Montée</option>
        </select>
      </label>
      <Slider label="Durée" value={c.duration} min={0.3} max={30} step={0.1} format={(v) => `${v.toFixed(1)} s`} onChange={(v) => set({ duration: v }, 'dur')} />
    </>
  );
}

// ——— Panneau ———

/** Plusieurs clips sélectionnés : actions groupées. */
function MultiInspector() {
  const s = useEditor.getState();
  const ids = useEditor((x) => x.selectedIds);
  const all = useEditor((x) => x.project.clips);
  const clips = all.filter((c) => ids.includes(c.id));
  const look = useEditor((x) => x.look);
  const kinds = new Set(clips.map((c) => (c.type === 'media' ? 'média' : c.type === 'text' ? 'texte' : 'forme')));
  return (
    <div className="insp-multi">
      <div className="insp-kind">Sélection</div>
      <p className="insp-meta">
        {ids.length} clips
        <span>{[...kinds].join(', ')}</span>
      </p>
      <div className="multi-actions">
        <button className="btn ghost" onClick={() => s.copySelection() && toast(`${ids.length} clips copiés`)}>Copier <kbd>Ctrl+C</kbd></button>
        <button className="btn ghost" onClick={() => s.duplicateSelection()}>Dupliquer <kbd>Ctrl+D</kbd></button>
        <button
          className="btn ghost"
          disabled={!look}
          title={look ? 'Applique les effets copiés aux clips du même genre' : 'Copie d’abord les effets d’un clip (clic droit sur le clip)'}
          onClick={() => {
            const n = s.pasteLook();
            toast(n ? `Effets collés sur ${n} clip${n > 1 ? 's' : ''}` : 'Ces effets ne vont pas sur ce genre de clip');
          }}
        >
          Coller les effets <kbd>Ctrl+Alt+V</kbd>
        </button>
        <button className="btn ghost danger" onClick={() => s.deleteClips(ids)}>Supprimer <kbd>Suppr</kbd></button>
      </div>
      <p className="muted small">Maj + clic ou Ctrl + clic sur un clip pour l'ajouter ou le retirer de la sélection. Échap pour tout désélectionner.</p>
    </div>
  );
}

function Settings() {
  const project = useEditor((s) => s.project);
  const selected = useEditor((s) => s.selectedClipId);
  const selectedMedia = useEditor((s) => s.selectedMediaId);
  const media = useEditor((s) => s.media);
  const c = project.clips.find((x) => x.id === selected);
  const track = c && project.tracks.find((t) => t.id === c.trackId);
  const main = mainClips(project);
  const rush = media.find((m) => m.id === selectedMedia);
  const many = useEditor((s) => s.selectedIds.length);

  if (rush) return <RushInspector m={rush} />;
  if (many > 1) return <MultiInspector />;
  if (!c) {
    return (
      <div className="insp-empty">
        <p>Sélectionne un clip sur la timeline pour régler son volume, son texte, ses effets ou sa transition. Clique sur un rush pour le visionner.</p>
        <ul>
          <li><kbd>T</kbd> ajoute un texte à la tête de lecture</li>
          <li><kbd>S</kbd> coupe le clip sous la tête de lecture</li>
          <li><kbd>I</kbd> / <kbd>O</kbd> marquent l'entrée et la sortie d'un rush dans la visionneuse</li>
          <li>Clique sur le losange entre deux clips pour ajouter une transition</li>
          <li>Glisse une image ou une vidéo sur une piste « Incrustation » pour la poser par-dessus</li>
        </ul>
      </div>
    );
  }
  return (
    <>
      <div className="insp-kind">{c.type === 'text' ? 'Texte' : c.type === 'shape' ? 'Forme' : track?.kind === 'audio' ? 'Son' : track?.kind === 'overlay' ? 'Incrustation' : 'Clip vidéo'}</div>
      {c.type === 'text' && <TextInspector c={c} />}
      {c.type === 'shape' && <ShapeInspector c={c} />}
      {c.type === 'media' && <MediaInspector c={c} isMain={!!track?.main} isFirst={main[0]?.id === c.id} overlay={track?.kind === 'overlay'} />}
    </>
  );
}

/** Claude dans l'éditeur : désactivé pour le moment (le code reste dans src/claude/). */
const CLAUDE_ENABLED = false;

export function Inspector() {
  const [tab, setTab] = useState<'settings' | 'claude'>('settings');
  const hasSelection = useEditor((s) => !!s.selectedClipId || !!s.selectedMediaId);
  if (!CLAUDE_ENABLED) {
    return (
      <aside className="panel inspector" aria-label="Réglages">
        <div className="insp-tabs">
          <span className="insp-title">Réglages</span>
        </div>
        <div className="insp-body">
          <Settings />
        </div>
      </aside>
    );
  }
  return (
    <aside className="panel inspector" aria-label="Réglages et Claude">
      <div className="insp-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>
          Réglages{hasSelection && tab !== 'settings' ? <i className="tab-dot" /> : null}
        </button>
        <button role="tab" aria-selected={tab === 'claude'} className={tab === 'claude' ? 'on' : ''} onClick={() => setTab('claude')}>
          Claude
        </button>
      </div>
      <div className={`insp-body ${tab === 'claude' ? 'chat' : ''}`} role="tabpanel">
        {tab === 'settings' ? <Settings /> : <ClaudePanel />}
      </div>
    </aside>
  );
}
