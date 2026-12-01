import { useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import type { DrawingSettings, DrawingTable } from '@barocss/cad-model/drawing/types';
import { addFitList, fitListScopeProblem, moveFitList, removeFitList } from './fitListSettings';
import { AuditDisclosure } from '../AuditDisclosure';
import { InfoTip } from '../InfoTip';
import { cadContractAttrs } from '../cadContract';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

function Position({ table, settings, onChange }: { table: DrawingTable; settings: DrawingSettings; onChange(next: DrawingSettings): boolean }) {
  const [draft, setDraft] = useState<{ owner: DrawingSettings; x: string; y: string } | null>(null);
  const current = draft?.owner === settings ? draft : null;
  const x = current?.x ?? String(table.at?.[0] ?? ''), y = current?.y ?? String(table.at?.[1] ?? '');
  const next = moveFitList(settings, table.id, x, y);
  return <div>
    <div>{table.id}: {table.at ? `Custom (${table.at[0]}, ${table.at[1]} mm)` : 'Auto (above title block)'}</div>
    <label> X (mm)<Input aria-label={`Fit list ${table.id} X (mm)`} value={x} onChange={e => setDraft({ owner: settings, x: e.target.value, y })} /></label>
    <label> Y (mm)<Input aria-label={`Fit list ${table.id} Y (mm)`} value={y} onChange={e => setDraft({ owner: settings, x, y: e.target.value })} /></label>
    <Button variant="ghost" disabled={!next || next === settings} onClick={() => { if (next && onChange(next)) setDraft(null); }}>Move fit list {table.id}</Button>
    <Button variant="ghost" onClick={() => onChange(removeFitList(settings, table.id))}>Remove fit list {table.id}</Button>
  </div>;
}
export function FitListControls({ settings, sourceDoc, onChange }: { settings: DrawingSettings; sourceDoc: StudioDoc; onChange(next: DrawingSettings): boolean }) {
  const problem = fitListScopeProblem(readDrawing(sourceDoc.drawing)) ?? (sourceDoc.instances?.length ? 'Not available when instances are placed.' : null), lists = settings.tables?.filter(t => t.from === 'fits') ?? [];
  return <AuditDisclosure auditId="drawing-fit-lists" kind="disclaimer" ariaLabel="Fit dimension lists" summary="Fit dimension lists" count={lists.length || undefined}>
    <div className="cad-scope-row">
      <Button variant="ghost" disabled={!!problem || !!lists.length} onClick={() => onChange(addFitList(settings))}>Add fit dimension list</Button>
      <InfoTip
        title="Fit dimension list"
        desc="Single-sheet classed diameters only. Rows count dimensions, not part quantities or approval."
        auditId="drawing-fit-lists-help"
        auditKind="disclaimer"
      />
    </div>
    {problem && <p role="status" {...cadContractAttrs({ status: 'invalid' })}>{problem}</p>}
    {lists.map(t => <Position key={t.id} table={t} settings={settings} onChange={onChange} />)}
  </AuditDisclosure>;
}
