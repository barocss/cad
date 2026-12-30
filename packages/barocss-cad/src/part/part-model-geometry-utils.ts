import { cadPartDimParameters, isCadPartDimExpr, isCadPartDimLinear, resolveCadPartDim } from './part-dim.js';
import { BrepError, isFacetFace, type Brep, type BrepFace, isNurbsFace, checkBrepStrict } from '../brep/brep-core.js';
import { geometryScaleMM } from '../numeric-policy.js';
import { LINEAGE_PART_FEATURE_KINDS, PATTERN_PART_FEATURE_KINDS, resolvePartBrepLineage } from '../brep/brep-lineage.js';
import { sampleRing, type XY } from '../brep/curved-arrangement.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import type { PriorRectangularCut } from './part-prior-rectangular-cut.js';
import type { PriorCircularCut, PriorCircularPattern } from './part-prior-circular-cut.js';
import { planar, tessellateBrep } from '../brep/brep-tessellate.js';
import { rayHit, triangleBvh } from '../mesh/triangle-bvh.js';
import type { Point } from '../types.js';
import { cross, dot, len, scale, unit, dotSub, neg, len2, div3, reject3, clone3 } from '../core/vec3.js';
import type { EndpointBeadFeature } from './part-registry.js';
import { checkCosmeticThreadDiameter, parseThreadDesignation, type ParsedThreadDesignation } from '../features/thread-standards.js';
import { checkExpected, expectOf } from './part-expect.js';
import { kernelDiagnosticOf, MESH_FACE_CONVERT_DIAGNOSTIC, type KernelDiagnostic } from '../core/barocss-error.js';
import { resolveOriginPlane, type ActiveSolidCandidate, type ExtrudeFromSpec, type OriginPlaneName } from '../features/termination-helpers.js';
import { CadPartError, CadPartLimits, isRecord, isMeshArray, empty, planarBrep, FACET_EXPLODE_TRIANGLES, facetLimit, setFacetLimit, profiling, setProfiling, rawBrepOf, brepOf, faceVertices } from './part-runtime.js';
import type { CadPartDim, CadPartAxis, CadPartPoint2, CadPartPoint3, CadPartSketchPlane, CadPartFeature, CadPartDocument, CadPartErrorCode, CadPartOutput, CadPartSnapshot, Solid, Part, PatternStep, Result, Frame, CadPartEvaluationOptions } from './part-types.js';

// ---- representation ------------------------------------------------------------------------------

export const representation = (s: Solid): CadPartOutput['representation'] => s.kind === 'upright' ? 'upright' : s.brep.faces.some(isFacetFace) ? 'faceted' : planarBrep(s.brep) ? 'planar' : 'curved';
function baseFaceName(name: string | undefined): string {
  return (name ?? '').split('#')[0];
}

export function faceMatchesCosmeticName(faceName: string | undefined, targetFace: string): boolean {
  if (!faceName) return false;
  if (faceName === targetFace) return true;
  const fb = baseFaceName(faceName);
  const tb = baseFaceName(targetFace);
  return Boolean(fb) && fb === tb;
}

const MIRROR_NORMALS: Readonly<Record<string, Point>> = Object.freeze({ xy: [0, 0, 1], xz: [0, 1, 0], yz: [1, 0, 0] });

function resolveDimNum(v: unknown, parameters: Readonly<Record<string, number>>): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (!isRecord(v)) return null;
  const n = resolveCadPartDim(v as CadPartDim, parameters);
  return isFiniteNum(n) ? n : null;
}

function transformAxisDirectionForFeature(
  dir: readonly [number, number, number],
  f: CadPartFeature & Record<string, unknown>,
  parameters: Readonly<Record<string, number>>,
): Point {
  const v: Point = clone3(dir);
  if (f.kind === 'rotate') {
    const deg = resolveDimNum(f.angle, parameters);
    if (deg !== null) {
      const raw: unknown = f.axis;
      const ax: Point = raw === 'x' ? [1, 0, 0] : raw === 'y' ? [0, 1, 0] : raw === 'z' ? [0, 0, 1]
        : Array.isArray(raw) && raw.length === 3 && raw.every((x: unknown) => isFiniteNum(x))
          ? unit(raw as Point) : [0, 0, 1];
      const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
      const kv = cross(ax, v), dv = dot(ax, v) * (1 - c);
      return unit([v[0] * c + kv[0] * s + ax[0] * dv, v[1] * c + kv[1] * s + ax[1] * dv, v[2] * c + kv[2] * s + ax[2] * dv]);
    }
  }
  if (f.kind === 'mirror' && f.keep !== true) {
    const pl = f.plane;
    let n: Point | null = typeof pl === 'string' && Object.hasOwn(MIRROR_NORMALS, pl) ? MIRROR_NORMALS[pl] : null;
    if (!n && isRecord(pl) && Array.isArray(pl.normal) && pl.normal.length === 3) {
      const vals = pl.normal.map(x => resolveDimNum(x, parameters));
      if (vals.every((x): x is number => x !== null)) {
        const l = len(vals);
        if (l > 1e-12) n = div3(vals, l);
      }
    }
    if (n) {
      const k = 2 * dot(v, n);
      return unit([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]]);
    }
  }
  return v;
}

