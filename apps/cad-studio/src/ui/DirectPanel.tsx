import type { DirectCurveEdit } from '../app/directCurveCandidate';
import { useState, type ReactNode } from 'react';
import { curveLength, curvePlaneCrossings, directOps, domainsOf, geometryOf, surfaceIntersection, type DirectGeometry } from '@barocss/cad-model/engine/direct';
import { SEW_TOLERANCE_LABEL } from '@barocss/cad-model/engine/sew';
import { directThickenGuidance } from './directThickenGuidance';
import { directExtendGuidance } from './directExtendGuidance';
import { defaultSmoothParameter, formatSurfaceAnalysisError, inspectSurfacePoint, surfaceIsoScope } from './surfaceInspection';
import { DirectPoleEditor, type PoleControls } from './DirectPoleEditor';
import { TwoCurveRoles } from './TwoCurveRoles';
import { AuditDisclosure } from './AuditDisclosure';
import { curveAnalysisError, inspectCurvePoint } from './curveAnalysisError';
import { sewTrimBlockers } from './sewTrimBlockers';
import { parseSewToleranceInput } from './sewToleranceInput';
import { CONTROL, FIELD } from './panelStyles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

/**
 * The tools for selected direct curves and surfaces: one curve (split, knot, trim, reverse, poles), two
 * curves (join, ruled surface, sweep), one surface (split, region, iso-curve, reverse, knot, degree,
 * poles). Each tool is one undoable edit; a refusal comes back as a message. O16: the contents on shadcn (Button,
 * Input, NativeSelect, FIELD); the shell (its title and Hide) is the studio's.
 */
