// CATIA Generative Structural / SolidWorks Section Properties (#2270 Item 2):
// Exact planar slicing of any 3D B-rep into oriented 2D outer/hole contours + Green's Theorem
// structural cross-section properties (A, centroid, Ixx, Iyy, Ixy, principal I1/I2/angle,
// radii of gyration, elastic section moduli Sx/Sy, polar moment J).
import type { Point } from '../types.js';
import type { Brep } from '../brep/brep-core.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';

export type SectionXY2 = readonly [number, number];

export interface SectionPlaneSpec {
  readonly origin: Point;
  readonly normal: Point;
  /** Optional local +X axis in the section plane (projected orthogonal to normal). */
  readonly xAxis?: Point;
}

export interface SectionLoop2D {
  readonly points: readonly SectionXY2[];
  readonly signedAreaMM2: number;
  readonly perimeterMM: number;
  readonly isHole: boolean;
}

export interface StructuralSectionProperties {
  readonly empty: boolean;
  readonly plane: {
    readonly origin: Point;
    readonly normal: Point;
    readonly xAxis: Point;
    readonly yAxis: Point;
  };
  readonly loops: readonly SectionLoop2D[];
  readonly outerLoopCount: number;
  readonly holeLoopCount: number;
  /** Net cross-sectional area A in mm^2. */
  readonly areaMM2: number;
  /** Total boundary perimeter (outer + holes) in mm. */
  readonly perimeterMM: number;
  /** Section centroid in local 2D (x, y) plane coordinates (mm). */
  readonly centroid2D: SectionXY2;
  /** Section centroid in 3D world coordinates (mm). */
  readonly centroid3D: Point;
  /** Second moments of area about the centroidal local axes (mm^4). */
  readonly ixxMM4: number;
  readonly iyyMM4: number;
  readonly ixyMM4: number;
  /** Polar moment of inertia J = Ixx + Iyy about centroid (mm^4). */
  readonly polarJMM4: number;
  /** Principal second moments of area (I1 >= I2) in mm^4. */
  readonly iPrincipalMaxMM4: number;
  readonly iPrincipalMinMM4: number;
  /** Principal axis angle theta_p in degrees (-90, 90]. */
  readonly principalAngleDeg: number;
  /** Radii of gyration (mm). */
  readonly rxMM: number;
  readonly ryMM: number;
  readonly rPrincipalMaxMM: number;
  readonly rPrincipalMinMM: number;
  /** Extreme fiber distances from centroid along local ±X and ±Y (mm). */
  readonly bounds2D: {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  };
  /** Elastic section moduli S = I / c_extreme (mm^3). */
  readonly sxPlusMM3: number;
  readonly sxMinusMM3: number;
  readonly syPlusMM3: number;
  readonly syMinusMM3: number;
}

function unitVec(v: Point, label: string): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new Error(`${label} must be non-zero`);
  return scale(v, 1 / l);
}

function buildSectionFrame(spec: SectionPlaneSpec): {
  readonly origin: Point;
  readonly normal: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
} {
  const normal = unitVec(spec.normal, 'section plane normal');
  const hints: Point[] = spec.xAxis
    ? [spec.xAxis, [1, 0, 0], [0, 1, 0], [0, 0, 1]]
    : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let xAxis: Point = [1, 0, 0];
  for (const h of hints) {
    const proj = sub(h, scale(normal, dot(h, normal)));
    const l = len(proj);
    if (l > 1e-6) {
      xAxis = scale(proj, 1 / l);
      break;
    }
  }
  const yAxis = unitVec(cross(normal, xAxis), 'section plane yAxis');
  return { origin: spec.origin, normal, xAxis, yAxis };
}

function signedLoopArea(pts: readonly SectionXY2[]): number {
  let a2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a2 += x0 * y1 - x1 * y0;
  }
  return 0.5 * a2;
}

function loopPerimeter(pts: readonly SectionXY2[]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    p += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return p;
}

interface Seg2D {
  readonly a: SectionXY2;
  readonly b: SectionXY2;
}

