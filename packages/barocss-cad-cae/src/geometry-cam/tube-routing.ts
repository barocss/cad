// Siemens NX / SolidWorks Routing — 3D Bent Tube Centerline, Bidirectional XYZ <-> LRA/YBC CNC Bender Table,
// Springback Compensation, Clamp/CLR DFM Audit, and Watertight Swept Tube B-rep Builder (#2255 Item 2).
import type { Curve, Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad';
import { sweepSolid } from '@barocss/cad';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/internal/part-kernel';

export interface LraBendRow {
  /** 1-based bend index. */
  readonly index: number;
  /** Feed / straight distance L (or Y in YBC) before this bend (mm). */
  readonly lengthMM: number;
  /** Plane rotation angle R (or B in YBC) about the incoming straight axis in degrees (-180, 180]. */
  readonly rotationDeg: number;
  /** Nominal included bend angle A (or C in YBC) in degrees (0, 180). */
  readonly angleDeg: number;
  /** Springback-compensated machine bend angle (degrees). */
  readonly compensatedAngleDeg: number;
  /** Centerline bend radius CLR (mm). */
  readonly clrMM: number;
  /** Tangent setback T = CLR * tan(angle / 2) (mm). */
  readonly setbackMM: number;
  /** Developed neutral-axis arc length CLR * angleRad (mm). */
  readonly arcLengthMM: number;
  /** 3D Point-of-Intersection (PI) vertex. */
  readonly piPoint: Point;
  /** 3D bend start tangent point. */
  readonly tangentStart: Point;
  /** 3D bend end tangent point. */
  readonly tangentEnd: Point;
  /** 3D bend arc center. */
  readonly arcCenter: Point;
  /** Unit normal of the bend plane (right-hand rotation axis from incoming to outgoing tangent). */
  readonly bendNormal: Point;
}

export interface TubeDfmIssue {
  readonly severity: 'error' | 'warning';
  readonly code:
    | 'NEGATIVE_STRAIGHT'
    | 'SHORT_CLAMP_STRAIGHT'
    | 'TIGHT_CLR_RATIO'
    | 'SHARP_BEND_ANGLE'
    | 'WALL_EXCEEDS_RADIUS';
  readonly bendIndex?: number;
  readonly message: string;
}

export interface TubeRouteOptions {
  /** Single uniform CLR or per-bend CLR array (length = waypoints.length - 2), in mm. */
  readonly clrMM: number | readonly number[];
  /** Tube outer diameter (mm), used for CLR/OD and clamp DFM audits. */
  readonly outerDiameterMM?: number;
  /** Tube wall thickness (mm). */
  readonly wallThicknessMM?: number;
  /** Minimum straight feed length L required by the CNC collet/clamp between bends (mm). */
  readonly minClampStraightMM?: number;
  /** Minimum allowable CLR / OD bend ratio (default 1.5). */
  readonly minClrToOdRatio?: number;
  /** Proportional springback factor (e.g., 0.03 = 3% overbend; default 0). */
  readonly springbackFactor?: number;
  /** Constant springback overbend offset in degrees (default 0). */
  readonly springbackOffsetDeg?: number;
}

export interface TubeRouteReport {
  readonly waypoints: readonly Point[];
  readonly startDirection: Point;
  readonly initialBendNormal: Point;
  readonly bends: readonly LraBendRow[];
  /** Remaining straight tail length after the last bend (mm). */
  readonly endStraightMM: number;
  /** Total developed cut length along the neutral centerline (mm). */
  readonly developedLengthMM: number;
  /** Straight-line chord distance between start and end points (mm). */
  readonly endToEndDistanceMM: number;
  /** True when no error-severity DFM or geometric violations exist. */
  readonly manufacturable: boolean;
  readonly issues: readonly TubeDfmIssue[];
  /** Exact composite degree-2 rational NURBS centerline (straight legs + exact circular bend arcs). */
  readonly centerline: Curve;
}

export interface LraInputRow {
  readonly lengthMM: number;
  readonly rotationDeg: number;
  readonly angleDeg: number;
  readonly clrMM: number;
}

export interface LraToXyzOptions {
  readonly origin?: Point;
  readonly startDirection?: Point;
  readonly initialBendNormal?: Point;
  readonly endStraightMM?: number;
  readonly outerDiameterMM?: number;
  readonly wallThicknessMM?: number;
  readonly minClampStraightMM?: number;
  readonly minClrToOdRatio?: number;
  readonly springbackFactor?: number;
  readonly springbackOffsetDeg?: number;
}

export interface BentTubeBrepOptions {
  readonly id?: string;
  readonly outerDiameterMM: number;
  /** Optional wall thickness for a hollow tube (omit or 0 for a solid rod). */
  readonly wallThicknessMM?: number;
  /** Polygon sides around tube circumference (default 24). */
  readonly circumferentialSegments?: number;
  /** Path sweep sample count (default auto from developed length). */
  readonly pathSamples?: number;
}

function unitVec(v: Point, label: string): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new Error(`${label} has zero length`);
  return scale(v, 1 / l);
}

