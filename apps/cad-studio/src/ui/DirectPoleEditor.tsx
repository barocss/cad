import { useState } from 'react';
import type { DirectGeometry } from '@barocss/cad-model/engine/direct';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { CONTROL, FIELD } from './panelStyles';

export type PolePatch = { xMM?: number; yMM?: number; zMM?: number; weight?: number };
export type SurfaceNetPoleEdit = { uIndex: number; vIndex: number; xMM?: number; yMM?: number; zMM?: number; weight?: number };
export type PoleControls = {
  selected: string | null;
  select(key: string | null): void;
  edit(key: string, patch: PolePatch): boolean | void;
  editNet?(poleEdits: SurfaceNetPoleEdit[]): boolean | void;
};
export type PoleRow = { key: string; label: string; point: readonly number[]; weight: number };
type NetScope = 'pole' | 'u-row' | 'v-col';

/** Selection belongs to the viewport owner; numeric drafts belong to this exact source and row. */
export function DirectPoleEditor({ direct, id, rows, controls }: { direct: DirectGeometry; id: string; rows: PoleRow[]; controls: PoleControls }) {
  const row = rows.find(r => r.key === controls.selected);
  const surfaceEntries = rows
    .filter(r => r.key.includes(','))
    .map(r => {
      const [uIndex, vIndex] = r.key.split(',').map(Number);
      return { ...r, uIndex, vIndex };
    });
  const isSurface = surfaceEntries.length > 0;
  const maxU = isSurface ? Math.max(...surfaceEntries.map(e => e.uIndex)) : -1;
  const maxV = isSurface ? Math.max(...surfaceEntries.map(e => e.vIndex)) : -1;
  const [scopeState, setScopeState] = useState<{ id: string; scope: NetScope; uRow: number; vCol: number }>({
    id,
    scope: 'pole',
    uRow: 0,
    vCol: 0,
  });
  const scope = scopeState.id === id ? scopeState.scope : 'pole';
  const activeU = Math.min(Math.max(0, scopeState.id === id ? scopeState.uRow : 0), Math.max(0, maxU));
  const activeV = Math.min(Math.max(0, scopeState.id === id ? scopeState.vCol : 0), Math.max(0, maxV));

  const updateScope = (nextScope: NetScope) => {
    const selectedCoords = row?.key.includes(',') ? row.key.split(',').map(Number) : [activeU, activeV];
    const nextU = Math.min(Math.max(0, selectedCoords[0]), Math.max(0, maxU));
    const nextV = Math.min(Math.max(0, selectedCoords[1]), Math.max(0, maxV));
    setScopeState({ id, scope: nextScope, uRow: nextU, vCol: nextV });
    if (nextScope === 'u-row' && isSurface) controls.select(`${nextU},0`);
    else if (nextScope === 'v-col' && isSurface) controls.select(`0,${nextV}`);
  };

  return <div className="render-section">
    <div className="card-title">CONTROL POINT</div>
    <label className={FIELD}><span>Point</span><NativeSelect className={CONTROL} aria-label="Control point" value={row?.key ?? ''} onChange={e => controls.select(e.target.value || null)}>
      <option value="">Select a control point</option>{rows.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
    </NativeSelect></label>
    {isSurface && controls.editNet && <label className={FIELD}><span>Net scope</span><NativeSelect className={CONTROL} aria-label="Control net scope" value={scope} onChange={e => updateScope(e.target.value as NetScope)}>
      <option value="pole">Single pole</option>
      <option value="u-row">U row (all V)</option>
      <option value="v-col">V column (all U)</option>
    </NativeSelect></label>}
    {(!isSurface || !controls.editNet || scope === 'pole') && row && <PoleFields direct={direct} id={id} row={row} onEdit={patch => controls.edit(row.key, patch)} />}
    {isSurface && controls.editNet && scope !== 'pole' && (
      <SurfaceNetSliceEditor
        direct={direct}
        id={id}
        scope={scope}
        uCount={maxU + 1}
        vCount={maxV + 1}
        activeU={activeU}
        activeV={activeV}
        entries={surfaceEntries}
        onPickRowCol={(nextU, nextV) => {
          setScopeState({ id, scope, uRow: nextU, vCol: nextV });
          controls.select(scope === 'u-row' ? `${nextU},0` : `0,${nextV}`);
        }}
        onEditNet={controls.editNet}
      />
    )}
  </div>;
}

function SurfaceNetSliceEditor({
  direct,
  id,
  scope,
  uCount,
  vCount,
  activeU,
  activeV,
  entries,
  onPickRowCol,
  onEditNet,
}: {
  direct: DirectGeometry;
  id: string;
  scope: 'u-row' | 'v-col';
  uCount: number;
  vCount: number;
  activeU: number;
  activeV: number;
  entries: { uIndex: number; vIndex: number; key: string; label: string; point: readonly number[]; weight: number }[];
  onPickRowCol(uIndex: number, vIndex: number): void;
  onEditNet(edits: SurfaceNetPoleEdit[]): boolean | void;
}) {
  const group = scope === 'u-row'
    ? entries.filter(e => e.uIndex === activeU)
    : entries.filter(e => e.vIndex === activeV);
  const sliceKey = `${id}:${scope}:${scope === 'u-row' ? activeU : activeV}`;
  const defaultWeight = group.length > 0 && group.every(e => e.weight === group[0].weight) ? String(group[0].weight) : '';
  const [draft, setDraft] = useState<{ direct: DirectGeometry; key: string; dx: string; dy: string; dz: string; w: string; error: string | null }>({
    direct,
    key: sliceKey,
    dx: '0',
    dy: '0',
    dz: '0',
    w: defaultWeight,
    error: null,
  });
  const current = draft.direct === direct && draft.key === sliceKey;
  if (!current) {
    setDraft({ direct, key: sliceKey, dx: '0', dy: '0', dz: '0', w: defaultWeight, error: null });
  }
  const dxText = current ? draft.dx : '0';
  const dyText = current ? draft.dy : '0';
  const dzText = current ? draft.dz : '0';
  const wText = current ? draft.w : defaultWeight;
  const err = current ? draft.error : null;

  const setFields = (patch: Partial<{ dx: string; dy: string; dz: string; w: string; error: string | null }>) =>
    setDraft({ direct, key: sliceKey, dx: dxText, dy: dyText, dz: dzText, w: wText, error: err, ...patch });

  const applySliceShift = () => {
    const dx = Number(dxText);
    const dy = Number(dyText);
    const dz = Number(dzText);
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
      setFields({ error: 'Enter finite ΔX, ΔY, ΔZ shift values in millimetres.' });
      return;
    }
    if (dx === 0 && dy === 0 && dz === 0) return;
    const edits: SurfaceNetPoleEdit[] = group.map(e => ({
      uIndex: e.uIndex,
      vIndex: e.vIndex,
      xMM: e.point[0] + dx,
      yMM: e.point[1] + dy,
      zMM: e.point[2] + dz,
    }));
    const ok = onEditNet(edits);
    if (ok === false) setFields({ error: 'Row/column shift could not be applied; saved poles unchanged.' });
  };

  const applySliceWeight = () => {
    const n = Number(wText);
    if (!wText.trim() || !Number.isFinite(n) || n <= 0) {
      setFields({ error: 'Enter a positive weight.' });
      return;
    }
    const edits: SurfaceNetPoleEdit[] = group.map(e => ({ uIndex: e.uIndex, vIndex: e.vIndex, weight: n }));
    const ok = onEditNet(edits);
    if (ok === false) setFields({ error: 'Enter a positive weight within 0.000001…1000000. Not applied.' });
  };

  return <>
    <label className={FIELD}>
      <span>{scope === 'u-row' ? 'U row' : 'V col'}</span>
      <NativeSelect
        className={CONTROL}
        aria-label={scope === 'u-row' ? 'Select U row' : 'Select V column'}
        value={String(scope === 'u-row' ? activeU : activeV)}
        onChange={e => {
          const idx = Number(e.target.value);
          if (scope === 'u-row') onPickRowCol(idx, activeV);
          else onPickRowCol(activeU, idx);
        }}
      >
        {Array.from({ length: scope === 'u-row' ? uCount : vCount }, (_, idx) => (
          <option key={idx} value={String(idx)}>
            {scope === 'u-row' ? `U=${idx} (${vCount} poles)` : `V=${idx} (${uCount} poles)`}
          </option>
        ))}
      </NativeSelect>
    </label>
    <div className="muted small">Selected {group.map(e => e.label).join(', ')}</div>
    <label className={FIELD}><span>Shift ΔX</span><Input type="number" step="any" className="w-24" aria-label="Row/column shift ΔX" value={dxText} onChange={e => setFields({ dx: e.target.value, error: null })} /></label>
    <label className={FIELD}><span>Shift ΔY</span><Input type="number" step="any" className="w-24" aria-label="Row/column shift ΔY" value={dyText} onChange={e => setFields({ dy: e.target.value, error: null })} /></label>
    <label className={FIELD}><span>Shift ΔZ</span><Input type="number" step="any" className="w-24" aria-label="Row/column shift ΔZ" value={dzText} onChange={e => setFields({ dz: e.target.value, error: null })} /></label>
    <Button variant="ghost" onClick={applySliceShift}>Shift {scope === 'u-row' ? `U=${activeU}` : `V=${activeV}`}</Button>
    <label className={FIELD}><span>Net weight</span><Input type="number" step="any" className="w-24" aria-label="Row/column weight" value={wText} onChange={e => setFields({ w: e.target.value, error: null })} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); applySliceWeight(); } }} /></label>
    <Button variant="ghost" onClick={applySliceWeight}>Set net weights</Button>
    {err && <span role="alert" className="warn small">{err}</span>}
  </>;
}

