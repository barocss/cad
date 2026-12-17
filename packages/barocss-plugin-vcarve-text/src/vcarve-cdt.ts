/**
 * Constrained Delaunay triangulation (CDT) helpers for medial-axis V-carve engraving.
 */
import { vcarvePointInContours, type VCarveVert2D } from './vcarve-geometry.js';

export function vcarveOrient2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function vcarveInCircleCCW(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  px: number,
  py: number,
): boolean {
  const dxA = ax - px;
  const dyA = ay - py;
  const dxB = bx - px;
  const dyB = by - py;
  const dxC = cx - px;
  const dyC = cy - py;
  const dA = dxA * dxA + dyA * dyA;
  const dB = dxB * dxB + dyB * dyB;
  const dC = dxC * dxC + dyC * dyC;
  const det =
    dxA * (dyB * dC - dyC * dB) -
    dyA * (dxB * dC - dxC * dB) +
    dA * (dxB * dyC - dxC * dyB);
  return det > 1e-12;
}

export function vcarveCircumcenter2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): readonly [number, number] | null {
  const bx1 = bx - ax;
  const by1 = by - ay;
  const cx1 = cx - ax;
  const cy1 = cy - ay;
  const d = 2 * (bx1 * cy1 - by1 * cx1);
  if (Math.abs(d) < 1e-12) return null;
  const b2 = bx1 * bx1 + by1 * by1;
  const c2 = cx1 * cx1 + cy1 * cy1;
  const ux = (cy1 * b2 - by1 * c2) / d;
  const uy = (bx1 * c2 - cx1 * b2) / d;
  return [ax + ux, ay + uy];
}

export function vcarveEdgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function vcarveSegsStrictlyIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = vcarveOrient2(ax, ay, bx, by, cx, cy);
  const o2 = vcarveOrient2(ax, ay, bx, by, dx, dy);
  if ((o1 >= -1e-12 && o2 >= -1e-12) || (o1 <= 1e-12 && o2 <= 1e-12)) return false;
  const o3 = vcarveOrient2(cx, cy, dx, dy, ax, ay);
  const o4 = vcarveOrient2(cx, cy, dx, dy, bx, by);
  if ((o3 >= -1e-12 && o4 >= -1e-12) || (o3 <= 1e-12 && o4 <= 1e-12)) return false;
  return true;
}

function vcarvePointInTriNorm(
  px: number,
  py: number,
  a: VCarveVert2D,
  b: VCarveVert2D,
  c: VCarveVert2D,
  eps = 1e-11,
): boolean {
  return (
    vcarveOrient2(a.nx, a.ny, b.nx, b.ny, px, py) >= -eps &&
    vcarveOrient2(b.nx, b.ny, c.nx, c.ny, px, py) >= -eps &&
    vcarveOrient2(c.nx, c.ny, a.nx, a.ny, px, py) >= -eps
  );
}

