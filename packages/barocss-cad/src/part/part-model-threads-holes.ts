import { equationCurveParameters, evaluateEquationCurve, type EquationCurveCloseMode, type EquationCurveRangeUnit } from '../sketch/equation-curve.js';
import { evaluateNurbs2, nurbs2Domain } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { type Brep, type BrepCheckReport, checkBrepStrict } from '../brep/brep-core.js';
import { prismaticFromProfile, type PrismaticSolid } from '../features/prismatic-solid.js';
import type { CurveSegment2, XY } from '../brep/curved-arrangement.js';
import { priorCutRectangle } from './part-prior-rectangular-cut.js';
import type { RotatedPivotStock } from './part-rotated-polygon-draft.js';
import { SIDE_TAG, type SideTags } from '../document/side-names.js';
import { revolveProfile } from '../features/revolve.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { prismaticMassProperties, brepMassProperties, brepSurfaceArea, type MassProperties } from '../brep/solid-mass.js';
import type { FlatPattern } from './part-sheet-types.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Curve, Point, Surface } from '../types.js';
import { dot, sub, dist2, clamp, lenSq, clone3, lineSeg2 } from '../core/vec3.js';
import { encodeBinaryStl, encodeNamedFaceAsciiStl, transformStlPositions } from '../io/stl.js';
import { getSheetFlatPatternProvider } from './part-registry.js';
import { brepBodies } from './part-shell.js';
import { throwIfCancelled } from '../core/cancel.js';
import { boxFaceReplacementFrame } from '../features/drafted-cap-offset.js';
import { CadPartError, CadPartLimits, stepSizeProblem, isRecord, meshArrayOk, splitBodies, empty, lineOnly, brepOf, exactVolume, faceVertices, facetBody, facetTriangles, booleanImpl, setBooleanDispatcher, unionAll, affine, moveAll, rotation, rotate, sweepBrep } from './part-runtime.js';
import type { CadPartDim, CadPartPoint2, CadPartLoopSegment, CadPartFeature, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, Solid, Part, PatternStep, HoleAxisSpec, Result, Frame } from './part-types.js';
import type { RawNurbsSurface } from '../types.js';
import { representation, faceMatchesCosmeticName, partOutputId, namedFaceTargetBrep, bounds, type Tools, frameOf, framed } from './part-model-geometry-utils.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

import { makeCurve, makeSurface } from '../core/math.js';

export function collectSnapshotOutputs(
  docFeatures: readonly CadPartFeature[],
  results: ReadonlyMap<string, Result>,
  consumed: ReadonlyMap<string, Set<number> | 'all'>,
): { outputs: CadPartOutput[]; curveOutputs: CadPartCurveOutput[] } {
  const outputs: CadPartOutput[] = [];
  const curveOutputs: CadPartCurveOutput[] = [];
  for (const feature of docFeatures) {
    const result = results.get(feature.id)!, used = consumed.get(feature.id);
    if (result.kind === 'curve') {
      curveOutputs.push(Object.freeze({ id: feature.id, feature: feature.id, curves: Object.freeze([...result.curves]), report: result.report }));
      continue;
    }
    if (result.kind !== 'solid' || used === 'all') continue;
    result.parts.forEach((part, k) => {
      if (used?.has(k) || empty(part.solid)) return;
      outputs.push(makeOutput(partOutputId(feature, result.parts.length, part, k), feature, part));
    });
  }
  return { outputs, curveOutputs };
}

function coaxialHoleAxes(a: HoleAxisSpec | undefined, b: HoleAxisSpec): boolean {
  if (!a) return false;
  const d = dot(a.dir, b.dir);
  if (Math.abs(Math.abs(d) - 1) > 1e-6) return false;
  const delta = sub(b.origin, a.origin);
  const proj = dot(delta, b.dir);
  return lenSq(delta) - proj * proj <= 1e-10;
}

export function buildHolePart(
  parent: Part,
  solid: Solid,
  ownSteps: readonly PatternStep[],
  holeAxis: HoleAxisSpec,
  at: string,
  parentMeta: { id: string; author?: CadPartFeature } | null,
): Part {
  const baseAt = at.replace(/_p\d+$/, '');
  const sameInlineHolePattern = parentMeta !== null && parentMeta.id.startsWith(`${baseAt}_p`);
  const coaxialCounterbore = parentMeta !== null
    && (parentMeta.author?.kind === 'hole' || parentMeta.author?.kind === 'blind-drill-hole')
    && coaxialHoleAxes(parent.holeAxis, holeAxis);
  const inherited = (sameInlineHolePattern || coaxialCounterbore) && parent.patternSteps?.length ? parent.patternSteps : [];
  return { solid, patternSteps: [...inherited, ...ownSteps], holeAxis };
}

export function mulMat3(A: readonly number[], B: readonly number[]): BrepAffine['matrix'] {
  return [0, 1, 2].flatMap(i => [0, 1, 2].map(j => A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j])) as unknown as BrepAffine['matrix'];
}