export function DirectPanel({ direct, selected, onChange, onSelect, onError, onHide, onThicken, onSew, poleControls, children }: {
  direct: DirectGeometry; selected: string[]; poleControls?: PoleControls;
  children?: ReactNode;
  onChange(next: DirectGeometry, select?: string[], edit?: DirectCurveEdit): void;
  onSelect?(ids: string[]): void;
  onError(message: string): void;
  onHide(ids: string[]): void;
  /** A surface thickened into a body of the part. */
  onThicken?(id: string, thickness: number, side: 'normal' | 'reverse' | 'both'): void;
  /** Surfaces sewn along their edges into one closed body of the part (`tolerance` mm; 0: the kernel's own). */
  onSew?(ids: string[], tolerance: number): void;
}) {
  const [gap, setGap] = useState('0'), [keep, setKeep] = useState<'outside' | 'inside'>('outside');
  const [matchContinuity, setMatchContinuity] = useState<'G0' | 'G1' | 'G2' | 'G3'>('G2');
  const [matchRefEdge, setMatchRefEdge] = useState<'u0' | 'u1' | 'v0' | 'v1'>('u1');
  const [matchTargetEdge, setMatchTargetEdge] = useState<'u0' | 'u1' | 'v0' | 'v1'>('u0');
  const sewGap = parseSewToleranceInput(gap);
  const objs = selected.map(id => direct.objects.find(o => o.id === id)).filter((o): o is NonNullable<typeof o> => !!o);
  const trimBlockers = sewTrimBlockers(objs);
  const geoms = objs.map(o => { try { return geometryOf(direct, o); } catch { return null; } });
  const run = (op: () => DirectGeometry, select?: (next: DirectGeometry) => string[], edit?: DirectCurveEdit) => {
    try { const next = op(); onChange(next, select?.(next), edit); }
    catch (e) { onError(e instanceof Error ? e.message : String(e)); }
  };
  /** The objects an operation added (to select them). */
  const added = (next: DirectGeometry) => next.objects.slice(direct.objects.length).map(o => o.id);
  if (!objs.length) return null;
  const one = objs.length === 1 ? objs[0] : null, g = one ? geoms[0] : null;
  const curves = geoms.every(x => x?.kind === 'curve');
  return (
    <aside className="card props direct-panel" aria-label="Direct geometry">
      <div className="card-title">{one ? (g?.kind === 'surface' ? 'SURFACE' : 'CURVE') : `${objs.length} OBJECTS`}
        <Button variant="outline" size="xs" onClick={() => onHide(selected)}>Hide</Button></div>
      {one ? <Rename key={one.id} direct={direct} id={one.id} name={one.name} onRename={n => run(() => directOps.rename(direct, one.id, n))} />
        : objs.map(o => <div key={o.id} className="kv">Name <b>{o.name}</b></div>)}
      {one && g?.kind === 'curve' && children}
      <Transform direct={direct} selected={selected} moveControls={<DirectMoveControls direct={direct} selected={selected} onMove={by => run(() => directOps.move(direct, selected, by))} />} onRotate={(axis, deg) => run(() => directOps.rotate(direct, selected, axis, deg))}
        onScale={k => run(() => directOps.scale(direct, selected, k))} onDuplicate={() => run(() => directOps.duplicate(direct, selected), added)}
        onStretch={k => run(() => directOps.stretch(direct, selected, k), undefined,
          selected.length === 1 ? { kind: 'stretch', objectId: selected[0] } : undefined)} onShear={(a, b, k) => run(() => directOps.shear(direct, selected, a, b, k))} />
      {one && g?.kind === 'curve' && <CurveTools id={one.id} direct={direct} run={run} added={added} />}
      {one && g?.kind === 'surface' && <SurfaceTools id={one.id} direct={direct} run={run} added={added} onThicken={onThicken} />}
      {one && g && poleControls && <DirectPoleEditor direct={direct} id={one.id} controls={poleControls} rows={g.kind === 'curve' ? g.controlPoints.map((point, i) => ({ key: String(i), label: `P${i}`, point, weight: g.weights[i] })) : g.controlPoints.flatMap((row, i) => row.map((point, j) => ({ key: `${i},${j}`, label: `P${i},${j}`, point, weight: g.weights[i][j] })))} />}
      {objs.length >= 3 && curves && <div className="render-section [&>[data-slot=button]]:self-start">
        <div className="card-title" style={{ marginTop: 8 }}>{objs.length} CURVES</div>
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" title="Loft surface through curves in pick order" onClick={() => run(() => directOps.loft(direct, selected), added)}>Loft</Button>
          {objs.length === 4 && <Button variant="ghost" aria-label="Fill the loop" title="Fill 4-curve loop (Coons patch)" onClick={() => run(() => directOps.fill(direct, selected), added)}>Fill</Button>}
        </div>
      </div>}
      {objs.length === 2 && geoms.some(x => x?.kind === 'surface') && geoms.some(x => x?.kind === 'curve') && (() => {
        const s = selected[geoms.findIndex(x => x?.kind === 'surface')], c = selected[geoms.findIndex(x => x?.kind === 'curve')];
        return <div className="render-section [&>[data-slot=button]]:self-start">
          <div className="card-title" style={{ marginTop: 8 }}>TRIM</div>
          <label className={FIELD}><span>Keep</span><NativeSelect className={CONTROL} aria-label="Trim keeps" value={keep} onChange={e => setKeep(e.target.value as typeof keep)}>
            <option value="outside">Outside the loop (a hole)</option><option value="inside">Inside the loop</option></NativeSelect></label>
          <Button variant="ghost" aria-label="Trim by the curve" title="Project closed curve onto surface and trim" onClick={() => run(() => directOps.trimByCurve(direct, s, c, keep), () => [s])}>Trim by the curve</Button>
        </div>;
      })()}
      {objs.length >= 2 && onSew && geoms.every(x => x?.kind === 'surface') && <div className="render-section [&>[data-slot=button]]:self-start">
        <div className="card-title" style={{ marginTop: 8 }}>SEW</div>
        <label className={FIELD}><span>{SEW_TOLERANCE_LABEL}</span>
          <Input type="number" step="any" min={0} aria-label={SEW_TOLERANCE_LABEL} value={gap}
            aria-invalid={sewGap === null} aria-describedby={sewGap === null ? 'direct-sew-tolerance-error' : undefined}
            onChange={event => setGap(event.target.value)} /></label>
        {sewGap === null && <p id="direct-sew-tolerance-error" role="status" className="muted small">Enter a non-negative tolerance, or 0 for automatic.</p>}
        {trimBlockers.length > 0 && <div id="direct-sew-trims" role="status" className="muted small">
          <p>Sew supports whole surfaces and single rectangular inside trims. Inspect these boundaries:</p>
          <ul>{trimBlockers.map(object => <li key={object.id} className="break-all">{object.position}. {object.name}</li>)}</ul>
          <p>Untrim removes all trim boundaries, including openings, and restores whole support surfaces.</p>
        </div>}
        <Button variant="ghost" aria-describedby={trimBlockers.length ? 'direct-sew-trims' : undefined} aria-label="Sew into a body" title="Join surfaces along matching edges (0 = auto)" disabled={sewGap === null || trimBlockers.length > 0} onClick={() => { if (sewGap !== null && trimBlockers.length === 0) onSew(selected, sewGap); }}>Sew into a body</Button>
      </div>}
      {objs.length === 2 && geoms.every(x => x?.kind === 'surface') && <div className="render-section [&>[data-slot=button]]:self-start">
        <div className="card-title" style={{ marginTop: 8 }}>TWO SURFACES</div>
        <Button variant="ghost" aria-label="Intersect the surfaces" title="The curves where the two surfaces meet" onClick={() => run(() => surfaceIntersection(direct, selected[0], selected[1]).direct, added)}>Intersection curves</Button>
        <div className="card-title" style={{ marginTop: 8 }}>MATCH SURFACE</div>
        <label className={FIELD}><span>Ref edge</span><NativeSelect className={CONTROL} aria-label="Reference surface edge" value={matchRefEdge} onChange={e => setMatchRefEdge(e.target.value as typeof matchRefEdge)}>
          <option value="u1">u end (u1)</option><option value="u0">u start (u0)</option><option value="v1">v end (v1)</option><option value="v0">v start (v0)</option></NativeSelect></label>
        <label className={FIELD}><span>Target edge</span><NativeSelect className={CONTROL} aria-label="Target surface edge" value={matchTargetEdge} onChange={e => setMatchTargetEdge(e.target.value as typeof matchTargetEdge)}>
          <option value="u0">u start (u0)</option><option value="u1">u end (u1)</option><option value="v0">v start (v0)</option><option value="v1">v end (v1)</option></NativeSelect></label>
        <label className={FIELD}><span>Continuity</span><NativeSelect className={CONTROL} aria-label="Surface match continuity" value={matchContinuity} onChange={e => setMatchContinuity(e.target.value as typeof matchContinuity)}>
          <option value="G0">G0 (Position)</option><option value="G1">G1 (Tangent)</option><option value="G2">G2 (Curvature)</option><option value="G3">G3 (Torsion)</option></NativeSelect></label>
        <Button variant="ghost" aria-label="Match surface continuity" title="Match second surface edge to first surface edge with Class-A continuity" onClick={() => run(() => directOps.matchSurface(direct, selected[0], selected[1], { refEdge: matchRefEdge, targetEdge: matchTargetEdge, continuity: matchContinuity }), added)}>Match surface</Button>
      </div>}
      {objs.length === 2 && curves && <div className="render-section [&>[data-slot=button]]:self-start">
        <div className="card-title" style={{ marginTop: 8 }}>TWO CURVES</div>
        <TwoCurveRoles direct={direct} ids={[selected[0], selected[1]]} onSelect={onSelect} />
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" aria-describedby="direct-join-endpoints" onClick={() => run(() => directOps.joinCurves(direct, selected[0], selected[1]), added)}>Join</Button>
          <Button variant="ghost" onClick={() => run(() => directOps.ruledSurface(direct, selected[0], selected[1]), added)}>Ruled surface</Button>
          <Button variant="ghost" title="The first curve swept along the second" onClick={() => run(() => directOps.sweep(direct, selected[0], selected[1]), added)}>Sweep</Button>
          <Button variant="ghost" title="A surface through both curves" onClick={() => run(() => directOps.loft(direct, selected), added)}>Loft</Button>
        </div>
        <div className="card-title" style={{ marginTop: 8 }}>MATCH CURVE</div>
        <label className={FIELD}><span>Continuity</span><NativeSelect className={CONTROL} aria-label="Curve match continuity" value={matchContinuity} onChange={e => setMatchContinuity(e.target.value as typeof matchContinuity)}>
          <option value="G0">G0 (Position)</option><option value="G1">G1 (Tangent)</option><option value="G2">G2 (Curvature)</option><option value="G3">G3 (Torsion)</option></NativeSelect></label>
        <Button variant="ghost" aria-label="Match curve continuity" title="Match start of second curve to end of first curve" onClick={() => run(() => directOps.matchCurve(direct, selected[0], selected[1], { refEnd: 'end', targetEnd: 'start', continuity: matchContinuity }), added)}>Match curve</Button>
      </div>}
    </aside>
  );
}