function rebindCosmeticThreadOnBrep(
  ct: NonNullable<Part['cosmeticThreads']>[number],
  brep: Brep,
  f: CadPartFeature & Record<string, unknown>,
  parameters: Readonly<Record<string, number>>,
): NonNullable<Part['cosmeticThreads']>[number] | null {
  const exactMatches = brep.faces.filter(face => face.name === ct.face);
  const matched = exactMatches.length > 0
    ? exactMatches
    : brep.faces.filter(face => faceMatchesCosmeticName(face.name, ct.face));
  if (!matched.length) return null;

  const nextFace = exactMatches.length > 0
    ? ct.face
    : matched.length === 1 && matched[0].name
      ? matched[0].name
      : baseFaceName(ct.face) || ct.face;

  const matchedGeos = matched.map(face => faceGeometry(face));
  if (matchedGeos.some(geo => geo.kind !== 'cylinder')) {
    // Non-cylindrical deformation (e.g. anisotropic scale into elliptical face) invalidates cylindrical thread binding.
    return null;
  }
  const g = matchedGeos[0];
  if (g.kind !== 'cylinder') return null;

  const expectedDir = transformAxisDirectionForFeature(ct.axisDirection, f, parameters);
  const gUnit = unit(g.a);
  const a: Point = dot(gUnit, expectedDir) >= 0 ? gUnit : neg(gUnit);

  let t0 = Infinity, t1 = -Infinity;
  for (const face of matched) {
    for (const pt of faceVertices(brep, face.id)) {
      const proj = dotSub(pt, g.c, a);
      if (proj < t0) t0 = proj;
      if (proj > t1) t1 = proj;
    }
  }
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 - t0 > 1e-9)) {
    return nextFace === ct.face ? ct : Object.freeze({ ...ct, face: nextFace });
  }

  const L = t1 - t0;
  let axialScale = 1;
  if (f.kind === 'scale') {
    const k = resolveDimNum(f.factor, parameters) ?? 1;
    const kx = resolveDimNum(f.scaleX, parameters) ?? k;
    const ky = resolveDimNum(f.scaleY, parameters) ?? k;
    const kz = resolveDimNum(f.scaleZ, parameters) ?? k;
    axialScale = Math.hypot(ct.axisDirection[0] * kx, ct.axisDirection[1] * ky, ct.axisDirection[2] * kz) || 1;
  }

  const startOff = Math.min(Math.max(0, ct.startOffsetMM * axialScale), L);
  const avail = Math.max(0, L - startOff);
  const eff = ct.fullLength ? avail : Math.min(ct.effectiveDepthMM * axialScale, avail);
  if (eff < ct.pitchMM - 1e-6) {
    // Downstream trim/scale shrunk thread span below one pitch; prune to stay consistent with viewport & kernel guards.
    return null;
  }
  const r0 = ct.end === '+' ? t1 - startOff - eff : t0 + startOff;
  const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
  const measuredDiameterMM = r6(2 * g.r);
  const hand: 'right' | 'left' = (f.kind === 'mirror' && f.keep !== true) ? (ct.hand === 'right' ? 'left' : 'right') : ct.hand;
  let warnings = ct.warnings;
  if (Math.abs(measuredDiameterMM - ct.measuredDiameterMM) > 1e-6) {
    const parsed = parseThreadDesignation(ct.designation);
    const spec: ParsedThreadDesignation = parsed.ok
      ? parsed.spec
      : { ...ct, raw: ct.designation, series: ct.standard, standardRef: 'ISO 261', sizeLabel: ct.designation, hand, fromCatalog: false };
    warnings = checkCosmeticThreadDiameter(spec, measuredDiameterMM, ct.internal);
  }
  return Object.freeze({
    ...ct, face: nextFace, hand, measuredDiameterMM,
    effectiveDepthMM: r6(eff), startOffsetMM: r6(startOff),
    fullLength: Math.abs(eff - L) <= 1e-4 && startOff <= 1e-4,
    axisOrigin: Object.freeze([...g.c]) as Point,
    axisDirection: Object.freeze([...a]) as Point,
    tStart: r0, tEnd: r0 + eff, warnings,
  });
}

export function propagateCosmeticThreads(
  f: CadPartFeature & Record<string, unknown>,
  deps: readonly string[],
  results: ReadonlyMap<string, Result>,
  result: Result,
  parameters: Readonly<Record<string, number>>,
): Result {
  if (result.kind !== 'solid' || !result.parts.length || f.kind === 'face-thread') return result;
  const inherited: NonNullable<Part['cosmeticThreads']>[number][] = [];
  const seen = new Set<string>();
  const collectFrom = (refVal: unknown) => {
    if (typeof refVal !== 'string') return;
    const [rid, partIdx] = refVal.split('/');
    const r = results.get(rid);
    if (!r || r.kind !== 'solid') return;
    const parts = partIdx !== undefined ? [r.parts[Number(partIdx)]].filter(Boolean) : r.parts;
    for (const p of parts) {
      for (const ct of p.cosmeticThreads ?? []) {
        if (!seen.has(ct.face)) { seen.add(ct.face); inherited.push(ct); }
      }
    }
  };
  collectFrom(f.target);
  collectFrom(f.tool);
  if (!inherited.length) {
    for (const d of new Set(deps)) collectFrom(d);
  }
  if (!inherited.length) return result;
  return {
    kind: 'solid',
    parts: result.parts.map((p, idx) => {
      if (p.cosmeticThreads?.length) return p;
      const brep = brepOf(p, `${f.id}_${idx}`);
      const kept: NonNullable<Part['cosmeticThreads']>[number][] = [];
      for (const ct of inherited) {
        const rebound = rebindCosmeticThreadOnBrep(ct, brep, f, parameters);
        if (rebound) kept.push(rebound);
      }
      if (!kept.length) return p;
      const threadDiags = kept.flatMap(ct => ct.warnings.map(w => Object.freeze({ code: w.code, message: w.message, warning: true as const })));
      const nonThreadDiags = (p.diagnostics ?? []).filter(d => !d.code.startsWith('COSMETIC_THREAD_'));
      const diagnostics = nonThreadDiags.length || threadDiags.length
        ? Object.freeze([...nonThreadDiags, ...threadDiags])
        : undefined;
      return { ...p, cosmeticThreads: Object.freeze(kept), ...(diagnostics ? { diagnostics } : {}) };
    }),
  };
}

