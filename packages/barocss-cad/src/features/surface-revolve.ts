// Surface Revolve (layer 3 feature):
// Revolves an open or closed chain of 3D curves around an axis into a strict zero-thickness
// open (or closed-torus) sheet B-rep using exact tensor-product rational NURBS surfaces of revolution.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { curvePiece } from '../nurbs/curves/curve-segment.js';
import { buildBrep, checkBrep, lineCurve, type Brep, type BrepFaceInput } from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';

export type SurfaceRevolveDirection = 'one' | 'symmetric' | 'two';

export interface RevolveSurfaceSheetOptions {
  readonly id?: string;
  /** Connected open chain or closed loop of 3D meridian curves in world coordinates. */
  readonly curves: readonly Curve[];
  /** Point on the axis of revolution in world coordinates. */
  readonly axisOrigin: Point;
  /** Direction vector of the axis of revolution in world coordinates. */
  readonly axisDirection: Point;
  /** Primary revolution angle in degrees (1..360, default 360). */
  readonly angle?: number;
  /** Extent mode: one-sided, symmetric about the sketch plane, or two-sided. */
  readonly direction?: SurfaceRevolveDirection;
  /** Second-side revolution angle in degrees (used when direction === 'two'). */
  readonly angle2?: number;
  /** Flip revolution sweep direction (applies when direction === 'one'). */
  readonly flip?: boolean;
  readonly tolerance?: number;
}

export interface RevolveSurfaceSheetReport {
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedProfile: boolean;
  readonly fullRevolution: boolean;
  readonly direction: SurfaceRevolveDirection;
  readonly angle: number;
  readonly angle2: number;
}

export interface RevolveSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: RevolveSurfaceSheetReport;
}

export class SurfaceRevolveError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`surface revolve: ${detail}`, { code: refusal });
    this.name = 'SurfaceRevolveError';
  }
}

function rotatePointAboutAxis(p: Point, origin: Point, axis: Point, theta: number): Point {
  const d = sub(p, origin);
  const h = dot(d, axis);
  const radial = sub(d, scale(axis, h));
  const c = Math.cos(theta), s = Math.sin(theta);
  const rotated = add(scale(radial, c), scale(cross(axis, radial), s));
  return add(origin, add(scale(axis, h), rotated));
}

function radialDistance(p: Point, origin: Point, axis: Point): number {
  const d = sub(p, origin);
  const h = dot(d, axis);
  return len(sub(d, scale(axis, h)));
}

function rotateCurveAboutAxis(curve: Curve, id: string, origin: Point, axis: Point, theta: number): Curve {
  const out: Curve = {
    ...curve,
    id,
    controlPoints: curve.controlPoints.map(p => rotatePointAboutAxis(p, origin, axis, theta)),
  };
  validateCurve(out);
  return out;
}

interface AngularBasis {
  readonly knots: number[];
  readonly angles: number[];
  readonly weights: number[];
  readonly radialScales: number[];
}

function buildAngularBasis(thetaStart: number, sweep: number): AngularBasis {
  const spans = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const dTheta = sweep / spans;
  const wMid = Math.cos(dTheta / 2);
  const invW = 1 / wMid;
  const angles: number[] = [];
  const weights: number[] = [];
  const radialScales: number[] = [];
  const knots: number[] = [0, 0, 0];

  for (let s = 0; s < spans; s++) {
    const t0 = thetaStart + s * dTheta;
    const tMid = t0 + dTheta / 2;
    const t1 = thetaStart + (s + 1) * dTheta;
    if (s === 0) {
      angles.push(t0);
      weights.push(1);
      radialScales.push(1);
    }
    angles.push(tMid, t1);
    weights.push(wMid, 1);
    radialScales.push(invW, 1);
    const uEnd = (s + 1) / spans;
    if (s < spans - 1) knots.push(uEnd, uEnd);
    else knots.push(1, 1, 1);
  }
  return { knots, angles, weights, radialScales };
}

function buildParallelArcCurve(
  id: string,
  basePoint: Point,
  origin: Point,
  axis: Point,
  basis: AngularBasis,
): Curve {
  const d = sub(basePoint, origin);
  const h = dot(d, axis);
  const radial = sub(d, scale(axis, h));
  const perp = cross(axis, radial);
  const axialPt = add(origin, scale(axis, h));
  const cps: Point[] = basis.angles.map((ang, idx) => {
    const sc = basis.radialScales[idx];
    const rRot = add(scale(radial, Math.cos(ang)), scale(perp, Math.sin(ang)));
    return add(axialPt, scale(rRot, sc));
  });
  const curve: Curve = {
    kind: 'curve',
    id,
    degree: 2,
    knots: [...basis.knots],
    controlPoints: cps,
    weights: [...basis.weights],
  };
  validateCurve(curve);
  return curve;
}

