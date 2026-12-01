import { canRecordOpenSplineFitPointDraft, isOpenSplineFitPointChange } from '../sketch/openSplineFitPointHistory';
import { canRecordOpenArcRadiusDraft, isOpenArcRadiusChange } from '../sketch/openArcRadiusHistory';
import { slotEndpoint } from '../sketch/slotEndpoint';
import { canEditOpenPolylineTerminalDraft, openPolylineTerminalLength } from '../sketch/openPolylineTerminalLength';
import { canEditOpenLineLength, openLineLength } from '../sketch/openLineLength';
import { slotWidth } from '../sketch/slotWidth';
import { slotCentre } from '../sketch/slotCentre';
import { VertexPlaneSummary } from './VertexPlaneSummary';
import type { CoordinateIntent } from '../sketch/coordinateFeedback';
import { SketchRefusalDiagnostic, SketchSolverDiagnostics } from './sketchPresentation';
import { sketchStatus } from './sketchSettledStatus';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { featureLabel } from '@barocss/cad-model/doc';
import { constructionPlaneIndices } from '@barocss/cad-model/engine';
import { bezierError, wellFormedBezier } from '@barocss/cad-model/sketch/bezier';
import { useEffect, useMemo, useState, type ChangeEvent, type ReactNode } from 'react';
import type { SketchAnchor, SketchShape, SketchState } from '../viewport/Viewport';
import { arcOf, arcPairs, canBeTangent, inferredHV, radiusToBulge, samePair, type ArcPair, type P2 } from '@barocss/cad-model/sketch/profile';
import { isSettled, solveShape, type EditRefusalClassification, type SketchPick } from '@barocss/cad-model/sketch/rules';
import { respline, splineAutoHandles, splineEditError, splineMatches, type SplineDef } from '@barocss/cad-model/sketch/spline';
import { ellipseMatches, type EllipseDef } from '@barocss/cad-model/sketch/ellipse';
import { applyEllipse, ellipseConstraintRows } from './ellipsePanel';
import { liveBand } from '@barocss/cad-model/sketch/band';
import { ConstraintTools } from './ConstraintTools';
import { SketchOutlineTranslation } from './SketchOutlineTranslation';
import { SketchOutlineMirror } from './SketchOutlineMirror';
import { SketchOutlineRotation } from './SketchOutlineRotation';
import { SketchMobility } from './SketchMobility';
import type { ConstraintInspectionStore } from '../sketch/constraintInspection';
import { canActivateDraftOutline, sketchCutInputs } from '../app/sketchControls';
import { CONTROL, FIELD, NUM } from './panelStyles';
import { InfoTip } from './InfoTip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

type Polygon = Extract<SketchShape, { kind: 'polygon' }>;
const NONE: SketchPick[] = [];

/**
 * Numbers drive the profile. Closed outlines are solved by the kernel's numerical sketch solver:
 * point 1 is anchored, drawn H/V edges stay H/V, typed lengths and radii become locked dimensions and
 * tangent joints stay tangent. The app settles every edit (see sketch/settle.ts) and reports `error`. O16: the contents
 * on shadcn (Input, NativeSelect, Button, FIELD); the shell (its title) and the chip toggles are the studio's.
 */