function orthoNormal(t: Point, hint?: Point): Point {
  const candidates: Point[] = hint ? [hint, [0, 0, 1], [0, 1, 0], [1, 0, 0]] : [[0, 0, 1], [0, 1, 0], [1, 0, 0]];
  for (const c of candidates) {
    const proj = sub(c, scale(t, dot(c, t)));
    const l = len(proj);
    if (l > 1e-6) return scale(proj, 1 / l);
  }
  return [0, 0, 1];
}

/** Rotate vector v around unit axis k by angleRad (Rodrigues' formula). */
function rotateAroundAxis(v: Point, k: Point, angleRad: number): Point {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kv = cross(k, v);
  const d = dot(k, v);
  return add(add(scale(v, c), scale(kv, s)), scale(k, d * (1 - c)));
}

/**
 * Build a single exact degree-2 rational NURBS composite centerline curve
 * joining all straight legs and circular bend arcs (splitting arcs > 90° so weights stay >= sqrt(2)/2).
 */
function buildCompositeCenterlineCurve(
  waypoints: readonly Point[],
  bends: readonly LraBendRow[],
): Curve {
  const cps: Point[] = [];
  const ws: number[] = [];
  const knots: number[] = [0, 0, 0];
  let spanCount = 0;

  const pushQuadraticSpan = (p0: Point, p1: Point, p2: Point, w1: number): void => {
    if (cps.length === 0) {
      cps.push(p0);
      ws.push(1);
    }
    cps.push(p1, p2);
    ws.push(w1, 1);
    spanCount++;
    // Multiplicity-2 interior knot between consecutive degree-2 Bezier spans (C0 knot with G1 tangent alignment!)
    knots.push(spanCount, spanCount);
  };

  let cursor = waypoints[0];
  for (const b of bends) {
    // 1. Straight leg from cursor -> b.tangentStart (if non-zero)
    if (len(sub(b.tangentStart, cursor)) > 1e-6) {
      const mid = scale(add(cursor, b.tangentStart), 0.5);
      pushQuadraticSpan(cursor, mid, b.tangentStart, 1);
    }
    // 2. Exact rational circular arc from b.tangentStart -> b.tangentEnd around b.arcCenter
    const totalRad = (b.angleDeg * Math.PI) / 180;
    const subArcs = Math.max(1, Math.ceil(totalRad / (Math.PI / 2 - 1e-6)));
    const dTheta = totalRad / subArcs;
    const halfDTheta = dTheta / 2;
    const wArc = Math.cos(halfDTheta);
    const radVec0 = sub(b.tangentStart, b.arcCenter);

    for (let s = 0; s < subArcs; s++) {
      const a0 = s * dTheta;
      const a1 = (s + 1) * dTheta;
      const r0 = rotateAroundAxis(radVec0, b.bendNormal, a0);
      const r1 = rotateAroundAxis(radVec0, b.bendNormal, a1);
      const q0 = add(b.arcCenter, r0);
      const q2 = add(b.arcCenter, r1);
      // Tangent at q0 along bend direction is cross(bendNormal, r0) / |r0|
      const t0 = unitVec(cross(b.bendNormal, r0), 'arc tangent');
      const apexDist = b.clrMM * Math.tan(halfDTheta);
      const q1 = add(q0, scale(t0, apexDist));
      pushQuadraticSpan(q0, q1, q2, wArc);
    }
    cursor = b.tangentEnd;
  }

  // Final straight tail from cursor -> last waypoint
  const endPt = waypoints[waypoints.length - 1];
  if (len(sub(endPt, cursor)) > 1e-6 || spanCount === 0) {
    const mid = scale(add(cursor, endPt), 0.5);
    pushQuadraticSpan(cursor, mid, endPt, 1);
  }

  // Clamp final knot to multiplicity 3 (degree + 1)
  knots.push(spanCount);
  // Normalize knot vector to [0, 1]
  const normKnots = knots.map((k) => k / spanCount);

  return {
    kind: 'curve',
    id: 'tube_centerline',
    degree: 2,
    knots: normKnots,
    controlPoints: cps,
    weights: ws,
  };
}

