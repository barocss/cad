/**
 * Geometry, surface-mapping, and faceted B-rep builders for medial-axis V-carve engraving.
 */
import {
  buildBrep,
  type Brep,
  type BrepCheckReport,
  type BrepFaceInput,
  type Curve,
  type PlainPoint,
  type Surface,
} from '@barocss/cad';
import { eqSurfEvaluateKernelSurface, eqSurfFail } from './equation-surface-3d.js';

// ─── Public Types: True 3D Medial-Axis V-Carve Engraving ─────────────────────

export type VCarveSurfaceTarget =
  | { readonly kind: 'planar'; readonly zOffsetMM?: number }
  | {
      readonly kind: 'nurbs';
      readonly surface: Surface;
      readonly uBounds?: readonly [number, number];
      readonly vBounds?: readonly [number, number];
      /** Optional normal flip flag (`true` reverses the coherent `du × dv` engraving normal). */
      readonly flipNormal?: boolean;
    };

export interface MedialAxisVCarveRequest {
  readonly id?: string;
  /** Closed 2D glyph/artwork contours in mm (first is outer CCW, optional subsequent rings). */
  readonly contours: readonly (readonly (readonly [number, number])[])[];
  /** Included V-bit cutter angle in degrees (e.g. 60, 90, 120). */
  readonly vBitAngleDeg: number;
  /** Optional flat-bottom depth cap in mm (limits carve depth on wide strokes). */
  readonly maxDepthMM?: number;
  /** Optional curved or planar target surface to engrave onto. */
  readonly targetSurface?: VCarveSurfaceTarget;
  /** Interior medial-axis sampling spacing in mm (defaults to adaptive stroke resolution). */
  readonly medialStepMM?: number;
  /** Maximum sharp-corner interior angle in degrees to classify as a chiseled corner tip (default 155). */
  readonly sharpCornerAngleDeg?: number;
}

export interface VCarveMedialNode {
  readonly point2D: readonly [number, number];
  readonly inscribedRadiusMM: number;
  readonly carveDepthMM: number;
  readonly point3D: readonly [number, number, number];
  readonly isSharpCornerTip: boolean;
}

export interface VCarveTroughMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
}

export interface MedialAxisVCarveResult {
  readonly brep: Brep;
  readonly medialSpine: readonly VCarveMedialNode[];
  readonly sharpCornerCount: number;
  readonly maxCarveDepthMM: number;
  readonly removedVolumeEstimateMM3: number;
  readonly troughMesh: VCarveTroughMesh;
  readonly valid: boolean;
  readonly checkReport: BrepCheckReport;
}

// ─── Medial-Axis V-Carve Helpers ─────────────────────────────────────────────

export interface VCarveEdge2D {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly contourIdx: number;
  readonly edgeIdx: number;
}

export function vcarveSignedArea(ring: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    a += ring[i][0] * ring[j][1] - ring[j][0] * ring[i][1];
  }
  return 0.5 * a;
}

function vcarvePointInRing(px: number, py: number, ring: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-30) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function vcarvePointInContours(
  px: number,
  py: number,
  contours: readonly (readonly (readonly [number, number])[])[],
): boolean {
  let insideCount = 0;
  for (let c = 0; c < contours.length; c++) {
    if (vcarvePointInRing(px, py, contours[c])) insideCount++;
  }
  return (insideCount & 1) === 1;
}

function vcarvePointToSegDist(px: number, py: number, e: VCarveEdge2D): number {
  const dx = e.x1 - e.x0;
  const dy = e.y1 - e.y0;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return Math.hypot(px - e.x0, py - e.y0);
  let t = ((px - e.x0) * dx + (py - e.y0) * dy) / len2;
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return Math.hypot(px - (e.x0 + t * dx), py - (e.y0 + t * dy));
}

export function vcarveMinDistToEdges(px: number, py: number, edges: readonly VCarveEdge2D[]): number {
  let best = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const d = vcarvePointToSegDist(px, py, edges[i]);
    if (d < best) best = d;
  }
  return best;
}