export function finishCountersinkHole(
  p: Part, out: Solid, tool: Solid, holeAxis: HoleAxisSpec,
  R: number, e: number, cskDepth: number, cskTanHalf: number, r: number,
  matrix: BrepAffine['matrix'], offset: Point, at: string,
  targetMeta: { id: string; author?: CadPartFeature } | null,
): Part {
  const cone = revolveProfile({
    id: `${at}_csk`,
    profile: [{ kind: 'line', start: [0, -e] }, { kind: 'line', start: [R + e * cskTanHalf, -e] }, { kind: 'line', start: [r, cskDepth] }, { kind: 'line', start: [0, cskDepth] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const coneSolid: Solid = {
    kind: 'brep',
    brep: transformBrep(cone, { matrix, offset }, n => n.split('|').map(q => q.replace(`${at}_csk.`, `${at}.countersink-`)).join('|')),
  };
  return buildHolePart(p, boolean(out, coneSolid, 'difference', at), [{ op: 'difference', solid: tool }, { op: 'difference', solid: coneSolid }], holeAxis, at, targetMeta);
}

/** Parts made from sheets or gears (holes, cuts, single-gear unions) carrying their sheet/gear metadata forward (#1066). */
const carryMetadataFrom = (q: Part, from: Part | undefined): Part => {
  if (!from) return q;
  const hasGear = from.gear || from.gearPlace || from.internalGear || from.internalPlace;
  if (!from.sheet && !hasGear) return q;
  return {
    ...q,
    ...(from.sheet && !q.sheet ? { sheet: from.sheet } : {}),
    ...(from.gear && !q.gear ? { gear: from.gear } : {}),
    ...(from.gearPlace && !q.gearPlace ? { gearPlace: from.gearPlace } : {}),
    ...(from.internalGear && !q.internalGear ? { internalGear: from.internalGear } : {}),
    ...(from.internalPlace && !q.internalPlace ? { internalPlace: from.internalPlace } : {}),
  };
};
export const carrySheet = (r: Result, from: readonly Part[]): Result =>
  r.kind === 'solid' && from.some(p => p.sheet || p.gear || p.gearPlace || p.internalGear || p.internalPlace)
    ? { kind: 'solid', parts: r.parts.map((q, i) => carryMetadataFrom(q, from[i])) }
    : r;
/** A result built on a sketch's own XY, moved onto its plane. */
/** A guide given in world coordinates, into a sketch frame's (z along its normal); left as given when it is not well formed (the loft refuses it). */
function guideInFrame(g: Record<string, unknown>, frame: Frame | undefined): Record<string, unknown> {
  const P = g.controlPoints;
  if (!frame || !Array.isArray(P) || !P.every(q => Array.isArray(q) && q.length === 3 && q.every(x => isFiniteNum(x)))) return g;
  const m = frame.m, o = frame.o;
  return { ...g, controlPoints: (P as number[][]).map(q => { const d = sub(q, o); return [0, 1, 2].map(k => m[k] * d[0] + m[3 + k] * d[1] + m[6 + k] * d[2]); }) };
}
const placed = (frame: Frame | undefined, compute: () => Result): (() => Result) =>
  !frame ? compute : () => { const r = compute(); return r.kind === 'solid' ? moveAll(r.parts, frame.m, frame.o) : r; };

/** A profile loop's points: its lines' starts, sampled arcs, and sampled NURBS curves. */
export function loopPoints(loop: readonly ProfileSegmentInput[]): [number, number][] {
  const out: [number, number][] = [];
  loop.forEach((s, i) => {
    out.push([s.start[0], s.start[1]]);
    if (s.kind === 'arc') {
      const end = loop[(i + 1) % loop.length].start, c = s.center, r = dist2(s.start, c);
      const a0 = Math.atan2(s.start[1] - c[1], s.start[0] - c[0]), a1 = Math.atan2(end[1] - c[1], end[0] - c[0]);
      let sweep = s.direction === 'ccw' ? a1 - a0 : a0 - a1; if (sweep <= 1e-12) sweep += 2 * Math.PI;
      const n = Math.max(2, Math.ceil(sweep / (Math.PI / 16)));
      for (let k = 1; k < n; k++) { const a = a0 + (s.direction === 'ccw' ? 1 : -1) * sweep * k / n; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
      return;
    }
    if (s.kind === 'nurbs') {
      const [u0, u1] = nurbs2Domain(s);
      const n = Math.max(8, s.controlPoints.length * 3);
      for (let k = 1; k < n; k++) {
        const pt = evaluateNurbs2(s, u0 + ((u1 - u0) * k) / n);
        out.push([pt[0], pt[1]]);
      }
    }
  });
  return out;
}

export function equationCurveOuter(
  f: Record<string, unknown>,
  dimTrack: Tools['dim'],
  parameters: Readonly<Record<string, number>>,
  usedParams: Map<string, number>,
  fail: Tools['fail'],
): ProfileSegmentInput[] {
  const mode = f.mode;
  if (mode !== 'parametric' && mode !== 'explicit') {
    fail('INPUT', 'equation-curve mode must be "parametric" or "explicit"');
  }
  if (typeof f.yExpr !== 'string' || !f.yExpr.trim()) {
    fail('INPUT', 'equation-curve yExpr must be a non-empty formula string');
  }
  const xExpr = mode === 'parametric'
    ? (typeof f.xExpr === 'string' && f.xExpr.trim() ? f.xExpr : fail('INPUT', 'parametric equation-curve requires xExpr'))
    : undefined;
  for (const name of equationCurveParameters({ mode: mode as 'parametric' | 'explicit', xExpr, yExpr: f.yExpr }, parameters)) {
    if (!Object.hasOwn(parameters, name)) fail('PARAMETER', `equation-curve: unknown parameter ${name}`);
    usedParams.set(name, parameters[name]);
  }
  const tMin = mode === 'parametric' ? dimTrack(f.tMin as CadPartDim, 'tMin', false) : undefined;
  const tMax = mode === 'parametric' ? dimTrack(f.tMax as CadPartDim, 'tMax', false) : undefined;
  const xMin = mode === 'explicit' ? dimTrack(f.xMin as CadPartDim, 'xMin', false) : undefined;
  const xMax = mode === 'explicit' ? dimTrack(f.xMax as CadPartDim, 'xMax', false) : undefined;
  const res = evaluateEquationCurve({
    mode: mode as 'parametric' | 'explicit',
    xExpr,
    yExpr: f.yExpr,
    tMin,
    tMax,
    xMin,
    xMax,
    rangeUnit: f.rangeUnit as EquationCurveRangeUnit | undefined,
    samples: typeof f.samples === 'number' ? f.samples : undefined,
    close: f.close as EquationCurveCloseMode | undefined,
  }, parameters);
  if (!res.ok) fail('GEOMETRY', res.error, res.diagnostic);
  if (!res.result.closedProfile) {
    fail('INPUT', 'equation-curve sketch requires a closed profile (set close or matching endpoints)');
  }
  return res.result.segments.map((s): ProfileSegmentInput => s.kind === 'line'
    ? { kind: 'line', start: [s.start[0], s.start[1]] }
    : {
        kind: 'nurbs',
        start: [s.start[0], s.start[1]],
        degree: s.degree,
        knots: [...s.knots],
        controlPoints: s.controlPoints.map(p => [p[0], p[1]] as XY),
        weights: [...s.weights],
      });
}

export function sketchOuter(f: Record<string, unknown>, xy: Tools['xy'], fail: Tools['fail']): ProfileSegmentInput[] {
  if (f.profile === 'rectangle') {
    const a = xy(f.min as CadPartPoint2, 'min'), b = xy(f.max as CadPartPoint2, 'max');
    if (!(a[0] < b[0] && a[1] < b[1])) fail('PARAMETER', 'rectangle min must be below max on both axes');
    return [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]].map(start => ({ kind: 'line', start: start as XY }));
  }
  if (f.profile === 'polygon') {
    if (!Array.isArray(f.points) || f.points.length < 3 || f.points.length > CadPartLimits.points) fail('INPUT', 'a polygon needs 3 to 1024 points');
    return (f.points as CadPartPoint2[]).map((p, i) => ({ kind: 'line', start: xy(p, `point ${i}`) }));
  }
  if (f.profile === 'loop') {
    if (!Array.isArray(f.segments) || !f.segments.length || f.segments.length > CadPartLimits.points) fail('INPUT', 'a loop needs 1 to 1024 segments');
    return (f.segments as CadPartLoopSegment[]).map((s, i): ProfileSegmentInput => {
      if (!isRecord(s)) fail('INPUT', `segment ${i} must be an object`);
      if (s.kind === 'line') return { kind: 'line', start: xy(s.start, `segment ${i} start`) };
      if (s.kind === 'arc' && (s.direction === 'ccw' || s.direction === 'cw')) return { kind: 'arc', start: xy(s.start, `segment ${i} start`), center: xy(s.center, `segment ${i} center`), direction: s.direction };
      if (s.kind === 'nurbs') {
        const start = xy(s.start, `segment ${i} start`);
        if (typeof s.degree !== 'number' || !Number.isInteger(s.degree) || s.degree < 1 || s.degree > 5) fail('INPUT', `segment ${i} degree must be 1..5`);
        if (!Array.isArray(s.controlPoints) || s.controlPoints.length < 2) fail('INPUT', `segment ${i} needs controlPoints`);
        const controlPoints = s.controlPoints.map((p, k) => xy(p, `segment ${i} controlPoints[${k}]`));
        if (!Array.isArray(s.knots) || s.knots.some(k => typeof k !== 'number' || !Number.isFinite(k))) fail('INPUT', `segment ${i} knots must be finite numbers`);
        const weights = s.weights === undefined ? undefined : (
          Array.isArray(s.weights) && s.weights.every(w => isFiniteNum(w) && w > 0)
            ? [...s.weights]
            : fail('INPUT', `segment ${i} weights must be positive finite numbers`)
        );
        return { kind: 'nurbs', start, degree: s.degree, knots: [...s.knots], controlPoints, ...(weights ? { weights } : {}) };
      }
      return fail('INPUT', `segment ${i} must be a line, an arc with direction ccw or cw, or a nurbs curve`);
    });
  }
  return fail('INPUT', 'sketch profile must be rectangle, circle, polygon, loop, or equation-curve');
}

/** A sketch's `sideTags` checked against its loops: one tag a side, each a name, none twice (R10a, D86). */
export function sideTagsOf(v: unknown, drawn: { outer: readonly unknown[]; regions?: readonly (readonly unknown[])[]; holes?: readonly (readonly unknown[])[] }, fail: Tools['fail']): SideTags {
  if (!isRecord(v)) return fail('INPUT', 'sideTags must be { outer, regions?, holes? }');
  const seen = new Set<string>();
  const list = (x: unknown, n: number, what: string): string[] => {
    if (!Array.isArray(x) || x.length !== n) fail('INPUT', `sideTags.${what} must give ${n} tag${n === 1 ? '' : 's'}, one a side`);
    for (const t of x as unknown[]) {
      if (typeof t !== 'string' || !SIDE_TAG.test(t)) fail('INPUT', `sideTags.${what}: ${JSON.stringify(t)} is not a tag (letters, digits, _ or -, 1 to 32)`);
      if (seen.has(t as string)) fail('INPUT', `sideTags: ${t as string} is given twice`);
      seen.add(t as string);
    }
    return [...x as string[]];
  };
  const lists = (key: 'regions' | 'holes') => {
    const loops = drawn[key] ?? [], x = v[key];
    if (x === undefined) { if (loops.length) fail('INPUT', `sideTags.${key} must tag the ${loops.length} ${key === 'regions' ? 'region' : 'hole'} loop${loops.length === 1 ? '' : 's'}`); return {}; }
    if (!Array.isArray(x) || x.length !== loops.length) fail('INPUT', `sideTags.${key} must give one list a loop (${loops.length})`);
    return { [key]: loops.map((l, i) => list((x as unknown[])[i], l.length, `${key}[${i}]`)) };
  };
  return { outer: list(v.outer, drawn.outer.length, 'outer'), ...lists('regions'), ...lists('holes') };
}

export function exactSweepFaceEditSource(author: CadPartFeature | undefined, ref: Tools['ref']) {
  if (author?.kind !== 'sweep-curve' || author.mode !== 'exact' || !author.path) return;
  const sketch = ref(author.sketch, 'face edit sweep sketch').result;
  if (sketch.kind !== 'sketch' || sketch.regions?.length) return;
  const frame = sketch.frame?.m ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return {
    id: author.id, mode: 'exact' as const, outer: sketch.outer, holes: sketch.holes, sideTags: sketch.tags,
    path: cloneCurve(author.path, 'path'),
    xAxis: [frame[0], frame[3], frame[6]] as Point,
    yAxis: [frame[1], frame[4], frame[7]] as Point,
  };
}

/** One original zero-draft rectangular prism, with only single-part translation wrappers. */
export function originalRectangularPrism(reference: unknown, part: Part, t: Tools, label: string): boolean {
  let current = t.ref(reference, label), owner = part;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(current.id) || current.result.kind !== 'solid' || current.result.parts.length !== 1
      || current.result.parts[0] !== owner) return false;
    seen.add(current.id);
    if (current.author?.kind !== 'translate') break;
    const parent = t.ref(current.author.target, `${label} parent`);
    if (parent.result.kind !== 'solid' || parent.result.parts.length !== 1 || owner.moved?.from !== parent.result.parts[0]) return false;
    current = parent; owner = parent.result.parts[0];
  }
  if (current.author?.kind !== 'extrude' || (current.author.draft !== undefined && current.author.draft !== 0)) return false;
  const sketch = t.ref(current.author.sketch, `${label} sketch`);
  if (sketch.author?.kind !== 'sketch' || sketch.result.kind !== 'sketch' || sketch.result.regions?.length
    || sketch.result.holes?.length) return false;
  // The evaluated native section, rather than a feature label, proves the primitive's four sides.
  const { segments } = buildProfileLoop(sketch.result.outer);
  if (segments.some(segment => segment.kind !== 'line')
    || !priorCutRectangle(segments.map(segment => (lineSeg2(segment.start, segment.end))))) return false;
  if (part.solid.kind === 'upright') {
    const slabs = part.solid.solid.slabs;
    return slabs.length === 1 && Number.isFinite(slabs[0].z0) && Number.isFinite(slabs[0].z1) && slabs[0].z0 < slabs[0].z1
      && slabs[0].regions.length === 1 && slabs[0].regions[0].holes.length === 0 && !!priorCutRectangle(slabs[0].regions[0].outer);
  }
  const brep = part.solid.brep, name = brep.faces[0]?.name;
  return name !== undefined && !!boxFaceReplacementFrame(brep, name);
}

/** An authored straight polygon, with only owned single-part Move wrappers. Native admission proves convexity. */
export function originalPolygonPrism(reference: unknown, part: Part, t: Tools, label: string): boolean {
  let current = t.ref(reference, label), owner = part;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(current.id) || current.result.kind !== 'solid' || current.result.parts.length !== 1
      || current.result.parts[0] !== owner) return false;
    seen.add(current.id);
    if (current.author?.kind !== 'translate') break;
    const parent = t.ref(current.author.target, `${label} parent`);
    if (parent.result.kind !== 'solid' || parent.result.parts.length !== 1 || owner.moved?.from !== parent.result.parts[0]) return false;
    current = parent; owner = parent.result.parts[0];
  }
  if (current.author?.kind !== 'extrude' || (current.author.draft !== undefined && current.author.draft !== 0)) return false;
  const sketch = t.ref(current.author.sketch, `${label} sketch`);
  if (sketch.author?.kind !== 'sketch' || sketch.author.profile !== 'polygon'
    || sketch.author.points.length < 3 || sketch.author.points.length > CadPartLimits.points
    || sketch.result.kind !== 'sketch' || sketch.result.regions?.length || sketch.result.holes?.length) return false;
  if (part.solid.kind !== 'upright') return false;
  const slabs = part.solid.solid.slabs, section = slabs[0]?.regions[0];
  return slabs.length === 1 && slabs[0].regions.length === 1 && !!section && section.holes.length === 0
    && section.outer.length === sketch.author.points.length && section.outer.every(segment => segment.kind === 'line');
}