/**
 * Convert 3D CAD Point-of-Intersection (PI) centerline waypoints + bend CLR into a CNC tube bender
 * LRA / YBC table with springback compensation, developed length, exact rational centerline NURBS,
 * and CNC clamp / CLR-ratio DFM diagnostics.
 */
export function xyzRouteToLraTable(
  waypoints: readonly Point[],
  options: TubeRouteOptions,
): TubeRouteReport {
  if (waypoints.length < 2) {
    throw new Error('xyzRouteToLraTable requires at least 2 waypoints');
  }
  const numSegs = waypoints.length - 1;
  const numBends = waypoints.length - 2;

  const segVecs: Point[] = [];
  const segLens: number[] = [];
  const segDirs: Point[] = [];
  for (let i = 0; i < numSegs; i++) {
    const v = sub(waypoints[i + 1], waypoints[i]);
    const l = len(v);
    if (!(l > 1e-9)) {
      throw new Error(`consecutive waypoints ${i} and ${i + 1} coincide`);
    }
    segVecs.push(v);
    segLens.push(l);
    segDirs.push(scale(v, 1 / l));
  }

  const clrList: number[] =
    typeof options.clrMM === 'number'
      ? new Array<number>(numBends).fill(options.clrMM)
      : [...options.clrMM];
  if (clrList.length !== numBends) {
    throw new Error(`clrMM array length (${clrList.length}) must equal bend count (${numBends})`);
  }
  for (let k = 0; k < numBends; k++) {
    if (!(clrList[k] > 0)) {
      throw new Error(`bend ${k + 1} CLR must be positive (got ${clrList[k]})`);
    }
  }

  const od = options.outerDiameterMM;
  const wall = options.wallThicknessMM;
  const minClamp = options.minClampStraightMM ?? (od ? 1.5 * od : 0);
  const minClrRatio = options.minClrToOdRatio ?? 1.5;
  const sbFactor = options.springbackFactor ?? 0;
  const sbOffset = options.springbackOffsetDeg ?? 0;

  const issues: TubeDfmIssue[] = [];
  if (od !== undefined && wall !== undefined && wall >= od / 2) {
    issues.push({
      severity: 'error',
      code: 'WALL_EXCEEDS_RADIUS',
      message: `wall thickness ${wall} mm must be less than outer radius ${od / 2} mm`,
    });
  }

  const bends: LraBendRow[] = [];
  let prevNormal: Point | null = null;
  let prevSetback = 0;

  for (let k = 0; k < numBends; k++) {
    const uIn = segDirs[k];
    const uOut = segDirs[k + 1];
    const cosA = Math.max(-1, Math.min(1, dot(uIn, uOut)));
    const angleRad = Math.acos(cosA);
    const angleDeg = (angleRad * 180) / Math.PI;
    if (angleDeg < 1e-4) {
      throw new Error(`bend ${k + 1} at waypoint ${k + 1} is collinear (0° bend); remove redundant waypoint`);
    }
    if (angleDeg > 179.5) {
      issues.push({
        severity: 'error',
        code: 'SHARP_BEND_ANGLE',
        bendIndex: k + 1,
        message: `bend ${k + 1} angle ${angleDeg.toFixed(2)}° exceeds 179.5° reversal limit`,
      });
    }

    const clr = clrList[k];
    const setback = clr * Math.tan(angleRad / 2);
    const arcLen = clr * angleRad;
    const straightFeed = segLens[k] - prevSetback - setback;

    const rawN = cross(uIn, uOut);
    const bendNormal = unitVec(rawN, `bend ${k + 1} plane normal`);
    let rotationDeg = 0;
    if (prevNormal) {
      const sinR = dot(cross(prevNormal, bendNormal), uIn);
      const cosR = dot(prevNormal, bendNormal);
      rotationDeg = (Math.atan2(sinR, cosR) * 180) / Math.PI;
      if (Math.abs(rotationDeg + 180) < 1e-9) rotationDeg = 180;
    }

    const piPoint = waypoints[k + 1];
    const tangentStart = sub(piPoint, scale(uIn, setback));
    const tangentEnd = add(piPoint, scale(uOut, setback));
    // Radial inward direction at tangentStart is cross(bendNormal, uIn)
    const inwardAtStart = unitVec(cross(bendNormal, uIn), `bend ${k + 1} radial`);
    const arcCenter = add(tangentStart, scale(inwardAtStart, clr));
    const compensatedAngleDeg = angleDeg * (1 + sbFactor) + sbOffset;

    if (straightFeed < -1e-6) {
      issues.push({
        severity: 'error',
        code: 'NEGATIVE_STRAIGHT',
        bendIndex: k + 1,
        message: `bend ${k + 1} tangent overlap: feed length L=${straightFeed.toFixed(3)} mm < 0 (reduce CLR or lengthen leg)`,
      });
    } else if (minClamp > 0 && straightFeed < minClamp - 1e-6) {
      issues.push({
        severity: 'warning',
        code: 'SHORT_CLAMP_STRAIGHT',
        bendIndex: k + 1,
        message: `bend ${k + 1} straight feed ${straightFeed.toFixed(2)} mm is below CNC clamp minimum ${minClamp.toFixed(2)} mm`,
      });
    }

    if (od !== undefined && clr / od < minClrRatio - 1e-6) {
      issues.push({
        severity: 'warning',
        code: 'TIGHT_CLR_RATIO',
        bendIndex: k + 1,
        message: `bend ${k + 1} ratio CLR/OD = ${(clr / od).toFixed(2)} is below recommended ${minClrRatio.toFixed(2)}`,
      });
    }

    bends.push({
      index: k + 1,
      lengthMM: straightFeed,
      rotationDeg,
      angleDeg,
      compensatedAngleDeg,
      clrMM: clr,
      setbackMM: setback,
      arcLengthMM: arcLen,
      piPoint,
      tangentStart,
      tangentEnd,
      arcCenter,
      bendNormal,
    });

    prevNormal = bendNormal;
    prevSetback = setback;
  }

  const endStraightMM = segLens[numSegs - 1] - prevSetback;
  if (endStraightMM < -1e-6) {
    issues.push({
      severity: 'error',
      code: 'NEGATIVE_STRAIGHT',
      bendIndex: numBends,
      message: `tail straight ${endStraightMM.toFixed(3)} mm < 0 after final bend`,
    });
  } else if (minClamp > 0 && numBends > 0 && endStraightMM < minClamp - 1e-6) {
    issues.push({
      severity: 'warning',
      code: 'SHORT_CLAMP_STRAIGHT',
      bendIndex: numBends,
      message: `tail straight ${endStraightMM.toFixed(2)} mm is below CNC clamp minimum ${minClamp.toFixed(2)} mm`,
    });
  }

  const developedLengthMM =
    bends.reduce((acc, b) => acc + b.lengthMM + b.arcLengthMM, 0) + endStraightMM;
  const endToEndDistanceMM = len(sub(waypoints[waypoints.length - 1], waypoints[0]));
  const initialBendNormal = bends[0]?.bendNormal ?? orthoNormal(segDirs[0]);
  const centerline = buildCompositeCenterlineCurve(waypoints, bends);
  const manufacturable = issues.every((i) => i.severity !== 'error');

  return {
    waypoints: [...waypoints],
    startDirection: segDirs[0],
    initialBendNormal,
    bends,
    endStraightMM,
    developedLengthMM,
    endToEndDistanceMM,
    manufacturable,
    issues,
    centerline,
  };
}

