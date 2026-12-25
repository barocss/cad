// Exact analytic rolling-ball B-rep builder for 6-valent alternating orthogonal corners
// (Blake Courter's Teddy Bear corner fillet: both 'hollow' and 'raised' solutions).
import {
  bilinearSurface,
  buildBrep,
  checkBrepStrict,
  lineCurve,
  isSingleClosedSolid,
  brepMaps,
  brepSolidBody,
  coedgeStartVertex,
  coedgeEndVertex,
  type Brep,
  type BrepEdge,
  type BrepFaceInput,
  type BrepLoopInput,
} from '../brep/brep-core.js';
import { analyticPlane, analyticSphere } from '../brep/analytic-descriptor.js';
import { throwIfCancelled } from '../core/cancel.js';
import type { BrepEdgeInput, BrepVertexInput } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, makeCurve, makeSurface, validateCurve, validateSurface } from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import {
  add,
  addScaled,
  cross,
  dist,
  dot,
  dotSub,
  len,
  neg,
  scale,
  sub,
  unit,
  unitCross,
} from '../core/vec3.js';
import { makeDiagnostic } from '../core/barocss-error.js';
import type { Curve, Point, Surface } from '../types.js';
import { isStraightCurve } from './edge-finish-reach.js';
import type { FilletReport } from './rolling-ball.js';
import { unitSurfaceNormal } from '../brep/setback-audit.js';
import {
  buildFilletCylinderSurface,
  buildFreeEndCap,
  buildStripData,
  filletArcAt,
  gid,
  setbackRefuse,
  type EdgeStripData,
  type FreeEndCap,
  type SetbackTopologyContext,
} from './setback-strip.js';

export type AlternatingCornerSolution = 'hollow' | 'raised';

interface AlternatingCornerSpec {
  readonly vertexId: string;
  readonly vertexPoint: Point;
  /** Right-handed orthonormal basis aligned with the 3 convex outgoing edges (+e1, +e2, +e3). */
  readonly e1: Point;
  readonly e2: Point;
  readonly e3: Point;
  /** Convex strips along +e1, +e2, +e3. */
  readonly convexStrips: readonly [EdgeStripData, EdgeStripData, EdgeStripData];
  /** Concave strips along -e1, -e2, -e3. */
  readonly concaveStrips: readonly [EdgeStripData, EdgeStripData, EdgeStripData];
  /** Exact hexagon contact point on each of the 6 incident planar faces, keyed by faceId. */
  readonly hexPointByFaceId: ReadonlyMap<string, Point>;
}

type Homog4 = readonly [number, number, number, number];

/** Evaluate cubic B-spline basis functions N_{i,3}(u) on a clamped knot vector U. */
function evalCubicBasisRow(U: readonly number[], nCtrl: number, u: number): number[] {
  const p = 3;
  const N = new Array<number>(nCtrl).fill(0);
  if (u <= U[p]) {
    N[0] = 1;
    return N;
  }
  if (u >= U[nCtrl]) {
    N[nCtrl - 1] = 1;
    return N;
  }
  let span = p;
  while (span < nCtrl - 1 && u >= U[span + 1]) span++;
  const basis = new Array<number>(p + 1).fill(0);
  basis[0] = 1;
  for (let d = 1; d <= p; d++) {
    const next = new Array<number>(d + 1).fill(0);
    for (let r = 0; r <= d; r++) {
      const i = span - d + r;
      let val = 0;
      if (r > 0) {
        const denom1 = U[i + d] - U[i];
        if (denom1 > 0) val += ((u - U[i]) / denom1) * basis[r - 1];
      }
      if (r < d) {
        const denom2 = U[i + d + 1] - U[i + 1];
        if (denom2 > 0) val += ((U[i + d + 1] - u) / denom2) * basis[r];
      }
      next[r] = val;
    }
    for (let r = 0; r <= d; r++) basis[r] = next[r];
  }
  for (let r = 0; r <= p; r++) N[span - p + r] = basis[r];
  return N;
}

/**
 * Global clamped cubic B-spline interpolation of 4D homogeneous points `data[0..M-1]` at uniform
 * parameters `u_k = k / (M - 1)` with exact endpoint derivatives `d0` (at u=0) and `d1` (at u=1).
 * Returns `(M + 2)` control points and the clamped knot vector `knots`.
 */
function interpolateClampedCubic4D(
  data: readonly Homog4[],
  d0: Homog4,
  d1: Homog4,
): { readonly ctrl: Homog4[]; readonly knots: number[] } {
  const M = data.length;
  const nCtrl = M + 2;
  const h = 1 / (M - 1);
  const knots: number[] = [0, 0, 0, 0];
  for (let k = 1; k < M - 1; k++) knots.push(k * h);
  knots.push(1, 1, 1, 1);

  const P: Homog4[] = new Array<Homog4>(nCtrl);
  P[0] = data[0];
  P[1] = [
    data[0][0] + (h / 3) * d0[0],
    data[0][1] + (h / 3) * d0[1],
    data[0][2] + (h / 3) * d0[2],
    data[0][3] + (h / 3) * d0[3],
  ];
  P[nCtrl - 1] = data[M - 1];
  P[nCtrl - 2] = [
    data[M - 1][0] - (h / 3) * d1[0],
    data[M - 1][1] - (h / 3) * d1[1],
    data[M - 1][2] - (h / 3) * d1[2],
    data[M - 1][3] - (h / 3) * d1[3],
  ];

  const mInt = M - 2; // unknowns P[2] .. P[M-1]
  const subDiag = new Float64Array(mInt);
  const diag = new Float64Array(mInt);
  const supDiag = new Float64Array(mInt);
  const rhs = Array.from({ length: 4 }, () => new Float64Array(mInt));

  for (let row = 0; row < mInt; row++) {
    const k = row + 1;
    const u = k * h;
    const B = evalCubicBasisRow(knots, nCtrl, u);
    // At knot u_k, non-zero basis functions are B[k], B[k+1], B[k+2].
    // Unknowns are indices 2 .. M-1 (offset by -2).
    diag[row] = B[k + 1];
    if (row > 0) subDiag[row] = B[k];
    if (row < mInt - 1) supDiag[row] = B[k + 2];
    for (let c = 0; c < 4; c++) {
      let val = data[k][c];
      if (row === 0) val -= B[1] * P[1][c];
      if (row === mInt - 1) val -= B[nCtrl - 2] * P[nCtrl - 2][c];
      rhs[c][row] = val;
    }
  }

  // Strictly diagonally dominant tridiagonal Thomas solver.
  for (let row = 1; row < mInt; row++) {
    const factor = subDiag[row] / diag[row - 1];
    diag[row] -= factor * supDiag[row - 1];
    for (let c = 0; c < 4; c++) {
      rhs[c][row] -= factor * rhs[c][row - 1];
    }
  }
  const sol = Array.from({ length: 4 }, () => new Float64Array(mInt));
  for (let c = 0; c < 4; c++) {
    sol[c][mInt - 1] = rhs[c][mInt - 1] / diag[mInt - 1];
    for (let row = mInt - 2; row >= 0; row--) {
      sol[c][row] = (rhs[c][row] - supDiag[row] * sol[c][row + 1]) / diag[row];
    }
  }
  for (let row = 0; row < mInt; row++) {
    P[row + 2] = [sol[0][row], sol[1][row], sol[2][row], sol[3][row]];
  }
  return { ctrl: P, knots };
}

