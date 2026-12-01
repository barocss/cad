import { BrepError } from './brep-core.js';
import { turn, type Triangle } from './brep-planar-boundary.js';
import type { NativeMeshPreparationGuard } from './brep-tessellate.js';

type XY = [number, number];

const samePoint = (a: XY, b: XY) => a[0] === b[0] && a[1] === b[1];
/** Whether y lies on the segment o–x (collinear, within its box). */
const onSegment = (o: XY, x: XY, y: XY) => turn(o, x, y) === 0 && Math.min(o[0], x[0]) <= y[0] && y[0] <= Math.max(o[0], x[0]) && Math.min(o[1], x[1]) <= y[1] && y[1] <= Math.max(o[1], x[1]);
/** Whether segment p–q crosses or touches a–b (sharing an end does not count). */
function crosses(p: XY, q: XY, a: XY, b: XY): boolean {
  if (samePoint(p, a) || samePoint(p, b) || samePoint(q, a) || samePoint(q, b)) return false;
  const d1 = turn(a, b, p), d2 = turn(a, b, q), d3 = turn(p, q, a), d4 = turn(p, q, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return onSegment(p, q, a) || onSegment(p, q, b);
}
/** A ring's points (each occurrence of each index) on a uniform grid over its box. */
interface PointGrid { x0: number; y0: number; cell: number; nx: number; ny: number; cells: Map<number, number[]> }
function gridOf(pts: readonly XY[], ring: readonly number[], x0: number, y0: number, x1: number, y1: number): PointGrid {
  const n = Math.max(1, Math.ceil(Math.sqrt(ring.length))), cell = Math.max(x1 - x0, y1 - y0, 1e-300) / n;
  const g: PointGrid = { x0, y0, cell, nx: Math.floor((x1 - x0) / cell) + 1, ny: Math.floor((y1 - y0) / cell) + 1, cells: new Map() };
  for (const j of ring) { const k = gridKey(g, pts[j][0], pts[j][1]), list = g.cells.get(k); if (list) list.push(j); else g.cells.set(k, [j]); }
  return g;
}
const gridCol = (g: PointGrid, x: number) => Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / g.cell)));
const gridRow = (g: PointGrid, y: number) => Math.min(g.ny - 1, Math.max(0, Math.floor((y - g.y0) / g.cell)));
const gridKey = (g: PointGrid, x: number, y: number) => gridRow(g, y) * g.nx + gridCol(g, x);
/** One occurrence of point j taken off the grid (it left the ring). */
function gridRemove(g: PointGrid, pts: readonly XY[], j: number): void {
  const list = g.cells.get(gridKey(g, pts[j][0], pts[j][1])); if (!list) return;
  const i = list.indexOf(j); if (i >= 0) list.splice(i, 1);
}
/**
 * Whether a ring point other than the ear's own lies in the ear a–b–c (counter-clockwise) or within the
 * tolerance outside it — exactly the test over every ring point, asked of the grid cells under the ear
 * grown by that tolerance (each edge's line moved out by eps / its length; the box of where the moved
 * lines meet). A degenerate ear (moved lines all but parallel) is tested against the whole ring.
 */