export function attachPartLineageSpec(f: CadPartFeature & Record<string, unknown>, deps: readonly string[], results: ReadonlyMap<string, Result>, result: Result): Result {
  const isMirror = f.kind === 'mirror';
  if (result.kind !== 'solid' || !result.parts.length || (!isMirror && !LINEAGE_PART_FEATURE_KINDS.has(f.kind))) return result;
  const pickRef = (refVal: unknown): Part[] => {
    if (typeof refVal !== 'string') return [];
    const [rid, partIdx] = refVal.split('/');
    const r = results.get(rid);
    if (!r || r.kind !== 'solid') return [];
    if (partIdx !== undefined) { const p = r.parts[Number(partIdx)]; return p && !empty(p.solid) ? [p] : []; }
    return r.parts.filter(p => !empty(p.solid));
  };
  const explicit = [...pickRef(f.target), ...pickRef(f.tool)];
  const inputs = explicit.length ? explicit : [...new Set(deps)].flatMap(d => { const r = results.get(d); return r?.kind === 'solid' ? r.parts.filter(p => !empty(p.solid)) : []; });
  if (!inputs.length) return result;
  const generatedSourceEdges = (f.kind === 'fillet' || f.kind === 'chamfer') && Array.isArray(f.edges) ? f.edges.filter((e): e is string => typeof e === 'string') : undefined;
  const pattern = isMirror || PATTERN_PART_FEATURE_KINDS.has(f.kind) || undefined;
  const spec = { opId: f.id, opKind: f.kind, inputs, ...(generatedSourceEdges?.length ? { generatedSourceEdges } : {}), ...(pattern ? { pattern } : {}) };
  return { kind: 'solid', parts: result.parts.map(p => ({ ...p, lineageOp: spec })) };
}
export function partOutputId(feature: CadPartFeature, count: number, part: Part, index: number): string {
  if (feature.kind === 'frame' && feature.bends !== undefined) return `${feature.id}/${part.member?.frame?.member ?? index}`;
  return count === 1 ? feature.id : `${feature.id}/${index}`;
}

export function namedFaceTargetBrep(t: Tools, target: unknown, part: Part): Brep {
  if (part.solid.kind !== 'upright') return brepOf(part, part.solid.brep.source.id);
  const { result, author } = t.ref(target, 'target');
  if (result.kind !== 'solid' || !author) return t.fail('REFERENCE', 'A named face needs a solid target.');
  const id = partOutputId(author, result.parts.length, part, result.parts.indexOf(part)).replace('/', '_');
  // Another consumer may already have converted this upright part under its own id.
  return part.brep?.source.id === id ? part.brep : resolvePartBrepLineage(part, rawBrepOf(part, id), id, rawBrepOf);
}

/** A feature run after its stored names are checked on each target part (O19, D277). */
export function expectedThen(f: CadPartFeature & Record<string, unknown>, t: Tools, expect: ReturnType<typeof expectOf> & object, run: () => Result): () => Result {
  const parts = t.solids(f.target, 'target'), edges = f.kind === 'fillet' || f.kind === 'chamfer';
  return () => {
    for (const p of parts) {
      const brep = f.kind === 'offset-face' || f.kind === 'replace-face' || f.kind === 'delete-face' || f.kind === 'transform-face' ? namedFaceTargetBrep(t, f.target, p) : brepOf(p, t.at);
      checkExpected(brep, expect, edges, f.kind, t.fail);
    }
    return run();
  };
}

/** Free space closer than this above a hole's face (mm) refuses it (D148b): the cutter has no room to stop short of it. */
export const OBSTRUCTION_MM = 1e-3;
/** Unit vectors of the two coordinates a hole's `center` is in, for axis k: z → (x, y), x → (y, z), y → (x, z). */
const HOLE_PLANE_AXES: readonly (readonly [number, number])[] = [[1, 2], [0, 2], [0, 1]];
/** Normalise a direction vector and snap components within rounding of 0 or ±1 so cardinal axes stay exact. */
function snapUnit(v: Point): Point {
  const u = unit(v);
  return u.map(c => Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c) as Point;
}
/**
 * The free space above a hole's planar face along its outward normal (D148b): rays from the face's plane, out along
 * `dir`, from the hole's centre and 16 points on its rim and 8 at half its radius, against the body's tessellation
 * (K2's tree); the least hit, or Infinity when nothing is above.
 */
export function clearanceAboveFrame(brep: Brep, origin: Point, uAxis: Point, vAxis: Point, dir: Point, c: XY, r: number): number {
  if (profiling) profiling.tessellations++;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 }), bvh = triangleBvh(mesh.positions, mesh.indices);
  let least = Infinity;
  for (let s = 0; s < 25; s++) {
    const rad = s === 0 ? 0 : s <= 16 ? r : r / 2, ang = s === 0 ? 0 : s <= 16 ? 2 * Math.PI * (s - 1) / 16 : 2 * Math.PI * (s - 17) / 8;
    const u = c[0] + rad * Math.cos(ang), v = c[1] + rad * Math.sin(ang);
    const o: Point = [
      origin[0] + uAxis[0] * u + vAxis[0] * v,
      origin[1] + uAxis[1] * u + vAxis[1] * v,
      origin[2] + uAxis[2] * u + vAxis[2] * v,
    ];
    least = Math.min(least, rayHit(bvh, o, dir, 1e-9));
  }
  return least;
}
export function clearanceAbove(brep: Brep, k: number, dir: 1 | -1, face: number, c: XY, r: number): number {
  const [a, b] = HOLE_PLANE_AXES[k];
  const origin: Point = [0, 0, 0], uAxis: Point = [0, 0, 0], vAxis: Point = [0, 0, 0], n: Point = [0, 0, 0];
  origin[k] = face; uAxis[a] = 1; vAxis[b] = 1; n[k] = dir;
  return clearanceAboveFrame(brep, origin, uAxis, vAxis, n, c, r);
}
type HoleStart =
  | { readonly kind: 'cardinal'; readonly axis: CadPartAxis; readonly k: number; readonly at: number; readonly side: 'min' | 'max' }
  | { readonly kind: 'oblique'; readonly origin: Point; readonly uAxis: Point; readonly vAxis: Point; readonly normal: Point; readonly planeDist: number };