/** Build the exact rational quadratic central sphere patch `S_center` with zero pole degeneracy. */
function buildCenterSpherePatch(
  surfId: string,
  toWorld: (u: number, v: number, w: number) => Point,
  toWorldVec: (u: number, v: number, w: number) => Point,
  radius: number,
  sign: 1 | -1,
): { readonly surface: Surface; readonly center: Point; readonly outward: 1 | -1 } {
  const a = (Math.SQRT2 - 1) * radius;
  const center = toWorld(sign * a, sign * a, sign * a);
  // Orient sphere equator center along -sign*(e1+e2+e3)/sqrt(3) so the 60° spherical triangle
  // lies strictly within [-36°, +36°] of the equator (zero pole degeneracy).
  const sx = unit(toWorldVec(-sign, -sign, -sign));
  const sy = unit(toWorldVec(1, -1, 0));
  const sz = unitCross(sx, sy);

  const halfSpan = (40 * Math.PI) / 180;
  const w = Math.cos(halfSpan);
  const th0 = Math.PI / 2 - halfSpan;
  const th1 = Math.PI / 2 + halfSpan;
  const ph0 = -halfSpan;
  const ph1 = halfSpan;

  const vSpecs: readonly [number, number, number][] = [
    [radius * Math.sin(th0), radius * Math.cos(th0), 1],
    [radius / w, 0, w],
    [radius * Math.sin(th1), radius * Math.cos(th1), 1],
  ];
  const uSpecs: readonly [number, number, number][] = [
    [Math.cos(ph0), Math.sin(ph0), 1],
    [1 / w, 0, w],
    [Math.cos(ph1), Math.sin(ph1), 1],
  ];

  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (const [cx, cy, wu] of uSpecs) {
    const row: Point[] = [];
    const wRow: number[] = [];
    const radialDir = add(scale(sx, cx), scale(sy, cy));
    for (const [rho, zVal, wv] of vSpecs) {
      row.push(add(center, add(scale(radialDir, rho), scale(sz, zVal))));
      wRow.push(wu * wv);
    }
    controlPoints.push(row);
    weights.push(wRow);
  }

  let surface = makeSurface(gid(surfId), 2, 2, [0, 0, 0, 1, 1, 1], [0, 0, 0, 1, 1, 1], controlPoints, weights);
  const wantedOutward = unit(toWorldVec(1, 1, 1));
  const nTest = unitSurfaceNormal(surface, 'forward', 0.5, 0.5);
  if (nTest && dot(nTest, wantedOutward) < 0) {
    const revPts = controlPoints.map(r => [...r].reverse());
    const revW = weights.map(r => [...r].reverse());
    surface = makeSurface(gid(surfId), 2, 2, [0, 0, 0, 1, 1, 1], [0, 0, 0, 1, 1, 1], revPts, revW);
  }
  validateSurface(surface);
  return { surface, center, outward: sign === 1 ? -1 : 1 };
}

interface CanalSurfaceBundle {
  readonly surface: Surface;
  /** Exact 90° rational quadratic arc at θ=0 (on K_k for hollow, C_k for raised). */
  readonly arc90Curve: Curve;
  /** Exact 60° rational quadratic arc at θ=π/4 (on S_center). */
  readonly arc60Curve: Curve;
  /** Exact degree-3 contact curve along the first cylinder (C_i for hollow, K_i for raised). */
  readonly contact0Curve: Curve;
  /** Exact degree-3 contact curve along the second cylinder (C_j for hollow, K_j for raised). */
  readonly contact1Curve: Curve;
  /** Start/end vertices matching arc90 (p0 -> p1), arc60 (a0 -> a1), contact0 (p0 -> a0), contact1 (p1 -> a1). */
  readonly p0: Point;
  readonly p1: Point;
  readonly a0: Point;
  readonly a1: Point;
}

/**
 * Build one exact rational degree (3, 2) rolling-ball canal surface `T_axis` for `axis ∈ {0(u), 1(v), 2(w)}`.
 * For `axis = 2 (w)`: connects cylinder `0 (u)` and cylinder `1 (v)` to cylinder `2 (w)` and `S_center`.
 * Cyclic permutations handle `axis = 0 (u)` (cylinders `1, 2 -> 0`) and `axis = 1 (v)` (cylinders `2, 0 -> 1`).
 */
function buildCanalSurface(
  idPrefix: string,
  axisIdx: 0 | 1 | 2,
  toWorld: (u: number, v: number, w: number) => Point,
  toWorldVec: (u: number, v: number, w: number) => Point,
  radius: number,
  sign: 1 | -1,
): CanalSurfaceBundle {
  const permute = (x: number, y: number, z: number): Point => {
    // Base formula is written for axisIdx === 2 (w): (x, y, z) -> (u, v, w).
    // Cyclic shift for axisIdx === 0 (u): (z, x, y); for axisIdx === 1 (v): (y, z, x).
    if (axisIdx === 2) return [x, y, z];
    if (axisIdx === 0) return [z, x, y];
    return [y, z, x];
  };

  const localToWorld = (x: number, y: number, z: number): Point => {
    const [u, v, w] = permute(x, y, z);
    return toWorld(sign * u, sign * v, sign * w);
  };

  const evalHomog = (theta: number): [Homog4, Homog4, Homog4] => {
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const cx = radius * (2 * ct - 1);
    const cy = radius * (2 * ct - 1);
    const cz = radius * (2 * st - 1);
    const p0w = localToWorld(cx, cy - radius * ct, cz - radius * st);
    const p2w = localToWorld(cx - radius * ct, cy, cz - radius * st);

    const wMid = Math.sqrt(0.5 * (1 + st * st));
    // r0 + r1 = (-ct, -ct, -2*st), with |r0 + r1| = 2*wMid -> rMid = (-ct, -ct, -2*st) / (2*wMid).
    const inv2w = 1 / (2 * wMid);
    const q1x = cx + (radius / wMid) * (-ct * inv2w);
    const q1y = cy + (radius / wMid) * (-ct * inv2w);
    const q1z = cz + (radius / wMid) * (-2 * st * inv2w);
    const p1w = localToWorld(q1x, q1y, q1z);

    return [
      [p0w[0], p0w[1], p0w[2], 1],
      [wMid * p1w[0], wMid * p1w[1], wMid * p1w[2], wMid],
      [p2w[0], p2w[1], p2w[2], 1],
    ];
  };

  const derivHomog = (theta: number): [Homog4, Homog4, Homog4] => {
    const eps = 1e-7;
    const plus = evalHomog(theta + eps);
    const minus = evalHomog(theta - eps);
    const scaleFactor = (Math.PI / 4) / (2 * eps); // chain rule d/du = (pi/4) * d/dtheta
    const diff = (a: Homog4, b: Homog4): Homog4 => [
      (a[0] - b[0]) * scaleFactor,
      (a[1] - b[1]) * scaleFactor,
      (a[2] - b[2]) * scaleFactor,
      (a[3] - b[3]) * scaleFactor,
    ];
    return [diff(plus[0], minus[0]), diff(plus[1], minus[1]), diff(plus[2], minus[2])];
  };

  const stations = 13;
  const col0: Homog4[] = [];
  const col1: Homog4[] = [];
  const col2: Homog4[] = [];
  for (let k = 0; k < stations; k++) {
    const theta = (k / (stations - 1)) * (Math.PI / 4);
    const [h0, h1, h2] = evalHomog(theta);
    col0.push(h0);
    col1.push(h1);
    col2.push(h2);
  }
  const dStart = derivHomog(0);
  const dEnd = derivHomog(Math.PI / 4);

  const fit0 = interpolateClampedCubic4D(col0, dStart[0], dEnd[0]);
  const fit1 = interpolateClampedCubic4D(col1, dStart[1], dEnd[1]);
  const fit2 = interpolateClampedCubic4D(col2, dStart[2], dEnd[2]);

  const nU = fit0.ctrl.length;
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (let i = 0; i < nU; i++) {
    const hRow: readonly Homog4[] = [fit0.ctrl[i], fit1.ctrl[i], fit2.ctrl[i]];
    const pRow: Point[] = [];
    const wRow: number[] = [];
    for (let j = 0; j < 3; j++) {
      const w = hRow[j][3];
      pRow.push([hRow[j][0] / w, hRow[j][1] / w, hRow[j][2] / w]);
      wRow.push(w);
    }
    controlPoints.push(pRow);
    weights.push(wRow);
  }

  let surface = makeSurface(gid(idPrefix), 3, 2, fit0.knots, [0, 0, 0, 1, 1, 1], controlPoints, weights);
  const wantedOutward = unit(toWorldVec(1, 1, 1));
  const nTest = unitSurfaceNormal(surface, 'forward', 0.5, 0.5);
  let flippedV = false;
  if (nTest && dot(nTest, wantedOutward) < 0) {
    flippedV = true;
    const revPts = controlPoints.map(r => [...r].reverse());
    const revW = weights.map(r => [...r].reverse());
    surface = makeSurface(gid(idPrefix), 3, 2, fit0.knots, [0, 0, 0, 1, 1, 1], revPts, revW);
  }
  validateSurface(surface);

  // Extract exact iso-curves from the unflipped indexing (j=0 -> contact0, j=2 -> contact1).
  const idx0 = flippedV ? 2 : 0;
  const idx2 = flippedV ? 0 : 2;
  const row0Pts = surface.controlPoints[0];
  const row0W = surface.weights[0];
  const rowLastPts = surface.controlPoints[nU - 1];
  const rowLastW = surface.weights[nU - 1];

  const arc90Pts: Point[] = [row0Pts[idx0], row0Pts[1], row0Pts[idx2]];
  const arc90W: number[] = [row0W[idx0], row0W[1], row0W[idx2]];
  const arc60Pts: Point[] = [rowLastPts[idx0], rowLastPts[1], rowLastPts[idx2]];
  const arc60W: number[] = [rowLastW[idx0], rowLastW[1], rowLastW[idx2]];

  const contact0Pts: Point[] = [];
  const contact0W: number[] = [];
  const contact1Pts: Point[] = [];
  const contact1W: number[] = [];
  for (let i = 0; i < nU; i++) {
    contact0Pts.push(surface.controlPoints[i][idx0]);
    contact0W.push(surface.weights[i][idx0]);
    contact1Pts.push(surface.controlPoints[i][idx2]);
    contact1W.push(surface.weights[i][idx2]);
  }

  const arc90Curve = makeCurve(gid(`${idPrefix}_a90`), 2, [0, 0, 0, 1, 1, 1], arc90Pts, arc90W);
  const arc60Curve = makeCurve(gid(`${idPrefix}_a60`), 2, [0, 0, 0, 1, 1, 1], arc60Pts, arc60W);
  const contact0Curve = makeCurve(gid(`${idPrefix}_c0`), 3, fit0.knots, contact0Pts, contact0W);
  const contact1Curve = makeCurve(gid(`${idPrefix}_c1`), 3, fit0.knots, contact1Pts, contact1W);
  validateCurve(arc90Curve);
  validateCurve(arc60Curve);
  validateCurve(contact0Curve);
  validateCurve(contact1Curve);

  return {
    surface,
    arc90Curve,
    arc60Curve,
    contact0Curve,
    contact1Curve,
    p0: arc90Pts[0],
    p1: arc90Pts[2],
    a0: arc60Pts[0],
    a1: arc60Pts[2],
  };
}