function earBlocked(g: PointGrid, pts: readonly XY[], ring: readonly number[], ia: number, ib: number, ic: number, eps: number): boolean {
  const a = pts[ia], b = pts[ib], c = pts[ic], box = grownBox(a, b, c, eps);
  if (!box) { for (const j of ring) if (inEar(pts, j, ia, ib, ic, eps)) return true; return false; }
  const c0 = gridCol(g, box[0]), c1 = gridCol(g, box[2]), r0 = gridRow(g, box[1]), r1 = gridRow(g, box[3]);
  for (let r = r0; r <= r1; r++) for (let col = c0; col <= c1; col++) {
    const list = g.cells.get(r * g.nx + col); if (!list) continue;
    for (const j of list) if (inEar(pts, j, ia, ib, ic, eps)) return true;
  }
  return false;
}
/** Whether ring point j (not one of the ear's, nor on them) lies in the ear ia–ib–ic or within eps outside it. */
function inEar(pts: readonly XY[], j: number, ia: number, ib: number, ic: number, eps: number): boolean {
  const q = pts[j], a = pts[ia], b = pts[ib], c = pts[ic];
  if (j === ia || j === ib || j === ic || samePoint(q, a) || samePoint(q, b) || samePoint(q, c)) return false;
  return turn(a, b, q) >= -eps && turn(b, c, q) >= -eps && turn(c, a, q) >= -eps;
}
/** The box of the triangle a–b–c (counter-clockwise) with each edge moved out by eps / its length, padded; null if degenerate. */
function grownBox(a: XY, b: XY, c: XY, eps: number): [number, number, number, number] | null {
  const P = [a, b, c], lines: [number, number, number][] = [];
  for (let i = 0; i < 3; i++) {
    const p = P[i], q = P[(i + 1) % 3], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy);
    if (!(l > 0)) return null;
    // Inside: n·x ≥ d with n the inward normal (left of p→q); moved out by eps / l.
    const nx = -dy / l, ny = dx / l; lines.push([nx, ny, nx * p[0] + ny * p[1] - eps / l]);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 3; i++) {
    const [n1x, n1y, d1] = lines[(i + 2) % 3], [n2x, n2y, d2] = lines[i], det = n1x * n2y - n1y * n2x;
    if (Math.abs(det) < 1e-12) return null;
    const x = (d1 * n2y - d2 * n1y) / det, y = (n1x * d2 - n2x * d1) / det;
    x0 = Math.min(x0, x, a[0], b[0], c[0]); y0 = Math.min(y0, y, a[1], b[1], c[1]); x1 = Math.max(x1, x, a[0], b[0], c[0]); y1 = Math.max(y1, y, a[1], b[1], c[1]);
  }
  const pad = 1e-9 * (Math.abs(x0) + Math.abs(x1) + Math.abs(y0) + Math.abs(y1) + (x1 - x0) + (y1 - y0)) + 1e-300;
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
/** The largest x among a ring's points (Math.max of them). */
function maxRight(pts: readonly (readonly number[])[], ring: readonly number[]): number { let r = -Infinity; for (const i of ring) { const x = pts[i][0]; if (x !== x) return NaN; if (x > r || (x === 0 && r === 0 && Object.is(r, -0))) r = x; } return r; }
export type EarCost = (a: XY, b: XY, c: XY) => number;