export function SketchPanel({ sketch, constraintInspection, constraintDocument, toolLabel, error, errorClassification, coordinateFeedback, finishError, onEditEllipseAxes, conflictIds, onActivateOutline, referencePicker, toolControls, onShape, onDrivingDimension, onPlace, onUi, outlineTools, onBand, onTransformOutline }: { sketch: SketchState; constraintInspection: ConstraintInspectionStore; constraintDocument: StudioDoc; toolLabel: string; error: string | null; errorClassification?: EditRefusalClassification; coordinateFeedback?: string | null; finishError?: string | null; conflictIds?: readonly string[]; onActivateOutline?(index: number): void; referencePicker?: ReactNode; toolControls?: ReactNode; onShape(shape: SketchShape | null, coordinate?: CoordinateIntent, origin?: { kind: 'open-line-length' | 'open-arc-radius' | 'open-spline-fit-point'; source: SketchShape; doc: StudioDoc }): void; onPlace?(kind: SketchAnchor['kind'], offset: number, angle?: number, planeRef?: number): void;
  onTransformOutline?(owner: SketchState, doc: StudioDoc, candidate: SketchShape): boolean;
  onEditEllipseAxes?(): boolean;
  onDrivingDimension?(source: Polygon, field: 'lengths' | 'radii', edge: number, value: number): boolean;
  /** Sets the picked outline entities or the dimension being edited in the viewport. */
  onUi?(patch: Pick<SketchState, 'picked' | 'editDim'>): void;
  /** Independently owned outline/offset tools, composed without forwarding their actions. */
  outlineTools?: ReactNode;
  /** B1: Make band from the picked shapes (offset, width mm; no width: filled), edit the band's offset / width (`width: null`: filled), remove it (the sources stay construction). */
  onBand?: { make(offset: number, width?: number): void; edit(patch: { offset?: number; width?: number | null }): void; remove(): void } }) {
  const [splineError, setSplineError] = useState<string | null>(null);
  const s = sketch.shape;
  const [blankField, setBlankField] = useState<{ id: string; owner: SketchShape | SketchState } | null>(null);
  const [edgeDraft, setEdgeDraft] = useState<{ owner: SketchShape; index: number; text: string } | null>(null);
  // Undo can restore a previously rendered outline or placement draft.
  if (blankField && blankField.owner !== s && blankField.owner !== sketch) setBlankField(null);
  if (edgeDraft && edgeDraft.owner !== s) setEdgeDraft(null);
  const openLineEditable = canEditOpenLineLength(s) && !sketch.association && !sketch.band && !sketch.anchor?.face?.linkSource;
  const terminalLineEditable = canEditOpenPolylineTerminalDraft(sketch);
  const outlines = onActivateOutline ? sketchCutInputs(sketch).shapes.flatMap((shape, index) =>
    canActivateDraftOutline(shape) ? [{ shape, index }] : []) : [];
  const activeOutline = outlines.find(outline => outline.shape === s)?.index ?? '';
  // A refusal belongs to the shape it was made on.
  useEffect(() => setSplineError(null), [s]);
  const liveNumber = (id: string, value: number, set: (v: number) => void, owner: SketchShape | SketchState | null = s) => ({
    value: blankField?.owner === owner && blankField?.id === id ? '' : round(value),
    onChange(event: ChangeEvent<HTMLInputElement>) {
      const value = event.currentTarget.value;
      if (value === '') {
        if (owner) setBlankField({ id, owner });
        return;
      }
      const next = Number(value);
      if (!Number.isFinite(next)) return;
      setBlankField(null);
      set(next);
    },
    onBlur() {
      setBlankField(current => current?.id === id && current.owner === owner ? null : current);
    },
  });
  const num = (id: string, label: string, value: number, set: (v: number) => void, min?: number) => (
    <label className={FIELD} key={id}><span>{label}</span>
      <span className={NUM}><Input id={'sk-' + id} type="number" step="any" min={min} {...liveNumber(id, value, set)} /><em>mm</em></span>
    </label>);
  const solved = useMemo(() => isSettled(s) ? solveShape(s) : null, [s]);
  const status = sketchStatus(s, solved, sketch.tool);
  // A matching ellipse is edited by its definition: its 192 outline points, joints and arc pairs are not listed, and its constraint list is one summary row (plus any non-arc constraint).
  const ell = s?.kind === 'polygon' && !!s.ellipse && !s.pending && ellipseMatches(s);
  const constraints = s && !isSettled(s) ? (ell ? ellipseConstraintRows(inferred(s)) : inferred(s)) : [];

  const lock = (poly: Polygon, key: 'lengths' | 'radii', i: number, value: number | null) => {
    if (value !== null && poly[key]?.[i] === value) return;
    if (value !== null && onDrivingDimension?.(poly, key, i, value)) return;
    const next = { ...(poly[key] ?? {}) };
    if (value === null) delete next[i]; else next[i] = value;
    onShape({ ...poly, [key]: next });
  };
  /** An open chain has no solve yet: its arc radius reshapes the bulge directly. */
  const bendOpenArc = (poly: Polygon, i: number, r: number) => {
    const n = poly.points.length, bulges = [...(poly.bulges ?? poly.points.map(() => 0))];
    const b = radiusToBulge(poly.points[i] as P2, poly.points[(i + 1) % n] as P2, r, Math.sign(bulges[i]));
    if (b === null) return;
    const nextBulge = Math.abs(bulges[i]) > 1 ? 1 / b : b; // keep a major arc major
    if (!Number.isFinite(nextBulge)) return;
    bulges[i] = nextBulge;
    const next = { ...poly, bulges };
    if (sketch.shape === poly && canRecordOpenArcRadiusDraft(sketch)) {
      if (poly.bulges?.[i] === bulges[i]) return;
      if (isOpenArcRadiusChange(poly, next)) {
        onShape(next, undefined, { kind: 'open-arc-radius', source: poly, doc: constraintDocument });
        return;
      }
    }
    onShape(next);
  };
  const togglePair = (poly: Polygon, key: 'equalRadii' | 'concentric', pair: ArcPair) => {
    const list = poly[key] ?? [];
    onShape({ ...poly, [key]: list.some(p => samePair(p, pair)) ? list.filter(p => !samePair(p, pair)) : [...list, pair] });
  };
  const toggleTangent = (poly: Polygon, j: number) => {
    const t = poly.tangents ?? [];
    onShape({ ...poly, tangents: t.includes(j) ? t.filter(x => x !== j) : [...t, j].sort((a, b) => a - b) });
  };

  return (
    <aside className="card props sk-panel" aria-label="Sketch">
      <div className="card-title">SKETCH · {toolLabel}{sketch.base ? ' · on face' : ''}</div>
      {sketch.associationDetached && <p role="status">Link detached by a geometry or plane edit. This profile is now a snapshot.</p>}
      {onPlace && (() => {
        const anchor = sketch.anchor ?? { kind: 'xy' as const, offset: 0 };
        const planes = constructionPlaneIndices(constraintDocument.nodes);
        const selectValue = anchor.kind === 'construction' && anchor.planeRef !== undefined ? `plane:${anchor.planeRef}` : anchor.kind;
        const handleSelect = (raw: string) => {
          if (raw.startsWith('plane:')) {
            onPlace('construction', anchor.offset, anchor.angle, Number(raw.slice(6)));
          } else {
            onPlace(raw as SketchAnchor['kind'], anchor.offset, anchor.angle);
          }
        };
        return <div className="sk-plane">
          <label className={FIELD}><span>Plane</span>
            <NativeSelect className={CONTROL} aria-label="Sketch plane" value={selectValue} onChange={e => handleSelect(e.target.value)}>
              {anchor.face && <option value="face">Selected face</option>}
              {anchor.vertexPlane && <option value="vertices">Selected vertices</option>}
              {anchor.midpointPlane && <option value="midpoint">Face midpoint</option>}
              {planes.map(idx => (
                <option key={`plane:${idx}`} value={`plane:${idx}`}>
                  {featureLabel(constraintDocument.nodes[idx], idx, constraintDocument.nodes)}
                </option>
              ))}
              <option value="xy">XY (top)</option><option value="xz">XZ (front)</option><option value="yz">YZ (right)</option>
            </NativeSelect></label>
          <label className={FIELD}><span>Offset</span>
            <span className={NUM}><Input aria-label="Plane offset" type="number" step="any"
              {...liveNumber('plane-offset', anchor.offset, value => {
                if (Math.abs(value) <= 10000) onPlace(anchor.kind, value, anchor.angle, anchor.planeRef);
              }, sketch)} /><em>mm</em></span></label>
          <label className={FIELD}><span>Angle</span>
            <span className={NUM}><Input aria-label="Plane angle" type="number" step={5} min={-89} max={89}
              {...liveNumber('plane-angle', anchor.angle ?? 0, value => {
                if (Math.abs(value) < 90) onPlace(anchor.kind, anchor.offset, value, anchor.planeRef);
              }, sketch)} /><em>°</em></span></label>
        </div>;
      })()}
      <VertexPlaneSummary anchor={sketch.anchor} plane={sketch.plane} />
      {outlines.length > 1 &&
        <label className={FIELD}><span>Active outline</span>
          <NativeSelect className={CONTROL} aria-label="Active outline" value={activeOutline}
            onChange={event => onActivateOutline?.(Number(event.target.value))}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
            {activeOutline === '' && <option disabled value="">Choose outline</option>}
            {outlines.map(({ index }) => <option key={index} value={index}>Outline {index + 1}</option>)}
          </NativeSelect>
        </label>}
      {referencePicker}
      {toolControls}
      {s && !finishError && <div className={'sk-status' + (status.warn ? ' open' : '')} role="status"><i />{status.text}</div>}
      {!finishError && !error && !splineError && coordinateFeedback && <div className="sk-status open" role="status" aria-label="Coordinate input result">{coordinateFeedback}</div>}
      {(finishError ?? error ?? splineError) && <div className="sk-status open" role="alert" data-refusal-kind={!finishError && !splineError ? errorClassification : undefined}><i />{finishError ?? error ?? splineError}
        {!finishError && error && ell && onEditEllipseAxes && <button type="button" className="ghost" data-sketch-action
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
          onClick={event => {
            if (!onEditEllipseAxes()) return;
            const input = event.currentTarget.closest('aside')?.querySelector<HTMLInputElement>('[aria-label="Ellipse"] input[aria-label="Rx"]');
            input?.focus(); input?.select();
          }}>Edit ellipse axes</button>}
      </div>}
      {!finishError && !splineError && error && errorClassification && <SketchRefusalDiagnostic refusal={{
        classification: errorClassification,
        reason: error,
        ...(conflictIds?.length ? { conflictIds } : {}),
      }} />}
      {s && <SketchMobility owner={sketch} inspection={constraintInspection}
        onDimEdit={editDim => onUi?.({ editDim })} />}
      {s?.kind === 'rectangle' && (() => {
        const x0 = Math.min(s.a[0], s.b[0]), y0 = Math.min(s.a[1], s.b[1]), w = Math.abs(s.b[0] - s.a[0]), h = Math.abs(s.b[1] - s.a[1]);
        const put = (nx: number, ny: number, nw: number, nh: number) => onShape({ kind: 'rectangle', a: [nx, ny], b: [nx + nw, ny + nh] });
        return <>{num('x', 'Corner X', x0, v => put(v, y0, w, h))}{num('y', 'Corner Y', y0, v => put(x0, v, w, h))}
          {num('width', 'Width', w, v => put(x0, y0, Math.max(0.5, v), h), 0.5)}{num('height', 'Height', h, v => put(x0, y0, w, Math.max(0.5, v)), 0.5)}</>;
      })()}
      {s?.kind === 'circle' && <>
        {num('cx', 'Centre X', s.c[0], v => onShape({ ...s, c: [v, s.c[1]] }))}{num('cy', 'Centre Y', s.c[1], v => onShape({ ...s, c: [s.c[0], v] }))}
        {num('diameter', 'Diameter', s.r * 2, v => onShape({ ...s, r: Math.max(0.25, v / 2) }), 0.5)}</>}
      {s?.kind === 'slot' && (() => {
        const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]), angle = Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]) * 180 / Math.PI;
        const put = (len: number, deg: number) => onShape(slotEndpoint(s, len, deg));
        return <>{num('slot-x', 'Centre X', s.a[0], v => onShape(slotCentre(s, 0, v)))}{num('slot-y', 'Centre Y', s.a[1], v => onShape(slotCentre(s, 1, v)))}
          {num('slot-length', 'Length', l, v => put(Math.max(0.5, v), angle), 0.5)}
          <label className={FIELD}><span>Angle</span><span className={NUM}><Input id="sk-slot-angle" type="number" step="any"
            {...liveNumber('slot-angle', angle, deg => put(l, deg))} /><em>°</em></span></label>
          {num('slot-width', 'Width', s.r * 2, v => onShape(slotWidth(s, v)), 0.5)}</>;
      })()}
      {s?.kind === 'polygon' && !ell && <div className="pts pts-4" role="group" aria-label="Outline points" style={{ gridTemplateColumns: '18px minmax(0, 1fr) minmax(0, 1fr) minmax(112px, 1.1fr)' }}>
        <span /><span>X</span><span>Y</span><span>Edge</span>
        {s.points.map((p, i) => {
          const n = s.points.length, b = s.bulges?.[i] ?? 0, hasEdge = s.closed || i < n - 1;
          const q = s.points[(i + 1) % n], edge = b ? arcOf(p as P2, q as P2, b).radius : Math.hypot(q[0] - p[0], q[1] - p[1]);
          const driving = b ? s.radii?.[i] : s.lengths?.[i];
          const locked = driving !== undefined;
          return [
            <span key={'n' + i}>{i + 1}</span>,
            ...([0, 1] as const).map(k => {
              const id = `point-${i}-${k}`;
              return <Input key={id} type="number" step="any" aria-label={`Point ${i + 1} ${'XY'[k]}`}
                {...liveNumber(id, p[k], v => {
                  const lengths = { ...(s.lengths ?? {}) };
                  delete lengths[i];
                  delete lengths[(i - 1 + n) % n];
                  onShape({ ...s, points: movePoint(s.points, i, k, v, s.closed), lengths }, { source: s, point: i, axis: k, requested: v });
                })} />;
            }),
            hasEdge ? <span key={'e' + i} className="edge-cell">{b ? <em>R</em> : null}
              <Input id={'sk-' + (b ? 'rad' : 'len') + i} type="number" step="any" min={0.5} className={locked ? 'locked' : ''} value={edgeDraft?.owner === s && edgeDraft.index === i ? edgeDraft.text : (driving ?? round(edge))}
                aria-label={b ? `Arc ${i + 1} radius` : `Edge ${i + 1} length`}
                readOnly={!s.closed && !b && !openLineEditable && !(terminalLineEditable && i === s.points.length - 2)}
                title={!s.closed && !b ? openLineEditable ? 'Moves second point along line (unlocked)' : terminalLineEditable && i === s.points.length - 2 ? 'Moves last point along segment (unlocked)' : 'Read-only segment on open polyline' : locked ? `Locked ${b ? 'radius' : 'length'} · clear to unlock` : `Type ${b ? 'radius' : 'length'} + Enter to lock`}
                onKeyDown={e => {
                  // Enter locks the value as shown instead of finishing the sketch.
                  if (e.key !== 'Enter' || !s.closed) return;
                  e.preventDefault(); e.stopPropagation();
                  const raw = e.currentTarget.value.trim();
                  setEdgeDraft(null);
                  if (raw === '') { lock(s, b ? 'radii' : 'lengths', i, null); return; }
                  const nVal = Number(raw);
                  if (Number.isFinite(nVal) && nVal > 0) lock(s, b ? 'radii' : 'lengths', i, nVal);
                }}
                onBlur={() => {
                  if (edgeDraft?.owner === s && edgeDraft.index === i) {
                    const empty = edgeDraft.text.trim() === '';
                    setEdgeDraft(null);
                    if (empty && s.closed) lock(s, b ? 'radii' : 'lengths', i, null);
                  }
                }}
                onChange={e => {
                  const text = e.target.value;
                  setEdgeDraft({ owner: s, index: i, text });
                  if (text === '') return;
                  const v = Number(text); if (!Number.isFinite(v) || v <= 0) return;
                  if (s.closed) lock(s, b ? 'radii' : 'lengths', i, v); else if (b) bendOpenArc(s, i, v); else if (openLineEditable) { const next = openLineLength(s, v); if (next && next !== s) onShape(next, undefined, { kind: 'open-line-length', source: s, doc: constraintDocument }); } else if (terminalLineEditable && i === s.points.length - 2) { const next = openPolylineTerminalLength(s, v); if (next && next !== s) onShape(next, undefined, { kind: 'open-line-length', source: s, doc: constraintDocument }); }
                }} /></span> : <span key={'e' + i} />,
          ];
        })}
      </div>}
      {s?.kind === 'polygon' && !s.closed && !openLineEditable && s.points.some((_, i) => i < s.points.length - 1 && !(s.bulges?.[i] ?? 0)) && (
        <div className="cad-scope-row muted small">
          <span>Open polyline</span>
          <InfoTip title="Open polyline length" desc="Only the last segment of an unconstrained straight polyline is editable." auditId="sketch-open-polyline-help" />
        </div>
      )}
      {s?.kind === 'bezier' && wellFormedBezier(s) && <BezierSection key={`${sketch.editNode ?? 'new'}:${sketch.activeOutlineIndex ?? 'active'}`} s={s} onShape={onShape} onError={setSplineError} />}
      {s?.kind === 'polygon' && s.ellipse && ell && <EllipseSection s={s} def={s.ellipse} onShape={onShape} onError={setSplineError} />}
      {s?.kind === 'polygon' && s.spline && sketch.tool !== 'spline' && !s.pending && splineMatches(s) && <SplineSection s={s} def={s.spline} onShape={onShape} onFitShape={next => { if (canRecordOpenSplineFitPointDraft(sketch) && isOpenSplineFitPointChange(s, next)) onShape(next, undefined, { kind: 'open-spline-fit-point', source: s, doc: constraintDocument }); else onShape(next); }} onError={setSplineError} />}
      {s?.kind === 'polygon' && !ell && s.closed && !s.pending && s.points.some((_, j) => canBeTangent(s.points as P2[], s.bulges, j)) && <>
        <div className="card-title" style={{ marginTop: 10 }}>TANGENCY</div>
        <div className="tangents" role="group" aria-label="Tangent joints">
          {s.points.map((_, j) => canBeTangent(s.points as P2[], s.bulges, j) && (
            <button key={j} type="button" className={'chip' + (s.tangents?.includes(j) ? ' on' : '')} aria-pressed={!!s.tangents?.includes(j)}
              aria-label={`Tangent at point ${j + 1}`} onClick={() => toggleTangent(s, j)}>T · {j + 1}</button>))}
        </div></>}
      {s?.kind === 'polygon' && !ell && s.closed && !s.pending && arcPairs(s.bulges).length > 0 && <>
        <div className="card-title" style={{ marginTop: 10 }}>ARC PAIRS</div>
        <div className="arc-pairs" role="group" aria-label="Arc pairs">
          {arcPairs(s.bulges).map(pair => {
            const on = (key: 'equalRadii' | 'concentric') => !!s[key]?.some(p => samePair(p, pair));
            const name = `arcs ${pair[0] + 1} and ${pair[1] + 1}`;
            return <div className="arc-pair" key={pair.join('_')}><span>Arc {pair[0] + 1} · Arc {pair[1] + 1}</span>
              <button type="button" className={'chip' + (on('equalRadii') ? ' on' : '')} aria-pressed={on('equalRadii')} aria-label={`Equal radius for ${name}`}
                title="Same radius" onClick={() => togglePair(s, 'equalRadii', pair)}>= R</button>
              <button type="button" className={'chip' + (on('concentric') ? ' on' : '')} aria-pressed={on('concentric')} aria-label={`Concentric ${name}`}
                title="Same centre" onClick={() => togglePair(s, 'concentric', pair)}>◎</button></div>;
          })}
        </div></>}
      {isSettled(s) && <ConstraintTools shape={s} owner={sketch} solved={solved?.ok ? solved : undefined} conflictIds={conflictIds} documentScope={constraintDocument} inspection={constraintInspection} picked={sketch.picked ?? NONE} onShape={onShape}
        onPicked={picked => onUi?.({ picked })} onEditDim={editDim => onUi?.({ editDim })} />}
      {constraints.length > 0 && <>
        <div className="card-title" style={{ marginTop: 10 }}>CONSTRAINTS · {constraints.length}</div>
        {constraints.map((c, i) => <div className="kv" key={i}>{c.label}<b>{c.detail}</b></div>)}
      </>}
      {solved?.ok && <SketchSolverDiagnostics rank={solved.rank} dof={solved.dof} rows={solved.rows} diagnostics={solved.diagnostics} />}
      {onBand && (sketch.tool === 'band' || sketch.band) && <BandSection sketch={sketch} {...onBand} />}
      {onTransformOutline && <SketchOutlineTranslation sketch={sketch} doc={constraintDocument} onApply={onTransformOutline} />}
      {onTransformOutline && <SketchOutlineRotation sketch={sketch} doc={constraintDocument} onApply={onTransformOutline} />}
      {onTransformOutline && <SketchOutlineMirror sketch={sketch} doc={constraintDocument} onApply={onTransformOutline} />}
      {outlineTools}
    </aside>
  );
}