import { buildBrokenReferenceDiagnostic, type BrokenReferenceExpectedHint } from '../brep/tnp-reference-diagnostics.js';
import { isFiniteNum, incMapCount, isPlainRecord } from '../core/kernel-ssot-utils.js';

export function holeFaceGeometry(face: BrepFace) {
  const scaleMM = isNurbsFace(face) ? Math.max(1, geometryScaleMM(...face.surface.controlPoints)) : 1;
  return faceGeometry(face, scaleMM);
}
/**
 * Resolve a named planar face of a body for a hole (D148, #1168).
 * When `explicitAxis` is provided, the face must be planar and square to that coordinate axis.
 * When `explicitAxis` is omitted, the drilling direction is derived from the face's outward normal:
 * cardinal normals (±X, ±Y, ±Z) resolve to the corresponding coordinate axis and side; arbitrary oblique
 * planar faces resolve to a canonical right-handed plane frame (horizontal uAxis, up-slope vAxis, outward normal).
 */
export function resolveHoleFace(brep: Brep, name: string, explicitAxis: CadPartAxis | null, fail: (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic) => never, expectedHint?: BrokenReferenceExpectedHint): HoleStart {
  const exact = brep.faces.filter(x => x.name === name);
  const matched = exact.length ? exact : brep.faces.filter(x => (x.name ?? '').split('#')[0] === name);
  if (!matched.length) return fail('REFERENCE', `no face ${name} on the target`, buildBrokenReferenceDiagnostic(brep, 'face', name, { expected: expectedHint, featureKind: 'hole' }));
  let baseOrigin: Point | null = null, baseNormal: Point | null = null;
  for (const face of matched) {
    const g = holeFaceGeometry(face);
    if (g.kind !== 'plane') {
      return fail('SELECTION', explicitAxis !== null ? `${name} is not a flat face square to the hole's axis` : `${name} is not a flat face`);
    }
    if (!g.o.every(Number.isFinite) || !g.n.every(Number.isFinite) || !(len(g.n) > 1e-12)) {
      return fail('SELECTION', `${name} does not have a valid planar normal`);
    }
    const n = snapUnit(g.n);
    if (!baseNormal || !baseOrigin) {
      baseNormal = n; baseOrigin = g.o;
    } else if (dot(n, baseNormal) < 1 - 1e-6 || Math.abs(dotSub(g.o, baseOrigin, baseNormal)) > 1e-5) {
      return fail('SELECTION', `${name} is ambiguous: matched faces do not share one plane`);
    }
  }
  const n = baseNormal!, o = baseOrigin!;
  if (explicitAxis !== null) {
    const k = 'xyz'.indexOf(explicitAxis);
    if (Math.abs(Math.abs(n[k]) - 1) > 1e-9) return fail('SELECTION', `${name} is not a flat face square to the hole's axis`);
    return { kind: 'cardinal', axis: explicitAxis, k, at: o[k], side: n[k] > 0 ? 'max' : 'min' };
  }
  const k = [0, 1, 2].find(i => Math.abs(Math.abs(n[i]) - 1) <= 1e-9);
  if (k !== undefined) {
    return { kind: 'cardinal', axis: (['x', 'y', 'z'] as const)[k], k, at: o[k], side: n[k] > 0 ? 'max' : 'min' };
  }
  const h = len2(n);
  const uAxis = snapUnit([-n[1] / h, n[0] / h, 0]);
  const vAxis = snapUnit(cross(n, uAxis));
  const planeDist = dot(o, n);
  const origin: Point = scale(n, planeDist);
  return { kind: 'oblique', origin, uAxis, vAxis, normal: n, planeDist };
}
export function bounds(s: Solid): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  const take = (p: readonly number[]) => { for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); } };
  if (s.kind === 'upright') for (const slab of s.solid.slabs) for (const r of slab.regions) for (const p of sampleRing(r.outer, Math.PI / 64)) { take([p[0], p[1], slab.z0]); take([p[0], p[1], slab.z1]); }
  else {
    for (const v of s.brep.vertices) take(v.point); for (const e of s.brep.edges) for (const p of e.curve.controlPoints) take(p);
    // (A facet face can reach past its boundary's points: its patch's box; a curved NURBS surface can bulge
    // past its boundary curves' control points, so include its interior control hull — skip planar bilinear
    // support planes whose padded corners can extend past their trim loops.)
    for (const f of s.brep.faces) {
      if (f.surface.kind === 'facets') { const b = f.surface.bounds; take(clone3(b)); take([b[3], b[4], b[5]]); }
      else if (!planar(f.surface)) for (const row of f.surface.controlPoints) for (const p of row) take(p);
    }
  }
  return { min, max };
}

// ---- document admission ----------------------------------------------------------------------------
export const ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

// ---- evaluation --------------------------------------------------------------------------------------
/**
 * Results by their feature's resolved definition, each with the inputs it was made from: a feature is
 * reused when its definition is the same and every input is the very result (===) it was made from —
 * reused inputs stay the same objects, so a key never has to spell out what is upstream of it.
 */
export type Cache = Map<string, { deps: readonly Result[]; result: Result }[]>;

export function withPartRuntime<T>(options: CadPartEvaluationOptions, fn: () => T): T {
  const was = facetLimit, wasProfiling = profiling;
  setFacetLimit(Math.min(FACET_EXPLODE_TRIANGLES, options.facetExplodeTriangles ?? FACET_EXPLODE_TRIANGLES));
  try { return fn(); } finally { setFacetLimit(was); setProfiling(wasProfiling); }
}

