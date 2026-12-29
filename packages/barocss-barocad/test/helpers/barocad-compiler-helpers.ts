import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { bodyKey, emptyDoc, prefixDoc, type ModelNode, type StudioDoc, type SweepCurvePath } from '@barocss/cad-model/doc';

export const BUGATTI_MULTI_PART = `
param len = 180 [120..260]
param width = 84 [60..120]
param wheelbase = 104 [80..150]
param wheel_r = 16 [10..24]
param wheel_w = 12 [8..18]

material paint base="#0b3d91" metalness=0.82 roughness=0.22
material rubber base="#1f2937" metalness=0.05 roughness=0.78
material alloy base="#d1d5db" metalness=0.92 roughness=0.20

render:
  look dark-rim
  exposure 1.12
  rim 0.85
  roughness 0.25
  camera iso

part chassis material=paint:
  sketch side on xz:
    polygon [[-90,10], [-82,28], [-30,34], [15,48], [62,36], [90,18], [90,10]]
  extrude hull from side depth=width symmetric=true
  box rear_wing size=[14, width*0.92, 4] at=[-78, 0, 44] material=rubber

part wheel:
  cylinder tire r=wheel_r h=wheel_w axis=y material=rubber
  cylinder rim r=wheel_r*0.62 h=wheel_w+1 axis=y material=alloy

place wheel as wheel_fl at=[wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_fr at=[wheelbase/2, -width/2+4, wheel_r]
place wheel as wheel_rl at=[-wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_rr at=[-wheelbase/2, -width/2+4, wheel_r]
check wheel_r * 2 < len * 0.4
`;

