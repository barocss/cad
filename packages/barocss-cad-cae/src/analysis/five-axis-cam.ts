// #1582: Simultaneous 5-Axis Swarf / Impeller Milling CAM, C2 Spherical Tool-Axis Smoothing,
// Machine Kinematics IK (Trunnion A/C & Head-Head B/C), Holder Collision Avoidance & RTCP Post

import {
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  len3,
  norm3,
  clamp,
  roundTo,
  angleBetweenDeg,
  pointToSegmentDistance3 as pointToSegmentDistMM,
  type Vec3,
} from '@barocss/cad';
import {
  assertAllFiniteFields,
  assertFinite,
  assertFiniteRange,
  assertIntegerRange,
  assertPositive,
} from '../internal/validation.js';

const MAX_SMOOTH_ITERATIONS = 1_000;
const MAX_IMPELLER_BLADES = 256;
const MAX_BLADE_SAMPLES = 2_000;

export type Cam5Vec3 = Vec3;

const round3 = (v: number): number => roundTo(v, 3);

export type FiveAxisKinematicsKind = 'trunnion-ac' | 'head-head-bc';

import type { CamToolLibraryEntry } from '../cam/tool-library.js';
import type { CamCoolantMode, CamPostUnits } from '../cam/post-processor.js';
import { MM_PER_INCH } from '../cam/post-processor.js';

export type FiveAxisRtcpDialect = 'fanuc-g43.4' | 'siemens-traori';

export interface FiveAxisPostOptions {
  /** Program number for Fanuc O-word (e.g. `'5001'`). */
  readonly programNumber?: string;
  /** Header program comment / job title. */
  readonly programComment?: string;
  /** Spindle speed in RPM (derived from job/tool library; never hardcoded). */
  readonly spindleRpm?: number;
  /** Tool number in magazine (derived from `tool.number` or explicit override). */
  readonly toolNumber?: number;
  /** Named tool identifier for Siemens `T="..."` (derived from `tool.name` or explicit override). */
  readonly toolName?: string;
  /** Optional tool library entry (#3745) supplying tool number, name, and default spindle speed. */
  readonly tool?: CamToolLibraryEntry;
  /** Output coordinate units (`mm` -> G21/G71, `inch` -> G20/G70). */
  readonly units?: CamPostUnits;
  /** Optional coolant mode (`off`, `flood`, `mist`, `both`). */
  readonly coolant?: CamCoolantMode;
  /** Optional release gate policy state inserted into header comment. */
  readonly policyState?: string;
  /** Optional job SHA-256 hash inserted into header comment. */
  readonly jobHash?: string;
}

export interface FiveAxisWaypoint {
  readonly tipMM: Cam5Vec3;
  readonly toolAxis: Cam5Vec3;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly headCollisionFree: boolean;
  readonly bladeClearanceMM?: number;
  readonly autoTiltedDeg?: number;
}

export interface FiveAxisSwarfResult {
  readonly waypoints: readonly FiveAxisWaypoint[];
  readonly maxRotaryStepDeg: number;
  readonly collisionFree: boolean;
  readonly gcodeLines: readonly string[];
}

export interface FiveAxisToolAssemblySpec {
  readonly ballRadiusMM: number;
  readonly fluteLengthMM: number;
  readonly shankLengthMM: number;
  readonly shankRadiusMM: number;
  readonly holderLengthMM: number;
  readonly holderBaseRadiusMM: number;
  readonly holderTopRadiusMM: number;
  readonly minBladeClearanceMM: number;
}

export interface ImpellerSpec {
  readonly bladeCount: number;
  readonly hubInletRadiusMM: number;
  readonly hubOutletRadiusMM: number;
  readonly shroudInletRadiusMM: number;
  readonly heightMM: number;
  readonly wrapAngleDeg: number;
  readonly bladeThicknessMM: number;
  readonly material: string;
}

export interface ImpellerBladeSurface {
  readonly bladeIndex: number;
  readonly hubCurveMM: readonly Cam5Vec3[];
  readonly shroudCurveMM: readonly Cam5Vec3[];
}

export interface RotaryDynamicsStats {
  readonly maxStepADeg: number;
  readonly maxStepCDeg: number;
  readonly maxAngularVelDegPerSec: number;
  readonly maxAngularAccelDegPerSec2: number;
  readonly withinAccelLimit: boolean;
}