function vcarveEarClipChain(
  chain: readonly number[],
  verts: readonly VCarveVert2D[],
): [number, number, number][] {
  const poly = chain.slice();
  const out: [number, number, number][] = [];
  let guard = poly.length * poly.length + 16;
  while (poly.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = poly.length;
    for (let i = 0; i < m; i++) {
      const iPrev = poly[(i - 1 + m) % m];
      const iCurr = poly[i];
      const iNext = poly[(i + 1) % m];
      const a = verts[iPrev];
      const b = verts[iCurr];
      const c = verts[iNext];
      if (vcarveOrient2(a.nx, a.ny, b.nx, b.ny, c.nx, c.ny) <= 1e-12) continue;
      let containsOther = false;
      for (let k = 0; k < m; k++) {
        const vk = poly[k];
        if (vk === iPrev || vk === iCurr || vk === iNext) continue;
        if (vcarvePointInTriNorm(verts[vk].nx, verts[vk].ny, a, b, c, 1e-12)) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) {
        out.push([iPrev, iCurr, iNext]);
        poly.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (poly.length === 3) {
    const a = verts[poly[0]];
    const b = verts[poly[1]];
    const c = verts[poly[2]];
    const o = vcarveOrient2(a.nx, a.ny, b.nx, b.ny, c.nx, c.ny);
    if (o > 1e-12) out.push([poly[0], poly[1], poly[2]]);
    else if (o < -1e-12) out.push([poly[0], poly[2], poly[1]]);
  }
  return out;
}

function vcarveRecoverConstraintEdge(
  tris: [number, number, number][],
  verts: readonly VCarveVert2D[],
  u: number,
  v: number,
): void {
  const targetKey = vcarveEdgeKey(u, v);
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    if (
      vcarveEdgeKey(a, b) === targetKey ||
      vcarveEdgeKey(b, c) === targetKey ||
      vcarveEdgeKey(c, a) === targetKey
    ) {
      return;
    }
  }

  const vu = verts[u];
  const vv = verts[v];
  const crossingIdx: number[] = [];
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    const pairs: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    let crosses = false;
    for (let k = 0; k < 3; k++) {
      const p = pairs[k][0];
      const q = pairs[k][1];
      if (p === u || p === v || q === u || q === v) continue;
      if (vcarveSegsStrictlyIntersect(vu.nx, vu.ny, vv.nx, vv.ny, verts[p].nx, verts[p].ny, verts[q].nx, verts[q].ny)) {
        crosses = true;
        break;
      }
    }
    if (crosses) crossingIdx.push(i);
  }
  if (crossingIdx.length === 0) return;

  const removeSet = new Set(crossingIdx);
  const directedCounts = new Map<string, { readonly a: number; readonly b: number; count: number }>();
  for (let i = 0; i < crossingIdx.length; i++) {
    const [a, b, c] = tris[crossingIdx[i]];
    const pairs: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const ea = pairs[k][0];
      const eb = pairs[k][1];
      const key = vcarveEdgeKey(ea, eb);
      const prev = directedCounts.get(key);
      if (prev) prev.count += 1;
      else directedCounts.set(key, { a: ea, b: eb, count: 1 });
    }
  }

  // Build next-vertex map along the CCW cavity boundary
  const nextByVert = new Map<number, number[]>();
  for (const e of directedCounts.values()) {
    if (e.count !== 1) continue;
    let list = nextByVert.get(e.a);
    if (!list) {
      list = [];
      nextByVert.set(e.a, list);
    }
    list.push(e.b);
  }

  const tracePath = (start: number, stop: number): number[] | null => {
    const path = [start];
    const visited = new Set<number>([start]);
    let cur = start;
    let guard = directedCounts.size + 4;
    while (cur !== stop && guard-- > 0) {
      const nexts = nextByVert.get(cur);
      if (!nexts || nexts.length === 0) return null;
      let picked = -1;
      for (let i = 0; i < nexts.length; i++) {
        const cand = nexts[i];
        if (cand === stop || !visited.has(cand)) {
          picked = cand;
          break;
        }
      }
      if (picked < 0) return null;
      path.push(picked);
      visited.add(picked);
      cur = picked;
    }
    return cur === stop ? path : null;
  };

  const upper = tracePath(u, v);
  const lower = tracePath(v, u);
  if (!upper || !lower) return;

  const kept: [number, number, number][] = [];
  for (let i = 0; i < tris.length; i++) {
    if (!removeSet.has(i)) kept.push(tris[i]);
  }
  tris.length = 0;
  for (let i = 0; i < kept.length; i++) tris.push(kept[i]);

  const upperTris = vcarveEarClipChain(upper, verts);
  const lowerTris = vcarveEarClipChain(lower, verts);
  for (let i = 0; i < upperTris.length; i++) tris.push(upperTris[i]);
  for (let i = 0; i < lowerTris.length; i++) tris.push(lowerTris[i]);
}

