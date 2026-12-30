import { dist, dist2, clamp } from '../../core/vec3.js';
import type { Curve, Point, XY } from '../../types.js';
import { BrepError, isLineCurve } from '../brep-core.js';
import { appendToMapArray } from '../../core/kernel-ssot-utils.js';

export function cotessInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] watertight co-tessellation: ${detail}`);
}

export function cotessIsLineCurve(curve: Curve): boolean {
  return isLineCurve(curve);
}

function cotessPointDist(a: Point, b: Point): number {
  return dist(a, b);
}

export function cotessPointToSegmentDist3(
  p: Point,
  a: Point,
  b: Point,
): { readonly dist: number; readonly t: number } {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const ab2 = abx * abx + aby * aby + abz * abz;
  if (ab2 <= 1e-24) {
    return { dist: cotessPointDist(p, a), t: 0 };
  }
  const apx = p[0] - a[0];
  const apy = p[1] - a[1];
  const apz = p[2] - a[2];
  const t = clamp((apx * abx + apy * aby + apz * abz) / ab2, 0, 1);
  const cx = a[0] + abx * t;
  const cy = a[1] + aby * t;
  const cz = a[2] + abz * t;
  return { dist: Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz), t };
}

export function cotessEdgeKeyPair(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export function cotessDirectedEdgeKey(a: number, b: number): string {
  return `${a}->${b}`;
}

/** 27-neighbor 3D spatial-hash vertex weld index avoiding half-integer quantization boundary misses (#3667). */
export interface CotessSpatialWeldIndex {
  findNearest(x: number, y: number, z: number, coords: ArrayLike<number>): number;
  insert(x: number, y: number, z: number, idx: number): void;
}

export function cotessCreateSpatialWeldIndex(weldTolMM: number): CotessSpatialWeldIndex {
  const cellSize = Math.max(1e-9, weldTolMM);
  const invCell = 1 / cellSize;
  const tolSq = weldTolMM * weldTolMM;
  const buckets = new Map<string, number[]>();
  const keyOf = (gx: number, gy: number, gz: number) => `${gx},${gy},${gz}`;

  return {
    findNearest(x: number, y: number, z: number, coords: ArrayLike<number>): number {
      const gx = Math.floor(x * invCell);
      const gy = Math.floor(y * invCell);
      const gz = Math.floor(z * invCell);
      let bestIdx = -1;
      let bestDistSq = tolSq;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const list = buckets.get(keyOf(gx + dx, gy + dy, gz + dz));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const cand = list[k];
              const ddx = coords[cand * 3] - x;
              const ddy = coords[cand * 3 + 1] - y;
              const ddz = coords[cand * 3 + 2] - z;
              const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
              if (d2 <= bestDistSq) {
                bestDistSq = d2;
                bestIdx = cand;
              }
            }
          }
        }
      }
      return bestIdx;
    },
    insert(x: number, y: number, z: number, idx: number): void {
      const k = keyOf(Math.floor(x * invCell), Math.floor(y * invCell), Math.floor(z * invCell));
      appendToMapArray(buckets, k, idx);
    },
  };
}

export function cotessOrient2D(a: XY, b: XY, c: XY): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

export function cotessIncircle2D(a: XY, b: XY, c: XY, d: XY): number {
  const adx = a[0] - d[0];
  const ady = a[1] - d[1];
  const bdx = b[0] - d[0];
  const bdy = b[1] - d[1];
  const cdx = c[0] - d[0];
  const cdy = c[1] - d[1];
  const alift = adx * adx + ady * ady;
  const blift = bdx * bdx + bdy * bdy;
  const clift = cdx * cdx + cdy * cdy;
  return (
    alift * (bdx * cdy - cdx * bdy) +
    blift * (cdx * ady - adx * cdy) +
    clift * (adx * bdy - bdx * ady)
  );
}

export function cotessMinTriangleAngleRad(a: XY, b: XY, c: XY): number {
  const ab = dist2(b, a);
  const bc = dist2(c, b);
  const ca = dist2(a, c);
  if (ab <= 1e-14 || bc <= 1e-14 || ca <= 1e-14) return 0;
  const cosA = clamp((ab * ab + ca * ca - bc * bc) / (2 * ab * ca), -1, 1);
  const cosB = clamp((ab * ab + bc * bc - ca * ca) / (2 * ab * bc), -1, 1);
  const cosC = clamp((bc * bc + ca * ca - ab * ab) / (2 * bc * ca), -1, 1);
  return Math.min(Math.acos(cosA), Math.acos(cosB), Math.acos(cosC));
}

export function cotessPointInTriangle2D(p: XY, a: XY, b: XY, c: XY): boolean {
  const area2 = cotessOrient2D(a, b, c);
  if (!(area2 > 0)) return false;
  const eps = 1e-12 * area2;
  const o1 = cotessOrient2D(a, b, p);
  const o2 = cotessOrient2D(b, c, p);
  const o3 = cotessOrient2D(c, a, p);
  return o1 > eps && o2 > eps && o3 > eps;
}

export function cotessBuildTriEdgeMap(tris: readonly [number, number, number][]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (let t = 0; t < tris.length; t++) {
    const tri = tris[t];
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = cotessEdgeKeyPair(a, b);
      appendToMapArray(map, key, t);
    }
  }
  return map;
}

export function cotessOppositeVertex(tri: readonly [number, number, number], a: number, b: number): number {
  if (tri[0] !== a && tri[0] !== b) return tri[0];
  if (tri[1] !== a && tri[1] !== b) return tri[1];
  return tri[2];
}