type Run = (op: () => DirectGeometry, select?: (next: DirectGeometry) => string[]) => void;

function curveDraftInput({ label, value, onChange, invalid, errorId, min, max }: {
  label: string; value: string; onChange(text: string): void; invalid: boolean; errorId: string; min?: number; max?: number;
}) {
  return <label className={FIELD}><span>{label}</span><Input type="number" step="any" className="w-24" aria-label={label} value={value}
    min={min} max={max} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} onChange={event => onChange(event.target.value)} /></label>;
}

function CurveTools({ id, direct, run, added }: { id: string; direct: DirectGeometry; run: Run; added: (n: DirectGeometry) => string[] }) {
  const dom = domainsOf(direct, id), t = dom.kind === 'curve' ? dom.t : [0, 1] as [number, number];
  const mid = (t[0] + t[1]) / 2, domainKey = t.join(','), encodedId = encodeURIComponent(id);
  const [atText, setAtText] = useDirectDraft(direct, id, `at-${domainKey}`, String(mid));
  const [fromText, setFromText] = useDirectDraft(direct, id, `from-${domainKey}`, String(t[0]));
  const [toText, setToText] = useDirectDraft(direct, id, `to-${domainKey}`, String(t[1]));
  const [tolText, setTolText] = useDirectDraft(direct, id, 'knot-tolerance', '0.01');
  const [polesText, setPolesText] = useDirectDraft(direct, id, 'refit-poles', '6');
  const at = finiteParameter(atText);
  const atInDomain = at !== null && at >= t[0] && at <= t[1];
  const splitAllowed = at !== null && at > t[0] && at < t[1];
  const from = finiteParameter(fromText), to = finiteParameter(toText);
  const intervalFinite = from !== null && to !== null;
  const tolValue = finiteParameter(tolText), tol = tolValue !== null && tolValue >= 0 ? tolValue : null;
  const poles = finiteParameter(polesText);
  const atErrorId = `direct-curve-at-${encodedId}`, splitErrorId = `direct-curve-split-${encodedId}`;
  const intervalErrorId = `direct-curve-interval-${encodedId}`, tolErrorId = `direct-curve-tol-${encodedId}`, polesErrorId = `direct-curve-poles-${encodedId}`;
  const knotRemoveBlocked = at === null || tol === null;
  const knotRemoveDescribedBy = [
    ...(at === null ? [atErrorId] : []),
    ...(tol === null ? [tolErrorId] : []),
  ].join(' ') || undefined;
  const g = geometryOf(direct, direct.objects.find(o => o.id === id)!);
  return <div className="render-section [&>[data-slot=button]]:self-start">
    <div className="kv">Degree <b>{g.kind === 'curve' ? g.degree : ''}</b></div>
    <div className="kv">Domain <b>{t.map(v => Math.round(v * 1e4) / 1e4).join(' … ')}</b></div>
    <div className="kv">Length <b>{fmtNum(curveLength(direct, id), 4)} mm</b></div>
    {g.kind === 'curve' && (() => { const a = g.controlPoints[0], b = g.controlPoints[g.controlPoints.length - 1], chord = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), L = curveLength(direct, id);
      return <div className="kv">Chord <b>{fmtNum(chord, 4)} mm{chord > 1e-9 ? ` · length ${fmtNum(L / chord, 4)}×` : ' · closed'}</b></div>; })()}
    {curveDraftInput({ label: 'At t', value: atText, onChange: setAtText, invalid: !atInDomain, errorId: atErrorId, min: t[0], max: t[1] })}
    {!atInDomain && <span id={atErrorId} role="status" className="warn small">Enter a finite t from {t[0]} to {t[1]} (inclusive).</span>}
    {atInDomain && !splitAllowed && <span id={splitErrorId} role="status" className="muted small">Split requires {t[0]} &lt; t &lt; {t[1]} (endpoints excluded).</span>}
    {atInDomain && <Analysis formatError={curveAnalysisError} run={() => {
      const a = inspectCurvePoint(direct, id, at);
      const rows: [string, string][] = [
        ['Point', a.point.map(v => fmtNum(v, 3)).join(', ')],
        ['Radius', a.radiusNote ?? (a.radius === null ? 'straight' : `${fmtNum(a.radius, 4)} mm`)],
      ];
      if (a.tangentAngle !== null) rows.push(['Tangent angle', `${fmtNum(a.tangentAngle, 3)}°`]);
      return rows;
    }} />}
    <div className="flex flex-wrap gap-1">
      <Button variant="ghost" disabled={!splitAllowed} aria-describedby={!splitAllowed ? (!atInDomain ? atErrorId : splitErrorId) : undefined}
        onClick={() => { if (splitAllowed && at !== null) run(() => directOps.splitCurve(direct, id, at), added); }}>Split</Button>
      <Button variant="ghost" disabled={at === null} aria-describedby={at === null ? atErrorId : undefined}
        onClick={() => { if (at !== null) run(() => directOps.insertCurveKnot(direct, id, at)); }}>Insert knot</Button>
      <Button variant="ghost" onClick={() => run(() => directOps.reverseCurve(direct, id), added)}>Reverse</Button>
      <Button variant="ghost" onClick={() => run(() => directOps.elevateCurveDegree(direct, id))}>Raise degree</Button>
    </div>
    {curveDraftInput({ label: 'From t', value: fromText, onChange: setFromText, invalid: from === null, errorId: intervalErrorId })}
    {curveDraftInput({ label: 'To t', value: toText, onChange: setToText, invalid: to === null, errorId: intervalErrorId })}
    {!intervalFinite && <span id={intervalErrorId} role="status" className="warn small">Enter finite values for From t and To t.</span>}
    <Button variant="ghost" disabled={!intervalFinite} aria-describedby={!intervalFinite ? intervalErrorId : undefined}
      onClick={() => { if (from !== null && to !== null) run(() => directOps.curveInterval(direct, id, from, to)); }}>Trim to interval</Button>
    <div className="card-title" style={{ marginTop: 8 }}>SIMPLIFY</div>
    {curveDraftInput({ label: 'Within mm', value: tolText, onChange: setTolText, invalid: tol === null, errorId: tolErrorId, min: 0 })}
    {tol === null && <span id={tolErrorId} role="status" className="warn small">Enter a finite non-negative tolerance.</span>}
    <Button variant="ghost" aria-label="Remove the knot" title="Remove knot nearest t within tolerance" disabled={knotRemoveBlocked}
      aria-describedby={knotRemoveDescribedBy} onClick={() => { if (at !== null && tol !== null) run(() => directOps.removeCurveKnot(direct, id, at, tol)); }}>Remove knot near t</Button>
    <Button variant="ghost" aria-label="Lower degree" title="Reduce curve degree by 1 within tolerance" disabled={tol === null}
      aria-describedby={tol === null ? tolErrorId : undefined} onClick={() => { if (tol !== null) run(() => directOps.reduceCurveDegree(direct, id, tol)); }}>Lower degree</Button>
    {curveDraftInput({ label: 'Poles', value: polesText, onChange: setPolesText, invalid: poles === null, errorId: polesErrorId })}
    {poles === null && <span id={polesErrorId} role="status" className="warn small">Enter a finite pole count.</span>}
    <Button variant="ghost" aria-label="Refit the curve" title="Least-squares cubic refit with given poles" disabled={poles === null}
      aria-describedby={poles === null ? polesErrorId : undefined} onClick={() => { if (poles !== null) run(() => directOps.refitCurve(direct, id, poles), added); }}>Refit</Button>
    <Crossings id={id} direct={direct} />
  </div>;
}