/** Chain oriented 2D segments into closed polygons by spatial hashing endpoints within `tolMM`. */
function chainSegmentsToLoops(segments: readonly Seg2D[], tolMM = 1e-4): SectionLoop2D[] {
  if (segments.length === 0) return [];
  const scaleQ = 1 / Math.max(tolMM, 1e-6);
  const keyOf = (p: SectionXY2): string => `${Math.round(p[0] * scaleQ)},${Math.round(p[1] * scaleQ)}`;

  const remaining = new Set<number>(segments.map((_, i) => i));
  const byStart = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const k = keyOf(segments[i].a);
    let list = byStart.get(k);
    if (!list) {
      list = [];
      byStart.set(k, list);
    }
    list.push(i);
  }

  const findNext = (pt: SectionXY2): number => {
    const gx = Math.round(pt[0] * scaleQ);
    const gy = Math.round(pt[1] * scaleQ);
    let bestIdx = -1;
    let bestD2 = tolMM * tolMM * 16;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = byStart.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const idx of list) {
          if (!remaining.has(idx)) continue;
          const s = segments[idx];
          const d2 = (s.a[0] - pt[0]) ** 2 + (s.a[1] - pt[1]) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = idx;
          }
        }
      }
    }
    return bestIdx;
  };

  const loops: SectionLoop2D[] = [];
  while (remaining.size > 0) {
    const startIdx = remaining.values().next().value as number;
    remaining.delete(startIdx);
    const first = segments[startIdx];
    const pts: SectionXY2[] = [first.a];
    let cur = first.b;

    let guard = segments.length + 2;
    while (guard-- > 0) {
      if (Math.hypot(cur[0] - first.a[0], cur[1] - first.a[1]) <= tolMM * 4 && pts.length >= 3) {
        break;
      }
      pts.push(cur);
      const nextIdx = findNext(cur);
      if (nextIdx < 0) break;
      remaining.delete(nextIdx);
      cur = segments[nextIdx].b;
    }

    if (pts.length >= 3) {
      const area = signedLoopArea(pts);
      if (Math.abs(area) > 1e-8) {
        loops.push({
          points: pts,
          signedAreaMM2: area,
          perimeterMM: loopPerimeter(pts),
          isHole: area < 0,
        });
      }
    }
  }
  return loops;
}

/**
 * Compute exact Green's Theorem structural cross-section properties from oriented 2D loops
 * (CCW loops = solid material with positive area, CW loops = internal holes with negative area).
 */