function vcarveValidateUvBounds(
  bounds: readonly [number, number],
  label: string,
  knotDomain?: readonly [number, number],
): readonly [number, number] {
  if (
    !Array.isArray(bounds)
    || bounds.length !== 2
    || typeof bounds[0] !== 'number'
    || typeof bounds[1] !== 'number'
    || !Number.isFinite(bounds[0])
    || !Number.isFinite(bounds[1])
    || bounds[1] <= bounds[0]
  ) {
    eqSurfFail(`${label} must be finite [min, max] with max > min`);
  }
  if (knotDomain) {
    const [kMin, kMax] = knotDomain;
    if (!Number.isFinite(kMin) || !Number.isFinite(kMax) || kMax <= kMin) {
      eqSurfFail(`${label} NURBS knot domain must be finite [min, max] with max > min`);
    }
    const domainTol = 1e-9;
    if (bounds[0] < kMin - domainTol || bounds[1] > kMax + domainTol) {
      eqSurfFail(
        `${label} [${bounds[0]}, ${bounds[1]}] lies outside NURBS surface knot domain [${kMin}, ${kMax}]`,
      );
    }
  }
  return bounds;
}

export function vcarveValidateTargetSurface(target: VCarveSurfaceTarget): void {
  if (!target || typeof target !== 'object') {
    eqSurfFail('targetSurface must be a valid planar or nurbs target');
  }
  if (target.kind === 'planar') {
    if (
      target.zOffsetMM !== undefined
      && (typeof target.zOffsetMM !== 'number' || !Number.isFinite(target.zOffsetMM))
    ) {
      eqSurfFail('targetSurface.zOffsetMM must be a finite number');
    }
    return;
  }
  if (target.kind === 'nurbs') {
    const surf = target.surface;
    if (
      !surf
      || !Array.isArray(surf.knotsU)
      || surf.knotsU.length < 2
      || !Array.isArray(surf.knotsV)
      || surf.knotsV.length < 2
      || !Array.isArray(surf.controlPoints)
      || surf.controlPoints.length < 2
      || !Array.isArray(surf.controlPoints[0])
      || surf.controlPoints[0].length < 2
    ) {
      eqSurfFail('targetSurface.surface must be a valid NURBS surface');
    }
    const uDomain: readonly [number, number] = [surf.knotsU[0], surf.knotsU[surf.knotsU.length - 1]];
    const vDomain: readonly [number, number] = [surf.knotsV[0], surf.knotsV[surf.knotsV.length - 1]];
    const uBounds: readonly [number, number] = target.uBounds ?? uDomain;
    const vBounds: readonly [number, number] = target.vBounds ?? vDomain;
    vcarveValidateUvBounds(uBounds, 'targetSurface.uBounds', uDomain);
    vcarveValidateUvBounds(vBounds, 'targetSurface.vBounds', vDomain);
    return;
  }
  eqSurfFail(`Unsupported targetSurface.kind '${String((target as { kind?: unknown }).kind)}'`);
}

function vcarveSampleSurfaceNormal(
  surface: Surface,
  u: number,
  v: number,
  uBounds: readonly [number, number],
  vBounds: readonly [number, number],
): PlainPoint | null {
  vcarveValidateUvBounds(uBounds, 'uBounds');
  vcarveValidateUvBounds(vBounds, 'vBounds');
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    eqSurfFail('Surface normal sample coordinates (u, v) must be finite');
  }
  const du = (uBounds[1] - uBounds[0]) * 1e-4;
  const dv = (vBounds[1] - vBounds[0]) * 1e-4;
  const u1 = Math.min(uBounds[1], u + du);
  const u0 = Math.max(uBounds[0], u - du);
  const v1 = Math.min(vBounds[1], v + dv);
  const v0 = Math.max(vBounds[0], v - dv);
  const pu1 = eqSurfEvaluateKernelSurface(surface, u1, v);
  const pu0 = eqSurfEvaluateKernelSurface(surface, u0, v);
  const pv1 = eqSurfEvaluateKernelSurface(surface, u, v1);
  const pv0 = eqSurfEvaluateKernelSurface(surface, u, v0);
  const tx = pu1[0] - pu0[0];
  const ty = pu1[1] - pu0[1];
  const tz = pu1[2] - pu0[2];
  const bx = pv1[0] - pv0[0];
  const by = pv1[1] - pv0[1];
  const bz = pv1[2] - pv0[2];
  const nx = ty * bz - tz * by;
  const ny = tz * bx - tx * bz;
  const nz = tx * by - ty * bx;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-12) return null;
  return [nx / nLen, ny / nLen, nz / nLen];
}

