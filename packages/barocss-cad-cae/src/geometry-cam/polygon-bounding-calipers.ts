// #2386 Wave 22 Item 3: 2D Convex Hull, Rotating-Calipers Minimum OBB, Caliper Span/Width & Minimum Enclosing Circle

export type CaliperPoint2D = readonly [number, number];

export interface OrientedBoundingBox2D {
  readonly center: readonly [number, number];
  readonly width: number;
  readonly height: number;
  readonly area: number;
  readonly perimeter: number;
  readonly angleRad: number;
  readonly angleDeg: number;
  readonly corners: readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ];
}

export interface PolygonCalipersResult {
  readonly hull: readonly CaliperPoint2D[];
  readonly minAreaBox: OrientedBoundingBox2D;
  readonly minPerimeterBox: OrientedBoundingBox2D;
  readonly diameter: number;
  readonly diameterPair: readonly [CaliperPoint2D, CaliperPoint2D];
  readonly minimumWidth: number;
}

export interface MinimumEnclosingCircle2D {
  readonly center: readonly [number, number];
  readonly radius: number;
  readonly diameter: number;
  readonly supportPoints: readonly CaliperPoint2D[];
}

function cross2D(o: CaliperPoint2D, a: CaliperPoint2D, b: CaliperPoint2D): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function dist2D(a: CaliperPoint2D, b: CaliperPoint2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/**
 * Computes the counter-clockwise 2D convex hull using Andrew's monotone chain algorithm (O(n log n)).
 */
export function computeConvexHull2D(
  points: readonly CaliperPoint2D[],
): CaliperPoint2D[] {
  if (points.length === 0) return [];
  const sorted = points
    .slice()
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  const unique: CaliperPoint2D[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = unique[unique.length - 1];
    if (Math.hypot(sorted[i][0] - prev[0], sorted[i][1] - prev[1]) > 1e-12) {
      unique.push(sorted[i]);
    }
  }
  if (unique.length <= 2) return unique;

  const lower: CaliperPoint2D[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: CaliperPoint2D[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function buildBoxForBasis(
  hull: readonly CaliperPoint2D[],
  ux: number,
  uy: number,
): OrientedBoundingBox2D {
  const vx = -uy;
  const vy = ux;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of hull) {
    const u = p[0] * ux + p[1] * uy;
    const v = p[0] * vx + p[1] * vy;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const width = maxU - minU;
  const height = maxV - minV;
  const cu = 0.5 * (minU + maxU);
  const cv = 0.5 * (minV + maxV);
  const center: [number, number] = [cu * ux + cv * vx, cu * uy + cv * vy];

  const toWorld = (u: number, v: number): [number, number] => [
    u * ux + v * vx,
    u * uy + v * vy,
  ];
  const angleRad = Math.atan2(uy, ux);

  return {
    center,
    width,
    height,
    area: width * height,
    perimeter: 2 * (width + height),
    angleRad,
    angleDeg: (angleRad * 180) / Math.PI,
    corners: [
      toWorld(minU, minV),
      toWorld(maxU, minV),
      toWorld(maxU, maxV),
      toWorld(minU, maxV),
    ],
  };
}

/**
 * Computes the convex hull, exact minimum-area and minimum-perimeter oriented bounding
 * rectangles (OBB) via edge-aligned caliper sweep, antipodal polygon diameter, and
 * minimum parallel-slab caliper width.
 */
export function analyzePolygonBoundingCalipers2D(
  points: readonly CaliperPoint2D[],
): PolygonCalipersResult {
  if (points.length === 0) {
    throw new Error('points array must be non-empty.');
  }
  const hull = computeConvexHull2D(points);

  if (hull.length === 1) {
    const p = hull[0];
    const zeroBox: OrientedBoundingBox2D = {
      center: [p[0], p[1]],
      width: 0,
      height: 0,
      area: 0,
      perimeter: 0,
      angleRad: 0,
      angleDeg: 0,
      corners: [p, p, p, p],
    };
    return {
      hull,
      minAreaBox: zeroBox,
      minPerimeterBox: zeroBox,
      diameter: 0,
      diameterPair: [p, p],
      minimumWidth: 0,
    };
  }

  if (hull.length === 2) {
    const [a, b] = hull;
    const len = dist2D(a, b);
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    const box = buildBoxForBasis(hull, ux, uy);
    return {
      hull,
      minAreaBox: box,
      minPerimeterBox: box,
      diameter: len,
      diameterPair: [a, b],
      minimumWidth: 0,
    };
  }

  let minAreaBox: OrientedBoundingBox2D | null = null;
  let minPerimeterBox: OrientedBoundingBox2D | null = null;
  let minimumWidth = Infinity;

  const h = hull.length;
  for (let i = 0; i < h; i++) {
    const p0 = hull[i];
    const p1 = hull[(i + 1) % h];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const edgeLen = Math.hypot(dx, dy);
    if (edgeLen < 1e-12) continue;
    const ux = dx / edgeLen;
    const uy = dy / edgeLen;
    const box = buildBoxForBasis(hull, ux, uy);

    if (minAreaBox === null || box.area < minAreaBox.area) {
      minAreaBox = box;
    }
    if (minPerimeterBox === null || box.perimeter < minPerimeterBox.perimeter) {
      minPerimeterBox = box;
    }
    // Width perpendicular to this hull edge is box.height
    if (box.height < minimumWidth) {
      minimumWidth = box.height;
    }
  }

  // Exact antipodal diameter via two-pointer rotating calipers (O(h))
  let diameter = 0;
  let diameterPair: [CaliperPoint2D, CaliperPoint2D] = [hull[0], hull[1]];
  let j = 1;
  for (let i = 0; i < h; i++) {
    const nextI = (i + 1) % h;
    while (
      Math.abs(cross2D(hull[i], hull[nextI], hull[(j + 1) % h])) >
      Math.abs(cross2D(hull[i], hull[nextI], hull[j])) + 1e-12
    ) {
      j = (j + 1) % h;
    }
    const d1 = dist2D(hull[i], hull[j]);
    if (d1 > diameter) {
      diameter = d1;
      diameterPair = [hull[i], hull[j]];
    }
    const d2 = dist2D(hull[nextI], hull[j]);
    if (d2 > diameter) {
      diameter = d2;
      diameterPair = [hull[nextI], hull[j]];
    }
  }

  return {
    hull,
    minAreaBox: minAreaBox!,
    minPerimeterBox: minPerimeterBox!,
    diameter,
    diameterPair,
    minimumWidth,
  };
}

interface InternalCircle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly support: readonly CaliperPoint2D[];
}

function isInCircle(c: InternalCircle, p: CaliperPoint2D): boolean {
  return Math.hypot(p[0] - c.cx, p[1] - c.cy) <= c.r + 1e-9;
}

function circleFromTwo(a: CaliperPoint2D, b: CaliperPoint2D): InternalCircle {
  const cx = 0.5 * (a[0] + b[0]);
  const cy = 0.5 * (a[1] + b[1]);
  return { cx, cy, r: 0.5 * dist2D(a, b), support: [a, b] };
}

function circleFromThree(
  a: CaliperPoint2D,
  b: CaliperPoint2D,
  c: CaliperPoint2D,
): InternalCircle | null {
  const ax = a[0], ay = a[1];
  const bx = b[0], by = b[1];
  const cx = c[0], cy = c[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { cx: ux, cy: uy, r: Math.hypot(ax - ux, ay - uy), support: [a, b, c] };
}

/**
 * Computes the exact 2D Minimum Enclosing Circle (MEC) for bar-stock / chuck diameter sizing
 * using deterministic shuffled incremental Welzl expansion.
 */
export function computeMinimumEnclosingCircle2D(
  points: readonly CaliperPoint2D[],
): MinimumEnclosingCircle2D {
  if (points.length === 0) {
    throw new Error('points array must be non-empty.');
  }
  const hull = computeConvexHull2D(points);
  if (hull.length === 1) {
    return { center: [hull[0][0], hull[0][1]], radius: 0, diameter: 0, supportPoints: [hull[0]] };
  }

  // Deterministic LCG Fisher-Yates shuffle on hull vertices for O(h) expected runtime
  const pts = hull.slice();
  let seed = 0x51a7c3;
  for (let i = pts.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const tmp = pts[i];
    pts[i] = pts[j];
    pts[j] = tmp;
  }

  let c: InternalCircle = { cx: pts[0][0], cy: pts[0][1], r: 0, support: [pts[0]] };
  for (let i = 1; i < pts.length; i++) {
    if (isInCircle(c, pts[i])) continue;
    c = { cx: pts[i][0], cy: pts[i][1], r: 0, support: [pts[i]] };
    for (let j = 0; j < i; j++) {
      if (isInCircle(c, pts[j])) continue;
      c = circleFromTwo(pts[i], pts[j]);
      for (let k = 0; k < j; k++) {
        if (isInCircle(c, pts[k])) continue;
        const tri = circleFromThree(pts[i], pts[j], pts[k]);
        if (tri !== null) {
          c = tri;
        }
      }
    }
  }

  return {
    center: [c.cx, c.cy],
    radius: c.r,
    diameter: 2 * c.r,
    supportPoints: c.support,
  };
}