/** Where the curve crosses a plane square to X, Y or Z, at a value. */
function Crossings({ id, direct }: { id: string; direct: DirectGeometry }) {
  const [axis, setAxis] = useState<'x' | 'y' | 'z'>('z'), [atText, setAtText] = useState('0');
  const at = finiteParameter(atText);
  const [read, setRead] = useState<{
    direct: DirectGeometry; id: string; axis: typeof axis; at: number;
    found: ReturnType<typeof curvePlaneCrossings> | null; note: string | null;
  } | null>(null);
  const current = at !== null && read && read.direct === direct && read.id === id && read.axis === axis && read.at === at ? read : null;
  // Hide old answers on this render, then discard them so Undo cannot revive them.
  // Plane inputs stay independent of the immutable geometry snapshot.
  if (read && !current) setRead(null);
  const found = current?.found, note = current?.note;
  return <>
    <div className="card-title" style={{ marginTop: 8 }}>CROSSINGS</div>
    <label className={FIELD}><span>Plane</span><NativeSelect className={CONTROL} aria-label="Crossing plane" value={axis} onChange={e => setAxis(e.target.value as 'x' | 'y' | 'z')}><option value="x">X =</option><option value="y">Y =</option><option value="z">Z =</option></NativeSelect></label>
    <label className={FIELD}><span>At</span><Input type="number" step="any" className="w-24" aria-label="At" value={atText} aria-invalid={at === null}
      onChange={e => setAtText(e.target.value)} /></label>
    <Button variant="ghost" aria-label="Find crossings" disabled={at === null} onClick={() => {
      if (at === null) return;
      const owner = { direct, id, axis, at };
      try { setRead({ ...owner, found: curvePlaneCrossings(direct, id, axis, at), note: null }); }
      catch (e) { setRead({ ...owner, found: null, note: e instanceof Error ? e.message : String(e) }); }
    }}>Find crossings</Button>
    {note && !found && <div className="muted small">{note}</div>}
    {found && (found.length ? found.map((c, k) => <div key={k} className="kv" aria-label="Crossing">t {fmtNum(c.t, 5)} <b>{c.point.map(v => fmtNum(v, 3)).join(', ')}</b></div>) : <div className="muted small">The curve does not cross {axis.toUpperCase()} = {at}.</div>)}
  </>;
}