export function vcarveMapTo3D(
  x: number,
  y: number,
  depthMM: number,
  target: VCarveSurfaceTarget,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): PlainPoint {
  if (target.kind === 'planar') {
    const z0 = target.zOffsetMM ?? 0;
    return [x, y, z0 - depthMM];
  }
  const uDomain: readonly [number, number] = [
    target.surface.knotsU[0],
    target.surface.knotsU[target.surface.knotsU.length - 1],
  ];
  const vDomain: readonly [number, number] = [
    target.surface.knotsV[0],
    target.surface.knotsV[target.surface.knotsV.length - 1],
  ];
  const uBounds = vcarveValidateUvBounds(
    target.uBounds ?? uDomain,
    'targetSurface.uBounds',
    uDomain,
  );
  const vBounds = vcarveValidateUvBounds(
    target.vBounds ?? vDomain,
    'targetSurface.vBounds',
    vDomain,
  );
  const sx = Math.max(1e-9, maxX - minX);
  const sy = Math.max(1e-9, maxY - minY);
  const tu = Math.min(1, Math.max(0, (x - minX) / sx));
  const tv = Math.min(1, Math.max(0, (y - minY) / sy));
  const u = Math.min(uDomain[1], Math.max(uDomain[0], uBounds[0] + (uBounds[1] - uBounds[0]) * tu));
  const v = Math.min(vDomain[1], Math.max(vDomain[0], vBounds[0] + (vBounds[1] - vBounds[0]) * tv));
  const p = eqSurfEvaluateKernelSurface(target.surface, u, v);

  // Use the coherent parametric surface normal `du × dv` without any discontinuous `nz >= 0` sign flip (#3700).
  let unitN = vcarveSampleSurfaceNormal(target.surface, u, v, uBounds, vBounds);
  if (!unitN) {
    // At a degenerate pole/boundary, nudge slightly inward toward domain center for coherent limiting normal.
    const uMid = 0.5 * (uBounds[0] + uBounds[1]);
    const vMid = 0.5 * (vBounds[0] + vBounds[1]);
    unitN = vcarveSampleSurfaceNormal(
      target.surface,
      u + (uMid - u) * 1e-3,
      v + (vMid - v) * 1e-3,
      uBounds,
      vBounds,
    );
  }
  if (!unitN) return [p[0], p[1], p[2] - depthMM];
  const normalSign = target.flipNormal ? -1 : 1;
  return [
    p[0] - depthMM * unitN[0] * normalSign,
    p[1] - depthMM * unitN[1] * normalSign,
    p[2] - depthMM * unitN[2] * normalSign,
  ];
}

function vcarveMakePlanarTriangleSurface(p0: PlainPoint, p1: PlainPoint, p2: PlainPoint, id: string): Surface {
  const p11: PlainPoint = [
    p1[0] + p2[0] - p0[0],
    p1[1] + p2[1] - p0[1],
    p1[2] + p2[2] - p0[2],
  ];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p0, p2],
      [p1, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function vcarveMakeLineCurve(a: PlainPoint, b: PlainPoint, id: string): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [a[0], a[1], a[2]],
      [b[0], b[1], b[2]],
    ],
    weights: [1, 1],
  };
}