const FEATURE_STAGE_LABEL: Readonly<Record<string, string>> = {
  fillet: 'Fillet',
  'face-fillet': 'Fillet',
  chamfer: 'Chamfer',
  subd: 'SubD',
  union: 'Boolean',
  difference: 'Boolean',
  intersection: 'Boolean',
  shell: 'Shell',
  'shell-walls': 'Shell',
  thicken: 'Shell',
};
export const featureStageLabel = (kind: string): string => FEATURE_STAGE_LABEL[kind] ?? kind;
const MIN_BATCH_BOOLEAN_CHAIN = 3;

interface PlannedBooleanBatchNode {
  readonly chainId: string;
  readonly op: 'union' | 'difference';
  readonly index: number;
  readonly length: number;
}

export interface ActiveBooleanBatchChain {
  readonly op: 'union' | 'difference';
  readonly basePart: Part;
  readonly baseBrep: Brep;
  readonly toolParts: Part[];
  readonly toolBreps: Brep[];
  lastStepId: string;
  aborted: boolean;
}

export const hasSpecialPartMetadata = (p: Part): boolean =>
  !!(p.sheet || p.gear || p.gearPlace || p.internalGear || p.internalPlace);

/**
 * Detect pure linear single-consumer `union`/`difference` chains (length >= 3) that can be
 * evaluated in conflict-free batches via `booleanAnalyticBatch` without altering observable
 * feature outputs, persistent face names, or dependencies.
 */
export function planBooleanBatchChains(features: readonly CadPartFeature[]): Map<string, PlannedBooleanBatchNode> | null {
  if (features.length < MIN_BATCH_BOOLEAN_CHAIN + 2) return null;
  if (features.some(feat => feat.kind === 'extrude' && feat.to === 'next')) return null;
  const idSet = new Set<string>();
  for (let i = 0; i < features.length; i++) idSet.add(features[i].id);
  const refCount = new Map<string, number>();
  const patternReferenced = new Set<string>();
  const scanRefs = (val: unknown, isPatternFeature: boolean): void => {
    if (typeof val === 'string') {
      const base = val.includes('/') ? val.slice(0, val.indexOf('/')) : val;
      if (idSet.has(base)) {
        incMapCount(refCount, base);
        if (isPatternFeature) patternReferenced.add(base);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) scanRefs(val[i], isPatternFeature);
      return;
    }
    if (val && typeof val === 'object' && !ArrayBuffer.isView(val)) {
      for (const [k, v] of Object.entries(val)) {
        if (k === 'id') continue;
        scanRefs(v, isPatternFeature);
      }
    }
  };
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    const isPattern = PATTERN_PART_FEATURE_KINDS.has(feat.kind) || feat.kind === 'mirror';
    scanRefs(feat, isPattern);
  }
  const isEligibleBool = (feat: CadPartFeature): feat is (CadPartFeature & { kind: 'union' | 'difference'; target: string; tool: string }) => {
    if (feat.kind !== 'union' && feat.kind !== 'difference') return false;
    const rec = feat as unknown as Record<string, unknown>;
    if (typeof rec.target !== 'string' || rec.target.includes('/')) return false;
    if (typeof rec.tool !== 'string' || rec.tool.includes('/')) return false;
    if (rec.expect !== undefined) return false;
    if (rec.keepTool !== undefined && rec.keepTool !== false) return false;
    if (rec.suppressed === true) return false;
    return true;
  };
  // Map predecessor id -> unique successor chain node for same-op eligible Booleans.
  const nextByTarget = new Map<string, { id: string; op: 'union' | 'difference' }>();
  const eligible = new Map<string, { id: string; op: 'union' | 'difference'; target: string }>();
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    if (!isEligibleBool(feat)) continue;
    eligible.set(feat.id, { id: feat.id, op: feat.kind, target: feat.target });
    if (!nextByTarget.has(feat.target)) nextByTarget.set(feat.target, { id: feat.id, op: feat.kind });
  }
  const planned = new Map<string, PlannedBooleanBatchNode>();
  const visited = new Set<string>();
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    const start = eligible.get(feat.id);
    if (!start || visited.has(start.id)) continue;
    // Start only at chain heads (where target is not a single-consumer same-op eligible predecessor).
    const pred = eligible.get(start.target);
    if (pred && pred.op === start.op && refCount.get(pred.id) === 1) continue;
    const chain: string[] = [start.id];
    visited.add(start.id);
    let cur = start.id;
    while (refCount.get(cur) === 1 && !patternReferenced.has(cur)) {
      const nxt = nextByTarget.get(cur);
      if (!nxt || nxt.op !== start.op || visited.has(nxt.id)) break;
      chain.push(nxt.id);
      visited.add(nxt.id);
      cur = nxt.id;
    }
    if (chain.length < MIN_BATCH_BOOLEAN_CHAIN) continue;
    if (patternReferenced.has(chain[chain.length - 1])) continue;
    for (let j = 0; j < chain.length; j++) {
      planned.set(chain[j], { chainId: chain[0], op: start.op, index: j, length: chain.length });
    }
  }
  return planned.size > 0 ? planned : null;
}

/** Result of checking whether a B-Rep is strictly exact and adoptable in the trusted geometry cache (#3869). */
export interface ExactBrepCheckResult {
  readonly exact: boolean;
  readonly reason?: string;
}

