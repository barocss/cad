// A sheet-metal body's flat pattern (R12.2, D117; D2026 #199 DXF roles & bend/included angles):
// drawn to scale — outer/inner cut contours, optional dashed bend centerlines and notes — and exported
// as DXF (2000 or R12) through the kernel's flat document and writer without mutating document state or Undo.
import { useState, type ReactNode } from 'react';
import { writeDxf, type DxfVersion } from '@barocss/cad';
import {
  bendAllowance, bendDeduction, flatPatternDxf, includedBendAngle,
  type FlatPattern, type FlatPatternDxfOptions, type FlatPatternDxfProfile,
} from '@barocss/cad-sheet';
import { flatLoopPath, flatOpenPath } from './flatPatternPath';
import { layoutFlatPatternLabels, type FlatPatternLabelInput } from './flatPatternLabels';
import { downloadBytes } from './files';
import { Icon } from './atoms';
import { CONTROL, TICK } from './panelStyles';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

const f2 = (v: number) => String(Math.round(v * 1000) / 1000);
const fDeg = (v: number) => String(+v.toFixed(2));

export interface FlatBendAction {
  featureId: string;
  bend: FlatPattern['bends'][number];
  disabled: boolean;
  radiusSource: string;
  ruleSource: string;
  onEdit: () => void;
  onEditRules: () => void;
}

export interface FlatPatternDialogProps {
  flat: FlatPattern;
  name: string;
  onClose: () => void;
  onEditSharedRules?: () => void;
  bendActions?: readonly FlatBendAction[];
}

