import type { Brep } from '../brep/brep-core.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { curveDomain, evaluateCurve, validateCurve, validateSurface, makeCurve, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, dotSub, neg, unitCross, reject3 } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { readSurfaceColours } from './step-colours.js';
import {
  checkConeAngleUnits,
  coneBoolean,
  coneEdge,
  coneFrame,
  coneFrustumLoop,
  coneIdentityUnsupported,
  conePrimitive,
  coneRecord,
  coneWrapper,
  expand,
  reverseCurve,
  wrap,
  sweptAt,
  TAU,
  type Frame,
  type Geo,
  type IEdge,
  type IFace,
  type ILoop,
  type OffsetBasisKind,
  type SurfDef,
  type Swept,
} from './step-geom-internal.js';
import { buildNurbsOffsetSurface, type NurbsOffsetSurfaceResult } from './step-nurbs-offset-internal.js';
import { trimCurveDomainExact } from './step-nurbs-split.js';
import type { ConeOffsetSupport, OffsetSupport, TorusOffsetSupport } from './step-offset-internal.js';
import { DERIVED, stepRefuse, type StepEntity, type StepValue } from './step-parse-internal.js';
import { validateVertexLoopOnSurface } from './step-periodic-internal.js';
import { tessellatedBreps } from './step-tessellated-internal.js';

export interface StepParsedBody {
  color?: string;
  id: string;
  kind: 'solid' | 'sheet';
  shells: {
    id: string;
    ref: number;
    closed: boolean;
    voidShell: boolean;
    flip: boolean;
    faces: IFace[];
  }[];
}

export interface StepParsedSolidState {
  readonly trackOffsets: boolean;
  readonly accuracy: number;
  readonly points: Map<string, Point>;
  readonly edges: Map<string, IEdge>;
  readonly sourceCurves: Map<string, StepEntity>;
  readonly sourceSenses: Map<string, boolean>;
  readonly generatedEdges: Set<string>;
  readonly offsetDefinitions: Set<SurfDef>;
  readonly offsetPatches: Map<Surface, OffsetSupport>;
  readonly offsetBasisKinds: Map<SurfDef, OffsetBasisKind>;
  readonly coneIdentities: Set<SurfDef>;
  readonly coneIdentityPatches: WeakSet<Surface>;
  readonly nurbsOffsets: Map<SurfDef, { result: NurbsOffsetSurfaceResult; basisType: string; distance: number }>;
  readonly nurbsOffsetPatches: Map<Surface, { result: NurbsOffsetSurfaceResult; basisType: string; distance: number }>;
  readonly get: (v: StepValue | undefined) => StepEntity;
  readonly bsplineOf: (e: StepEntity) => Curve | null;
  readonly offsetPoint: (v: StepValue, direction?: boolean) => Point;
  readonly offsetFrameOf: (v: StepValue) => Frame;
  readonly faces: IFace[];
  readonly bodies: StepParsedBody[];
  readonly meshes: Brep[];
}

function stepAttrRefNo(v: StepValue | undefined): number {
  if (!v || typeof v !== 'object' || !('ref' in v) || typeof (v as { ref: unknown }).ref !== 'number') return stepRefuse('expected an entity reference');
  return (v as { ref: number }).ref;
}

function stepAttrNum(v: StepValue | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return stepRefuse('expected a finite numeric attribute');
  return v;
}

function stepAttrList(v: StepValue | undefined): StepValue[] {
  if (!Array.isArray(v)) return stepRefuse('expected a list attribute');
  return v;
}

function stepAttrFlag(v: StepValue | undefined): boolean {
  if (!v || typeof v !== 'object' || !('enum' in v) || ((v as { enum: unknown }).enum !== 'T' && (v as { enum: unknown }).enum !== 'F')) {
    return stepRefuse('expected a STEP boolean (.T. or .F.)');
  }
  return (v as { enum: string }).enum === 'T';
}

function parseStepBsplineCurve(
  e: StepEntity,
  pointOf: (v: StepValue) => Point,
  splineParts: (e: StepEntity, kind: 'CURVE' | 'SURFACE') => { base: StepValue[]; knots: StepValue[]; weights: StepEntity | undefined } | null,
): Curve | null {
  let c: Curve | null = null;
  if (e.type === 'B_SPLINE_CURVE_WITH_KNOTS') {
    const g = e.args, degree = stepAttrNum(g[1]), controlPoints = stepAttrList(g[2]).map(pointOf);
    c = makeCurve('c', degree, expand(stepAttrList(g[7]).map(stepAttrNum), stepAttrList(g[6]).map(stepAttrNum), degree, controlPoints.length), controlPoints, controlPoints.map(() => 1));
  } else {
    const parts = splineParts(e, 'CURVE');
    if (parts) {
      const { base: bc, knots: kn, weights: w } = parts, degree = stepAttrNum(bc[0]), controlPoints = stepAttrList(bc[1]).map(pointOf);
      c = makeCurve('c', degree, expand(stepAttrList(kn[1]).map(stepAttrNum), stepAttrList(kn[0]).map(stepAttrNum), degree, controlPoints.length), controlPoints, w ? stepAttrList(w.args[0]).map(stepAttrNum) : controlPoints.map(() => 1));
    }
  }
  if (c) {
    try { validateCurve(c); } catch (err) { stepRefuse((err as Error).message); }
  }
  return c;
}