/** The original stock and its authored rigid placements, not an inverse-transformed approximation. */
function rotatedOriginalPrism(reference: unknown, part: Part, t: Tools, label: string): RotatedPivotStock | undefined {
  let current = t.ref(reference, label), owner = part, rotated = false;
  const seen = new Set<string>(), placements: BrepAffine[] = [];
  for (;;) {
    if (seen.has(current.id) || current.result.kind !== 'solid' || current.result.parts.length !== 1
      || current.result.parts[0] !== owner) return;
    seen.add(current.id);
    if (current.author?.kind !== 'translate' && current.author?.kind !== 'rotate') break;
    const parent = t.ref(current.author.target, `${label} parent`), move = owner.moved;
    if (parent.result.kind !== 'solid' || parent.result.parts.length !== 1 || move?.from !== parent.result.parts[0]) return;
    rotated ||= current.author.kind === 'rotate';
    placements.unshift({ matrix: move.m, offset: move.o });
    current = parent; owner = parent.result.parts[0];
  }
  if (!rotated) return;
  const kind = originalRectangularPrism(current.id, owner, t, label) ? 'box'
    : originalPolygonPrism(current.id, owner, t, label) ? 'polygon' : undefined;
  return kind && { brep: namedFaceTargetBrep(t, current.id, owner), placements, kind };
}