function buildRevolvedSurfacePatch(
  id: string,
  meridian: Curve,
  origin: Point,
  axis: Point,
  basis: AngularBasis,
): Surface {
  const nU = meridian.controlPoints.length;
  const nV = basis.angles.length;
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];

  for (let i = 0; i < nU; i++) {
    const p = meridian.controlPoints[i];
    const wi = meridian.weights[i];
    const d = sub(p, origin);
    const h = dot(d, axis);
    const radial = sub(d, scale(axis, h));
    const perp = cross(axis, radial);
    const axialPt = add(origin, scale(axis, h));
    const rowPts: Point[] = [];
    const rowW: number[] = [];
    for (let j = 0; j < nV; j++) {
      const ang = basis.angles[j];
      const sc = basis.radialScales[j];
      const rRot = add(scale(radial, Math.cos(ang)), scale(perp, Math.sin(ang)));
      rowPts.push(add(axialPt, scale(rRot, sc)));
      rowW.push(wi * basis.weights[j]);
    }
    controlPoints.push(rowPts);
    weights.push(rowW);
  }

  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: meridian.degree,
    degreeV: 2,
    knotsU: [...meridian.knots],
    knotsV: [...basis.knots],
    controlPoints,
    weights,
  };
  validateSurface(surface);
  return surface;
}

/**
 * Revolves an open or closed chain of 3D meridian curves about `(axisOrigin, axisDirection)`
 * into a strict sheet B-rep (splitting angles > 180° into two 180° sectors with shared seam edges).
 */