/** Nullable form for bounded planar retries; all original capacity and hole logic stays below. */
export function triangulatePolygon(outer: readonly XY[], holes: readonly (readonly XY[])[], earCost?: EarCost, rightwardBridge = false, capacity?: NativeMeshPreparationGuard, owner = ''): Triangle[] | null {
  if (capacity) { let n = outer.length; for (const h of holes) n += h.length; capacity.check('boundary', owner, n); capacity.check('face-points', owner, n); capacity.check('face-triangles', owner, n + 2 * holes.length); }
  const pts: XY[] = [...outer, ...holes.flat()];
  let ring = outer.map((_, i) => i), offset = outer.length;
  const holeRings = holes.map(h => { const r = h.map((_, i) => offset + i); offset += h.length; return r; });
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  const eps = 1e-12 * ((x1 - x0) ** 2 + (y1 - y0) ** 2 || 1);
  const cr = turn, same = samePoint;
  const tris: [number, number, number][] = [];
  const inWedge = (A: XY, V: XY, B: XY, P: XY) => { const l1 = cr(A, V, P) > 0, l2 = cr(V, B, P) > 0; return cr(A, V, B) > 0 ? l1 && l2 : l1 || l2; };
  // Holes, right to left. A hole sharing a point with the ring joins it there (the ring passes the
  // point twice); otherwise a bridge runs from the hole's rightmost vertex M to the nearest ring
  // vertex occurrence that M can see and whose interior wedge contains M.
  // (Each hole's rightmost x found once, not at every comparison.)
  const rightOf = new Map<readonly number[], number>(); for (const h of holeRings) rightOf.set(h, maxRight(pts, h));
  holeRings.sort((a, b) => rightOf.get(b)! - rightOf.get(a)!);
  // (The ring's points by position, kept as holes join it: a hole point shared with the ring is found
  // without a scan of the ring.)
  const onRing = new Set<string>(); for (const v of ring) onRing.add(`${pts[v][0]},${pts[v][1]}`);
  for (const [h, hole] of holeRings.entries()) {
    const rotate = (at: number) => hole.slice(at).concat(hole.slice(0, at));
    let joined = false;
    for (let j = 0; j < hole.length && !joined; j++) {
      if (!onRing.has(`${pts[hole[j]][0]},${pts[hole[j]][1]}`)) continue;
      const M = pts[hole[j]], MA = pts[hole[(j - 1 + hole.length) % hole.length]], MB = pts[hole[(j + 1) % hole.length]];
      // A point just inside the material next to M (right of both hole edges: the hole runs clockwise).
      const nIn = [M[1] - MA[1], MA[0] - M[0]], nOut = [MB[1] - M[1], M[0] - MB[0]], len = (v: number[]) => Math.hypot(v[0], v[1]) || 1;
      const probe: XY = [M[0] - (nIn[0] / len(nIn) + nOut[0] / len(nOut)) * 1e-9 * Math.sqrt(eps / 1e-12), M[1] - (nIn[1] / len(nIn) + nOut[1] / len(nOut)) * 1e-9 * Math.sqrt(eps / 1e-12)];
      const occurrences = ring.flatMap((v, k) => same(pts[v], M) ? [k] : []);
      const now = ring, k = occurrences.length === 1 ? occurrences[0] : occurrences.find(k => inWedge(pts[now[(k - 1 + now.length) % now.length]], M, pts[now[(k + 1) % now.length]], probe));
      if (k === undefined) continue;
      const r = rotate(j);
      ring = ring.slice(0, k + 1).concat(r.slice(1), [r[0]], ring.slice(k + 1));
      joined = true;
    }
    if (joined) { for (const v of hole) onRing.add(`${pts[v][0]},${pts[v][1]}`); continue; }
    const mi = hole.reduce((best, i) => pts[i][0] > pts[best][0] ? i : best, hole[0]), M = pts[mi], at = hole.indexOf(mi);
    const MA = pts[hole[(at - 1 + hole.length) % hole.length]], MB = pts[hole[(at + 1) % hole.length]];
    const pending = holeRings.slice(h + 1);
    // The nearest ring vertex that passes (the first by index among equally near ones): candidates tried
    // nearest first, so the search stops at the first that passes rather than testing every vertex.
    const order: number[] = [], dist: number[] = [];
    for (let k = 0; k < ring.length; k++) { const V = pts[ring[k]]; dist.push(Math.hypot(V[0] - M[0], V[1] - M[1])); order.push(k); }
    order.sort((x, y) => dist[x] - dist[y] || x - y);
    let chosen = -1;
    for (const k of order) {
      if (dist[k] === 0) continue;
      const V = pts[ring[k]], A = pts[ring[(k - 1 + ring.length) % ring.length]], B = pts[ring[(k + 1) % ring.length]];
      if (rightwardBridge && V[0] < M[0]) continue;
      // The bridge must leave M into the material (left of the clockwise hole) and enter V's interior wedge.
      if (!inWedge(A, V, B, M) || !inWedge(MA, M, MB, V)) continue;
      let blocked = false;
      for (let e = 0; e < ring.length && !blocked; e++) blocked = crosses(M, V, pts[ring[e]], pts[ring[(e + 1) % ring.length]]);
      for (let e = 0; e < hole.length && !blocked; e++) blocked = crosses(M, V, pts[hole[e]], pts[hole[(e + 1) % hole.length]]);
      for (const other of pending) for (let e = 0; e < other.length && !blocked; e++) blocked = crosses(M, V, pts[other[e]], pts[other[(e + 1) % other.length]]);
      if (!blocked) { chosen = k; break; }
    }
    if (chosen < 0) {
      if (rightwardBridge) return null;
      throw new BrepError('GEOMETRY', 'A hole is not inside its face boundary');
    }
    const rotated = rotate(at);
    ring = ring.slice(0, chosen + 1).concat(rotated, [mi], ring.slice(chosen));
    for (const v of hole) onRing.add(`${pts[v][0]},${pts[v][1]}`);
  }
  // Spikes: a vertex whose two edges fold back onto each other (zero width) is cut off.
  const despike = () => {
    for (let again = true; again && ring.length > 3;) {
      again = false;
      for (let k = 0; k < ring.length && ring.length > 3; k++) {
        const ia = ring[(k - 1 + ring.length) % ring.length], ib = ring[k], ic = ring[(k + 1) % ring.length], a = pts[ia], b = pts[ib], c = pts[ic];
        const back = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0;
        if (same(a, b) || same(b, c) || (Math.abs(cr(a, b, c)) <= eps && back)) { if (!same(a, b) && !same(b, c)) tris.push([ia, ib, ic]); gridRemove(grid, pts, ib); ring.splice(k, 1); k--; again = true; }
      }
    }
  };
  // The ring's points on a grid (each occurrence), so that an ear is tested against the points near it only.
  const grid = gridOf(pts, ring, x0, y0, x1, y1);
  despike();
  // Ear clipping over the bridged ring (bridge vertices appear twice; coincident points are ignored).
  let guard = 0;
  while (ring.length > 3 && guard++ < 100000) {
    let clipped = false;
    // With a cost, ears are tried cheapest first (e.g. narrowest in one direction); otherwise in order.
    const order = earCost ? ring.map((_, k) => ({ k, cost: earCost(pts[ring[(k - 1 + ring.length) % ring.length]], pts[ring[k]], pts[ring[(k + 1) % ring.length]]) })).sort((x, y) => x.cost - y.cost).map(x => x.k) : ring.map((_, k) => k);
    for (const k of order) {
      const ia = ring[(k - 1 + ring.length) % ring.length], ib = ring[k], ic = ring[(k + 1) % ring.length], a = pts[ia], b = pts[ib], c = pts[ic];
      if (cr(a, b, c) <= eps) continue;
      if (earBlocked(grid, pts, ring, ia, ib, ic, eps)) continue;
      tris.push([ia, ib, ic]); gridRemove(grid, pts, ib); ring.splice(k, 1); clipped = true; break;
    }
    if (clipped) { despike(); continue; }
    // Degenerate leftovers: cut off a (near) zero-area vertex as a degenerate triangle, or give up.
    const k = ring.findIndex((ib, k2) => Math.abs(cr(pts[ring[(k2 - 1 + ring.length) % ring.length]], pts[ib], pts[ring[(k2 + 1) % ring.length]])) <= eps);
    if (k < 0) return null;
    tris.push([ring[(k - 1 + ring.length) % ring.length], ring[k], ring[(k + 1) % ring.length]]); gridRemove(grid, pts, ring[k]); ring.splice(k, 1);
  }
  if (ring.length === 3 && !same(pts[ring[0]], pts[ring[1]]) && !same(pts[ring[1]], pts[ring[2]]) && !same(pts[ring[2]], pts[ring[0]])) tris.push([ring[0], ring[1], ring[2]]);
  return tris;
}

/** The retry is limited to simple, separate boundaries. The visible bridge also checks the interior wedges. */
export function hasDisjointSimpleRings(outer: readonly XY[], hole: readonly XY[]): boolean {
  const segments = (ring: readonly XY[]) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as const);
  const overlaps = (a: XY, b: XY, c: XY, d: XY) =>
    samePoint(a, c) || samePoint(a, d) || samePoint(b, c) || samePoint(b, d) ||
    crosses(a, b, c, d) || crosses(c, d, a, b);
  const rims = [segments(outer), segments(hole)];
  for (const rim of rims) {
    for (let i = 0; i < rim.length; i++) {
      const [a, b] = rim[i], [, c] = rim[(i + 1) % rim.length];
      if (samePoint(a, b) || onSegment(a, b, c) || onSegment(b, c, a)) return false;
      for (let j = i + 2; j < rim.length; j++) {
        if (i === 0 && j === rim.length - 1) continue;
        if (overlaps(a, b, ...rim[j])) return false;
      }
    }
  }
  return rims[0].every(([a, b]) => rims[1].every(([c, d]) => !overlaps(a, b, c, d)));
}