function draftSectionEdge(outer: CurveSegment2[], a: XY, b: XY, tag: string): void {
  if (a[0] !== b[0] || a[1] !== b[1]) outer.push({ kind: 'line', a, b, tag });
}

/** The validated Draft prism clipped by its nominal plane in the existing face frame. */
function draftWedge(prism: PrismaticSolid, u0: number, u1: number, v0: number, v1: number, neutral: number,
  angle: number, frame: BrepAffine['matrix'], origin: Point, tag: string): Solid {
  const slab = prism.slabs[0], none: Solid = { kind: 'upright', solid: { kind: 'prismatic-solid', slabs: [] } };
  if (!slab) return none;
  const slope = Math.tan(Math.abs(angle)), bottom = slab.z0, depth = slab.z1;
  const lowerCross = slope === 0 ? -Infinity : neutral + bottom / slope;
  const lo = Math.max(v0, lowerCross), high = Math.min(depth, slope * (v1 - neutral));
  if (!(v1 > lo && high > bottom)) return none;
  // Copy a known clipping coordinate exactly; do not recover the neutral line from remote corners.
  const low = lo === lowerCross ? bottom : clamp(slope * (lo - neutral), bottom, depth);
  const upperCross = slope === 0 ? Infinity : neutral + depth / slope, capped = slope * (v1 - neutral) > depth;
  const a: XY = [lo, bottom], b: XY = [v1, bottom], c: XY = [v1, high], d: XY = [lo, low], outer: CurveSegment2[] = [];
  draftSectionEdge(outer, a, b, `${tag}.overlap`);
  draftSectionEdge(outer, b, c, `${tag}.side2`);
  if (capped && upperCross > lo) {
    const cap: XY = [upperCross, depth];
    draftSectionEdge(outer, c, cap, `${tag}.top`);
    draftSectionEdge(outer, cap, d, `${tag}.bottom`);
  } else draftSectionEdge(outer, c, d, capped ? `${tag}.top` : `${tag}.bottom`);
  draftSectionEdge(outer, d, a, `${tag}.side0`);
  let twiceArea = 0;
  for (const edge of outer) if (edge.kind === 'line') twiceArea += (edge.a[0] - lo) * (edge.b[1] - bottom) - (edge.b[0] - lo) * (edge.a[1] - bottom);
  if (!(twiceArea > 0)) return none;
  // This convex section is derived geometry, not a new sketch: retain internal short cap edges.
  const regions = [{ outer, holes: [] }], section: PrismaticSolid = { kind: 'prismatic-solid',
    slabs: [{ z0: u0, z1: u1, regions }], caps: [{ z: u0, regions, tag: `${tag}.side3` }, { z: u1, regions, tag: `${tag}.side1` }] };
  // (faceY, normal, faceX) is a cyclic permutation of the original proper face frame.
  const matrix: BrepAffine['matrix'] = [frame[1], frame[2], frame[0], frame[4], frame[5], frame[3], frame[7], frame[8], frame[6]];
  return affine({ kind: 'upright', solid: section }, matrix, origin);
}