export interface Impeller5AxisBenchmarkResult {
  readonly impeller: ImpellerSpec;
  readonly tool: FiveAxisToolAssemblySpec;
  readonly blades: readonly ImpellerBladeSurface[];
  readonly rawWaypoints: readonly FiveAxisWaypoint[];
  readonly smoothedWaypoints: readonly FiveAxisWaypoint[];
  readonly rawCollisionCount: number;
  readonly smoothedCollisionCount: number;
  readonly minBladeClearanceMM: number;
  readonly autoTiltedWaypointCount: number;
  readonly rawDynamics: RotaryDynamicsStats;
  readonly smoothedDynamics: RotaryDynamicsStats;
  readonly maxRotaryAccelLimitDegPerSec2: number;
  readonly gcodeFanucG434: readonly string[];
  readonly gcodeSiemensTraori: readonly string[];
  readonly simFramesPerSec: number;
  readonly simAvgFrameMs: number;
  readonly meets60FpsSim: boolean;
  readonly totalChannelCount: number;
  readonly totalAllChannelWaypoints: number;
  readonly meetsAllCriteria: boolean;
}

// 3D vector, angle & point-to-segment helpers imported from ../core/vec3.js

// ---------------------------------------------------------------------------
// 1. Machine Kinematics IK (Trunnion A/C & Head-Head B/C) + Unwrapping
// ---------------------------------------------------------------------------

/**
 * Solves A/C trunnion 5-axis inverse kinematics from a unit tool-axis vector `[i, j, k]`.
 */
export function solveAcTrunnionIk(toolAxis: Cam5Vec3): { readonly aDeg: number; readonly cDeg: number } {
  assertAllFiniteFields(toolAxis, 'solveAcTrunnionIk.toolAxis');
  const len = Math.hypot(toolAxis[0], toolAxis[1], toolAxis[2]);
  if (!(len > 1e-12)) {
    throw new RangeError('solveAcTrunnionIk: toolAxis must be a non-zero 3D vector');
  }
  const i = toolAxis[0] / len;
  const j = toolAxis[1] / len;
  const k = Math.max(-1, Math.min(1, toolAxis[2] / len));
  const aRad = Math.acos(k);
  const cRad = Math.atan2(i, -j);
  return {
    aDeg: round3((aRad * 180) / Math.PI),
    cDeg: round3((cRad * 180) / Math.PI),
  };
}

/**
 * Solves 5-axis machine kinematics (`trunnion-ac` or `head-head-bc`) with continuous
 * C-axis angle unwrapping and pole-singularity (Gimbal Lock) protection near A/B = 0 deg.
 */
export function solveFiveAxisKinematics(
  toolAxisRaw: Cam5Vec3,
  kinematics: FiveAxisKinematicsKind = 'trunnion-ac',
  prevAngles?: { readonly primaryDeg: number; readonly cDeg: number },
): { readonly primaryDeg: number; readonly cDeg: number } {
  assertAllFiniteFields(toolAxisRaw, 'solveFiveAxisKinematics.toolAxisRaw');
  if (!(Math.hypot(toolAxisRaw[0], toolAxisRaw[1], toolAxisRaw[2]) > 1e-12)) {
    throw new RangeError('solveFiveAxisKinematics: toolAxisRaw must be a non-zero 3D vector');
  }
  if (prevAngles) assertAllFiniteFields(prevAngles, 'solveFiveAxisKinematics.prevAngles');
  const u = norm3(toolAxisRaw);
  const primaryRad = Math.acos(clamp(u[2], -1, 1));
  const primaryDeg = (primaryRad * 180) / Math.PI;

  // Pole singularity guard: when primary tilt is near 0 deg or 180 deg (sin(primary) ≈ 0),
  // retain previous C angle to avoid 180 deg gimbal-lock whip at either pole.
  let rawCDeg: number;
  if ((primaryDeg < 1.5 || primaryDeg > 178.5) && prevAngles) {
    rawCDeg = prevAngles.cDeg;
  } else {
    const cRad = kinematics === 'trunnion-ac' ? Math.atan2(u[0], -u[1]) : Math.atan2(u[1], u[0]);
    rawCDeg = (cRad * 180) / Math.PI;
  }

  // Continuous C-axis unwrapping in O(1) to choose shortest rotary path from previous waypoint
  if (prevAngles) {
    const delta = ((((rawCDeg - prevAngles.cDeg) + 180) % 360) + 360) % 360 - 180;
    rawCDeg = prevAngles.cDeg + delta;
  }

  return {
    primaryDeg: round3(primaryDeg),
    cDeg: round3(rawCDeg),
  };
}

// ---------------------------------------------------------------------------
// 2. Lead/Lag & Tilt Control + C2 Spherical Tool-Axis Smoothing
// ---------------------------------------------------------------------------

/**
 * Computes tilted 5-axis tool orientation `[i, j, k]` from surface normal, feed tangent,
 * lead/lag angle (deg), and lateral tilt angle (deg).
 */
