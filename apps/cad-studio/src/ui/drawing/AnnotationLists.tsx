// Presentational sidebar sections for drawing auxiliary annotations (centerlines, hole rows, virtual sharps,
// center of mass, ordinate groups, hole tables, revision markers, inspection items, and edge conditions).
import type { Dispatch, SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import type { DrawingBodyMassSource } from '@barocss/cad-model/drawing/centerOfMass';
import { EDGE_CONDITION_DIRECTIONS, EDGE_CONDITION_SIGNS } from '@barocss/cad-model/drawing/edgeCondition';
import { diffInspectionBaseline, inspectionItemEligible, type resolveAllInspectionItems } from '@barocss/cad-model/drawing/inspectionItems';
import type { DrawingRevision } from '@barocss/cad-model/drawing/metadata';
import type { buildSheet } from '@barocss/cad-model/drawing/sheet';
import type { DrawingDimension, DrawingEdgeCondition, DrawingSettings, EdgeConditionDirection, EdgeConditionSign, SectionViewId } from '@barocss/cad-model/drawing/types';
import type { SheetAnnotationSelection } from '@barocss/cad-model/io/svg';
import { Icon } from '../atoms';
import { FIELD, TICK, withTable } from './sheetShared';
import type { EdgeConditionDraft, Tool } from './workspaceTypes';

import { NativeSelect } from '@/components/ui/native-select';

type BuiltSheet = ReturnType<typeof buildSheet>;
type ResolvedInspectionItem = ReturnType<typeof resolveAllInspectionItems>[number];

export interface AnnotationListsProps {
  settings: DrawingSettings;
  wholeSettings: DrawingSettings;
  sheet: BuiltSheet | null;
  tool: Tool;
  busy: boolean;
  current: number;
  selected: SheetAnnotationSelection | null;
  selDim: DrawingDimension | undefined;
  comBodyList: readonly DrawingBodyMassSource[];
  activeComBodyKey: string;
  setComBodyChoice(key: string): void;
  recordedRevisions: readonly DrawingRevision[];
  activeMarkerRevision: string;
  setRevMarkerChoice(rev: string): void;
  allInspectionResolved: readonly ResolvedInspectionItem[];
  ecDraft: EdgeConditionDraft;
  setEcDraft: Dispatch<SetStateAction<EdgeConditionDraft>>;
  onSelectAnnotation(selection: SheetAnnotationSelection, sheetIndex?: number): void;
  onRemoveAnnotation(selection: SheetAnnotationSelection): void;
  onToggleCenterMarkGroupLines(id: string): void;
  onToggleCenterOfMassHidden(id: string): void;
  onStartOrdinateMembers(view: SectionViewId, groupId: string): void;
  onMoveOrdinateBaseline(groupId: string, delta: number): void;
  onToggleOrdinateAutoSpace?(groupId: string): void;
  onToggleOrdinateMemberJog(groupId: string, memberId: string): void;
  onRemoveOrdinateMember(groupId: string, memberId: string): void;
  onStartBaselineMembers?(view: SectionViewId, groupId: string): void;
  onMoveBaselineLine?(groupId: string, delta: number): void;
  onRemoveBaselineMember?(groupId: string, memberId: string): void;
  onNudgeHoleTable(tableId: string, dx: number, dy: number): void;
  onRenameHoleTableTag(tableId: string, memberId: string, rawTag: string): void;
  onMoveHoleTableRow(tableId: string, memberId: string, delta: -1 | 1): void;
  onNudgeRevisionMarker(id: string, dx: number, dy: number): void;
  onToggleRevisionMarkerHidden(id: string): void;
  onCommitWhole(next: DrawingSettings): boolean;
  onAddInspectionItemForDim(dim: DrawingDimension): void;
  onRecordInspectionBaseline(): void;
  onRenumberInspectionItem(id: string, raw: string): void;
  onUpdateEdgeCondition(id: string, patch: Partial<Pick<DrawingEdgeCondition, 'sign' | 'direction' | 'upperMm' | 'lowerMm' | 'allAround' | 'place'>>): void;
}

export function AnnotationLists({
  settings, wholeSettings, sheet, tool, busy, current, selected, selDim,
  comBodyList, activeComBodyKey, setComBodyChoice,
  recordedRevisions, activeMarkerRevision, setRevMarkerChoice,
  allInspectionResolved, ecDraft, setEcDraft,
  onSelectAnnotation, onRemoveAnnotation,
  onToggleCenterMarkGroupLines, onToggleCenterOfMassHidden,
  onStartOrdinateMembers, onMoveOrdinateBaseline, onToggleOrdinateAutoSpace, onToggleOrdinateMemberJog, onRemoveOrdinateMember,
  onStartBaselineMembers, onMoveBaselineLine, onRemoveBaselineMember,
  onNudgeHoleTable, onRenameHoleTableTag, onMoveHoleTableRow,
  onNudgeRevisionMarker, onToggleRevisionMarkerHidden,
  onCommitWhole, onAddInspectionItemForDim, onRecordInspectionBaseline, onRenumberInspectionItem,
  onUpdateEdgeCondition,
}: AnnotationListsProps) {
  return <>
    {(settings.arcCenterlines?.length ?? 0) > 0 && <div role="group" aria-label="Curved centerlines">
      <div className="card-title" style={{ marginTop: 8 }}>CURVED CENTERLINES <span className="muted">{settings.arcCenterlines!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.arcCenterlines ?? []).map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'arc-centerline' && selected.id === r.item.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? undefined : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'arc-centerline' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'arc-centerline', id: r.item.id })}>
            <b>{r.ok ? `R${Math.round(r.geometry.midRadius * 100) / 100}` : 'lost'}</b><span>{r.item.id} · {r.item.view}</span>
          </button>
          <Button variant="ghost" size="xs" aria-label={`Remove curved centerline ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'arc-centerline', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}

    {(settings.centerMarkGroups?.length ?? 0) > 0 && <div role="group" aria-label="Hole rows">
      <div className="card-title" style={{ marginTop: 8 }}>HOLE ROWS <span className="muted">{settings.centerMarkGroups!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.centerMarkGroups ?? []).map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'center-mark-group' && selected.id === r.item.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? undefined : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'center-mark-group' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'center-mark-group', id: r.item.id })}>
            <b>{r.ok ? `${r.item.members.length} holes` : 'lost'}</b><span>{r.item.id} · {r.item.view}</span>
          </button>
          <Button variant={r.item.connectingLines ? 'default' : 'outline'} size="xs" aria-label={`Connecting line ${r.item.id}`} aria-pressed={r.item.connectingLines} disabled={busy}
            onClick={e => { e.stopPropagation(); onToggleCenterMarkGroupLines(r.item.id); }}>Line</Button>
          <Button variant="ghost" size="xs" aria-label={`Remove hole row ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'center-mark-group', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}

    {(settings.bisectorCenterlines?.length ?? 0) > 0 && <div role="group" aria-label="Centerlines">
      <div className="card-title" style={{ marginTop: 8 }}>CENTERLINES <span className="muted">{settings.bisectorCenterlines!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.bisectorCenterlines ?? []).map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'bisector-centerline' && selected.id === r.item.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? undefined : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'bisector-centerline' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'bisector-centerline', id: r.item.id })}>
            <b>{r.ok ? `L${Math.round(r.geometry.length * 100) / 100}` : 'lost'}</b><span>{r.item.id} · {r.item.view}</span>
          </button>
          <Button variant="ghost" size="xs" aria-label={`Remove centerline ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'bisector-centerline', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}

    {(settings.virtualSharps?.length ?? 0) > 0 && <div role="group" aria-label="Virtual sharps">
      <div className="card-title" style={{ marginTop: 8 }}>VIRTUAL SHARPS <span className="muted">{settings.virtualSharps!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.virtualSharps ?? []).map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'virtual-sharp' && selected.id === r.item.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? undefined : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'virtual-sharp' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'virtual-sharp', id: r.item.id })}>
            <b>{r.ok ? `(${Math.round(r.geometry.point[0] * 100) / 100}, ${Math.round(r.geometry.point[1] * 100) / 100})` : 'lost'}</b><span>{r.item.id} · {r.item.view}</span>
          </button>
          <Button variant="ghost" size="xs" aria-label={`Remove virtual sharp ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'virtual-sharp', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}

    {((settings.centerOfMass?.length ?? 0) > 0 || (tool === 'center-of-mass' && comBodyList.length > 1)) && <div role="group" aria-label="Center of mass">
      <div className="card-title" style={{ marginTop: 8 }}>CENTER OF MASS <span className="muted">{settings.centerOfMass?.length ?? 0}</span></div>
      {comBodyList.length > 1 && <label className="field"><span>Body</span><NativeSelect aria-label="Center of mass body" value={activeComBodyKey} onChange={e => setComBodyChoice(e.target.value)}>
        <option value="">Choose body…</option>
        {comBodyList.map(b => <option key={b.key} value={b.key}>{b.name ? `${b.name} (${b.key})` : b.key}</option>)}
      </NativeSelect></label>}
      <div className="dw-dims">
        {(sheet?.centerOfMass ?? []).map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'center-of-mass' && selected.id === r.item.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? `${r.item.bodyKey} · ${r.geometry.massMethod}` : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'center-of-mass' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'center-of-mass', id: r.item.id })}>
            <b>{r.ok ? `(${Math.round(r.geometry.point[0] * 100) / 100}, ${Math.round(r.geometry.point[1] * 100) / 100})` : 'lost'}</b><span>{r.item.id} · {r.item.view}{r.item.hidden ? ' · hidden' : ''}</span>
          </button>
          <Button variant="ghost" size="xs" aria-label={`${r.item.hidden ? 'Show' : 'Hide'} center of mass ${r.item.id}`} onClick={e => { e.stopPropagation(); onToggleCenterOfMassHidden(r.item.id); }}>{r.item.hidden ? 'Show' : 'Hide'}</Button>
          <Button variant="ghost" size="xs" aria-label={`Remove center of mass ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'center-of-mass', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}

    {(settings.ordinateGroups?.length ?? 0) > 0 && <div role="group" aria-label="Ordinate groups">
      <div className="card-title" style={{ marginTop: 8 }}>ORDINATE GROUPS <span className="muted">{settings.ordinateGroups!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.ordinateGroups ?? []).map(r => <div key={r.group.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className={'dw-dim' + (selected?.kind === 'ordinate-group' && selected.id === r.group.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? `${r.group.axis} · baseline ${r.group.lineCoord}` : r.reason}>
            <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'ordinate-group' && selected.id === r.group.id}
              onClick={() => onSelectAnnotation({ kind: 'ordinate-group', id: r.group.id })}>
              <b>{r.ok ? `${r.group.id} (${r.group.axis === 'horizontal' ? 'X' : 'Y'})` : 'lost'}</b><span>{r.group.view} · {r.group.members.length}</span>
            </button>
            <Button variant="ghost" size="xs" aria-label={`Add members to ${r.group.id}`} onClick={e => { e.stopPropagation(); onStartOrdinateMembers(r.group.view, r.group.id); }}>+</Button>
            {onToggleOrdinateAutoSpace && <Button variant="ghost" size="xs" aria-label={`Toggle auto-space for ${r.group.id}`} aria-pressed={r.group.autoSpace !== false} onClick={e => { e.stopPropagation(); onToggleOrdinateAutoSpace(r.group.id); }}>{r.group.autoSpace !== false ? 'Auto' : 'Manual'}</Button>}
            <Button variant="ghost" size="xs" aria-label={`Move baseline ${r.group.id}`} onClick={e => { e.stopPropagation(); onMoveOrdinateBaseline(r.group.id, 6); }}>Move</Button>
            <Button variant="ghost" size="xs" aria-label={`Remove ordinate group ${r.group.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'ordinate-group', id: r.group.id }); }}><Icon name="close" small /></Button>
          </div>
          {r.ok && r.members.map(m => <div key={m.member.id} className={'dw-dim' + (m.ok ? '' : ' lost')} style={{ paddingLeft: 14 }} title={m.ok ? undefined : m.reason}>
            <b>{m.ok ? m.text : 'lost'}</b><span>{m.member.id}{m.ok && m.jog !== 0 ? ` · jog ${m.jog}` : ''}</span>
            <span className="muted" />
            {m.ok && <Button variant="ghost" size="xs" aria-label={`Toggle jog for ${m.member.id}`} onClick={e => { e.stopPropagation(); onToggleOrdinateMemberJog(r.group.id, m.member.id); }}>{m.jog !== 0 ? 'Unjog' : 'Jog'}</Button>}
            <Button variant="ghost" size="xs" aria-label={`Remove ordinate member ${m.member.id}`} onClick={e => { e.stopPropagation(); onRemoveOrdinateMember(r.group.id, m.member.id); }}><Icon name="close" small /></Button>
          </div>)}
        </div>)}
      </div>
    </div>}

    {(settings.baselineGroups?.length ?? 0) > 0 && <div role="group" aria-label="Baseline groups">
      <div className="card-title" style={{ marginTop: 8 }}>BASELINE GROUPS <span className="muted">{settings.baselineGroups!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.baselineGroups ?? []).map(r => <div key={r.group.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className={'dw-dim' + (selected?.kind === 'baseline-group' && selected.id === r.group.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? `${r.group.axis} · baseline ${r.group.lineCoord}` : r.reason}>
            <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'baseline-group' && selected.id === r.group.id}
              onClick={() => onSelectAnnotation({ kind: 'baseline-group', id: r.group.id })}>
              <b>{r.ok ? `${r.group.id} (${r.group.axis === 'horizontal' ? 'X' : 'Y'})` : 'lost'}</b><span>{r.group.view} · {r.group.members.length}</span>
            </button>
            {onStartBaselineMembers && <Button variant="ghost" size="xs" aria-label={`Add baseline members to ${r.group.id}`} onClick={e => { e.stopPropagation(); onStartBaselineMembers(r.group.view, r.group.id); }}>+</Button>}
            {onMoveBaselineLine && <Button variant="ghost" size="xs" aria-label={`Move baseline ${r.group.id}`} onClick={e => { e.stopPropagation(); onMoveBaselineLine(r.group.id, 6); }}>Move</Button>}
            <Button variant="ghost" size="xs" aria-label={`Remove baseline group ${r.group.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'baseline-group', id: r.group.id }); }}><Icon name="close" small /></Button>
          </div>
          {r.ok && r.members.map(m => <div key={m.member.id} className={'dw-dim' + (m.ok ? '' : ' lost')} style={{ paddingLeft: 14 }} title={m.ok ? undefined : m.reason}>
            <b>{m.ok ? m.text : 'lost'}</b><span>{m.member.id}{m.ok ? ` · tier ${m.tier + 1}` : ''}</span>
            <span className="muted" />
            {onRemoveBaselineMember && <Button variant="ghost" size="xs" aria-label={`Remove baseline member ${m.member.id}`} onClick={e => { e.stopPropagation(); onRemoveBaselineMember(r.group.id, m.member.id); }}><Icon name="close" small /></Button>}
          </div>)}
        </div>)}
      </div>
    </div>}

    {(settings.holeTables?.length ?? 0) > 0 && <div role="group" aria-label="Hole tables">
      <div className="card-title" style={{ marginTop: 8 }}>HOLE TABLES <span className="muted">{settings.holeTables!.length}</span></div>
      <div className="dw-dims">
        {(sheet?.holeTables ?? []).map(r => <div key={r.table.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div className={'dw-dim' + (selected?.kind === 'hole-table' && selected.id === r.table.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? `${r.table.view} · ${r.table.members.length} selected holes` : r.reason}>
            <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'hole-table' && selected.id === r.table.id}
              onClick={() => onSelectAnnotation({ kind: 'hole-table', id: r.table.id })}>
              <b>{r.ok ? `${r.table.id} (${r.table.members.length} holes)` : 'lost'}</b><span>{r.table.view}</span>
            </button>
            <Button variant="ghost" size="xs" aria-label={`Move hole table ${r.table.id}`} onClick={e => { e.stopPropagation(); onNudgeHoleTable(r.table.id, 8, -4); }}>Move</Button>
            <Button variant="ghost" size="xs" aria-label={`Remove hole table ${r.table.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'hole-table', id: r.table.id }); }}><Icon name="close" small /></Button>
          </div>
          {r.ok && r.members.map((m, idx) => <div key={m.member.id} className={'dw-dim' + (m.ok ? '' : ' lost')} style={{ paddingLeft: 12 }} title={m.ok ? `${m.member.owner} · X=${m.xText}, Y=${m.yText}, ${m.sizeText}` : m.reason}>
            <input
              aria-label={`Tag for ${m.member.id}`}
              defaultValue={m.member.tag}
              key={`${m.member.id}:${m.member.tag}`}
              style={{ width: 42, fontSize: 11, padding: '1px 3px' }}
              onBlur={e => { if (e.currentTarget.value.trim() !== m.member.tag) onRenameHoleTableTag(r.table.id, m.member.id, e.currentTarget.value); }}
              onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur(); } }}
            />
            <span>{m.ok ? `(${m.xText}, ${m.yText}) ${m.sizeText}` : 'UNRESOLVED'}</span>
            <Button variant="ghost" size="xs" disabled={idx === 0} aria-label={`Move row ${m.member.id} up`} onClick={e => { e.stopPropagation(); onMoveHoleTableRow(r.table.id, m.member.id, -1); }}>↑</Button>
            <Button variant="ghost" size="xs" disabled={idx === r.members.length - 1} aria-label={`Move row ${m.member.id} down`} onClick={e => { e.stopPropagation(); onMoveHoleTableRow(r.table.id, m.member.id, 1); }}>↓</Button>
          </div>)}
        </div>)}
      </div>
    </div>}

    {((settings.revisionMarkers?.length ?? 0) > 0 || tool === 'revision-marker') && <div role="group" aria-label="Revision markers">
      <div className="card-title" style={{ marginTop: 8 }}>REVISION MARKERS <span className="muted">{settings.revisionMarkers?.length ?? 0}</span></div>
      {tool === 'revision-marker' && (recordedRevisions.length > 0
        ? <label className="field"><span>Revision</span><NativeSelect aria-label="Revision marker revision" value={activeMarkerRevision} onChange={e => setRevMarkerChoice(e.target.value)}>
          {recordedRevisions.map(r => <option key={r.revision} value={r.revision}>{r.revision} — {r.description}</option>)}
        </NativeSelect></label>
        : <div className="empty">Record a revision in Revision history before placing markers.</div>)}
      <div className="dw-dims">
        {(sheet?.revisionMarkers ?? []).map(r => <div key={r.marker.id} className={'dw-dim' + (selected?.kind === 'revision-marker' && selected.id === r.marker.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? `Sheet ${r.sheetNumber} · Zone ${r.zone}` : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'revision-marker' && selected.id === r.marker.id}
            onClick={() => onSelectAnnotation({ kind: 'revision-marker', id: r.marker.id })}>
            <b>{r.ok ? `${r.marker.revision} · ${r.zone}` : `${r.marker.revision} · lost`}</b><span>{r.marker.id}{r.marker.hidden ? ' · hidden' : ''}</span>
          </button>
          {r.ok && <Button variant="ghost" size="xs" aria-label={`Move revision marker ${r.marker.id}`} onClick={e => { e.stopPropagation(); onNudgeRevisionMarker(r.marker.id, 55, 0); }}>Move</Button>}
          <Button variant="ghost" size="xs" aria-label={`${r.marker.hidden ? 'Show' : 'Hide'} revision marker ${r.marker.id}`} onClick={e => { e.stopPropagation(); onToggleRevisionMarkerHidden(r.marker.id); }}>{r.marker.hidden ? 'Show' : 'Hide'}</Button>
          <Button variant="ghost" size="xs" aria-label={`Remove revision marker ${r.marker.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'revision-marker', id: r.marker.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}

    {((wholeSettings.inspectionItems?.length ?? 0) > 0 || (selDim && (selDim.kind === 'linear' || selDim.kind === 'diameter'))) && <div role="group" aria-label="Inspection items">
      <div className="card-title" style={{ marginTop: 8 }}>INSPECTION ITEMS <span className="muted">{wholeSettings.inspectionItems?.length ?? 0}</span></div>
      <label className={FIELD}><span>Inspection table</span><input className={TICK} type="checkbox" aria-label="Inspection table" checked={!!wholeSettings.tables?.some(t => t.from === 'inspection')}
        onChange={e => onCommitWhole(withTable(wholeSettings, 'inspection', e.target.checked))} /></label>
      <div className="dw-actions">
        <Button variant="ghost" size="xs" aria-label="Add inspection item"
          disabled={!selDim || !inspectionItemEligible(selDim).ok || !!(wholeSettings.inspectionItems?.some(i => i.dim === selDim.id)) || busy}
          onClick={() => { if (selDim) onAddInspectionItemForDim(selDim); }}>Add inspection item</Button>
        <Button variant="ghost" size="xs" aria-label="Record inspection baseline"
          disabled={!wholeSettings.revision || !allInspectionResolved.length || !!(wholeSettings.inspectionBaselines?.some(b => b.revision === wholeSettings.revision)) || busy}
          onClick={onRecordInspectionBaseline}>Record baseline ({wholeSettings.revision || '—'})</Button>
      </div>
      <div className="dw-dims">
        {allInspectionResolved.map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'inspection-item' && selected.id === r.item.id ? ' sel' : '') + (r.status !== 'ok' ? ' lost' : '')} title={r.reason ?? `${r.item.id} → ${r.item.dim}${r.reusedFromRevision ? ` · reused from rev ${r.reusedFromRevision}` : ''}`}>
          <input
            aria-label={`Inspection number ${r.item.id}`}
            type="number"
            min={1}
            max={9999}
            defaultValue={r.item.number}
            key={`${r.item.id}:${r.item.number}`}
            style={{ width: 44, fontSize: 11, padding: '1px 3px' }}
            onBlur={e => { if (Number(e.currentTarget.value.trim()) !== r.item.number) onRenumberInspectionItem(r.item.id, e.currentTarget.value); }}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          />
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'inspection-item' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'inspection-item', id: r.item.id }, r.sheetNumber && r.sheetNumber - 1 !== current ? r.sheetNumber - 1 : undefined)}>
            <b>{r.status === 'ok' ? (r.displayText ?? r.item.dim) : r.status.toUpperCase()}</b>
            <span>{r.item.id}{r.sheetNumber ? ` · S${r.sheetNumber}` : ''}{r.reusedFromRevision ? ` · reused(${r.reusedFromRevision})` : ''}</span>
          </button>
          <Button variant="ghost" size="xs" aria-label={`Remove inspection item ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'inspection-item', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
      {(wholeSettings.inspectionBaselines?.length ?? 0) > 0 && (() => {
        const latest = wholeSettings.inspectionBaselines![wholeSettings.inspectionBaselines!.length - 1];
        const diff = diffInspectionBaseline(latest, allInspectionResolved);
        return <div className="empty" role="status" aria-label="Inspection baseline diff">
          Baseline Rev {latest.revision}: {diff.map(d => `#${d.number} ${d.kind}`).join(' · ')}
        </div>;
      })()}
    </div>}

    {((settings.edgeConditions?.length ?? 0) > 0 || tool === 'edge-condition') && <div role="group" aria-label="Edge conditions">
      <div className="card-title" style={{ marginTop: 8 }}>EDGE CONDITIONS <span className="muted">{settings.edgeConditions?.length ?? 0}</span></div>
      {tool === 'edge-condition' && <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 4 }}>
        <label className={FIELD}><span>Sign</span><NativeSelect aria-label="Edge condition sign" value={ecDraft.sign} onChange={e => setEcDraft(d => ({ ...d, sign: e.target.value as EdgeConditionSign }))}>
          {EDGE_CONDITION_SIGNS.map(s => <option key={s} value={s}>{s === '-' ? '− (removal)' : s === '+' ? '+ (burr/excess)' : s === '±' ? '± (either)' : '? (unspecified)'}</option>)}
        </NativeSelect></label>
        <label className={FIELD}><span>Direction</span><NativeSelect aria-label="Edge condition direction" value={ecDraft.direction} onChange={e => setEcDraft(d => ({ ...d, direction: e.target.value as EdgeConditionDirection }))}>
          {EDGE_CONDITION_DIRECTIONS.map(dir => <option key={dir} value={dir}>{dir}</option>)}
        </NativeSelect></label>
        {ecDraft.sign !== 'unspecified' && <>
          <label className={FIELD}><span>Upper (mm)</span><input aria-label="Edge condition upper mm" type="number" step="any" min="0" style={{ width: 64 }} value={ecDraft.upper} onChange={e => setEcDraft(d => ({ ...d, upper: e.target.value }))} /></label>
          <label className={FIELD}><span>Lower (mm)</span><input aria-label="Edge condition lower mm" type="number" step="any" min="0" style={{ width: 64 }} value={ecDraft.lower} onChange={e => setEcDraft(d => ({ ...d, lower: e.target.value }))} /></label>
        </>}
        <label className={FIELD}><span>All around</span><input className={TICK} type="checkbox" aria-label="Edge condition all around" checked={ecDraft.allAround} onChange={e => setEcDraft(d => ({ ...d, allAround: e.target.checked }))} /></label>
        <div className="empty">Declared edge requirement only; does not alter part geometry or certify burr/chamfer inspection.</div>
      </div>}
      <div className="dw-dims">
        {(sheet?.edgeConditions ?? []).map(r => <div key={r.item.id} className={'dw-dim' + (selected?.kind === 'edge-condition' && selected.id === r.item.id ? ' sel' : '') + (r.ok ? '' : ' lost')} title={r.ok ? `${r.item.view} · ${r.summaryText}` : r.reason}>
          <button type="button" className="dw-annotation-select" aria-pressed={selected?.kind === 'edge-condition' && selected.id === r.item.id}
            onClick={() => onSelectAnnotation({ kind: 'edge-condition', id: r.item.id })}>
            <b>{r.ok ? r.summaryText : 'lost'}</b><span>{r.item.id} · {r.item.view}</span>
          </button>
          {r.ok && <Button variant="ghost" size="xs" aria-label={`Move edge condition ${r.item.id}`} onClick={e => { e.stopPropagation(); onUpdateEdgeCondition(r.item.id, { place: [Math.round((r.item.place[0] + 6) * 100) / 100, Math.round((r.item.place[1] + 4) * 100) / 100] }); }}>Move</Button>}
          {r.ok && <Button variant="ghost" size="xs" aria-label={`Flip sign ${r.item.id}`} onClick={e => { e.stopPropagation(); onUpdateEdgeCondition(r.item.id, { sign: r.item.sign === '-' ? '+' : '-' }); }}>{r.item.sign === '-' ? '+' : '−'}</Button>}
          <Button variant="ghost" size="xs" aria-label={`Remove edge condition ${r.item.id}`} onClick={e => { e.stopPropagation(); onRemoveAnnotation({ kind: 'edge-condition', id: r.item.id }); }}><Icon name="close" small /></Button>
        </div>)}
      </div>
    </div>}
  </>;
}
