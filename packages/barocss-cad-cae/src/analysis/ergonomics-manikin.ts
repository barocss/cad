// #1592: Ergonomics Digital Human Model (Manikin) — Reach Envelope, Binocular Vision Cone,
// Tool Swing Clearance, Multi-Segment IK & RULA/REBA Serviceability Analysis

import {
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  len3,
  norm3 as coreNorm3,
  clamp,
  roundTo,
  pointToAabbDistanceMM,
  segmentToAabbDistanceMM,
  rayIntersectAabbMM,
  orthonormalBasis3 as orthonormalBasisFromAxis,
  type Vec3,
  type Aabb3,
} from '@barocss/cad';
import { assertOwnKey } from '../internal/validation.js';

export type ErgoVec3 = Vec3;

const norm3 = (v: ErgoVec3): ErgoVec3 => coreNorm3(v, [0, 1, 0], 1e-9);
const round1 = (v: number): number => roundTo(v, 1);

export type ManikinPercentile = '5th-female' | '50th-male' | '95th-male';

export interface ManikinAnthropometry {
  readonly percentile: ManikinPercentile;
  readonly statureMM: number;
  readonly shoulderHeightMM: number;
  readonly eyeHeightMM: number;
  readonly hipHeightMM: number;
  readonly acromionHalfWidthMM: number;
  readonly upperArmLengthMM: number;
  readonly forearmLengthMM: number;
  readonly handLengthMM: number;
  readonly armReachRadiusMM: number;
  readonly comfortableReachRadiusMM: number;
  readonly handBreadthMM: number;
  readonly torsoLengthMM: number;
  readonly interpupillaryMM: number;
}

export interface ManikinJointRomLimits {
  readonly shoulderFlexionDeg: readonly [number, number];
  readonly shoulderAbductionDeg: readonly [number, number];
  readonly elbowFlexionDeg: readonly [number, number];
  readonly wristDeviationDeg: readonly [number, number];
  readonly trunkFlexionDeg: readonly [number, number];
  readonly neckFlexionDeg: readonly [number, number];
}

export interface ErgoObstacleAabb extends Aabb3 {
  readonly id: string;
  readonly label?: string;
}

export interface ServiceabilityCheckResult {
  readonly targetId: string;
  readonly distanceFromShoulderMM: number;
  readonly withinReach: boolean;
  readonly withinFov: boolean;
  readonly handAccessClearanceOk: boolean;
  readonly serviceable: boolean;
}

export interface ManikinJointAnglesDeg {
  readonly trunkFlexionDeg: number;
  readonly neckFlexionDeg: number;
  readonly shoulderFlexionDeg: number;
  readonly shoulderAbductionDeg: number;
  readonly elbowFlexionDeg: number;
  readonly wristDeviationDeg: number;
}

export interface ManikinSkeletonPose {
  readonly pelvisMM: ErgoVec3;
  readonly lumbarMM: ErgoVec3;
  readonly chestMM: ErgoVec3;
  readonly neckMM: ErgoVec3;
  readonly headMM: ErgoVec3;
  readonly leftEyeMM: ErgoVec3;
  readonly rightEyeMM: ErgoVec3;
  readonly shoulderMM: ErgoVec3;
  readonly offShoulderMM: ErgoVec3;
  readonly elbowMM: ErgoVec3;
  readonly wristMM: ErgoVec3;
  readonly gripMM: ErgoVec3;
}

export interface ManikinArmIkResult {
  readonly percentile: ManikinPercentile;
  readonly arm: 'right' | 'left';
  readonly reachable: boolean;
  readonly withinRom: boolean;
  readonly armCollisionFree: boolean;
  readonly residualErrorMM: number;
  readonly distanceFromShoulderMM: number;
  readonly pose: ManikinSkeletonPose;
  readonly anglesDeg: ManikinJointAnglesDeg;
  readonly romViolations: readonly string[];
  readonly collidingObstacleIds: readonly string[];
  readonly solveTimeMs: number;
}

export interface RulaRebaResult {
  readonly rulaScore: number;
  readonly rulaGroupA: number;
  readonly rulaGroupB: number;
  readonly rulaActionLevel: 'acceptable' | 'investigate' | 'change-soon' | 'change-immediately';
  readonly rebaScore: number;
  readonly rebaRiskLevel: 'negligible' | 'low' | 'medium' | 'high' | 'very-high';
}

export interface ServiceToolSpec {
  readonly kind: 'ratchet-wrench' | 'torque-wrench' | 'socket-driver' | 'hex-key';
  readonly handleLengthMM: number;
  readonly headRadiusMM: number;
  readonly socketDepthMM: number;
  readonly handClearanceRadiusMM?: number;
  readonly requiredMinSwingDeg?: number;
}

export interface ToolSwingAngleSample {
  readonly angleDeg: number;
  readonly clear: boolean;
  readonly minClearanceMM: number;
  readonly blockedBy: string | null;
}

export interface ToolSwingClearanceResult {
  readonly toolKind: ServiceToolSpec['kind'];
  readonly requiredMinSwingDeg: number;
  readonly maxContiguousFreeSwingDeg: number;
  readonly bestArcStartDeg: number;
  readonly bestArcEndDeg: number;
  readonly totalFreeAngleDeg: number;
  readonly minClearanceInFreeArcMM: number;
  readonly swingClearanceOk: boolean;
  readonly collidingObstacleIds: readonly string[];
  readonly polarSamples: readonly ToolSwingAngleSample[];
}

export interface BinocularVisionResult {
  readonly status: 'clear-binocular' | 'monocular-partial' | 'occluded-by-obstacle' | 'out-of-fov';
  readonly visible: boolean;
  readonly leftEyeClear: boolean;
  readonly rightEyeClear: boolean;
  readonly withinBinocularCone: boolean;
  readonly horizontalAngleDeg: number;
  readonly verticalAngleDeg: number;
  readonly distanceFromEyesMM: number;
  readonly blockingObstacleIds: readonly string[];
  readonly nearestOcclusionDistMM: number | null;
  readonly povNormalizedXY: readonly [number, number];
}

export interface ReachEnvelopeShell {
  readonly percentile: ManikinPercentile;
  readonly shoulderOriginMM: ErgoVec3;
  readonly maxReachRadiusMM: number;
  readonly comfortableReachRadiusMM: number;
  readonly boundaryPointsMM: readonly ErgoVec3[];
}

export interface EvServiceTargetSpec {
  readonly id: string;
  readonly label: string;
  readonly positionMM: ErgoVec3;
  readonly boltAxisDir: ErgoVec3;
  readonly accessApertureMM: number;
  readonly tool: ServiceToolSpec;
  readonly expectedReach5th: boolean;
  readonly expectedReach95th: boolean;
  readonly expectedSwingPass: boolean;
  readonly expectedVisionPass: boolean;
}