function SurfaceTools({ id, direct, run, added, onThicken }: { id: string; direct: DirectGeometry; run: Run; added: (n: DirectGeometry) => string[]; onThicken?(id: string, thickness: number, side: 'normal' | 'reverse' | 'both'): void }) {
  const [wallText, setWallText] = useDirectDraft(direct, id, 'thickness', '2');
  const wall = finiteParameter(wallText), wallErrorId = `direct-thickness-${encodeURIComponent(id)}`;
  const thickenScope = directThickenGuidance(direct.objects.find(o => o.id === id)!), thickenScopeId = `direct-thicken-scope-${encodeURIComponent(id)}`;
  const [wallSide, setWallSide] = useState<'normal' | 'reverse' | 'both'>('normal');
  const [edge, setEdge] = useState<'u-min' | 'u-max' | 'v-min' | 'v-max'>('u-max');
  const [reachText, setReachText] = useDirectDraft(direct, id, 'extend-distance', '5');
  const reachValue = finiteParameter(reachText), reach = reachValue !== null && reachValue > 0 ? reachValue : null;
  const [offsetText, setOffsetText] = useDirectDraft(direct, id, 'offset-distance', '2');
  const offsetValue = finiteParameter(offsetText), offsetDist = offsetValue !== null && offsetValue !== 0 ? offsetValue : null;
  const offsetErrorId = `direct-offset-distance-${encodeURIComponent(id)}`;
  const [fairStrengthText, setFairStrengthText] = useDirectDraft(direct, id, 'fair-strength', '0.35');
  const fairStrengthVal = finiteParameter(fairStrengthText);
  const fairStrength = fairStrengthVal !== null && fairStrengthVal > 0 && fairStrengthVal <= 1 ? fairStrengthVal : null;
  const [fairIterText, setFairIterText] = useDirectDraft(direct, id, 'fair-iterations', '3');
  const fairIterVal = finiteParameter(fairIterText);
  const fairIter = fairIterVal !== null && fairIterVal >= 1 ? Math.min(20, Math.round(fairIterVal)) : null;
  const fairErrorId = `direct-fair-${encodeURIComponent(id)}`;
  const reachErrorId = `direct-extend-distance-${encodeURIComponent(id)}`;
  const extendScope = directExtendGuidance(direct.objects.find(o => o.id === id)!), extendScopeId = `direct-extend-scope-${encodeURIComponent(id)}`;
  const extendDescription = [...(extendScope.blocked ? [extendScopeId] : []), ...(reach === null ? [reachErrorId] : [])].join(' ') || undefined;
  const dom = domainsOf(direct, id), u = dom.kind === 'surface' ? dom.u : [0, 1] as [number, number], v = dom.kind === 'surface' ? dom.v : [0, 1] as [number, number];
  const [axis, setAxis] = useState<'u' | 'v'>('u');
  const range = axis === 'u' ? u : v, mid = (range[0] + range[1]) / 2;
  const [atText, setAtText] = useDirectDraft(direct, id, `split-${axis}-${range.join(',')}`, String(mid));
  const at = finiteParameter(atText), splitAllowed = at !== null && at > range[0] && at < range[1];
  const [tolText, setTolText] = useDirectDraft(direct, id, 'tol', '0.01');
  const tolValue = finiteParameter(tolText), tol = tolValue !== null && tolValue >= 0 ? tolValue : null;
  const tolErrorId = `direct-surface-tol-${encodeURIComponent(id)}`;
  const regionScope = `region-${u.join(',')}-${v.join(',')}`;
  const uFrom = useDirectDraft(direct, id, `${regionScope}-u-from`, String(u[0]));
  const uTo = useDirectDraft(direct, id, `${regionScope}-u-to`, String(u[1]));
  const vFrom = useDirectDraft(direct, id, `${regionScope}-v-from`, String(v[0]));
  const vTo = useDirectDraft(direct, id, `${regionScope}-v-to`, String(v[1]));
  const regionDrafts = [uFrom, uTo, vFrom, vTo], box = regionDrafts.map(([value]) => finiteParameter(value));
  const regionFinite = box.every(value => value !== null), regionErrorId = `direct-region-${encodeURIComponent(id)}`;
  const g = geometryOf(direct, direct.objects.find(o => o.id === id)!), trims = direct.objects.find(o => o.id === id)?.trims?.length ?? 0;
  return <div className="render-section [&>[data-slot=button]]:self-start">
    {g.kind === 'surface' && <div className="kv">Degree <b>{g.degreeU} × {g.degreeV}</b></div>}
    {!!trims && <div className="kv">Trimmed <b>{trims} loop{trims > 1 ? 's' : ''}</b> <Button variant="ghost" size="xs" aria-label="Untrim" title="Take the trims off: the whole surface again" onClick={() => run(() => directOps.untrim(direct, id))}>Untrim</Button></div>}
    <div className="kv">Domain <b>u {u.map(x => Math.round(x * 1e4) / 1e4).join('…')} · v {v.map(x => Math.round(x * 1e4) / 1e4).join('…')}</b></div>
    <label className={FIELD}><span>Direction</span><NativeSelect className={CONTROL} aria-label="Surface direction" value={axis} onChange={e => setAxis(e.target.value as 'u' | 'v')}><option value="u">U</option><option value="v">V</option></NativeSelect></label>
    <SurfaceParameter label={`At ${axis}`} axis={axis} range={range} value={atText} onChange={setAtText} split descriptionId={`direct-split-${encodeURIComponent(id)}-${axis}`} />
    <div className="flex flex-wrap gap-1">
      <Button variant="ghost" disabled={!splitAllowed} onClick={() => { if (splitAllowed && at !== null) run(() => directOps.splitSurface(direct, id, axis, at), added); }}>Split</Button>
      <Button variant="ghost" aria-describedby={`direct-iso-scope-${encodeURIComponent(id)}`} disabled={at === null} onClick={() => { if (at !== null) run(() => directOps.isoCurve(direct, id, axis, at), added); }}>Iso-curve</Button>
      <Button variant="ghost" disabled={at === null} onClick={() => { if (at !== null) run(() => directOps.insertSurfaceKnot(direct, id, axis, at)); }}>Insert knot</Button>
      <Button variant="ghost" onClick={() => run(() => directOps.elevateDegree(direct, id, axis))}>Raise degree</Button>
      <Button variant="ghost" onClick={() => run(() => directOps.reverseSurface(direct, id, axis), added)}>Reverse</Button>
    </div>
    <SurfacePoint id={id} direct={direct} u={u} v={v} />
    <div className="card-title" style={{ marginTop: 8 }}>SIMPLIFY</div>
    {curveDraftInput({ label: 'Within mm', value: tolText, onChange: setTolText, invalid: tol === null, errorId: tolErrorId, min: 0 })}
    {tol === null && <span id={tolErrorId} role="status" className="warn small">Enter a finite non-negative tolerance.</span>}
    <div className="flex flex-wrap gap-1">
      <Button variant="ghost" aria-label="Remove the surface knot" title={`Remove ${axis} knot nearest value within tolerance`}
        disabled={at === null || tol === null} aria-describedby={tol === null ? tolErrorId : undefined}
        onClick={() => { if (at !== null && tol !== null) run(() => directOps.removeSurfaceKnot(direct, id, axis, at, tol)); }}>{`Remove knot near ${axis}`}</Button>
      <Button variant="ghost" aria-label="Lower surface degree" title={`Reduce surface ${axis} degree by 1 within tolerance`}
        disabled={tol === null} aria-describedby={tol === null ? tolErrorId : undefined}
        onClick={() => { if (tol !== null) run(() => directOps.reduceDegree(direct, id, axis, tol)); }}>Lower degree</Button>
    </div>
    <div className="card-title" style={{ marginTop: 8 }}>EXTEND</div>
    <label className={FIELD}><span>Edge</span><NativeSelect className={CONTROL} aria-label="Extend edge" value={edge} onChange={e => setEdge(e.target.value as typeof edge)}>
      <option value="u-max">u end</option><option value="u-min">u start</option><option value="v-max">v end</option><option value="v-min">v start</option></NativeSelect></label>
    <label className={FIELD}><span>Extend by</span><Input type="number" step="any" className="w-24" aria-label="Extend by" value={reachText}
      aria-invalid={reach === null || undefined} aria-describedby={reach === null ? reachErrorId : undefined} onChange={event => setReachText(event.target.value)} /></label>
    {reach === null && <span id={reachErrorId} role="status" className="warn small">Enter a finite positive extension distance.</span>}
    {extendScope.blocked && <p role="note" aria-label="Extend source scope" id={extendScopeId} className="muted small">{extendScope.text}</p>}
    <Button variant="ghost" aria-label="Extend the surface" title="Extend surface tangentially past edge" disabled={reach === null || extendScope.blocked} aria-describedby={extendDescription} onClick={() => { if (reach !== null && !extendScope.blocked) run(() => directOps.extendSurface(direct, id, edge, reach), added); }}>Extend</Button>
    <div className="card-title" style={{ marginTop: 8 }}>OFFSET</div>
    <label className={FIELD}><span>Distance</span><Input type="number" step="any" className="w-24" aria-label="Offset distance" value={offsetText}
      aria-invalid={offsetDist === null || undefined} aria-describedby={offsetDist === null ? offsetErrorId : undefined} onChange={event => setOffsetText(event.target.value)} /></label>
    {offsetDist === null && <span id={offsetErrorId} role="status" className="warn small">Enter a finite non-zero offset distance.</span>}
    <Button variant="ghost" aria-label="Offset the surface" title="Create an offset NURBS surface along its normal" disabled={offsetDist === null} aria-describedby={offsetDist === null ? offsetErrorId : undefined}
      onClick={() => { if (offsetDist !== null) run(() => directOps.offsetSurface(direct, id, offsetDist), added); }}>Offset surface</Button>
    <div className="card-title" style={{ marginTop: 8 }}>FAIR</div>
    <label className={FIELD}><span>Strength</span><Input type="number" step="0.05" min={0.05} max={1} className="w-24" aria-label="Fairing strength" value={fairStrengthText}
      aria-invalid={fairStrength === null || undefined} aria-describedby={fairStrength === null ? fairErrorId : undefined} onChange={event => setFairStrengthText(event.target.value)} /></label>
    <label className={FIELD}><span>Passes</span><Input type="number" step="1" min={1} max={20} className="w-24" aria-label="Fairing passes" value={fairIterText}
      aria-invalid={fairIter === null || undefined} aria-describedby={fairIter === null ? fairErrorId : undefined} onChange={event => setFairIterText(event.target.value)} /></label>
    {(fairStrength === null || fairIter === null) && <span id={fairErrorId} role="status" className="warn small">Enter strength in (0, 1] and passes ≥ 1.</span>}
    <Button variant="ghost" aria-label="Fair the surface" title="Smooth interior poles to reduce curvature energy while pinning boundaries" disabled={fairStrength === null || fairIter === null} aria-describedby={(fairStrength === null || fairIter === null) ? fairErrorId : undefined}
      onClick={() => { if (fairStrength !== null && fairIter !== null) run(() => directOps.fairSurface(direct, id, fairStrength, fairIter), added); }}>Fair surface</Button>
    {onThicken && <>
      <div className="card-title" style={{ marginTop: 8 }}>THICKEN</div>
      {thickenScope.blocked && <p role="note" aria-label="Thicken source scope" id={thickenScopeId} className="muted small">{thickenScope.text}</p>}
      <label className={FIELD}><span>Thickness</span><Input type="number" step="any" className="w-24" aria-label="Thickness" value={wallText}
        aria-invalid={wall === null || undefined} aria-describedby={wall === null ? wallErrorId : undefined} onChange={event => setWallText(event.target.value)} /></label>
      {wall === null && <span id={wallErrorId} role="status" className="warn small">Enter a finite thickness.</span>}
      <label className={FIELD}><span>Side</span><NativeSelect className={CONTROL} aria-label="Thicken side" value={wallSide} onChange={e => setWallSide(e.target.value as typeof wallSide)}>
        <option value="normal">Along the normal</option><option value="reverse">Against it</option><option value="both">Half each way</option></NativeSelect></label>
      <Button variant="ghost" aria-label="Thicken into a body" disabled={wall === null || thickenScope.blocked} aria-describedby={[thickenScopeId, ...(wall === null ? [wallErrorId] : [])].join(' ')} onClick={() => { if (wall !== null && !thickenScope.blocked) onThicken(id, wall, wallSide); }}>Thicken into a body</Button>
    </>}
    <AuditDisclosure auditId="direct-surface-notes" kind="scope" summary="Surface operation notes">
      <p role="note" aria-label="Iso-curve scope" id={`direct-iso-scope-${encodeURIComponent(id)}`} className="cad-audit-item">{surfaceIsoScope(trims > 0)}</p>
      {onThicken && !thickenScope.blocked && <p role="note" aria-label="Thicken source scope" id={thickenScopeId} className="cad-audit-item">{thickenScope.text}</p>}
    </AuditDisclosure>
    <div className="card-title" style={{ marginTop: 8 }}>REGION</div>
    {(['u from', 'u to', 'v from', 'v to'] as const).map((label, k) => <label key={label} className={FIELD}><span>{label}</span><Input type="number" step="any" className="w-24" aria-label={label} value={regionDrafts[k][0]}
      aria-invalid={box[k] === null || undefined} aria-describedby={box[k] === null ? regionErrorId : undefined} onChange={event => regionDrafts[k][1](event.target.value)} /></label>)}
    {!regionFinite && <span id={regionErrorId} role="status" className="warn small">Enter finite values for all four region bounds.</span>}
    <Button variant="ghost" disabled={!regionFinite} aria-describedby={!regionFinite ? regionErrorId : undefined} onClick={() => {
      const [a, b, c, d] = box;
      if (a !== null && b !== null && c !== null && d !== null) run(() => directOps.surfaceRegion(direct, id, [a, b], [c, d]), added);
    }}>Extract region</Button>
  </div>;
}