/**
 * Forward-kinematics reconstruction: convert a CNC bender LRA / YBC table back into
 * exact 3D Point-of-Intersection waypoints, tangent points, centerline NURBS, and DFM report.
 */
export function lraTableToXyzRoute(
  rows: readonly LraInputRow[],
  options: LraToXyzOptions = {},
): TubeRouteReport {
  const origin: Point = options.origin ?? [0, 0, 0];
  let tangent = unitVec(options.startDirection ?? [1, 0, 0], 'startDirection');
  let bendNormal = orthoNormal(tangent, options.initialBendNormal);
  const endStraight = options.endStraightMM ?? 0;

  const waypoints: Point[] = [origin];
  let cursor: Point = origin;
  const clrs: number[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!(row.clrMM > 0)) throw new Error(`LRA row ${i + 1}: clrMM must be positive`);
    if (!(row.angleDeg > 0 && row.angleDeg < 180)) {
      throw new Error(`LRA row ${i + 1}: angleDeg must be in (0, 180)`);
    }
    const rotRad = (row.rotationDeg * Math.PI) / 180;
    const angRad = (row.angleDeg * Math.PI) / 180;
    const setback = row.clrMM * Math.tan(angRad / 2);

    // 1. Advance along straight feed L to tangent start, then +setback to PI vertex
    const tangentStart = add(cursor, scale(tangent, row.lengthMM));
    const pi = add(tangentStart, scale(tangent, setback));
    waypoints.push(pi);

    // 2. Rotate bend plane normal around incoming tangent by R (for bends after the first, or explicit R on first)
    if (Math.abs(rotRad) > 1e-12) {
      bendNormal = unitVec(rotateAroundAxis(bendNormal, tangent, rotRad), 'rotated bendNormal');
    }

    // 3. Rotate tangent around bendNormal by bend angle A
    const nextTangent = unitVec(rotateAroundAxis(tangent, bendNormal, angRad), 'bent tangent');
    cursor = add(pi, scale(nextTangent, setback));
    tangent = nextTangent;
    clrs.push(row.clrMM);
  }

  // Final end waypoint
  const endPoint = add(cursor, scale(tangent, endStraight));
  waypoints.push(endPoint);

  return xyzRouteToLraTable(waypoints, {
    clrMM: clrs,
    outerDiameterMM: options.outerDiameterMM,
    wallThicknessMM: options.wallThicknessMM,
    minClampStraightMM: options.minClampStraightMM,
    minClrToOdRatio: options.minClrToOdRatio,
    springbackFactor: options.springbackFactor,
    springbackOffsetDeg: options.springbackOffsetDeg,
  });
}