/** Verify that a B-Rep holds exact analytic/NURBS geometry (zero FacetPatch approximations, strict-valid). */
export function isExactAdoptableBrep(brep: unknown): ExactBrepCheckResult {
  if (!isPlainRecord(brep)) {
    return { exact: false, reason: 'not-a-brep-object' };
  }
  const b = brep as unknown as Brep;
  if (b.format !== 'barocss-brep' || b.version !== 0 || b.lengthUnit !== 'mm') {
    return { exact: false, reason: 'unsupported-brep-header' };
  }
  if (!Array.isArray(b.bodies) || !Array.isArray(b.shells) || !Array.isArray(b.faces) || !Array.isArray(b.vertices)) {
    return { exact: false, reason: 'malformed-brep-arrays' };
  }
  const family = b.source?.family;
  if (family === 'mesh' || family === 'facet' || family === 'cylindrical-wrap-assembly') {
    return { exact: false, reason: `non-exact-family:${family}` };
  }
  for (let i = 0; i < b.faces.length; i++) {
    if (isFacetFace(b.faces[i])) {
      return { exact: false, reason: 'lossy-facet-surface' };
    }
  }
  for (let i = 0; i < b.vertices.length; i++) {
    const pt = b.vertices[i]?.point;
    if (!Array.isArray(pt) || pt.length !== 3 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) || !Number.isFinite(pt[2])) {
      return { exact: false, reason: 'non-finite-vertex' };
    }
  }
  try {
    const report = checkBrepStrict(b);
    if (!report.valid) {
      return { exact: false, reason: `invalid-brep:${report.issues[0] ?? 'check-failed'}` };
    }
  } catch (err) {
    return { exact: false, reason: `invalid-brep:${err instanceof Error ? err.message : String(err)}` };
  }
  return { exact: true };
}

export interface PartTrustedCheckpointPart {
  readonly brep: Brep;
  readonly cosmeticThreads?: Part['cosmeticThreads'];
}

export interface PartTrustedCheckpoint {
  readonly featureId: string;
  readonly kind: CadPartFeature['kind'];
  readonly dependencies: readonly string[];
  readonly inputDeps: readonly string[];
  readonly memoKey: string;
  readonly resultKind: Result['kind'];
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  readonly parts?: readonly PartTrustedCheckpointPart[];
  readonly sketch?: Extract<Result, { kind: 'sketch' }>;
  readonly plane?: Extract<Result, { kind: 'plane' }>;
  readonly curve?: Extract<Result, { kind: 'curve' }>;
}

export interface PartTrustedCheckpointExport {
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  readonly checkpoints: readonly PartTrustedCheckpoint[];
  readonly consumed: Readonly<Record<string, 'all' | readonly number[]>>;
}

export type HydrateCadPartFromCheckpointsResult =
  | { readonly ok: true; readonly snapshot: CadPartSnapshot }
  | { readonly ok: false; readonly reason: string };

/**
 * Extract exact, deterministic per-feature checkpoints from an evaluated `CadPartSnapshot` for
 * trusted warm geometry caching (#3869). Any lossy/facet/non-exact body marks its checkpoint
 * `adoptable: false` so approximate shapes are never adopted.
 */
export function exportPartTrustedCheckpoints(snapshot: CadPartSnapshot): PartTrustedCheckpointExport {
  const st = snapshotState.get(snapshot);
  if (!st?.featureRecords) {
    return { adoptable: false, nonAdoptableReason: 'snapshot-missing-records', checkpoints: [], consumed: {} };
  }
  const checkpoints: PartTrustedCheckpoint[] = [];
  let allAdoptable = true;
  let firstReason: string | undefined;

  for (let i = 0; i < snapshot.features.length; i++) {
    const feat = snapshot.features[i];
    const rec = st.featureRecords.get(feat.id);
    if (!rec) {
      allAdoptable = false;
      firstReason ??= `missing-feature-record:${feat.id}`;
      checkpoints.push({
        featureId: feat.id,
        kind: feat.kind,
        dependencies: [...feat.dependencies],
        inputDeps: [],
        memoKey: '',
        resultKind: 'solid',
        adoptable: false,
        nonAdoptableReason: 'missing-feature-record',
      });
      continue;
    }

    const res = rec.result;
    if (res.kind !== 'solid') {
      checkpoints.push({
        featureId: feat.id,
        kind: feat.kind,
        dependencies: [...feat.dependencies],
        inputDeps: [...rec.inputDeps],
        memoKey: rec.memoKey,
        resultKind: res.kind,
        adoptable: true,
        [res.kind]: res,
      } as PartTrustedCheckpoint);
      continue;
    }

    // res.kind === 'solid'
    let cpAdoptable = true;
    let cpReason: string | undefined;
    const partsOut: PartTrustedCheckpointPart[] = [];
    for (let k = 0; k < res.parts.length; k++) {
      const part = res.parts[k];
      if (part.cylindricalWrap || part.sheet || part.gear || part.internalGear || part.bevelGear || part.worm || part.wormWheel || part.rack) {
        cpAdoptable = false;
        cpReason = 'non-serializable-domain-metadata';
        break;
      }
      if (empty(part.solid)) {
        cpAdoptable = false;
        cpReason = 'empty-solid';
        break;
      }
      let brep: Brep;
      try {
        brep = brepOf(part, `${feat.id}_${k}`);
      } catch (err) {
        cpAdoptable = false;
        cpReason = `brep-conversion-failed:${err instanceof Error ? err.message : String(err)}`;
        break;
      }
      const exact = isExactAdoptableBrep(brep);
      if (!exact.exact) {
        cpAdoptable = false;
        cpReason = exact.reason ?? 'non-exact-brep';
        break;
      }
      partsOut.push({
        brep,
        ...(part.cosmeticThreads?.length ? { cosmeticThreads: part.cosmeticThreads } : {}),
      });
    }

    if (!cpAdoptable) {
      allAdoptable = false;
      firstReason ??= cpReason;
    }
    checkpoints.push({
      featureId: feat.id,
      kind: feat.kind,
      dependencies: [...feat.dependencies],
      inputDeps: [...rec.inputDeps],
      memoKey: rec.memoKey,
      resultKind: 'solid',
      adoptable: cpAdoptable,
      ...(cpReason ? { nonAdoptableReason: cpReason } : {}),
      ...(cpAdoptable ? { parts: partsOut } : {}),
    });
  }

  const consumedOut: Record<string, 'all' | number[]> = {};
  if (st.consumed) {
    for (const [fid, used] of st.consumed.entries()) {
      consumedOut[fid] = used === 'all' ? 'all' : [...used].sort((a, b) => a - b);
    }
  }
  return {
    adoptable: allAdoptable,
    ...(firstReason ? { nonAdoptableReason: firstReason } : {}),
    checkpoints,
    consumed: consumedOut,
  };
}

