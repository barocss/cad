import { InstanceField } from './InstancePanel';
import type { PartInstance } from '@barocss/cad-model/doc';
import type { Evaluate } from '@barocss/cad-model/chat/tools';
import { fmt, type StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import type { NestedCard } from '../assembly/nestedSelection';
import { NestedRequirementReadout, type AttachFaceDiagnosis } from './NestedRequirementReadout';

/** A part inside a sub-assembly (roadmap 10 ②c), read only: its path, bodies, definition and placement in its sub-assembly. */
export function NestedPartPanel({ card, doc, evaluate, onAttachFaceDiagnosis, onEditHostInPlace, placement }: {
  card: NestedCard; doc: StudioDoc; evaluate?: Evaluate; onAttachFaceDiagnosis?: AttachFaceDiagnosis;
  onEditHostInPlace?(): void;
  placement?: { leaf: PartInstance; change(field: 'position' | 'rotation', axis: number, value: number): void };
}) {
  const num = (v: readonly number[]) => v.map(x => fmt(Math.round(x * 1000) / 1000)).join(', ');
  return (
    <aside className="card props" aria-label="Nested part">
      <div className="card-title">PART IN SUB-ASSEMBLY</div>
      <div className="kv">Part <b>{card.title}</b></div>
      <div className="kv">Path <b data-testid="nested-path">{card.path}</b></div>
      <div className="kv">Bodies <b>{card.pending || card.unavailable ? '…' : card.bodies}</b></div>
      {card.unavailable && <div className="kv muted small" role="status">This part cannot be shown yet: its sub-assembly does not fold at the moment.</div>}
      {!card.pending && <div className="kv">Volume <b>{card.volume === null ? '…' : `${fmt(Math.round(card.volume))} mm³`}</b></div>}
      {!card.pending && card.worldBounds && (
        <>
          <div className="kv">Bounds <b>{[0, 1, 2].map(k => fmt(Math.round((card.worldBounds!.max[k] - card.worldBounds!.min[k]) * 100) / 100)).join(' × ')} mm</b></div>
          <div className="kv muted small">World <b>X {fmt(Math.round(card.worldBounds.min[0] * 100) / 100)}..{fmt(Math.round(card.worldBounds.max[0] * 100) / 100)} · Y {fmt(Math.round(card.worldBounds.min[1] * 100) / 100)}..{fmt(Math.round(card.worldBounds.max[1] * 100) / 100)} · Z {fmt(Math.round(card.worldBounds.min[2] * 100) / 100)}..{fmt(Math.round(card.worldBounds.max[2] * 100) / 100)}</b></div>
        </>
      )}
      {card.part ? <>
        <div className="kv">Definition <b>{card.part.id} · Rev {card.part.rev}</b></div>
        {card.part.source && <div className="kv muted small">From {card.part.source}</div>}
      </> : <div className="kv">Definition <b>its own</b></div>}
      {card.hasRequirements && evaluate && <NestedRequirementReadout doc={doc} part={card.path} evaluate={evaluate} onAttachFaceDiagnosis={onAttachFaceDiagnosis} />}
      <div className="card-title" style={{ marginTop: 8 }}>PLACED IN {card.placement.in.toUpperCase()}</div>
      {placement ? (['position', 'rotation'] as const).map(field => <div key={field}>
        <div className="card-title">{field === 'position' ? 'Position (mm)' : 'Rotation (°)'}</div>
        {['X', 'Y', 'Z'].map((axis, i) => <InstanceField key={axis} owner={placement.leaf} label={field === 'position' ? axis : 'Rotate ' + axis}
          value={placement.leaf[field][i]} onCommit={value => placement.change(field, i, Number(value))} />)}
      </div>) : <><div className="kv">Position (mm) <b>{num(card.placement.position)}</b></div>
      <div className="kv">Rotation (°) <b>{num(card.placement.rotation)}</b></div></>}
      {onEditHostInPlace && <div className="row-actions" style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <Button size="sm" variant="secondary" onClick={onEditHostInPlace}>Edit {card.host.name} in place</Button>
      </div>}
      {!placement && <div className="kv muted small">Not edited directly: open {card.host.name} in place with surrounding assembly context, or use New revision… on {card.host.name}.</div>}
    </aside>
  );
}