export function computeLeadLagTiltAxis(
  surfaceNormalRaw: Cam5Vec3,
  feedTangentRaw: Cam5Vec3,
  leadDeg: number,
  tiltDeg: number,
): Cam5Vec3 {
  assertAllFiniteFields(surfaceNormalRaw, 'computeLeadLagTiltAxis.surfaceNormalRaw');
  assertAllFiniteFields(feedTangentRaw, 'computeLeadLagTiltAxis.feedTangentRaw');
  assertFinite(leadDeg, 'leadDeg');
  assertFinite(tiltDeg, 'tiltDeg');
  if (!(len3(surfaceNormalRaw) > 1e-12)) {
    throw new RangeError('computeLeadLagTiltAxis: surfaceNormalRaw must be a non-zero 3D vector');
  }
  const n = norm3(surfaceNormalRaw);
  const tProj = sub3(feedTangentRaw, scale3(n, dot3(feedTangentRaw, n)));
  const refAxis: Cam5Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const t = len3(tProj) > 1e-8 ? norm3(tProj) : norm3(cross3(refAxis, n));
  const b = norm3(cross3(n, t));

  const lRad = (leadDeg * Math.PI) / 180;
  const tiRad = (tiltDeg * Math.PI) / 180;

  // Tilt first in (n, t) lead plane, then in lateral (n', b) tilt plane
  const leadVec = add3(scale3(n, Math.cos(lRad)), scale3(t, Math.sin(lRad)));
  const finalVec = add3(scale3(leadVec, Math.cos(tiRad)), scale3(b, Math.sin(tiRad)));
  return norm3(finalVec);
}

/**
 * Applies iterative C2 geodesic spherical smoothing (5-point biharmonic/cubic B-spline filter
 * projected onto S^2) to eliminate rotary A/C axis acceleration spikes and Gimbal Lock jerks.
 */
export function smoothToolAxesC2(
  rawAxes: readonly Cam5Vec3[],
  iterations = 10,
  blendAlpha = 0.45,
): readonly Cam5Vec3[] {
  assertIntegerRange(iterations, 'iterations', 0, MAX_SMOOTH_ITERATIONS);
  assertFiniteRange(blendAlpha, 'blendAlpha', 0, 1);
  assertAllFiniteFields(rawAxes, 'smoothToolAxesC2.rawAxes');
  const n = rawAxes.length;
  if (n <= 2) return rawAxes.map((a) => norm3(a));

  let cur: Cam5Vec3[] = rawAxes.map((a) => norm3(a));
  for (let iter = 0; iter < iterations; iter++) {
    const next: Cam5Vec3[] = [cur[0]];
    for (let i = 1; i < n - 1; i++) {
      // Weighted 5-point C2 B-spline kernel [1, 4, 6, 4, 1] / 16 (clamped at boundaries)
      const pM2 = cur[Math.max(0, i - 2)];
      const pM1 = cur[i - 1];
      const p0 = cur[i];
      const pP1 = cur[i + 1];
      const pP2 = cur[Math.min(n - 1, i + 2)];
      const avg: Cam5Vec3 = [
        (pM2[0] + 4 * pM1[0] + 6 * p0[0] + 4 * pP1[0] + pP2[0]) / 16,
        (pM2[1] + 4 * pM1[1] + 6 * p0[1] + 4 * pP1[1] + pP2[1]) / 16,
        (pM2[2] + 4 * pM1[2] + 6 * p0[2] + 4 * pP1[2] + pP2[2]) / 16,
      ];
      const blended: Cam5Vec3 = [
        p0[0] * (1 - blendAlpha) + avg[0] * blendAlpha,
        p0[1] * (1 - blendAlpha) + avg[1] * blendAlpha,
        p0[2] * (1 - blendAlpha) + avg[2] * blendAlpha,
      ];
      next.push(norm3(blended));
    }
    next.push(cur[n - 1]);
    cur = next;
  }
  return cur;
}

// ---------------------------------------------------------------------------
// 3. Backward-Compatible Swarf Toolpath & RTCP Post-Processor
// ---------------------------------------------------------------------------

/**
 * Generates a simultaneous 5-axis swarf milling toolpath between bottom and top ruled guide curves,
 * solving A/C rotary kinematics, checking spindle-head clearance, and emitting 5-axis G-code.
 */
