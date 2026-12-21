// Shared part-model runtime primitives, errors, geometry transforms, and Boolean helpers.
// Extracted from part-model.ts so feature-family modules (part-band, part-finish, part-shell, part-sheet,
// part-face-fillet, part-frame, part-cylinder-shell-caps) never import part-model.ts at runtime.
import { cadPartDimParameters, isCadPartDimObject, resolveCadPartDim } from './part-dim.js';
import { equationCurveParameters } from '../sketch/equation-curve.js';
import { BrepError, checkBrep, isFacetFace, mergeBreps, nurbsOf, type Brep } from '../brep/brep-core.js';
import { resolvePartBrepLineage } from '../brep/brep-lineage.js';
import { brepFromPrismatic, booleanPrismatic, hasNonCrescentPinchRegion, isFastDisjointDifferenceSolid, prismaticFromProfile, prismaticVolume, transformPrismatic, type PrismaticSolid } from '../features/prismatic-solid.js';
import type { XY } from '../brep/curved-arrangement.js';
import { booleanPolyhedra } from '../brep/polyhedral-boolean.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { stepTessellatedChars } from '../io/step.js';
import { brepFromTriangles, isMeshBrepError } from '../mesh/mesh-brep.js';
import { weldVertices } from '../mesh/facet-brep.js';
import { splitFacetBrep, type FacetSplitResult } from '../mesh/facet-split.js';
import { facetBoolean, isFacetBooleanError, splitMixedBrep } from '../mesh/facet-boolean.js';
import { selfIntersections } from '../mesh/mesh-repair.js';
import { revolveProfile, revolveMassProperties } from '../features/revolve.js';
import { transformBrep, quarterTurn, type BrepAffine } from '../brep/brep-transform.js';
import { combineMassProperties, prismaticMassProperties, brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { unsupportedSIInertia } from '../brep/mass-si.js';
import { glueAtSharedFace } from '../brep/brep-glue.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import { classifyNestedProfileLoops } from '../features/holed-profile.js';
import type { BeadSharedComponent } from './part-frame-types.js';
import type { FacetPatch, Point } from '../types.js';
import { add, cross, dot, scale, sub, unit } from '../core/vec3.js';
import { KernelError, type KernelDiagnostic } from '../core/barocss-error.js';
import { refusalCodeOf, type CadRefusalCode } from '../core/error-codes.js';
import type { CadPartAxis, CadPartErrorCode, CadPartProfileCalls, Part, Result, Solid, SweepStep } from './part-types.js';

/**
 * A part-model refusal. Its `code` is the specific bracketed code of its message where it has one (`[FIT_TABLE_MISS]
 * …`), else its category; the category is in `details.category` either way (R7.3a batch 2, D278).
 */
export class CadPartError extends KernelError {
  declare readonly code: CadPartErrorCode | CadRefusalCode;
  declare readonly details: { readonly category: CadPartErrorCode; readonly diagnostic?: KernelDiagnostic };
  constructor(category: CadPartErrorCode, readonly feature: string | null, detail: string, readonly sharedComponent?: BeadSharedComponent, diagnostic?: KernelDiagnostic) {
    super(`${feature ? feature + ': ' : ''}${detail}`.slice(0, 1024), { code: refusalCodeOf(detail) ?? category, details: diagnostic ? { category, diagnostic } : { category } }); this.name = 'CadPartError';
  }
}

/**
 * `stepBytes`: an imported STEP file's text. A STEP file is read whole, and a solid of many faces holds
 * about 17 times its text in memory while it is built (a 19 MB faceted M8 bolt: about 320 MB): 32 MiB keeps
 * that near half a gigabyte, within a browser worker, and holds the studio's own exports of modelled
 * threads. The part document's own text stays at `fileBytes`. `stepTessellatedBytes`: a file whose excess over
 * `stepBytes` is tessellated meshes (AP242: the studio's own mesh exports, scans) — see `stepSizeProblem`.
 */
export const CadPartLimits = Object.freeze({ features: 2048, parameters: 256, points: 1024, edges: 64, copies: 64, sewTargets: 256, fileBytes: 4 << 20, stepBytes: 32 << 20, stepTessellatedBytes: 128 << 20, length: 10000, meshTriangles: 2_000_000, planarMeshTriangles: 100_000, subdVertices: 100_000 });

/**
 * Why a STEP file is too large to read, or null: its text past `stepTessellatedBytes`, or what is not tessellated in
 * it (B-rep records and the rest) past `stepBytes` (D49). Tessellated records take about 13 times their text while
 * read into a part (a 50 MB file of a million triangles: 680 MB; the owner's 128 MiB, D49, holds a 2M-triangle file) and a
 * mesh that size is held as arrays after; a mesh larger still opens from a .bcad file. A scan, no parse: checked before a file is read (the studio's worker too).
 */
export function stepSizeProblem(text: string): string | null {
  const MiB = (n: number) => `${n / 2 ** 20} MiB`;
  if (text.length > CadPartLimits.stepTessellatedBytes) return `the STEP file is larger than ${MiB(CadPartLimits.stepTessellatedBytes)}; a mesh that large opens from a .bcad file (its arrays kept as binary)`;
  if (text.length <= CadPartLimits.stepBytes) return null;
  const other = text.length - stepTessellatedChars(text);
  return other > CadPartLimits.stepBytes ? `the STEP file is larger than ${MiB(CadPartLimits.stepBytes)} outside its meshes (${(other / 2 ** 20).toFixed(1)} MiB); only tessellated meshes may take it up to ${MiB(CadPartLimits.stepTessellatedBytes)}` : null;
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isMeshArray = (v: unknown): v is Float64Array | Float32Array | Uint32Array | Int32Array => v instanceof Float64Array || v instanceof Float32Array || v instanceof Uint32Array || v instanceof Int32Array;

/** Checked once per array object: x, y, z numbers within the length limit, or vertex numbers below `nv` (three a triangle, at most the limit). */
const checkedArrays = new WeakMap<object, string>();
export function meshArrayOk(v: unknown, what: 'positions' | 'indices', nv = 0): boolean {
  if (!Array.isArray(v) && !isMeshArray(v)) return false;
  const a = v as ArrayLike<number>, key = `${what}:${nv}`;
  if (checkedArrays.get(a as object) === key) return true;
  if (a.length % 3) return false;
  if (what === 'positions') { for (let i = 0; i < a.length; i++) { const x = a[i]; if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > CadPartLimits.length) return false; } }
  else { if (a.length / 3 > CadPartLimits.meshTriangles) return false; for (let i = 0; i < a.length; i++) { const x = a[i]; if (!Number.isInteger(x) || x < 0 || x >= nv) return false; } }
  checkedArrays.set(a as object, key);
  return true;
}

/** A typed array's reuse key: its kind, length and an FNV-1a hash of its bytes, worked out once per array. */
const arrayHashes = new WeakMap<object, string>();
export function hashOfArray(a: Float64Array | Float32Array | Uint32Array | Int32Array): string {
  let h = arrayHashes.get(a);
  if (h === undefined) {
    const bytes = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2);
    let x = 0x811c9dc5, y = 0x01000193;
    for (let i = 0; i < bytes.length; i++) { x = Math.imul(x ^ bytes[i], 0x01000193); y = Math.imul(y ^ (bytes[i] >>> 7), 0x85ebca6b); }
    h = `${a.constructor.name}:${a.length}:${(x >>> 0).toString(16)}${(y >>> 0).toString(16)}`;
    arrayHashes.set(a, h);
  }
  return h;
}

