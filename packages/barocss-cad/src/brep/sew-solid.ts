// Open surfaces sewn into one closed solid: each surface a face bounded by its four natural edges
// (u and v at the ends of its domain; an edge that shrinks to a point is left out), corners within the
// tolerance welded, and every edge matched with exactly one other face's edge running along it. The
// faces are turned to agree along their edges and outward. The faces keep their exact surfaces; an
// edge's curve is the first of its two faces' boundary curves (the other lies on it within the
// tolerance). Surfaces trimmed inside their domain, and gaps wider than the tolerance, do not sew.
import { assertValidBrep, buildBrep, type Brep, type BrepFaceInput, type BrepLoopInput } from './brep-core.js';
import { tessellateBrep } from './brep-tessellate.js';
import { brepMassProperties } from './solid-mass.js';
import { bindSymmetricMate } from '../core/kernel-ssot-utils.js';
import { evaluateCurve, curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { extractSurfaceIsoCurve } from '../nurbs/surfaces/surface-isocurve.js';
import { splitCurveAtParameter } from '../nurbs/curves/curve-parameter-split.js';
import type { Curve, Point, Surface } from '../types.js';
import { dist } from '../core/vec3.js';
import { isFrom, kernelRefusal, type KernelDiagnostic, type KernelError } from '../core/barocss-error.js';

/** This module's refusal (R7.3a batch 2: the SewError class folded, D279): a BarocssError, `details.source` 'sew'. */
export const sewError = (message: string, diagnostic?: KernelDiagnostic) => kernelRefusal('sew', 'SEW', message, undefined, diagnostic) as KernelError & { readonly code: 'SEW' };
/** Whether something thrown is this module's refusal. */
export const isSewError = (e: unknown): e is KernelError & { readonly code: 'SEW' } => isFrom<'SEW'>(e, 'sew');

export interface SewSolidRequest {
  /** The body's id (also the faces' names' prefix). */
  readonly id?: string;
  readonly surfaces: readonly Surface[];
  /** Edges and corners within this distance (mm) are one; default 1e-3 of the largest control-hull axis span, at least 1e-6 mm. */
  readonly tolerance?: number;
  /**
   * When true, allow free outer boundary edges (unmatched edges) as long as at least one shared
   * edge is sewn, returning a connected open sheet B-Rep (`closed: false`) if unmatched edges remain
   * or a closed solid if all edges close. Default `false` (watertight solid required).
   */
  readonly allowOpenShell?: boolean;
}

export interface SewBrepsRequest {
  /** The sewn solid or open sheet body's id. */
  readonly id?: string;
  /** Two or more open sheet B-reps (preserving trim loops, inner holes, pcurves, and analytic descriptors). */
  readonly breps: readonly Brep[];
  /** Edges and corners within this distance (mm) are welded; default 1e-3 of the combined vertex span, at least 1e-6 mm. */
  readonly tolerance?: number;
  /**
   * When true, allow free outer boundary edges (unmatched edges) as long as at least one shared
   * edge is sewn across the input sheets, returning a connected open sheet B-Rep (`closed: false`)
   * if unmatched edges remain or a closed solid if all edges close. Default `false` (watertight solid required).
   */
  readonly allowOpenShell?: boolean;
}


/** One boundary side of a face, as its loop runs (reversed: against its curve): from corner `from` to corner `to`. */
interface Side { face: number; curve: Curve; at: (t: number) => Point; reversed: boolean; t0: number; t1: number; from: number; to: number }

/** The side's point a share f (0 … 1) of the way as it runs. */
function sideAt(b: Side, f: number): Point {
  const raw = b.reversed ? b.t1 - (b.t1 - b.t0) * f : b.t0 + (b.t1 - b.t0) * f;
  return b.at(Math.min(b.t1, Math.max(b.t0, raw)));
}
/** Only unit-weight bilinear natural patches have the supported represented straight-line corners. */
function naturalLinearCorners(surface: Surface): boolean {
  return surface.degreeU === 1 && surface.degreeV === 1 && surface.controlPoints.length === 2
    && surface.controlPoints.every(row => row.length === 2)
    && surface.weights.length === 2 && surface.weights.every(row => row.length === 2 && row.every(weight => weight === 1));
}

/** Welded corners and a hash of them. Only the narrow natural-line profile gets a roundoff guard. */
interface Corners { points: Point[]; cells: Map<string, number[]>; tol: number; guardLinearGap: boolean; cellSize: number }
/** The welded corner within tol of p, the first added when several are (added when there is none). */
function weld(corners: Corners, p: Point): number {
  const { points, cells, tol, guardLinearGap, cellSize } = corners;
  const cx = Math.floor(p[0] / cellSize), cy = Math.floor(p[1] / cellSize), cz = Math.floor(p[2] / cellSize);
  let found = -1, uncertain: { gap: number; lower: number; upper: number } | undefined;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
    const list = cells.get(`${cx + i},${cy + j},${cz + k}`); if (!list) continue;
    for (const c of list) {
      const q = points[c];
      if (guardLinearGap && p[0] === q[0] && p[1] === q[1] && p[2] === q[2]) return c;
      const gap = dist(p, q);
      if (!guardLinearGap) {
        if ((found < 0 || c < found) && gap <= tol) found = c;
        continue;
      }
      // One rounding per subtraction, then the binary64 norm and comparisons. Use a local
      // relative guard, not a second modelling tolerance or an exact-distance certificate.
      const margin = 8 * Number.EPSILON * gap + 4 * Number.MIN_VALUE;
      const lower = Math.max(0, gap - margin), upper = gap + margin;
      if (upper < tol) {
        if (found < 0 || c < found) found = c;
      } else if (lower <= tol) {
        uncertain ??= { gap, lower, upper };
      }
    }
  }
  if (uncertain !== undefined) {
    throw sewError('the natural-line corner gap is numerically indeterminate at the sew tolerance', {
      diagnosticCode: 'SEW_INDETERMINATE_CORNER',
      measured: uncertain.gap,
      limit: tol,
      unit: 'mm',
      location: p,
      recoveryHint: 'Check the authored gap. Use coincident corners for an exact join, or choose a tolerance that explicitly resolves the gap.',
      context: { classification: 'indeterminate', boundary: 'natural-linear-corner', gapLowerMM: uncertain.lower, gapUpperMM: uncertain.upper },
    });
  }
  if (found >= 0) return found;
  const key = `${cx},${cy},${cz}`, list = cells.get(key);
  if (list) list.push(points.length); else cells.set(key, [points.length]);
  points.push(p); return points.length - 1;
}
/** Where along side b (0 … 1, as it runs) its nearest point to p lies, and how far. */
function nearest(b: Side, p: Point): [number, number] {
  let best = 0, gap = Infinity;
  for (let i = 0; i <= 32; i++) { const g = dist(sideAt(b, i / 32), p); if (g < gap) { gap = g; best = i / 32; } }
  let lo = Math.max(0, best - 1 / 32), hi = Math.min(1, best + 1 / 32);
  for (let i = 0; i < 40; i++) { const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3; if (dist(sideAt(b, m1), p) < dist(sideAt(b, m2), p)) hi = m2; else lo = m1; }
  const f = (lo + hi) / 2; return [f, dist(sideAt(b, f), p)];
}
const SHARES = [0.2, 0.4, 0.6, 0.8];
/** Side a's points at SHARES, each found along b: [where on b, how far]. */
function along(a: Side, b: Side): [number, number][] {
  const out: [number, number][] = [];
  for (const f of SHARES) out.push(nearest(b, sideAt(a, f)));
  return out;
}
const farther = (fit: readonly [number, number][], tol: number) => { for (const [, g] of fit) if (g > tol) return true; return false; };
/** The enclosed volume of a surface's 12 × 12 sample triangles (divergence theorem, ∂u × ∂v outward). */
function sampledVolume(s: Surface): number {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(s), n = 12, P: Point[][] = [], at = surfaceEvaluator(s);
  for (let i = 0; i <= n; i++) { const row: Point[] = []; for (let j = 0; j <= n; j++) row.push(at(u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * j / n)); P.push(row); }
  let v = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) v += tetra(P[i][j], P[i + 1][j], P[i + 1][j + 1]) + tetra(P[i][j], P[i + 1][j + 1], P[i][j + 1]);
  return v;
}
const tetra = (a: Point, b: Point, c: Point) => (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
/**
 * Whether side i runs as its edge's curve does: the pair's first side unless it is reversed; its mate
 * when they run the same way and the first is not reversed, or the other way and it is.
 */
function runsForward(sides: readonly Side[], mate: Int32Array, same: Uint8Array, i: number): boolean {
  if (mate[i] < 0) return !sides[i].reversed;
  const first = Math.min(i, mate[i]);
  return i === first ? !sides[i].reversed : (same[i] === 1) === !sides[first].reversed;
}

/** Use the control hull's dimensions, not its position, for the default linear weld budget. */
function sewDefaultTolerance(surfaces: readonly Surface[]): number {
  const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
  for (const s of surfaces) for (const row of s.controlPoints) for (const p of row) for (let i = 0; i < 3; i++) {
    lo[i] = Math.min(lo[i], p[i]);
    hi[i] = Math.max(hi[i], p[i]);
  }
  return Math.max(1e-6, Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-3);
}

function pairSides(
  sides: readonly Side[],
  tol: number,
  surfaceIndexOf: (sideIndex: number) => number,
  allowOpenShell = false,
): { mate: Int32Array; same: Uint8Array; maxGap: Float64Array; openCount: number; matchedPairs: number } {
  const mate = new Int32Array(sides.length).fill(-1);
  const same = new Uint8Array(sides.length);
  const maxGap = new Float64Array(sides.length);
  let matchedPairs = 0;
  const byCorners = new Map<string, number[]>();
  for (let i = 0; i < sides.length; i++) {
    const key = `${Math.min(sides[i].from, sides[i].to)}-${Math.max(sides[i].from, sides[i].to)}`;
    const list = byCorners.get(key);
    if (list) list.push(i); else byCorners.set(key, [i]);
  }
  for (let i = 0; i < sides.length; i++) {
    if (mate[i] >= 0) continue;
    const a = sides[i];
    for (const j of byCorners.get(`${Math.min(a.from, a.to)}-${Math.max(a.from, a.to)}`)!) {
      if (j <= i) continue;
      const b = sides[j];
      const fitA = along(a, b);
      if (farther(fitA, tol)) continue;
      const fitB = along(b, a);
      if (farther(fitB, tol)) continue;
      bindSymmetricMate(mate, i, j, (slot, existing, attempted) => {
        throw sewError(
          `more than two surfaces meet along one edge (surfaces ${surfaceIndexOf(slot)}, ${surfaceIndexOf(existing)} and ${surfaceIndexOf(attempted)})`,
        );
      });
      matchedPairs++;
      same[i] = same[j] = fitA[0][0] < fitA[3][0] ? 1 : 0;
      let g = 0;
      for (const [, d] of fitA) if (d > g) g = d;
      for (const [, d] of fitB) if (d > g) g = d;
      maxGap[i] = maxGap[j] = g;
    }
  }
  const openFaces = new Set<number>();
  let open = 0;
  for (let i = 0; i < sides.length; i++) {
    if (mate[i] < 0) { open++; openFaces.add(surfaceIndexOf(i)); }
  }
  if ((!allowOpenShell && open > 0) || (allowOpenShell && matchedPairs === 0 && open > 0)) {
    const surfaceIndices = [...openFaces].sort((x, y) => x - y);
    throw sewError(`the surfaces do not close: ${open} edge${open === 1 ? '' : 's'} meet no other surface (surface${openFaces.size === 1 ? '' : 's'} ${surfaceIndices.join(', ')})`, {
      diagnosticCode: 'SEW_UNMATCHED_EDGES',
      entityIds: surfaceIndices.map(index => `surface:${index}`),
      measured: open,
      limit: 0,
      unit: 'count',
      recoveryHint: 'Check the gap between the unmatched surfaces and adjust the sew tolerance.',
      context: { unmatchedEdgeCount: open, matchedPairs, surfaceIndices, toleranceMM: tol, allowOpenShell },
    });
  }
  return { mate, same, maxGap, openCount: open, matchedPairs };
}

function orientShellComponents(faceCount: number, adj: readonly (readonly [number, number])[]): { flip: Int8Array; components: number[][] } {
  const byFace: [number, number][][] = Array.from({ length: faceCount }, () => []);
  for (let k = 0; k < adj.length; k++) {
    // adj entries are packed as [fA, (fB << 1) | rel]
    const fA = adj[k][0], fB = adj[k][1] >> 1, rel = adj[k][1] & 1;
    if (fA === fB) continue;
    byFace[fA].push([fB, rel]);
    byFace[fB].push([fA, rel]);
  }
  const flip = new Int8Array(faceCount).fill(-1);
  const components: number[][] = [];
  for (let start = 0; start < faceCount; start++) {
    if (flip[start] >= 0) continue;
    flip[start] = 0;
    const queue = [start];
    for (let q = 0; q < queue.length; q++) {
      const f = queue[q];
      for (const [g, rel] of byFace[f]) {
        const want = flip[f] ^ rel;
        if (flip[g] < 0) { flip[g] = want; queue.push(g); }
        else if (flip[g] !== want) throw sewError('the surfaces cannot all face one way (the shell has one side, like a Möbius strip)');
      }
    }
    components.push(queue);
  }
  return { flip, components };
}

function orientShell(faceCount: number, adj: readonly (readonly [number, number])[]): Int8Array {
  const { flip, components } = orientShellComponents(faceCount, adj);
  if (components.length > 1) throw sewError('the surfaces are not all joined into one shell');
  return flip;
}

function pointInsideClosedBrep(outer: Brep, pt: Point): boolean {
  const mesh = tessellateBrep(outer);
  const pos = mesh.positions;
  const idx = mesh.indices;
  const dx = 0.371390676, dy = 0.557086015, dz = 0.742781353;
  const hits: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const v0x = pos[a], v0y = pos[a + 1], v0z = pos[a + 2];
    const e1x = pos[b] - v0x, e1y = pos[b + 1] - v0y, e1z = pos[b + 2] - v0z;
    const e2x = pos[c] - v0x, e2y = pos[c + 1] - v0y, e2z = pos[c + 2] - v0z;
    const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-14) continue;
    const inv = 1 / det;
    const sx = pt[0] - v0x, sy = pt[1] - v0y, sz = pt[2] - v0z;
    const u = inv * (sx * hx + sy * hy + sz * hz);
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = inv * (dx * qx + dy * qy + dz * qz);
    if (v < 0 || u + v > 1) continue;
    const t = inv * (e2x * qx + e2y * qy + e2z * qz);
    if (t > 1e-9) hits.push(t);
  }
  hits.sort((a, b) => a - b);
  let count = 0;
  for (let i = 0; i < hits.length; i++) if (i === 0 || hits[i] - hits[i - 1] > 1e-7) count++;
  return (count & 1) === 1;
}