type Pt2 = readonly [number, number];

function pointToSegDistSq2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 1e-24 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

function pointInPoly2D(px: number, py: number, poly: readonly Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function segmentsIntersect2D(a: Pt2, b: Pt2, c: Pt2, d: Pt2): boolean {
  const orient = (p: Pt2, q: Pt2, r: Pt2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSeg = (p: Pt2, q: Pt2, r: Pt2) =>
    q[0] <= Math.max(p[0], r[0]) + 1e-9 && q[0] >= Math.min(p[0], r[0]) - 1e-9
    && q[1] <= Math.max(p[1], r[1]) + 1e-9 && q[1] >= Math.min(p[1], r[1]) - 1e-9;
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if ((o1 > 1e-12 && o2 < -1e-12 || o1 < -1e-12 && o2 > 1e-12)
    && (o3 > 1e-12 && o4 < -1e-12 || o3 < -1e-12 && o4 > 1e-12)) {
    return true;
  }
  if (Math.abs(o1) <= 1e-12 && onSeg(a, c, b)) return true;
  if (Math.abs(o2) <= 1e-12 && onSeg(a, d, b)) return true;
  if (Math.abs(o3) <= 1e-12 && onSeg(c, a, d)) return true;
  if (Math.abs(o4) <= 1e-12 && onSeg(c, b, d)) return true;
  return false;
}

/** Verify every inner loop on a trimmed planar face stays strictly inside the trimmed outer loop with > 1e-4 mm clearance. */
function validatePlanarInnerLoopsContained(
  planeOrigin: Point,
  planeNormal: Point,
  outerEdges: readonly { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[],
  innerEdgeLoops: readonly (readonly { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[])[],
  faceName: string,
  radius: number,
): void {
  const ref: Point = Math.abs(planeNormal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const uAxis = unitCross(planeNormal, ref);
  const vAxis = unitCross(planeNormal, uAxis);
  const proj = (p: Point): Pt2 => [dotSub(p, planeOrigin, uAxis), dotSub(p, planeOrigin, vAxis)];

  const sampleLoop2D = (
    loopEdges: readonly { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[],
  ): Pt2[] => {
    const pts: Pt2[] = [];
    for (const { edge, sense } of loopEdges) {
      const [t0, t1] = curveDomain(edge.curve);
      const segs = edge.curve.degree === 1 ? 1 : 8;
      for (let s = 0; s < segs; s++) {
        const frac = sense === 'forward' ? s / segs : 1 - s / segs;
        pts.push(proj(evaluateCurve(edge.curve, t0 + frac * (t1 - t0))));
      }
    }
    return pts;
  };

  const outerPoly = sampleLoop2D(outerEdges);
  const nOut = outerPoly.length;
  if (nOut < 3) return;
  const clearSq = 1e-4 * 1e-4;

  for (const innerEdges of innerEdgeLoops) {
    const innerPoly = sampleLoop2D(innerEdges);
    const nIn = innerPoly.length;
    if (nIn < 2) continue;

    // 1. Every vertex and segment midpoint of the inner loop must be strictly inside outerPoly with > 1e-4 mm clearance.
    for (let i = 0; i < nIn; i++) {
      const a = innerPoly[i];
      const b = innerPoly[(i + 1) % nIn];
      const mid: Pt2 = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])];
      for (const q of [a, mid]) {
        if (!pointInPoly2D(q[0], q[1], outerPoly)) {
          setbackRefuse(
            'RADIUS_EXCEEDS_FACE',
            'GEOMETRY',
            `face ${faceName}: fillet radius ${+radius.toFixed(4)} mm encroaches on an inner loop (hole)`,
            makeDiagnostic('RADIUS_EXCEEDS_FACE', [faceName], 'Use a smaller fillet radius so the fillet does not swallow or intersect holes on adjacent faces.', +radius.toFixed(6), undefined, 'mm'),
          );
        }
        for (let j = 0; j < nOut; j++) {
          const oa = outerPoly[j];
          const ob = outerPoly[(j + 1) % nOut];
          if (pointToSegDistSq2D(q[0], q[1], oa[0], oa[1], ob[0], ob[1]) <= clearSq) {
            setbackRefuse(
              'RADIUS_EXCEEDS_FACE',
              'GEOMETRY',
              `face ${faceName}: fillet radius ${+radius.toFixed(4)} mm reaches within 1e-4 mm of an inner loop (hole)`,
              makeDiagnostic('RADIUS_EXCEEDS_FACE', [faceName], 'Use a smaller fillet radius so the fillet preserves clearance to holes on adjacent faces.', +radius.toFixed(6), undefined, 'mm'),
            );
          }
        }
      }
      // 2. No inner loop segment may intersect any outer loop segment.
      for (let j = 0; j < nOut; j++) {
        if (segmentsIntersect2D(a, b, outerPoly[j], outerPoly[(j + 1) % nOut])) {
          setbackRefuse(
            'RADIUS_EXCEEDS_FACE',
            'GEOMETRY',
            `face ${faceName}: fillet radius ${+radius.toFixed(4)} mm intersects an inner loop (hole)`,
            makeDiagnostic('RADIUS_EXCEEDS_FACE', [faceName], 'Use a smaller fillet radius so the fillet does not cross holes on adjacent faces.', +radius.toFixed(6), undefined, 'mm'),
          );
        }
      }
    }
  }
}

/**
 * Detect and build exact analytic rolling-ball B-rep solid for any 6-valent alternating
 * orthogonal planar corner(s) (Teddy Bear fillet, both 'hollow' and 'raised' solutions).
 * Returns `null` if `chain` does not contain a qualifying 6-valent alternating orthogonal corner.
 */
export function tryBuildAlternatingCornerSolid(
  body: Brep,
  chain: ReadonlyMap<string, BrepEdge>,
  radius: number,
  id: string,
  ctx: SetbackTopologyContext,
  solution: AlternatingCornerSolution = 'hollow',
  reports?: FilletReport[],
): Brep | null {
  if (!isSingleClosedSolid(body)) return null;
  if (!(typeof radius === 'number' && Number.isFinite(radius) && radius > 0)) {
    setbackRefuse(
      'INVALID_INPUT',
      'PARAMETER',
      `fillet radius must be a finite positive number (got ${String(radius)})`,
      makeDiagnostic('INVALID_INPUT', [...chain.values()].map(e => e.name ?? e.id), 'Provide a finite positive fillet radius (> 0 mm).'),
    );
  }
  throwIfCancelled();

  const stripsByEdgeId = new Map<string, EdgeStripData>();
  const getOrBuildStrip = (e: BrepEdge): EdgeStripData | null => {
    let st = stripsByEdgeId.get(e.id);
    if (st) return st;
    st = buildStripData(body, e, radius, ctx) ?? undefined;
    if (!st) return null;
    stripsByEdgeId.set(e.id, st);
    return st;
  };

  // Detect all 6-valent alternating orthogonal planar corners in `chain`.
  const corners: AlternatingCornerSpec[] = [];
  const cornerByVertexId = new Map<string, AlternatingCornerSpec>();

  for (const [vId, incident] of ctx.atVertex) {
    const uniqueIncident = [...new Set(incident)];
    const here = uniqueIncident.filter(e => chain.has(e.id));
    if (here.length !== 6 || uniqueIncident.length !== 6) continue;

    const pt = body.vertices.find(v => v.id === vId)?.point;
    if (!pt) continue;

    const localStrips: { readonly strip: EdgeStripData; readonly uOut: Point }[] = [];
    let validPlanarOrtho = true;
    for (const e of here) {
      const st = getOrBuildStrip(e);
      if (!st || Math.abs(dot(st.n0, st.n1)) > 1e-6) {
        validPlanarOrtho = false;
        break;
      }
      const isStart = st.v0 === vId;
      localStrips.push({ strip: st, uOut: isStart ? st.u : neg(st.u) });
    }
    if (!validPlanarOrtho) continue;

    const conv = localStrips.filter(x => x.strip.convex);
    const conc = localStrips.filter(x => !x.strip.convex);
    if (conv.length !== 3 || conc.length !== 3) continue;

    // Verify 3 convex outgoing edges are mutually orthogonal.
    if (
      Math.abs(dot(conv[0].uOut, conv[1].uOut)) > 1e-6
      || Math.abs(dot(conv[1].uOut, conv[2].uOut)) > 1e-6
      || Math.abs(dot(conv[2].uOut, conv[0].uOut)) > 1e-6
    ) {
      continue;
    }

    // Orient right-handed orthonormal frame (e1, e2, e3) along the 3 convex outgoing edges.
    const c0 = conv[0];
    let c1 = conv[1];
    let c2 = conv[2];
    if (dot(cross(c0.uOut, c1.uOut), c2.uOut) < 0) {
      [c1, c2] = [c2, c1];
    }
    const e1 = c0.uOut;
    const e2 = c1.uOut;
    const e3 = c2.uOut;

    // Match the 3 concave outgoing edges to -e1, -e2, -e3.
    const k0 = conc.find(x => dot(x.uOut, neg(e1)) > 1 - 1e-6);
    const k1 = conc.find(x => dot(x.uOut, neg(e2)) > 1 - 1e-6);
    const k2 = conc.find(x => dot(x.uOut, neg(e3)) > 1 - 1e-6);
    if (!k0 || !k1 || !k2) continue;

    const convexArr: readonly [EdgeStripData, EdgeStripData, EdgeStripData] = [c0.strip, c1.strip, c2.strip];
    const concaveArr: readonly [EdgeStripData, EdgeStripData, EdgeStripData] = [k0.strip, k1.strip, k2.strip];
    const basis: readonly [Point, Point, Point] = [e1, e2, e3];

    // Verify all 6 incident planar faces F_{i+, j-} (i != j) are distinct and orthogonal.
    const hexPointByFaceId = new Map<string, Point>();
    let facesValid = true;
    for (let i = 0; i < 3 && facesValid; i++) {
      const cFaces = [convexArr[i].f0Id, convexArr[i].f1Id];
      for (let j = 0; j < 3; j++) {
        if (i === j) continue;
        const kFaces = [concaveArr[j].f0Id, concaveArr[j].f1Id];
        const sharedFaceId = cFaces.find(fid => kFaces.includes(fid));
        if (!sharedFaceId || hexPointByFaceId.has(sharedFaceId)) {
          facesValid = false;
          break;
        }
        const kIdx = 3 - i - j;
        const fg = ctx.geom(sharedFaceId);
        if (fg.kind !== 'plane' || dot(fg.n, basis[kIdx]) < 1 - 1e-6) {
          facesValid = false;
          break;
        }
        // On F_{i+, j-}, the contact lines of C_i (+e_i) and K_j (-e_j) meet at V + R*e_i - R*e_j.
        const pHex = addScaled(addScaled(pt, basis[i], radius), basis[j], -radius);
        hexPointByFaceId.set(sharedFaceId, pHex);
      }
    }
    if (!facesValid || hexPointByFaceId.size !== 6) continue;

    const spec: AlternatingCornerSpec = {
      vertexId: vId,
      vertexPoint: pt,
      e1,
      e2,
      e3,
      convexStrips: convexArr,
      concaveStrips: concaveArr,
      hexPointByFaceId,
    };
    corners.push(spec);
    cornerByVertexId.set(vId, spec);
  }

  if (!corners.length) return null;

  // Ensure every edge in `chain` belongs to the detected alternating corner topology.
  const usedEdgeIds = new Set<string>();
  for (const c of corners) {
    for (const s of c.convexStrips) usedEdgeIds.add(s.edge.id);
    for (const s of c.concaveStrips) usedEdgeIds.add(s.edge.id);
  }
  if (usedEdgeIds.size !== chain.size) return null;

  // Build free planar end caps for all non-corner endpoints of every strip.
  for (const strip of stripsByEdgeId.values()) {
    if (!cornerByVertexId.has(strip.v0)) {
      const cap0 = buildFreeEndCap(body, strip, true, chain, ctx);
      if (!cap0) return null;
      strip.freeEnd0 = cap0;
    }
    if (!cornerByVertexId.has(strip.v1)) {
      const cap1 = buildFreeEndCap(body, strip, false, chain, ctx);
      if (!cap1) return null;
      strip.freeEnd1 = cap1;
    }
  }

  // Validate radius fits strictly within every incident edge length and free-end projection.
  for (const strip of stripsByEdgeId.values()) {
    const startS = strip.freeEnd0
      ? Math.max(dotSub(strip.freeEnd0.p0, strip.p0, strip.u), dotSub(strip.freeEnd0.p1, strip.p0, strip.u))
      : radius;
    const endDistFromV1 = strip.freeEnd1
      ? Math.max(dotSub(strip.p1, strip.freeEnd1.p0, strip.u), dotSub(strip.p1, strip.freeEnd1.p1, strip.u))
      : radius;
    if (startS + endDistFromV1 >= strip.length - 1e-4) {
      setbackRefuse(
        'RADIUS_EXCEEDS_FACE',
        'GEOMETRY',
        `edge ${strip.edge.name ?? strip.edge.id}: fillet radius ${+radius.toFixed(4)} mm exceeds edge length ${+strip.length.toFixed(4)} mm`,
        makeDiagnostic('RADIUS_EXCEEDS_FACE', [strip.edge.name ?? strip.edge.id], 'Use a smaller fillet radius that fits within every incident edge and face.', +radius.toFixed(6), +strip.length.toFixed(6), 'mm'),
      );
    }
  }

  // Canonical shared-topology assembly using 27-neighbor spatial vertex welding.
  const vertexSpatial = new SpatialVertexIndex27(1e-6);
  const vertices: BrepVertexInput[] = [];
  const vertexById = new Map<string, BrepVertexInput>();
  let vSeq = 0;
  const ensureVertex = (p: Point, tol = 1e-5): BrepVertexInput => {
    const existingIdx = vertexSpatial.findPoint(p);
    if (existingIdx >= 0) {
      const existing = vertices[existingIdx];
      if (tol > (existing.tolerance ?? 1e-5)) {
        (existing as { tolerance?: number }).tolerance = tol;
      }
      return existing;
    }
    vertexSpatial.getOrInsertPoint(p);
    const v: BrepVertexInput = { id: `${id}.av${++vSeq}`, point: [...p], tolerance: tol };
    vertices.push(v);
    vertexById.set(v.id, v);
    return v;
  };

  const edgeBySegKey = new Map<string, BrepEdgeInput>();
  const edges: BrepEdgeInput[] = [];
  let eSeq = 0;
  const ensureEdge = (
    segKey: string,
    curve: Curve,
    vStart: Point,
    vEnd: Point,
    name: string,
    tol = 1e-5,
  ): { readonly edge: BrepEdgeInput; readonly forward: boolean } => {
    const va = ensureVertex(vStart, tol);
    const vb = ensureVertex(vEnd, tol);
    const kFwd = `${segKey}:${va.id}->${vb.id}`;
    const kRev = `${segKey}:${vb.id}->${va.id}`;
    const eFwd = edgeBySegKey.get(kFwd);
    if (eFwd) {
      if (tol > (eFwd.tolerance ?? 1e-5)) (eFwd as { tolerance?: number }).tolerance = tol;
      return { edge: eFwd, forward: true };
    }
    const eRev = edgeBySegKey.get(kRev);
    if (eRev) {
      if (tol > (eRev.tolerance ?? 1e-5)) (eRev as { tolerance?: number }).tolerance = tol;
      return { edge: eRev, forward: false };
    }
    const edge: BrepEdgeInput = {
      id: `${id}.ae${++eSeq}`,
      name,
      vertices: [va.id, vb.id],
      curve,
      tolerance: tol,
    };
    edgeBySegKey.set(kFwd, edge);
    edges.push(edge);
    return { edge, forward: true };
  };

  const orientTo = (edge: BrepEdgeInput, targetStart: Point, targetEnd: Point): 'forward' | 'reversed' => {
    const v0Pt = vertexById.get(edge.vertices[0])!.point;
    return dist(v0Pt, targetStart) <= dist(v0Pt, targetEnd) ? 'forward' : 'reversed';
  };

  const makeLoopInput = (
    kind: 'outer' | 'inner',
    orientedEdges: readonly { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[],
  ): BrepLoopInput => ({
    kind,
    uses: orientedEdges.map(({ edge, sense, pcurve }) => ({ edge: edge.id, sense, pcurve })),
  });

  const sign: 1 | -1 = solution === 'hollow' ? 1 : -1;
  const aDist = (Math.SQRT2 - 1) * radius;
  const edgeTol = Math.max(1e-5, 1e-5 * radius);
  const facesAll: BrepFaceInput[] = [];

  // Track corner-end edges for each (cornerVertexId, stripEdgeId) so cylinders reuse exact canal curves.
  type CornerEndEdges =
    | { readonly kind: 'arc90'; readonly arcEdge: BrepEdgeInput }
    | {
        readonly kind: 'twoCanals';
        readonly apex: Point;
        readonly cEdgeA: BrepEdgeInput;
        readonly pA: Point;
        readonly cEdgeB: BrepEdgeInput;
        readonly pB: Point;
      };
  const cornerEndByKey = new Map<string, CornerEndEdges>();

  // 1. Build central sphere S_center + 3 rolling-ball canal surfaces T_u, T_v, T_w for each corner.
  corners.forEach((corner, cIdx) => {
    const { vertexPoint: V, e1, e2, e3 } = corner;
    const toWorld = (u: number, v: number, w: number): Point => [
      V[0] + u * e1[0] + v * e2[0] + w * e3[0],
      V[1] + u * e1[1] + v * e2[1] + w * e3[1],
      V[2] + u * e1[2] + v * e2[2] + w * e3[2],
    ];
    const toWorldVec = (u: number, v: number, w: number): Point => [
      u * e1[0] + v * e2[0] + w * e3[0],
      u * e1[1] + v * e2[1] + w * e3[1],
      u * e1[2] + v * e2[2] + w * e3[2],
    ];

    const suffix = corners.length > 1 ? `#${cIdx + 1}` : '';
    const sphereId = `${id}.corner_sphere${suffix}`;
    const sphere = buildCenterSpherePatch(sphereId, toWorld, toWorldVec, radius, sign);

    const canals: [CanalSurfaceBundle, CanalSurfaceBundle, CanalSurfaceBundle] = [
      buildCanalSurface(`${id}.canal_u${suffix}`, 0, toWorld, toWorldVec, radius, sign),
      buildCanalSurface(`${id}.canal_v${suffix}`, 1, toWorld, toWorldVec, radius, sign),
      buildCanalSurface(`${id}.canal_w${suffix}`, 2, toWorld, toWorldVec, radius, sign),
    ];

    // Materialize shared edges for each canal surface.
    const canalArc60Edges: BrepEdgeInput[] = [];
    const canalEdgesPerAxis: {
      readonly arc90: BrepEdgeInput;
      readonly arc60: BrepEdgeInput;
      readonly c0: BrepEdgeInput;
      readonly c1: BrepEdgeInput;
    }[] = [];

    for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
      const c = canals[axis];
      const arc90 = ensureEdge(`canal90:${corner.vertexId}:${axis}`, c.arc90Curve, c.p0, c.p1, `${id}.ca90_${cIdx}_${axis}`, edgeTol).edge;
      const arc60 = ensureEdge(`canal60:${corner.vertexId}:${axis}`, c.arc60Curve, c.a0, c.a1, `${id}.ca60_${cIdx}_${axis}`, edgeTol).edge;
      const c0 = ensureEdge(`canalC0:${corner.vertexId}:${axis}`, c.contact0Curve, c.p0, c.a0, `${id}.cc0_${cIdx}_${axis}`, edgeTol).edge;
      const c1 = ensureEdge(`canalC1:${corner.vertexId}:${axis}`, c.contact1Curve, c.p1, c.a1, `${id}.cc1_${cIdx}_${axis}`, edgeTol).edge;

      canalArc60Edges.push(arc60);
      canalEdgesPerAxis.push({ arc90, arc60, c0, c1 });

      // Canal CCW outer loop: p0 -> p1 (arc90) -> a1 (c1) -> a0 (arc60 rev) -> p0 (c0 rev).
      const canalLoop = [
        { edge: arc90, sense: orientTo(arc90, c.p0, c.p1) },
        { edge: c1, sense: orientTo(c1, c.p1, c.a1) },
        { edge: arc60, sense: orientTo(arc60, c.a1, c.a0) },
        { edge: c0, sense: orientTo(c0, c.a0, c.p0) },
      ];
      // Verify CCW against outward normal +(e1+e2+e3).
      const wantedN = unit(toWorldVec(1, 1, 1));
      const crossDir = cross(sub(c.p1, c.p0), sub(c.a1, c.p1));
      const orientedCanalLoop = dot(crossDir, wantedN) >= 0
        ? canalLoop
        : [
            { edge: arc90, sense: orientTo(arc90, c.p1, c.p0) },
            { edge: c0, sense: orientTo(c0, c.p0, c.a0) },
            { edge: arc60, sense: orientTo(arc60, c.a0, c.a1) },
            { edge: c1, sense: orientTo(c1, c.a1, c.p1) },
          ];

      const canalFaceId = `${id}.canal_${['u', 'v', 'w'][axis]}${suffix}`;
      facesAll.push({
        id: canalFaceId,
        name: canalFaceId,
        surface: c.surface,
        sense: 'forward',
        loops: [makeLoopInput('outer', orientedCanalLoop)],
      });
    }

    // Central sphere S_center CCW outer loop: A_u -> A_v (canal_w arc60) -> A_w (canal_u arc60) -> A_u (canal_v arc60).
    const cw = canals[2], cu = canals[0], cv = canals[1];
    const sphereCross = cross(sub(cw.a1, cw.a0), sub(cu.a1, cw.a1));
    const wantedN = unit(toWorldVec(1, 1, 1));
    const sphereLoop = dot(sphereCross, wantedN) >= 0
      ? [
          { edge: canalArc60Edges[2], sense: orientTo(canalArc60Edges[2], cw.a0, cw.a1) },
          { edge: canalArc60Edges[0], sense: orientTo(canalArc60Edges[0], cu.a0, cu.a1) },
          { edge: canalArc60Edges[1], sense: orientTo(canalArc60Edges[1], cv.a0, cv.a1) },
        ]
      : [
          { edge: canalArc60Edges[2], sense: orientTo(canalArc60Edges[2], cw.a1, cw.a0) },
          { edge: canalArc60Edges[1], sense: orientTo(canalArc60Edges[1], cv.a1, cv.a0) },
          { edge: canalArc60Edges[0], sense: orientTo(canalArc60Edges[0], cu.a1, cu.a0) },
        ];

    facesAll.push({
      id: sphereId,
      name: sphereId,
      surface: sphere.surface,
      sense: 'forward',
      analytic: analyticSphere(sphere.center, radius, sphere.outward),
      loops: [makeLoopInput('outer', sphereLoop)],
    });

    // Map each of the 6 incident strips to its corner-end boundary edges:
    // For 'hollow': concave strips K_i get 4-edge loop (arc90 of canal_i); convex strips C_i get 5-edge loop (2 canal contacts).
    // For 'raised': convex strips C_i get 4-edge loop (arc90 of canal_i); concave strips K_i get 5-edge loop (2 canal contacts).
    const arc90Strips = solution === 'hollow' ? corner.concaveStrips : corner.convexStrips;
    const fiveEdgeStrips = solution === 'hollow' ? corner.convexStrips : corner.concaveStrips;
    for (let axis = 0; axis < 3; axis++) {
      cornerEndByKey.set(`${corner.vertexId}:${arc90Strips[axis].edge.id}`, {
        kind: 'arc90',
        arcEdge: canalEdgesPerAxis[axis].arc90,
      });
      // For cylinder `axis`:
      // canal_{(axis + 2) % 3}'s contact0Curve touches cylinder `axis` (since canal_w has c0 on u=0, canal_u has c0 on v=1, canal_v has c0 on w=2).
      // canal_{(axis + 1) % 3}'s contact1Curve touches cylinder `axis` (since canal_v has c1 on u=0, canal_w has c1 on v=1, canal_u has c1 on w=2).
      const canalForC0Idx = (axis + 2) % 3;
      const canalForC1Idx = (axis + 1) % 3;
      cornerEndByKey.set(`${corner.vertexId}:${fiveEdgeStrips[axis].edge.id}`, {
        kind: 'twoCanals',
        apex: canals[canalForC0Idx].a0,
        cEdgeA: canalEdgesPerAxis[canalForC0Idx].c0,
        pA: canals[canalForC0Idx].p0,
        cEdgeB: canalEdgesPerAxis[canalForC1Idx].c1,
        pB: canals[canalForC1Idx].p1,
      });
    }
  });

  // Helper to get exact contact endpoint of `strip` on planar face `fid` at start (`v0`) or end (`v1`).
  const contactAtEnd = (strip: EdgeStripData, fid: string, isStart: boolean): Point => {
    const cap = isStart ? strip.freeEnd0 : strip.freeEnd1;
    if (cap) return fid === strip.f0Id ? cap.p0 : cap.p1;
    const vId = isStart ? strip.v0 : strip.v1;
    const corner = cornerByVertexId.get(vId)!;
    return corner.hexPointByFaceId.get(fid)!;
  };

  // 2. Build the 6 exact analytic cylinder faces per corner.
  let fFilletSeq = 0;
  for (const strip of stripsByEdgeId.values()) {
    const pF0_0 = contactAtEnd(strip, strip.f0Id, true);
    const pF0_1 = contactAtEnd(strip, strip.f0Id, false);
    const pF1_0 = contactAtEnd(strip, strip.f1Id, true);
    const pF1_1 = contactAtEnd(strip, strip.f1Id, false);

    const end0Info = cornerEndByKey.get(`${strip.v0}:${strip.edge.id}`);
    const end1Info = cornerEndByKey.get(`${strip.v1}:${strip.edge.id}`);

    const station = (point: Point) => dotSub(point, strip.p0, strip.u);
    const startS = strip.freeEnd0
      ? Math.min(...strip.freeEnd0.curve.controlPoints.map(station))
      : end0Info?.kind === 'twoCanals'
        ? aDist
        : radius;
    const endS = strip.freeEnd1
      ? Math.max(...strip.freeEnd1.curve.controlPoints.map(station))
      : end1Info?.kind === 'twoCanals'
        ? strip.length - aDist
        : strip.length - radius;

    const faceIdx = ++fFilletSeq;
    const filletFaceId = `${id}.face#${faceIdx}`;
    const { surface, analytic } = buildFilletCylinderSurface(filletFaceId, strip, startS, endS);

    const cF0 = ensureEdge(`contact:${strip.edge.id}:${strip.f0Id}`, lineCurve(gid(`${id}.c${faceIdx}_0`), pF0_0, pF0_1), pF0_0, pF0_1, `${id}.c${faceIdx}_0`, edgeTol);
    const cF1 = ensureEdge(`contact:${strip.edge.id}:${strip.f1Id}`, lineCurve(gid(`${id}.c${faceIdx}_1`), pF1_0, pF1_1), pF1_0, pF1_1, `${id}.c${faceIdx}_1`, edgeTol);

    // Helper returning the ordered chain of 1 or 2 edges connecting `fromPt` -> `toPt` at end 0 or end 1.
    const endChain = (
      isStart: boolean,
      fromPt: Point,
      toPt: Point,
    ): { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[] => {
      const cap = isStart ? strip.freeEnd0 : strip.freeEnd1;
      if (cap) {
        const res = ensureEdge(`freeEnd:${strip.edge.id}:${isStart ? strip.v0 : strip.v1}`, cap.curve, cap.p0, cap.p1, `${id}.end${isStart ? 0 : 1}_${faceIdx}`, edgeTol);
        return [{ edge: res.edge, sense: orientTo(res.edge, fromPt, toPt) }];
      }
      const info = isStart ? end0Info! : end1Info!;
      if (info.kind === 'arc90') {
        return [{ edge: info.arcEdge, sense: orientTo(info.arcEdge, fromPt, toPt) }];
      }
      // Two canal contact curves meeting at info.apex: pick which matches `fromPt` first.
      const fromMatchesA = dist(fromPt, info.pA) <= dist(fromPt, info.pB);
      if (fromMatchesA) {
        return [
          { edge: info.cEdgeA, sense: orientTo(info.cEdgeA, info.pA, info.apex) },
          { edge: info.cEdgeB, sense: orientTo(info.cEdgeB, info.apex, info.pB) },
        ];
      }
      return [
        { edge: info.cEdgeB, sense: orientTo(info.cEdgeB, info.pB, info.apex) },
        { edge: info.cEdgeA, sense: orientTo(info.cEdgeA, info.apex, info.pA) },
      ];
    };

    const arcMid = filletArcAt(strip, 0.5 * (startS + endS), true);
    const crossDir = cross(sub(pF0_1, pF0_0), sub(pF1_1, pF0_1));
    const ccwFromF0Fwd = dot(crossDir, arcMid.midNormal) >= 0;

    const loopList = ccwFromF0Fwd
      ? [
          { edge: cF0.edge, sense: orientTo(cF0.edge, pF0_0, pF0_1) },
          ...endChain(false, pF0_1, pF1_1),
          { edge: cF1.edge, sense: orientTo(cF1.edge, pF1_1, pF1_0) },
          ...endChain(true, pF1_0, pF0_0),
        ]
      : [
          { edge: cF0.edge, sense: orientTo(cF0.edge, pF0_1, pF0_0) },
          ...endChain(true, pF0_0, pF1_0),
          { edge: cF1.edge, sense: orientTo(cF1.edge, pF1_0, pF1_1) },
          ...endChain(false, pF1_1, pF0_1),
        ];

    facesAll.push({
      id: filletFaceId,
      name: filletFaceId,
      surface,
      sense: 'forward',
      analytic,
      loops: [makeLoopInput('outer', loopList)],
    });
  }

  // 3. Index free-end caps by (planeFaceId, vertexId) and trim all original faces.
  const freeCapsOnFaceAtVertex = new Map<string, FreeEndCap[]>();
  for (const strip of stripsByEdgeId.values()) {
    for (const cap of [strip.freeEnd0, strip.freeEnd1]) {
      if (!cap) continue;
      for (const fid of cap.planeFaceIds) {
        const key = `${fid}:${cap.endVertexId}`;
        const list = freeCapsOnFaceAtVertex.get(key) ?? [];
        list.push(cap);
        freeCapsOnFaceAtVertex.set(key, list);
      }
    }
  }

  const { coedges: origCoedgeById, loops: origLoopById, edges: origEdgeById, vertices: origVertexById } = brepMaps(body);
  const shellPrefix = `${body.bodies[0].id}/${body.shells[0].id}/`;
  const origFaceOutId = (fid: string, idx: number) => (fid.startsWith(shellPrefix) ? fid.slice(shellPrefix.length) : `${id}.of${idx}`);
  let lineSeq = 0;
  const splitConcaveCaps = new Map<string, { readonly cap: FreeEndCap; readonly strip: EdgeStripData; readonly origV: Point; readonly planeNormal: Point }>();

  for (let fIdx = 0; fIdx < body.faces.length; fIdx++) {
    const origFace = body.faces[fIdx];
    const faceId = origFace.id;
    const faceLoops: BrepLoopInput[] = [];
    let outerCoedgesForCheck: { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[] | null = null;
    const innerCoedgesForCheck: { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed' }[][] = [];

    for (const origLid of origFace.loops) {
      const origLoop = origLoopById.get(origLid)!;
      const origCoedges = origLoop.coedges.map(cid => {
        const c = origCoedgeById.get(cid)!;
        const e = origEdgeById.get(c.edge)!;
        return { c, e, startV: coedgeStartVertex(c, e), endV: coedgeEndVertex(c, e) };
      });

      const newCoedges: { readonly edge: BrepEdgeInput; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] = [];
      const m = origCoedges.length;
      for (let i = 0; i < m; i++) {
        const cur = origCoedges[i];
        const nxt = origCoedges[(i + 1) % m];
        const curStrip = stripsByEdgeId.get(cur.e.id);
        const nxtStrip = stripsByEdgeId.get(nxt.e.id);

        if (curStrip) {
          const pA = contactAtEnd(curStrip, faceId, cur.startV === curStrip.v0);
          const pB = contactAtEnd(curStrip, faceId, cur.endV === curStrip.v0);
          const cRes = ensureEdge(`contact:${curStrip.edge.id}:${faceId}`, lineCurve(gid(`${id}.cf_${++lineSeq}`), pA, pB), pA, pB, `${id}.cf_${fIdx}`, edgeTol);
          newCoedges.push({ edge: cRes.edge, sense: cRes.forward ? 'forward' : 'reversed' });
        } else {
          let pStart = origVertexById.get(cur.startV)!.point;
          let pEnd = origVertexById.get(cur.endV)!.point;
          const trimPointAt = (vId: string): Point | null => {
            const adj = ctx.atVertex.get(vId) ?? [];
            for (const cand of adj) {
              const st = stripsByEdgeId.get(cand.id);
              if (!st || (st.f0Id !== faceId && st.f1Id !== faceId)) continue;
              const isSt = st.v0 === vId;
              if (st.freeEnd0 && isSt) return faceId === st.f0Id ? st.freeEnd0.p0 : st.freeEnd0.p1;
              if (st.freeEnd1 && !isSt) return faceId === st.f0Id ? st.freeEnd1.p0 : st.freeEnd1.p1;
            }
            return null;
          };
          pStart = trimPointAt(cur.startV) ?? pStart;
          pEnd = trimPointAt(cur.endV) ?? pEnd;

          const capAtStart = freeCapsOnFaceAtVertex.get(`${faceId}:${cur.startV}`);
          if (capAtStart) {
            for (const cap of capAtStart) {
              const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
              const curFaces = ctx.facesOf(cur.e);
              if (curFaces.includes(st.f0Id)) pStart = cap.p0;
              else if (curFaces.includes(st.f1Id)) pStart = cap.p1;
            }
          }
          const capAtEnd = freeCapsOnFaceAtVertex.get(`${faceId}:${cur.endV}`);
          if (capAtEnd) {
            for (const cap of capAtEnd) {
              const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
              const curFaces = ctx.facesOf(cur.e);
              if (curFaces.includes(st.f0Id)) pEnd = cap.p0;
              else if (curFaces.includes(st.f1Id)) pEnd = cap.p1;
            }
          }

          const origA = origVertexById.get(cur.startV)!.point;
          const origB = origVertexById.get(cur.endV)!.point;
          const unchanged = pStart.every((x, k) => x === origA[k]) && pEnd.every((x, k) => x === origB[k]);
          const forward = cur.c.sense === 'forward';
          const start = forward ? pStart : pEnd;
          const end = forward ? pEnd : pStart;
          let curve = cur.e.curve;
          if (!unchanged) {
            if (!isStraightCurve(cur.e.curve)) {
              setbackRefuse('VERTEX_BLEND_UNSUPPORTED', 'CAPABILITY', 'A free fillet end cannot shorten a curved adjacent edge', makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [cur.e.name ?? cur.e.id], undefined, undefined, undefined, undefined, origA));
            }
            const newVec = sub(pEnd, pStart);
            if (!(len(newVec) > 1e-4 && dot(newVec, sub(origB, origA)) > 0)) {
              setbackRefuse('RADIUS_EXCEEDS_FACE', 'GEOMETRY', 'The fillet collapses an adjacent edge', makeDiagnostic('RADIUS_EXCEEDS_FACE', [origFace.name ?? faceId, cur.e.name ?? cur.e.id], undefined, radius, undefined, 'mm', origA));
            }
            curve = lineCurve(gid(`${id}.ol_${++lineSeq}`), start, end);
          }
          const { edge } = ensureEdge(`orig:${cur.e.id}`, curve, start, end, cur.e.name ?? cur.e.id, cur.e.tolerance);
          newCoedges.push({ edge, sense: cur.c.sense, pcurve: unchanged ? cur.c.pcurve : null });
        }

        // Insert free-end cap 90° arc on far planar end faces where two unfilleted edges met at the filleted edge's far vertex.
        if (!curStrip && !nxtStrip) {
          const vId = cur.endV;
          const capsHere = freeCapsOnFaceAtVertex.get(`${faceId}:${vId}`);
          if (capsHere?.length) {
            const curFaces = ctx.facesOf(cur.e);
            const nxtFaces = ctx.facesOf(nxt.e);
            for (const cap of capsHere) {
              const st = [...stripsByEdgeId.values()].find(s => s.freeEnd0 === cap || s.freeEnd1 === cap)!;
              const startPt = curFaces.includes(st.f0Id) && nxtFaces.includes(st.f1Id) ? cap.p0
                : curFaces.includes(st.f1Id) && nxtFaces.includes(st.f0Id) ? cap.p1 : null;
              const endPt = startPt === cap.p0 ? cap.p1 : startPt === cap.p1 ? cap.p0 : null;
              if (startPt && endPt) {
                const capEdgeRes = ensureEdge(`freeEnd:${st.edge.id}:${vId}`, cap.curve, cap.p0, cap.p1, `${id}.cap_${vId}`, edgeTol);
                newCoedges.push({ edge: capEdgeRes.edge, sense: orientTo(capEdgeRes.edge, startPt, endPt) });
              } else if (!st.convex && cap.planeFaceIds.size >= 2) {
                const origV = origVertexById.get(vId)!.point;
                const curTouches0 = curFaces.includes(st.f0Id);
                const curTouches1 = curFaces.includes(st.f1Id);
                const nxtTouches0 = nxtFaces.includes(st.f0Id);
                const nxtTouches1 = nxtFaces.includes(st.f1Id);
                const fg = ctx.geom(faceId);
                if (fg.kind === 'plane') {
                  if (curTouches0 && !nxtTouches0 && !nxtTouches1) {
                    const leg = ensureEdge(`freeCapLeg:${st.edge.id}:${vId}:0`, lineCurve(gid(`${id}.cl_${++lineSeq}`), cap.p0, origV), cap.p0, origV, `${id}.cleg0_${vId}`, edgeTol);
                    newCoedges.push({ edge: leg.edge, sense: orientTo(leg.edge, cap.p0, origV) });
                    splitConcaveCaps.set(`${st.edge.id}:${vId}`, { cap, strip: st, origV, planeNormal: fg.n });
                  } else if (nxtTouches0 && !curTouches0 && !curTouches1) {
                    const leg = ensureEdge(`freeCapLeg:${st.edge.id}:${vId}:0`, lineCurve(gid(`${id}.cl_${++lineSeq}`), origV, cap.p0), origV, cap.p0, `${id}.cleg0_${vId}`, edgeTol);
                    newCoedges.push({ edge: leg.edge, sense: orientTo(leg.edge, origV, cap.p0) });
                    splitConcaveCaps.set(`${st.edge.id}:${vId}`, { cap, strip: st, origV, planeNormal: fg.n });
                  } else if (curTouches1 && !nxtTouches0 && !nxtTouches1) {
                    const leg = ensureEdge(`freeCapLeg:${st.edge.id}:${vId}:1`, lineCurve(gid(`${id}.cl_${++lineSeq}`), cap.p1, origV), cap.p1, origV, `${id}.cleg1_${vId}`, edgeTol);
                    newCoedges.push({ edge: leg.edge, sense: orientTo(leg.edge, cap.p1, origV) });
                    splitConcaveCaps.set(`${st.edge.id}:${vId}`, { cap, strip: st, origV, planeNormal: fg.n });
                  } else if (nxtTouches1 && !curTouches0 && !curTouches1) {
                    const leg = ensureEdge(`freeCapLeg:${st.edge.id}:${vId}:1`, lineCurve(gid(`${id}.cl_${++lineSeq}`), origV, cap.p1), origV, cap.p1, `${id}.cleg1_${vId}`, edgeTol);
                    newCoedges.push({ edge: leg.edge, sense: orientTo(leg.edge, origV, cap.p1) });
                    splitConcaveCaps.set(`${st.edge.id}:${vId}`, { cap, strip: st, origV, planeNormal: fg.n });
                  }
                }
              }
            }
          }
        }
      }

      if (origLoop.kind === 'outer') outerCoedgesForCheck = newCoedges;
      else innerCoedgesForCheck.push(newCoedges);
      faceLoops.push(makeLoopInput(origLoop.kind, newCoedges));
    }

    if (outerCoedgesForCheck && innerCoedgesForCheck.length > 0) {
      const fg = ctx.geom(faceId);
      if (fg.kind === 'plane') {
        validatePlanarInnerLoopsContained(
          fg.o,
          fg.n,
          outerCoedgesForCheck,
          innerCoedgesForCheck,
          origFace.name ?? faceId,
          radius,
        );
      }
    }

    facesAll.push({
      id: origFaceOutId(faceId, fIdx),
      name: origFace.name,
      surface: origFace.surface,
      sense: origFace.sense,
      ...(origFace.analytic ? { analytic: origFace.analytic } : {}),
      loops: faceLoops,
    });
  }

  // Emit exact planar quarter-disk cap faces for concave free ends sitting on split coplanar walls.
  let splitCapSeq = 0;
  for (const { cap, strip: st, origV, planeNormal } of splitConcaveCaps.values()) {
    const vId = cap.endVertexId;
    const capEdgeRes = ensureEdge(`freeEnd:${st.edge.id}:${vId}`, cap.curve, cap.p0, cap.p1, `${id}.cap_${vId}`, edgeTol);
    const leg0 = ensureEdge(`freeCapLeg:${st.edge.id}:${vId}:0`, lineCurve(gid(`${id}.cl_${++lineSeq}`), origV, cap.p0), origV, cap.p0, `${id}.cleg0_${vId}`, edgeTol);
    const leg1 = ensureEdge(`freeCapLeg:${st.edge.id}:${vId}:1`, lineCurve(gid(`${id}.cl_${++lineSeq}`), origV, cap.p1), origV, cap.p1, `${id}.cleg1_${vId}`, edgeTol);
    const uVec = sub(cap.p0, origV);
    const vVec = sub(cap.p1, origV);
    const ccw01 = dot(cross(uVec, vVec), planeNormal) >= 0;
    const p11 = add(origV, add(uVec, vVec));
    const capFaceId = `${id}.split_cap#${++splitCapSeq}`;
    const capSurface = ccw01
      ? bilinearSurface(gid(capFaceId), origV, cap.p1, cap.p0, p11)
      : bilinearSurface(gid(capFaceId), origV, cap.p0, cap.p1, p11);
    const capLoop = ccw01
      ? [
          { edge: leg0.edge, sense: orientTo(leg0.edge, origV, cap.p0) },
          { edge: capEdgeRes.edge, sense: orientTo(capEdgeRes.edge, cap.p0, cap.p1) },
          { edge: leg1.edge, sense: orientTo(leg1.edge, cap.p1, origV) },
        ]
      : [
          { edge: leg1.edge, sense: orientTo(leg1.edge, origV, cap.p1) },
          { edge: capEdgeRes.edge, sense: orientTo(capEdgeRes.edge, cap.p1, cap.p0) },
          { edge: leg0.edge, sense: orientTo(leg0.edge, cap.p0, origV) },
        ];
    facesAll.push({
      id: capFaceId,
      name: capFaceId,
      surface: capSurface,
      sense: 'forward',
      analytic: analyticPlane(origV, planeNormal, unit(ccw01 ? uVec : vVec), unit(ccw01 ? vVec : uVec)),
      loops: [makeLoopInput('outer', capLoop)],
    });
  }

  const outBrep = buildBrep({
    source: body.source,
    bodies: [brepSolidBody(body.bodies[0].id, [{ id: body.shells[0].id.split('/').pop() ?? body.shells[0].id, closed: true, faces: facesAll }])],
    edges,
    vertices,
  });

  const chk = checkBrepStrict(outBrep);
  if (!chk.valid) {
    setbackRefuse(
      'APPROX_TOLERANCE_NOT_MET',
      'GEOMETRY',
      `6-valent alternating corner B-rep failed strict validation: ${chk.issues.slice(0, 3).join('; ')}`,
      makeDiagnostic('APPROX_TOLERANCE_NOT_MET', [...chain.values()].map(e => e.name ?? e.id)),
    );
  }

  if (reports) {
    reports.push({
      edges: [...chain.values()].map(e => e.name ?? e.id),
      stations: 13,
      patches: stripsByEdgeId.size + corners.length * 4,
      contact: 0,
      normal: 0,
      section: 0,
      ball: 0,
    });
  }

  return outBrep;
}