export function computePolygonSectionProperties(
  loops: readonly (readonly SectionXY2[])[],
  plane: SectionPlaneSpec = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
): StructuralSectionProperties {
  const frame = buildSectionFrame(plane);
  const typedLoops: SectionLoop2D[] = loops
    .filter((pts) => pts.length >= 3)
    .map((pts) => {
      const area = signedLoopArea(pts);
      return {
        points: pts,
        signedAreaMM2: area,
        perimeterMM: loopPerimeter(pts),
        isHole: area < 0,
      };
    })
    .filter((l) => Math.abs(l.signedAreaMM2) > 1e-10);

  if (typedLoops.length === 0) {
    return {
      empty: true,
      plane: frame,
      loops: [],
      outerLoopCount: 0,
      holeLoopCount: 0,
      areaMM2: 0,
      perimeterMM: 0,
      centroid2D: [0, 0],
      centroid3D: frame.origin,
      ixxMM4: 0,
      iyyMM4: 0,
      ixyMM4: 0,
      polarJMM4: 0,
      iPrincipalMaxMM4: 0,
      iPrincipalMinMM4: 0,
      principalAngleDeg: 0,
      rxMM: 0,
      ryMM: 0,
      rPrincipalMaxMM: 0,
      rPrincipalMinMM: 0,
      bounds2D: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
      sxPlusMM3: 0,
      sxMinusMM3: 0,
      syPlusMM3: 0,
      syMinusMM3: 0,
    };
  }

  // Pass 1: Total area, perimeter, centroid, and 2D bounds
  let areaSum = 0;
  let cxSum = 0;
  let cySum = 0;
  let perimeterMM = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

  for (const loop of typedLoops) {
    perimeterMM += loop.perimeterMM;
    const pts = loop.points;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
      if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
      const c = x0 * y1 - x1 * y0;
      areaSum += 0.5 * c;
      cxSum += (x0 + x1) * c;
      cySum += (y0 + y1) * c;
    }
  }

  const areaSign = areaSum >= 0 ? 1 : -1;
  const areaMM2 = Math.abs(areaSum);
  const cx = areaMM2 > 1e-12 ? cxSum / (6 * areaSum) : 0;
  const cy = areaMM2 > 1e-12 ? cySum / (6 * areaSum) : 0;

  // Pass 2: Centroidal second moments via Green's Theorem in centroid-shifted coordinates (eliminates cancellation!)
  let ixx = 0;
  let iyy = 0;
  let ixy = 0;
  for (const loop of typedLoops) {
    const pts = loop.points;
    for (let i = 0; i < pts.length; i++) {
      const x0 = pts[i][0] - cx;
      const y0 = pts[i][1] - cy;
      const x1 = pts[(i + 1) % pts.length][0] - cx;
      const y1 = pts[(i + 1) % pts.length][1] - cy;
      const c = x0 * y1 - x1 * y0;
      ixx += (y0 * y0 + y0 * y1 + y1 * y1) * c;
      iyy += (x0 * x0 + x0 * x1 + x1 * x1) * c;
      ixy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
    }
  }
  const ixxMM4 = (areaSign * ixx) / 12;
  const iyyMM4 = (areaSign * iyy) / 12;
  const ixyMM4 = (areaSign * ixy) / 24;
  const polarJMM4 = ixxMM4 + iyyMM4;

  // Principal moments of inertia & Mohr's circle principal axis angle
  const avgI = 0.5 * (ixxMM4 + iyyMM4);
  const halfDiff = 0.5 * (ixxMM4 - iyyMM4);
  const rad = Math.hypot(halfDiff, ixyMM4);
  const iPrincipalMaxMM4 = avgI + rad;
  const iPrincipalMinMM4 = Math.max(0, avgI - rad);
  const principalAngleDeg =
    rad > 1e-12 ? (0.5 * Math.atan2(-2 * ixyMM4, ixxMM4 - iyyMM4) * 180) / Math.PI : 0;

  const rxMM = areaMM2 > 1e-12 ? Math.sqrt(Math.max(0, ixxMM4 / areaMM2)) : 0;
  const ryMM = areaMM2 > 1e-12 ? Math.sqrt(Math.max(0, iyyMM4 / areaMM2)) : 0;
  const rPrincipalMaxMM = areaMM2 > 1e-12 ? Math.sqrt(Math.max(0, iPrincipalMaxMM4 / areaMM2)) : 0;
  const rPrincipalMinMM = areaMM2 > 1e-12 ? Math.sqrt(Math.max(0, iPrincipalMinMM4 / areaMM2)) : 0;

  const yPlus = Math.max(0, maxY - cy);
  const yMinus = Math.max(0, cy - minY);
  const xPlus = Math.max(0, maxX - cx);
  const xMinus = Math.max(0, cx - minX);

  const sxPlusMM3 = yPlus > 1e-12 ? ixxMM4 / yPlus : 0;
  const sxMinusMM3 = yMinus > 1e-12 ? ixxMM4 / yMinus : 0;
  const syPlusMM3 = xPlus > 1e-12 ? iyyMM4 / xPlus : 0;
  const syMinusMM3 = xMinus > 1e-12 ? iyyMM4 / xMinus : 0;

  const centroid3D = add(
    frame.origin,
    add(scale(frame.xAxis, cx), scale(frame.yAxis, cy)),
  );

  return {
    empty: false,
    plane: frame,
    loops: typedLoops,
    outerLoopCount: typedLoops.filter((l) => !l.isHole).length,
    holeLoopCount: typedLoops.filter((l) => l.isHole).length,
    areaMM2,
    perimeterMM,
    centroid2D: [cx, cy],
    centroid3D,
    ixxMM4,
    iyyMM4,
    ixyMM4,
    polarJMM4,
    iPrincipalMaxMM4,
    iPrincipalMinMM4,
    principalAngleDeg,
    rxMM,
    ryMM,
    rPrincipalMaxMM,
    rPrincipalMinMM,
    bounds2D: { minX, maxX, minY, maxY },
    sxPlusMM3,
    sxMinusMM3,
    syPlusMM3,
    syMinusMM3,
  };
}