export function boxSolid(min: Point, max: Point, tag: string): Solid {
  const ring: ProfileSegmentInput[] = [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]].map(start => ({ kind: 'line', start: start as XY }));
  return { kind: 'upright', solid: prismaticFromProfile({ outer: ring, height: max[2] - min[2], from: min[2], tag }) };
}

/** Upright Booleans stay upright; otherwise both bodies must be planar for the exact polyhedral Boolean. */
export function boolean(a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number): Solid {
  throwIfCancelled();
  return booleanImpl(a, b, op, at, edgeFitTolerance);
}
setBooleanDispatcher(boolean);

// ---- outputs --------------------------------------------------------------------------------------------
/** What an output's functions need beyond its data: the part it was made from, and its worked-out values. */
interface OutputState { readonly part: Part; validated?: BrepCheckReport; area?: number; readonly flats: Map<string, FlatPattern> }
const outputState = new WeakMap<CadPartOutput, OutputState>();
function patternDiagnosticsFor(source: CadPartFeature, part: Part, brep: Brep): readonly CadPartOutputDiagnostic[] | undefined {
  const existing = part.diagnostics ? [...part.diagnostics] : [];
  const audit = part.patternAudit;
  if (audit && audit.featureId === source.id) {
    const bodiesAfter = brep.bodies.length;
    const isEmpty = empty(part.solid) || bodiesAfter === 0;
    const volumeAfter = isEmpty ? 0 : exactVolume(part.solid);
    const tol = 1e-6 * Math.max(1, Math.abs(audit.volumeBefore));
    if (!isEmpty && bodiesAfter === audit.bodiesBefore && Math.abs(volumeAfter - audit.volumeBefore) <= tol) {
      existing.push({
        code: 'FEATURE_PATTERN_NO_EFFECT',
        message: `Feature pattern (${audit.featureId}) added ${audit.copyCount} ${audit.copyCount === 1 ? 'copy' : 'copies'} with zero volume change (${+audit.volumeBefore.toPrecision(6)} mm³); copies miss or do not modify the target solid.`,
        warning: true,
      });
    } else if (bodiesAfter > audit.bodiesBefore && audit.hasUnion) {
      existing.push({
        code: 'FEATURE_PATTERN_DISJOINT_COPIES',
        message: `Additive feature pattern (${audit.featureId}) produced ${bodiesAfter} disconnected bodies instead of ${audit.bodiesBefore}; check the pattern axis and spacing against the target body.`,
        warning: true,
      });
    }
  }
  return existing.length ? Object.freeze(existing) : undefined;
}