export function sewSolid(req: SewSolidRequest): Brep {
  const id = (req.id ?? 'sew').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^(?=[^A-Za-z_])/, '_'), surfaces = req.surfaces;
  if (surfaces.length < 2) throw sewError('sewing needs two or more surfaces');
  const tol = req.tolerance ?? sewDefaultTolerance(surfaces);
  if (!Number.isFinite(tol) || tol <= 0) throw sewError('the tolerance must be a finite positive distance in mm');
  // Corners welded within the tolerance; each face's loop a → b → c → d over (u0, v0) (u1, v0) (u1, v1)
  // (u0, v1): counter-clockwise about ∂u × ∂v.
  // Half-cell reach leaves room to inspect gaps just above the requested tolerance as well.
  // The cells choose candidates only; they do not change the permitted weld distance.
  const guardLinearGap = Number.isFinite(2 * tol) && surfaces.every(naturalLinearCorners);
  const corners: Corners = { points: [], cells: new Map(), tol, guardLinearGap, cellSize: guardLinearGap ? 2 * tol : tol };
  let maxObservedGap = 0;
  const weldTrack = (p: Point): number => {
    const c = weld(corners, p);
    const g = dist(p, corners.points[c]);
    if (g > maxObservedGap) maxObservedGap = g;
    return c;
  };
  const sides: Side[] = [], loops: number[][] = [];
  for (let k = 0; k < surfaces.length; k++) {
    const s: Surface = { ...surfaces[k], id: `${id}_s${k}` }, { u: [u0, u1], v: [v0, v1] } = surfaceDomain(s);
    const around: [Curve, boolean][] = [[isoCurve(s, 'v', v0, `${id}_c${k}_0`), false], [isoCurve(s, 'u', u1, `${id}_c${k}_1`), false], [isoCurve(s, 'v', v1, `${id}_c${k}_2`), true], [isoCurve(s, 'u', u0, `${id}_c${k}_3`), true]];
    const loop: number[] = [];
    for (const [curve, reversed] of around) {
      // (A side that shrinks to a point — a surface's pole — is no edge.)
      if (collapsed(curve.controlPoints, tol)) continue;
      const [t0, t1] = curveDomain(curve), side: Side = { face: k, curve, at: curveEvaluator(curve), reversed, t0, t1, from: 0, to: 0 };
      side.from = weldTrack(sideAt(side, 0)); side.to = weldTrack(sideAt(side, 1));
      sides.push(side); loop.push(sides.length - 1);
    }
    if (loop.length < 2) throw sewError(`surface ${k + 1} has no area`);
    loops.push(loop);
  }
  const allowOpenShell = req.allowOpenShell === true;
  const { mate, same, maxGap, openCount } = pairSides(sides, tol, i => sides[i].face + 1, allowOpenShell);
  const adj: [number, number][] = [];
  for (let i = 0; i < sides.length; i++) {
    if (mate[i] >= 0 && i < mate[i]) adj.push([sides[i].face, (sides[mate[i]].face << 1) | same[i]]);
  }
  const flip = orientShell(surfaces.length, adj);
  const isOpenSheet = openCount > 0;
  if (!isOpenSheet) {
    // Outward: the enclosed volume (divergence theorem over each face's sampled triangles) positive.
    let volume = 0;
    for (let k = 0; k < surfaces.length; k++) { const v = sampledVolume(surfaces[k]); volume += flip[k] ? -v : v; }
    if (!(Math.abs(volume) > tol * tol * tol)) throw sewError('the sewn shell encloses no volume');
    if (volume < 0) for (let k = 0; k < flip.length; k++) flip[k] ^= 1;
  }
  // The edges: one per matched pair (curve = first side's), plus one per free boundary side when open.
  const edgeOf = new Int32Array(sides.length), edges: { id: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  for (let i = 0; i < sides.length; i++) {
    if (mate[i] >= 0 && i > mate[i]) continue;
    const e = edges.length, curve: Curve = { ...sides[i].curve, id: `${id}_e${e}` }, [t0, t1] = curveDomain(curve);
    const v0 = weldTrack(evaluateCurve(curve, t0)), v1 = weldTrack(evaluateCurve(curve, t1));
    if (mate[i] >= 0 && maxGap[i] > maxObservedGap) maxObservedGap = maxGap[i];
    const edgeTol = mate[i] >= 0 && maxGap[i] > 1e-7 ? maxGap[i] * 2 : 0;
    edges.push({ id: curve.id, curve, vertices: [`${id}_v${v0}`, `${id}_v${v1}`], ...(edgeTol > 0 ? { tolerance: edgeTol } : {}) });
    edgeOf[i] = e;
    if (mate[i] >= 0) edgeOf[mate[i]] = e;
  }
  const faces: BrepFaceInput[] = [];
  for (let k = 0; k < surfaces.length; k++) {
    const loop = flip[k] ? [...loops[k]].reverse() : loops[k], uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (const i of loop) uses.push({ edge: `${id}_e${edgeOf[i]}`, sense: runsForward(sides, mate, same, i) !== !!flip[k] ? 'forward' : 'reversed' });
    faces.push({ id: `${id}_f${k}`, name: `${id}.surface${k}`, surface: { ...surfaces[k], id: `${id}_s${k}` }, sense: flip[k] ? 'reversed' : 'forward', loops: [{ kind: 'outer', uses }] });
  }
  const used = new Set<string>(); for (const e of edges) { used.add(e.vertices[0]); used.add(e.vertices[1]); }
  const vertices: { id: string; point: Point }[] = [];
  for (let c = 0; c < corners.points.length; c++) if (used.has(`${id}_v${c}`)) vertices.push({ id: `${id}_v${c}`, point: corners.points[c] });
  // Record actual observed seam gap tolerance instead of blindly stamping the search tolerance onto 0-gap edges (#4381).
  const brepTol = Math.min(tol, Math.max(1e-5, maxObservedGap * 2));
  const brep = buildBrep({
    source: { family: 'sew', id },
    tolerance: brepTol,
    vertices,
    edges,
    bodies: [{ id, kind: isOpenSheet ? 'sheet' : 'solid', shells: [{ id: `${id}_shell`, faces, closed: !isOpenSheet }] }],
  });
  assertValidBrep(brep);
  return brep;
}