function inferred(s: SketchShape) {
  if (s.kind === 'bezier') return [];
  if (s.kind === 'rectangle') return [{ label: 'Horizontal', detail: '2 edges' }, { label: 'Vertical', detail: '2 edges' }, { label: 'Perpendicular', detail: '4 corners' }];
  if (s.kind === 'circle') return [{ label: 'Diameter', detail: 'Ø' + round(s.r * 2) }];
  if (s.kind === 'slot') return [{ label: 'Tangent', detail: '4 joints' }, { label: 'Equal radius', detail: 'both ends' }];
  const out: { label: string; detail: string }[] = [];
  const straightEdges = s.points.map((_, i) => !(s.bulges?.[i] ?? 0));
  if (s.closed) out.push({ label: 'Anchor', detail: 'point 1' });
  const n = s.points.length, { h, v } = inferredHV(s.points as P2[], s.bulges);
  for (const i of h) if ((s.closed || i < n - 1) && straightEdges[i]) out.push({ label: 'Horizontal', detail: `edge ${i + 1}` });
  for (const i of v) if ((s.closed || i < n - 1) && straightEdges[i]) out.push({ label: 'Vertical', detail: `edge ${i + 1}` });
  for (const [i, l] of Object.entries(s.lengths ?? {})) out.push({ label: 'Length', detail: `edge ${Number(i) + 1} = ${round(l)}` });
  for (const [i, r] of Object.entries(s.radii ?? {})) out.push({ label: 'Radius', detail: `arc ${Number(i) + 1} = R${round(r)}` });
  for (const j of s.tangents ?? []) out.push({ label: 'Tangent', detail: `point ${j + 1}` });
  for (const [a, b] of s.equalRadii ?? []) out.push({ label: 'Equal radius', detail: `arc ${a + 1} = arc ${b + 1}` });
  for (const [a, b] of s.concentric ?? []) out.push({ label: 'Concentric', detail: `arc ${a + 1} · arc ${b + 1}` });
  s.bulges?.forEach((b, i) => { if (b) out.push({ label: 'Arc', detail: `edge ${i + 1} ${b > 0 ? 'ccw' : 'cw'}` }); });
  return out;
}

