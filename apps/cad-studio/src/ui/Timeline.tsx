import { useEffect, useState } from 'react';
import { offsetsAt, withKey, type RenderAnimation } from '@barocss/cad-model/engine/render';
import { Button } from '@/components/ui/button';
import { FloatingBar } from '@/components/ui/floating-bar';
import { Input } from '@/components/ui/input';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Vec3Input } from '@/components/ui/vec3-input';
import { Icon } from './atoms';

/**
 * The Render workspace's timeline: play, scrub, the duration and a turntable; for the selected body, its
 * offset at the current time and its keys (set one, jump to one, remove one). (G12f: its button, fields and Set key
 * shadcn's.)
 */
const NUM = 'w-14 h-6! [font-family:var(--mono)] bg-[var(--bg)]';
export function Timeline({ animation, time, playing, bodyKey, bodyLabel, onTime, onPlay, onChange, onExportVideo, exporting }: {
  animation: RenderAnimation; time: number; playing: boolean;
  bodyKey: string | null; bodyLabel: string;
  onTime(t: number): void; onPlay(on: boolean): void; onChange(next: RenderAnimation): void;
  /** A WebM of the animation over its duration — the turntable, the keyed bodies (RS2's recorder). */
  onExportVideo?(): void; exporting?: boolean;
}) {
  const keys = bodyKey ? animation.tracks[bodyKey] ?? [] : [];
  const now = bodyKey ? offsetsAt(animation, time).get(bodyKey) ?? [0, 0, 0] : [0, 0, 0];
  const [offset, setOffset] = useState<[number, number, number]>(now as [number, number, number]);
  useEffect(() => setOffset(now as [number, number, number]), [bodyKey, time, animation]);
  const setKey = () => { if (bodyKey) onChange({ ...animation, tracks: { ...animation.tracks, [bodyKey]: withKey(keys, { t: round(time), offset }) } }); };
  const removeKey = (t: number) => {
    if (!bodyKey) return;
    const rest = keys.filter(k => k.t !== t), tracks = { ...animation.tracks };
    if (rest.length) tracks[bodyKey] = rest; else delete tracks[bodyKey];
    onChange({ ...animation, tracks });
  };
  const [collapsed, setCollapsed] = useState(false);
  const animated = Object.keys(animation.tracks).length;
  const handlePlayToggle = () => {
    const nextPlaying = !playing;
    if (nextPlaying && animated === 0 && !animation.turntable) {
      onChange({ ...animation, turntable: true });
    }
    onPlay(nextPlaying);
  };
  if (collapsed) {
    return (
      <FloatingBar density="compact" className="card timeline timeline-collapsed" aria-label="Timeline">
        <ToolIconButton aria-label="Expand timeline" title="Show animation & turntable timeline" onClick={() => setCollapsed(false)}>
          <Icon name="expand_less" />
        </ToolIconButton>
        <button type="button" className="link" onClick={() => setCollapsed(false)}>
          {animation.turntable ? 'Turntable' : 'Animate'}{animated ? ` · ${animated}` : ''}
        </button>
        <ToolIconButton aria-label={playing ? 'Pause' : 'Play'} onClick={handlePlayToggle}>
          <Icon name={playing ? 'pause' : 'play_arrow'} />
        </ToolIconButton>
      </FloatingBar>
    );
  }
  return (
    <FloatingBar density="compact" className={'card timeline' + (!bodyKey ? ' timeline-compact' : '')} aria-label="Timeline">
      <ToolIconButton aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause animation' : animated === 0 && !animation.turntable ? 'Play 360° turntable' : 'Play animation'} onClick={handlePlayToggle}><Icon name={playing ? 'pause' : 'play_arrow'} /></ToolIconButton>
      <input className="scrub" type="range" aria-label="Time" min={0} max={animation.duration} step={0.01} value={time} onChange={e => onTime(Number(e.target.value))} />
      <span className="mono">{time.toFixed(2)} / </span>
      <Input className={'dur ' + NUM} type="number" aria-label="Duration" min={0.1} step={0.5} value={animation.duration}
        onChange={e => { const v = Number(e.target.value); if (v >= 0.1) onChange({ ...animation, duration: v }); }} /><span className="mono">s</span>
      <label className="check-inline"><input type="checkbox" aria-label="Turntable" checked={animation.turntable} onChange={e => onChange({ ...animation, turntable: e.target.checked })} />Turntable</label>
      {onExportVideo && <Button variant="outline" size="xs" aria-label="Export animation video" disabled={exporting} title="A WebM video of the animation over its duration (30 frames a second)" onClick={onExportVideo}>{exporting ? 'Recording…' : 'Export video'}</Button>}
      {(bodyKey || animated > 0) && <div className="sep" />}
      {bodyKey ? <>
        <span className="muted small">{bodyLabel}</span>
        <Vec3Input
          compact
          ariaLabelPrefix="Offset"
          unit="mm"
          value={offset}
          onChange={setOffset}
          className="w-[186px]"
        />
        <Button variant="outline" size="xs" onClick={setKey}>Set key</Button>
        {keys.map(k => <span key={k.t} className="key-chip"><button className="link" title="Go to this key" onClick={() => onTime(k.t)}>{k.t}s</button>
          <button className="link" aria-label={`Remove key at ${k.t}s`} onClick={() => removeKey(k.t)}>×</button></span>)}
      </> : animated > 0 ? <span className="muted small">{animated} animated bod{animated > 1 ? 'ies' : 'y'}</span> : null}
      <ToolIconButton aria-label="Collapse timeline" title="Hide timeline for an unobstructed render view" onClick={() => setCollapsed(true)}>
        <Icon name="expand_more" />
      </ToolIconButton>
    </FloatingBar>
  );
}

const round = (t: number) => Math.round(t * 100) / 100;