export function canonicalJsonString(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJsonString).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJsonString(o[k])}`).join(',')}}`;
}

export function makeDimResolvers(
  parameters: Readonly<Record<string, number>>,
  fail: (code: CadPartErrorCode, detail: string) => never,
): { dim: Tools['dim']; xy: Tools['xy']; xyz: Tools['xyz'] } {
  const dim: Tools['dim'] = (v, what, positive = false) => {
    let x: unknown = v;
    if (isRecord(v)) {
      if (isCadPartDimLinear(v)) {
        if (!Object.hasOwn(parameters, v.parameter)) fail('PARAMETER', `${what}: unknown parameter ${v.parameter}`);
        x = resolveCadPartDim(v, parameters);
      } else if (isCadPartDimExpr(v)) {
        const missing = cadPartDimParameters(v).find(name => !Object.hasOwn(parameters, name));
        if (missing) fail('PARAMETER', `${what}: unknown parameter ${missing}`);
        x = resolveCadPartDim(v, parameters);
      } else {
        fail('PARAMETER', `${what}: unknown parameter ${String((v as { parameter: unknown }).parameter)}`);
      }
    }
    if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > CadPartLimits.length) fail('PARAMETER', `${what} must be a finite length within ±10000 mm`);
    if (positive && !((x as number) > 0)) fail('PARAMETER', `${what} must be positive`);
    return x as number;
  };
  const xy: Tools['xy'] = (p, what) => { if (!Array.isArray(p) || p.length !== 2) fail('INPUT', `${what} must be [x, y]`); return [dim(p[0], what), dim(p[1], what)]; };
  const xyz: Tools['xyz'] = (p, what) => { if (!Array.isArray(p) || p.length !== 3) fail('INPUT', `${what} must be [x, y, z]`); return [dim(p[0], what), dim(p[1], what), dim(p[2], what)]; };
  return { dim, xy, xyz };
}

/** A snapshot's evaluation cache and options, so a re-evaluation reuses what it can (R7.3b). */
export const snapshotState = new WeakMap<CadPartSnapshot, {
  readonly cache: Cache | undefined;
  readonly featureRecords?: ReadonlyMap<string, { readonly memoKey: string; readonly inputDeps: readonly string[]; readonly result: Result }>;
  readonly consumed?: ReadonlyMap<string, Set<number> | 'all'>;
  readonly options?: CadPartEvaluationOptions;
}>();
/** Internal read receipts require an actual evaluated snapshot, including one opened from a saved document. */
export function assertEvaluatedSnapshot(snapshot: CadPartSnapshot): void {
  if (!snapshotState.has(snapshot)) throw new CadPartError('INPUT', null, 'The read receipt needs a snapshot from evaluateCadPart, reevaluate or loadCadPart.');
}
/** The output of a snapshot by id; refused, REFERENCE, when there is none. */
export function outputOf(snapshot: CadPartSnapshot, id: string): CadPartOutput {
  const o = snapshot.outputs.find(x => x.id === id); if (!o) throw new CadPartError('REFERENCE', null, `no output ${id}`); return o;
}
export function reevaluateTarget(
  snapshot: CadPartSnapshot,
  change: { readonly parameters: Readonly<Record<string, number>> } | { readonly document: CadPartDocument },
  options?: CadPartEvaluationOptions,
): { doc: CadPartDocument; cache: Cache | undefined; merged: CadPartEvaluationOptions | undefined } {
  const st = snapshotState.get(snapshot), doc = snapshot.document;
  const merged = options ? { ...st?.options, ...options } : st?.options;
  if ('document' in change) return { doc: change.document, cache: st?.cache, merged };
  const parameters = { ...doc.parameters };
  for (const [k, v] of Object.entries(change.parameters)) { if (!Object.hasOwn(parameters, k)) throw new CadPartError('PARAMETER', null, `unknown parameter ${k}`); parameters[k] = v; }
  return { doc: { ...doc, parameters }, cache: st?.cache, merged };
}
/** A snapshot's document as saved text (a mesh's typed arrays written as plain arrays). */
export const saveCadPart = (snapshot: CadPartSnapshot): string => JSON.stringify(snapshot.document, (_, v) => isMeshArray(v) ? Array.from(v) : v) + '\n';
export const emptyCadPart = (): CadPartDocument => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [] });
export const makePartDocWithFeatures = (features: CadPartDocument['features']): CadPartDocument => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

export function deepFreeze<T>(v: T): T { if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); } return v; }

export type Tools = {
  dim: (v: CadPartDim | undefined, what: string, positive?: boolean) => number; xy: (p: CadPartPoint2 | undefined, what: string) => XY; xyz: (p: CadPartPoint3 | undefined, what: string) => Point;
  integer: (v: unknown, what: string, lo: number, hi: number) => number; axisOf: (v: unknown) => CadPartAxis; solids: (r: unknown, what: string, allowEmpty?: boolean) => Part[];
  ref: (r: unknown, what: string) => { id: string; part: number | null; result: Result; author?: CadPartFeature };
  featureKind: (id: string) => CadPartFeature['kind'] | undefined;
  cutSource: (r: unknown, source?: unknown, pattern?: PriorCircularPattern | 'circular') => { seed: Part; resolveSteps: (at: string) => readonly PatternStep[]; prior?: PriorRectangularCut; priorCircular?: PriorCircularCut };
  activeSolids: () => readonly ActiveSolidCandidate[];
  consumePart: (id: string, partIndex: number) => void;
  fail: (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic) => never; at: string;
  endpointBead: (f: EndpointBeadFeature, byMember: ReadonlyMap<number, Part>, frame: string) => Result;
};

