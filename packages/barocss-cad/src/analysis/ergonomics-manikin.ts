// #1592: Ergonomics Digital Human Model (Manikin) — Reach Envelope, Field-of-View & Serviceability Analysis

export type ErgoVec3 = readonly [number, number, number];

export type ManikinPercentile = '5th-female' | '50th-male' | '95th-male';

export interface ManikinAnthropometry {
  readonly percentile: ManikinPercentile;
  readonly shoulderHeightMM: number;
  readonly eyeHeightMM: number;
  readonly armReachRadiusMM: number;
  readonly handBreadthMM: number;
}

export interface ServiceabilityCheckResult {
  readonly targetId: string;
  readonly distanceFromShoulderMM: number;
  readonly withinReach: boolean;
  readonly withinFov: boolean;
  readonly handAccessClearanceOk: boolean;
  readonly serviceable: boolean;
}

const ANTHROPOMETRY: Record<ManikinPercentile, ManikinAnthropometry> = {
  '5th-female': { percentile: '5th-female', shoulderHeightMM: 1240, eyeHeightMM: 1420, armReachRadiusMM: 640, handBreadthMM: 74 },
  '50th-male': { percentile: '50th-male', shoulderHeightMM: 1440, eyeHeightMM: 1640, armReachRadiusMM: 760, handBreadthMM: 88 },
  '95th-male': { percentile: '95th-male', shoulderHeightMM: 1560, eyeHeightMM: 1760, armReachRadiusMM: 840, handBreadthMM: 98 },
};

export function getManikinAnthropometry(percentile: ManikinPercentile): ManikinAnthropometry {
  return ANTHROPOMETRY[percentile];
}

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
  const anth = ANTHROPOMETRY[percentile];
  const shoulder: ErgoVec3 = [manikinOriginMM[0], manikinOriginMM[1], manikinOriginMM[2] + anth.shoulderHeightMM];
  const eye: ErgoVec3 = [manikinOriginMM[0], manikinOriginMM[1], manikinOriginMM[2] + anth.eyeHeightMM];

  const distShoulder = Math.hypot(
    target.positionMM[0] - shoulder[0],
    target.positionMM[1] - shoulder[1],
    target.positionMM[2] - shoulder[2],
  );
  const withinReach = distShoulder <= anth.armReachRadiusMM;

  const toTarget: ErgoVec3 = [
    target.positionMM[0] - eye[0],
    target.positionMM[1] - eye[1],
    target.positionMM[2] - eye[2],
  ];
  const tLen = Math.hypot(toTarget[0], toTarget[1], toTarget[2]) || 1;
  const gLen = Math.hypot(gazeForwardDir[0], gazeForwardDir[1], gazeForwardDir[2]) || 1;
  const cosAngle = (toTarget[0] * gazeForwardDir[0] + toTarget[1] * gazeForwardDir[1] + toTarget[2] * gazeForwardDir[2]) / (tLen * gLen);
  const withinFov = cosAngle >= Math.cos((60 * Math.PI) / 180);

  // Require hand breadth + 15 mm clearance margin for tools/gloves
  const handAccessClearanceOk = target.accessApertureMM >= anth.handBreadthMM + 15;

  return {
    targetId: target.id,
    distanceFromShoulderMM: Math.round(distShoulder * 10) / 10,
    withinReach,
    withinFov,
    handAccessClearanceOk,
    serviceable: withinReach && withinFov && handAccessClearanceOk,
  };
}