export function parseStepSolidEntities(
  data: Map<number, StepEntity>,
  id: string,
  filter?: { readonly solids?: ReadonlySet<number>; readonly meshes?: ReadonlySet<number> },
): StepParsedSolidState {
  const requireRadianCone = checkConeAngleUnits(data);
  let trackOffsets = false; for (const entity of data.values()) if (entity.type === 'OFFSET_SURFACE') { trackOffsets = true; break; }
  const get = (v: StepValue | undefined): StepEntity => { if (!v || typeof v !== 'object' || !('ref' in v)) stepRefuse('expected a reference'); const e = data.get((v as { ref: number }).ref); if (!e) stepRefuse(`#${(v as { ref: number }).ref} is missing`); return e!; };
  const refNo = stepAttrRefNo;
  const num = stepAttrNum;
  const list = stepAttrList;
  const flag = stepAttrFlag;
  const splineParts = (e: StepEntity, kind: 'CURVE' | 'SURFACE') => {
    if (!e.parts) return null;
    const baseType = `B_SPLINE_${kind}`, explicitType = `${baseType}_WITH_KNOTS`, rationalType = `RATIONAL_${baseType}`;
    const base = e.parts.filter(p => p.type === baseType);
    const knots = e.parts.filter(p => p.type === explicitType || p.type === `QUASI_UNIFORM_${kind}`
      || p.type === `UNIFORM_${kind}` || p.type === `BEZIER_${kind}`);
    const rational = e.parts.filter(p => p.type === rationalType);
    if (!base.length && !knots.length && !rational.length) return null;
    const subject = () => {
      for (const [number, entity] of data) if (entity === e) return `complex B-spline ${kind.toLowerCase()} #${number}`;
      return `complex B-spline ${kind.toLowerCase()}`;
    };
    if (!base.length) stepRefuse(`${subject()} is missing its ${baseType} component`);
    if (base.length > 1 || rational.length > 1) stepRefuse(`${subject()} has duplicate B-spline components`);
    if (!knots.length) stepRefuse(`${subject()} is missing a knot-form component`);
    if (knots.length > 1) stepRefuse(`${subject()} has conflicting or duplicate knot-form components`);
    const form = knots[0];
    if (form.type !== explicitType) {
      if (form.args.length) stepRefuse(`${subject()} has malformed ${form.type} component attributes`);
      stepRefuse(`${subject()} knot form ${form.type} is not supported yet`);
    }
    return { base: base[0].args, knots: form.args, weights: rational[0] };
  };
  const pointOf = (v: StepValue): Point => {
    const e = get(v);
    if (e.type !== 'CARTESIAN_POINT') stepRefuse(`expected a point, found ${e.type}`);
    const p = list(e.args[1]);
    if (p.length !== 3) stepRefuse(`CARTESIAN_POINT requires 3 coordinates, found ${p.length}`);
    return [num(p[0]), num(p[1]), num(p[2])];
  };
  const dirOf = (v: StepValue): Point => {
    const e = get(v);
    if (e.type !== 'DIRECTION') stepRefuse(`expected a direction, found ${e.type}`);
    const p = list(e.args[1]);
    if (p.length !== 3) stepRefuse(`DIRECTION requires 3 components, found ${p.length}`);
    const q: Point = [num(p[0]), num(p[1]), num(p[2])];
    if (!(len(q) > 0)) stepRefuse('DIRECTION vector must be nonzero');
    return unit(q);
  };
  const frameOf = (v: StepValue): Frame => { const a = get(v).args; const z = a[2] === null ? [0, 0, 1] as Point : dirOf(a[2]); let x = a[3] === null || a[3] === undefined ? (Math.abs(z[0]) < 0.9 ? [1, 0, 0] as Point : [0, 1, 0] as Point) : dirOf(a[3]); x = unit(reject3(x, z)); return { o: pointOf(a[1]), x, y: cross(z, x), z }; };
  const offsetPoint = (v: StepValue, direction = false): Point => {
    const e = get(v), p = e.args[1];
    if (e.type !== (direction ? 'DIRECTION' : 'CARTESIAN_POINT') || !Array.isArray(p) || p.length !== 3) stepRefuse('OFFSET_SURFACE requires finite three-dimensional frame values');
    for (const x of p as StepValue[]) if (typeof x !== 'number' || !Number.isFinite(x)) stepRefuse('OFFSET_SURFACE requires finite three-dimensional frame values');
    const q = p as Point;
    if (direction && (!(len(q) > 0) || !Number.isFinite(len(q)))) stepRefuse('OFFSET_SURFACE frame direction must be finite and nonzero');
    return q;
  };
  const offsetAxes = new WeakMap<Frame, Point>();
  const offsetFrameOf = (v: StepValue): Frame => {
    const e = get(v), a = e.args;
    if (e.type !== 'AXIS2_PLACEMENT_3D' || a.length !== 4) stepRefuse('OFFSET_SURFACE requires AXIS2_PLACEMENT_3D');
    const o = offsetPoint(a[1]), rawAxis = a[2] === null ? [0, 0, 1] as Point : offsetPoint(a[2], true), z = unit(rawAxis);
    const rawX = a[3] === null ? (Math.abs(z[0]) < 0.9 ? [1, 0, 0] as Point : [0, 1, 0] as Point) : offsetPoint(a[3], true);
    const perpendicular = reject3(rawX, z);
    if (!(len(perpendicular) > 0) || !Number.isFinite(len(perpendicular))) stepRefuse('OFFSET_SURFACE frame directions must not be parallel');
    const x = unit(perpendicular), y = cross(z, x);
    if (!(len(y) > 0) || !Number.isFinite(len(y))) stepRefuse('OFFSET_SURFACE frame is degenerate');
    if (Math.abs(dot(x, z)) > 1e-12) stepRefuse('OFFSET_SURFACE nearly parallel frame directions are not supported yet');
    const f = { o, x, y, z }; offsetAxes.set(f, rawAxis); return f;
  };

  // Vertices.
  const points = new Map<string, Point>();
  const vertexOf = (v: StepValue) => { const n = refNo(v), vid = `${id}_v${n}`; if (!points.has(vid)) points.set(vid, pointOf(get(v).args[1])); return vid; };

  // Edges, in their own direction (first vertex to second).
  const edges = new Map<string, IEdge>();
  const sourceCurves = new Map<string, StepEntity>();
  const sourceSenses = new Map<string, boolean>();
  const generatedEdges = new Set<string>();
  const isCurveWrapper = (e: StepEntity): boolean =>
    e.type === 'SURFACE_CURVE' || e.type === 'SEAM_CURVE' || e.type === 'TRIMMED_CURVE';
  const unwrapChain = (source: StepValue): { e: StepEntity; trimmed?: StepEntity } => {
    let ref = source, e = get(ref), trimmed: StepEntity | undefined;
    let seen: Set<StepEntity> | undefined;
    while (isCurveWrapper(e)) {
      seen ??= new Set();
      if (seen.has(e)) stepRefuse(`cyclic curve wrapper #${refNo(ref)} (${e.type})`);
      seen.add(e);
      if (e.type === 'TRIMMED_CURVE') trimmed = e;
      ref = e.args[1];
      e = get(ref);
    }
    return { e, trimmed };
  };
  const offsetCurveChain = (raw: StepEntity, coneIdentity = false): { e: StepEntity; trimmed?: StepEntity } => {
    const seen = new Set<StepEntity>();
    let e = raw, trimmed: StepEntity | undefined;
    while (isCurveWrapper(e)) {
      if (seen.has(e) || seen.size >= 32) stepRefuse('OFFSET_SURFACE boundary wrapper cycle or depth is not supported yet');
      if (coneIdentity) coneWrapper(e);
      if (e.type === 'TRIMMED_CURVE') trimmed = e;
      seen.add(e);
      e = get(e.args[1]);
    }
    return { e, trimmed };
  };
  const offsetCurveEntity = (raw: StepEntity, coneIdentity = false): StepEntity => offsetCurveChain(raw, coneIdentity).e;
  const trimParam = (trimList: StepValue): number | undefined => {
    if (!Array.isArray(trimList)) return undefined;
    for (const item of trimList) {
      if (item && typeof item === 'object' && 'type' in item && item.type === 'PARAMETER_VALUE' && Array.isArray(item.args) && typeof item.args[0] === 'number' && Number.isFinite(item.args[0])) {
        return item.args[0];
      }
    }
    return undefined;
  };
  const applyBsplineTrim = (c: Curve, trimmed: StepEntity | undefined, a?: Point, b?: Point): Curve => {
    if (!trimmed || trimmed.args.length < 5) return c;
    const t1 = trimParam(trimmed.args[2]), t2 = trimParam(trimmed.args[3]);
    if (t1 === undefined || t2 === undefined || Math.abs(t2 - t1) <= 1e-13) return c;
    const [dom0, dom1] = curveDomain(c), tLo = Math.min(t1, t2), tHi = Math.max(t1, t2), eps = 1e-12 * (dom1 - dom0);
    if (tLo < dom0 - eps || tHi > dom1 + eps) return c;
    const senseAgree = trimmed.args[4] && typeof trimmed.args[4] === 'object' && 'enum' in trimmed.args[4] ? (trimmed.args[4] as { enum: string }).enum !== 'F' : true;
    const pLo = Math.max(dom0, tLo), pHi = Math.min(dom1, tHi);
    const subCurve = (pLo <= dom0 + eps && pHi >= dom1 - eps) ? c : trimCurveDomainExact(c, pLo, pHi, `${c.id}_tr`);
    const forwardInDir = (t2 >= t1) === senseAgree;
    const oriented = forwardInDir ? subCurve : reverseCurve(subCurve);
    if (a && b) {
      const [o0, o1] = curveDomain(oriented);
      const errTrim = dist(evaluateCurve(oriented, o0), a) + dist(evaluateCurve(oriented, o1), b);
      const errFull = dist(evaluateCurve(c, dom0), a) + dist(evaluateCurve(c, dom1), b);
      if (errFull < 1e-6 && errTrim > errFull + 1e-6) return c;
    }
    return oriented;
  };
  const geoOf = (source: StepValue, a: Point, b: Point, same: boolean): Geo => {
    const { e, trimmed } = trackOffsets ? offsetCurveChain(get(source)) : unwrapChain(source);
    if (e.type === 'LINE') return { kind: 'line', p: a, q: b };
    if (e.type === 'CIRCLE' || e.type === 'ELLIPSE') {
      const f = frameOf(e.args[1]), ra = num(e.args[2]), rb = e.type === 'ELLIPSE' ? num(e.args[3]) : ra;
      if (!(ra > 0 && rb > 0)) stepRefuse(`${e.type} radius must be positive`);
      const ang = (p: Point) => { const d = sub(p, f.o); return Math.atan2(dot(d, f.y) / rb, dot(d, f.x) / ra); };
      // The curve runs counter-clockwise about its axis; the edge with it (same) or against it.
      const t0 = ang(a); let sweep = same ? wrap(ang(b) - t0) : -wrap(t0 - ang(b));
      if (Math.abs(sweep) <= 1e-12) sweep = same ? TAU : -TAU; // a closed edge goes once round
      return { kind: 'conic', f, a: ra, b: rb, t0, sweep };
    }
    const rawCurve = bsplineOf(e);
    if (!rawCurve) return stepRefuse(`${e.type} curves are not supported yet`);
    const c = same ? applyBsplineTrim(rawCurve, trimmed, a, b) : reverseCurve(applyBsplineTrim(rawCurve, trimmed, b, a));
    return { kind: 'curve', c };
  };
  const bsplineOf = (e: StepEntity): Curve | null => parseStepBsplineCurve(e, pointOf, splineParts);
  /** A swept curve; a line gives an analytic surface instead (a plane, cylinder or cone). */
  const sweptOf = (source: StepValue): Swept | { line: Point; dir: Point } => {
    const { e, trimmed } = unwrapChain(source);
    if (e.type === 'LINE') return { line: pointOf(e.args[1]), dir: dirOf(get(e.args[2]).args[1]) };
    if (e.type === 'CIRCLE' || e.type === 'ELLIPSE') {
      const ra = num(e.args[2]), rb = e.type === 'ELLIPSE' ? num(e.args[3]) : ra;
      if (!(ra > 0 && rb > 0)) stepRefuse(`${e.type} radius must be positive`);
      return { kind: 'conic', f: frameOf(e.args[1]), a: ra, b: rb };
    }
    const rawCurve = bsplineOf(e);
    if (!rawCurve) return stepRefuse(`surfaces swept by ${e.type} curves are not supported yet`);
    return { kind: 'curve', c: applyBsplineTrim(rawCurve, trimmed) };
  };
  type OffsetBasisKind = 'plane' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'bspline';
  const offsetPrimitive = (edge: StepEntity, basisKind: OffsetBasisKind, coneIdentity = false): void => {
    if (coneIdentity) coneEdge(edge, get);
    if (edge.args.length !== 5) stepRefuse('OFFSET_SURFACE source EDGE_CURVE requires five attributes');
    for (let i = 1; i <= 2; i++) {
      const vertex = get(edge.args[i]);
      if (vertex.type !== 'VERTEX_POINT' || vertex.args.length !== 2) stepRefuse('OFFSET_SURFACE source edge requires VERTEX_POINT endpoints');
      offsetPoint(vertex.args[1]);
    }
    const raw = offsetCurveEntity(get(edge.args[3]), coneIdentity), sense = edge.args[4];
    if (coneIdentity) conePrimitive(raw, get);
    if ((basisKind === 'sphere' || basisKind === 'torus') && raw.type !== 'CIRCLE') stepRefuse(`OFFSET_SURFACE ${basisKind === 'sphere' ? 'spherical' : 'toroidal'} boundary ${raw.type} is not supported yet`);
    if (basisKind === 'cone' && raw.type !== 'LINE' && raw.type !== 'CIRCLE') stepRefuse(`OFFSET_SURFACE conical boundary ${raw.type} is not supported yet`);
    if (!sense || typeof sense !== 'object' || !('enum' in sense) || sense.enum !== 'T' && sense.enum !== 'F') stepRefuse('OFFSET_SURFACE source EDGE_CURVE same_sense must be BOOLEAN');
    if (raw.type === 'LINE') {
      offsetPoint(raw.args[1]); const v = get(raw.args[2]);
      if (v.type !== 'VECTOR' || typeof v.args[2] !== 'number' || !Number.isFinite(v.args[2]) || !(v.args[2] > 0)) stepRefuse('OFFSET_SURFACE source LINE requires a finite positive vector');
      offsetPoint(v.args[1], true);
    } else if (raw.type === 'CIRCLE' || raw.type === 'ELLIPSE') {
      offsetFrameOf(raw.args[1]);
      for (let i = 2; i < (raw.type === 'CIRCLE' ? 3 : 4); i++) if (typeof raw.args[i] !== 'number' || !Number.isFinite(raw.args[i]) || !(raw.args[i] as number > 0)) stepRefuse('OFFSET_SURFACE source conic requires finite positive radii');
    } else if (!(basisKind === 'bspline' && bsplineOf(raw) !== null)) {
      stepRefuse(`OFFSET_SURFACE boundary ${raw.type} is not supported yet`);
    }
  };
  const edgeOf = (v: StepValue, offsetBasis?: OffsetBasisKind, coneIdentity = false): IEdge => {
    const n = refNo(v), eid = `${id}_e${n}`; let x = edges.get(eid);
    const e = get(v); if (e.type !== 'EDGE_CURVE') stepRefuse(`${e.type} edges are not supported`);
    if (offsetBasis) offsetPrimitive(e, offsetBasis, coneIdentity);
    if (x) return x;
    const a = vertexOf(e.args[1]), b = vertexOf(e.args[2]);
    x = { id: eid, geo: geoOf(e.args[3], points.get(a)!, points.get(b)!, flag(e.args[4])), v: [a, b], ...(e.args[0] ? { name: e.args[0] as string } : {}) };
    if (trackOffsets) { sourceCurves.set(eid, offsetCurveEntity(get(e.args[3]))); sourceSenses.set(eid, flag(e.args[4])); }
    edges.set(eid, x); return x;
  };

  // Surfaces.
  // File distance accuracy is scanned upfront so NURBS offset fitting uses declared model precision when present.
  let accuracy = 0;
  for (const e of data.values()) {
    if (e.type === 'UNCERTAINTY_MEASURE_WITH_UNIT' && e.args[2] === 'distance_accuracy_value') {
      const m = e.args[0] as { type?: string; args?: StepValue[] } | number;
      const x = typeof m === 'number' ? m : Array.isArray(m?.args) ? m.args[0] as number : NaN;
      if (Number.isFinite(x)) accuracy = Math.max(accuracy, x);
    }
  }
  interface NurbsOffsetMeta { readonly result: NurbsOffsetSurfaceResult; readonly basisType: string; readonly distance: number }
  const offsetDefinitions = new Set<SurfDef>(), offsetPatches = new Map<Surface, OffsetSupport>();
  const offsetBasisKinds = new Map<SurfDef, OffsetBasisKind>();
  const nurbsOffsets = new Map<SurfDef, NurbsOffsetMeta>(), nurbsOffsetPatches = new Map<Surface, NurbsOffsetMeta>();
  const coneIdentities = new Set<SurfDef>(), coneIdentityPatches = new WeakSet<Surface>();
  const bsplineSurfaceOf = (e: StepEntity): Surface | null => {
    let s: Surface | null = null;
    if (e.type === 'B_SPLINE_SURFACE_WITH_KNOTS') {
      const g = e.args, degreeU = num(g[1]), degreeV = num(g[2]), rows = list(g[3]).map(r => list(r).map(pointOf));
      const cpU = rows.length, cpV = rows[0]?.length ?? 0;
      s = makeSurface('s', degreeU, degreeV, expand(list(g[10]).map(num), list(g[8]).map(num), degreeU, cpU), expand(list(g[11]).map(num), list(g[9]).map(num), degreeV, cpV), rows, rows.map(r => r.map(() => 1)));
    } else {
      const spline = splineParts(e, 'SURFACE');
      if (spline) {
        const { base: bs, knots: kn, weights: w } = spline, degreeU = num(bs[0]), degreeV = num(bs[1]), rows = list(bs[2]).map(r => list(r).map(pointOf));
        const cpU = rows.length, cpV = rows[0]?.length ?? 0;
        s = makeSurface('s', degreeU, degreeV, expand(list(kn[2]).map(num), list(kn[0]).map(num), degreeU, cpU), expand(list(kn[3]).map(num), list(kn[1]).map(num), degreeV, cpV), rows, w ? list(w.args[0]).map(r => list(r).map(num)) : rows.map(r => r.map(() => 1)));
      }
    }
    if (s) {
      try { validateSurface(s); } catch (err) { stepRefuse((err as Error).message); }
    }
    return s;
  };
  const surfDefOf = (e: StepEntity, solid: number): SurfDef => {
    if (e.type === 'OFFSET_SURFACE') {
      if (e.args.length !== 4 || typeof e.args[0] !== 'string' || typeof e.args[2] !== 'number' || !Number.isFinite(e.args[2])) stepRefuse('OFFSET_SURFACE requires a string name, finite numeric distance and four attributes');
      const logical = e.args[3];
      if (!logical || typeof logical !== 'object' || !('enum' in logical) || !['T', 'F', 'U'].includes(logical.enum)) stepRefuse('OFFSET_SURFACE self_intersect must be LOGICAL T, F or U');
      const base = get(e.args[1]);
      if (base.type === 'CONICAL_SURFACE' && e.zeroOffsetDistance) {
        requireRadianCone(solid);
        coneRecord(base, 'CONICAL_SURFACE', 4); coneFrame(base.args[1], get);
        const r = base.args[2], angle = base.args[3];
        if (typeof r !== 'number' || !Number.isFinite(r) || typeof angle !== 'number' || !Number.isFinite(angle)) stepRefuse('OFFSET_SURFACE exact-zero cone requires finite radius and semi-angle');
        const radius = r as number, semi = angle as number;
        if (!(radius > 0) || !(semi > 0 && semi < Math.PI / 2)) coneIdentityUnsupported('a positive reference radius and semi-angle between zero and pi/2 are required');
        offsetFrameOf(base.args[1]); // Validate, but retain the legacy construction's normalization order.
        const sd: Extract<SurfDef, { kind: 'cone' }> = { kind: 'cone', f: frameOf(base.args[1]), r: num(base.args[2]), tan: Math.tan(num(base.args[3])) };
        if (!Number.isFinite(sd.tan) || !(sd.tan > 0)) coneIdentityUnsupported('the cone slope is not finite and positive');
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'cone'); coneIdentities.add(sd); return sd;
      }
      const distance = e.args[2] as number;
      if (base.type === 'CONICAL_SURFACE') {
        if (distance === 0) stepRefuse('OFFSET_SURFACE basis CONICAL_SURFACE is not supported yet (nonzero distance underflowed to zero in binary64)');
        requireRadianCone(solid);
        if (base.args.length !== 4) stepRefuse('OFFSET_SURFACE basis has invalid attributes');
        const f = offsetFrameOf(base.args[1]), radiusVal = base.args[2], angleVal = base.args[3];
        if (typeof radiusVal !== 'number' || !Number.isFinite(radiusVal) || !(radiusVal > 0)) return stepRefuse('OFFSET_SURFACE cone basis radius must be finite and positive');
        if (typeof angleVal !== 'number' || !Number.isFinite(angleVal) || !(angleVal > 0 && angleVal < Math.PI / 2)) return stepRefuse('OFFSET_SURFACE cone basis semi-angle must lie in (0, pi/2)');
        const radius = radiusVal, angle = angleVal;
        const tan = Math.tan(angle), result = radius + distance / Math.cos(angle);
        if (!Number.isFinite(tan) || !(tan > 0) || !Number.isFinite(result)) stepRefuse('OFFSET_SURFACE cone offset geometry is not finite');
        const sd: ConeOffsetSupport = { kind: 'cone', f, r: result, tan, input: { origin: f.o, axis: offsetAxes.get(f)!, distance, radius, angle } };
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'cone'); return sd;
      }
      if (base.type === 'TOROIDAL_SURFACE') {
        if (base.args.length !== 4) stepRefuse('OFFSET_SURFACE basis has invalid attributes');
        const f = offsetFrameOf(base.args[1]), majorVal = base.args[2], minorVal = base.args[3];
        if (typeof majorVal !== 'number' || !Number.isFinite(majorVal) || !(majorVal > 0) || typeof minorVal !== 'number' || !Number.isFinite(minorVal) || !(minorVal > 0)) return stepRefuse('OFFSET_SURFACE torus basis radii must be finite and positive');
        const majorRadius = majorVal, minorRadius = minorVal;
        if (!(majorRadius > minorRadius)) stepRefuse('OFFSET_SURFACE torus basis requires major radius larger than minor radius (not supported yet)');
        const result = minorRadius + distance;
        if (!Number.isFinite(result) || !(result > 0)) stepRefuse('OFFSET_SURFACE torus minor radius at or beyond collapse is not supported yet');
        if (!(majorRadius > result)) stepRefuse('OFFSET_SURFACE torus offset reaches spindle self-intersection (not supported yet)');
        const sd: TorusOffsetSupport = { kind: 'torus', f, R: majorRadius, r: result, input: { origin: f.o, axis: offsetAxes.get(f)!, distance, majorRadius, minorRadius } };
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'torus'); return sd;
      }
      if (base.type === 'PLANE' || base.type === 'CYLINDRICAL_SURFACE' || base.type === 'SPHERICAL_SURFACE') {
        if (base.args.length !== (base.type === 'PLANE' ? 2 : 3)) stepRefuse('OFFSET_SURFACE basis has invalid attributes');
        const f = offsetFrameOf(base.args[1]);
        const input = { origin: f.o, axis: offsetAxes.get(f)!, distance }; let sd: OffsetSupport;
        if (base.type === 'PLANE') {
          const o = addScaled(f.o, f.z, distance);
          if (!o.every(Number.isFinite)) stepRefuse('OFFSET_SURFACE plane origin is not finite');
          sd = { kind: 'plane', f: { ...f, o }, input };
          offsetBasisKinds.set(sd, 'plane');
        } else if (base.type === 'SPHERICAL_SURFACE') {
          const value = base.args[2];
          if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) stepRefuse('OFFSET_SURFACE sphere basis radius must be finite and positive');
          const r = value as number, result = r + distance;
          if (!Number.isFinite(result) || !(result > 0)) stepRefuse('OFFSET_SURFACE sphere radius at or beyond collapse is not supported yet');
          sd = { kind: 'sphere', f, r: result, input: { ...input, radius: r } };
          offsetBasisKinds.set(sd, 'sphere');
        } else {
          const value = base.args[2];
          if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) stepRefuse('OFFSET_SURFACE cylinder basis radius must be finite and positive');
          const r = value as number, result = r + distance;
          if (!Number.isFinite(result) || !(result > 0)) stepRefuse('OFFSET_SURFACE cylinder radius at or beyond collapse is not supported yet');
          sd = { kind: 'cylinder', f, r: result, input: { ...input, radius: r } };
          offsetBasisKinds.set(sd, 'cylinder');
        }
        // self_intersect is advisory; ADVANCED_FACE.same_sense does not change the offset sign.
        offsetDefinitions.add(sd); return sd;
      }
      const baseSurface = bsplineSurfaceOf(base);
      if (baseSurface) {
        const result = buildNurbsOffsetSurface(baseSurface, distance, (e.args[0] as string) || base.type, accuracy > 0 ? accuracy : undefined);
        const sd: SurfDef = { kind: 'bspline', s: result.surface };
        nurbsOffsets.set(sd, { result, basisType: base.type, distance });
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'bspline'); return sd;
      }
      stepRefuse(`OFFSET_SURFACE basis ${base.type} is not supported yet`);
    }
    if (e.type === 'PLANE') return { kind: 'plane', f: frameOf(e.args[1]) };
    if (e.type === 'CYLINDRICAL_SURFACE') {
      const r = num(e.args[2]);
      if (!(r > 0)) stepRefuse('CYLINDRICAL_SURFACE radius must be positive');
      return { kind: 'cylinder', f: frameOf(e.args[1]), r };
    }
    if (e.type === 'CONICAL_SURFACE') {
      requireRadianCone(solid);
      const r = num(e.args[2]), semiAngle = num(e.args[3]), tan = Math.tan(semiAngle);
      if (!(r >= 0) || !Number.isFinite(tan) || Math.abs(semiAngle) <= 0 || Math.abs(semiAngle) >= Math.PI / 2) {
        stepRefuse('CONICAL_SURFACE radius or semi-angle is invalid');
      }
      return { kind: 'cone', f: frameOf(e.args[1]), r, tan };
    }
    if (e.type === 'SPHERICAL_SURFACE') {
      const r = num(e.args[2]);
      if (!(r > 0)) stepRefuse('SPHERICAL_SURFACE radius must be positive');
      return { kind: 'sphere', f: frameOf(e.args[1]), r };
    }
    if (e.type === 'TOROIDAL_SURFACE') {
      const R = num(e.args[2]), r = num(e.args[3]);
      if (!(R > 0 && r > 0)) stepRefuse('TOROIDAL_SURFACE radii must be positive');
      return { kind: 'torus', f: frameOf(e.args[1]), R, r };
    }
    const bspline = bsplineSurfaceOf(e);
    if (bspline) return { kind: 'bspline', s: bspline };
    if (e.type === 'SURFACE_OF_LINEAR_EXTRUSION') {
      const vec = get(e.args[2]), d = scale(dirOf(vec.args[1]), 1), w = sweptOf(e.args[1]);
      // σ = C(u) + v·V with V the vector (its magnitude scales v only: the patch spans the face).
      if ('line' in w) { const x = unit(w.dir), z = unitCross(x, d); if (!(len(cross(x, d)) > 1e-9)) stepRefuse('an extrusion of a line along itself'); return { kind: 'plane', f: { o: w.line, x, y: cross(z, x), z } }; }
      return { kind: 'extrusion', swept: w, d };
    }
    if (e.type === 'SURFACE_OF_REVOLUTION') {
      const ax = get(e.args[2]), o = pointOf(ax.args[1]), z = ax.args[2] === null ? [0, 0, 1] as Point : dirOf(ax.args[2]), w = sweptOf(e.args[1]);
      // The meridian the curve lies in: from its points off the axis.
      const probe: Point[] = 'line' in w ? [w.line, add(w.line, w.dir)] : w.kind === 'curve' ? w.c.controlPoints as Point[] : [0, 1, 2, 3].map(k => sweptAt(w, k * Math.PI / 2));
      const radial = (p: Point) => { const q = sub(p, o); return reject3(q, z); };
      const far = probe.map(radial).reduce((m, r) => len(r) > len(m) ? r : m, [0, 0, 0] as Point);
      if (!(len(far) > 1e-9)) stepRefuse('a surface of revolution of a curve on its axis');
      const x = unit(far), y = cross(z, x), size = Math.max(1, ...probe.map(p => dist(p, o)));
      if (probe.some(p => Math.abs(dot(radial(p), y)) > 1e-7 * size)) stepRefuse('a surface of revolution of a curve off a plane through its axis is not supported yet');
      const f: Frame = { o, x, y, z };
      if ('line' in w) {
        // A line turned about the axis: a cylinder (parallel) or a cone.
        const dir = dot(w.dir, z) < 0 ? neg(w.dir) : w.dir, along = dot(dir, z), q = sub(w.line, o);
        if (Math.abs(along) < 1e-9) stepRefuse('a surface of revolution of a line square to its axis (a plane ring) is not supported yet');
        const t = -dot(q, z) / along, foot = addScaled(w.line, dir, t), r = dotSub(foot, o, x), slope = dot(dir, x) / along;
        const fr: Frame = { o, x, y, z };
        return Math.abs(slope) < 1e-12 ? { kind: 'cylinder', f: fr, r } : { kind: 'cone', f: fr, r, tan: slope };
      }
      return { kind: 'revolution', swept: w, f };
    }
    return stepRefuse(`${e.type} surfaces are not supported yet`);
  };

  // Faces and bodies.
  const faces: IFace[] = [];
  const colours = readSurfaceColours(data);
  const faceOf = (v: StepValue, k: number, solid: number): IFace => {
    const e = get(v); if (e.type !== 'ADVANCED_FACE' && e.type !== 'FACE_SURFACE') stepRefuse(`${e.type} faces are not supported`);
    const sd = surfDefOf(get(e.args[2]), solid), offset = offsetDefinitions.has(sd), coneIdentity = coneIdentities.has(sd);
    const offsetBasis = offset ? offsetBasisKinds.get(sd) : undefined;
    if (coneIdentity) { coneRecord(e, e.type, 4); if (!Array.isArray(e.args[1])) stepRefuse('OFFSET_SURFACE exact-zero cone face requires a bound list'); }
    if (offset) {
      const sense = e.args[3];
      if (!sense || typeof sense !== 'object' || !('enum' in sense) || sense.enum !== 'T' && sense.enum !== 'F') stepRefuse('OFFSET_SURFACE face same_sense must be BOOLEAN T or F');
    }
    const loops: ILoop[] = [];
    const vertexLoopInfos: { vid: string; outer: boolean }[] = [];
    for (const bv of list(e.args[1])) {
      const b = get(bv), loop = get(b.args[1]);
      if (coneIdentity) {
        if (b.type !== 'FACE_OUTER_BOUND' || loop.type !== 'EDGE_LOOP') coneIdentityUnsupported('one FACE_OUTER_BOUND with an EDGE_LOOP is required');
        coneRecord(b, 'FACE_OUTER_BOUND', 3); coneBoolean(b.args[2]); coneRecord(loop, 'EDGE_LOOP', 2);
        if (!Array.isArray(loop.args[1])) stepRefuse('OFFSET_SURFACE exact-zero cone loop requires an oriented edge list');
      }
      if (loop.type === 'VERTEX_LOOP') {
        if (loop.args.length !== 2) stepRefuse('VERTEX_LOOP requires a name and a VERTEX_POINT');
        vertexLoopInfos.push({ vid: vertexOf(loop.args[1]), outer: b.type === 'FACE_OUTER_BOUND' });
        continue;
      }
      if (loop.type !== 'EDGE_LOOP') stepRefuse(`${loop.type} bounds are not supported yet`);
      let uses = list(loop.args[1]).map(ov => { const o = get(ov); if (coneIdentity) { coneRecord(o, 'ORIENTED_EDGE', 5); coneBoolean(o.args[4]); if (o.args[1] !== DERIVED || o.args[2] !== DERIVED) stepRefuse('OFFSET_SURFACE exact-zero cone ORIENTED_EDGE endpoints must be derived'); } return { edge: edgeOf(o.args[3], offsetBasis, coneIdentity).id, fwd: flag(o.args[4]) }; });
      if (!flag(b.args[2])) uses = [...uses].reverse().map(u => ({ edge: u.edge, fwd: !u.fwd }));
      loops.push({ outer: b.type === 'FACE_OUTER_BOUND', uses });
    }
    const vertexPoles: string[] = [], bsplinePoles: string[] = [];
    for (const info of vertexLoopInfos) {
      // A VERTEX_LOOP may carry the FACE_OUTER_BOUND role (OCCT writes one for closed bi-polar B-spline
      // ellipsoids): on a singular carrier the outer/inner label of a point bound is not meaningful, and the
      // validator below still refuses a VERTEX_LOOP that is not a true surface singularity.
      const { keepPole } = validateVertexLoopOnSurface(
        sd,
        points.get(info.vid)!,
        info.vid,
        loops,
        edges,
        accuracy > 1e-6 ? accuracy : 1e-6,
        (e.args[0] as string) || `face_${k}`,
      );
      if (keepPole && !vertexPoles.includes(info.vid)) vertexPoles.push(info.vid);
      if (sd.kind === 'bspline' && !bsplinePoles.includes(info.vid)) bsplinePoles.push(info.vid);
    }
    if (coneIdentity) coneFrustumLoop(loops, edges);
    if (loops.length && !loops.some(l => l.outer)) loops[0].outer = true;
    const faceEntityRef = refNo(v);
    const faceId = `${id}_f${k}_${faceEntityRef}`;
    return {
      color: colours.get(faceEntityRef),
      id: faceId,
      sd,
      same: flag(e.args[3]),
      loops,
      ...(vertexPoles.length ? { vertexPoles } : {}),
      ...(bsplinePoles.length && !loops.length ? { bsplinePoles } : {}),
      ...(e.args[0] ? { name: e.args[0] as string } : {}),
    };
  };
  const bodies: { color?: string; id: string; kind: 'solid' | 'sheet'; shells: { id: string; ref: number; closed: boolean; voidShell: boolean; flip: boolean; faces: IFace[] }[] }[] = [];
  let k = 0;
  let solidIdx = 0;
  let totalSolids = 0;
  const isBrepShapeType = (t: string) => t === 'MANIFOLD_SOLID_BREP' || t === 'BREP_WITH_VOIDS' || t === 'SHELL_BASED_SURFACE_MODEL';
  for (const [n, e] of data) {
    if (isBrepShapeType(e.type) && (!filter?.solids || filter.solids.has(n))) totalSolids++;
  }
  for (const [n, e] of data) {
    if (!isBrepShapeType(e.type)) continue;
    if (filter?.solids && !filter.solids.has(n)) continue;
    throwIfCancelled();
    reportStageProgress('Importing STEP solids', solidIdx++, Math.max(1, totalSolids));
    if (e.type === 'SHELL_BASED_SURFACE_MODEL') {
      const shellRefs = e.args[1];
      if (!Array.isArray(shellRefs) || shellRefs.length === 0) stepRefuse(`SHELL_BASED_SURFACE_MODEL #${n} requires at least one shell`);
      const usedShells = new Set<number>(), usedFaces = new Set<number>();
      const shells = list(shellRefs).map((sv, si) => {
        let raw = sv, shell = get(sv), flip = false;
        if (shell.type === 'ORIENTED_OPEN_SHELL' || shell.type === 'ORIENTED_CLOSED_SHELL') {
          const expectedBase = shell.type === 'ORIENTED_OPEN_SHELL' ? 'OPEN_SHELL' : 'CLOSED_SHELL';
          const orientation = shell.args[3];
          if (shell.args.length !== 4 || shell.args[1] !== DERIVED || !orientation || typeof orientation !== 'object' || !('enum' in orientation) || (orientation.enum !== 'T' && orientation.enum !== 'F')) {
            return stepRefuse(`${shell.type} #${refNo(sv)} requires a derived face set and boolean orientation`);
          }
          flip = orientation.enum === 'F';
          raw = shell.args[2];
          shell = get(raw);
          if (shell.type !== expectedBase) stepRefuse(`oriented shell #${refNo(sv)} must reference a plain ${expectedBase}; nested wrappers are not supported`);
        }
        if (shell.type !== 'OPEN_SHELL' && shell.type !== 'CLOSED_SHELL') stepRefuse(`${shell.type} is not supported in SHELL_BASED_SURFACE_MODEL #${n}`);
        const closed = shell.type === 'CLOSED_SHELL';
        const ref = refNo(raw), shellFaces = shell.args[1];
        if (usedShells.has(ref)) stepRefuse(`SHELL_BASED_SURFACE_MODEL #${n} references ${shell.type} #${ref} more than once`);
        usedShells.add(ref);
        if (!Array.isArray(shellFaces) || shellFaces.length === 0) return stepRefuse(`${shell.type} #${ref} requires a non-empty face set`);
        const fs = shellFaces.map(fv => {
          const f = faceOf(fv, k++, n);
          if (usedFaces.has(refNo(fv))) stepRefuse(`SHELL_BASED_SURFACE_MODEL #${n} references face #${refNo(fv)} more than once`);
          usedFaces.add(refNo(fv));
          faces.push(f);
          return f;
        });
        return { id: `${id}_sh${n}_${si}`, ref, closed, voidShell: false, flip, faces: fs };
      });
      bodies.push({ color: colours.get(n), id: `${id}_b${n}`, kind: 'sheet', shells });
      continue;
    }
    const hasVoids = e.type === 'BREP_WITH_VOIDS';
    const voids = e.args[2];
    if (hasVoids && (!Array.isArray(voids) || voids.length === 0)) stepRefuse(`BREP_WITH_VOIDS #${n} requires at least one void shell`);
    const usedShells = new Set<number>(), usedFaces = new Set<number>();
    const shells = [e.args[1], ...(hasVoids ? list(voids) : [])].map((sv, si) => {
      const voidShell = si !== 0;
      let raw = sv, shell = get(sv);
      if (voidShell) {
        if (shell.type !== 'ORIENTED_CLOSED_SHELL') stepRefuse(`BREP_WITH_VOIDS #${n} requires ORIENTED_CLOSED_SHELL for each void`);
        const orientation = shell.args[3];
        if (shell.args.length !== 4 || shell.args[1] !== DERIVED || !orientation || typeof orientation !== 'object' || !('enum' in orientation) || orientation.enum !== 'F') {
          stepRefuse(`ORIENTED_CLOSED_SHELL #${refNo(sv)} void requires a derived face set and orientation .F.`);
        }
        raw = shell.args[2];
        shell = get(raw);
        if (shell.type !== 'CLOSED_SHELL') stepRefuse(`ORIENTED_CLOSED_SHELL #${refNo(sv)} must reference a plain CLOSED_SHELL; nested wrappers are not supported`);
      }
      if (shell.type !== 'CLOSED_SHELL') stepRefuse(`${shell.type} is not supported for an outer shell`);
      const ref = refNo(raw), shellFaces = shell.args[1];
      if (usedShells.has(ref)) stepRefuse(`BREP_WITH_VOIDS #${n} references CLOSED_SHELL #${ref} more than once`);
      usedShells.add(ref);
      if (!Array.isArray(shellFaces) || shellFaces.length === 0) return stepRefuse(`CLOSED_SHELL #${ref} requires a non-empty face set`);
      // (One at a time: a big file's faces spread into one call would overflow the stack.)
      const fs = shellFaces.map(fv => {
        const f = faceOf(fv, k++, n);
        if (hasVoids && usedFaces.has(refNo(fv))) stepRefuse(`BREP_WITH_VOIDS #${n} references face #${refNo(fv)} more than once`);
        if (hasVoids) usedFaces.add(refNo(fv));
        faces.push(f);
        return f;
      });
      return { id: `${id}_sh${n}_${si}`, ref, closed: true, voidShell, flip: voidShell, faces: fs };
    });
    bodies.push({ color: colours.get(n), id: `${id}_b${n}`, kind: 'solid', shells });
  }
  // AP242 tessellated bodies (R3.5): facet faces, beside the B-rep solids (a convergent file holds both).
  const meshes = tessellatedBreps(data, id, filter?.meshes);

  return {
    trackOffsets,
    accuracy,
    points,
    edges,
    sourceCurves,
    sourceSenses,
    generatedEdges,
    offsetDefinitions,
    offsetPatches,
    offsetBasisKinds,
    coneIdentities,
    coneIdentityPatches,
    nurbsOffsets,
    nurbsOffsetPatches,
    get,
    bsplineOf,
    offsetPoint,
    offsetFrameOf,
    faces,
    bodies,
    meshes,
  };
}