const PART_OUTPUT_PASS_KEYS = Object.freeze(
  'sweepFit cylindricalWrap gear rack internalGear bevelGear worm wormWheel spring cam sprocket pulley belt coupling connector connectorBody shaft key keyway ring pin bearing gland oring subd band surfaceEmboss surfacePatch surfaceExtrude surfaceRevolve railRevolve surfaceLoft surfaceSweep capSurface reverseSurface unstitchSurface untrimSurface blendSurface networkSurface offsetSurface ruledSurface trimSurface extendSurface boundaryFill decimate recognition fillet shell sheet member gusset endCap bead'.split(' '),
);

const PART_OUTPUT_RENAME_KEYS: readonly (readonly [string, string])[] = Object.freeze([
  ['gearPlace', 'gearPlacement'],
  ['rackPlace', 'rackPlacement'],
  ['internalPlace', 'internalGearPlacement'],
  ['bevelPlace', 'bevelGearPlacement'],
  ['wormPlace', 'wormPlacement'],
  ['wormWheelPlace', 'wormWheelPlacement'],
]);

const PART_OUTPUT_FREEZE_KEYS = Object.freeze('shellOffset thread dome crushRib knurl'.split(' '));

function makeOutput(id: string, source: CadPartFeature, part: Part): CadPartOutput {
  const brep = brepOf(part, id.replace('/', '_'));
  const diagnostics = patternDiagnosticsFor(source, part, brep);
  const survivingCosmeticThreads = part.cosmeticThreads?.length
    ? part.cosmeticThreads.filter(ct => brep.faces.some(face => faceMatchesCosmeticName(face.name, ct.face)))
    : undefined;
  const out: Record<string, unknown> = {
    id, feature: source.id, representation: representation(part.solid), brep, bodyCount: brep.bodies.length,
  };
  if (brep.lineage) out.lineage = brep.lineage;
  const rec = part as unknown as Record<string, unknown>;
  for (const k of PART_OUTPUT_PASS_KEYS) if (rec[k]) out[k] = rec[k];
  for (const [src, dst] of PART_OUTPUT_RENAME_KEYS) if (rec[src as string]) out[dst] = rec[src as string];
  if (source.kind === 'fillet' && part.filletTargets) out.filletTargets = Object.freeze([...part.filletTargets]);
  if (source.kind === 'chamfer' && part.chamferTargets) out.chamferTargets = Object.freeze([...part.chamferTargets]);
  for (const k of PART_OUTPUT_FREEZE_KEYS) if (rec[k]) out[k] = Object.freeze({ ...(rec[k] as object) });
  if (survivingCosmeticThreads?.length) out.cosmeticThreads = Object.freeze(survivingCosmeticThreads);
  if (diagnostics) out.diagnostics = diagnostics;
  const output = Object.freeze(out) as unknown as CadPartOutput;
  outputState.set(output, { part, flats: new Map() });
  return output;
}
/** An output not made by evaluateCadPart (a copy, a deserialised one): its state from its B-rep alone. */
const stateOf = (o: CadPartOutput): OutputState => { let st = outputState.get(o); if (!st) { st = { part: { solid: { kind: 'brep', brep: o.brep }, brep: o.brep }, flats: new Map() }; outputState.set(o, st); } return st; };