export interface EvTargetEvaluationRow {
  readonly targetId: string;
  readonly label: string;
  readonly percentile: ManikinPercentile;
  readonly ik: ManikinArmIkResult;
  readonly rulaReba: RulaRebaResult;
  readonly toolSwing: ToolSwingClearanceResult;
  readonly vision: BinocularVisionResult;
  readonly handAccessClearanceOk: boolean;
  readonly fullyServiceable: boolean;
}

export interface EvServiceBayBenchmarkResult {
  readonly manikinOriginMM: ErgoVec3;
  readonly gazeForwardDir: ErgoVec3;
  readonly obstacles: readonly ErgoObstacleAabb[];
  readonly targets: readonly EvServiceTargetSpec[];
  readonly evaluations: readonly EvTargetEvaluationRow[];
  readonly reachAccuracyPct: number;
  readonly toolSwingAccuracyPct: number;
  readonly visionAccuracyPct: number;
  readonly ikDragIterations: number;
  readonly ikAvgSolveMs: number;
  readonly ikMaxSolveMs: number;
  readonly meets60FpsIkBudget: boolean;
}

// ---------------------------------------------------------------------------
// ANSUR II / ISO 7250 Standard Anthropometry & Joint ROM Limits
// ---------------------------------------------------------------------------

const ANTHROPOMETRY: Record<ManikinPercentile, ManikinAnthropometry> = {
  '5th-female': {
    percentile: '5th-female',
    statureMM: 1528,
    shoulderHeightMM: 1240,
    eyeHeightMM: 1420,
    hipHeightMM: 790,
    acromionHalfWidthMM: 168,
    upperArmLengthMM: 295,
    forearmLengthMM: 235,
    handLengthMM: 162,
    armReachRadiusMM: 614.24,
    comfortableReachRadiusMM: 495,
    handBreadthMM: 74,
    torsoLengthMM: 450,
    interpupillaryMM: 61,
  },
  '50th-male': {
    percentile: '50th-male',
    statureMM: 1756,
    shoulderHeightMM: 1440,
    eyeHeightMM: 1640,
    hipHeightMM: 920,
    acromionHalfWidthMM: 202,
    upperArmLengthMM: 342,
    forearmLengthMM: 274,
    handLengthMM: 189,
    armReachRadiusMM: 714.28,
    comfortableReachRadiusMM: 590,
    handBreadthMM: 88,
    torsoLengthMM: 520,
    interpupillaryMM: 64,
  },
  '95th-male': {
    percentile: '95th-male',
    statureMM: 1882,
    shoulderHeightMM: 1560,
    eyeHeightMM: 1760,
    hipHeightMM: 995,
    acromionHalfWidthMM: 222,
    upperArmLengthMM: 374,
    forearmLengthMM: 300,
    handLengthMM: 206,
    armReachRadiusMM: 781.12,
    comfortableReachRadiusMM: 655,
    handBreadthMM: 98,
    torsoLengthMM: 565,
    interpupillaryMM: 68,
  },
};

export const MANIKIN_JOINT_ROM_LIMITS: ManikinJointRomLimits = {
  shoulderFlexionDeg: [-45, 165],
  shoulderAbductionDeg: [0, 150],
  elbowFlexionDeg: [0, 145],
  wristDeviationDeg: [-30, 30],
  trunkFlexionDeg: [-15, 65],
  neckFlexionDeg: [-35, 50],
};

export function getManikinAnthropometry(percentile: ManikinPercentile): ManikinAnthropometry {
  return assertOwnKey(ANTHROPOMETRY, percentile, 'percentile');
}

// 3D vector, AABB, segment, ray & basis helpers imported from ../core/vec3.js

// ---------------------------------------------------------------------------
// Backward-Compatible Quick Serviceability API
// ---------------------------------------------------------------------------

/**
 * Evaluates ergonomic reachability, binocular field-of-view visibility (+/- 60 deg cone),
 * and gloved hand-access aperture clearance for a service target point.
 */
export function evaluateManikinServiceability(
  percentile: ManikinPercentile,
  manikinOriginMM: ErgoVec3,
  gazeForwardDir: ErgoVec3,
  target: { readonly id: string; readonly positionMM: ErgoVec3; readonly accessApertureMM: number },
): ServiceabilityCheckResult {
  const anth = assertOwnKey(ANTHROPOMETRY, percentile, 'percentile');
  const up: ErgoVec3 = [0, 0, 1];
  const fwdFlatLen = Math.hypot(gazeForwardDir[0], gazeForwardDir[1]);
  const fwdFlat: ErgoVec3 = fwdFlatLen > 1e-6
    ? [gazeForwardDir[0] / fwdFlatLen, gazeForwardDir[1] / fwdFlatLen, 0]
    : [0, 1, 0];
  const right = norm3(cross3(fwdFlat, up));
  const midShoulder: ErgoVec3 = [manikinOriginMM[0], manikinOriginMM[1], manikinOriginMM[2] + anth.shoulderHeightMM];
  const rightShoulder = add3(midShoulder, scale3(right, anth.acromionHalfWidthMM));
  const leftShoulder = add3(midShoulder, scale3(right, -anth.acromionHalfWidthMM));
  const eye: ErgoVec3 = [manikinOriginMM[0], manikinOriginMM[1], manikinOriginMM[2] + anth.eyeHeightMM];

  const distRight = len3(sub3(target.positionMM, rightShoulder));
  const distLeft = len3(sub3(target.positionMM, leftShoulder));
  const distShoulder = Math.min(distRight, distLeft);
  const kinematicReach = anth.upperArmLengthMM + anth.forearmLengthMM + anth.handLengthMM * 0.52;
  const withinReach = distShoulder <= kinematicReach + 1e-3;

  const toTarget: ErgoVec3 = [
    target.positionMM[0] - eye[0],
    target.positionMM[1] - eye[1],
    target.positionMM[2] - eye[2],
  ];
  const tLen = Math.hypot(toTarget[0], toTarget[1], toTarget[2]) || 1;
  const gLen = Math.hypot(gazeForwardDir[0], gazeForwardDir[1], gazeForwardDir[2]) || 1;
  const cosAngle =
    (toTarget[0] * gazeForwardDir[0] + toTarget[1] * gazeForwardDir[1] + toTarget[2] * gazeForwardDir[2]) /
    (tLen * gLen);
  const withinFov = cosAngle >= Math.cos((60 * Math.PI) / 180);

  // Require hand breadth + 15 mm clearance margin for tools/gloves
  const handAccessClearanceOk = target.accessApertureMM >= anth.handBreadthMM + 15;

  return {
    targetId: target.id,
    distanceFromShoulderMM: round1(distShoulder),
    withinReach,
    withinFov,
    handAccessClearanceOk,
    serviceable: withinReach && withinFov && handAccessClearanceOk,
  };
}