/** Moving a point drags the neighbours of its horizontal/vertical edges so they stay aligned. */
function movePoint(points: [number, number][], i: number, k: number, v: number, closed: boolean) {
  const n = points.length; const next = points.map(p => [...p] as [number, number]); const old = points[i][k];
  next[i][k] = v;
  for (const j of [i - 1, i + 1]) {
    if (!closed && (j < 0 || j >= n)) continue;
    const jj = (j + n) % n; const other = 1 - k;
    // Edge i–jj is aligned along `other` axis when they share coordinate k.
    if (points[jj][k] === old && points[jj][other] !== points[i][other]) next[jj][k] = v;
  }
  return next;
}

const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** A new definition for the spline outline: refused with its reason (the shape stays), else the regenerated outline. */
function applySpline(s: Polygon, def: SplineDef, onShape: (shape: SketchShape | null) => void, onError: (e: string | null) => void) {
  const why = splineEditError(def);
  onError(why);
  if (!why) onShape(respline(s, def));
}
/** A number box that keeps its own draft and applies it on Enter or blur (a refused value returns to the current one). */
function DraftInput({ label, value, placeholder, onCommit }: { label: string; value: string; placeholder?: string; onCommit(text: string): void }) {
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
  const shown = draft && draft.base === value ? draft.text : value;
  const commit = () => { if (draft && draft.base === value && draft.text !== value) onCommit(draft.text); setDraft(null); };
  return <Input type="number" step="any" aria-label={label} placeholder={placeholder} value={shown} onChange={e => setDraft({ base: value, text: e.target.value })}
    onBlur={commit} onKeyDown={e => {
      // Enter applies the value instead of finishing the sketch (as the edge length fields do).
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
    }} />;
}
/** A Bézier curve's control points (X, Y), applied on Enter or blur (D354). */
function BezierSection({ s, onShape, onError }: { s: Extract<SketchShape, { kind: 'bezier' }>; onShape(shape: SketchShape | null): void; onError(e: string | null): void }) {
  const set = (i: number, k: number, text: string) => {
    const v = Number(text); if (text === '' || !Number.isFinite(v)) return;
    const poles = s.poles.map((p, j) => j === i ? (k === 0 ? [v, p[1]] : [p[0], v]) as [number, number] : p);
    // (An edit that leaves no curve is refused with the reason and the shape stays.)
    const why = bezierError(poles); onError(why); if (!why) onShape({ ...s, poles });
  };
  return <>
    <div className="card-title cad-scope-row" style={{ marginTop: 10 }}>BÉZIER <InfoTip title="Bézier curve" desc="Not part of profile; use Make curves for lofts/sweeps." auditId="sketch-bezier-help" /></div>
    <div className="pts" role="group" aria-label="Bézier control points" style={{ gridTemplateColumns: '18px minmax(0, 1fr) minmax(0, 1fr)' }}>
      <span /><span>X</span><span>Y</span>
      {s.poles.map((p, i) => [
        <span key={'n' + i}>{i + 1}</span>,
        ...[0, 1].map(k => <DraftInput key={i + '_' + k} label={`Control point ${i + 1} ${'XY'[k]}`} value={String(round(p[k]))} onCommit={t => set(i, k, t)} />),
      ])}
    </div>
  </>;
}
/** A spline outline's fit points (X, Y) and handle directions (degrees; empty is automatic), applied on Enter or blur. */
function SplineSection({ s, def, onShape, onFitShape, onError }: { s: Polygon; def: SplineDef; onShape(shape: SketchShape | null): void; onFitShape(shape: SketchShape | null): void; onError(e: string | null): void }) {
  const auto = splineAutoHandles(def.fit, def.closed);
  useEffect(() => () => onError(null), [onError]);
  const setFit = (i: number, k: number, text: string) => { const v = Number(text); if (text === '' || !Number.isFinite(v)) return; applySpline(s, { ...def, fit: def.fit.map((p, j) => j === i ? (k === 0 ? [v, p[1]] : [p[0], v]) as [number, number] : p) }, onFitShape, onError); };
  const setHandle = (i: number, text: string) => {
    const v = text === '' ? null : Number(text); if (v !== null && !Number.isFinite(v)) return;
    const handles = def.fit.map((_, j) => j === i ? v : def.handles?.[j] ?? null);
    applySpline(s, { ...def, handles: handles.some(h => h !== null) ? handles : undefined }, onShape, onError);
  };
  return <>
    <div className="card-title cad-scope-row" style={{ marginTop: 10 }}>SPLINE <InfoTip title="Spline editing" desc="Enter applies; empty handle uses automatic tangent." auditId="sketch-spline-help" /></div>
    <div className="pts pts-4" role="group" aria-label="Spline fit points" style={{ gridTemplateColumns: '18px minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)' }}>
      <span /><span>X</span><span>Y</span><span>Handle °</span>
      {def.fit.map((p, i) => [
        <span key={'n' + i}>{i + 1}</span>,
        ...[0, 1].map(k => <DraftInput key={i + '_' + k} label={`Fit point ${i + 1} ${'XY'[k]}`} value={String(round(p[k]))} onCommit={t => setFit(i, k, t)} />),
        <DraftInput key={'h' + i} label={`Fit point ${i + 1} handle`} placeholder={String(Math.round(auto[i] * 10) / 10)} value={def.handles?.[i] == null ? '' : String(def.handles[i])} onCommit={t => setHandle(i, t)} />,
      ])}
    </div>
  </>;
}
/** An ellipse outline's centre, semi-axes (mm) and the first axis's angle (degrees), applied on Enter or blur. */
function EllipseSection({ s, def, onShape, onError }: { s: Polygon; def: EllipseDef; onShape(shape: SketchShape | null): void; onError(e: string | null): void }) {
  useEffect(() => () => onError(null), [onError]);
  const set = (key: 'cx' | 'cy' | 'rx' | 'ry' | 'angle', text: string) => {
    const v = Number(text); if (text === '' || !Number.isFinite(v)) return;
    applyEllipse(s, { center: [key === 'cx' ? v : def.center[0], key === 'cy' ? v : def.center[1]], rx: key === 'rx' ? v : def.rx, ry: key === 'ry' ? v : def.ry, angle: key === 'angle' ? v : def.angle }, onShape, onError);
  };
  const fields: [Parameters<typeof set>[0], string, number][] = [['cx', 'Centre X', def.center[0]], ['cy', 'Centre Y', def.center[1]], ['rx', 'Rx', def.rx], ['ry', 'Ry', def.ry], ['angle', 'Angle', def.angle]];
  return <>
    <div className="card-title cad-scope-row" style={{ marginTop: 10 }}>ELLIPSE <InfoTip title="Ellipse" desc="Rx is primary axis at angle from +X (max 1:5 ratio)." auditId="sketch-ellipse-help" /></div>
    <div className="pts" role="group" aria-label="Ellipse" style={{ gridTemplateColumns: '64px minmax(0, 1fr)' }}>
      {fields.map(([key, label, value]) => [
        <span key={'l' + key}>{label}{key === 'angle' ? ' °' : ''}</span>,
        <DraftInput key={key} label={label} value={String(round(value))} onCommit={t => set(key, t)} />,
      ])}
    </div>
  </>;
}
/** B1: the Band tool's picks and Make band (offset and width as typed), or the made band's Offset / Width (Enter or blur) with Remove band; a refusal in red. */
function BandSection({ sketch, make, edit, remove }: { sketch: SketchState } & NonNullable<Parameters<typeof SketchPanel>[0]['onBand']>) {
  const [offset, setOffset] = useState('0'), [width, setWidth] = useState('');
  const band = sketch.band, picks = sketch.bandPicks?.length ?? 0;
  const live = useMemo(() => band ? liveBand(sketch) : null, [sketch.done, sketch.shape, band]);
  const why = live && 'error' in live ? live.error : null;
  const num = (text: string) => { const v = Number(text); return Number.isFinite(v) ? v : null; };
  if (!band) return <>
    <div className="card-title cad-scope-row" style={{ marginTop: 10 }}>BAND <InfoTip title="Band" desc="Pick 2+ separate convex closed shapes; empty width fills." auditId="sketch-band-help" /></div>
    <div className="kv">{picks} shape{picks === 1 ? '' : 's'} picked<b>{picks < 2 ? 'pick at least 2' : 'ready'}</b></div>
    <label className={FIELD}><span>Offset</span><span className={NUM}><Input aria-label="Band offset" type="number" step="any" min={0} value={offset}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); } }} onChange={e => setOffset(e.target.value)} /><em>mm</em></span></label>
    <label className={FIELD}><span>Width</span><span className={NUM}><Input aria-label="Band width" type="number" step="any" min={0} placeholder="filled" value={width}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); } }} onChange={e => setWidth(e.target.value)} /><em>mm</em></span></label>
    <Button type="button" variant="ghost" aria-label="Make band" disabled={picks < 2} data-tip="Make band" data-tip-desc="Wrap picked shapes (empty width = filled)" onClick={() => make(num(offset) ?? 0, width.trim() === '' ? undefined : num(width) ?? undefined)}>Make band</Button>
  </>;
  return <>
    <div className="card-title cad-scope-row" style={{ marginTop: 10 }}>BAND · {band.sources.length} sources <InfoTip title="Band" desc="Enter applies; empty width fills; bound values edit in History." auditId="sketch-band-edit-help" /></div>
    <div className="pts" role="group" aria-label="Band" style={{ gridTemplateColumns: '64px minmax(0, 1fr)' }}>
      <span>Offset mm</span><DraftInput label="Band offset" value={String(typeof band.offset === 'number' ? round(band.offset) : band.offset === undefined ? 0 : '')} onCommit={t => { const v = num(t); if (v !== null && t.trim() !== '') edit({ offset: v }); }} />
      <span>Width mm</span><DraftInput label="Band width" placeholder="filled" value={typeof band.width === 'number' ? String(round(band.width)) : ''} onCommit={t => edit({ width: t.trim() === '' ? null : num(t) })} />
    </div>
    {why && <p className="sk-band-err" role="alert">{why}</p>}
    <Button type="button" variant="ghost" aria-label="Remove band" data-tip="Remove band" data-tip-desc="Remove band; sources stay as construction" onClick={remove}>Remove band</Button>
  </>;
}