/**
 * CATIA / SolidWorks Section Properties:
 * Slices a 3D B-rep with an arbitrary cutting plane `(origin, normal, xAxis?)`, extracts closed
 * oriented 2D outer and hole contours, and computes exact structural cross-section properties.
 */
export function computeBrepSectionProperties(
  brep: Brep,
  plane: SectionPlaneSpec,
  options: { readonly chainToleranceMM?: number } = {},
): StructuralSectionProperties {
  const frame = buildSectionFrame(plane);
  const mesh = tessellateBrep(brep);
  const P = mesh.positions;
  const I = mesh.indices;
  const triCount = Math.floor(I.length / 3);
  const eps = 1e-9;

  const project2D = (p: Point): SectionXY2 => {
    const rel = sub(p, frame.origin);
    return [dot(rel, frame.xAxis), dot(rel, frame.yAxis)];
  };

  const segments: Seg2D[] = [];
  for (let t = 0; t < triCount; t++) {
    const i0 = I[3 * t] * 3;
    const i1 = I[3 * t + 1] * 3;
    const i2 = I[3 * t + 2] * 3;
    const v0: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
    const v1: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
    const v2: Point = [P[i2], P[i2 + 1], P[i2 + 2]];

    // Symbolic perturbation of exact on-plane vertices to +eps prevents double-counted edges
    const rawD0 = dot(sub(v0, frame.origin), frame.normal);
    const rawD1 = dot(sub(v1, frame.origin), frame.normal);
    const rawD2 = dot(sub(v2, frame.origin), frame.normal);
    const d0 = Math.abs(rawD0) < eps ? eps : rawD0;
    const d1 = Math.abs(rawD1) < eps ? eps : rawD1;
    const d2 = Math.abs(rawD2) < eps ? eps : rawD2;

    if ((d0 > 0 && d1 > 0 && d2 > 0) || (d0 < 0 && d1 < 0 && d2 < 0)) continue;

    const verts: [Point, number][] = [[v0, d0], [v1, d1], [v2, d2]];
    const hits: Point[] = [];
    for (let e = 0; e < 3; e++) {
      const [pa, da] = verts[e];
      const [pb, db] = verts[(e + 1) % 3];
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const u = da / (da - db);
        hits.push([
          pa[0] + u * (pb[0] - pa[0]),
          pa[1] + u * (pb[1] - pa[1]),
          pa[2] + u * (pb[2] - pa[2]),
        ]);
      }
    }
    if (hits.length !== 2) continue;

    // Orient segment along (planeNormal x triOutwardNormal) so solid interior lies on the LEFT (CCW outer, CW holes!)
    const triN = cross(sub(v1, v0), sub(v2, v0));
    const expectedDir = cross(frame.normal, triN);
    const segVec = sub(hits[1], hits[0]);
    if (len(segVec) < 1e-8) continue;

    const [pStart, pEnd] = dot(segVec, expectedDir) >= 0 ? [hits[0], hits[1]] : [hits[1], hits[0]];
    segments.push({ a: project2D(pStart), b: project2D(pEnd) });
  }

  const loops = chainSegmentsToLoops(segments, options.chainToleranceMM ?? 1e-3);
  return computePolygonSectionProperties(
    loops.map((l) => l.points),
    frame,
  );
}