export function FlatPatternDialog({ flat, name, onClose, onEditSharedRules, bendActions = [] }: FlatPatternDialogProps) {
  const [version, setVersion] = useState<DxfVersion>('AC1015');
  const [profile, setProfile] = useState<FlatPatternDxfProfile>('default');
  const [includeBendLines, setIncludeBendLines] = useState<boolean>(true);
  const [includeBendNotes, setIncludeBendNotes] = useState<boolean>(true);
  const [includeIncludedAngle, setIncludeIncludedAngle] = useState<boolean>(false);

  const [w, h] = flat.box.max, m = Math.max(w, h) * 0.06 + 2;
  const isCutOnly = profile === 'cut-only';
  const showBendLines = !isCutOnly && includeBendLines;
  const showBendNotes = !isCutOnly && includeBendNotes;

  const onProfileChange = (next: FlatPatternDxfProfile) => {
    setProfile(next);
    if (next === 'cut-only') {
      setIncludeBendLines(false);
      setIncludeBendNotes(false);
      setIncludeIncludedAngle(false);
    } else if (next === 'shop') {
      setIncludeBendLines(true);
      setIncludeBendNotes(true);
      setIncludeIncludedAngle(true);
    } else {
      setIncludeBendLines(true);
      setIncludeBendNotes(true);
      setIncludeIncludedAngle(false);
    }
  };

  const dxfOptions = (): FlatPatternDxfOptions => {
    if (profile === 'cut-only') return { profile: 'cut-only' };
    if (profile === 'default' && includeBendLines && includeBendNotes && !includeIncludedAngle) return {};
    return {
      profile,
      includeBendLines,
      includeBendNotes,
      includeIncludedAngle,
    };
  };

  const exportDxf = () => {
    const suffix = profile === 'default' ? '' : `-${profile}`;
    downloadBytes(writeDxf(flatPatternDxf(flat, dxfOptions()), { version }).bytes, `${name}-flat${suffix}.dxf`, 'image/vnd.dxf');
  };

  const bendFontSize = Math.max(w, h) / 42;
  const formFontSize = Math.max(w, h) / 46;
  const labelInputs: FlatPatternLabelInput[] = [];
  if (showBendNotes) {
    flat.bends.forEach((b, k) => {
      const owner = bendActions.find(action => action.bend === b);
      const [p, q] = b.centre;
      const mid = b.arc
        ? [(b.arc.start[0] + b.arc.end[0]) / 2, (b.arc.start[1] + b.arc.end[1]) / 2]
        : [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const incl = typeof b.includedAngle === 'number' ? b.includedAngle : includedBendAngle(b.angle);
      const noteText = includeIncludedAngle
        ? `${owner ? owner.featureId + ' · ' : ''}${b.direction.toUpperCase()} BEND ${fDeg(b.angle)}° (INCL ${fDeg(incl)}°) R${f2(b.radius)}`
        : `${owner ? owner.featureId + ' · ' : ''}${b.direction.toUpperCase()} ${fDeg(b.angle)}° R${f2(b.radius)}`;
      labelInputs.push({ id: `bend-${k}`, x: mid[0], y: h - mid[1], text: noteText, fontSize: bendFontSize });
    });
    (flat.forms ?? []).forEach((fm, k) => {
      const text = `FORM ${fm.direction.toUpperCase()} · ${fm.endCondition.toUpperCase()} ${f2(fm.width)}×${f2(fm.depth)}`;
      labelInputs.push({ id: `form-${k}`, x: fm.labelAt[0], y: h - fm.labelAt[1], text, fontSize: formFontSize });
    });
  }
  const placedLabels = layoutFlatPatternLabels(labelInputs);

  return <div className="toast card recovery flat-pattern" role="dialog" aria-label="Flat pattern">
    <Icon name="straighten" className="accent" />
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className="toast-title">Flat pattern · {name}</div>
      <div className="toast-hint">{f2(w)} × {f2(h)} mm · {flat.bends.length} bend{flat.bends.length === 1 ? '' : 's'} · T {f2(flat.thickness)} mm, K {flat.kFactor ?? 'by bend table'} · seen from {flat.fixedFace}</div>
      {onEditSharedRules && <div className="toast-hint">All bends use this profile’s shared thickness, inner radius and K-factor or bend table.
        <Button variant="ghost" onClick={onEditSharedRules}>Edit shared sheet rules</Button>
      </div>}
      {bendActions.length > 0 && <div aria-label="Flange bend sources">
        {bendActions.map(action => <div className="toast-hint" key={action.featureId} aria-label={`Bend source ${action.featureId}`}>
          <span>{action.featureId} · Radius: {action.radiusSource} · {action.ruleSource}</span>
          <Button variant="ghost" disabled={action.disabled} onClick={action.onEdit} aria-label={`Open Flange ${action.featureId} in History`}>Open in History</Button>
          <Button variant="ghost" disabled={action.disabled} onClick={action.onEditRules} aria-label={`Open sheet rules for ${action.featureId} in History`}>Open sheet rules in History</Button>
        </div>)}
      </div>}
      <svg aria-label="Flat pattern drawing" viewBox={`${f2(-m)} ${f2(-m)} ${f2(w + 2 * m)} ${f2(h + 2 * m)}`} style={{ width: '100%', maxHeight: '42vh', margin: '8px 0', background: 'var(--surface-2, transparent)' }}>
        <path d={flat.loops.map(l => flatLoopPath(l.segments, h)).join('')} fillRule="evenodd" fill="currentColor" fillOpacity={0.08} stroke="currentColor" strokeWidth={Math.max(w, h) / 400} />
        {flat.bends.map((b, k) => {
          const owner = bendActions.find(action => action.bend === b);
          const [p, q] = b.centre, up = b.direction === 'up', mid = b.arc
            ? [(b.arc.start[0] + b.arc.end[0]) / 2, (b.arc.start[1] + b.arc.end[1]) / 2]
            : [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          const incl = typeof b.includedAngle === 'number' ? b.includedAngle : includedBendAngle(b.angle);
          const noteText = includeIncludedAngle
            ? `${owner ? owner.featureId + ' · ' : ''}${b.direction.toUpperCase()} BEND ${fDeg(b.angle)}° (INCL ${fDeg(incl)}°) R${f2(b.radius)}`
            : `${owner ? owner.featureId + ' · ' : ''}${b.direction.toUpperCase()} ${fDeg(b.angle)}° R${f2(b.radius)}`;
          let bendGeom: ReactNode = null;
          if (showBendLines) {
            if (b.arc) {
              const a0 = Math.atan2(b.arc.start[1] - b.arc.center[1], b.arc.start[0] - b.arc.center[0]);
              const a1 = Math.atan2(b.arc.end[1] - b.arc.center[1], b.arc.end[0] - b.arc.center[0]);
              let sw = a1 - a0;
              if (b.arc.ccw) { while (sw <= 0) sw += 2 * Math.PI; } else { while (sw >= 0) sw -= 2 * Math.PI; }
              const arcD = `M${f2(b.arc.start[0])} ${f2(h - b.arc.start[1])}A${f2(b.arc.radius)} ${f2(b.arc.radius)} 0 ${Math.abs(sw) > Math.PI ? 1 : 0} ${b.arc.ccw ? 0 : 1} ${f2(b.arc.end[0])} ${f2(h - b.arc.end[1])}`;
              bendGeom = <path d={arcD} fill="none" stroke={up ? '#3fb950' : '#f85149'} strokeWidth={Math.max(w, h) / 400} strokeDasharray={`${f2(Math.max(w, h) / 80)} ${f2(Math.max(w, h) / 160)}`} />;
            } else {
              bendGeom = <line x1={f2(p[0])} y1={f2(h - p[1])} x2={f2(q[0])} y2={f2(h - q[1])} stroke={up ? '#3fb950' : '#f85149'} strokeWidth={Math.max(w, h) / 400} strokeDasharray={`${f2(Math.max(w, h) / 80)} ${f2(Math.max(w, h) / 160)}`} />;
            }
          }
          const bendLabelPos = placedLabels.get(`bend-${k}`);
          return <g key={k} aria-label={owner ? `Bend ${b.direction}, Flange ${owner.featureId}` : `Bend ${b.direction}`}>
            {bendGeom}
            {showBendNotes && <text x={f2(bendLabelPos?.x ?? mid[0])} y={f2(bendLabelPos?.y ?? (h - mid[1]))} fontSize={f2(bendFontSize)} textAnchor="middle" fill={up ? '#3fb950' : '#f85149'} dy="-0.4em">{noteText}</text>}
          </g>;
        })}
        {(flat.forms ?? []).map((fm, k) => {
          const color = fm.direction === 'up' ? '#58a6ff' : '#d29922';
          const centerPath = flatOpenPath(fm.centerline, h);
          const outlinePath = fm.outline.map(segs => flatLoopPath(segs, h)).join('');
          const lancePath = (fm.lanceCuts ?? []).map(segs => flatOpenPath(segs, h)).join('');
          const formLabelPos = placedLabels.get(`form-${k}`);
          return <g key={`form-${k}`} aria-label={`Form ${fm.id} ${fm.endCondition} ${fm.direction}`}>
            {outlinePath && <path d={outlinePath} fill={color} fillOpacity={0.12} stroke={color} strokeWidth={Math.max(w, h) / 450} />}
            {centerPath && <path d={centerPath} fill="none" stroke={color} strokeWidth={Math.max(w, h) / 500} strokeDasharray={`${f2(Math.max(w, h) / 100)} ${f2(Math.max(w, h) / 140)}`} />}
            {lancePath && <path d={lancePath} fill="none" stroke="#f85149" strokeWidth={Math.max(w, h) / 380} />}
            {showBendNotes && <text x={f2(formLabelPos?.x ?? fm.labelAt[0])} y={f2(formLabelPos?.y ?? (h - fm.labelAt[1]))} fontSize={f2(formFontSize)} textAnchor="middle" fill={color} dy="-0.4em">{`FORM ${fm.direction.toUpperCase()} · ${fm.endCondition.toUpperCase()} ${f2(fm.width)}×${f2(fm.depth)}`}</text>}
          </g>;
        })}
      </svg>
      {flat.bends.length > 0 && (
        <div role="list" aria-label="Flat bend angles" style={{ marginBottom: 6, fontSize: 11, opacity: 0.9 }}>
          {flat.bends.map((b, k) => {
            const th = b.angle * Math.PI / 180;
            const hasIncluded = b.angle <= 180 + 1e-6;
            const incl = hasIncluded ? (typeof b.includedAngle === 'number' ? b.includedAngle : includedBendAngle(b.angle)) : null;
            const ba = bendAllowance(th, b.radius, flat.thickness, b.kFactor);
            const bd = bendDeduction(th, b.radius, flat.thickness, b.kFactor);
            return (
              <div key={k} role="listitem" data-bend-row={b.name}>
                <b>{b.name}</b> · {b.direction.toUpperCase()} · Bend {fDeg(b.angle)}°{incl !== null ? ` · Included ${fDeg(incl)}°` : ''} · R{f2(b.radius)} · K {f2(b.kFactor)} · BA {f2(ba)}{Number.isFinite(bd) ? ` · BD ${f2(bd)}` : ''}
                {b.table ? ` · ${b.table.table} row ${b.table.rows.join(', ')}${b.table.estimate ? ' (estimate)' : ''}` : ''}
              </div>
            );
          })}
        </div>
      )}
      {(flat.forms ?? []).length > 0 && (
        <div role="list" aria-label="Flat formed features" style={{ marginBottom: 6, fontSize: 11, opacity: 0.9 }}>
          {(flat.forms ?? []).map((fm, k) => (
            <div key={k} role="listitem" data-form-row={fm.id}>
              Form <b>{fm.id}</b>: {fm.endCondition} bead {f2(fm.width)} × {f2(fm.depth)} mm · depth {fm.direction.toUpperCase()} · {fm.closed ? 'closed loop' : 'open path'}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2" style={{ marginBottom: 6 }}>
        <NativeSelect
          className={CONTROL}
          aria-label="Flat DXF profile"
          value={profile}
          onChange={e => onProfileChange(e.target.value as FlatPatternDxfProfile)}
          title="Default keeps legacy OUTLINE; Shop separates OUTER_CUT / INNER_CUT + bend/included angles; Cut-only omits bend lines and notes"
        >
          <option value="default">Default (OUTLINE)</option>
          <option value="shop">Shop (OUTER/INNER + Incl)</option>
          <option value="cut-only">Cut-only (no bends/notes)</option>
        </NativeSelect>
        <label className="inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap cursor-pointer">
          <input type="checkbox" className={TICK} aria-label="Include bend lines" checked={showBendLines} disabled={isCutOnly} onChange={e => setIncludeBendLines(e.target.checked)} />
          <span>Bend lines</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap cursor-pointer">
          <input type="checkbox" className={TICK} aria-label="Include bend notes" checked={showBendNotes} disabled={isCutOnly} onChange={e => setIncludeBendNotes(e.target.checked)} />
          <span>Bend notes</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap cursor-pointer">
          <input type="checkbox" className={TICK} aria-label="Include included angle" checked={includeIncludedAngle} disabled={isCutOnly || !includeBendNotes} onChange={e => setIncludeIncludedAngle(e.target.checked)} />
          <span>Included angle</span>
        </label>
      </div>
      <div className="toast-hint" role="note" aria-label="Flat DXF role boundary" style={{ marginBottom: 6 }}>
        Bend angle = rotation from flat; Included angle = 180° − bend angle. DXF cut layers (OUTER_CUT / INNER_CUT) and entity order are descriptive only — not a CAM toolpath guarantee.
      </div>
      <div className="flex flex-wrap gap-1">
        <Button variant="default" aria-label="Export flat DXF" onClick={exportDxf} title="Export flat DXF in mm using the selected profile and options">DXF</Button>
        <NativeSelect className={CONTROL} aria-label="Flat DXF version" value={version} onChange={e => setVersion(e.target.value as DxfVersion)} title="DXF 2000, or R12 for older programs">
          <option value="AC1015">2000</option><option value="AC1009">R12</option>
        </NativeSelect>
        <Button variant="ghost" aria-label="Close the flat pattern" onClick={onClose}>Close</Button>
      </div>
    </div>
  </div>;
}