/**
 * Format an LRA / YBC report as a clean CNC bender CSV table (`Bend,L_Feed_mm,R_Rotation_deg,A_Bend_deg,A_Compensated_deg,CLR_mm,Setback_mm,Arc_mm`).
 */
export function formatLraTableCsv(report: TubeRouteReport): string {
  const lines = [
    'Bend,L_Feed_mm,R_Rotation_deg,A_Bend_deg,A_Compensated_deg,CLR_mm,Setback_mm,Arc_mm',
  ];
  for (const b of report.bends) {
    lines.push(
      [
        b.index,
        b.lengthMM.toFixed(3),
        b.rotationDeg.toFixed(3),
        b.angleDeg.toFixed(3),
        b.compensatedAngleDeg.toFixed(3),
        b.clrMM.toFixed(3),
        b.setbackMM.toFixed(3),
        b.arcLengthMM.toFixed(3),
      ].join(','),
    );
  }
  lines.push(`TAIL,${report.endStraightMM.toFixed(3)},0.000,0.000,0.000,0.000,0.000,0.000`);
  return lines.join('\n');
}

/**
 * Build a watertight solid or hollow 3D bent tube B-rep by sweeping a circular (or annular) cross-section
 * along the exact composite rational NURBS centerline of a `TubeRouteReport`.
 */
export function buildBentTubeBrep(
  route: TubeRouteReport,
  options: BentTubeBrepOptions,
): Brep {
  const od = options.outerDiameterMM;
  if (!(od > 0)) throw new Error('outerDiameterMM must be positive');
  const outerR = od / 2;
  const wall = options.wallThicknessMM ?? 0;
  if (wall < 0 || wall >= outerR) {
    throw new Error(`wallThicknessMM (${wall}) must be in [0, outerRadius=${outerR})`);
  }

  const segs = Math.max(12, Math.floor(options.circumferentialSegments ?? 24));
  const circlePts = (r: number): [number, number][] =>
    Array.from({ length: segs }, (_, i) => {
      const a = (2 * Math.PI * i) / segs;
      return [r * Math.cos(a), r * Math.sin(a)] as [number, number];
    });

  const outer = circlePts(outerR);
  const holes = wall > 1e-9 ? [circlePts(outerR - wall)] : undefined;
  const xAxis = orthoNormal(route.startDirection, route.initialBendNormal);
  const yAxis = unitVec(cross(route.startDirection, xAxis), 'tube profile Y axis');
  const samples =
    options.pathSamples ??
    Math.max(48, Math.min(384, Math.ceil(route.developedLengthMM / Math.max(2, outerR * 0.4))));

  return sweepSolid({
    id: options.id ?? 'bent_tube',
    outer,
    holes,
    xAxis,
    yAxis,
    path: route.centerline,
    samples,
  });
}
