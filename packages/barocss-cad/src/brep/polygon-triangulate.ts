import { BrepError } from './brep-core.js';
import { turn, type Triangle } from './brep-planar-boundary.js';
import type { NativeMeshPreparationGuard } from './brep-tessellate.js';
import type { XY } from '../types.js';


const samePoint = (a: XY, b: XY) => a[0] === b[0] && a[1] === b[1];
/** Whether y lies on the segment o–x (collinear, within its box). */
const onSegment = (o: XY, x: XY, y: XY) => turn(o, x, y) === 0 && Math.min(o[0], x[0]) <= y[0] && y[0] <= Math.max(o[0], x[0]) && Math.min(o[1], x[1]) <= y[1] && y[1] <= Math.max(o[1], x[1]);
/** Whether segment p–q crosses or touches a–b (sharing an end does not count). */
function crosses(p: XY, q: XY, a: XY, b: XY): boolean {
  const px0 = p[0] < q[0] ? p[0] : q[0], px1 = p[0] > q[0] ? p[0] : q[0];
  const ax0 = a[0] < b[0] ? a[0] : b[0], ax1 = a[0] > b[0] ? a[0] : b[0];
  if (px1 < ax0 || ax1 < px0) return false;
  const py0 = p[1] < q[1] ? p[1] : q[1], py1 = p[1] > q[1] ? p[1] : q[1];
  const ay0 = a[1] < b[1] ? a[1] : b[1], ay1 = a[1] > b[1] ? a[1] : b[1];
  if (py1 < ay0 || ay1 < py0) return false;
  if (samePoint(p, a) || samePoint(p, b) || samePoint(q, a) || samePoint(q, b)) return false;
  const d1 = turn(a, b, p), d2 = turn(a, b, q), d3 = turn(p, q, a), d4 = turn(p, q, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return onSegment(p, q, a) || onSegment(p, q, b);
}
/** A ring's points (each occurrence of each index) on a uniform grid over its box. */
interface PointGrid { x0: number; y0: number; cell: number; nx: number; ny: number; cells: (number[] | undefined)[] }
function gridOf(pts: readonly XY[], ring: readonly number[], x0: number, y0: number, x1: number, y1: number): PointGrid {
  const n = Math.max(1, Math.ceil(Math.sqrt(ring.length))), cell = Math.max(x1 - x0, y1 - y0, 1e-300) / n;
  const nx = Math.floor((x1 - x0) / cell) + 1, ny = Math.floor((y1 - y0) / cell) + 1;
  const cells = new Array<number[] | undefined>(nx * ny);
  const g: PointGrid = { x0, y0, cell, nx, ny, cells };
  for (let i = 0; i < ring.length; i++) {
    const j = ring[i], k = gridKey(g, pts[j][0], pts[j][1]), list = cells[k];
    if (list) list.push(j); else cells[k] = [j];
  }
  return g;
}
const gridCol = (g: PointGrid, x: number) => Math.min(g.nx - 1, Math.max(0, Math.floor((x - g.x0) / g.cell)));
const gridRow = (g: PointGrid, y: number) => Math.min(g.ny - 1, Math.max(0, Math.floor((y - g.y0) / g.cell)));
const gridKey = (g: PointGrid, x: number, y: number) => gridRow(g, y) * g.nx + gridCol(g, x);
/** One occurrence of point j taken off the grid (it left the ring). */
function gridRemove(g: PointGrid, pts: readonly XY[], j: number): void {
  const list = g.cells[gridKey(g, pts[j][0], pts[j][1])]; if (!list) return;
  const i = list.indexOf(j);
  if (i >= 0) {
    const last = list.length - 1;
    if (i !== last) list[i] = list[last];
    list.pop();
  }
}
let gbX0 = 0, gbY0 = 0, gbX1 = 0, gbY1 = 0;
/**
 * Whether a ring point other than the ear's own lies in the ear a–b–c (counter-clockwise) or within the
 * tolerance outside it — returns the blocking point index, or -1 if unblocked.
 */
function earBlocker(
  g: PointGrid, pts: readonly XY[], head: number, next: Int32Array, ptIdx: Int32Array,
  ia: number, ib: number, ic: number, eps: number,
): number {
  const a = pts[ia], b = pts[ib], c = pts[ic];
  if (!fillGrownBox(a, b, c, eps)) {
    let u = head;
    do {
      const j = ptIdx[u];
      if (inEar(pts, j, ia, ib, ic, eps)) return j;
      u = next[u];
    } while (u !== head);
    return -1;
  }
  const c0 = gridCol(g, gbX0), c1 = gridCol(g, gbX1), r0 = gridRow(g, gbY0), r1 = gridRow(g, gbY1);
  const cells = g.cells, nx = g.nx;
  for (let r = r0; r <= r1; r++) {
    const rowOff = r * nx;
    for (let col = c0; col <= c1; col++) {
      const list = cells[rowOff + col]; if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const j = list[i];
        if (inEar(pts, j, ia, ib, ic, eps)) return j;
      }
    }
  }
  return -1;
}
/** Whether ring point j (not one of the ear's, nor on them) lies in the ear ia–ib–ic or within eps outside it. */
function inEar(pts: readonly XY[], j: number, ia: number, ib: number, ic: number, eps: number): boolean {
  if (j === ia || j === ib || j === ic) return false;
  const q = pts[j], a = pts[ia], b = pts[ib], c = pts[ic];
  // Treat vertices within 1e-12 * diag (sqrt(1e-12 * eps)) as coincident pinch occurrences
  // so 1-4 ULP drift between two evaluations of the same 3D vertex never deadlocks ear-clipping.
  const nearSq = 1e-12 * eps;
  if (
    samePoint(q, a) || samePoint(q, b) || samePoint(q, c)
    || (q[0] - a[0]) ** 2 + (q[1] - a[1]) ** 2 <= nearSq
    || (q[0] - b[0]) ** 2 + (q[1] - b[1]) ** 2 <= nearSq
    || (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2 <= nearSq
  ) return false;
  return turn(a, b, q) >= -eps && turn(b, c, q) >= -eps && turn(c, a, q) >= -eps;
}
/** The box of the triangle a–b–c (counter-clockwise) with each edge moved out by eps / its length, padded; false if degenerate. */
function fillGrownBox(a: XY, b: XY, c: XY, eps: number): boolean {
  const ax = a[0], ay = a[1], bx = b[0], by = b[1], cx = c[0], cy = c[1];
  const dx0 = bx - ax, dy0 = by - ay, l0 = Math.hypot(dx0, dy0);
  if (!(l0 > 0)) return false;
  const n0x = -dy0 / l0, n0y = dx0 / l0, d0 = n0x * ax + n0y * ay - eps / l0;
  const dx1 = cx - bx, dy1 = cy - by, l1 = Math.hypot(dx1, dy1);
  if (!(l1 > 0)) return false;
  const n1x = -dy1 / l1, n1y = dx1 / l1, d1 = n1x * bx + n1y * by - eps / l1;
  const dx2 = ax - cx, dy2 = ay - cy, l2 = Math.hypot(dx2, dy2);
  if (!(l2 > 0)) return false;
  const n2x = -dy2 / l2, n2y = dx2 / l2, d2 = n2x * cx + n2y * cy - eps / l2;

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const det0 = n2x * n0y - n2y * n0x;
  if (Math.abs(det0) < 1e-12) return false;
  const ix0 = (d2 * n0y - d0 * n2y) / det0, iy0 = (n2x * d0 - n0x * d2) / det0;
  x0 = Math.min(x0, ix0, ax, bx, cx); y0 = Math.min(y0, iy0, ay, by, cy);
  x1 = Math.max(x1, ix0, ax, bx, cx); y1 = Math.max(y1, iy0, ay, by, cy);

  const det1 = n0x * n1y - n0y * n1x;
  if (Math.abs(det1) < 1e-12) return false;
  const ix1 = (d0 * n1y - d1 * n0y) / det1, iy1 = (n0x * d1 - n1x * d0) / det1;
  x0 = Math.min(x0, ix1, ax, bx, cx); y0 = Math.min(y0, iy1, ay, by, cy);
  x1 = Math.max(x1, ix1, ax, bx, cx); y1 = Math.max(y1, iy1, ay, by, cy);

  const det2 = n1x * n2y - n1y * n2x;
  if (Math.abs(det2) < 1e-12) return false;
  const ix2 = (d1 * n2y - d2 * n1y) / det2, iy2 = (n1x * d2 - n2x * d1) / det2;
  x0 = Math.min(x0, ix2, ax, bx, cx); y0 = Math.min(y0, iy2, ay, by, cy);
  x1 = Math.max(x1, ix2, ax, bx, cx); y1 = Math.max(y1, iy2, ay, by, cy);

  const pad = 1e-9 * (Math.abs(x0) + Math.abs(x1) + Math.abs(y0) + Math.abs(y1) + (x1 - x0) + (y1 - y0)) + 1e-300;
  gbX0 = x0 - pad; gbY0 = y0 - pad; gbX1 = x1 + pad; gbY1 = y1 + pad;
  return true;
}
export type EarCost = (a: XY, b: XY, c: XY) => number;

/** Nullable form for bounded planar retries; all original capacity and hole logic stays below. */
export function triangulatePolygon(outer: readonly XY[], holes: readonly (readonly XY[])[], earCost?: EarCost, rightwardBridge = false, capacity?: NativeMeshPreparationGuard, owner = ''): Triangle[] | null {
  if (capacity) { let n = outer.length; for (const h of holes) n += h.length; capacity.check('boundary', owner, n); capacity.check('face-points', owner, n); capacity.check('face-triangles', owner, n + 2 * holes.length); }
  const pts: XY[] = [...outer, ...holes.flat()];
  let ring = outer.map((_, i) => i), offset = outer.length;
  const holeRings = holes.map(h => { const r = h.map((_, i) => offset + i); offset += h.length; return r; });
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i], qx = q[0], qy = q[1];
    if (qx < x0) x0 = qx; if (qy < y0) y0 = qy; if (qx > x1) x1 = qx; if (qy > y1) y1 = qy;
  }
  const eps = 1e-12 * ((x1 - x0) ** 2 + (y1 - y0) ** 2 || 1);
  const cr = turn, same = samePoint;
  const tris: [number, number, number][] = [];
  const inWedge = (A: XY, V: XY, B: XY, P: XY) => { const l1 = cr(A, V, P) > 0, l2 = cr(V, B, P) > 0; return cr(A, V, B) > 0 ? l1 && l2 : l1 || l2; };
  if (holeRings.length > 0) {
    // Holes, right to left. A hole sharing a point with the ring joins it there (the ring passes the
    // point twice); otherwise a bridge runs from the hole's rightmost vertex M to the nearest ring
    // vertex occurrence that M can see and whose interior wedge contains M.
    // (Each hole's rightmost x and AABB found once, not at every comparison.)
    const holeEntries = holeRings.map(h => {
      let hx0 = Infinity, hy0 = Infinity, hx1 = -Infinity, hy1 = -Infinity;
      let right = -Infinity, rightIdx = h[0], rightAt = 0, rightX = pts[rightIdx][0];
      for (let i = 0; i < h.length; i++) {
        const idx = h[i], p = pts[idx], x = p[0], y = p[1];
        if (x < hx0) hx0 = x;
        if (x > hx1) hx1 = x;
        if (y < hy0) hy0 = y;
        if (y > hy1) hy1 = y;
        if (x !== x) right = NaN;
        else if (right === right && (x > right || (x === 0 && right === 0 && Object.is(right, -0)))) right = x;
        if (x > rightX) { rightIdx = idx; rightAt = i; rightX = x; }
      }
      return { hole: h, right, rightIdx, rightAt, hx0, hy0, hx1, hy1 };
    });
    holeEntries.sort((a, b) => b.right - a.right);
    // (The ring's points by position, kept as holes join it: a hole point shared with the ring is found
    // without a scan of the ring.)
    const onRing = new Set<string>();
    for (let i = 0; i < ring.length; i++) { const p = pts[ring[i]]; onRing.add(`${p[0]},${p[1]}`); }
    let dist = new Float64Array(pts.length + 2 * holeRings.length);
    const order: number[] = [];
    for (let h = 0; h < holeEntries.length; h++) {
      const entry = holeEntries[h], hole = entry.hole, hLen = hole.length;
      const rotate = (at: number) => hole.slice(at).concat(hole.slice(0, at));
      let joined = false;
      for (let j = 0; j < hLen && !joined; j++) {
        const M = pts[hole[j]];
        if (!onRing.has(`${M[0]},${M[1]}`)) continue;
        const MA = pts[hole[(j - 1 + hLen) % hLen]], MB = pts[hole[(j + 1) % hLen]];
        // A point just inside the material next to M (right of both hole edges: the hole runs clockwise).
        const nIn0 = M[1] - MA[1], nIn1 = MA[0] - M[0], nOut0 = MB[1] - M[1], nOut1 = M[0] - MB[0];
        const lIn = Math.hypot(nIn0, nIn1) || 1, lOut = Math.hypot(nOut0, nOut1) || 1;
        const s = 1e-9 * Math.sqrt(eps / 1e-12);
        const probe: XY = [M[0] - (nIn0 / lIn + nOut0 / lOut) * s, M[1] - (nIn1 / lIn + nOut1 / lOut) * s];
        const rLen = ring.length;
        const occurrences: number[] = [];
        for (let k = 0; k < rLen; k++) if (same(pts[ring[k]], M)) occurrences.push(k);
        let k: number | undefined;
        if (occurrences.length === 1) {
          k = occurrences[0];
        } else {
          for (let oi = 0; oi < occurrences.length; oi++) {
            const idx = occurrences[oi];
            if (inWedge(pts[ring[(idx - 1 + rLen) % rLen]], M, pts[ring[(idx + 1) % rLen]], probe)) { k = idx; break; }
          }
        }
        if (k === undefined) continue;
        const r = rotate(j);
        ring = ring.slice(0, k + 1).concat(r.slice(1), [r[0]], ring.slice(k + 1));
        joined = true;
      }
      if (joined) { for (let j = 0; j < hLen; j++) { const p = pts[hole[j]]; onRing.add(`${p[0]},${p[1]}`); } continue; }
      const mi = entry.rightIdx, at = entry.rightAt, M = pts[mi], mx = M[0], my = M[1];
      const MA = pts[hole[(at - 1 + hLen) % hLen]], MB = pts[hole[(at + 1) % hLen]];
      // The nearest ring vertex that passes (the first by index among equally near ones): pre-filter by
      // direction and interior wedges before measuring distance and sorting, so only valid bridge targets are sorted.
      const rLen = ring.length;
      if (rLen > dist.length) dist = new Float64Array(rLen);
      order.length = 0;
      for (let k = 0; k < rLen; k++) {
        const V = pts[ring[k]], vx = V[0], vy = V[1];
        if (vx === mx && vy === my) continue;
        if (rightwardBridge && vx < mx) continue;
        const A = pts[ring[k === 0 ? rLen - 1 : k - 1]], B = pts[ring[k === rLen - 1 ? 0 : k + 1]];
        if (!inWedge(A, V, B, M) || !inWedge(MA, M, MB, V)) continue;
        dist[k] = Math.hypot(vx - mx, vy - my);
        order.push(k);
      }
      const d = dist;
      order.sort((x, y) => d[x] - d[y] || x - y);
      let chosen = -1;
      for (let oi = 0; oi < order.length; oi++) {
        const k = order[oi];
        if (dist[k] === 0) continue;
        const V = pts[ring[k]], vx = V[0], vy = V[1];
        const bx0 = mx < vx ? mx : vx, bx1 = mx > vx ? mx : vx;
        const by0 = my < vy ? my : vy, by1 = my > vy ? my : vy;
        let blocked = false;
        let pA = pts[ring[0]];
        for (let e = 0; e < rLen; e++) {
          const pB = pts[ring[e + 1 < rLen ? e + 1 : 0]];
          if (!((pA[0] > bx1 && pB[0] > bx1) || (pA[0] < bx0 && pB[0] < bx0) || (pA[1] > by1 && pB[1] > by1) || (pA[1] < by0 && pB[1] < by0))) {
            if (crosses(M, V, pA, pB)) { blocked = true; break; }
          }
          pA = pB;
        }
        if (!blocked) {
          pA = pts[hole[0]];
          for (let e = 0; e < hLen; e++) {
            const pB = pts[hole[e + 1 < hLen ? e + 1 : 0]];
            if (!((pA[0] > bx1 && pB[0] > bx1) || (pA[0] < bx0 && pB[0] < bx0) || (pA[1] > by1 && pB[1] > by1) || (pA[1] < by0 && pB[1] < by0))) {
              if (crosses(M, V, pA, pB)) { blocked = true; break; }
            }
            pA = pB;
          }
        }
        if (!blocked) {
          for (let oh = h + 1; oh < holeEntries.length; oh++) {
            const oe = holeEntries[oh];
            if (oe.hx1 < bx0 || oe.hx0 > bx1 || oe.hy1 < by0 || oe.hy0 > by1) continue;
            const other = oe.hole, oLen = other.length;
            pA = pts[other[0]];
            for (let e = 0; e < oLen; e++) {
              const pB = pts[other[e + 1 < oLen ? e + 1 : 0]];
              if (!((pA[0] > bx1 && pB[0] > bx1) || (pA[0] < bx0 && pB[0] < bx0) || (pA[1] > by1 && pB[1] > by1) || (pA[1] < by0 && pB[1] < by0))) {
                if (crosses(M, V, pA, pB)) { blocked = true; break; }
              }
              pA = pB;
            }
            if (blocked) break;
          }
        }
        if (!blocked) { chosen = k; break; }
      }
      if (chosen < 0) {
        if (rightwardBridge) return null;
        throw new BrepError('GEOMETRY', 'A hole is not inside its face boundary');
      }
      const rotated = rotate(at);
      ring = ring.slice(0, chosen + 1).concat(rotated, [mi], ring.slice(chosen));
      for (let j = 0; j < hLen; j++) { const p = pts[hole[j]]; onRing.add(`${p[0]},${p[1]}`); }
    }
  }
  // The ring's points on a grid (each occurrence), so that an ear is tested against the points near it only.
  const grid = gridOf(pts, ring, x0, y0, x1, y1);
  // Doubly-linked ring preserving original ascending index order (0..N-1) for exact tie-breaking.
  const N = ring.length;
  const ptIdx = Int32Array.from(ring);
  const prev = new Int32Array(N);
  const next = new Int32Array(N);
  const alive = new Uint8Array(N);
  const ver = new Int32Array(N);
  const costArr = new Float64Array(N);
  const occCount = new Int32Array(pts.length);
  for (let i = 0; i < N; i++) {
    prev[i] = i === 0 ? N - 1 : i - 1;
    next[i] = i === N - 1 ? 0 : i + 1;
    alive[i] = 1;
    occCount[ptIdx[i]]++;
  }
  let head = 0, aliveCount = N;

  // Binary min-heap of currently convex vertices keyed by (cost, nodeId), with lazy version invalidation.
  const hNode: number[] = [];
  const hCost: number[] = [];
  const hVer: number[] = [];
  let hLen = 0;
  const heapPush = (node: number, cost: number, v: number) => {
    let i = hLen++;
    hNode[i] = node; hCost[i] = cost; hVer[i] = v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hCost[p] < cost || (hCost[p] === cost && hNode[p] <= node)) break;
      hNode[i] = hNode[p]; hCost[i] = hCost[p]; hVer[i] = hVer[p];
      i = p;
    }
    hNode[i] = node; hCost[i] = cost; hVer[i] = v;
  };
  const heapPop = (): number => {
    const top = hNode[0];
    const last = --hLen;
    if (last > 0) {
      const ln = hNode[last], lc = hCost[last], lv = hVer[last];
      let i = 0;
      for (;;) {
        const l = (i << 1) + 1;
        if (l >= last) break;
        const r = l + 1;
        let c = l;
        if (r < last && (hCost[r] < hCost[l] || (hCost[r] === hCost[l] && hNode[r] < hNode[l]))) c = r;
        if (lc < hCost[c] || (lc === hCost[c] && ln <= hNode[c])) break;
        hNode[i] = hNode[c]; hCost[i] = hCost[c]; hVer[i] = hVer[c];
        i = c;
      }
      hNode[i] = ln; hCost[i] = lc; hVer[i] = lv;
    }
    return top;
  };

  // Blocked convex ears wait on the specific ring point that blocked them and wake once its count hits 0.
  const waitingOn = new Map<number, number[]>();
  const wakeWaiting = (pIdx: number) => {
    const list = waitingOn.get(pIdx);
    if (!list) return;
    waitingOn.delete(pIdx);
    for (let i = 0; i < list.length; i += 2) {
      const u = list[i], v = list[i + 1];
      if (alive[u] && ver[u] === v) heapPush(u, costArr[u], v);
    }
  };
  const removeNode = (u: number) => {
    alive[u] = 0;
    aliveCount--;
    const p = prev[u], n = next[u];
    next[p] = n;
    prev[n] = p;
    if (u === head) head = n;
    const pIdx = ptIdx[u];
    gridRemove(grid, pts, pIdx);
    if (--occCount[pIdx] === 0) wakeWaiting(pIdx);
  };
  const refreshNode = (u: number) => {
    if (!alive[u]) return;
    const v = ++ver[u];
    const a = pts[ptIdx[prev[u]]], b = pts[ptIdx[u]], c = pts[ptIdx[next[u]]];
    if (cr(a, b, c) > eps) {
      const cost = earCost ? earCost(a, b, c) : 0;
      costArr[u] = cost;
      heapPush(u, cost, v);
    }
  };
  const isSpike = (u: number): boolean => {
    const ia = ptIdx[prev[u]], ib = ptIdx[u], ic = ptIdx[next[u]], a = pts[ia], b = pts[ib], c = pts[ic];
    const back = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0;
    return same(a, b) || same(b, c) || (Math.abs(cr(a, b, c)) <= eps && back);
  };

  // Initial full-ring despike in exact ascending index order.
  for (let again = true; again && aliveCount > 3;) {
    again = false;
    let cur = head;
    for (;;) {
      if (aliveCount <= 3) break;
      const nxt = next[cur];
      const wrapped = nxt <= cur;
      if (isSpike(cur)) {
        const ia = ptIdx[prev[cur]], ib = ptIdx[cur], ic = ptIdx[nxt];
        if (!same(pts[ia], pts[ib]) && !same(pts[ib], pts[ic])) tris.push([ia, ib, ic]);
        removeNode(cur);
        again = true;
        if (aliveCount <= 3 || wrapped) break;
        cur = nxt;
        continue;
      }
      if (wrapped) break;
      cur = nxt;
    }
  }

  // Local despike after clipping between p and q: matches full-ring pass order exactly.
  const touched: number[] = [];
  const despikeLocal = (p: number, q: number) => {
    touched.length = 0;
    touched.push(p);
    if (q !== p) touched.push(q);
    let pass: number[] = p === q ? [p] : (p < q ? [p, q] : [q, p]);
    while (aliveCount > 3 && pass.length > 0) {
      let nextPass: number[] | null = null;
      for (let i = 0; i < pass.length && aliveCount > 3; i++) {
        let cur = pass[i];
        while (aliveCount > 3 && alive[cur] && isSpike(cur)) {
          const pv = prev[cur], nv = next[cur];
          const ia = ptIdx[pv], ib = ptIdx[cur], ic = ptIdx[nv];
          if (!same(pts[ia], pts[ib]) && !same(pts[ib], pts[ic])) tris.push([ia, ib, ic]);
          removeNode(cur);
          touched.push(pv, nv);
          if (!nextPass) nextPass = [];
          nextPass.push(pv);
          if (nv > cur) {
            cur = nv;
          } else {
            nextPass.push(nv);
            break;
          }
        }
      }
      if (!nextPass) break;
      nextPass.sort((a, b) => a - b);
      pass = [];
      for (let i = 0; i < nextPass.length; i++) {
        const v = nextPass[i];
        if (alive[v] && (pass.length === 0 || pass[pass.length - 1] !== v)) pass.push(v);
      }
    }
    for (let i = 0; i < touched.length; i++) {
      const u = touched[i];
      if (alive[u]) refreshNode(u);
    }
  };

  // Seed min-heap with all initially convex ears.
  if (aliveCount > 3) {
    let cur = head;
    do {
      refreshNode(cur);
      cur = next[cur];
    } while (cur !== head);
  }

  // Ear clipping over the bridged ring (bridge vertices appear twice; coincident points are ignored).
  let guard = 0;
  while (aliveCount > 3 && guard++ < 100000) {
    let clipped = false;
    while (hLen > 0) {
      const entryVer = hVer[0];
      const u = heapPop();
      if (!alive[u] || entryVer !== ver[u]) continue;
      const p = prev[u], q = next[u];
      const ia = ptIdx[p], ib = ptIdx[u], ic = ptIdx[q];
      const blocker = earBlocker(grid, pts, head, next, ptIdx, ia, ib, ic, eps);
      if (blocker >= 0) {
        const list = waitingOn.get(blocker);
        if (list) list.push(u, entryVer); else waitingOn.set(blocker, [u, entryVer]);
        continue;
      }
      tris.push([ia, ib, ic]);
      removeNode(u);
      despikeLocal(p, q);
      clipped = true;
      break;
    }
    if (clipped) continue;
    // Degenerate leftovers: cut off a (near) zero-area vertex as a degenerate triangle, or give up.
    let deg = -1, cur = head;
    do {
      if (Math.abs(cr(pts[ptIdx[prev[cur]]], pts[ptIdx[cur]], pts[ptIdx[next[cur]]])) <= eps) { deg = cur; break; }
      cur = next[cur];
    } while (cur !== head);
    if (deg < 0) return null;
    const p = prev[deg], q = next[deg];
    tris.push([ptIdx[p], ptIdx[deg], ptIdx[q]]);
    removeNode(deg);
    refreshNode(p);
    if (q !== p) refreshNode(q);
  }
  if (aliveCount === 3) {
    const i0 = ptIdx[head], i1 = ptIdx[next[head]], i2 = ptIdx[next[next[head]]];
    if (!same(pts[i0], pts[i1]) && !same(pts[i1], pts[i2]) && !same(pts[i2], pts[i0])) tris.push([i0, i1, i2]);
  }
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