/**
 * Long texts (an imported STEP file) stand in the reuse keys as an exact id from a map of the last few, compared by
 * content — not written out again into every key (a 30 MB file was 70–90 ms an evaluation; PERF3 C16). An id is never
 * given to another text; a text fallen out of the map gets a new one (a miss, not a wrong reuse).
 */
const LONG_TEXT = 1 << 16, TEXTS_KEPT = 8, textIds = new Map<string, number>();
let nextTextId = 1;
function textKey(t: string): string {
  let id = textIds.get(t);
  if (id === undefined) { id = nextTextId++; if (textIds.size >= TEXTS_KEPT) textIds.delete(textIds.keys().next().value!); }
  else textIds.delete(t);
  textIds.set(t, id);
  return `\u0000text#${id}:${t.length}`;
}
function resolvedArray(arr: readonly unknown[], parameters: Readonly<Record<string, number>>, usedParams?: Map<string, number | undefined>): unknown[] {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = resolvedDefinitionTracked(arr[i], parameters, usedParams);
  return out;
}

function resolvedRecord(rec: Record<string, unknown>, parameters: Readonly<Record<string, number>>, usedParams?: Map<string, number | undefined>): unknown {
  if (isCadPartDimObject(rec)) {
    if (usedParams) {
      for (const name of cadPartDimParameters(rec)) {
        usedParams.set(name, Object.hasOwn(parameters, name) ? parameters[name] : undefined);
      }
    }
    const val = resolveCadPartDim(rec, parameters);
    return val === null ? undefined : val;
  }
  if (
    usedParams &&
    rec.kind === 'sketch' &&
    rec.profile === 'equation-curve' &&
    (rec.mode === 'parametric' || rec.mode === 'explicit') &&
    typeof rec.yExpr === 'string'
  ) {
    for (const name of equationCurveParameters({
      mode: rec.mode,
      xExpr: typeof rec.xExpr === 'string' ? rec.xExpr : undefined,
      yExpr: rec.yExpr,
    }, parameters)) {
      usedParams.set(name, Object.hasOwn(parameters, name) ? parameters[name] : undefined);
    }
  }
  const keys = Object.keys(rec);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== 'id') out[k] = resolvedDefinitionTracked(rec[k], parameters, usedParams);
  }
  return out;
}

export function resolvedDefinitionTracked(f: unknown, parameters: Readonly<Record<string, number>>, usedParams?: Map<string, number | undefined>): unknown {
  if (isMeshArray(f)) return hashOfArray(f);
  if (typeof f === 'string' && f.length > LONG_TEXT) return textKey(f);
  if (Array.isArray(f)) return resolvedArray(f, parameters, usedParams);
  if (isRecord(f)) return resolvedRecord(f, parameters, usedParams);
  return f;
}

export function resolvedDefinition(f: unknown, parameters: Readonly<Record<string, number>>): unknown {
  return resolvedDefinitionTracked(f, parameters);
}

// ---- representation & evaluation state -------------------------------------------------------------

/** A B-rep of several bodies as one B-rep per body (each with its own shells, faces, loops, edges and vertices). */
export function splitBodies(b: Brep): Brep[] {
  if (b.bodies.length <= 1) return [b];
  return b.bodies.map(body => {
    const shells = b.shells.filter(x => x.body === body.id), faceIds = new Set(shells.flatMap(x => x.faces)), faces = b.faces.filter(f => faceIds.has(f.id));
    const loopIds = new Set(faces.flatMap(f => f.loops)), loops = b.loops.filter(l => loopIds.has(l.id)), coIds = new Set(loops.flatMap(l => l.coedges));
    const coedges = b.coedges.filter(c => coIds.has(c.id)), edgeIds = new Set(coedges.map(c => c.edge)), edges = b.edges.filter(e => edgeIds.has(e.id)), vIds = new Set(edges.flatMap(e => e.vertices));
    return { ...b, bodies: [body], shells, faces, loops, coedges, edges, vertices: b.vertices.filter(v => vIds.has(v.id)) };
  });
}
export const empty = (s: Solid) => s.kind === 'upright' ? !s.solid.slabs.length : !s.brep.bodies.length;
export const lineOnly = (s: PrismaticSolid) => s.slabs.every(x => x.regions.every(r => [r.outer, ...r.holes].every(ring => ring.every(g => g.kind === 'line'))));
export const planarBrep = (b: Brep) => b.faces.every(f => f.surface.kind === 'surface' && f.surface.degreeU === 1 && f.surface.degreeV === 1 && f.surface.controlPoints.length === 2 && f.surface.controlPoints[0].length === 2) && b.edges.every(e => e.curve.degree === 1 && e.curve.controlPoints.length === 2);