export function vcarveBuildFacetedBrep(
  positions: Float64Array,
  indices: Uint32Array,
  bodyId: string,
): Brep {
  const numVerts = positions.length / 3;
  const vertices: { id: string; point: PlainPoint }[] = [];
  for (let i = 0; i < numVerts; i++) {
    vertices.push({
      id: `v${i}`,
      point: [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]],
    });
  }

  const edgeMap = new Map<string, string>();
  const edges: { id: string; vertices: readonly [string, string]; curve: Curve }[] = [];
  const faces: BrepFaceInput[] = [];

  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];
    const p0: PlainPoint = [positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]];
    const p1: PlainPoint = [positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]];
    const p2: PlainPoint = [positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]];

    // Skip degenerate zero-area triangles
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];
    const area2 = Math.hypot(
      e1y * e2z - e1z * e2y,
      e1z * e2x - e1x * e2z,
      e1x * e2y - e1y * e2x,
    );
    if (area2 < 1e-10) continue;

    const pairIndices: readonly [number, number][] = [
      [i0, i1],
      [i1, i2],
      [i2, i0],
    ];
    const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (let k = 0; k < 3; k++) {
      const a = pairIndices[k][0];
      const b = pairIndices[k][1];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}_${hi}`;
      let eid = edgeMap.get(key);
      if (!eid) {
        eid = `e${edges.length}`;
        edgeMap.set(key, eid);
        const pa: PlainPoint = [positions[lo * 3], positions[lo * 3 + 1], positions[lo * 3 + 2]];
        const pb: PlainPoint = [positions[hi * 3], positions[hi * 3 + 1], positions[hi * 3 + 2]];
        edges.push({ id: eid, vertices: [`v${lo}`, `v${hi}`], curve: vcarveMakeLineCurve(pa, pb, `${bodyId}_${eid}`) });
      }
      uses.push({ edge: eid, sense: a === lo ? 'forward' : 'reversed' });
    }

    faces.push({
      id: `f${faces.length}`,
      surface: vcarveMakePlanarTriangleSurface(p0, p1, p2, `${bodyId}_s${faces.length}`),
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  }

  // Partition faces into edge-connected shell components so multi-letter / multi-island
  // V-carve troughs produce strict-valid connected shells (#4352).
  const edgeToFaceIdxs = new Map<string, number[]>();
  for (let fi = 0; fi < faces.length; fi++) {
    for (const lp of faces[fi].loops) {
      for (const u of lp.uses) {
        let list = edgeToFaceIdxs.get(u.edge);
        if (!list) { list = []; edgeToFaceIdxs.set(u.edge, list); }
        list.push(fi);
      }
    }
  }
  const visited = new Uint8Array(faces.length);
  const shells: { id: string; closed: boolean; faces: typeof faces }[] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    const queue = [start];
    const compFaces: typeof faces = [];
    for (let q = 0; q < queue.length; q++) {
      const fi = queue[q];
      compFaces.push(faces[fi]);
      for (const lp of faces[fi].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaceIdxs.get(u.edge) ?? []) {
            if (!visited[nb]) { visited[nb] = 1; queue.push(nb); }
          }
        }
      }
    }
    // Determine whether this connected component is strictly closed (every edge used once forward and once reversed).
    const compEdgeCounts = new Map<string, [number, number]>();
    for (const face of compFaces) {
      for (const lp of face.loops) {
        for (const u of lp.uses) {
          let counts = compEdgeCounts.get(u.edge);
          if (!counts) { counts = [0, 0]; compEdgeCounts.set(u.edge, counts); }
          if (u.sense === 'forward') counts[0]++;
          else counts[1]++;
        }
      }
    }
    let isClosed = compFaces.length > 0;
    for (const [fwd, rev] of compEdgeCounts.values()) {
      if (fwd !== 1 || rev !== 1) { isClosed = false; break; }
    }
    shells.push({
      id: shells.length === 0 ? 'vcarve_trough' : `vcarve_trough_${shells.length}`,
      closed: isClosed,
      faces: compFaces,
    });
  }

  const allClosed = shells.length > 0 && shells.every((s) => s.closed);
  return buildBrep({
    source: { family: 'medial-axis-vcarve', id: bodyId },
    vertices,
    edges,
    bodies: [
      {
        id: bodyId,
        kind: allClosed ? 'solid' : 'sheet',
        shells,
      },
    ],
  });
}

export interface VCarveVert2D {
  readonly x: number;
  readonly y: number;
  readonly nx: number;
  readonly ny: number;
  readonly isBoundary: boolean;
}

