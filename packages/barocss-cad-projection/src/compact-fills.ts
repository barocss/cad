import type { ProjectedXY } from '@barocss/cad';

/**
 * Exact directed-edge cancellation for same-color CCW fill polygons under SVG
 * `fill-rule="nonzero"`.
 *
 * Every closed polygon balances in-degree and out-degree at each vertex.
 * Canceling exact opposite directed edges (A -> B) and (B -> A) preserves
 * vertex balance and leaves the exact same winding number at every point in R^2
 * while eliminating shared interior mesh edges.
 */
export function compactFillPolygons(polygons: readonly (readonly ProjectedXY[])[]): ProjectedXY[][] {
  for (let pi = 0; pi < polygons.length; pi++) {
    const poly = polygons[pi];
    for (let vi = 0; vi < poly.length; vi++) {
      const p = poly[vi];
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        throw new RangeError(
          `compactFillPolygons: polygon #${pi} vertex #${vi} has non-finite coordinate (${String(p[0])}, ${String(p[1])})`,
        );
      }
    }
  }
  if (polygons.length <= 1) return polygons.map(p => p.slice());

  const pointKey = (p: ProjectedXY) => `${Object.is(p[0], -0) ? 0 : p[0]},${Object.is(p[1], -0) ? 0 : p[1]}`;
  const pointsByKey = new Map<string, ProjectedXY>();
  const edgeNet = new Map<string, { a: string; b: string; count: number }>();

  for (const poly of polygons) {
    const n = poly.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      const ka = pointKey(a), kb = pointKey(b);
      if (ka === kb) continue;
      if (!pointsByKey.has(ka)) pointsByKey.set(ka, a);
      if (!pointsByKey.has(kb)) pointsByKey.set(kb, b);
      const forward = ka < kb;
      const key = forward ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = edgeNet.get(key);
      if (existing) {
        existing.count += forward ? 1 : -1;
      } else {
        edgeNet.set(key, { a: forward ? ka : kb, b: forward ? kb : ka, count: forward ? 1 : -1 });
      }
    }
  }

  // Build outgoing adjacency lists from all surviving net directed edges.
  const outgoing = new Map<string, string[]>();
  let totalEdges = 0;
  for (const entry of edgeNet.values()) {
    if (entry.count === 0) continue;
    const from = entry.count > 0 ? entry.a : entry.b;
    const to = entry.count > 0 ? entry.b : entry.a;
    const copies = Math.abs(entry.count);
    let list = outgoing.get(from);
    if (!list) outgoing.set(from, list = []);
    for (let c = 0; c < copies; c++) {
      list.push(to);
      totalEdges++;
    }
  }

  if (totalEdges === 0) return [];

  // Trace closed cycles; at branch vertices choose the edge turning closest to straight.
  const loops: ProjectedXY[][] = [];
  for (const [startKey, startNeighbors] of outgoing) {
    while (startNeighbors.length > 0) {
      const loopKeys: string[] = [startKey];
      let prevKey = startKey;
      let currKey = startNeighbors.pop()!;
      while (currKey !== startKey) {
        loopKeys.push(currKey);
        const nextList = outgoing.get(currKey);
        if (!nextList || nextList.length === 0) {
          // Malformed non-closed input; fall back safely to original polygons.
          return polygons.map(p => p.slice());
        }
        let pick = nextList.length - 1;
        if (nextList.length > 1) {
          const pPrev = pointsByKey.get(prevKey)!;
          const pCurr = pointsByKey.get(currKey)!;
          const inX = pCurr[0] - pPrev[0], inY = pCurr[1] - pPrev[1];
          const inLen = Math.hypot(inX, inY);
          let bestDot = -Infinity;
          for (let j = 0; j < nextList.length; j++) {
            const pNext = pointsByKey.get(nextList[j])!;
            const outX = pNext[0] - pCurr[0], outY = pNext[1] - pCurr[1];
            const outLen = Math.hypot(outX, outY);
            const score = inLen > 0 && outLen > 0 ? (inX * outX + inY * outY) / (inLen * outLen) : -1;
            if (score > bestDot) { bestDot = score; pick = j; }
          }
        }
        prevKey = currKey;
        currKey = nextList[pick];
        nextList[pick] = nextList[nextList.length - 1];
        nextList.pop();
      }
      if (loopKeys.length >= 3) {
        const simplified = simplifyExactCollinear(loopKeys.map(k => pointsByKey.get(k)!));
        if (simplified.length >= 3) loops.push(simplified);
      }
    }
  }
  return loops;
}

/** Drop intermediate vertices that lie strictly collinear between their neighbors. */
function simplifyExactCollinear(loop: ProjectedXY[]): ProjectedXY[] {
  const n = loop.length;
  if (n <= 3) return loop;
  const out: ProjectedXY[] = [];
  for (let i = 0; i < n; i++) {
    const prev = loop[(i - 1 + n) % n];
    const curr = loop[i];
    const next = loop[(i + 1) % n];
    const ux = curr[0] - prev[0], uy = curr[1] - prev[1];
    const vx = next[0] - curr[0], vy = next[1] - curr[1];
    const cross = ux * vy - uy * vx;
    const dot = ux * vx + uy * vy;
    const scale = (Math.abs(ux) + Math.abs(uy)) * (Math.abs(vx) + Math.abs(vy));
    if (dot > 0 && Math.abs(cross) <= 16 * Number.EPSILON * scale) continue;
    out.push(curr);
  }
  return out.length >= 3 ? out : loop;
}

/** Compactly format a coordinate rounded to `decimals` fractional digits without trailing zeros. */
export function compactCoord(value: number, decimals: number): string {
  if (!Number.isFinite(value)) {
    throw new RangeError(`compactCoord value must be finite (received ${String(value)})`);
  }
  if (!Number.isFinite(decimals) || !Number.isInteger(decimals) || decimals < 0 || decimals > 20) {
    throw new RangeError(`compactCoord decimals must be an integer in [0, 20] (received ${String(decimals)})`);
  }
  const rounded = Object.is(value, -0) ? 0 : Number(value.toFixed(decimals));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** Choose fractional digits so SVG fill error stays under 0.01 screen pixels. */
export function compactDecimalsForScale(scale: number): number {
  if (!(scale > 0) || !Number.isFinite(scale)) return 4;
  return Math.max(0, Math.min(6, Math.ceil(Math.log10(scale * 100))));
}