/**
 * F0 fallback (owner, 2026-10-18; D3, D42): a facet body (a mesh imported as facet faces) meets a Boolean,
 * split, hole or draft only through the planar path until F1/F2 give facets their own — exploded back to the
 * planar per-triangle B-rep when it has at most this many triangles, refused with CAPABILITY above it.
 */
export const FACET_EXPLODE_TRIANGLES = 16000;
/** A preview's limit (CadPartEvaluationOptions.facetExplodeTriangles): about a second, so a preview stays live. */
export const FACET_PREVIEW_TRIANGLES = 5000;
/** The limit of the evaluation running now (evaluateCadPart is synchronous: set for its run, restored after). */
export let facetLimit = FACET_EXPLODE_TRIANGLES;
export function setFacetLimit(limit: number): void { facetLimit = limit; }
/** The current feature's kernel calls while `profile` evaluates (null otherwise: one test per counted call). */
export let profiling: CadPartProfileCalls | null = null;
export function setProfiling(calls: CadPartProfileCalls | null): void { profiling = calls; }

export function explodeFacets(b: Brep, at: string, what: string): Brep {
  if (!b.faces.some(isFacetFace)) return b;
  if (!b.faces.every(isFacetFace)) throw new CadPartError('CAPABILITY', at, `${what} on a body mixing mesh and other faces is not supported yet`);
  if (b.bodies.some(x => x.kind === 'sheet')) throw new CadPartError('GEOMETRY', at, `${what} need a closed solid: this mesh is open (a sheet)`);
  let count = 0; for (const f of b.faces) count += (f.surface as FacetPatch).indices.length / 3;
  if (count > facetLimit) throw new CadPartError('CAPABILITY', at, count <= FACET_EXPLODE_TRIANGLES
    ? `${what} on meshes over ${facetLimit} triangles are not previewed (this mesh has ${count}): apply to run it (up to ${FACET_EXPLODE_TRIANGLES})`
    : `${what} of two large meshes arrive with F3 (this mesh has ${count} triangles; up to ${FACET_EXPLODE_TRIANGLES} go through the planar path)`);
  // Every face's triangles, wound outward, into one planar mesh solid.
  const positions: number[] = [], indices: number[] = [];
  for (const f of b.faces) {
    const F = f.surface as FacetPatch, base = positions.length / 3, X = F.indices, fw = f.sense === 'forward';
    for (let i = 0; i < F.positions.length; i++) positions.push(F.positions[i]);
    for (let t = 0; t < X.length; t += 3) indices.push(base + X[t], base + (fw ? X[t + 1] : X[t + 2]), base + (fw ? X[t + 2] : X[t + 1]));
  }
  // (A mesh crossing itself has no inside to cut: refused with where, D46. Its faces' vertices are welded first.)
  const welded = weldVertices(positions, positions.length / 3, 1e-9 * Math.max(1, ...positions.map(Math.abs))), wi = Uint32Array.from(indices, v => welded.remap[v]);
  const crossing = selfIntersections(welded.P, wi);
  if (crossing.count) throw new CadPartError('GEOMETRY', at, `${what} need a mesh that does not cross itself: this one does in ${crossing.count} place${crossing.count > 1 ? 's' : ''} (near ${crossing.at[0].map(x => +x.toFixed(2)).join(', ')}); repair does not fix that yet`);
  try { return brepFromTriangles(positions, indices, { id: b.bodies[0]?.id ?? at, maximumTriangles: count }); }
  catch (cause) { if (isMeshBrepError(cause)) throw new CadPartError('GEOMETRY', at, cause.message); throw cause; }
}

export const rawBrepOf = (part: Part, id: string): Brep => part.solid.kind === 'upright' ? brepFromPrismatic(part.solid.solid, { id }) : part.solid.brep;
export const brepOf = (part: Part, id: string): Brep => {
  if (!part.brep) {
    part.brep = resolvePartBrepLineage(part, rawBrepOf(part, id), id, rawBrepOf);
    // Lineage is now embedded on part.brep; release strong references to ancestor Part objects (#4309).
    if (part.lineageOp) part.lineageOp = undefined;
  } else if (part.lineageOp && !part.brep.lineage?.entries.some(e => e.opId === part.lineageOp!.opId && e.opKind === part.lineageOp!.opKind)) {
    part.brep = resolvePartBrepLineage(part, part.brep, id, rawBrepOf);
    part.lineageOp = undefined;
  } else if (part.lineageOp) {
    part.lineageOp = undefined;
  }
  return part.brep;
};

/** A solid's volume by its exact surfaces (quadrature where curved): the flange's collision test. */
export const exactVolume = (s: Solid) => s.kind === 'upright' ? prismaticVolume(s.solid) : brepMassProperties(s.brep, 1).volume;
/** The points of a face's loops' vertices (its edges' ends). */
export function faceVertices(brep: Brep, face: string): Point[] {
  const loops = new Set(brep.loops.filter(l => l.face === face).map(l => l.id)), edges = new Map(brep.edges.map(x => [x.id, x])), out: Point[] = [];
  for (const c of brep.coedges) if (loops.has(c.loop)) { const p = edges.get(c.edge)!.curve.controlPoints; out.push(p[0], p[p.length - 1]); }
  return out;
}

/**
 * One side of an oblique split plane round a target within R of o: a tetrahedron, its base a triangle on the plane
 * (inradius 2R about o) and its apex 4R off it, so that it holds everything within R of o on its side.
 */
