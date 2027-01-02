// Points against a facet body (F0, R3.2, upgraded with Kernel12 certified ray-triangle predicate in #6531):
// inside, outside or on it, by the parity of a ray's crossings with its triangles, found through the kernel's
// 30-bit Morton triangle hierarchy (`triangleBvh`, K2; built once per B-rep). `Kernel12` canonical undirected
// edge orientation + Shewchuk exact expansion + global ray-origin SoS tie-breaking makes shared-edge and
// shared-vertex rays watertight without grazing leaks or allocations on the float-filter fast path.
import { type Brep, brepGeometry } from '../brep/brep-core.js';
import type { FacetPatch, Point } from '../types.js';
import { triangleBvh, type TriangleBvh } from './triangle-bvh.js';
import { kernel12RayTriangleFast } from './morton-lbvh.js';
import { len, div3 } from '../core/vec3.js';

export type FacetPointClass = 'inside' | 'outside' | 'on';

/** The triangles of a facet body and the hierarchy over them (K2, D141: the kernel's one triangle hierarchy). */
export type FacetBvh = TriangleBvh;

const built = new WeakMap<Brep, FacetBvh>();
/** The hierarchy over a facet body's triangles (made once per B-rep); refused unless every face is a facet face. */
export function facetBvh(brep: Brep): FacetBvh {
  let b = built.get(brep);
  if (!b) { b = buildFacetBvh(brep); built.set(brep, b); }
  return b;
}

function buildFacetBvh(brep: Brep): FacetBvh {
  let nv = 0, nt = 0;
  for (const f of brep.faces) {
    if (f.surface.kind !== 'facets') brepGeometry(`point classification: only bodies of facet faces yet (face ${f.id} is not one)`);
    nv += f.surface.positions.length / 3; nt += f.surface.indices.length / 3;
  }
  const positions = new Float64Array(3 * nv), indices = new Uint32Array(3 * nt);
  let v0 = 0, t0 = 0;
  for (const f of brep.faces) {
    const F = f.surface as FacetPatch;
    positions.set(F.positions, 3 * v0);
    for (let i = 0; i < F.indices.length; i++) indices[3 * t0 + i] = F.indices[i] + v0;
    v0 += F.positions.length / 3; t0 += F.indices.length / 3;
  }
  return triangleBvh(positions, indices);
}

/** Ray directions (unit, irrational components: not along any axis or common diagonal). */
const DIRECTIONS = [
  [0.5773, 0.6007, 0.5531],
  [-0.4352, 0.7934, 0.4256],
  [0.6913, -0.3418, 0.6366],
].map(d => { const l = len(d); return div3(d, l); });

let stack = new Int32Array(256);

/** Crossings along `d` via `Kernel12`, or `-2` when `(ox, oy, oz)` lies within `tol` of any triangle. */
function castKernel12(b: FacetBvh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tol: number): number {
  const P = b.positions, X = b.indices, ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  let hits = 0, top = 0; stack[top++] = 0;
  while (top) {
    const id = stack[--top], B = 6 * id;
    let t0 = (b.box[B] - tol - ox) * ix, t1 = (b.box[B + 3] + tol - ox) * ix; if (t0 > t1) { const x = t0; t0 = t1; t1 = x; }
    let u0 = (b.box[B + 1] - tol - oy) * iy, u1 = (b.box[B + 4] + tol - oy) * iy; if (u0 > u1) { const x = u0; u0 = u1; u1 = x; }
    let w0 = (b.box[B + 2] - tol - oz) * iz, w1 = (b.box[B + 5] + tol - oz) * iz; if (w0 > w1) { const x = w0; w0 = w1; w1 = x; }
    if (Math.max(t0, u0, w0) > Math.min(t1, u1, w1) || Math.min(t1, u1, w1) < 0) continue;
    if (b.left[id] >= 0) {
      if (top + 2 > stack.length) { const s = new Int32Array(stack.length * 2); s.set(stack); stack = s; }
      stack[top++] = b.left[id]; stack[top++] = b.left[id] + 1; continue;
    }
    for (let i = b.start[id], end = i + b.count[id]; i < end; i++) {
      const t = b.order[i];
      const v0 = X[3 * t], v1 = X[3 * t + 1], v2 = X[3 * t + 2];
      const a = 3 * v0, q = 3 * v1, r = 3 * v2;
      const c = kernel12RayTriangleFast(
        ox, oy, oz, dx, dy, dz,
        v0, P[a], P[a + 1], P[a + 2],
        v1, P[q], P[q + 1], P[q + 2],
        v2, P[r], P[r + 1], P[r + 2],
        tol,
      );
      if (c === -2) return -2;
      if (c !== 0) hits++;
    }
  }
  return hits;
}

/**
 * Whether a point is inside, outside or on a facet body (all its faces facets), to `tolerance` (default 1e-9
 * of the body's size): certified `Kernel12` ray parity with early 2-of-3 consensus; a point within `tolerance`
 * of any triangle is `'on'` the body.
 */
export function classifyPointInFacets(brep: Brep, point: Point | readonly number[], tolerance?: number): FacetPointClass {
  const b = facetBvh(brep), tol = tolerance ?? 1e-9 * b.size;
  let inside = 0, outside = 0;
  for (let i = 0; i < DIRECTIONS.length; i++) {
    const d = DIRECTIONS[i];
    const h = castKernel12(b, point[0], point[1], point[2], d[0], d[1], d[2], tol);
    if (h === -2) return 'on';
    if (h & 1) inside++; else outside++;
    if (inside === 2 || outside === 2) break;
  }
  return inside > outside ? 'inside' : 'outside';
}