/**
 * An output's mass properties (R7.3b, MMGS): `density` in g/cm³ (1 by default); volume mm³, mass g, centroid mm,
 * inertia g·mm² about the centroid. An open mesh (a sheet) encloses nothing: refused.
 */
export function massPropertiesOf(output: CadPartOutput, density = 1): MassProperties {
  const { part } = stateOf(output), brep = output.brep;
  if ((output.cylindricalWrap || brep.source?.family === 'cylindrical-wrap-assembly') && !part.mass) throw new CadPartError('CAPABILITY', output.id, 'cylindrical wrap mass requires a live evaluated provider; load and evaluate the saved document recipe');
  if (brep.bodies.some(b => b.kind === 'sheet')) throw new CadPartError('GEOMETRY', output.id, 'an open mesh (a sheet) encloses no volume: it has no mass');
  return part.mass ? part.mass(density) : part.solid.kind === 'upright' ? prismaticMassProperties(part.solid.solid, density) : brepMassProperties(brep, density, { segmentsPerQuarter: 32 });
}
/** An output's surface area (mm²) over its exact surfaces (brepSurfaceArea), worked out once. */
export function surfaceAreaOf(output: CadPartOutput): number { const st = stateOf(output); return st.area ??= brepSurfaceArea(output.brep); }
/**
 * An output's L0 validation (checkBrep with `strict`): topology, edges on their surfaces, loops that do not cross, no
 * slivers, tolerances under the cap. Worked out once; an imported STEP body is reported here rather than refused.
 */
export function checkOutput(output: CadPartOutput): BrepCheckReport { const st = stateOf(output); return st.validated ??= checkBrepStrict(output.brep); }
/** Tree-shakeable binary STL of an output's display tessellation (without ASCII/OpenFOAM group writers). */
export function exportBinaryStl(output: CadPartOutput, segmentsPerQuarter = 16): Uint8Array {
  const mesh = tessellateBrep(output.brep, { segmentsPerQuarter });
  return encodeBinaryStl(mesh.positions, mesh.indices, 'barocss part (mm)');
}