export function revolveSurfaceSheet(options: RevolveSurfaceSheetOptions): RevolveSurfaceSheetResult {
  const id = options.id ?? 'surface_revolve';
  if (!options.curves.length) {
    throw new SurfaceRevolveError('INPUT', 'at least one meridian curve is required');
  }
  if (!(len(options.axisDirection) > 1e-9)) {
    throw new SurfaceRevolveError('PARAMETER', 'revolve axis direction must be non-zero');
  }
  const axis = unit(options.axisDirection);
  const origin = options.axisOrigin;

  const direction: SurfaceRevolveDirection = options.direction ?? 'one';
  if (direction !== 'one' && direction !== 'symmetric' && direction !== 'two') {
    throw new SurfaceRevolveError('INPUT', `direction must be one, symmetric, or two (got ${String(direction)})`);
  }
  const angle = options.angle ?? 360;
  if (!Number.isFinite(angle) || angle < 1e-3 || angle > 360 + 1e-6) {
    throw new SurfaceRevolveError('PARAMETER', `angle must be between 0° and 360° (got ${angle}°)`);
  }
  const angle2 = direction === 'two' ? (options.angle2 ?? 90) : 0;
  if (direction === 'two' && (!Number.isFinite(angle2) || angle2 < 1e-3 || angle + angle2 > 360 + 1e-6)) {
    throw new SurfaceRevolveError('PARAMETER', `angle + angle2 must lie in (0°, 360°] (got ${angle}° + ${angle2}°)`);
  }

  const allPts = options.curves.flatMap(c => c.controlPoints);
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));
  const poleTol = Math.max(tol * 10, 1e-5);

  // Split curves at interior C0 knots (multiplicity >= degree, e.g. multi-segment polylines) so each
  // smooth meridian span becomes its own smooth revolved face instead of a single kinked C0 face.
  const splitC0Curve = (c: Curve): Curve[] => {
    if (c.degree === 1 && c.controlPoints.length > 2) {
      const segs: Curve[] = [];
      for (let i = 0; i < c.controlPoints.length - 1; i++) {
        const a = c.controlPoints[i], b = c.controlPoints[i + 1];
        if (len(sub(b, a)) <= poleTol * 0.1) continue;
        segs.push(lineCurve(`${c.id}_s${i}`, a, b));
      }
      return segs.length ? segs : [c];
    }
    const [lo, hi] = curveDomain(c);
    const span = hi - lo;
    if (!(span > 0)) return [c];
    const c0Breaks: number[] = [];
    let i = c.degree + 1;
    const end = c.knots.length - c.degree - 1;
    while (i < end) {
      const u = c.knots[i];
      let j = i + 1;
      while (j < end && Math.abs(c.knots[j] - u) <= 1e-12 * span) j++;
      if (j - i >= c.degree && u > lo + 1e-9 * span && u < hi - 1e-9 * span) {
        c0Breaks.push(u);
      }
      i = j;
    }
    if (!c0Breaks.length) return [c];
    const params = [lo, ...c0Breaks, hi];
    const out: Curve[] = [];
    for (let k = 0; k < params.length - 1; k++) {
      out.push(curvePiece(c, params[k], params[k + 1], `${c.id}_s${k}`));
    }
    return out;
  };

  // Filter out degenerate zero-radius meridian segments that lie entirely on the revolve axis.
  const expandedCurves = options.curves.flatMap(splitC0Curve);
  const expN = expandedCurves.length;
  const isCurveActive = expandedCurves.map(c =>
    c.controlPoints.some(p => radialDistance(p, origin, axis) > poleTol),
  );
  const activeCount = isCurveActive.filter(Boolean).length;
  if (activeCount === 0) {
    throw new SurfaceRevolveError('GEOMETRY', 'profile lies entirely on the axis of revolution');
  }

  // If the original expanded curve list formed a closed loop and removing on-axis segments split
  // the remaining open chain across the array wrap boundary (e.g. [topSeg, axisSeg, bottomSeg, outerSeg]),
  // cyclically rotate the filtered chain starting immediately after a removed axis segment (#3686).
  let activeCurves: Curve[];
  if (activeCount < expN && expN >= 2) {
    let expIsClosed = true;
    for (let i = 0; i < expN; i++) {
      const curr = expandedCurves[i];
      const next = expandedCurves[(i + 1) % expN];
      const endCurr = curr.controlPoints[curr.controlPoints.length - 1];
      const startNext = next.controlPoints[0];
      if (len(sub(endCurr, startNext)) > poleTol * 5) {
        expIsClosed = false;
        break;
      }
    }
    if (expIsClosed) {
      let startIdx = 0;
      for (let i = 0; i < expN; i++) {
        if (isCurveActive[i] && !isCurveActive[(i + expN - 1) % expN]) {
          startIdx = i;
          break;
        }
      }
      activeCurves = [];
      for (let step = 0; step < expN; step++) {
        const idx = (startIdx + step) % expN;
        if (isCurveActive[idx]) activeCurves.push(expandedCurves[idx]);
      }
    } else {
      activeCurves = expandedCurves.filter((_, idx) => isCurveActive[idx]);
    }
  } else {
    activeCurves = expandedCurves.filter((_, idx) => isCurveActive[idx]);
  }

  // Verify continuity of the meridian chain and determine if it is closed (including n === 1 closed splines, #3686).
  for (let i = 0; i < activeCurves.length - 1; i++) {
    const endI = activeCurves[i].controlPoints[activeCurves[i].controlPoints.length - 1];
    const startNext = activeCurves[i + 1].controlPoints[0];
    if (len(sub(endI, startNext)) > poleTol * 5) {
      throw new SurfaceRevolveError('GEOMETRY', `meridian curve ${i} does not meet curve ${i + 1}`);
    }
  }
  const rawFirstStart = activeCurves[0].controlPoints[0];
  const rawLastEnd = activeCurves[activeCurves.length - 1].controlPoints[
    activeCurves[activeCurves.length - 1].controlPoints.length - 1
  ];
  const closedProfile = activeCurves.length >= 1 && len(sub(rawFirstStart, rawLastEnd)) <= poleTol * 5;

  // When a single smooth closed meridian spline (n === 1) is revolved, split it at its parametric
  // midpoint into 2 smooth meridian arcs so checkBrep never sees a 1-edge self-touching seam loop (#3686).
  if (closedProfile && activeCurves.length === 1) {
    const single = activeCurves[0];
    const [lo, hi] = curveDomain(single);
    const mid = 0.5 * (lo + hi);
    activeCurves = [
      curvePiece(single, lo, mid, `${single.id}_m0`),
      curvePiece(single, mid, hi, `${single.id}_m1`),
    ];
  }
  const n = activeCurves.length;
  const lastEnd = activeCurves[n - 1].controlPoints[activeCurves[n - 1].controlPoints.length - 1];

  const flip = options.flip === true;
  let theta0: number;
  let totalSweep: number;
  if (direction === 'one') {
    theta0 = 0;
    totalSweep = ((flip ? -1 : 1) * Math.min(360, angle) * Math.PI) / 180;
  } else if (direction === 'symmetric') {
    const rad = (Math.min(360, angle) * Math.PI) / 180;
    theta0 = -rad / 2;
    totalSweep = rad;
  } else {
    const rad1 = (angle * Math.PI) / 180;
    const rad2 = (angle2 * Math.PI) / 180;
    theta0 = -rad2;
    totalSweep = Math.min(2 * Math.PI, rad1 + rad2);
  }

  const fullRevolution = Math.abs(Math.abs(totalSweep) - 2 * Math.PI) <= 1e-6;
  const sectorCount = Math.abs(totalSweep) > Math.PI + 1e-6 ? 2 : 1;
  const sectorSweep = totalSweep / sectorCount;
  const stationCount = fullRevolution ? sectorCount : sectorCount + 1;

  // Base profile vertices P[0..M-1]
  const M = closedProfile ? n : n + 1;
  const basePoints: Point[] = [];
  for (let i = 0; i < n; i++) basePoints.push(activeCurves[i].controlPoints[0]);
  if (!closedProfile) basePoints.push(lastEnd);

  const isPole = basePoints.map(p => radialDistance(p, origin, axis) <= poleTol);
  const stationAngles = Array.from({ length: stationCount }, (_, k) => theta0 + k * sectorSweep);

  // 1. Vertices: shared pole vertex if on axis, otherwise one vertex per (station k, profile index i)
  const vertices: BrepVertexInput[] = [];
  const vertId = (k: number, i: number) => (isPole[i] ? `${id}_vp${i}` : `${id}_v${k}_${i}`);
  const poleCreated = new Set<number>();

  for (let i = 0; i < M; i++) {
    if (isPole[i]) {
      if (!poleCreated.has(i)) {
        poleCreated.add(i);
        // Project exactly onto axis
        const d = sub(basePoints[i], origin);
        const onAxis = add(origin, scale(axis, dot(d, axis)));
        vertices.push({ id: `${id}_vp${i}`, point: onAxis, tolerance: tol });
      }
    } else {
      for (let k = 0; k < stationCount; k++) {
        const pt = rotatePointAboutAxis(basePoints[i], origin, axis, stationAngles[k]);
        vertices.push({ id: `${id}_v${k}_${i}`, point: pt, tolerance: tol });
      }
    }
  }

  // 2. Meridian edges ME[k][i] for each station k and profile segment i
  const edges: BrepEdgeInput[] = [];
  const meridianEdgeId = (k: number, i: number) => `${id}_em${k}_${i}`;
  const nextProfileIdx = (i: number) => (closedProfile ? (i + 1) % n : i + 1);
  const nextStationIdx = (s: number) => (fullRevolution ? (s + 1) % sectorCount : s + 1);

  for (let k = 0; k < stationCount; k++) {
    for (let i = 0; i < n; i++) {
      const j = nextProfileIdx(i);
      const eId = meridianEdgeId(k, i);
      const curve = rotateCurveAboutAxis(activeCurves[i], eId, origin, axis, stationAngles[k]);
      edges.push({
        id: eId,
        curve,
        vertices: [vertId(k, i), vertId(k, j)],
        tolerance: tol,
      });
    }
  }

  // 3. Parallel (circular arc) edges PE[s][i] for each sector s and non-pole profile vertex i
  const sectorBases = Array.from({ length: sectorCount }, (_, s) =>
    buildAngularBasis(theta0 + s * sectorSweep, sectorSweep),
  );
  const parallelEdgeId = (s: number, i: number) => `${id}_ep${s}_${i}`;

  for (let s = 0; s < sectorCount; s++) {
    const sNext = nextStationIdx(s);
    for (let i = 0; i < M; i++) {
      if (isPole[i]) continue;
      const eId = parallelEdgeId(s, i);
      const arc = buildParallelArcCurve(eId, basePoints[i], origin, axis, sectorBases[s]);
      edges.push({
        id: eId,
        curve: arc,
        vertices: [vertId(s, i), vertId(sNext, i)],
        tolerance: tol,
      });
    }
  }

  // 4. Faces F[s][i]
  const faces: BrepFaceInput[] = [];
  for (let s = 0; s < sectorCount; s++) {
    const sNext = nextStationIdx(s);
    const basis = sectorBases[s];
    for (let i = 0; i < n; i++) {
      const j = nextProfileIdx(i);
      const fId = `${id}_f${s}_${i}`;
      const surf = buildRevolvedSurfacePatch(fId, activeCurves[i], origin, axis, basis);
      const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [
        { edge: meridianEdgeId(s, i), sense: 'forward' },
      ];
      if (!isPole[j]) {
        uses.push({ edge: parallelEdgeId(s, j), sense: 'forward' });
      }
      uses.push({ edge: meridianEdgeId(sNext, i), sense: 'reversed' });
      if (!isPole[i]) {
        uses.push({ edge: parallelEdgeId(s, i), sense: 'reversed' });
      }
      faces.push({
        id: fId,
        name: `${id}.face${s}_${i}`,
        surface: surf,
        sense: 'forward',
        loops: [{ kind: 'outer', uses }],
      });
    }
  }

  // Determine whether the resulting revolved sheet has zero open boundary edges (e.g. closed circle revolved 360° -> torus)
  const isWatertightClosed = fullRevolution && (closedProfile || (isPole[0] && isPole[M - 1]));
  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: isWatertightClosed, faces }],
  };

  const brep = buildBrep({
    source: { family: 'surface-revolve', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);
  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new SurfaceRevolveError('GEOMETRY', `revolved surface failed B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
      closedProfile,
      fullRevolution,
      direction,
      angle,
      angle2: direction === 'two' ? angle2 : 0,
    },
  };
}
