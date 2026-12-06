// #1534 / #1663: Hinge Cable Length, Unused Length, Independent Rounded Guide Bend Radius,
// Tube Clearance/Contact Witness & Fail-Closed Qualification Across Intermediate Poses.

export type CableVec3 = readonly [number, number, number];

export interface HingeCableSpec {
  readonly hingeOriginMM: CableVec3;
  readonly hingeAxis: CableVec3;
  /** Fixed anchor on stationary housing (world mm). */
  readonly fixedAnchorMM: CableVec3;
  /** Moving anchor on hinged lid at 0 deg pose (world mm). */
  readonly movingAnchorAtZeroMM: CableVec3;
  readonly cableLengthMM: number;
  readonly minClearanceMM: number;
  /** Optional pinch obstacle point near hinge knuckle. */
  readonly pinchPointMM?: CableVec3;
}

export interface HingePoseCableSample {
  readonly poseId?: string;
  readonly angleDeg: number;
  readonly movingAnchorMM: CableVec3;
  readonly straightSpanMM: number;
  /** Cut length minus straight span (mm); labeled unused length, NOT predicted slack-loop depth. */
  readonly unusedLengthMM?: number;
  readonly slackMM: number;
  readonly pinchClearanceMM: number;
  readonly pass: boolean;
}

export interface HingeCableQualificationReport {
  readonly samples: readonly HingePoseCableSample[];
  readonly minSlackMM: number;
  readonly minPinchClearanceMM: number;
  readonly worstAngleDeg: number;
  readonly qualified: boolean;
}

export interface OwnedCableAnchor {
  readonly occurrenceId: string;
  readonly anchorId: string;
  readonly pointMM: CableVec3;
}

export interface RoundedCableGuideSpec {
  readonly guideId: string;
  readonly radiusMM: number;
  readonly minBendRadiusMM: number;
  readonly sweepAngleDeg: number;
}

export interface CableObstacleBox {
  readonly partId: string;
  readonly occurrenceId: string;
  readonly minMM: CableVec3;
  readonly maxMM: CableVec3;
}

export type TubeClearanceStatus = 'clear' | 'contact' | 'penetration';

export interface TubeClearanceWitness {
  readonly partId: string;
  readonly occurrenceId: string;
  readonly centerlineDistanceMM: number;
  /** Surface clearance = centerlineDistanceMM - cableRadiusMM (0 = contact, <0 = penetration). */
  readonly clearanceMM: number;
  readonly status: TubeClearanceStatus;
  readonly cablePointMM: CableVec3;
  readonly obstaclePointMM: CableVec3;
}

export interface HingeCableRouteSpec {
  readonly routeId: string;
  readonly hingeOriginMM: CableVec3;
  readonly hingeAxis: CableVec3;
  readonly fixedAnchor: OwnedCableAnchor | null;
  readonly movingAnchorAtZero: OwnedCableAnchor | null;
  readonly cutLengthMM: number;
  readonly cableRadiusMM: number;
  readonly minClearanceMM: number;
  readonly minDeg: number;
  readonly maxDeg: number;
  readonly sampleCount: number;
  readonly guide?: RoundedCableGuideSpec;
  readonly obstacles?: readonly CableObstacleBox[];
  /** Integrity guards: missing anchor, obsolete geometry revision, or aborted sampling must fail closed. */
  readonly expectedGeometryRevision?: string;
  readonly actualGeometryRevision?: string;
  readonly samplingAborted?: boolean;
}

export interface HingeCableRoutePoseResult {
  readonly poseId: string;
  readonly angleDeg: number;
  readonly fixedAnchor: OwnedCableAnchor;
  readonly movingAnchor: OwnedCableAnchor;
  readonly straightSpanMM: number;
  /** Cut length minus straight span (unused length, NOT predicted slack-loop depth or bend check). */
  readonly unusedLengthMM: number;
  readonly lengthPass: boolean;
  readonly limitingWitness: TubeClearanceWitness | null;
  readonly clearancePass: boolean;
  readonly pass: boolean;
}

export interface RoundedGuideBendReport {
  readonly guideId: string;
  readonly reportedBendRadiusMM: number;
  readonly minBendRadiusMM: number;
  readonly sweepAngleDeg: number;
  readonly pass: boolean;
}