export function vcarveLawsonFlipPass(
  tris: [number, number, number][],
  verts: readonly VCarveVert2D[],
  constrainedEdges: ReadonlySet<string>,
): void {
  const maxPasses = 12;
  for (let pass = 0; pass < maxPasses; pass++) {
    const edgeToTris = new Map<string, { readonly tIdx: number; readonly opp: number; readonly a: number; readonly b: number }[]>();
    for (let ti = 0; ti < tris.length; ti++) {
      const [i0, i1, i2] = tris[ti];
      const edges: readonly [number, number, number][] = [
        [i0, i1, i2],
        [i1, i2, i0],
        [i2, i0, i1],
      ];
      for (let k = 0; k < 3; k++) {
        const [a, b, opp] = edges[k];
        const key = vcarveEdgeKey(a, b);
        if (constrainedEdges.has(key)) continue;
        let list = edgeToTris.get(key);
        if (!list) {
          list = [];
          edgeToTris.set(key, list);
        }
        list.push({ tIdx: ti, opp, a, b });
      }
    }

    let flippedAny = false;
    const touched = new Set<number>();
    for (const pair of edgeToTris.values()) {
      if (pair.length !== 2) continue;
      const e1 = pair[0];
      const e2 = pair[1];
      if (touched.has(e1.tIdx) || touched.has(e2.tIdx)) continue;
      // e1 has CCW triangle (a, b, c) and e2 has CCW triangle (b, a, d)
      const a = e1.a;
      const b = e1.b;
      const c = e1.opp;
      const d = e2.opp;
      if (c === d) continue;
      const va = verts[a];
      const vb = verts[b];
      const vc = verts[c];
      const vd = verts[d];
      // Verify strict quad convexity before flipping (a, b) -> (c, d)
      const o1 = vcarveOrient2(vc.nx, vc.ny, vd.nx, vd.ny, vb.nx, vb.ny);
      const o2 = vcarveOrient2(vd.nx, vd.ny, vc.nx, vc.ny, va.nx, va.ny);
      if (o1 <= 1e-12 || o2 <= 1e-12) continue;
      if (vcarveInCircleCCW(va.nx, va.ny, vb.nx, vb.ny, vc.nx, vc.ny, vd.nx, vd.ny)) {
        tris[e1.tIdx] = [c, d, b];
        tris[e2.tIdx] = [d, c, a];
        touched.add(e1.tIdx);
        touched.add(e2.tIdx);
        flippedAny = true;
      }
    }
    if (!flippedAny) break;
  }
}