export function obliqueHalf(o: Point, n: Point, x: Point, y: Point, R: number, below: boolean, at: string, capName?: string): Solid {
  const corner = (deg: number) => add(o, add(scale(x, 4 * R * Math.cos(deg * Math.PI / 180)), scale(y, 4 * R * Math.sin(deg * Math.PI / 180))));
  const apex = add(o, scale(n, below ? -4 * R : 4 * R));
  const positions = [...corner(90), ...corner(210), ...corner(330), ...apex];
  // The base first (wound about +n below, −n above), then the sides against its edges.
  const indices = below ? [0, 1, 2, 1, 0, 3, 2, 1, 3, 0, 2, 3] : [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
  const tool = brepFromTriangles(positions, indices, { id: `${at}_cut`, maximumTriangles: 4 });
  const base = `${at}_cut.facet0`, cap = capName ?? `${at}.cut.${below ? 'top' : 'bottom'}`;
  return { kind: 'brep', brep: transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, name => name.split('|').map(q => q === base ? cap : q.replace(`${at}_cut.facet`, `${at}.cut.side`)).join('|')) };
}

/**
 * Exact oblique half-space tetrahedron for `normal · p = level` without `unit(normal)` or `cos`/`sin` tilt.
 * Uses power-of-two multiples of exact orthogonal tangents (`normal · t1 === 0`, `normal · t2 === 0`) so that
 * planes passing through authored edges or vertices (e.g. diagonal cuts) never introduce 1e-15 plane tilt slivers.
 */
export function exactObliqueHalf(normal: Point, level: number, box: { readonly min: Point; readonly max: Point }, below: boolean, at: string, capName?: string): Solid {
  const ax = Math.abs(normal[0]), ay = Math.abs(normal[1]), az = Math.abs(normal[2]);
  const k = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  const i = (k + 1) % 3, j = (k + 2) % 3;
  const nk = normal[k], ni = normal[i], nj = normal[j];
  const c: Point = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  const snap = (v: number, span: number) => (span >= 1 ? Math.round(v) : v);
  const oi = snap(c[i], box.max[i] - box.min[i]);
  const oj = snap(c[j], box.max[j] - box.min[j]);
  const ok = (level - ni * oi - nj * oj) / nk;
  const o: Point = [0, 0, 0];
  o[i] = oi; o[j] = oj; o[k] = ok;
  const t1: Point = [0, 0, 0]; t1[i] = nk; t1[k] = -ni;
  const t2: Point = [0, 0, 0]; t2[j] = nk; t2[k] = -nj;
  let rBox = 0;
  for (let mask = 0; mask < 8; mask++) {
    const cx = mask & 1 ? box.max[0] : box.min[0];
    const cy = mask & 2 ? box.max[1] : box.min[1];
    const cz = mask & 4 ? box.max[2] : box.min[2];
    const dist = Math.hypot(cx - o[0], cy - o[1], cz - o[2]);
    if (dist > rBox) rBox = dist;
  }
  rBox += 2;
  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  const s = Math.pow(2, Math.ceil(Math.log2((4 * rBox) / (0.35 * Math.abs(nk)))));
  const sn = Math.pow(2, Math.ceil(Math.log2((4 * rBox) / nLen)));
  const p0 = add(o, add(scale(t1, -s), scale(t2, -s)));
  const pA = add(o, add(scale(t1, 2 * s), scale(t2, -s)));
  const pB = add(o, add(scale(t1, -s), scale(t2, 2 * s)));
  // (pA - p0) × (pB - p0) = 9 s² · nk · normal; ensure (p0, p1, p2) is CCW about +normal.
  const p1 = nk > 0 ? pA : pB, p2 = nk > 0 ? pB : pA;
  const apex = add(o, scale(normal, below ? -sn : sn));
  const positions = [...p0, ...p1, ...p2, ...apex];
  if (!positions.every(Number.isFinite)) {
    const n = unit(normal), d = level / nLen;
    const oFallback = sub(c, scale(n, dot(n, c) - d));
    const R = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) + 2;
    const x = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), y = cross(n, x);
    return obliqueHalf(oFallback, n, x, y, R, below, at, capName);
  }
  const indices = below ? [0, 1, 2, 1, 0, 3, 2, 1, 3, 0, 2, 3] : [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
  const tool = brepFromTriangles(positions, indices, { id: `${at}_cut`, maximumTriangles: 4 });
  const base = `${at}_cut.facet0`, cap = capName ?? `${at}.cut.${below ? 'top' : 'bottom'}`;
  return { kind: 'brep', brep: transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, name => name.split('|').map(q => q === base ? cap : q.replace(`${at}_cut.facet`, `${at}.cut.side`)).join('|')) };
}

/** F2: a body with mesh faces and an exact body, `op`; refusals typed. */
export function facetWith(a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string): Solid {
  const B = b.kind === 'upright' ? brepFromPrismatic(b.solid, { id: at + '_tool' }) : b.brep;
  try { return { kind: 'brep', brep: facetBoolean((a as Extract<Solid, { kind: 'brep' }>).brep, B, op, { id: at, nearTriangles: facetLimit }) }; }
  catch (cause) { if (isFacetBooleanError(cause)) throw new CadPartError(cause.code, at, cause.message); if (cause instanceof BrepError) throw new CadPartError('GEOMETRY', at, cause.message.replace(/^B-rep: /, '')); throw cause; }
}

/** A body of mesh faces only (F0): split on its own triangles (F1), any size. */
export const facetBody = (s: Solid) => s.kind === 'brep' && s.brep.faces.length > 0 && s.brep.faces.some(isFacetFace);

/**
 * A facet body's triangles as one welded mesh (its faces share their boundary points exactly), each triangle's group
 * its face, and the faces' names (without a `#k`: a face split again keeps its source's name, numbered).
 */