export interface HingeCableRouteReport {
  readonly routeId: string;
  readonly qualified: boolean;
  readonly failReasons: readonly string[];
  readonly sampledPoseIds: readonly string[];
  readonly poses: readonly HingeCableRoutePoseResult[];
  readonly minUnusedLengthMM: number;
  readonly maxUnusedLengthMM: number;
  readonly bendReport: RoundedGuideBendReport | null;
  readonly limitingPoseId: string | null;
  readonly limitingAngleDeg: number | null;
  readonly limitingWitness: TubeClearanceWitness | null;
}

const MAX_POSE_SAMPLES = 100_000;
const CONTACT_TOL = 1e-6;

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function assertFiniteVec3(v: CableVec3, label: string): void {
  if (
    !Array.isArray(v)
    || v.length !== 3
    || !Number.isFinite(v[0])
    || !Number.isFinite(v[1])
    || !Number.isFinite(v[2])
  ) {
    throw new RangeError(`hinge-cable-check: ${label} must be a finite [x, y, z] vector.`);
  }
}

function isFiniteVec3(v: unknown): v is CableVec3 {
  return Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
}

function rotatePointAroundAxis(p: CableVec3, origin: CableVec3, axis: CableVec3, angleRad: number): CableVec3 {
  const aLen = Math.hypot(axis[0], axis[1], axis[2]);
  const ux = axis[0] / aLen, uy = axis[1] / aLen, uz = axis[2] / aLen;
  const vx = p[0] - origin[0], vy = p[1] - origin[1], vz = p[2] - origin[2];
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  const dot = ux * vx + uy * vy + uz * vz;
  const cx = uy * vz - uz * vy;
  const cy = uz * vx - ux * vz;
  const cz = ux * vy - uy * vx;
  return [
    origin[0] + vx * c + cx * s + ux * dot * (1 - c),
    origin[1] + vy * c + cy * s + uy * dot * (1 - c),
    origin[2] + vz * c + cz * s + uz * dot * (1 - c),
  ];
}

function pointToSegmentDist(p: CableVec3, a: CableVec3, b: CableVec3): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const len2 = abx * abx + aby * aby + abz * abz;
  if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / len2));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby), p[2] - (a[2] + t * abz));
}

function clampToBox(p: CableVec3, min: CableVec3, max: CableVec3): CableVec3 {
  return [
    Math.max(min[0], Math.min(max[0], p[0])),
    Math.max(min[1], Math.min(max[1], p[1])),
    Math.max(min[2], Math.min(max[2], p[2])),
  ];
}

/**
 * Computes exact minimum Euclidean distance and closest witness points between segment [a, b] and AABB [min, max].
 */
export function segmentToBoxWitness(
  a: CableVec3,
  b: CableVec3,
  box: CableObstacleBox,
): { readonly distanceMM: number; readonly cablePointMM: CableVec3; readonly obstaclePointMM: CableVec3 } {
  // Check exact endpoints, slab-crossing candidate t values, and golden-section refinement on the convex f(t) = dist(seg(t), box)^2.
  const evalAt = (t: number) => {
    const ct = Math.max(0, Math.min(1, t));
    const cp: CableVec3 = [a[0] + (b[0] - a[0]) * ct, a[1] + (b[1] - a[1]) * ct, a[2] + (b[2] - a[2]) * ct];
    const op = clampToBox(cp, box.minMM, box.maxMM);
    const d = Math.hypot(cp[0] - op[0], cp[1] - op[1], cp[2] - op[2]);
    return { t: ct, d, cp, op };
  };

  // Coarse grid + slab intersections to bracket the convex minimum accurately.
  const candidates = new Set<number>([0, 1]);
  for (let i = 1; i < 64; i++) candidates.add(i / 64);
  for (let axis = 0; axis < 3; axis++) {
    const dAxis = b[axis] - a[axis];
    if (Math.abs(dAxis) > 1e-12) {
      for (const bound of [box.minMM[axis], box.maxMM[axis]]) {
        const t = (bound - a[axis]) / dAxis;
        if (t >= 0 && t <= 1) candidates.add(t);
      }
    }
  }
  const sortedT = [...candidates].sort((u, v) => u - v);
  let bestIdx = 0;
  let best = evalAt(sortedT[0]);
  for (let i = 1; i < sortedT.length; i++) {
    const cur = evalAt(sortedT[i]);
    if (cur.d < best.d) {
      best = cur;
      bestIdx = i;
    }
  }
  // Golden-section refinement around the best bracket.
  let lo = sortedT[Math.max(0, bestIdx - 1)];
  let hi = sortedT[Math.min(sortedT.length - 1, bestIdx + 1)];
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let iter = 0; iter < 40; iter++) {
    const m1 = hi - phi * (hi - lo);
    const m2 = lo + phi * (hi - lo);
    if (evalAt(m1).d <= evalAt(m2).d) hi = m2;
    else lo = m1;
  }
  const refined = evalAt((lo + hi) * 0.5);
  const final = refined.d < best.d ? refined : best;
  return {
    distanceMM: final.d,
    cablePointMM: [round6(final.cp[0]), round6(final.cp[1]), round6(final.cp[2])],
    obstaclePointMM: [round6(final.op[0]), round6(final.op[1]), round6(final.op[2])],
  };
}