const fmtNum = (v: number, digits: number) => String(Math.round(v * 10 ** digits) / 10 ** digits);

/** Values of a query at the current inputs, or why it has none there. */
function Analysis({ run, formatError }: { run(): [string, string][]; formatError?(error: unknown): string }) {
  let rows: [string, string][];
  try { rows = run(); } catch (e) { return <div className="muted small">{formatError ? formatError(e) : e instanceof Error ? e.message : String(e)}</div>; }
  return <>{rows.map(([k, v]) => <div key={k} className="kv">{k} <b>{v}</b></div>)}</>;
}

/** Raw direct parameters are owned by the selected geometry and its native domain. */
function useDirectDraft(direct: DirectGeometry, id: string, scope: string, initial: string): [string, (text: string) => void] {
  const key = JSON.stringify([id, scope]);
  const [draft, setDraft] = useState({ direct, key, text: initial });
  const current = draft.direct === direct && draft.key === key;
  if (!current) setDraft({ direct, key, text: initial });
  // Derive the reset value now, before an old measurement or action can render.
  return [current ? draft.text : initial, text => setDraft({ direct, key, text })];
}
const finiteParameter = (text: string): number | null => text.trim() && Number.isFinite(Number(text)) ? Number(text) : null;

function SurfaceParameter({ label, axis, range, value, onChange, split = false, descriptionId }: {
  label: string; axis: 'u' | 'v'; range: [number, number]; value: string; onChange(text: string): void; split?: boolean; descriptionId: string;
}) {
  const number = finiteParameter(value), invalid = number === null || (split ? number <= range[0] || number >= range[1] : number < range[0] || number > range[1]);
  return <>
    <label className={FIELD}><span>{label}</span><Input type="number" step="any" className="w-24" aria-label={label} value={value} min={range[0]} max={range[1]}
      aria-invalid={invalid || undefined} aria-describedby={descriptionId} onChange={event => onChange(event.target.value)} /></label>
    <span id={descriptionId} role={invalid ? 'status' : undefined} className={invalid ? 'warn small' : 'muted small'}>{split
      ? `Split requires ${range[0]} < ${axis} < ${range[1]} (endpoints excluded).`
      : `Enter a finite ${axis} from ${range[0]} to ${range[1]} (inclusive).`}</span>
  </>;
}