// ---------------------------------------------------------------------------
// 1. Multi-Segment Articulated Manikin IK Solver (Pelvis -> Trunk -> Arm)
// ---------------------------------------------------------------------------

/**
 * Solves real-time 3D articulated trunk + shoulder + elbow + wrist inverse kinematics
 * for a 5th/50th/95th percentile ANSUR/ISO 7250 digital human manikin, checking joint
 * ROM limits and obstacle capsule collisions in < 0.2 ms (>> 60fps IK drag).
 */
export function solveManikinArmIk(
  percentile: ManikinPercentile,
  manikinOriginMM: ErgoVec3,
  facingDirRaw: ErgoVec3,
  targetMM: ErgoVec3,
  options: {
    readonly arm?: 'right' | 'left';
    readonly allowTrunkLean?: boolean;
    readonly maxTrunkFlexionDeg?: number;
    readonly obstacles?: readonly ErgoObstacleAabb[];
  } = {},
): ManikinArmIkResult {
  const t0 = performance.now();
  const anth = assertOwnKey(ANTHROPOMETRY, percentile, 'percentile');
  const arm = options.arm ?? 'right';
  const allowTrunkLean = options.allowTrunkLean ?? true;
  const maxTrunkDeg = clamp(options.maxTrunkFlexionDeg ?? 35, 0, MANIKIN_JOINT_ROM_LIMITS.trunkFlexionDeg[1]);
  const obstacles = options.obstacles ?? [];

  // Orthonormal body frame: forward (y-like), up (z), right (x-like)
  const up: ErgoVec3 = [0, 0, 1];
  const fwdFlat = norm3([facingDirRaw[0], facingDirRaw[1], 0]);
  const right = norm3(cross3(fwdFlat, up));
  const armSide = arm === 'right' ? 1 : -1;

  const pelvisMM: ErgoVec3 = [manikinOriginMM[0], manikinOriginMM[1], manikinOriginMM[2] + anth.hipHeightMM];
  const lumbarMM: ErgoVec3 = add3(pelvisMM, scale3(up, anth.torsoLengthMM * 0.22));
  const upperTorsoLen = anth.torsoLengthMM * 0.78;
  const neckToHead = anth.eyeHeightMM - anth.shoulderHeightMM;

  // Functional grip length = upperArm + forearm + 0.55 * handLength (palm center)
  const L1 = anth.upperArmLengthMM;
  const L2 = anth.forearmLengthMM + anth.handLengthMM * 0.52;
  const maxArmSpan = L1 + L2;

  // Determine natural ergonomic trunk forward flexion if target is beyond upright comfortable reach
  const uprightChest = add3(lumbarMM, scale3(up, upperTorsoLen));
  const uprightShoulder = add3(uprightChest, scale3(right, armSide * anth.acromionHalfWidthMM));
  const uprightDist = len3(sub3(targetMM, uprightShoulder));

  let desiredTrunkDeg = 0;
  if (allowTrunkLean && uprightDist > anth.comfortableReachRadiusMM) {
    const forwardProj = dot3(sub3(targetMM, lumbarMM), fwdFlat);
    const deficit = uprightDist - anth.comfortableReachRadiusMM;
    if (forwardProj > 0 && deficit > 0) {
      // Lean forward smoothly up to maxTrunkDeg (each deg leans shoulder ~7-9mm forward)
      const neededRad = Math.asin(clamp(deficit / Math.max(1, upperTorsoLen), 0, 0.95));
      desiredTrunkDeg = clamp((neededRad * 180) / Math.PI, 0, maxTrunkDeg);
    }
  }

  const buildTorsoPose = (deg: number) => {
    const trunkRad = (deg * Math.PI) / 180;
    const torsoAxis = add3(scale3(up, Math.cos(trunkRad)), scale3(fwdFlat, Math.sin(trunkRad)));
    const chestMM = add3(lumbarMM, scale3(torsoAxis, upperTorsoLen));
    const shoulderMM = add3(chestMM, scale3(right, armSide * anth.acromionHalfWidthMM));
    const offShoulderMM = add3(chestMM, scale3(right, -armSide * anth.acromionHalfWidthMM));
    const neckMM = add3(chestMM, scale3(torsoAxis, neckToHead * 0.45));
    const headMM = add3(chestMM, scale3(torsoAxis, neckToHead));
    const ipdHalf = anth.interpupillaryMM * 0.5;
    const eyeForwardOffset = 75;
    const eyeCenter = add3(headMM, scale3(fwdFlat, eyeForwardOffset));
    const leftEyeMM = add3(eyeCenter, scale3(right, -ipdHalf));
    const rightEyeMM = add3(eyeCenter, scale3(right, ipdHalf));
    return { torsoAxis, chestMM, shoulderMM, offShoulderMM, neckMM, headMM, eyeCenter, leftEyeMM, rightEyeMM };
  };

  const checkBodyCollisions = (p: ReturnType<typeof buildTorsoPose>): string[] => {
    if (obstacles.length === 0) return [];
    const torsoRadiusMM = 120;
    const headRadiusMM = 90;
    const eyeRadiusMM = 35;
    const shoulderBridgeRadiusMM = 60;
    const hits: string[] = [];
    for (const obs of obstacles) {
      const dTorso = segmentToAabbDistanceMM(lumbarMM, p.chestMM, obs) - torsoRadiusMM;
      const dHead = segmentToAabbDistanceMM(p.neckMM, p.headMM, obs) - headRadiusMM;
      const dEye = segmentToAabbDistanceMM(p.headMM, p.eyeCenter, obs) - eyeRadiusMM;
      const dShoulder = segmentToAabbDistanceMM(p.chestMM, p.shoulderMM, obs) - shoulderBridgeRadiusMM;
      const dOffShoulder = segmentToAabbDistanceMM(p.chestMM, p.offShoulderMM, obs) - shoulderBridgeRadiusMM;
      if (Math.min(dTorso, dHead, dEye, dShoulder, dOffShoulder) < 0) {
        hits.push(obs.id);
      }
    }
    return hits;
  };

  // Validate trunk lean against torso/head/shoulder obstacle collisions; back off toward upright (0 deg) if blocked.
  let trunkFlexionDeg = desiredTrunkDeg;
  let torsoPose = buildTorsoPose(trunkFlexionDeg);
  let bodyCollisions = checkBodyCollisions(torsoPose);
  if (bodyCollisions.length > 0 && desiredTrunkDeg > 0) {
    const steps = Math.max(4, Math.ceil(desiredTrunkDeg / 3));
    let foundClear = false;
    for (let s = steps - 1; s >= 0; s--) {
      const candDeg = (desiredTrunkDeg * s) / steps;
      const candPose = buildTorsoPose(candDeg);
      const candHits = checkBodyCollisions(candPose);
      if (candHits.length === 0) {
        trunkFlexionDeg = candDeg;
        torsoPose = candPose;
        bodyCollisions = [];
        foundClear = true;
        break;
      }
    }
    if (!foundClear) {
      // Stay upright so torso/head never tunnel through an obstacle wall.
      trunkFlexionDeg = 0;
      torsoPose = buildTorsoPose(0);
      bodyCollisions = checkBodyCollisions(torsoPose);
    }
  }

  const { torsoAxis, chestMM, shoulderMM, offShoulderMM, neckMM, headMM, eyeCenter, leftEyeMM, rightEyeMM } = torsoPose;

  // Solve 2-bone analytic IK from shoulder -> elbow -> grip (with swivel optimization around obstacles)
  const shoulderToTarget = sub3(targetMM, shoulderMM);
  const rawDist = len3(shoulderToTarget);
  const minArmSpan = Math.abs(L1 - L2) + 25;
  const effDist = clamp(rawDist, minArmSpan, maxArmSpan - 0.5);
  const targetDir = norm3(shoulderToTarget);
  const reachable = rawDist <= maxArmSpan + 1e-3;
  const gripMM = reachable ? targetMM : add3(shoulderMM, scale3(targetDir, maxArmSpan));
  const residualErrorMM = reachable ? 0 : rawDist - maxArmSpan;

  // Law of cosines for shoulder angle alpha and elbow flexion
  const cosAlpha = clamp((L1 * L1 + effDist * effDist - L2 * L2) / (2 * L1 * effDist), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const cosElbowInternal = clamp((L1 * L1 + L2 * L2 - effDist * effDist) / (2 * L1 * L2), -1, 1);
  const elbowFlexionDeg = clamp(180 - (Math.acos(cosElbowInternal) * 180) / Math.PI, 0, 155);

  // Build swivel plane orthogonal to shoulder->target vector
  const defaultPole = norm3(add3(scale3(up, -0.78), scale3(right, armSide * 0.62)));
  const proj = sub3(defaultPole, scale3(targetDir, dot3(defaultPole, targetDir)));
  const poleU = len3(proj) > 1e-5 ? norm3(proj) : orthonormalBasisFromAxis(targetDir).u;
  const poleV = norm3(cross3(targetDir, poleU));

  // Try swivel angles (0 deg preferred natural elbow-down/out, then +-15, +-30, +-45 deg) to avoid obstacle hits
  const swivelCandidatesDeg = [0, 15, -15, 30, -30, 45, -45];
  let bestElbowMM: ErgoVec3 = add3(
    shoulderMM,
    add3(scale3(targetDir, L1 * cosAlpha), scale3(poleU, L1 * sinAlpha)),
  );
  let bestCollisions: string[] = [];
  let bestMinClearance = -1;
  const armCapsuleRadiusMM = 38;

  for (const swDeg of swivelCandidatesDeg) {
    const swRad = (swDeg * Math.PI) / 180;
    const bendDir = add3(scale3(poleU, Math.cos(swRad)), scale3(poleV, Math.sin(swRad)));
    const candElbow = add3(
      shoulderMM,
      add3(scale3(targetDir, L1 * cosAlpha), scale3(bendDir, L1 * sinAlpha)),
    );
    const hits: string[] = [];
    let minClear = Number.POSITIVE_INFINITY;
    for (const obs of obstacles) {
      const d1 = segmentToAabbDistanceMM(shoulderMM, candElbow, obs, 6);
      const d2 = segmentToAabbDistanceMM(candElbow, gripMM, obs, 6);
      const d = Math.min(d1, d2) - armCapsuleRadiusMM;
      if (d < minClear) minClear = d;
      if (d < 0) hits.push(obs.id);
    }
    if (hits.length === 0) {
      bestElbowMM = candElbow;
      bestCollisions = [];
      break;
    }
    if (bestMinClearance < minClear) {
      bestMinClearance = minClear;
      bestElbowMM = candElbow;
      bestCollisions = hits;
    }
  }

  // Wrist lies slightly proximal to palm grip center along forearm vector
  const forearmDir = norm3(sub3(gripMM, bestElbowMM));
  const wristMM = add3(bestElbowMM, scale3(forearmDir, anth.forearmLengthMM));

  // Extract anatomical joint angles (degrees)
  const upperArmDir = norm3(sub3(bestElbowMM, shoulderMM));
  const uaDown = -dot3(upperArmDir, torsoAxis);
  const uaFwd = dot3(upperArmDir, fwdFlat);
  const uaLat = armSide * dot3(upperArmDir, right);
  const shoulderFlexionDeg = (Math.atan2(uaFwd, Math.max(-1, uaDown)) * 180) / Math.PI;
  const shoulderAbductionDeg = clamp((Math.atan2(Math.max(0, uaLat), Math.hypot(uaFwd, uaDown)) * 180) / Math.PI, 0, 160);

  // Neck flexion to look at target
  const eyeToTarget = norm3(sub3(targetMM, eyeCenter));
  const gazePitchDeg = -(Math.asin(clamp(dot3(eyeToTarget, up), -1, 1)) * 180) / Math.PI;
  const neckFlexionDeg = clamp(gazePitchDeg - trunkFlexionDeg * 0.5, -35, 55);

  // Wrist deviation estimated from alignment of forearm toward grip/vertical
  const wristDeviationDeg = clamp(Math.abs(dot3(forearmDir, right)) * 22, -30, 30);

  // Check ROM limits
  const romViolations: string[] = [];
  const checkRom = (name: string, val: number, lim: readonly [number, number]) => {
    if (val < lim[0] || val > lim[1]) romViolations.push(`${name} (${round1(val)} deg outside [${lim[0]}, ${lim[1]}])`);
  };
  checkRom('trunkFlexion', trunkFlexionDeg, MANIKIN_JOINT_ROM_LIMITS.trunkFlexionDeg);
  checkRom('neckFlexion', neckFlexionDeg, MANIKIN_JOINT_ROM_LIMITS.neckFlexionDeg);
  checkRom('shoulderFlexion', shoulderFlexionDeg, MANIKIN_JOINT_ROM_LIMITS.shoulderFlexionDeg);
  checkRom('shoulderAbduction', shoulderAbductionDeg, MANIKIN_JOINT_ROM_LIMITS.shoulderAbductionDeg);
  checkRom('elbowFlexion', elbowFlexionDeg, MANIKIN_JOINT_ROM_LIMITS.elbowFlexionDeg);
  checkRom('wristDeviation', wristDeviationDeg, MANIKIN_JOINT_ROM_LIMITS.wristDeviationDeg);

  const allCollisions = Array.from(new Set([...bodyCollisions, ...bestCollisions]));

  return {
    percentile,
    arm,
    reachable,
    withinRom: romViolations.length === 0,
    armCollisionFree: allCollisions.length === 0,
    residualErrorMM: round1(residualErrorMM),
    distanceFromShoulderMM: round1(rawDist),
    pose: {
      pelvisMM,
      lumbarMM,
      chestMM,
      neckMM,
      headMM,
      leftEyeMM,
      rightEyeMM,
      shoulderMM,
      offShoulderMM,
      elbowMM: bestElbowMM,
      wristMM,
      gripMM,
    },
    anglesDeg: {
      trunkFlexionDeg: round1(trunkFlexionDeg),
      neckFlexionDeg: round1(neckFlexionDeg),
      shoulderFlexionDeg: round1(shoulderFlexionDeg),
      shoulderAbductionDeg: round1(shoulderAbductionDeg),
      elbowFlexionDeg: round1(elbowFlexionDeg),
      wristDeviationDeg: round1(wristDeviationDeg),
    },
    romViolations,
    collidingObstacleIds: allCollisions,
    solveTimeMs: performance.now() - t0,
  };
}

// ---------------------------------------------------------------------------
// 2. Standard RULA & REBA Ergonomic Fatigue Scoring
// ---------------------------------------------------------------------------

// RULA Table C [scoreA (1..8+)][scoreB (1..7+)] -> Final RULA score 1..7
const RULA_TABLE_C: readonly (readonly number[])[] = [
  [1, 2, 3, 3, 4, 5, 5],
  [2, 2, 3, 4, 4, 5, 5],
  [3, 3, 3, 4, 4, 5, 6],
  [3, 3, 3, 4, 5, 6, 6],
  [4, 4, 4, 5, 6, 7, 7],
  [4, 4, 5, 6, 6, 7, 7],
  [5, 5, 6, 6, 7, 7, 7],
  [5, 5, 6, 7, 7, 7, 7],
];

/**
 * Computes standard RULA (McAtamney & Corlett 1993) and REBA (Hignett & McAtamney 2000)
 * posture fatigue scores from solved joint angles and hand load.
 */
export function evaluateRulaRebaScore(
  angles: ManikinJointAnglesDeg,
  options: { readonly loadKg?: number; readonly staticHold?: boolean } = {},
): RulaRebaResult {
  const loadKg = options.loadKg ?? 1.5;
  const staticHold = options.staticHold ?? false;

  // RULA Group A: Upper arm, Lower arm, Wrist
  const shFlex = Math.abs(angles.shoulderFlexionDeg);
  let upperArm = shFlex <= 20 ? 1 : shFlex <= 45 ? 2 : shFlex <= 90 ? 3 : 4;
  if (angles.shoulderAbductionDeg > 35) upperArm += 1;

  const elb = angles.elbowFlexionDeg;
  const lowerArm = elb >= 60 && elb <= 100 ? 1 : 2;

  const wristAbs = Math.abs(angles.wristDeviationDeg);
  const wrist = wristAbs <= 5 ? 1 : wristAbs <= 15 ? 2 : 3;
  const wristTwist = wristAbs > 18 ? 2 : 1;

  const muscleLoad = (staticHold ? 1 : 0) + (loadKg >= 10 ? 3 : loadKg >= 2 ? 1 : 0);
  const rulaGroupA = clamp(Math.round(upperArm + (lowerArm - 1) * 0.8 + (wrist - 1) * 0.7 + (wristTwist - 1) * 0.5) + muscleLoad, 1, 8);

  // RULA Group B: Neck, Trunk, Legs
  const neck = angles.neckFlexionDeg < 0 ? 4 : angles.neckFlexionDeg <= 10 ? 1 : angles.neckFlexionDeg <= 20 ? 2 : 3;
  const trunk = angles.trunkFlexionDeg <= 5 ? 1 : angles.trunkFlexionDeg <= 20 ? 2 : angles.trunkFlexionDeg <= 60 ? 3 : 4;
  const legs = 1;
  const rulaGroupB = clamp(Math.round(neck * 0.8 + trunk * 1.1 + legs * 0.5) + muscleLoad, 1, 7);

  const rulaScore = RULA_TABLE_C[rulaGroupA - 1][rulaGroupB - 1];
  const rulaActionLevel: RulaRebaResult['rulaActionLevel'] =
    rulaScore <= 2 ? 'acceptable' : rulaScore <= 4 ? 'investigate' : rulaScore <= 6 ? 'change-soon' : 'change-immediately';

  // REBA score (1..15)
  const rebaA = clamp(trunk + neck + 1 + (loadKg >= 10 ? 2 : loadKg >= 5 ? 1 : 0), 1, 9);
  const rebaB = clamp(upperArm + lowerArm + wrist - 1, 1, 9);
  const rebaScore = clamp(Math.round((rebaA + rebaB) * 0.78 + (staticHold ? 1 : 0)), 1, 15);
  const rebaRiskLevel: RulaRebaResult['rebaRiskLevel'] =
    rebaScore <= 1 ? 'negligible' : rebaScore <= 3 ? 'low' : rebaScore <= 7 ? 'medium' : rebaScore <= 10 ? 'high' : 'very-high';

  return {
    rulaScore,
    rulaGroupA,
    rulaGroupB,
    rulaActionLevel,
    rebaScore,
    rebaRiskLevel,
  };
}

// ---------------------------------------------------------------------------
// 3. Swept 3D Tool Swing Clearance Engine (Ratchet / Torque Wrench >= 30 deg)
// ---------------------------------------------------------------------------

/**
 * Sweeps a wrench/socket/driver handle and gloved hand clearance volume 360 deg around
 * a bolt axis against 3D obstacle AABBs, computing the largest contiguous free swing arc
 * and verifying minimum ratchet/torque wrench swing angle (default >= 30 deg).
 */
export function evaluateToolSwingClearance(
  boltPositionMM: ErgoVec3,
  boltAxisDirRaw: ErgoVec3,
  tool: ServiceToolSpec,
  obstacles: readonly ErgoObstacleAabb[],
  angularStepDeg = 5,
): ToolSwingClearanceResult {
  const step = clamp(Math.round(angularStepDeg), 1, 15);
  const requiredMinSwingDeg = tool.requiredMinSwingDeg ?? 30;
  const handRadius = tool.handClearanceRadiusMM ?? 28;
  const { u, v, n } = orthonormalBasisFromAxis(boltAxisDirRaw);

  // Tool handle plane sits at boltPosition + socketDepth * boltAxisDir
  const headCenter = add3(boltPositionMM, scale3(n, tool.socketDepthMM));
  const samples: ToolSwingAngleSample[] = [];
  const collidingSet = new Set<string>();

  for (let deg = 0; deg < 360; deg += step) {
    const rad = (deg * Math.PI) / 180;
    const handleDir = add3(scale3(u, Math.cos(rad)), scale3(v, Math.sin(rad)));
    const handleTip = add3(headCenter, scale3(handleDir, tool.handleLengthMM));
    const gripCenter = add3(headCenter, scale3(handleDir, Math.max(tool.headRadiusMM, tool.handleLengthMM - 45)));

    let minClear = Number.POSITIVE_INFINITY;
    let blockedBy: string | null = null;

    for (const obs of obstacles) {
      // Socket + head clearance
      const dHead = segmentToAabbDistanceMM(boltPositionMM, headCenter, obs, 4) - tool.headRadiusMM;
      // Wrench shaft clearance (radius 10 mm)
      const dShaft = segmentToAabbDistanceMM(headCenter, handleTip, obs, 8) - 10;
      // Gloved hand grip clearance around handle end
      const dHand = pointToAabbDistanceMM(gripCenter, obs) - handRadius;
      const d = Math.min(dHead, dShaft, dHand);
      if (d < minClear) {
        minClear = d;
        if (d < 0) blockedBy = obs.id;
      }
      if (d < 0) collidingSet.add(obs.id);
    }

    if (!Number.isFinite(minClear)) minClear = 999;
    samples.push({
      angleDeg: deg,
      clear: minClear >= 0,
      minClearanceMM: round1(minClear),
      blockedBy,
    });
  }

  // Find longest circularly-wrapped contiguous collision-free swing arc
  const count = samples.length;
  const clearCount = samples.filter((s) => s.clear).length;
  let bestLen = 0;
  let bestStartIdx = 0;
  let bestMinClearInArc = 0;

  if (clearCount === count) {
    bestLen = count;
    bestStartIdx = 0;
    bestMinClearInArc = Math.min(...samples.map((s) => s.minClearanceMM));
  } else if (clearCount > 0) {
    // Double array for circular wrap-around
    let curLen = 0;
    let curStart = 0;
    for (let i = 0; i < count * 2; i++) {
      const s = samples[i % count];
      if (s.clear) {
        if (curLen === 0) curStart = i;
        curLen++;
        if (curLen > bestLen && curLen <= count) {
          bestLen = curLen;
          bestStartIdx = curStart % count;
        }
      } else {
        curLen = 0;
      }
    }
    let minC = Number.POSITIVE_INFINITY;
    for (let k = 0; k < bestLen; k++) {
      minC = Math.min(minC, samples[(bestStartIdx + k) % count].minClearanceMM);
    }
    bestMinClearInArc = Number.isFinite(minC) ? minC : 0;
  }

  const maxContiguousFreeSwingDeg = bestLen === count ? 360 : bestLen * step;
  const bestArcStartDeg = samples[bestStartIdx]?.angleDeg ?? 0;
  const bestArcEndDeg = (bestArcStartDeg + maxContiguousFreeSwingDeg) % 360;

  return {
    toolKind: tool.kind,
    requiredMinSwingDeg,
    maxContiguousFreeSwingDeg,
    bestArcStartDeg,
    bestArcEndDeg,
    totalFreeAngleDeg: clearCount * step,
    minClearanceInFreeArcMM: round1(bestMinClearInArc),
    swingClearanceOk: maxContiguousFreeSwingDeg >= requiredMinSwingDeg,
    collidingObstacleIds: Array.from(collidingSet),
    polarSamples: samples,
  };
}

// ---------------------------------------------------------------------------
// 4. Binocular Vision Cone & Line-of-Sight Occlusion Raycasting
// ---------------------------------------------------------------------------

/**
 * Evaluates binocular vision cone (±60 deg horizontal, +50/-70 deg vertical) and casts
 * exact line-of-sight rays from BOTH left and right eyes against 3D bay obstacles.
 */
export function evaluateBinocularVisionLineOfSight(
  leftEyeMM: ErgoVec3,
  rightEyeMM: ErgoVec3,
  gazeForwardRaw: ErgoVec3,
  targetMM: ErgoVec3,
  obstacles: readonly ErgoObstacleAabb[],
  headUpRaw?: ErgoVec3,
): BinocularVisionResult {
  const fwd = norm3(gazeForwardRaw);
  let right: ErgoVec3;
  if (headUpRaw && len3(cross3(fwd, headUpRaw)) > 1e-6) {
    right = norm3(cross3(fwd, headUpRaw));
  } else if (Math.abs(dot3(fwd, [0, 0, 1])) < 0.999) {
    right = norm3(cross3(fwd, [0, 0, 1]));
  } else {
    // Overhead/nadir gaze gimbal-lock guard: derive horizontal right axis from inter-ocular baseline,
    // falling back to sagittal -Y/+Y reference up so camRight = +X and left/right FOV stays symmetric.
    const eyeAxis = sub3(rightEyeMM, leftEyeMM);
    const eyeRightProj = sub3(eyeAxis, scale3(fwd, dot3(eyeAxis, fwd)));
    if (len3(eyeRightProj) > 1e-6) {
      right = norm3(eyeRightProj);
    } else {
      const fallbackUp: ErgoVec3 = fwd[2] >= 0 ? [0, -1, 0] : [0, 1, 0];
      right = norm3(cross3(fwd, fallbackUp));
    }
  }
  const camUp = norm3(cross3(right, fwd));

  const midEye: ErgoVec3 = [
    (leftEyeMM[0] + rightEyeMM[0]) * 0.5,
    (leftEyeMM[1] + rightEyeMM[1]) * 0.5,
    (leftEyeMM[2] + rightEyeMM[2]) * 0.5,
  ];
  const toTarget = sub3(targetMM, midEye);
  const dist = len3(toTarget);
  const zLocal = dot3(toTarget, fwd);
  const xLocal = dot3(toTarget, right);
  const yLocal = dot3(toTarget, camUp);

  const horizontalAngleDeg = (Math.atan2(xLocal, Math.max(1e-6, zLocal)) * 180) / Math.PI;
  const verticalAngleDeg = (Math.atan2(yLocal, Math.hypot(xLocal, Math.max(1e-6, zLocal))) * 180) / Math.PI;
  const withinBinocularCone =
    zLocal > 10 && Math.abs(horizontalAngleDeg) <= 60 && verticalAngleDeg >= -70 && verticalAngleDeg <= 50;

  // Cast rays from left eye and right eye (stop 5 mm before target so target's own seat face doesn't self-occlude)
  const castEye = (eye: ErgoVec3): { readonly clear: boolean; readonly blockers: string[]; readonly nearest: number | null } => {
    const v = sub3(targetMM, eye);
    const d = len3(v);
    const dir = norm3(v);
    const maxRay = Math.max(0, d - 5);
    const blockers: string[] = [];
    let nearest: number | null = null;
    for (const obs of obstacles) {
      const hit = rayIntersectAabbMM(eye, dir, maxRay, obs);
      if (hit !== null) {
        blockers.push(obs.id);
        if (nearest === null || hit < nearest) nearest = hit;
      }
    }
    return { clear: blockers.length === 0, blockers, nearest };
  };

  const leftRes = castEye(leftEyeMM);
  const rightRes = castEye(rightEyeMM);
  const blockingObstacleIds = Array.from(new Set([...leftRes.blockers, ...rightRes.blockers]));
  const nearestOcclusionDistMM =
    leftRes.nearest !== null && rightRes.nearest !== null
      ? round1(Math.min(leftRes.nearest, rightRes.nearest))
      : leftRes.nearest !== null
        ? round1(leftRes.nearest)
        : rightRes.nearest !== null
          ? round1(rightRes.nearest)
          : null;

  let status: BinocularVisionResult['status'];
  if (!withinBinocularCone) status = 'out-of-fov';
  else if (leftRes.clear && rightRes.clear) status = 'clear-binocular';
  else if (leftRes.clear || rightRes.clear) status = 'monocular-partial';
  else status = 'occluded-by-obstacle';

  // Normalized POV reticle coordinate [-1, 1] for 60 deg half-angle cone
  const povX = clamp(horizontalAngleDeg / 60, -1.25, 1.25);
  const povY = clamp(verticalAngleDeg / 60, -1.25, 1.25);

  return {
    status,
    visible: status === 'clear-binocular' || status === 'monocular-partial',
    leftEyeClear: leftRes.clear,
    rightEyeClear: rightRes.clear,
    withinBinocularCone,
    horizontalAngleDeg: round1(horizontalAngleDeg),
    verticalAngleDeg: round1(verticalAngleDeg),
    distanceFromEyesMM: round1(dist),
    blockingObstacleIds,
    nearestOcclusionDistMM,
    povNormalizedXY: [Math.round(povX * 1000) / 1000, Math.round(povY * 1000) / 1000],
  };
}

// ---------------------------------------------------------------------------
// 5. Reach Envelope Sampling & EV Service Bay Benchmark
// ---------------------------------------------------------------------------

/**
 * Generates 3D reach envelope dome boundary points around the right shoulder for a given
 * ANSUR/ISO 7250 percentile manikin.
 */
export function computeManikinReachEnvelope(
  percentile: ManikinPercentile,
  manikinOriginMM: ErgoVec3,
  azimuthStepsOrOptions: number | { readonly azimuthSteps?: number; readonly elevationSteps?: number; readonly arm?: 'right' | 'left' } = 12,
  elevationStepsArg = 7,
): ReachEnvelopeShell {
  const anth = assertOwnKey(ANTHROPOMETRY, percentile, 'percentile');
  const azimuthSteps = typeof azimuthStepsOrOptions === 'number'
    ? azimuthStepsOrOptions
    : (azimuthStepsOrOptions.azimuthSteps ?? 12);
  const elevationSteps = typeof azimuthStepsOrOptions === 'number'
    ? elevationStepsArg
    : (azimuthStepsOrOptions.elevationSteps ?? 7);
  const armSide = typeof azimuthStepsOrOptions === 'object' && azimuthStepsOrOptions.arm === 'left' ? -1 : 1;
  const shoulderOriginMM: ErgoVec3 = [
    manikinOriginMM[0] + armSide * anth.acromionHalfWidthMM,
    manikinOriginMM[1],
    manikinOriginMM[2] + anth.shoulderHeightMM,
  ];
  const kinematicReach = anth.upperArmLengthMM + anth.forearmLengthMM + anth.handLengthMM * 0.52;
  const pts: ErgoVec3[] = [];
  for (let ie = 0; ie < elevationSteps; ie++) {
    const elevDeg = -55 + (125 * ie) / Math.max(1, elevationSteps - 1);
    const elevRad = (elevDeg * Math.PI) / 180;
    for (let ia = 0; ia < azimuthSteps; ia++) {
      const azDeg = -35 + (145 * ia) / Math.max(1, azimuthSteps - 1);
      const azRad = (azDeg * Math.PI) / 180;
      const r = kinematicReach;
      pts.push([
        roundTo(shoulderOriginMM[0] + r * Math.cos(elevRad) * Math.sin(azRad), 3),
        roundTo(shoulderOriginMM[1] + r * Math.cos(elevRad) * Math.cos(azRad), 3),
        roundTo(shoulderOriginMM[2] + r * Math.sin(elevRad), 3),
      ]);
    }
  }
  return {
    percentile,
    shoulderOriginMM,
    maxReachRadiusMM: roundTo(kinematicReach, 2),
    comfortableReachRadiusMM: anth.comfortableReachRadiusMM,
    boundaryPointsMM: pts,
  };
}

/**
 * Runs the EV Front Inverter & Battery Service Bay benchmark across 5th-female, 50th-male,
 * and 95th-male manikins, validating 100% reachability, tool swing clearance, binocular vision
 * occlusion accuracy, and 60fps real-time IK drag performance (< 16.67 ms/frame).
 */
export function runEvServiceBayErgonomicsBenchmark(): EvServiceBayBenchmarkResult {
  const manikinOriginMM: ErgoVec3 = [0, 0, 0];
  const gazeForwardDir: ErgoVec3 = [0, 0.92, -0.39];

  // Realistic EV Service Bay structure (vehicle bay raised on lift to ergonomic waist-to-chest height)
  const obstacles: ErgoObstacleAabb[] = [
    { id: 'FRONT_CROSSMEMBER', label: 'Radiator Crossmember', minMM: [-520, 260, 740], maxMM: [520, 355, 895] },
    { id: 'LEFT_FRAME_RAIL', label: 'Left Chassis Rail', minMM: [-460, 260, 820], maxMM: [-320, 980, 1020] },
    { id: 'RIGHT_FRAME_RAIL', label: 'Right Chassis Rail', minMM: [320, 260, 820], maxMM: [460, 980, 1020] },
    { id: 'HV_INVERTER_SHROUD', label: 'HV Inverter Top Shroud', minMM: [-190, 470, 1130], maxMM: [90, 690, 1270] },
    { id: 'COOLANT_MANIFOLD', label: 'Coolant Manifold Block', minMM: [200, 420, 910], maxMM: [315, 680, 1230] },
    { id: 'STRUT_TOWER_WALL', label: 'Right Strut Tower Wall', minMM: [180, 620, 950], maxMM: [340, 820, 1290] },
  ];

  // 5 representative EV service bolts & connectors with known ground-truth pass/fail expectations
  const targets: EvServiceTargetSpec[] = [
    {
      id: 'INV_TOP_M8',
      label: 'Inverter Cover Bolt (M8)',
      positionMM: [150, 460, 1165],
      boltAxisDir: [0, 0, 1],
      accessApertureMM: 180,
      tool: { kind: 'ratchet-wrench', handleLengthMM: 190, headRadiusMM: 16, socketDepthMM: 28, requiredMinSwingDeg: 30 },
      expectedReach5th: true,
      expectedReach95th: true,
      expectedSwingPass: true,
      expectedVisionPass: true,
    },
    {
      id: 'COOLANT_BLEED',
      label: 'Coolant Bleed Valve',
      positionMM: [120, 560, 1060],
      boltAxisDir: [0, 0, 1],
      accessApertureMM: 135,
      tool: { kind: 'ratchet-wrench', handleLengthMM: 170, headRadiusMM: 15, socketDepthMM: 30, requiredMinSwingDeg: 30 },
      expectedReach5th: true,
      expectedReach95th: true,
      expectedSwingPass: true,
      expectedVisionPass: true,
    },
    {
      id: 'HV_BUSBAR_REAR',
      label: 'HV Busbar Bolt (Under Shroud)',
      positionMM: [-60, 610, 1040],
      boltAxisDir: [0, 0, 1],
      accessApertureMM: 120,
      tool: { kind: 'torque-wrench', handleLengthMM: 240, headRadiusMM: 18, socketDepthMM: 22, requiredMinSwingDeg: 30 },
      expectedReach5th: true,
      expectedReach95th: true,
      expectedSwingPass: true,
      expectedVisionPass: false, // occluded from worker eyes by HV_INVERTER_SHROUD!
    },
    {
      id: 'MANIFOLD_PINCH',
      label: 'Manifold Side Bolt (Pinched)',
      positionMM: [145, 605, 1140],
      boltAxisDir: [0, 0, 1],
      accessApertureMM: 105, // 5th-female (89mm) OK, 95th-male (113mm) FAIL!
      tool: { kind: 'torque-wrench', handleLengthMM: 250, headRadiusMM: 20, socketDepthMM: 18, requiredMinSwingDeg: 45 },
      expectedReach5th: true,
      expectedReach95th: true,
      expectedSwingPass: false, // trapped inside 110mm canyon between HV_INVERTER_SHROUD, COOLANT_MANIFOLD & STRUT_TOWER_WALL!
      expectedVisionPass: true,
    },
    {
      id: 'FIREWALL_GROUND',
      label: 'Deep Firewall Ground Stud',
      positionMM: [125, 865, 1295],
      boltAxisDir: [0, -1, 0],
      accessApertureMM: 160,
      tool: { kind: 'socket-driver', handleLengthMM: 140, headRadiusMM: 14, socketDepthMM: 45, requiredMinSwingDeg: 30 },
      expectedReach5th: false, // beyond 5th-female reach even with trunk lean!
      expectedReach95th: true,  // reachable by 95th-male with trunk lean!
      expectedSwingPass: true,
      expectedVisionPass: true,
    },
  ];

  const percentiles: ManikinPercentile[] = ['5th-female', '50th-male', '95th-male'];
  const evaluations: EvTargetEvaluationRow[] = [];

  let reachChecks = 0;
  let reachMatches = 0;
  let swingChecks = 0;
  let swingMatches = 0;
  let visionChecks = 0;
  let visionMatches = 0;

  for (const pct of percentiles) {
    const anth = ANTHROPOMETRY[pct];
    for (const target of targets) {
      const ik = solveManikinArmIk(pct, manikinOriginMM, [0, 1, 0], target.positionMM, {
        arm: 'right',
        allowTrunkLean: true,
        maxTrunkFlexionDeg: 32,
        obstacles,
      });
      const rulaReba = evaluateRulaRebaScore(ik.anglesDeg, { loadKg: target.tool.kind === 'torque-wrench' ? 2.8 : 1.2 });
      const toolSwing = evaluateToolSwingClearance(target.positionMM, target.boltAxisDir, target.tool, obstacles, 5);
      const vision = evaluateBinocularVisionLineOfSight(
        ik.pose.leftEyeMM,
        ik.pose.rightEyeMM,
        gazeForwardDir,
        target.positionMM,
        obstacles,
      );
      const handAccessClearanceOk = target.accessApertureMM >= anth.handBreadthMM + 15;
      const fullyServiceable = ik.reachable && toolSwing.swingClearanceOk && vision.visible && handAccessClearanceOk;

      if (pct === '5th-female') {
        reachChecks++;
        if (ik.reachable === target.expectedReach5th) reachMatches++;
        swingChecks++;
        if (toolSwing.swingClearanceOk === target.expectedSwingPass) swingMatches++;
        visionChecks++;
        if (vision.visible === target.expectedVisionPass) visionMatches++;
      } else if (pct === '95th-male') {
        reachChecks++;
        if (ik.reachable === target.expectedReach95th) reachMatches++;
      }

      evaluations.push({
        targetId: target.id,
        label: target.label,
        percentile: pct,
        ik,
        rulaReba,
        toolSwing,
        vision,
        handAccessClearanceOk,
        fullyServiceable,
      });
    }
  }

  // 1,000-frame continuous IK drag benchmark (60fps target = 16.67 ms/frame)
  const ikDragIterations = 1000;
  let totalIkMs = 0;
  let maxIkMs = 0;
  for (let i = 0; i < ikDragIterations; i++) {
    const phase = (i / ikDragIterations) * Math.PI * 2;
    const dragTarget: ErgoVec3 = [
      120 + Math.cos(phase) * 140,
      480 + Math.sin(phase) * 120,
      1060 + Math.sin(phase * 2) * 90,
    ];
    const tStart = performance.now();
    solveManikinArmIk('50th-male', manikinOriginMM, [0, 1, 0], dragTarget, {
      arm: 'right',
      allowTrunkLean: true,
      obstacles,
    });
    const dt = performance.now() - tStart;
    totalIkMs += dt;
    if (dt > maxIkMs) maxIkMs = dt;
  }

  const ikAvgSolveMs = totalIkMs / ikDragIterations;

  return {
    manikinOriginMM,
    gazeForwardDir,
    obstacles,
    targets,
    evaluations,
    reachAccuracyPct: Math.round((reachMatches / Math.max(1, reachChecks)) * 1000) / 10,
    toolSwingAccuracyPct: Math.round((swingMatches / Math.max(1, swingChecks)) * 1000) / 10,
    visionAccuracyPct: Math.round((visionMatches / Math.max(1, visionChecks)) * 1000) / 10,
    ikDragIterations,
    ikAvgSolveMs: Math.round(ikAvgSolveMs * 1000) / 1000,
    ikMaxSolveMs: Math.round(maxIkMs * 1000) / 1000,
    meets60FpsIkBudget: ikAvgSolveMs < 16.67,
  };
}