export function facetTriangles(brep: Brep): { positions: Float64Array; indices: Uint32Array; groups: Int32Array; names: string[] } {
  let nv = 0, nt = 0;
  for (const f of brep.faces) { const p = f.surface as FacetPatch; nv += p.positions.length / 3; nt += p.indices.length / 3; }
  const P = new Float64Array(3 * nv), I = new Uint32Array(3 * nt), G = new Int32Array(nt), names: string[] = [];
  let ov = 0, ot = 0;
  brep.faces.forEach((f, g) => {
    const p = f.surface as FacetPatch, fw = f.sense === 'forward', X = p.indices;
    P.set(p.positions, 3 * ov);
    // (Wound outward: a reversed face's triangles turned.)
    for (let k = 0; k < X.length; k += 3) { I[3 * ot + k] = X[k] + ov; I[3 * ot + k + 1] = (fw ? X[k + 1] : X[k + 2]) + ov; I[3 * ot + k + 2] = (fw ? X[k + 2] : X[k + 1]) + ov; }
    G.fill(g, ot, ot + p.indices.length / 3);
    names.push((f.name ?? f.id).replace(/#\d+$/, ''));
    ov += p.positions.length / 3; ot += p.indices.length / 3;
  });
  let size = 1; for (let k = 0; k < P.length; k++) size = Math.max(size, Math.abs(P[k]));
  const { P: welded, remap } = weldVertices(P, nv, 1e-9 * size);
  for (let k = 0; k < I.length; k++) I[k] = remap[I[k]];
  return { positions: welded, indices: I, groups: G, names };
}

/** F1 (R4, D50): a facet body cut by n·p = d, below then above, each closed by an exact planar cap. */
export function splitFacets(s: Solid, n: Point, d: number, at: string): Solid[] {
  let r: FacetSplitResult;
  const brep = (s as Extract<Solid, { kind: 'brep' }>).brep;
  try { r = brep.faces.every(isFacetFace) ? splitFacetBrep(brep, { normal: n, offset: d, at }) : { ...splitMixedBrep(brep, n, d, at), loops: [] }; }
  catch (cause) { if (cause instanceof BrepError || isFacetBooleanError(cause)) throw new CadPartError('GEOMETRY', at, cause.message.replace(/^B-rep: /, '')); throw cause; }
  if (!r.below || !r.above) throw new CadPartError('SELECTION', at, 'the split plane does not cross the target');
  return [{ kind: 'brep', brep: r.below }, { kind: 'brep', brep: r.above }];
}

/** Upright Booleans stay upright; otherwise both bodies must be planar for the exact polyhedral Boolean. */
export function booleanImpl(a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number): Solid {
  if (profiling) profiling.booleans++;
  if (empty(b)) return op === 'intersection' ? b : a;
  if (empty(a)) return op === 'union' ? b : a;
  if (a.kind === 'upright' && b.kind === 'upright') {
    // (Lumps that touch along an edge or at a point stay separate bodies, as lumps apart are: D204.)
    const solid = booleanPrismatic(a.solid, b.solid, op);
    const segCount = (p: PrismaticSolid) => p.slabs.reduce((n, sl) => n + sl.regions.reduce((m, r) => m + r.outer.length + r.holes.reduce((k, h) => k + h.length, 0), 0), 0);
    // Validate single-body multi-slab or curved upright results so binary64 rounding pinches / self-touching tangent
    // holes fall through to the exact 3D analytic Boolean instead of returning a corrupt B-rep (preserving D204
    // multi-body touching lumps and skipping >128-seg biarcs).
    const hasNonCrescentPinch = !isFastDisjointDifferenceSolid(solid) && hasNonCrescentPinchRegion(solid);
    if (hasNonCrescentPinch || ((solid.slabs.length > 1 || !lineOnly(solid)) && segCount(solid) <= 128 && !isFastDisjointDifferenceSolid(solid))) {
      let strictValid = false;
      try {
        const probe = brepFromPrismatic(solid, { id: at });
        strictValid = probe.bodies.length > 1 || checkBrep(probe, { strict: true }).valid;
      } catch (probeErr) {
        if (probeErr instanceof BrepError && /touches itself along the vertical line/.test(probeErr.message)) {
          return { kind: 'upright', solid };
        }
        strictValid = false;
      }
      if (strictValid) return { kind: 'upright', solid };
      try {
        return {
          kind: 'brep',
          brep: booleanAnalytic(
            brepFromPrismatic(a.solid, { id: at + '_a' }),
            brepFromPrismatic(b.solid, { id: at + '_b' }),
            op,
            { id: at, ...(edgeFitTolerance === undefined ? {} : { edgeFitTolerance }) },
          ),
        };
      } catch (cause) {
        if (cause instanceof BrepError && /not supported yet/.test(cause.message)) {
          throw new CadPartError('CAPABILITY', at, cause.message.replace(/^B-rep: (analytic Boolean: )?/, ''));
        }
        throw cause;
      }
    }
    return { kind: 'upright', solid };
  }
  // F2 (R6, D52): a mesh body with an exact one — the mesh near the tool through the exact Boolean, any size; union
  // and intersection either way round. (Mesh with mesh, F3, still through F0's planar path, D3.)
  const meshy = (s: Solid) => s.kind === 'brep' && s.brep.faces.some(isFacetFace);
  if (meshy(a) && !meshy(b)) return facetWith(a, b, op, at);
  if (meshy(b) && !meshy(a) && op !== 'difference') return facetWith(b, a, op, at);
  // (F0: a facet body, small enough, goes through the planar path; else refused, see FACET_EXPLODE_TRIANGLES.)
  if (a.kind === 'brep' && a.brep.faces.some(isFacetFace)) a = { kind: 'brep', brep: explodeFacets(a.brep, at, 'Booleans') };
  if (b.kind === 'brep' && b.brep.faces.some(isFacetFace)) b = { kind: 'brep', brep: explodeFacets(b.brep, at, 'Booleans') };
  const A = a.kind === 'upright' ? (lineOnly(a.solid) ? brepFromPrismatic(a.solid, { id: at + '_a' }) : null) : a.brep;
  const B = b.kind === 'upright' ? (lineOnly(b.solid) ? brepFromPrismatic(b.solid, { id: at + '_b' }) : null) : b.brep;
  if (A && B && planarBrep(A) && planarBrep(B)) return { kind: 'brep', brep: planarBoolean(A, B, op, at) };
  // Planes and cylinders of any axis.
  const toBrep = (s: Solid) => s.kind === 'upright' ? brepFromPrismatic(s.solid, { id: at + '_in' }) : s.brep;
  try { return { kind: 'brep', brep: booleanAnalytic(toBrep(a), toBrep(b), op, { id: at, ...(edgeFitTolerance === undefined ? {} : { edgeFitTolerance: edgeFitTolerance }) }) }; }
  catch (cause) {
    if (cause instanceof BrepError && /not supported yet/.test(cause.message)) throw new CadPartError('CAPABILITY', at, cause.message.replace(/^B-rep: (analytic Boolean: )?/, ''));
    throw cause;
  }
}

export type BooleanFn = typeof booleanImpl;
let booleanDispatcher: BooleanFn = booleanImpl;
/** Registers part-model.ts's `boolean` entry point so coverage traps observing `/part-model.js` still see every call. */
export function setBooleanDispatcher(fn: BooleanFn): void { booleanDispatcher = fn; }
export function boolean(a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number): Solid {
  return booleanDispatcher(a, b, op, at, edgeFitTolerance);
}

/**
 * Two bodies of planes only: the exact rational polyhedral Boolean, falling back to the analytic Boolean when
 * oblique planes fail exact coplanarity within binary64 (either throwing or emitting a zero-width sliver).
 */
export function planarBoolean(a: Brep, b: Brep, op: 'union' | 'difference' | 'intersection', at: string): Brep {
  if (profiling) profiling.planarBooleans++;
  let polyCause: unknown = null;
  try {
    const poly = booleanPolyhedra(a, b, op, { id: at });
    if (poly.faces.length === 0 || checkBrep(poly, { strict: true }).valid) return poly;
  } catch (cause) {
    if (!(cause instanceof BrepError && (cause.reason === 'NOT_PLANAR_WITHIN_FLOAT' || cause.code === 'TOPOLOGY' || /is not planar/.test(cause.message)))) throw cause;
    polyCause = cause;
  }
  try {
    const analytic = booleanAnalytic(a, b, op, { id: at });
    if (analytic.faces.length === 0 || checkBrep(analytic, { strict: true }).valid) return analytic;
  } catch (analyticCause) {
    if (polyCause) throw polyCause;
    throw analyticCause;
  }
  if (polyCause) throw polyCause;
  return booleanAnalytic(a, b, op, { id: at });
}

/** Copies united in a balanced tree. */
export function unionAll(list: Solid[], at: string): Solid {
  let level = list;
  while (level.length > 1) { const next: Solid[] = []; for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? boolean(level[i], level[i + 1], 'union', at) : level[i]); level = next; }
  return level[0];
}

export const volumeOfSolid = (s: Solid) => s.kind === 'upright' ? prismaticVolume(s.solid) : s.brep.bodies.length ? brepMassProperties(s.brep, 1, { segmentsPerQuarter: 8, quadratureSegments: 0 }).volume : 0;

function isSimilarityMatrix3(m: BrepAffine['matrix']): boolean {
  const s0 = m[0] * m[0] + m[3] * m[3] + m[6] * m[6];
  const s1 = m[1] * m[1] + m[4] * m[4] + m[7] * m[7];
  const s2 = m[2] * m[2] + m[5] * m[5] + m[8] * m[8];
  const k2 = (s0 + s1 + s2) / 3;
  if (!(k2 > 0)) return false;
  const tol = 1e-7 * k2;
  if (Math.abs(s0 - k2) > tol || Math.abs(s1 - k2) > tol || Math.abs(s2 - k2) > tol) return false;
  const d01 = m[0] * m[1] + m[3] * m[4] + m[6] * m[7];
  const d02 = m[0] * m[2] + m[3] * m[5] + m[6] * m[8];
  const d12 = m[1] * m[2] + m[4] * m[5] + m[7] * m[8];
  return Math.abs(d01) <= tol && Math.abs(d02) <= tol && Math.abs(d12) <= tol;
}

export function affine(s: Solid, m: BrepAffine['matrix'], o: readonly number[], rename?: ((n: string) => string) | string): Solid {
  // Upright solids stay upright when XY maps by a similarity and Z only scales and shifts.
  const xy0 = m[0] * m[0] + m[3] * m[3];
  const xy1 = m[1] * m[1] + m[4] * m[4];
  const xySim = Math.abs(xy0 - xy1) <= 1e-9 * Math.max(1, xy0, xy1)
    && Math.abs(m[0] * m[1] + m[3] * m[4]) <= 1e-9 * Math.max(1, xy0, xy1);
  if (s.kind === 'upright' && m[2] === 0 && m[5] === 0 && m[6] === 0 && m[7] === 0 && xySim)
    return { kind: 'upright', solid: transformPrismatic(s.solid, { matrix: [m[0], m[1], m[3], m[4]], offset: [o[0], o[1]], zScale: m[8], zOffset: o[2], ...(rename ? { retag: rename } : {}) }) };
  const brep = s.kind === 'upright' ? brepFromPrismatic(s.solid) : s.brep;
  return { kind: 'brep', brep: transformBrep(brep, { matrix: m, offset: [o[0], o[1], o[2]] }, rename) };
}

/**
 * Parts moved by x ↦ m·x + o (m a rotation or reflection times a uniform scale): each remembers what it
 * was moved from, and its mass moves with it (exact when the original's was). Non-uniform affine maps
 * (e.g. non-uniform XYZ scale) drop the similarity-only mass shortcut so B-rep mass properties are exact.
 */
export function moveAll(parts: readonly Part[], m: BrepAffine['matrix'], o: Point, preserveNativeSI = false): Result {
  const similarity = isSimilarityMatrix3(m);
  return { kind: 'solid', parts: parts.map((p): Part => {
    const solid = affine(p.solid, m, o);
    if (!similarity) return { solid };
    const exact = p.mass ?? (p.solid.kind === 'upright' ? ((s: PrismaticSolid) => (d: number) => prismaticMassProperties(s, d))(p.solid.solid) : undefined);
    return { solid, moved: { from: p, m, o }, ...(exact ? { mass: (d: number) => movedMass(exact(d), m, o, preserveNativeSI) } : {}) };
  }) };
}

export function movedMass(p: MassProperties, m: BrepAffine['matrix'], o: Point, preserveNativeSI = false): MassProperties {
  const k = Math.cbrt(Math.abs(m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]))), R = m.map(x => x / k);
  const c = p.centroid, I = p.inertia, k5 = k ** 5;
  const RIRt = [0, 1, 2].map(i => [0, 1, 2].map(j => { let sum = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) sum += R[3 * i + a] * I[a][b] * R[3 * j + b]; return sum * k5; })) as [[number, number, number], [number, number, number], [number, number, number]];
  // Only the translate feature may retain an existing integral basis: central moments do not
  // change under translation. Identity rotations/scales and unsupported bases stay unsupported.
  const keepSI = preserveNativeSI && m.every((x, i) => x === (i === 0 || i === 4 || i === 8 ? 1 : 0)) && p.siInertia?.ok === true;
  return {
    volume: p.volume * k ** 3, mass: p.mass * k ** 3, method: p.method, inertia: RIRt,
    centroid: [0, 1, 2].map(i => m[3 * i] * c[0] + m[3 * i + 1] * c[1] + m[3 * i + 2] * c[2] + o[i]) as Point,
    siInertia: keepSI ? p.siInertia : unsupportedSIInertia('transformed'),
  };
}