/** A surface at (u, v): point, normal and curvatures, only inside its native domain. */
function SurfacePoint({ id, direct, u, v }: { id: string; direct: DirectGeometry; u: [number, number]; v: [number, number] }) {
  const scope = `${u.join(',')}:${v.join(',')}`;
  const obj = direct.objects.find(o => o.id === id);
  const geom = obj ? geometryOf(direct, obj) : null;
  const initialU = geom?.kind === 'surface' ? defaultSmoothParameter(geom.knotsU, geom.degreeU, u) : (u[0] + u[1]) / 2;
  const initialV = geom?.kind === 'surface' ? defaultSmoothParameter(geom.knotsV, geom.degreeV, v) : (v[0] + v[1]) / 2;
  const [uText, setUText] = useDirectDraft(direct, id, `inspect-u-${scope}`, String(initialU));
  const [vText, setVText] = useDirectDraft(direct, id, `inspect-v-${scope}`, String(initialV));
  const atU = finiteParameter(uText), atV = finiteParameter(vText);
  const valid = atU !== null && atV !== null && atU >= u[0] && atU <= u[1] && atV >= v[0] && atV <= v[1];
  return <>
    <div className="card-title" style={{ marginTop: 8 }}>AT (U, V)</div>
    <SurfaceParameter label="u" axis="u" range={u} value={uText} onChange={setUText} descriptionId={`direct-inspect-${encodeURIComponent(id)}-u`} />
    <SurfaceParameter label="v" axis="v" range={v} value={vText} onChange={setVText} descriptionId={`direct-inspect-${encodeURIComponent(id)}-v`} />
    {valid && <Analysis formatError={formatSurfaceAnalysisError} run={() => { const a = inspectSurfacePoint(direct, id, atU, atV); return [['Region', a.region], ['Point', a.point.map(x => fmtNum(x, 3)).join(', ')], ['Normal', a.normal.map(x => fmtNum(x, 4)).join(', ')], ['Mean curvature', `${fmtNum(a.mean, 6)} /mm`], ['Gaussian', `${fmtNum(a.gaussian, 8)} /mm²`]]; }} />}
  </>;
}

function Rename({ direct, id, name, onRename }: { direct: DirectGeometry; id: string; name: string; onRename(n: string): void }) {
  const [text, setText] = useDirectDraft(direct, id, 'object-name', name);
  return <label className={FIELD}><span>Name</span><Input className={CONTROL} aria-label="Object name" value={text} onChange={e => setText(e.target.value)}
    onBlur={() => { if (text.trim() && text.trim() !== name.trim()) onRename(text); }} onKeyDown={e => { if (e.key === 'Enter' && text.trim() && text.trim() !== name.trim()) onRename(text); }} /></label>;
}