/**
 * Evaluates surface clearance / contact / penetration between a straight cable tube of radius `cableRadiusMM`
 * spanning `[a, b]` and an obstacle box/plate.
 * - `centerlineDist - cableRadiusMM > 1e-6`: `status: 'clear'`
 * - `|centerlineDist - cableRadiusMM| <= 1e-6`: `status: 'contact'`, `clearanceMM: 0` (NOT positive clearance)
 * - `centerlineDist - cableRadiusMM < -1e-6`: `status: 'penetration'`
 */
export function evaluateCableTubeClearance(
  a: CableVec3,
  b: CableVec3,
  cableRadiusMM: number,
  obstacle: CableObstacleBox,
): TubeClearanceWitness {
  const w = segmentToBoxWitness(a, b, obstacle);
  const rawClearance = w.distanceMM - cableRadiusMM;
  const status: TubeClearanceStatus = Math.abs(rawClearance) <= CONTACT_TOL
    ? 'contact'
    : rawClearance > 0
      ? 'clear'
      : 'penetration';
  return {
    partId: obstacle.partId,
    occurrenceId: obstacle.occurrenceId,
    centerlineDistanceMM: round6(w.distanceMM),
    clearanceMM: status === 'contact' ? 0 : round6(rawClearance),
    status,
    cablePointMM: w.cablePointMM,
    obstaclePointMM: w.obstaclePointMM,
  };
}

/**
 * Validates an independently specified rounded cable guide bend radius against `minBendRadiusMM`
 * (never inferred from the straight anchor-to-anchor span).
 */
export function qualifyRoundedCableGuide(guide: RoundedCableGuideSpec): RoundedGuideBendReport {
  const valid = Number.isFinite(guide.radiusMM)
    && guide.radiusMM > 0
    && Number.isFinite(guide.minBendRadiusMM)
    && guide.minBendRadiusMM > 0
    && Number.isFinite(guide.sweepAngleDeg)
    && guide.sweepAngleDeg > 0;
  return {
    guideId: guide.guideId,
    reportedBendRadiusMM: round6(guide.radiusMM),
    minBendRadiusMM: round6(guide.minBendRadiusMM),
    sweepAngleDeg: round6(guide.sweepAngleDeg),
    pass: valid && guide.radiusMM + CONTACT_TOL >= guide.minBendRadiusMM,
  };
}

/**
 * Qualifies a hinge cable across intermediate poses `[minDeg, maxDeg]` to catch mid-stroke
 * over-tensioning or knuckle pinch collisions that are invisible at open/closed endpoints.
 * Rejects non-finite, fractional, or `< 2` sample counts and invalid angle/geometry ranges (#1663).
 */