export function frameOf(plane: CadPartSketchPlane, xyz: Tools['xyz'], fail: Tools['fail']): Frame {
  if (!isRecord(plane)) fail('INPUT', 'plane must be { origin, normal, xAxis }');
  const direction = (v: unknown, what: string): Point => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(c => isFiniteNum(c))) fail('INPUT', `plane ${what} must be [x, y, z]`);
    const l = Math.hypot(...(v as number[]));
    if (!(l > 1e-12)) fail('INPUT', `plane ${what} must not be zero`);
    return (v as number[]).map(c => c / l) as unknown as Point;
  };
  // Zero rounding noise (< 1e-12) and renormalize so axis-aligned planes stay exact without flattening shallow tilts.
  const snap = (v: Point): Point => {
    const zeroed = v.map(c => (Math.abs(c) < 1e-12 ? 0 : c)) as Point;
    const l = len(zeroed);
    return (l > 0 ? zeroed.map(c => (c / l === 0 ? 0 : c / l)) : zeroed) as Point;
  };
  const n = snap(direction(plane.normal, 'normal')), x0 = direction(plane.xAxis, 'xAxis');
  if (Math.abs(dot(x0, n)) > 1e-9) fail('INPUT', 'plane xAxis must be perpendicular to its normal');
  const x = snap(unit(reject3(x0, n))), y = snap(cross(n, x));
  return { m: [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]], o: xyz(plane.origin, 'plane origin') };
}
/** A point of a sketch's own XYZ in the part. */
export const framed = (frame: Frame | undefined, p: Point): Point => !frame ? p : [dot(frame.m, p) + frame.o[0], frame.m[3] * p[0] + frame.m[4] * p[1] + frame.m[5] * p[2] + frame.o[1], frame.m[6] * p[0] + frame.m[7] * p[1] + frame.m[8] * p[2] + frame.o[2]];
export const ADMITTED_PATTERN_TARGET_KINDS: ReadonlySet<CadPartFeature['kind']> = new Set([
  'difference', 'union', 'hole', 'blind-drill-hole', 'rib', 'rectangular-relief', 'profile-relief', 'mounting-boss', 'lip-groove', 'snap-fit', 'snap-groove', 'keyhole-slot', 'captive-nut-slot', 'panel-cutout', 'cable-grommet', 'vent', 'web', 'plastic-rest', 'living-hinge', 'cell-grid',
]);

/** Refuse faceted (mesh) B-rep solids with the standard MESH_FACE_CONVERT_DIAGNOSTIC capability error. */
export function rejectFacetedSolid(solid: Solid, detail: string, fail: Tools['fail']): void {
  if (solid.kind === 'brep' && solid.brep.faces.some(isFacetFace)) {
    fail('CAPABILITY', detail, MESH_FACE_CONVERT_DIAGNOSTIC);
  }
}

/** Parse a `{ plane }`, `{ planeRef }`, or `{ constructPoint }` termination/boundary spec. */
export function resolvePlaneOrPointBoundary(
  raw: unknown,
  role: string,
  t: Pick<Tools, 'xyz' | 'ref' | 'fail'>,
): ExtrudeFromSpec {
  const { xyz, ref, fail } = t;
  if (!isRecord(raw)) return fail('INPUT', `${role} must be { plane }, { planeRef }, or { constructPoint }`);
  const obj = raw as Record<string, unknown>;
  if ('constructPoint' in obj && obj.constructPoint !== undefined) {
    return { kind: 'point', point: xyz(obj.constructPoint as CadPartPoint3, `${role}.constructPoint`) };
  }
  if ('planeRef' in obj && obj.planeRef !== undefined) {
    if (typeof obj.planeRef !== 'string' || !obj.planeRef) return fail('INPUT', `${role}.planeRef must be a feature id`);
    const owner = ref(obj.planeRef, `${role}.planeRef`);
    if (owner.part !== null || owner.result.kind !== 'plane') {
      return fail('REFERENCE', `${role}.planeRef: ${obj.planeRef} is not a construction plane`);
    }
    const pf = (owner.result as Extract<Result, { kind: 'plane' }>).frame;
    return { kind: 'plane', plane: { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]], xAxis: [pf.m[0], pf.m[3], pf.m[6]] } };
  }
  if ('plane' in obj && obj.plane !== undefined) {
    const p = obj.plane;
    if (p === 'xy' || p === 'xz' || p === 'yz') return { kind: 'plane', plane: resolveOriginPlane(p as OriginPlaneName) };
    const pf = frameOf(p as CadPartSketchPlane, xyz, fail);
    return { kind: 'plane', plane: { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]], xAxis: [pf.m[0], pf.m[3], pf.m[6]] } };
  }
  return fail('INPUT', `${role} must specify plane, planeRef, or constructPoint`);
}

/** Map a caught `BrepError` to a typed `CadPartError` via `fail(...)`, rethrowing non-Brep errors unchanged. */
export function rethrowBrepAsPartFail(cause: unknown, fail: Tools['fail']): never {
  if (cause instanceof BrepError) {
    const msg = cause.message.replace(/^B-rep:\s*/, '');
    const code: CadPartErrorCode = cause.code === 'INPUT' ? 'INPUT'
      : msg.startsWith('SELECTION:') ? 'SELECTION'
      : msg.startsWith('CAPABILITY:') ? 'CAPABILITY'
      : msg.startsWith('PARAMETER:') ? 'PARAMETER'
      : 'GEOMETRY';
    return fail(code, msg.replace(/^(SELECTION|CAPABILITY|PARAMETER|GEOMETRY):\s*/, ''), kernelDiagnosticOf(cause));
  }
  throw cause;
}