/**
 * Sew two or more trimmed B-rep sheet bodies into one closed watertight solid, preserving
 * every face's exact outer & inner trim loops (e.g. holes from Unstitch), pcurves, and analytic surfaces.
 */
export function sewBreps(req: SewBrepsRequest): Brep {
  const id = (req.id ?? 'sew').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^(?=[^A-Za-z_])/, '_');
  const breps = req.breps;
  if (breps.length < 2) throw sewError('sewing needs two or more surfaces');

  const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
  let maxInputTol = 1e-5;
  let minEdgeSpan = Infinity;
  for (const b of breps) {
    if (!b.faces.length) throw sewError('each input surface body must contain at least one face');
    for (const v of b.vertices) {
      if (Number.isFinite(v.tolerance) && v.tolerance > maxInputTol) maxInputTol = v.tolerance;
      for (let d = 0; d < 3; d++) {
        if (v.point[d] < lo[d]) lo[d] = v.point[d];
        if (v.point[d] > hi[d]) hi[d] = v.point[d];
      }
    }
    for (const e of b.edges) {
      if (Number.isFinite(e.tolerance) && e.tolerance > maxInputTol) maxInputTol = e.tolerance;
      const [et0, et1] = curveDomain(e.curve);
      const ep0 = evaluateCurve(e.curve, et0);
      const epm = evaluateCurve(e.curve, 0.5 * (et0 + et1));
      const ep1 = evaluateCurve(e.curve, et1);
      const span = Math.max(dist(ep0, ep1), dist(ep0, epm), dist(epm, ep1));
      if (span > 1e-7 && span < minEdgeSpan) minEdgeSpan = span;
    }
  }
  const bboxTol = Math.max(1e-6, Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-3);
  const defaultTol = Number.isFinite(minEdgeSpan)
    ? Math.max(1e-6, Math.min(bboxTol, minEdgeSpan * 0.25))
    : bboxTol;
  const tol = req.tolerance ?? defaultTol;
  if (!Number.isFinite(tol) || tol <= 0) throw sewError('the tolerance must be a finite positive distance in mm');

  const corners: Corners = { points: [], cells: new Map(), tol, guardLinearGap: false, cellSize: tol };
  let maxObservedGap = 0;
  const weldTrack = (p: Point): number => {
    const c = weld(corners, p);
    const g = dist(p, corners.points[c]);
    if (g > maxObservedGap) maxObservedGap = g;
    return c;
  };
  interface FaceEntry { brepIdx: number; face: Brep['faces'][number]; loopById: Map<string, Brep['loops'][number]> }
  const faceEntries: FaceEntry[] = [];
  type CoedgeUseRec = { edgeId: string; baseForward: boolean; pcurve: Curve | null };
  const coedgeMap = new Map<string, CoedgeUseRec[]>();
  const edges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const adj: [number, number][] = [];
  const rawSides: Side[] = [];
  const rawSideMeta: { brepIdx: number; coedgeKey: string; pcurve: Curve | null; origTol: number }[] = [];

  const seenEdgeNames = new Map<string, number>();
  for (let bi = 0; bi < breps.length; bi++) {
    const b = breps[bi];
    const loopById = new Map(b.loops.map(l => [l.id, l]));
    const coedgeById = new Map(b.coedges.map(c => [c.id, c]));
    const vertexById = new Map(b.vertices.map(v => [v.id, v]));
    const edgeUses = new Map<string, { faceIdx: number; sense: 'forward' | 'reversed'; pcurve: Curve | null; key: string }[]>();

    for (const f of b.faces) {
      const fi = faceEntries.length;
      faceEntries.push({ brepIdx: bi, face: f, loopById });
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const ce = coedgeById.get(cid)!;
          const list = edgeUses.get(ce.edge) ?? [];
          list.push({ faceIdx: fi, sense: ce.sense, pcurve: ce.pcurve, key: `${bi}:${cid}` });
          edgeUses.set(ce.edge, list);
        }
      }
    }

    for (const e of b.edges) {
      const uses = edgeUses.get(e.id);
      if (!uses || uses.length === 0) continue;
      if (uses.length > 2) throw sewError(`more than two surfaces meet along one edge (surface ${bi + 1})`);
      if (uses.length === 2) {
        const eid = `${id}_e${edges.length}`;
        const c0 = weldTrack(vertexById.get(e.vertices[0])!.point);
        const c1 = weldTrack(vertexById.get(e.vertices[1])!.point);
        let edgeName: string | undefined;
        if (e.name) {
          // Deduplicate preserved internal shared edge names across multi-sheet inputs (#4578).
          let count = (seenEdgeNames.get(e.name) ?? 0) + 1;
          let cand = count === 1 ? e.name : `${e.name}#${count}`;
          while (seenEdgeNames.has(cand)) {
            count++;
            cand = `${e.name}#${count}`;
          }
          seenEdgeNames.set(e.name, count);
          seenEdgeNames.set(cand, 1);
          edgeName = cand;
        }
        edges.push({
          id: eid,
          ...(edgeName ? { name: edgeName } : {}),
          curve: { ...e.curve, id: eid },
          vertices: [`${id}_v${c0}`, `${id}_v${c1}`],
          ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
        });
        for (const u of uses) coedgeMap.set(u.key, [{ edgeId: eid, baseForward: u.sense === 'forward', pcurve: u.pcurve }]);
        if (uses[0].faceIdx !== uses[1].faceIdx) {
          adj.push([uses[0].faceIdx, (uses[1].faceIdx << 1) | (uses[0].sense === uses[1].sense ? 1 : 0)]);
        }
        continue;
      }
      const u = uses[0];
      const [t0, t1] = curveDomain(e.curve);
      const side: Side = { face: u.faceIdx, curve: e.curve, at: curveEvaluator(e.curve), reversed: u.sense === 'reversed', t0, t1, from: 0, to: 0 };
      side.from = weldTrack(sideAt(side, 0));
      side.to = weldTrack(sideAt(side, 1));
      rawSides.push(side);
      rawSideMeta.push({ brepIdx: bi, coedgeKey: u.key, pcurve: u.pcurve, origTol: e.tolerance ?? 0 });
    }
  }

  // Resolve boundary T-junctions across open sheets (e.g. a 180° semicircle edge meeting two 90° quarter edges
  // from blendSurfaceSheet) by splitting open boundary edges at interior partner vertices via exact knot insertion (#4379).
  const openCornerIds = new Set<number>();
  for (const s of rawSides) { openCornerIds.add(s.from); openCornerIds.add(s.to); }
  const openCornerList = [...openCornerIds];
  const findInteriorParamOnCurve = (s: Side, pt: Point): number | null => {
    const N = 32;
    const span = s.t1 - s.t0;
    if (!(span > 1e-12)) return null;
    let bestT = s.t0;
    let bestD = Infinity;
    for (let k = 0; k <= N; k++) {
      const t = s.t0 + (span * k) / N;
      const d = dist(s.at(t), pt);
      if (d < bestD) { bestD = d; bestT = t; }
    }
    if (bestD > Math.max(tol * 20, 0.5)) {
      // Quick coarse reject only if far away compared to segment chord
      const approxLen = dist(s.at(s.t0), s.at(0.5 * (s.t0 + s.t1))) + dist(s.at(0.5 * (s.t0 + s.t1)), s.at(s.t1));
      if (bestD > approxLen / N + tol * 4) return null;
    }
    let lo = Math.max(s.t0, bestT - span / N);
    let hi = Math.min(s.t1, bestT + span / N);
    const phi = 0.5 * (Math.sqrt(5) - 1);
    // 64 golden-section iterations shrink the bracket to ~1e-15 of span so T-junction splits
    // stay well below STEP_BASE_ACCURACY_MM (1e-6 mm) at any engineering radius (#4505).
    for (let it = 0; it < 64; it++) {
      const m1 = hi - phi * (hi - lo);
      const m2 = lo + phi * (hi - lo);
      if (dist(s.at(m1), pt) < dist(s.at(m2), pt)) hi = m2;
      else lo = m1;
    }
    const tMid = 0.5 * (lo + hi);
    const endMargin = span * 1e-4;
    if (tMid <= s.t0 + endMargin || tMid >= s.t1 - endMargin) return null;
    const dEnd0 = dist(s.at(s.t0), pt);
    const dEnd1 = dist(s.at(s.t1), pt);
    if (dEnd0 <= tol || dEnd1 <= tol) return null;
    return dist(s.at(tMid), pt) <= tol ? tMid : null;
  };

  const sides: Side[] = [];
  const sideMeta: { brepIdx: number; coedgeKey: string; pcurve: Curve | null; origTol: number; subIndex: number; subCount: number }[] = [];
  let splitSeq = 0;
  for (let si = 0; si < rawSides.length; si++) {
    const s = rawSides[si];
    const meta = rawSideMeta[si];
    const splitParams: number[] = [];
    for (const cid of openCornerList) {
      if (cid === s.from || cid === s.to) continue;
      const tHit = findInteriorParamOnCurve(s, corners.points[cid]);
      if (tHit !== null) splitParams.push(tHit);
    }
    splitParams.sort((a, b) => a - b);
    const dedupParams: number[] = [];
    const span = s.t1 - s.t0;
    for (const tp of splitParams) {
      if (dedupParams.length === 0 || tp - dedupParams[dedupParams.length - 1] > span * 1e-4) {
        dedupParams.push(tp);
      }
    }
    if (dedupParams.length === 0) {
      sides.push(s);
      sideMeta.push({ ...meta, subIndex: 0, subCount: 1 });
      continue;
    }
    const pieces: Curve[] = [];
    let curCurve = s.curve;
    for (const tp of dedupParams) {
      const [c0, c1] = curveDomain(curCurve);
      if (tp <= c0 + (c1 - c0) * 1e-6 || tp >= c1 - (c1 - c0) * 1e-6) continue;
      const sp = splitCurveAtParameter(curCurve, {
        parameter: tp,
        lowerCurveId: `${id}_sp_${splitSeq++}_lo`,
        upperCurveId: `${id}_sp_${splitSeq++}_hi`,
      });
      pieces.push(sp.lower);
      curCurve = sp.upper;
    }
    pieces.push(curCurve);
    // Order pieces along the coedge's face-loop traversal direction!
    const ordered = s.reversed ? [...pieces].reverse() : pieces;
    for (let pi = 0; pi < ordered.length; pi++) {
      const pc = ordered[pi];
      const [pt0, pt1] = curveDomain(pc);
      const subSide: Side = {
        face: s.face,
        curve: pc,
        at: curveEvaluator(pc),
        reversed: s.reversed,
        t0: pt0,
        t1: pt1,
        from: 0,
        to: 0,
      };
      subSide.from = weldTrack(sideAt(subSide, 0));
      subSide.to = weldTrack(sideAt(subSide, 1));
      sides.push(subSide);
      sideMeta.push({ ...meta, pcurve: null, subIndex: pi, subCount: ordered.length });
    }
  }

  const allowOpenShell = req.allowOpenShell === true;
  const { mate, same, maxGap, openCount } = pairSides(sides, tol, i => sideMeta[i].brepIdx + 1, allowOpenShell);
  const putCoedgeSub = (meta: typeof sideMeta[number], rec: CoedgeUseRec) => {
    let arr = coedgeMap.get(meta.coedgeKey);
    if (!arr) {
      arr = new Array<CoedgeUseRec>(meta.subCount);
      coedgeMap.set(meta.coedgeKey, arr);
    }
    arr[meta.subIndex] = rec;
  };
  for (let i = 0; i < sides.length; i++) {
    const j = mate[i];
    if (j < 0) {
      // Free outer boundary edge of an open sewn sheet (#5286).
      const eid = `${id}_e${edges.length}`;
      const curve: Curve = { ...sides[i].curve, id: eid };
      const [t0, t1] = curveDomain(curve);
      const c0 = weldTrack(evaluateCurve(curve, t0));
      const c1 = weldTrack(evaluateCurve(curve, t1));
      const edgeTol = sideMeta[i].origTol;
      edges.push({ id: eid, curve, vertices: [`${id}_v${c0}`, `${id}_v${c1}`], ...(edgeTol > 0 ? { tolerance: edgeTol } : {}) });
      putCoedgeSub(sideMeta[i], { edgeId: eid, baseForward: !sides[i].reversed, pcurve: sideMeta[i].pcurve });
      continue;
    }
    if (i >= j) continue;
    const eid = `${id}_e${edges.length}`;
    const curve: Curve = { ...sides[i].curve, id: eid };
    const [t0, t1] = curveDomain(curve);
    const c0 = weldTrack(evaluateCurve(curve, t0));
    const c1 = weldTrack(evaluateCurve(curve, t1));
    if (maxGap[i] > maxObservedGap) maxObservedGap = maxGap[i];
    const edgeTol = Math.max(sideMeta[i].origTol, sideMeta[j].origTol, maxGap[i] > 1e-7 ? maxGap[i] * 1.15 : 0);
    edges.push({ id: eid, curve, vertices: [`${id}_v${c0}`, `${id}_v${c1}`], ...(edgeTol > 0 ? { tolerance: edgeTol } : {}) });
    if (sides[i].face !== sides[j].face) adj.push([sides[i].face, (sides[j].face << 1) | same[i]]);

    const si = sides[i], sj = sides[j];
    const sameParam = si.t0 === sj.t0 && si.t1 === sj.t1
      && dist(si.at(si.t0), sj.at(sj.t0)) <= 1e-6
      && dist(si.at(0.5 * (si.t0 + si.t1)), sj.at(0.5 * (sj.t0 + sj.t1))) <= 1e-6
      && dist(si.at(si.t1), sj.at(sj.t1)) <= 1e-6;
    putCoedgeSub(sideMeta[i], { edgeId: eid, baseForward: !si.reversed, pcurve: sideMeta[i].pcurve });
    putCoedgeSub(sideMeta[j], { edgeId: eid, baseForward: runsForward(sides, mate, same, j), pcurve: sameParam ? sideMeta[j].pcurve : null });
  }

  const { flip, components } = orientShellComponents(faceEntries.length, adj);
  const usedVerts = new Set<string>();
  for (const e of edges) { usedVerts.add(e.vertices[0]); usedVerts.add(e.vertices[1]); }
  const vertices: { id: string; point: Point }[] = [];
  for (let c = 0; c < corners.points.length; c++) {
    if (usedVerts.has(`${id}_v${c}`)) vertices.push({ id: `${id}_v${c}`, point: corners.points[c] });
  }
  const edgeById = new Map(edges.map(e => [e.id, e]));
  const vertexByIdAll = new Map(vertices.map(v => [v.id, v]));

  // Record actual observed seam gap tolerance instead of stamping the search radius onto 0-gap edges (#4381, #5128).
  const brepTol = Math.min(tol, Math.max(maxInputTol, maxObservedGap * 1.15));

  const buildFaceInput = (fi: number, fl: Int8Array, seenNames: Map<string, number>): BrepFaceInput => {
    const { brepIdx, face, loopById } = faceEntries[fi];
    const fFlip = fl[fi] === 1;
    const loops: BrepLoopInput[] = face.loops.map(lid => {
      const lp = loopById.get(lid)!;
      const cids = fFlip ? [...lp.coedges].reverse() : lp.coedges;
      return {
        kind: lp.kind,
        uses: cids.flatMap(cid => {
          const list = coedgeMap.get(`${brepIdx}:${cid}`)!;
          const ordered = fFlip ? [...list].reverse() : list;
          return ordered.map(m => ({
            edge: m.edgeId,
            sense: (m.baseForward !== fFlip) ? 'forward' as const : 'reversed' as const,
            ...(m.pcurve ? { pcurve: m.pcurve } : {}),
          }));
        }),
      };
    });
    const rawName = face.name ?? `${id}.surface${fi}`;
    let nCount = (seenNames.get(rawName) ?? 0) + 1;
    let name = nCount === 1 ? rawName : `${rawName}#${nCount}`;
    while (seenNames.has(name)) {
      nCount++;
      name = `${rawName}#${nCount}`;
    }
    seenNames.set(rawName, nCount);
    seenNames.set(name, 1);
    const surf = face.surface.kind === 'surface' ? { ...face.surface, id: `${id}_s${fi}` } : face.surface;
    return {
      id: `${id}_f${fi}`,
      name,
      ...(face.color ? { color: face.color } : {}),
      ...(!fFlip && face.analytic ? { analytic: face.analytic } : {}),
      surface: surf,
      sense: fFlip ? (face.sense === 'forward' ? 'reversed' : 'forward') : face.sense,
      loops,
    };
  };

  const buildComponentBrep = (comp: readonly number[], fl: Int8Array, suffix: string): Brep => {
    const seenNames = new Map<string, number>();
    const compFaces = comp.map(fi => buildFaceInput(fi, fl, seenNames));
    const compEdgeIds = new Set<string>();
    const compVertIds = new Set<string>();
    for (const f of compFaces) {
      for (const lp of f.loops) {
        for (const u of lp.uses) {
          compEdgeIds.add(u.edge);
          const e = edgeById.get(u.edge)!;
          compVertIds.add(e.vertices[0]);
          compVertIds.add(e.vertices[1]);
        }
      }
    }
    return buildBrep({
      source: { family: 'sew', id: `${id}_${suffix}` },
      tolerance: brepTol,
      vertices: [...compVertIds].map(vid => vertexByIdAll.get(vid)!),
      edges: [...compEdgeIds].map(eid => edgeById.get(eid)!),
      bodies: [{ id: `${id}_${suffix}`, kind: 'solid', shells: [{ id: `${id}_${suffix}_shell`, faces: compFaces, closed: true }] }],
    });
  };

  const posVol = (candidate: Brep): number => {
    try {
      const v = brepMassProperties(candidate, 1).volume;
      return Number.isFinite(v) && v > 0 ? v : 0;
    } catch {
      return 0;
    }
  };

  const buildWith = (fl: Int8Array, shellComps: readonly (readonly number[])[]): Brep => {
    const seenNames = new Map<string, number>();
    const shells = shellComps.map((comp, si) => ({
      id: si === 0 ? `${id}_shell` : `${id}_shell_${si}`,
      faces: comp.map(fi => buildFaceInput(fi, fl, seenNames)),
      closed: true,
    }));
    return buildBrep({
      source: { family: 'sew', id },
      tolerance: brepTol,
      vertices,
      edges,
      bodies: [{ id, kind: 'solid', shells }],
    });
  };

  const isOpenSheet = openCount > 0;
  if (isOpenSheet) {
    if (components.length > 1) {
      throw sewError('the surfaces are not all joined into one shell');
    }
    const seenNames = new Map<string, number>();
    const brep = buildBrep({
      source: { family: 'sew', id },
      tolerance: brepTol,
      vertices,
      edges,
      bodies: [{
        id,
        kind: 'sheet',
        shells: [{ id: `${id}_shell`, faces: components[0].map(fi => buildFaceInput(fi, flip, seenNames)), closed: false }],
      }],
    });
    assertValidBrep(brep);
    return brep;
  }

  const minVol = brepTol * brepTol * brepTol;
  if (components.length === 1) {
    let brep = buildWith(flip, components);
    let vol = posVol(brep);
    if (!(vol > 0)) {
      for (let k = 0; k < flip.length; k++) flip[k] ^= 1;
      brep = buildWith(flip, components);
      vol = posVol(brep);
    }
    if (!(vol > minVol)) throw sewError('the sewn shell encloses no volume');
    assertValidBrep(brep);
    return brep;
  }

  // Multi-shell solid (#4290): allow one outer closed shell with one or more enclosed inner cavity shells.
  const compMeta: { comp: number[]; brep: Brep; vol: number; min: Point; max: Point; samplePt: Point }[] = [];
  for (let ci = 0; ci < components.length; ci++) {
    const comp = components[ci];
    let cb = buildComponentBrep(comp, flip, `c${ci}`);
    let cv = posVol(cb);
    if (!(cv > 0)) {
      for (const fi of comp) flip[fi] ^= 1;
      cb = buildComponentBrep(comp, flip, `c${ci}`);
      cv = posVol(cb);
    }
    if (!(cv > minVol)) throw sewError('the sewn shell encloses no volume');
    const cMin: Point = [Infinity, Infinity, Infinity];
    const cMax: Point = [-Infinity, -Infinity, -Infinity];
    for (const v of cb.vertices) {
      for (let d = 0; d < 3; d++) {
        if (v.point[d] < cMin[d]) cMin[d] = v.point[d];
        if (v.point[d] > cMax[d]) cMax[d] = v.point[d];
      }
    }
    compMeta.push({ comp, brep: cb, vol: cv, min: cMin, max: cMax, samplePt: cb.vertices[0].point });
  }

  let outerIdx = 0;
  for (let ci = 1; ci < compMeta.length; ci++) {
    if (compMeta[ci].vol > compMeta[outerIdx].vol) outerIdx = ci;
  }
  const outer = compMeta[outerIdx];
  const orderedComps: number[][] = [outer.comp];
  for (let ci = 0; ci < compMeta.length; ci++) {
    if (ci === outerIdx) continue;
    const inner = compMeta[ci];
    const boxInside =
      inner.min[0] >= outer.min[0] - brepTol && inner.max[0] <= outer.max[0] + brepTol &&
      inner.min[1] >= outer.min[1] - brepTol && inner.max[1] <= outer.max[1] + brepTol &&
      inner.min[2] >= outer.min[2] - brepTol && inner.max[2] <= outer.max[2] + brepTol;
    if (!boxInside || !pointInsideClosedBrep(outer.brep, inner.samplePt)) {
      throw sewError('the surfaces are not all joined into one shell');
    }
    // Flip enclosed cavity shell inward so outward normals face into the void.
    for (const fi of inner.comp) flip[fi] ^= 1;
    orderedComps.push(inner.comp);
  }

  const brep = buildWith(flip, orderedComps);
  const vol = posVol(brep);
  if (!(vol > minVol)) throw sewError('the sewn shell encloses no volume');
  assertValidBrep(brep);
  return brep;
}

const isoCurve = (s: Surface, axis: 'u' | 'v', t: number, curveId: string) => extractSurfaceIsoCurve(s, { fixedAxis: axis, parameter: t, curveId }).curve;
const collapsed = (ps: readonly Point[], tol: number) => { for (const p of ps) if (dist(p, ps[0]) > tol) return false; return true; };