export function qualifyHingeCableAcrossPoses(
  spec: HingeCableSpec,
  minDeg: number,
  maxDeg: number,
  sampleCount = 19,
): HingeCableQualificationReport {
  if (!Number.isInteger(sampleCount) || sampleCount < 2 || sampleCount > MAX_POSE_SAMPLES) {
    throw new RangeError(
      `hinge-cable-check: sampleCount must be a finite integer in [2, ${MAX_POSE_SAMPLES}] (received ${String(sampleCount)}).`,
    );
  }
  if (!Number.isFinite(minDeg) || !Number.isFinite(maxDeg)) {
    throw new RangeError(`hinge-cable-check: angle bounds must be finite numbers (received [${String(minDeg)}, ${String(maxDeg)}]).`);
  }
  if (minDeg > maxDeg) {
    throw new RangeError(`hinge-cable-check: minDeg (${minDeg}) must be <= maxDeg (${maxDeg}).`);
  }
  assertFiniteVec3(spec.hingeOriginMM, 'hingeOriginMM');
  assertFiniteVec3(spec.hingeAxis, 'hingeAxis');
  assertFiniteVec3(spec.fixedAnchorMM, 'fixedAnchorMM');
  assertFiniteVec3(spec.movingAnchorAtZeroMM, 'movingAnchorAtZeroMM');
  if (spec.pinchPointMM !== undefined) assertFiniteVec3(spec.pinchPointMM, 'pinchPointMM');
  if (!(Math.hypot(spec.hingeAxis[0], spec.hingeAxis[1], spec.hingeAxis[2]) > 1e-12)) {
    throw new RangeError('hinge-cable-check: hingeAxis must be a nonzero vector.');
  }
  if (!Number.isFinite(spec.cableLengthMM) || !(spec.cableLengthMM > 0)) {
    throw new RangeError(`hinge-cable-check: cableLengthMM must be finite and > 0 (received ${String(spec.cableLengthMM)}).`);
  }
  if (!Number.isFinite(spec.minClearanceMM) || spec.minClearanceMM < 0) {
    throw new RangeError(`hinge-cable-check: minClearanceMM must be finite and >= 0 (received ${String(spec.minClearanceMM)}).`);
  }

  const n = sampleCount;
  const samples: HingePoseCableSample[] = [];
  let minSlack = Infinity;
  let minClearance = Infinity;
  let worstMargin = Infinity;
  let worstAngleDeg = minDeg;

  for (let i = 0; i < n; i++) {
    const angleDeg = i === 0 ? minDeg : i === n - 1 ? maxDeg : minDeg + ((maxDeg - minDeg) * i) / (n - 1);
    const moving = rotatePointAroundAxis(spec.movingAnchorAtZeroMM, spec.hingeOriginMM, spec.hingeAxis, (angleDeg * Math.PI) / 180);
    const span = Math.hypot(
      moving[0] - spec.fixedAnchorMM[0],
      moving[1] - spec.fixedAnchorMM[1],
      moving[2] - spec.fixedAnchorMM[2],
    );
    const slack = spec.cableLengthMM - span;
    const pinchClearance = spec.pinchPointMM
      ? pointToSegmentDist(spec.pinchPointMM, spec.fixedAnchorMM, moving)
      : Infinity;
    const pass = slack >= 0 && pinchClearance >= spec.minClearanceMM;
    const margin = Math.min(slack, pinchClearance - spec.minClearanceMM);
    if (margin < worstMargin) {
      worstMargin = margin;
      worstAngleDeg = Math.round(angleDeg * 100) / 100;
    }
    if (slack < minSlack) minSlack = slack;
    if (pinchClearance < minClearance) minClearance = pinchClearance;
    const roundedAngle = Math.round(angleDeg * 100) / 100;
    samples.push({
      poseId: `pose_${i}_${roundedAngle}deg`,
      angleDeg: roundedAngle,
      movingAnchorMM: [Math.round(moving[0] * 1e3) / 1e3, Math.round(moving[1] * 1e3) / 1e3, Math.round(moving[2] * 1e3) / 1e3],
      straightSpanMM: Math.round(span * 1e3) / 1e3,
      unusedLengthMM: round6(slack),
      slackMM: Math.round(slack * 1e3) / 1e3,
      pinchClearanceMM: Number.isFinite(pinchClearance) ? Math.round(pinchClearance * 1e3) / 1e3 : Infinity,
      pass,
    });
  }

  const hasExactEndpoints = samples.length >= 2
    && Math.abs(samples[0].angleDeg - Math.round(minDeg * 100) / 100) <= 1e-6
    && Math.abs(samples[samples.length - 1].angleDeg - Math.round(maxDeg * 100) / 100) <= 1e-6;

  return {
    samples,
    minSlackMM: Math.round(minSlack * 1e3) / 1e3,
    minPinchClearanceMM: Number.isFinite(minClearance) ? Math.round(minClearance * 1e3) / 1e3 : Infinity,
    worstAngleDeg,
    qualified: hasExactEndpoints && samples.every(s => s.pass),
  };
}