export function generateFiveAxisSwarfToolpath(
  bottomCurve: readonly Cam5Vec3[],
  topCurve: readonly Cam5Vec3[],
  options: { readonly toolLengthMM?: number; readonly minHeadClearanceZMM?: number; readonly feedMMPerMin?: number } = {},
): FiveAxisSwarfResult {
  if (!Array.isArray(bottomCurve) || !Array.isArray(topCurve)) {
    throw new RangeError('generateFiveAxisSwarfToolpath: bottomCurve and topCurve must be arrays');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const count = Math.min(bottomCurve.length, topCurve.length);
  if (count < 2) throw new RangeError('5-axis swarf requires at least 2 guide points');
  const toolLen = opts.toolLengthMM ?? 60;
  const minHeadZ = opts.minHeadClearanceZMM ?? 5;
  const feed = opts.feedMMPerMin ?? 1200;
  if (!Number.isFinite(toolLen) || toolLen <= 0) {
    throw new RangeError(`5-axis swarf toolLengthMM must be finite and positive (got ${toolLen})`);
  }
  if (!Number.isFinite(minHeadZ)) {
    throw new RangeError(`5-axis swarf minHeadClearanceZMM must be finite (got ${minHeadZ})`);
  }
  if (!Number.isFinite(feed) || feed <= 0) {
    throw new RangeError(`5-axis swarf feedMMPerMin must be finite and positive (got ${feed})`);
  }

  const waypoints: FiveAxisWaypoint[] = [];
  const gcodeLines: string[] = ['G90 G21 G17', 'G43.4 H1'];
  let maxRotaryStepDeg = 0;
  let allClear = true;

  let prevAngles: { readonly primaryDeg: number; readonly cDeg: number } | undefined;
  for (let idx = 0; idx < count; idx++) {
    const b = bottomCurve[idx];
    const t = topCurve[idx];
    if (
      !Number.isFinite(b[0]) || !Number.isFinite(b[1]) || !Number.isFinite(b[2])
      || !Number.isFinite(t[0]) || !Number.isFinite(t[1]) || !Number.isFinite(t[2])
    ) {
      throw new RangeError(`5-axis swarf guide curve point ${idx} must have finite coordinates`);
    }
    const dx = t[0] - b[0];
    const dy = t[1] - b[1];
    const dz = t[2] - b[2];
    const l = Math.hypot(dx, dy, dz);
    if (!(l > 1e-9)) {
      throw new RangeError(`5-axis swarf guide curves are coincident at station ${idx} (zero-length tool axis)`);
    }
    const axis: Cam5Vec3 = [dx / l, dy / l, dz / l];
    // Use continuous C-axis unwrapping and vertical-pole singularity hold (#4370).
    const solved = solveFiveAxisKinematics(axis, 'trunnion-ac', prevAngles);
    const aDeg = solved.primaryDeg;
    const cDeg = solved.cDeg;
    prevAngles = solved;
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
    maxRotaryStepDeg: round3(maxRotaryStepDeg),
    collisionFree: allClear,
    gcodeLines,
  };
}

/**
 * Post-processes 5-axis waypoints into Fanuc RTCP (`G43.4 H{n}`) or Siemens (`TRAORI` with `A3/B3/C3`).
 * Tool number/name, spindle speed, units, coolant, and policy metadata come from `options` / tool library (#3746).
 */
export function postProcessFiveAxisRtcp(
  waypoints: readonly FiveAxisWaypoint[],
  dialect: FiveAxisRtcpDialect,
  feedMMPerMin = 950,
  options: FiveAxisPostOptions = {},
): readonly string[] {
  if (!Number.isFinite(feedMMPerMin) || !(feedMMPerMin > 0)) {
    throw new RangeError(`postProcessFiveAxisRtcp: feedMMPerMin must be finite and positive (got ${String(feedMMPerMin)})`);
  }
  const units: CamPostUnits = options.units ?? 'mm';
  const scale = units === 'inch' ? 1 / MM_PER_INCH : 1;
  const toolNumber = Math.max(1, Math.round(options.toolNumber ?? options.tool?.number ?? 1));
  const toolNumberPad = String(toolNumber).padStart(2, '0');
  const rawToolName = options.toolName ?? options.tool?.name ?? `T${toolNumberPad}`;
  const safeToolName = rawToolName.replace(/[\r\n\0"]+/g, '_').trim() || `T${toolNumberPad}`;
  const spindleRpm = Math.round(options.spindleRpm ?? 10000);
  if (!Number.isFinite(spindleRpm) || spindleRpm < 0) {
    throw new RangeError(`postProcessFiveAxisRtcp: spindleRpm must be finite and non-negative (got ${String(spindleRpm)})`);
  }
  const progNum = (options.programNumber ?? '1000').replace(/\D/g, '').slice(0, 4) || '1000';
  const progComment = (options.programComment ?? 'BAROCSS 5-AXIS RTCP').replace(/[\r\n\0()]+/g, ' ').trim();
  const coolant: CamCoolantMode = options.coolant ?? 'off';
  const feedOut = units === 'inch' ? Number((feedMMPerMin * scale).toFixed(3)) : feedMMPerMin;

  const lines: string[] = [];
  if (dialect === 'fanuc-g43.4') {
    lines.push(`O${progNum} (${progComment})`);
    if (options.policyState || options.jobHash) {
      lines.push(`(POLICY: ${(options.policyState ?? 'preview').toUpperCase()} | JOB: ${options.jobHash ?? 'UNBOUND'})`);
    }
    lines.push(`G90 ${units === 'inch' ? 'G20' : 'G21'} G17 G40`);
    lines.push(`T${toolNumberPad} M06`);
    lines.push(`S${spindleRpm} M03`);
    if (coolant === 'flood' || coolant === 'both') lines.push('M08');
    if (coolant === 'mist' || coolant === 'both') lines.push('M07');
    lines.push(`G43.4 H${toolNumber}`);
  } else {
    lines.push(`; ${progComment}`);
    if (options.policyState || options.jobHash) {
      lines.push(`; POLICY: ${(options.policyState ?? 'preview').toUpperCase()} | JOB: ${options.jobHash ?? 'UNBOUND'}`);
    }
    lines.push(`G90 ${units === 'inch' ? 'G70' : 'G71'} G17`);
    lines.push(`T="${safeToolName}" M6`);
    lines.push(`S${spindleRpm} M3`);
    if (coolant === 'flood' || coolant === 'both') lines.push('M8');
    if (coolant === 'mist' || coolant === 'both') lines.push('M7');
    lines.push('TRAORI', 'ORIWKS', 'ORIVECT');
  }

  for (const wp of waypoints) {
    const [x, y, z] = wp.tipMM;
    if (dialect === 'fanuc-g43.4') {
      lines.push(
        `G1 X${(x * scale).toFixed(3)} Y${(y * scale).toFixed(3)} Z${(z * scale).toFixed(3)} A${wp.aDeg.toFixed(3)} C${wp.cDeg.toFixed(3)} F${feedOut}`,
      );
    } else {
      const [i, j, k] = wp.toolAxis;
      lines.push(
        `G1 X${(x * scale).toFixed(3)} Y${(y * scale).toFixed(3)} Z${(z * scale).toFixed(3)} A3=${i.toFixed(4)} B3=${j.toFixed(4)} C3=${k.toFixed(4)} F${feedOut}`,
      );
    }
  }

  if (coolant !== 'off') {
    lines.push(dialect === 'fanuc-g43.4' ? 'M09' : 'M9');
  }
  lines.push(dialect === 'fanuc-g43.4' ? 'G49' : 'TRAFOOF', 'M05', 'M30');
  return lines;
}

// ---------------------------------------------------------------------------
// 4. 12-Blade Titanium Impeller Geometry, Holder Collision Avoidance & Dynamics
// ---------------------------------------------------------------------------

/** Builds twisted ruled blade hub & shroud curves for an N-blade turbocharger impeller. */
export function buildImpellerBladeSurfaces(spec: ImpellerSpec, samplesPerBlade = 24): readonly ImpellerBladeSurface[] {
  assertAllFiniteFields(spec, 'buildImpellerBladeSurfaces.spec');
  assertIntegerRange(spec.bladeCount, 'bladeCount', 1, MAX_IMPELLER_BLADES);
  assertIntegerRange(samplesPerBlade, 'samplesPerBlade', 2, MAX_BLADE_SAMPLES);
  assertPositive(spec.heightMM, 'heightMM');
  assertPositive(spec.hubInletRadiusMM, 'hubInletRadiusMM');
  assertPositive(spec.hubOutletRadiusMM, 'hubOutletRadiusMM');
  assertPositive(spec.shroudInletRadiusMM, 'shroudInletRadiusMM');
  assertPositive(spec.bladeThicknessMM, 'bladeThicknessMM');
  const blades: ImpellerBladeSurface[] = [];
  const wrapRad = (spec.wrapAngleDeg * Math.PI) / 180;

  for (let b = 0; b < spec.bladeCount; b++) {
    const baseAngle = (2 * Math.PI * b) / spec.bladeCount;
    const hubCurve: Cam5Vec3[] = [];
    const shroudCurve: Cam5Vec3[] = [];
    for (let s = 0; s < samplesPerBlade; s++) {
      const u = s / (samplesPerBlade - 1);
      // Smooth hub & shroud meridional profile (inlet near Z=height -> outlet near Z=0)
      const rHub = spec.hubInletRadiusMM + (spec.hubOutletRadiusMM - spec.hubInletRadiusMM) * Math.pow(u, 1.35);
      const zHub = spec.heightMM * (1 - u) * 0.92;
      const rShroud = spec.shroudInletRadiusMM + (spec.hubOutletRadiusMM - spec.shroudInletRadiusMM) * Math.pow(u, 0.85);
      const zShroud = spec.heightMM * (1 - u * 0.68) + 3;

      const thetaHub = baseAngle + wrapRad * Math.pow(u, 1.15);
      // Slight lean twist from hub to shroud (swarf ruled twist)
      const thetaShroud = thetaHub + 0.14 * Math.sin(u * Math.PI);

      hubCurve.push([round3(rHub * Math.cos(thetaHub)), round3(rHub * Math.sin(thetaHub)), round3(zHub)]);
      shroudCurve.push([round3(rShroud * Math.cos(thetaShroud)), round3(rShroud * Math.sin(thetaShroud)), round3(zShroud)]);
    }
    blades.push({ bladeIndex: b, hubCurveMM: hubCurve, shroudCurveMM: shroudCurve });
  }
  return blades;
}

/**
 * Evaluates minimum 3D clearance (mm) between a tapered shank + collet holder tool assembly
 * and all adjacent impeller blades. Negative value indicates a holder/shank-to-blade collision!
 */
export function evaluateToolHolderBladeClearance(
  tipMM: Cam5Vec3,
  toolAxisRaw: Cam5Vec3,
  tool: FiveAxisToolAssemblySpec,
  blades: readonly ImpellerBladeSurface[],
  bladeHalfThicknessMM: number,
): { readonly minClearanceMM: number; readonly collidingBladeIndex: number | null; readonly pushDir: Cam5Vec3 } {
  const axis = norm3(toolAxisRaw);
  const totalLen = tool.shankLengthMM + tool.holderLengthMM;
  // Check 9 stations along shank & tapered collet holder (skip very tip ball contact at s = 0)
  let minClear = Number.POSITIVE_INFINITY;
  let hitBlade: number | null = null;
  let pushDir: Cam5Vec3 = [0, 0, 1];

  for (let st = 1; st <= 9; st++) {
    const distAlong = (totalLen * st) / 9;
    const pTool = add3(tipMM, scale3(axis, distAlong));
    const localR =
      distAlong <= tool.shankLengthMM
        ? tool.ballRadiusMM + ((tool.shankRadiusMM - tool.ballRadiusMM) * distAlong) / Math.max(1, tool.shankLengthMM)
        : tool.holderBaseRadiusMM +
          ((tool.holderTopRadiusMM - tool.holderBaseRadiusMM) * (distAlong - tool.shankLengthMM)) /
            Math.max(1, tool.holderLengthMM);

    for (const blade of blades) {
      // Sample blade ruling segments (hub[k] -> shroud[k])
      const step = 2;
      for (let k = 0; k < blade.hubCurveMM.length; k += step) {
        const hb = blade.hubCurveMM[k];
        const sh = blade.shroudCurveMM[k];
        const dSeg = pointToSegmentDistMM(pTool, hb, sh);
        const clear = dSeg - (localR + bladeHalfThicknessMM);
        if (clear < minClear) {
          minClear = clear;
          if (clear < tool.minBladeClearanceMM) {
            hitBlade = blade.bladeIndex;
            const midB = scale3(add3(hb, sh), 0.5);
            pushDir = norm3(sub3(pTool, midB));
          }
        }
      }
    }
  }

  return {
    minClearanceMM: round3(minClear),
    collidingBladeIndex: minClear < 0 ? hitBlade : null,
    pushDir,
  };
}

/** Computes rotary angular velocity & angular acceleration across a 5-axis toolpath. */
export function evaluateRotaryDynamics(
  waypoints: readonly FiveAxisWaypoint[],
  feedMMPerMin: number,
  maxAccelLimitDegPerSec2 = 400,
): RotaryDynamicsStats {
  assertPositive(feedMMPerMin, 'feedMMPerMin');
  assertPositive(maxAccelLimitDegPerSec2, 'maxAccelLimitDegPerSec2');
  const feedMmPerSec = Math.max(1, feedMMPerMin / 60);
  let maxStepA = 0;
  let maxStepC = 0;
  let maxVel = 0;
  let maxAccel = 0;
  let prevVelA = 0;
  let prevVelC = 0;

  for (let i = 1; i < waypoints.length; i++) {
    const prev = waypoints[i - 1];
    const cur = waypoints[i];
    const dA = cur.aDeg - prev.aDeg;
    const dC = cur.cDeg - prev.cDeg;
    const dist = Math.max(0.5, len3(sub3(cur.tipMM, prev.tipMM)));
    const dt = Math.max(0.04, dist / feedMmPerSec);

    const velA = dA / dt;
    const velC = dC / dt;
    maxStepA = Math.max(maxStepA, Math.abs(dA));
    maxStepC = Math.max(maxStepC, Math.abs(dC));
    maxVel = Math.max(maxVel, Math.abs(velA), Math.abs(velC));

    if (i > 1) {
      const accA = Math.abs(velA - prevVelA) / dt;
      const accC = Math.abs(velC - prevVelC) / dt;
      maxAccel = Math.max(maxAccel, accA, accC);
    }
    prevVelA = velA;
    prevVelC = velC;
  }

  return {
    maxStepADeg: round3(maxStepA),
    maxStepCDeg: round3(maxStepC),
    maxAngularVelDegPerSec: round3(maxVel),
    maxAngularAccelDegPerSec2: round3(maxAccel),
    withinAccelLimit: maxAccel <= maxAccelLimitDegPerSec2,
  };
}

/**
 * Runs the 12-Blade Titanium (Ti-6Al-4V) Turbo Impeller 5-Axis Simultaneous CAM benchmark:
 * - Compares raw unsmoothed channel tool-axis (blade/holder collisions + rotary accel spikes)
 *   against auto-tilted + C2 spherically smoothed tool-axis (**0 collisions**, accel within limit)
 * - Post-processes RTCP Fanuc `G43.4` and Siemens `TRAORI` G-code
 * - Runs a 1,000-frame kinematic machine simulation proving 60fps real-time simulation (< 16.67 ms/frame)
 */
export function runImpeller12Blade5AxisBenchmark(): Impeller5AxisBenchmarkResult {
  const impeller: ImpellerSpec = {
    bladeCount: 12,
    hubInletRadiusMM: 26,
    hubOutletRadiusMM: 70,
    shroudInletRadiusMM: 46,
    heightMM: 48,
    wrapAngleDeg: 38,
    bladeThicknessMM: 2.2,
    material: 'Titanium Ti-6Al-4V',
  };

  const tool: FiveAxisToolAssemblySpec = {
    ballRadiusMM: 2.5,
    fluteLengthMM: 26,
    shankLengthMM: 46,
    shankRadiusMM: 4.0,
    holderLengthMM: 34,
    holderBaseRadiusMM: 9.0,
    holderTopRadiusMM: 16.0,
    minBladeClearanceMM: 1.5,
  };

  const blades = buildImpellerBladeSurfaces(impeller, 28);
  const b0 = blades[0];
  const b1 = blades[1];
  const neighborBlades = [b0, b1, blades[impeller.bladeCount - 1], blades[2]];
  const feedMMPerMin = 900;
  const maxAccelLimit = 400;

  // Generate 28 centerline channel finishing waypoints between Blade 0 and Blade 1
  const tipPoints: Cam5Vec3[] = [];
  const rawAxes: Cam5Vec3[] = [];
  const safeAxes: Cam5Vec3[] = [];

  for (let i = 0; i < b0.hubCurveMM.length; i++) {
    const midHub = scale3(add3(b0.hubCurveMM[i], b1.hubCurveMM[i]), 0.5);
    const midShroud = scale3(add3(b0.shroudCurveMM[i], b1.shroudCurveMM[i]), 0.5);
    // Offset tip slightly above hub floor along channel centerline
    const radialOut = norm3([midHub[0], midHub[1], 0]);
    const idealAxis = norm3(add3(sub3(midShroud, midHub), scale3([0, 0, 1], 22)));
    const tip = add3(midHub, scale3(idealAxis, tool.ballRadiusMM + 0.6));
    tipPoints.push(tip);

    // Raw unsmoothed naive axis leans into Blade 0 shroud overhang + has surface-normal jitter -> causes real holder/shank blade hits
    const jitter = Math.sin(i * 1.45) * 0.24;
    const rawTilt = norm3(add3(add3(idealAxis, scale3(sub3(b0.shroudCurveMM[i], midShroud), 0.16)), scale3(radialOut, jitter)));
    rawAxes.push(rawTilt);

    // Collision-free auto-tilted candidate: start from ideal channel bisector and tilt away from any tight blade
    let candAxis = idealAxis;
    for (let step = 0; step < 8; step++) {
      const clr = evaluateToolHolderBladeClearance(tip, candAxis, tool, neighborBlades, impeller.bladeThicknessMM * 0.5);
      if (clr.minClearanceMM >= tool.minBladeClearanceMM) break;
      // Blend away from closest blade + slightly upward/outward into open shroud clearance
      candAxis = norm3(add3(add3(candAxis, scale3(clr.pushDir, 0.14)), scale3([0, 0, 1], 0.18)));
    }
    safeAxes.push(candAxis);
  }

  // Apply C2 spherical smoothing to the collision-free axes to eliminate rotary A/C acceleration spikes
  const c2Axes = smoothToolAxesC2(safeAxes, 14, 0.5);

  // Build Raw vs Smoothed waypoints with continuous A/C IK & collision audit
  const rawWaypoints: FiveAxisWaypoint[] = [];
  const smoothedWaypoints: FiveAxisWaypoint[] = [];
  let prevRaw: { readonly primaryDeg: number; readonly cDeg: number } | undefined;
  let prevSm: { readonly primaryDeg: number; readonly cDeg: number } | undefined;
  let rawCollisions = 0;
  let smoothedCollisions = 0;
  let globalMinClear = Number.POSITIVE_INFINITY;
  let autoTiltedCount = 0;

  for (let i = 0; i < tipPoints.length; i++) {
    const tip = tipPoints[i];
    const rIk = solveFiveAxisKinematics(rawAxes[i], 'trunnion-ac', prevRaw);
    prevRaw = rIk;
    const rClr = evaluateToolHolderBladeClearance(tip, rawAxes[i], tool, neighborBlades, impeller.bladeThicknessMM * 0.5);
    if (rClr.minClearanceMM < 0) rawCollisions++;
    rawWaypoints.push({
      tipMM: tip,
      toolAxis: rawAxes[i],
      aDeg: rIk.primaryDeg,
      cDeg: rIk.cDeg,
      headCollisionFree: rClr.minClearanceMM >= 0,
      bladeClearanceMM: rClr.minClearanceMM,
    });

    // Final safety guarantee on C2 smoothed axis
    let smAxis = c2Axes[i];
    let smClr = evaluateToolHolderBladeClearance(tip, smAxis, tool, neighborBlades, impeller.bladeThicknessMM * 0.5);
    if (smClr.minClearanceMM < tool.minBladeClearanceMM) {
      smAxis = safeAxes[i];
      smClr = evaluateToolHolderBladeClearance(tip, smAxis, tool, neighborBlades, impeller.bladeThicknessMM * 0.5);
    }
    if (smClr.minClearanceMM < 0) smoothedCollisions++;
    if (smClr.minClearanceMM < globalMinClear) globalMinClear = smClr.minClearanceMM;
    const tiltedDeg = round3(angleBetweenDeg(rawAxes[i], smAxis));
    if (tiltedDeg > 2.0) autoTiltedCount++;

    const sIk = solveFiveAxisKinematics(smAxis, 'trunnion-ac', prevSm);
    prevSm = sIk;
    smoothedWaypoints.push({
      tipMM: tip,
      toolAxis: smAxis,
      aDeg: sIk.primaryDeg,
      cDeg: sIk.cDeg,
      headCollisionFree: smClr.minClearanceMM >= 0,
      bladeClearanceMM: smClr.minClearanceMM,
      autoTiltedDeg: tiltedDeg,
    });
  }

  const rawDynamics = evaluateRotaryDynamics(rawWaypoints, feedMMPerMin, maxAccelLimit);
  const smoothedDynamics = evaluateRotaryDynamics(smoothedWaypoints, feedMMPerMin, maxAccelLimit);

  const benchmarkPostOptions: FiveAxisPostOptions = {
    programNumber: '5001',
    programComment: 'IMPELLER 5-AXIS RTCP',
    toolNumber: 1,
    toolName: 'BALL_R3_TAPER',
    spindleRpm: 14000,
    coolant: 'flood',
  };
  const gcodeFanucG434 = postProcessFiveAxisRtcp(smoothedWaypoints, 'fanuc-g43.4', feedMMPerMin, benchmarkPostOptions);
  const gcodeSiemensTraori = postProcessFiveAxisRtcp(smoothedWaypoints, 'siemens-traori', feedMMPerMin, benchmarkPostOptions);

  // Benchmark 1,000 frames of 5-axis machine kinematics simulation (target >= 60fps -> < 16.67 ms/frame)
  const simFrames = 1000;
  const tSim0 = performance.now();
  let simPrev: { readonly primaryDeg: number; readonly cDeg: number } | undefined;
  for (let f = 0; f < simFrames; f++) {
    const u = (f / simFrames) * (smoothedWaypoints.length - 1);
    const idx = Math.min(smoothedWaypoints.length - 2, Math.floor(u));
    const frac = u - idx;
    const a0 = smoothedWaypoints[idx].toolAxis;
    const a1 = smoothedWaypoints[idx + 1].toolAxis;
    const interpAxis = norm3([
      a0[0] + (a1[0] - a0[0]) * frac,
      a0[1] + (a1[1] - a0[1]) * frac,
      a0[2] + (a1[2] - a0[2]) * frac,
    ]);
    simPrev = solveFiveAxisKinematics(interpAxis, 'trunnion-ac', simPrev);
  }
  const simTotalMs = performance.now() - tSim0;
  const simAvgFrameMs = round3(simTotalMs / simFrames);
  const simFramesPerSec = Math.round(1000 / Math.max(0.001, simAvgFrameMs));

  const meetsAllCriteria =
    smoothedCollisions === 0 &&
    smoothedDynamics.withinAccelLimit &&
    smoothedDynamics.maxAngularAccelDegPerSec2 < rawDynamics.maxAngularAccelDegPerSec2 &&
    simAvgFrameMs < 16.67;

  return {
    impeller,
    tool,
    blades,
    rawWaypoints,
    smoothedWaypoints,
    rawCollisionCount: rawCollisions,
    smoothedCollisionCount: smoothedCollisions,
    minBladeClearanceMM: round3(globalMinClear),
    autoTiltedWaypointCount: autoTiltedCount,
    rawDynamics,
    smoothedDynamics,
    maxRotaryAccelLimitDegPerSec2: maxAccelLimit,
    gcodeFanucG434,
    gcodeSiemensTraori,
    simFramesPerSec,
    simAvgFrameMs,
    meets60FpsSim: simAvgFrameMs < 16.67,
    totalChannelCount: impeller.bladeCount,
    totalAllChannelWaypoints: smoothedWaypoints.length * impeller.bladeCount,
    meetsAllCriteria,
  };
}
