// #1582: Simultaneous 5-Axis Swarf/Impeller CAM & Machine Kinematics Collision Avoidance

export type Cam5Vec3 = readonly [number, number, number];

export interface FiveAxisWaypoint {
  readonly tipMM: Cam5Vec3;
  readonly toolAxis: Cam5Vec3;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly headCollisionFree: boolean;
}

export interface FiveAxisSwarfResult {
  readonly waypoints: readonly FiveAxisWaypoint[];
  readonly maxRotaryStepDeg: number;
  readonly collisionFree: boolean;
  readonly gcodeLines: readonly string[];
}

/**
 * Solves A/C trunnion 5-axis inverse kinematics from a unit tool-axis vector `[i, j, k]`.
 */
export function solveAcTrunnionIk(toolAxis: Cam5Vec3): { readonly aDeg: number; readonly cDeg: number } {
  const len = Math.hypot(toolAxis[0], toolAxis[1], toolAxis[2]) || 1;
  const i = toolAxis[0] / len;
  const j = toolAxis[1] / len;
  const k = Math.max(-1, Math.min(1, toolAxis[2] / len));
  const aRad = Math.acos(k);
  const cRad = Math.atan2(i, -j);
  return {
    aDeg: Math.round(((aRad * 180) / Math.PI) * 1e3) / 1e3,
    cDeg: Math.round(((cRad * 180) / Math.PI) * 1e3) / 1e3,
  };
}

/**
 * Generates a simultaneous 5-axis swarf milling toolpath between bottom and top ruled guide curves,
 * solving A/C rotary kinematics, checking spindle-head clearance, and emitting 5-axis G-code.
 */
export function generateFiveAxisSwarfToolpath(
  bottomCurve: readonly Cam5Vec3[],
  topCurve: readonly Cam5Vec3[],
  options: { readonly toolLengthMM?: number; readonly minHeadClearanceZMM?: number; readonly feedMMPerMin?: number } = {},
): FiveAxisSwarfResult {
  const count = Math.min(bottomCurve.length, topCurve.length);
  if (count < 2) throw new Error('5-axis swarf requires at least 2 guide points');
  const toolLen = options.toolLengthMM ?? 60;
  const minHeadZ = options.minHeadClearanceZMM ?? 5;
  const feed = options.feedMMPerMin ?? 1200;

  const waypoints: FiveAxisWaypoint[] = [];
  const gcodeLines: string[] = ['G90 G21 G17', 'G43.4 H1'];
  let maxRotaryStepDeg = 0;
  let allClear = true;

  for (let idx = 0; idx < count; idx++) {
    const b = bottomCurve[idx];
    const t = topCurve[idx];
    const dx = t[0] - b[0], dy = t[1] - b[1], dz = t[2] - b[2];
    const l = Math.hypot(dx, dy, dz) || 1;
    const axis: Cam5Vec3 = [dx / l, dy / l, dz / l];
    const { aDeg, cDeg } = solveAcTrunnionIk(axis);
    const headZ = b[2] + axis[2] * toolLen;
    const clear = headZ >= minHeadZ;
    if (!clear) allClear = false;
    if (idx > 0) {
      const prev = waypoints[idx - 1];
      maxRotaryStepDeg = Math.max(maxRotaryStepDeg, Math.abs(aDeg - prev.aDeg), Math.abs(cDeg - prev.cDeg));
    }
    waypoints.push({ tipMM: b, toolAxis: axis, aDeg, cDeg, headCollisionFree: clear });
    gcodeLines.push(
      `G1 X${b[0].toFixed(3)} Y${b[1].toFixed(3)} Z${b[2].toFixed(3)} A${aDeg.toFixed(3)} C${cDeg.toFixed(3)} F${feed}`,
    );
  }
  gcodeLines.push('G49', 'M30');

  return {
    waypoints,
    maxRotaryStepDeg: Math.round(maxRotaryStepDeg * 1e3) / 1e3,
    collisionFree: allClear,
    gcodeLines,
  };
}