export function rotation(axis: CadPartAxis, deg: number, pivot: Point): { m: BrepAffine['matrix']; o: Point } {
  let m: BrepAffine['matrix'];
  // Quarter turns exactly; any other angle by its sine and cosine.
  if (Math.round(deg / 90) * 90 === deg) m = quarterTurn(axis, deg);
  else {
    const r = deg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
    m = axis === 'z' ? [c, -sn, 0, sn, c, 0, 0, 0, 1] : axis === 'x' ? [1, 0, 0, 0, c, -sn, 0, sn, c] : [c, 0, sn, 0, 1, 0, -sn, 0, c];
  }
  const mp = [m[0] * pivot[0] + m[1] * pivot[1] + m[2] * pivot[2], m[3] * pivot[0] + m[4] * pivot[1] + m[5] * pivot[2], m[6] * pivot[0] + m[7] * pivot[1] + m[8] * pivot[2]];
  return { m, o: [pivot[0] - mp[0], pivot[1] - mp[1], pivot[2] - mp[2]] };
}

export function rotationAboutVector(rawAxis: Point, deg: number, pivot: Point): { m: BrepAffine['matrix']; o: Point } {
  const len = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
  const ux = rawAxis[0] / len, uy = rawAxis[1] / len, uz = rawAxis[2] / len;
  for (let i = 0; i < 3; i++) {
    const comp = i === 0 ? ux : i === 1 ? uy : uz;
    if (Math.abs(Math.abs(comp) - 1) <= 1e-12) {
      const axis = (['x', 'y', 'z'] as const)[i];
      return rotation(axis, comp >= 0 ? deg : -deg, pivot);
    }
  }
  const r = deg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r), t = 1 - c;
  const m: BrepAffine['matrix'] = [
    t * ux * ux + c, t * ux * uy - sn * uz, t * ux * uz + sn * uy,
    t * uy * ux + sn * uz, t * uy * uy + c, t * uy * uz - sn * ux,
    t * uz * ux - sn * uy, t * uz * uy + sn * ux, t * uz * uz + c,
  ];
  const mp = [
    m[0] * pivot[0] + m[1] * pivot[1] + m[2] * pivot[2],
    m[3] * pivot[0] + m[4] * pivot[1] + m[5] * pivot[2],
    m[6] * pivot[0] + m[7] * pivot[1] + m[8] * pivot[2],
  ];
  return { m, o: [pivot[0] - mp[0], pivot[1] - mp[1], pivot[2] - mp[2]] };
}

