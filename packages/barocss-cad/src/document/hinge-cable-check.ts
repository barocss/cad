// #1534: Hinge Cable Length, Slack & Clearance Qualification Across Intermediate Poses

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
  readonly angleDeg: number;
  readonly movingAnchorMM: CableVec3;
  readonly straightSpanMM: number;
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

function rotatePointAroundAxis(p: CableVec3, origin: CableVec3, axis: CableVec3, angleRad: number): CableVec3 {
  const aLen = Math.hypot(axis[0], axis[1], axis[2]) || 1;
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

/**
 * Qualifies a hinge cable across intermediate poses `[minDeg, maxDeg]` to catch mid-stroke
 * over-tensioning or knuckle pinch collisions that are invisible at open/closed endpoints.
 */
export function qualifyHingeCableAcrossPoses(
  spec: HingeCableSpec,
  minDeg: number,
  maxDeg: number,
  sampleCount = 19,
): HingeCableQualificationReport {
  const n = Math.max(2, sampleCount);
  const samples: HingePoseCableSample[] = [];
  let minSlack = Infinity;
  let minClearance = Infinity;
  let worstAngleDeg = minDeg;

  for (let i = 0; i < n; i++) {
    const angleDeg = minDeg + ((maxDeg - minDeg) * i) / (n - 1);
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
    if (slack < minSlack || pinchClearance < minClearance) {
      if (Math.min(slack, pinchClearance - spec.minClearanceMM) < Math.min(minSlack, minClearance - spec.minClearanceMM)) {
        worstAngleDeg = Math.round(angleDeg * 100) / 100;
      }
    }
    if (slack < minSlack) minSlack = slack;
    if (pinchClearance < minClearance) minClearance = pinchClearance;
    samples.push({
      angleDeg: Math.round(angleDeg * 100) / 100,
      movingAnchorMM: [Math.round(moving[0] * 1e3) / 1e3, Math.round(moving[1] * 1e3) / 1e3, Math.round(moving[2] * 1e3) / 1e3],
      straightSpanMM: Math.round(span * 1e3) / 1e3,
      slackMM: Math.round(slack * 1e3) / 1e3,
      pinchClearanceMM: Number.isFinite(pinchClearance) ? Math.round(pinchClearance * 1e3) / 1e3 : Infinity,
      pass,
    });
  }

  return {
    samples,
    minSlackMM: Math.round(minSlack * 1e3) / 1e3,
    minPinchClearanceMM: Number.isFinite(minClearance) ? Math.round(minClearance * 1e3) / 1e3 : Infinity,
    worstAngleDeg,
    qualified: samples.every(s => s.pass),
  };
}