/**
 * Full #1534 hinge cable route qualification:
 * - Pins occurrence/anchor ownership and pose IDs across `[minDeg, maxDeg]`
 * - Reports exact straight span and `unusedLengthMM` (cutLength - straightSpan, NOT slack-loop depth)
 * - Validates independently specified rounded guide bend radius (never inferred from straight span)
 * - Evaluates tube clearance / contact / penetration against 3D obstacle boxes with witness points
 * - Fails closed on missing anchors, obsolete geometry revision, or aborted/incomplete sampling
 */
export function qualifyHingeCableRoute(spec: HingeCableRouteSpec): HingeCableRouteReport {
  const failReasons: string[] = [];

  if (!spec.fixedAnchor || !spec.fixedAnchor.occurrenceId || !spec.fixedAnchor.anchorId || !isFiniteVec3(spec.fixedAnchor.pointMM)) {
    failReasons.push('Missing or invalid fixed anchor ownership.');
  }
  if (!spec.movingAnchorAtZero || !spec.movingAnchorAtZero.occurrenceId || !spec.movingAnchorAtZero.anchorId || !isFiniteVec3(spec.movingAnchorAtZero.pointMM)) {
    failReasons.push('Missing or invalid moving anchor ownership.');
  }
  if (!isFiniteVec3(spec.hingeOriginMM) || !isFiniteVec3(spec.hingeAxis) || !(Math.hypot(spec.hingeAxis[0], spec.hingeAxis[1], spec.hingeAxis[2]) > 1e-12)) {
    failReasons.push('Invalid hinge origin or zero hinge axis.');
  }
  if (!Number.isInteger(spec.sampleCount) || spec.sampleCount < 2 || spec.sampleCount > MAX_POSE_SAMPLES) {
    failReasons.push(`Incomplete or invalid sampleCount (${String(spec.sampleCount)}); must be integer in [2, ${MAX_POSE_SAMPLES}].`);
  }
  if (!Number.isFinite(spec.minDeg) || !Number.isFinite(spec.maxDeg) || spec.minDeg > spec.maxDeg) {
    failReasons.push(`Invalid pose angle interval [${String(spec.minDeg)}, ${String(spec.maxDeg)}].`);
  }
  if (!Number.isFinite(spec.cutLengthMM) || !(spec.cutLengthMM > 0)) {
    failReasons.push(`Invalid cutLengthMM (${String(spec.cutLengthMM)}).`);
  }
  if (!Number.isFinite(spec.cableRadiusMM) || spec.cableRadiusMM < 0) {
    failReasons.push(`Invalid cableRadiusMM (${String(spec.cableRadiusMM)}).`);
  }
  if (!Number.isFinite(spec.minClearanceMM) || spec.minClearanceMM < 0) {
    failReasons.push(`Invalid minClearanceMM (${String(spec.minClearanceMM)}).`);
  }
  if (spec.expectedGeometryRevision && spec.actualGeometryRevision && spec.expectedGeometryRevision !== spec.actualGeometryRevision) {
    failReasons.push(`Obsolete geometry revision: expected ${spec.expectedGeometryRevision}, got ${spec.actualGeometryRevision}.`);
  }
  if (spec.samplingAborted) {
    failReasons.push('Pose sampling was aborted before completing the declared angle interval.');
  }

  const bendReport = spec.guide ? qualifyRoundedCableGuide(spec.guide) : null;
  if (bendReport && !bendReport.pass) {
    failReasons.push(`Rounded guide "${bendReport.guideId}" bend radius ${bendReport.reportedBendRadiusMM} mm is below minimum ${bendReport.minBendRadiusMM} mm.`);
  }

  if (failReasons.length > 0 && (!spec.fixedAnchor || !spec.movingAnchorAtZero || !Number.isInteger(spec.sampleCount) || spec.sampleCount < 2 || spec.samplingAborted || spec.minDeg > spec.maxDeg || !Number.isFinite(spec.minDeg) || !Number.isFinite(spec.maxDeg))) {
    return {
      routeId: spec.routeId,
      qualified: false,
      failReasons,
      sampledPoseIds: [],
      poses: [],
      minUnusedLengthMM: NaN,
      maxUnusedLengthMM: NaN,
      bendReport,
      limitingPoseId: null,
      limitingAngleDeg: null,
      limitingWitness: null,
    };
  }

  const fixed = spec.fixedAnchor!;
  const moving0 = spec.movingAnchorAtZero!;
  const obstacles = spec.obstacles ?? [];
  const poses: HingeCableRoutePoseResult[] = [];
  const sampledPoseIds: string[] = [];

  let minUnused = Infinity;
  let maxUnused = -Infinity;
  let limitingPoseId: string | null = null;
  let limitingAngleDeg: number | null = null;
  let limitingWitness: TubeClearanceWitness | null = null;
  let worstScore = Infinity;

  for (let i = 0; i < spec.sampleCount; i++) {
    const angleDeg = i === 0
      ? spec.minDeg
      : i === spec.sampleCount - 1
        ? spec.maxDeg
        : spec.minDeg + ((spec.maxDeg - spec.minDeg) * i) / (spec.sampleCount - 1);
    const roundedAngle = round6(angleDeg);
    const poseId = `${spec.routeId}:pose_${i}_${Math.round(roundedAngle * 100) / 100}deg`;
    sampledPoseIds.push(poseId);

    const movedPt = rotatePointAroundAxis(moving0.pointMM, spec.hingeOriginMM, spec.hingeAxis, (angleDeg * Math.PI) / 180);
    const movedAnchor: OwnedCableAnchor = {
      occurrenceId: moving0.occurrenceId,
      anchorId: moving0.anchorId,
      pointMM: [round6(movedPt[0]), round6(movedPt[1]), round6(movedPt[2])],
    };

    const span = Math.hypot(
      movedPt[0] - fixed.pointMM[0],
      movedPt[1] - fixed.pointMM[1],
      movedPt[2] - fixed.pointMM[2],
    );
    const unused = spec.cutLengthMM - span;
    if (unused < minUnused) minUnused = unused;
    if (unused > maxUnused) maxUnused = unused;
    const lengthPass = unused >= -CONTACT_TOL;

    let poseLimiting: TubeClearanceWitness | null = null;
    for (const obs of obstacles) {
      const w = evaluateCableTubeClearance(fixed.pointMM, movedPt, spec.cableRadiusMM, obs);
      if (!poseLimiting || w.clearanceMM < poseLimiting.clearanceMM) {
        poseLimiting = w;
      }
    }
    const clearancePass = !poseLimiting
      ? true
      : poseLimiting.status === 'clear' && poseLimiting.clearanceMM + CONTACT_TOL >= spec.minClearanceMM;

    const posePass = lengthPass && clearancePass;
    const score = Math.min(
      unused,
      poseLimiting ? poseLimiting.clearanceMM - spec.minClearanceMM : Infinity,
    );
    if (score < worstScore) {
      worstScore = score;
      limitingPoseId = poseId;
      limitingAngleDeg = roundedAngle;
      limitingWitness = poseLimiting;
    }

    poses.push({
      poseId,
      angleDeg: roundedAngle,
      fixedAnchor: fixed,
      movingAnchor: movedAnchor,
      straightSpanMM: round6(span),
      unusedLengthMM: round6(unused),
      lengthPass,
      limitingWitness: poseLimiting,
      clearancePass,
      pass: posePass,
    });
  }

  const failingPoses = poses.filter(p => !p.pass);
  if (failingPoses.length > 0) {
    const worst = poses.find(p => p.poseId === limitingPoseId) ?? failingPoses[0];
    if (!worst.lengthPass) {
      failReasons.push(`Pose ${worst.poseId} (${worst.angleDeg}°) exceeds cut length (unusedLengthMM = ${worst.unusedLengthMM} mm).`);
    }
    if (!worst.clearancePass && worst.limitingWitness) {
      failReasons.push(
        `Pose ${worst.poseId} (${worst.angleDeg}°) clearance ${worst.limitingWitness.status} against ${worst.limitingWitness.occurrenceId}/${worst.limitingWitness.partId} (${worst.limitingWitness.clearanceMM} mm < ${spec.minClearanceMM} mm).`,
      );
    }
  }

  return {
    routeId: spec.routeId,
    qualified: failReasons.length === 0 && poses.length === spec.sampleCount && poses.every(p => p.pass),
    failReasons,
    sampledPoseIds,
    poses,
    minUnusedLengthMM: round6(minUnused),
    maxUnusedLengthMM: round6(maxUnused),
    bendReport,
    limitingPoseId,
    limitingAngleDeg,
    limitingWitness,
  };
}