/** Independent Cox-de Boor rational NURBS evaluator for quantitative curve & C1 velocity assertions. */
export function evalRationalNurbs3D(path: SweepCurvePath, uRaw: number): [number, number, number] {
  const p = path.degree;
  const U = path.knots;
  const P = path.controlPoints;
  const W = path.weights;
  const n = P.length - 1;
  const u = Math.max(U[0], Math.min(U[U.length - 1], uRaw));
  if (u <= U[p]) return [P[0][0], P[0][1], P[0][2]];
  if (u >= U[n + 1]) return [P[n][0], P[n][1], P[n][2]];

  let span = p;
  for (let i = p; i <= n; i++) {
    if (u >= U[i] && u < U[i + 1]) {
      span = i;
      break;
    }
  }
  // De Boor in 4D homogeneous space [w*x, w*y, w*z, w]
  const d: [number, number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const w = W[idx];
    d.push([w * P[idx][0], w * P[idx][1], w * P[idx][2], w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = span - p + j;
      const denom = U[i + p - r + 1] - U[i];
      const alpha = denom > 0 ? (u - U[i]) / denom : 0;
      d[j] = [
        (1 - alpha) * d[j - 1][0] + alpha * d[j][0],
        (1 - alpha) * d[j - 1][1] + alpha * d[j][1],
        (1 - alpha) * d[j - 1][2] + alpha * d[j][2],
        (1 - alpha) * d[j - 1][3] + alpha * d[j][3],
      ];
    }
  }
  const hw = d[p][3];
  return [d[p][0] / hw, d[p][1] / hw, d[p][2] / hw];
}

export function countNonManifoldMeshEdges(indices: Uint32Array, positions: Float32Array | Float64Array): {
  boundaryEdges: number;
  nonManifoldEdges: number;
} {
  // Weld vertices within 1e-5 mm using 27-neighbor buckets so straddling coordinates never split.
  const tol = 1e-5;
  const tol2 = tol * tol;
  const buckets = new Map<string, number[]>();
  const canonPts: [number, number, number][] = [];
  const vertToCanon = new Int32Array(positions.length / 3);
  for (let v = 0; v < vertToCanon.length; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const bx = Math.floor(x / tol);
    const by = Math.floor(y / tol);
    const bz = Math.floor(z / tol);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) {
      for (let dy = -1; dy <= 1 && found < 0; dy++) {
        for (let dz = -1; dz <= 1 && found < 0; dz++) {
          const list = buckets.get(`${bx + dx},${by + dy},${bz + dz}`);
          if (!list) continue;
          for (const cid of list) {
            const cp = canonPts[cid];
            const d2 = (cp[0] - x) ** 2 + (cp[1] - y) ** 2 + (cp[2] - z) ** 2;
            if (d2 <= tol2) {
              found = cid;
              break;
            }
          }
        }
      }
    }
    if (found < 0) {
      found = canonPts.length;
      canonPts.push([x, y, z]);
      const key = `${bx},${by},${bz}`;
      const list = buckets.get(key);
      if (list) list.push(found);
      else buckets.set(key, [found]);
    }
    vertToCanon[v] = found;
  }

  const edgeIncidence = new Map<string, number>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = vertToCanon[indices[t]];
    const b = vertToCanon[indices[t + 1]];
    const c = vertToCanon[indices[t + 2]];
    if (a === b || b === c || c === a) continue;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeIncidence.set(k, (edgeIncidence.get(k) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeIncidence.values()) {
    if (count < 2) boundaryEdges++;
    else if (count > 2) nonManifoldEdges++;
  }
  return { boundaryEdges, nonManifoldEdges };
}

/**
 * Evaluates the exact 3D B-Rep Boolean intersection volume between two bodies in a `StudioDoc`
 * by appending an isolated `{ kind: 'intersect' }` node and evaluating the resulting B-Rep solid.
 * Disjoint 3D solids return `0` volume.
 */
export function computePairBrepIntersectionVolume(doc: StudioDoc, bodyKeyA: string, bodyKeyB: string): number {
  const findNodeIdxForKey = (targetKey: string): number => {
    for (let i = 0; i < doc.nodes.length; i++) {
      if (bodyKey({ node: i, side: 'solid' }, doc.nodes) === targetKey) return i;
    }
    throw new Error(`Could not locate node index for bodyKey "${targetKey}"`);
  };
  const idxA = findNodeIdxForKey(bodyKeyA);
  const idxB = findNodeIdxForKey(bodyKeyB);
  const intersectNode: ModelNode = {
    id: `n${doc.nodes.length}`,
    kind: 'intersect',
    left: { node: idxA, side: 'solid' },
    right: { node: idxB, side: 'solid' },
  };
  const nextNodes = [...doc.nodes, intersectNode];
  const probeDoc = prefixDoc({ ...emptyDoc(), parameters: doc.parameters, nodes: nextNodes }, nextNodes.length);
  const probeKey = bodyKey({ node: nextNodes.length - 1, side: 'solid' }, probeDoc.nodes);
  const ev = evaluateDoc(probeDoc, 1);
  assert.equal(ev.ok, true, `B-Rep intersect evaluation failed between "${bodyKeyA}" and "${bodyKeyB}"`);
  if (!ev.ok) return 0;
  const hit = ev.bodies.find((b) => b.key === probeKey);
  if (!hit) return 0;
  return hit.volume ?? 0;
}

/**
 * Extracts the ordered 2D outer boundary polygon at the top cap (`z = zTop`) of an XY-extruded gear mesh
 * and computes exact signed 2D clearance (negative = penetration/overlap, positive = backlash gap) between two gears.
 */
export function extractTopCapOuterRing2D(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  cx: number,
  cy: number,
  zTop: number,
  minRadius: number,
): [number, number][] {
  // Collect boundary directed edges of top-cap triangles (`z ≈ zTop`, radial distance >= minRadius).
  const zTol = 1e-3;
  const pts: [number, number][] = [];
  const getPtIdx = (x: number, y: number): number => {
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - x, pts[i][1] - y) <= 1e-5) return i;
    }
    const idx = pts.length;
    pts.push([x, y]);
    return idx;
  };
  const directedEdges = new Map<string, [number, number]>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    if (
      Math.abs(positions[i0 + 2] - zTop) > zTol ||
      Math.abs(positions[i1 + 2] - zTop) > zTol ||
      Math.abs(positions[i2 + 2] - zTop) > zTol
    ) {
      continue;
    }
    const v0 = getPtIdx(positions[i0], positions[i0 + 1]);
    const v1 = getPtIdx(positions[i1], positions[i1 + 1]);
    const v2 = getPtIdx(positions[i2], positions[i2 + 1]);
    for (const [a, b] of [[v0, v1], [v1, v2], [v2, v0]] as const) {
      if (a === b) continue;
      const revKey = `${b}->${a}`;
      if (directedEdges.has(revKey)) {
        directedEdges.delete(revKey);
      } else {
        directedEdges.set(`${a}->${b}`, [a, b]);
      }
    }
  }
  const nextOf = new Map<number, number>();
  for (const [a, b] of directedEdges.values()) {
    const ra = Math.hypot(pts[a][0] - cx, pts[a][1] - cy);
    const rb = Math.hypot(pts[b][0] - cx, pts[b][1] - cy);
    if (ra >= minRadius && rb >= minRadius) {
      nextOf.set(a, b);
    }
  }
  const start = nextOf.keys().next().value;
  if (start === undefined) return [];
  const ring: [number, number][] = [];
  let cur: number | undefined = start;
  const seen = new Set<number>();
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    ring.push(pts[cur]);
    cur = nextOf.get(cur);
  }
  return ring;
}

export function minSignedClearanceBetweenPolygons2D(
  polyA: readonly [number, number][],
  polyB: readonly [number, number][],
): number {
  const pointInPoly = (p: readonly [number, number], poly: readonly [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  const signedDistToPoly = (p: readonly [number, number], poly: readonly [number, number][]): number => {
    let minD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-18 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq)) : 0;
      const d = Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
      if (d < minD) minD = d;
    }
    return pointInPoly(p, poly) ? -minD : minD;
  };
  let worst = Infinity;
  for (const p of polyA) {
    const sd = signedDistToPoly(p, polyB);
    if (sd < worst) worst = sd;
  }
  for (const p of polyB) {
    const sd = signedDistToPoly(p, polyA);
    if (sd < worst) worst = sd;
  }
  return worst;
}