/** Only Move owns these drafts; other transform controls keep their existing lifetime. */
function DirectMoveControls({ direct, selected, onMove }: { direct: DirectGeometry; selected: readonly string[]; onMove(by: [number, number, number]): void }) {
  const owner = JSON.stringify([...selected].sort());
  const x = useDirectDraft(direct, owner, 'move-x', '0');
  const y = useDirectDraft(direct, owner, 'move-y', '0');
  const z = useDirectDraft(direct, owner, 'move-z', '10');
  const drafts = [x, y, z], values = drafts.map(([value]) => finiteParameter(value));
  const finite = values.every(value => value !== null), errorId = 'direct-move-vector-error';
  return <>
    {(['ΔX', 'ΔY', 'ΔZ'] as const).map((label, i) => <label key={label} className={FIELD}><span>{label}</span><Input type="number" step="any" className="w-24" aria-label={label} value={drafts[i][0]}
      aria-invalid={values[i] === null || undefined} aria-describedby={values[i] === null ? errorId : undefined} onChange={event => drafts[i][1](event.target.value)} /></label>)}
    {!finite && <span id={errorId} role="status" className="warn small">Enter finite values for all three move distances.</span>}
    <Button variant="ghost" disabled={!finite} aria-describedby={!finite ? errorId : undefined} onClick={() => {
      const [a, b, c] = values;
      if (a !== null && b !== null && c !== null) onMove([a, b, c]);
    }}>Move</Button>
  </>;
}

/** Move by a vector, turn about an axis through the centre, scale about the centre, or duplicate. */
type Ax = 'x' | 'y' | 'z';
function Transform({ direct, selected, moveControls, onRotate, onScale, onDuplicate, onStretch, onShear }: { direct: DirectGeometry; selected: readonly string[]; moveControls: ReactNode; onRotate(axis: Ax, deg: number): void; onScale(k: number): void; onDuplicate(): void; onStretch(k: [number, number, number]): void; onShear(along: Ax, by: Ax, k: number): void }) {
  const [along, setAlong] = useState<Ax>('x'), [byAx, setByAx] = useState<Ax>('z');
  const owner = JSON.stringify([...selected].sort());
  const angle = useDirectDraft(direct, owner, 'rotate-angle', '90');
  const factor = useDirectDraft(direct, owner, 'scale-factor', '2');
  const sx = useDirectDraft(direct, owner, 'stretch-x', '1');
  const sy = useDirectDraft(direct, owner, 'stretch-y', '1');
  const sz = useDirectDraft(direct, owner, 'stretch-z', '2');
  const shear = useDirectDraft(direct, owner, 'shear-factor', '0.5');
  const deg = finiteParameter(angle[0]), k = finiteParameter(factor[0]), sk = finiteParameter(shear[0]);
  const stretch = [sx, sy, sz], st = stretch.map(([raw]) => finiteParameter(raw));
  const stretchFinite = st.every(value => value !== null);
  const axisPick = (label: string, v: Ax, set: (a: Ax) => void) => <label className={FIELD}><span>{label}</span><NativeSelect className={CONTROL} aria-label={label} value={v} onChange={e => set(e.target.value as Ax)}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></NativeSelect></label>;
  const [axis, setAxis] = useState<'x' | 'y' | 'z'>('z');
  return <div className="render-section [&>[data-slot=button]]:self-start">
    <div className="card-title" style={{ marginTop: 8 }}>TRANSFORM</div>
    {moveControls}
    <label className={FIELD}><span>Axis</span><NativeSelect className={CONTROL} aria-label="Rotation axis" value={axis} onChange={e => setAxis(e.target.value as 'x' | 'y' | 'z')}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></NativeSelect></label>
    <TransformDraft label="Angle °" draft={angle} errorId="direct-rotate-error" />
    <Button variant="ghost" disabled={deg === null} aria-describedby={deg === null ? "direct-rotate-error" : undefined} onClick={() => { if (deg !== null) onRotate(axis, deg); }}>Rotate</Button>
    <TransformDraft label="Factor" draft={factor} errorId="direct-scale-error" />
    <div className="flex flex-wrap gap-1"><Button variant="ghost" disabled={k === null} aria-describedby={k === null ? "direct-scale-error" : undefined} onClick={() => { if (k !== null) onScale(k); }}>Scale</Button><Button variant="ghost" aria-describedby="direct-duplicate-relationship" onClick={onDuplicate}>Duplicate</Button></div>
    <AuditDisclosure auditId="direct-duplicate-note" kind="scope" summary="Copy behavior">
      <p id="direct-duplicate-relationship" role="note" aria-label="Duplicate relationship" className="cad-audit-item">Creates independent copies in the same position and selects them. Moving a copy or editing its control points does not update the original.</p>
    </AuditDisclosure>
    {(['× X', '× Y', '× Z'] as const).map((label, i) => <TransformDraft key={label} label={label} draft={stretch[i]} errorId={`direct-stretch-${i}-error`} />)}
    <Button variant="ghost" disabled={!stretchFinite} aria-describedby={!stretchFinite ? st.flatMap((value, i) => value === null ? [`direct-stretch-${i}-error`] : []).join(' ') : undefined} onClick={() => {
      const [a, b, c] = st;
      if (a !== null && b !== null && c !== null) onStretch([a, b, c]);
    }}>Stretch</Button>
    {axisPick('Shear moves', along, setAlong)}{axisPick('by', byAx, setByAx)}
    <TransformDraft label="Shear factor" draft={shear} errorId="direct-shear-error" />
    <Button variant="ghost" disabled={sk === null} aria-describedby={sk === null ? "direct-shear-error" : undefined} onClick={() => { if (sk !== null) onShear(along, byAx, sk); }}>Shear</Button>
  </div>;
}

/** Local raw numeric display; operation-specific Model admission remains unchanged. */
function TransformDraft({ label, draft, errorId }: { label: string; draft: [string, (text: string) => void]; errorId: string }) {
  const invalid = finiteParameter(draft[0]) === null;
  return <>
    <label className={FIELD}><span>{label}</span><Input type="number" step="any" className="w-24" aria-label={label} value={draft[0]} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} onChange={event => draft[1](event.target.value)} /></label>
    {invalid && <span id={errorId} role="status" className="warn small">Enter a finite value for {label}.</span>}
  </>;
}