function PoleFields({ direct, id, row, onEdit }: { direct: DirectGeometry; id: string; row: PoleRow; onEdit(patch: PolePatch): boolean | void }) {
  return <>{(['xMM', 'yMM', 'zMM', 'weight'] as const).map((field, i) => <PoleInput key={field} direct={direct} owner={`${id}:${row.key}`} label={i < 3 ? 'XYZ'[i] : 'Weight'} value={i < 3 ? row.point[i] : row.weight} positive={field === 'weight'} onEdit={value => onEdit({ [field]: value })} />)}</>;
}

function PoleInput({ direct, owner, label, value, positive, onEdit }: { direct: DirectGeometry; owner: string; label: string; value: number; positive: boolean; onEdit(value: number): boolean | void }) {
  const [draft, setDraft] = useState<{ direct: DirectGeometry; owner: string; text: string; error: string | null }>({ direct, owner, text: String(value), error: null });
  const current = draft.direct === direct && draft.owner === owner;
  if (!current) setDraft({ direct, owner, text: String(value), error: null });
  const text = current ? draft.text : String(value), error = current ? draft.error : null;
  const set = (nextText: string, nextError: string | null = null) => setDraft({ direct, owner, text: nextText, error: nextError });
  const apply = () => {
    const n = Number(text);
    if (!text.trim() || !Number.isFinite(n) || (positive && n <= 0)) {
      set(text, positive ? `Enter a positive weight. Not applied; saved ${label.toLowerCase()} is ${value}.` : `Enter a finite coordinate. Not applied; saved ${label.toLowerCase()} is ${value}.`);
      return;
    }
    if (n !== value) {
      const ok = onEdit(n);
      if (ok === false) {
        set(text, positive
          ? `Enter a positive weight within 0.000001…1000000. Not applied; saved ${label.toLowerCase()} is ${value}.`
          : `Enter a coordinate within ±1000000 mm. Not applied; saved ${label.toLowerCase()} is ${value}.`);
        return;
      }
    }
    set(text, null);
  };
  const errorId = `pole-input-${encodeURIComponent(owner)}-${label}`;
  return <><label className={FIELD}><span>{label}</span><Input type="number" step="any" className="w-24" aria-label={label} value={text} aria-invalid={!!error || undefined} aria-describedby={error ? errorId : undefined}
    onChange={e => set(e.target.value)} onBlur={apply} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); set(String(value)); } }} /></label>
    {error && <span id={errorId} role="alert" className="warn small">{error}</span>}</>;
}