/** Binary or named-face ASCII STL of an output's display tessellation. */
export function exportStl(
  output: CadPartOutput,
  options: {
    readonly segmentsPerQuarter?: number;
    readonly format?: 'binary' | 'ascii-named-faces';
    readonly unitScale?: number;
    readonly transform?: readonly number[];
  } = {},
): Uint8Array {
  return stl(output.brep, options.segmentsPerQuarter ?? 16, options);
}
/** A sheet-metal output's flat pattern: its fixed face and K-factor as made unless given, else its bend table bend by bend. */
export function flatPatternOf(output: CadPartOutput, options: { readonly fixedFace?: string; readonly kFactor?: number } = {}): FlatPattern {
  const st = stateOf(output), s = st.part.sheet, id = output.id;
  if (!s) throw new CadPartError('CAPABILITY', id, 'not made as sheet metal: give its thickness and K-factor to the kernel\'s flatPattern');
  const provider = getSheetFlatPatternProvider();
  if (!provider) {
    throw new CadPartError('CAPABILITY', id, 'sheet-metal flat-pattern evaluation requires @barocss/cad-sheet (call registerCadSheetOperations())');
  }
  const k = options.kFactor ?? s.kFactor, key = `${options.fixedFace ?? s.fixedFace}|${k ?? 'table'}|${s.din6935RollCorrection ? `din:${s.din6935RollThreshold ?? 5}` : 'std'}`;
  const hit = st.flats.get(key); if (hit) return hit;
  try {
    const flat = provider.flatPattern(output.brep, {
      thickness: s.thickness,
      ...(k !== undefined ? { kFactor: k } : { bendTable: s.bendTable! }),
      ...(s.din6935RollCorrection ? { din6935RollCorrection: true } : {}),
      ...(s.din6935RollThreshold !== undefined ? { din6935RollThreshold: s.din6935RollThreshold } : {}),
      fixedFace: options.fixedFace ?? s.fixedFace,
      bendNames: s.bends.map(b => ({ name: b.name, faces: [b.inner, b.outer] })),
      bends: s.bends,
      ...(s.curvedBends?.length ? { curvedBends: s.curvedBends } : {}),
      ...(s.forms?.length ? { forms: s.forms } : {}),
    });
    st.flats.set(key, flat); return flat;
  } catch (cause) {
    if (provider.isFlatPatternError(cause)) throw new CadPartError(cause.code === 'CUT_ACROSS_BEND' ? 'CAPABILITY' : 'GEOMETRY', id, cause.message);
    throw cause;
  }
}
function stl(
  brep: Brep,
  segmentsPerQuarter: number,
  options: { readonly format?: 'binary' | 'ascii-named-faces'; readonly unitScale?: number; readonly transform?: readonly number[] } = {},
): Uint8Array {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter });
  if (options.format === 'ascii-named-faces') {
    const faceNames = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
    const groups = mesh.faces.map(f => ({
      name: faceNames.get(f.faceId) ?? f.faceId,
      indices: mesh.indices.subarray(f.indexOffset, f.indexOffset + f.indexCount),
    }));
    return encodeNamedFaceAsciiStl(mesh.positions, groups, { unitScale: options.unitScale, transform: options.transform });
  }
  const positions = options.transform || (options.unitScale !== undefined && options.unitScale !== 1)
    ? transformStlPositions(mesh.positions, options.transform, options.unitScale ?? 1)
    : mesh.positions;
  return encodeBinaryStl(positions, mesh.indices, 'barocss part (mm)');
}

/**
 * The part model's own helpers a feature family's module uses: passed in, never imported (they share this module's state,
 * the facet limit; `boolean` stays here). Frozen, so no family can swap one (R5.3, D221).
 */
export const HELPERS = Object.freeze({ isRecord, brepOf, CadPartLimits, stepSizeProblem, splitBodies, meshArrayOk, facetBody, facetTriangles, brepBodies, frameOf, framed, placed });
export type PartHelpers = typeof HELPERS;

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
export const TRANSFORM_HELPERS = Object.freeze({ boolean, affine, rotation, moveAll, brepOf, unionAll, rotate, empty, exactVolume, CadPartLimits });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
export const PRISMATIC_DETAIL_HELPERS = Object.freeze({ CadPartLimits, lineOnly, brepOf, boxSolid, boolean, empty, exactVolume });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
export const ENCLOSURE_HELPERS = Object.freeze({ brepOf, boolean, empty, exactVolume });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
export const PROFILE_SOLID_HELPERS = Object.freeze({ isRecord, CadPartLimits, placed, sweepBrep, guideInFrame, frameOf, empty });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
export const FACE_FINISH_HELPERS = Object.freeze({ CadPartLimits, brepOf, namedFaceTargetBrep, originalRectangularPrism, originalPolygonPrism, rotatedOriginalPrism, bounds, boxSolid, boolean, empty, exactVolume, faceVertices, affine, draftWedge });

// ---- fast NURBS cloning & feature memo caches -----------------------------------------------------------
type RawNurbsCurve = { readonly degree: number; readonly knots: readonly number[]; readonly controlPoints: readonly (readonly [number, number, number])[]; readonly weights: readonly number[] };

/** Deep-copy a NURBS curve's numeric arrays and 3D control points without structuredClone overhead. */
export function cloneCurve(raw: RawNurbsCurve, id = 'path'): Curve {
  const srcPoints = raw.controlPoints, n = srcPoints.length;
  const controlPoints: Point[] = new Array(n);
  for (let i = 0; i < n; i++) { const p = srcPoints[i]; controlPoints[i] = clone3(p); }
  return makeCurve(id, raw.degree, raw.knots.slice(), controlPoints, raw.weights.slice());
}

/** Deep-copy a NURBS surface's numeric knot vectors, control point grid, and weight grid without structuredClone overhead. */
export function cloneSurface(raw: RawNurbsSurface, id = 'surface'): Surface {
  const srcGrid = raw.controlPoints, nu = srcGrid.length;
  const controlPoints: Point[][] = new Array(nu);
  for (let i = 0; i < nu; i++) {
    const srcRow = srcGrid[i], nv = srcRow.length, row: Point[] = new Array(nv);
    for (let j = 0; j < nv; j++) { const p = srcRow[j]; row[j] = clone3(p); }
    controlPoints[i] = row;
  }
  const srcWeights = raw.weights, nw = srcWeights.length;
  const weights: number[][] = new Array(nw);
  for (let i = 0; i < nw; i++) weights[i] = srcWeights[i].slice();
  return makeSurface(id, raw.degreeU, raw.degreeV, raw.knotsU.slice(), raw.knotsV.slice(), controlPoints, weights);
}