export function rotate(s: Solid, axis: CadPartAxis, deg: number, pivot: Point, rename?: (n: string) => string): Solid {
  const { m, o } = rotation(axis, deg, pivot);
  return affine(s, m, o, rename);
}

/**
 * A profile swept along straight runs (extrusions) and bends (revolutions about an axis in the profile's
 * plane, a radius to its side), each placed where the last one ended; the pieces meet in whole
 * cross-sections and are joined.
 */
export function sweepBrep(profile: readonly ProfileSegmentInput[], steps: readonly SweepStep[], at: string, fail: (code: CadPartErrorCode, detail: string) => never, through?: XY, sideTags?: readonly string[], holes?: readonly (readonly ProfileSegmentInput[])[], holeTags?: readonly (readonly string[])[]): { brep: Brep; mass: (density: number) => MassProperties } {
  if (profiling) profiling.sweeps++;
  // The path runs through the profile's centroid (or a given point): the profile is moved there, the body back.
  const outerLoop = buildProfileLoop(profile, { maximumSegments: 1024 });
  const holeList = holes?.length ? holes : undefined;
  const centre = through ?? outerLoop.centroid;
  if (holeList) {
    if (holeTags && holeTags.length !== holeList.length) fail('INPUT', 'sweep: holeTags must have one list per hole');
    if ((sideTags && !holeTags) || (holeTags && !sideTags)) fail('INPUT', 'sweep: sideTags and holeTags must be paired when holes are tagged');
    const holeLoops = holeList.map(h => buildProfileLoop(h, { maximumSegments: 1024 }));
    const { regions } = classifyNestedProfileLoops(outerLoop, holeLoops, 'sweep');
    if (regions.length > 1) {
      const built = regions.map((reg, rIdx) => {
        const regOuter = reg.outerIndex === 0 ? profile : holeList[reg.outerIndex - 1];
        const regHoles = reg.holeIndices.length ? reg.holeIndices.map(idx => holeList[idx - 1]) : undefined;
        const regSideTags = sideTags
          ? (reg.outerIndex === 0 ? sideTags : holeTags![reg.outerIndex - 1])
          : undefined;
        const regHoleTags = holeTags && reg.holeIndices.length
          ? reg.holeIndices.map(idx => holeTags[idx - 1])
          : undefined;
        return sweepBrep(
          regOuter,
          steps,
          rIdx === 0 ? at : `${at}_island${rIdx}`,
          fail,
          centre,
          regSideTags,
          regHoles,
          regHoleTags,
        );
      });
      const idAxes: [Point, Point, Point] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const zeroOffset: Point = [0, 0, 0];
      return {
        brep: mergeBreps(built.map(item => item.brep), { family: 'sweep', id: at }),
        mass: d => combineMassProperties(built.map(item => ({ props: item.mass(d), axes: idAxes, offset: zeroOffset }))),
      };
    }
  }
  const shiftSegments = (segments: readonly ProfileSegmentInput[]): ProfileSegmentInput[] => segments.map(g => {
    if (g.kind === 'line') return { kind: 'line', start: [g.start[0] - centre[0], g.start[1] - centre[1]] };
    if (g.kind === 'arc') return { ...g, start: [g.start[0] - centre[0], g.start[1] - centre[1]], center: [g.center[0] - centre[0], g.center[1] - centre[1]] };
    return {
      ...g,
      start: [g.start[0] - centre[0], g.start[1] - centre[1]],
      controlPoints: g.controlPoints.map(p => [p[0] - centre[0], p[1] - centre[1]] as XY),
    };
  });
  const outer = shiftSegments(profile);
  const shiftedHoles = holeList?.map(shiftSegments);
  let o: Point = [centre[0], centre[1], 0], x: Point = [1, 0, 0], y: Point = [0, 1, 0], z: Point = [0, 0, 1];
  // (Ids are identifiers; the pieces' faces are named `${at}.s${k}.…`, normalizing untagged bend bores `_hole` -> `.hole`.)
  const place = (b: Brep, k: number): Brep => transformBrep(b, { matrix: [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]], offset: [o[0], o[1], o[2]] }, n => n.split(`${at}_s${k}_hole`).join(`${at}.s${k}.hole`).split(`${at}_s${k}`).join(`${at}.s${k}`));
  const rot = (v: Point, d: Point, t: number): Point => add(add(scale(v, Math.cos(t)), scale(cross(d, v), Math.sin(t))), scale(d, dot(d, v) * (1 - Math.cos(t))));
  // Each piece's mass in its own frame; these add only when the pieces are glued without overlap.
  const pieces: Brep[] = [], masses: { local: (density: number) => MassProperties; axes: [Point, Point, Point]; offset: Point }[] = [];
  steps.forEach((st, k) => {
    const tag = `${at}_s${k}`;
    if (st.kind === 'straight') {
      const prism = prismaticFromProfile({
        outer,
        ...(shiftedHoles ? { holes: shiftedHoles } : {}),
        height: st.length,
        tag,
        ...(sideTags ? { sideTags: { outer: sideTags, ...(holeTags ? { holes: holeTags } : {}) } } : {}),
      });
      masses.push({ local: d => prismaticMassProperties(prism, d), axes: [x, y, z], offset: o });
      pieces.push(place(brepFromPrismatic(prism, { id: tag }), k));
      o = add(o, scale(z, st.length));
      return;
    }
    // The bend axis lies in the profile's plane, `radius` towards the side, square to that side.
    const side = st.toward, sx = side === 'x' ? 1 : side === '-x' ? -1 : 0, sy = side === 'y' ? 1 : side === '-y' ? -1 : 0;
    const origin: XY = [sx * st.radius, sy * st.radius], direction: XY = sx ? [0, 1] : [1, 0];
    let turned: Brep;
    const revInput = { id: tag, profile: outer, ...(shiftedHoles ? { holes: shiftedHoles } : {}), axis: { origin, direction }, angle: st.angle, ...(sideTags ? { sideTags } : {}), ...(holeTags ? { holeTags } : {}) };
    try { turned = revolveProfile(revInput); }
    catch (cause) { if (cause instanceof BrepError && /axis/.test(cause.message)) fail('PARAMETER', `bend ${k}: the profile crosses or touches the bend's axis between vertices (increase the radius towards ${side}; contact at profile vertices may be supported)`); throw cause; }
    pieces.push(place(turned!, k));
    masses.push({ local: d => revolveMassProperties(revInput, d), axes: [x, y, z], offset: o });
    // The frame turns about the axis by the bend's angle (z towards the side).
    const sideDir = sx ? scale(x, sx) : scale(y, sy), d = unit(cross(z, sideDir)), A = add(o, scale(sideDir, st.radius)), t = st.angle * Math.PI / 180;
    o = add(A, rot(sub(o, A), d, t)); x = rot(x, d, t); y = rot(y, d, t); z = rot(z, d, t);
  });
  // Consecutive pieces meet in a cross-section, each on its side of its plane: they are glued there,
  // exactly, unless pieces further apart may touch (then they are united by a Boolean).
  const box = (b: Brep) => { const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity]; for (const f of b.faces) for (const row of nurbsOf(f).controlPoints) for (const p of row) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); } return { lo, hi }; };
  const boxes = pieces.map(box), apart = (i: number, j: number) => [0, 1, 2].some(k => boxes[i].hi[k] < boxes[j].lo[k] - 1e-6 || boxes[j].hi[k] < boxes[i].lo[k] - 1e-6);
  const separate = pieces.every((_, i) => pieces.every((__, j) => j <= i + 1 || apart(i, j)));
  let body = pieces[0], additive = true;
  for (const p of pieces.slice(1)) {
    const glued = separate ? glueAtSharedFace(body, p, { family: 'sweep', id: at }) : null;
    if (!glued) additive = false;
    body = glued ?? booleanAnalytic(body, p, 'union', { id: at });
  }
  return { brep: body, mass: d => additive
    ? combineMassProperties(masses.map(m => ({ props: m.local(d), axes: m.axes, offset: m.offset })))
    : brepMassProperties(body, d) };
}