export function vcarveBuildConstrainedDelaunay2D(
  verts: VCarveVert2D[],
  constraints: readonly (readonly [number, number])[],
  contours: readonly (readonly (readonly [number, number])[])[],
): [number, number, number][] {
  const nB = verts.length;
  // Append 3 super-triangle vertices in normalized [0, 1]^2 coordinates
  const super0 = nB;
  const super1 = nB + 1;
  const super2 = nB + 2;
  verts.push(
    { x: 0, y: 0, nx: -5, ny: -5, isBoundary: false },
    { x: 0, y: 0, nx: 15, ny: -5, isBoundary: false },
    { x: 0, y: 0, nx: 5, ny: 15, isBoundary: false },
  );

  const tris: [number, number, number][] = [[super0, super1, super2]];

  for (let pi = 0; pi < nB; pi++) {
    const p = verts[pi];
    const bad: number[] = [];
    for (let ti = 0; ti < tris.length; ti++) {
      const [i0, i1, i2] = tris[ti];
      if (vcarveInCircleCCW(verts[i0].nx, verts[i0].ny, verts[i1].nx, verts[i1].ny, verts[i2].nx, verts[i2].ny, p.nx, p.ny)) {
        bad.push(ti);
      }
    }
    if (bad.length === 0) {
      for (let ti = 0; ti < tris.length; ti++) {
        const [i0, i1, i2] = tris[ti];
        if (vcarvePointInTriNorm(p.nx, p.ny, verts[i0], verts[i1], verts[i2])) {
          bad.push(ti);
          break;
        }
      }
    }
    if (bad.length === 0) continue;

    const badSet = new Set(bad);
    const edgeCounts = new Map<string, { readonly a: number; readonly b: number; count: number }>();
    for (let bi = 0; bi < bad.length; bi++) {
      const [i0, i1, i2] = tris[bad[bi]];
      const pairs: readonly [number, number][] = [
        [i0, i1],
        [i1, i2],
        [i2, i0],
      ];
      for (let k = 0; k < 3; k++) {
        const ea = pairs[k][0];
        const eb = pairs[k][1];
        const key = vcarveEdgeKey(ea, eb);
        const prev = edgeCounts.get(key);
        if (prev) prev.count += 1;
        else edgeCounts.set(key, { a: ea, b: eb, count: 1 });
      }
    }

    const nextTris: [number, number, number][] = [];
    for (let ti = 0; ti < tris.length; ti++) {
      if (!badSet.has(ti)) nextTris.push(tris[ti]);
    }
    for (const e of edgeCounts.values()) {
      if (e.count !== 1) continue;
      const o = vcarveOrient2(verts[e.a].nx, verts[e.a].ny, verts[e.b].nx, verts[e.b].ny, p.nx, p.ny);
      if (o > 1e-13) {
        nextTris.push([e.a, e.b, pi]);
      }
    }
    tris.length = 0;
    for (let ti = 0; ti < nextTris.length; ti++) tris.push(nextTris[ti]);
  }

  // Recover every boundary constraint segment (outer + all inner holes)
  const constrainedSet = new Set<string>();
  for (let ci = 0; ci < constraints.length; ci++) {
    const [u, v] = constraints[ci];
    constrainedSet.add(vcarveEdgeKey(u, v));
    vcarveRecoverConstraintEdge(tris, verts, u, v);
  }

  // Remove super-triangle vertices and filter strictly to triangles inside `contours`
  verts.length = nB;
  const interior: [number, number, number][] = [];
  for (let ti = 0; ti < tris.length; ti++) {
    const [i0, i1, i2] = tris[ti];
    if (i0 >= nB || i1 >= nB || i2 >= nB) continue;
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const area2 = vcarveOrient2(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (Math.abs(area2) <= 1e-10) continue;
    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    if (!vcarvePointInContours(cx, cy, contours)) continue;
    interior.push(area2 > 0 ? [i0, i1, i2] : [i0, i2, i1]);
  }

  vcarveLawsonFlipPass(interior, verts, constrainedSet);
  return interior;
}

export function vcarveInsertInteriorPoint(
  tris: [number, number, number][],
  verts: VCarveVert2D[],
  constrainedEdges: ReadonlySet<string>,
  pt: VCarveVert2D,
): number {
  let hostIdx = -1;
  for (let ti = 0; ti < tris.length; ti++) {
    const [i0, i1, i2] = tris[ti];
    if (vcarvePointInTriNorm(pt.nx, pt.ny, verts[i0], verts[i1], verts[i2], 1e-10)) {
      hostIdx = ti;
      break;
    }
  }
  if (hostIdx < 0) return -1;

  const [i0, i1, i2] = tris[hostIdx];
  const triVerts: readonly [number, number, number] = [i0, i1, i2];
  // Check whether `pt` lies on one of the triangle's 3 edges
  for (let k = 0; k < 3; k++) {
    const a = triVerts[k];
    const b = triVerts[(k + 1) % 3];
    const c = triVerts[(k + 2) % 3];
    const va = verts[a];
    const vb = verts[b];
    const eLen = Math.hypot(vb.nx - va.nx, vb.ny - va.ny);
    if (eLen < 1e-12) continue;
    const o = Math.abs(vcarveOrient2(va.nx, va.ny, vb.nx, vb.ny, pt.nx, pt.ny));
    if (o / eLen < 1e-6) {
      const key = vcarveEdgeKey(a, b);
      if (constrainedEdges.has(key)) return -1;
      // Find adjacent interior triangle sharing edge (b, a)
      let oppIdx = -1;
      let oppVert = -1;
      for (let ti = 0; ti < tris.length; ti++) {
        if (ti === hostIdx) continue;
        const t = tris[ti];
        for (let m = 0; m < 3; m++) {
          if (t[m] === b && t[(m + 1) % 3] === a) {
            oppIdx = ti;
            oppVert = t[(m + 2) % 3];
            break;
          }
        }
        if (oppIdx >= 0) break;
      }
      if (oppIdx < 0) return -1;
      const pIdx = verts.length;
      verts.push(pt);
      tris[hostIdx] = [a, pIdx, c];
      tris.push([pIdx, b, c]);
      tris[oppIdx] = [b, pIdx, oppVert];
      tris.push([pIdx, a, oppVert]);
      return pIdx;
    }
  }

  // Strictly interior to `hostIdx`: split into 3 CCW triangles
  const pIdx = verts.length;
  verts.push(pt);
  tris[hostIdx] = [i0, i1, pIdx];
  tris.push([i1, i2, pIdx]);
  tris.push([i2, i0, pIdx]);
  return pIdx;
}

// ─── Public API 2: True 3D Medial-Axis V-Carve Engraving ─────────────────────

/**
 * Generates a true 3D Medial-Axis V-Bit engraving trough B-Rep with sharp-cornered chiseled
 * ramps from closed 2D glyph contours (outer + optional inner hole contours), mapped onto
 * either a planar or curved NURBS face.
 */
