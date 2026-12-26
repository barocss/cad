import type { MotionCaeLoadCase, MotionCaeLoadVector, MotionLoadSelectionMode } from '@barocss/cad-cae';
import { eulerOf, matMul, rotationMatrix, type Mat3 } from '../engine/placement';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { canonicalContactPairKey } from '../doc/contactSets';
import type { ContactSetPair } from '../doc/types';
import { resolveActiveContactPairs } from './contactSets';
import {
  solveClosedLoopMechanism,
  type MechanismBody,
  type MechanismConnectorFrame,
  type MechanismJoint,
  type MechanismSolveOptions,
  type MechanismSolveResult,
  type SolvedBodyPose,
} from './mechanismSolver';
import {
  type ContactDiagnostic,
  type ContactPose,
  type ContactPairEvaluation,
  type ContactStopSweepInput,
  type ContactStopSweepStep,
  type ContactStopSweepResult,
  type CamFollowerSweepInput,
  type CamFollowerSweepStep,
  type CamFollowerSweepResult,
  type ContactStopLoadSpec,
  type CamFollowerLoadSpec,
  type MotionReactionStep,
  type MotionLoadCaseBuildResult,
  isFiniteNumber,
  isFiniteVec3,
  toWorldPoint,
  toWorldDir,
  toLocalPoint,
  toLocalDir,
  safeUnit,
  clamp,
  type PreparedContactBody,
} from './contactSolverGeometry';
import { prepareContactBody } from './contactSolverPairs';
import { evaluateBrepContactPair, measureBrepInterferenceVolumeMm3, poseOfBody } from './contactSolverKinematics';
export type {
  ContactDiagnosticCode,
  ContactDiagnostic,
  ContactBodyInput,
  ContactPose,
  ContactPairEvaluation,
  ContactStopDriverSpec,
  ContactStopSweepInput,
  ContactStopSweepStep,
  ContactStopSweepResult,
  CamFollowerSweepInput,
  CamFollowerSweepStep,
  CamFollowerSweepResult,
  ContactStopLoadSpec,
  CamFollowerLoadSpec,
  MotionReactionStep,
  MotionLoadCaseBuildResult,
  PreparedContactBody,
} from './contactSolverGeometry';
export { prepareContactBody, extractDocContactBodies } from './contactSolverPairs';
export { evaluateBrepContactPair, measureBrepInterferenceVolumeMm3 } from './contactSolverKinematics';

function validateMechanismBodiesAndJoints(
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
): ContactDiagnostic | null {
  if (!Array.isArray(bodies) || bodies.length === 0) {
    return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: 'Contact solver requires at least one mechanism body.' };
  }
  const bodyIds = new Set<string>();
  for (const b of bodies) {
    if (!b || typeof b.id !== 'string' || !b.id.trim()) {
      return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: 'Every mechanism body must have a non-empty id.' };
    }
    if (!isFiniteVec3(b.position) || !isFiniteVec3(b.rotation)) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Body "${b.id}" has non-finite position or rotation.` };
    }
    bodyIds.add(b.id);
  }
  for (const j of joints) {
    if (!j || typeof j.id !== 'string' || !j.id.trim()) {
      return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: 'Every mechanism joint must have a non-empty id.' };
    }
    if (!bodyIds.has(j.bodyA) || !bodyIds.has(j.bodyB)) {
      return { code: 'UNKNOWN_BODY', severity: 'error', message: `Joint "${j.id}" references unknown body "${!bodyIds.has(j.bodyA) ? j.bodyA : j.bodyB}".` };
    }
    if (
      !isFiniteVec3(j.frameA.origin) || !isFiniteVec3(j.frameA.xAxis) || !isFiniteVec3(j.frameA.zAxis)
      || !isFiniteVec3(j.frameB.origin) || !isFiniteVec3(j.frameB.xAxis) || !isFiniteVec3(j.frameB.zAxis)
    ) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Joint "${j.id}" has non-finite connector frame coordinates.` };
    }
    if (len(j.frameA.zAxis) <= 1e-12 || len(j.frameB.zAxis) <= 1e-12) {
      return { code: 'DEGENERATE_GEOMETRY', severity: 'error', message: `Joint "${j.id}" has a zero-length connector axis.` };
    }
    if (j.angleDeg !== undefined && !isFiniteNumber(j.angleDeg)) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Joint "${j.id}" has non-finite angleDeg.` };
    }
    if (j.positionMm !== undefined && !isFiniteNumber(j.positionMm)) {
      return { code: 'NON_FINITE_INPUT', severity: 'error', message: `Joint "${j.id}" has non-finite positionMm.` };
    }
  }
  return null;
}

function solveMechanismAtDriver(
  baseBodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  driver: { readonly jointId: string; readonly parameter: 'angleDeg' | 'positionMm'; readonly value: number },
  solveOptions?: MechanismSolveOptions,
) {
  const stepJoints = joints.map((j) => {
    if (j.id !== driver.jointId) return j;
    return driver.parameter === 'angleDeg' ? { ...j, angleDeg: driver.value } : { ...j, positionMm: driver.value };
  });
  return solveClosedLoopMechanism(baseBodies, stepJoints, solveOptions);
}

function evaluateAllContactPairsAtPoses(
  pairs: readonly ContactSetPair[],
  preparedById: ReadonlyMap<string, PreparedContactBody>,
  poses: readonly SolvedBodyPose[],
): { readonly minEval: ContactPairEvaluation | null; readonly allEvals: ContactPairEvaluation[] } {
  const allEvals: ContactPairEvaluation[] = [];
  let minEval: ContactPairEvaluation | null = null;
  for (const pair of pairs) {
    const bodyA = preparedById.get(pair[0]);
    const bodyB = preparedById.get(pair[1]);
    const poseA = poseOfBody(poses, pair[0]);
    const poseB = poseOfBody(poses, pair[1]);
    if (!bodyA || !bodyB || !poseA || !poseB) continue;
    const ev = evaluateBrepContactPair(bodyA, poseA, bodyB, poseB);
    allEvals.push(ev);
    if (!minEval || ev.signedClearanceMm < minEval.signedClearanceMm) {
      minEval = ev;
    }
  }
  return { minEval, allEvals };
}

interface DirectOrthoFrame {
  readonly o: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
  readonly basisT: Mat3;
}

function buildDirectOrthoFrame(f: MechanismConnectorFrame): DirectOrthoFrame {
  const z = unit(f.zAxis);
  const xProj = sub(f.xAxis, scale(z, dot(f.xAxis, z)));
  const x = len(xProj) > 1e-9 ? unit(xProj) : unit(cross(Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], z));
  const y = unit(cross(z, x));
  // Columns of local frame basis are [x | y | z], so its transpose has rows x, y, z.
  const basisT: Mat3 = [
    x[0], x[1], x[2],
    y[0], y[1], y[2],
    z[0], z[1], z[2],
  ];
  return { o: f.origin, x, y, z, basisT };
}

function applyMat3Vec(M: Mat3, v: Vec3): Vec3 {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

function composeColumnsMat3(c0: Vec3, c1: Vec3, c2: Vec3): Mat3 {
  return [
    c0[0], c1[0], c2[0],
    c0[1], c1[1], c2[1],
    c0[2], c1[2], c2[2],
  ];
}

interface DirectCamFollowerPoser {
  readonly evalPosesFast: (camAngleDeg: number, followerVal: number) => { readonly camPose: ContactPose; readonly folPose: ContactPose };
  readonly materializeSolved: (camAngleDeg: number, followerVal: number) => MechanismSolveResult;
}

/**
 * Closed-form SE(3) pose evaluator for acyclic 1-DOF cam + 1-DOF follower mechanisms mounted on
 * grounded or rigidly fastened-to-ground base bodies (supporting both `bodyA->bodyB` and `bodyB->bodyA` joint polarities).
 * Produces the exact zero-residual joint pose in O(1) without per-probe Levenberg-Marquardt matrix solves,
 * caches the cam pose across all follower probes at the same `camAngleDeg`, and defers `eulerOf` / `poses`
 * array allocation until the single converged pose per sweep step.
 * Returns `null` whenever intermediate moving links, coupled joints, active limit sets, or closed loops require `solveClosedLoopMechanism`.
 */
function tryBuildDirectCamFollowerPoser(
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  camBodyId: string,
  followerBodyId: string,
  camJointId: string,
  followerJointId: string,
  followerParameter: 'positionMm' | 'angleDeg',
  solveOptions?: MechanismSolveOptions,
): DirectCamFollowerPoser | null {
  if (joints.length < 2 || camJointId === followerJointId || camBodyId === followerBodyId) return null;
  const camJoint = joints.find(j => j.id === camJointId);
  const folJoint = joints.find(j => j.id === followerJointId);
  if (!camJoint || !folJoint) return null;
  if (camJoint.kind !== 'revolute') return null;
  const folKindOk =
    (followerParameter === 'positionMm' && folJoint.kind === 'slider')
    || (followerParameter === 'angleDeg' && folJoint.kind === 'revolute');
  if (!folKindOk) return null;
  if (
    solveOptions?.enforceLimits
    && (camJoint.angleLimitsDeg !== undefined || folJoint.angleLimitsDeg !== undefined || folJoint.positionLimitsMm !== undefined)
  ) {
    return null;
  }

  const camIsB = camJoint.bodyB === camBodyId;
  const camIsA = camJoint.bodyA === camBodyId;
  if (camIsA === camIsB) return null;
  const camBaseId = camIsB ? camJoint.bodyA : camJoint.bodyB;

  const folIsB = folJoint.bodyB === followerBodyId;
  const folIsA = folJoint.bodyA === followerBodyId;
  if (folIsA === folIsB) return null;
  const folBaseId = folIsB ? folJoint.bodyA : folJoint.bodyB;

  if (
    camBaseId === camBodyId || camBaseId === followerBodyId
    || folBaseId === camBodyId || folBaseId === followerBodyId
  ) {
    return null;
  }

  const byId = new Map(bodies.map(b => [b.id, b]));
  const camBody = byId.get(camBodyId);
  const folBody = byId.get(followerBodyId);
  const camBase = byId.get(camBaseId);
  const folBase = byId.get(folBaseId);
  if (!camBody || !folBody || !camBase || !folBase) return null;
  if (camBody.grounded || folBody.grounded) return null;

  // Verify no additional joint touches camBodyId or followerBodyId, and any extra joints are rigid `fastened` links
  // forming a 0-DOF tree rooted at grounded bodies.
  const otherJoints: MechanismJoint[] = [];
  for (const j of joints) {
    if (j.id === camJointId || j.id === followerJointId) continue;
    if (
      j.bodyA === camBodyId || j.bodyB === camBodyId
      || j.bodyA === followerBodyId || j.bodyB === followerBodyId
    ) {
      return null;
    }
    if (j.kind !== 'fastened') return null;
    otherJoints.push(j);
  }

  const fixedIds = new Set<string>();
  for (const b of bodies) {
    if (b.grounded) fixedIds.add(b.id);
  }
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const j of otherJoints) {
      if (fixedIds.has(j.bodyA) && !fixedIds.has(j.bodyB)) {
        fixedIds.add(j.bodyB);
        progressed = true;
      } else if (fixedIds.has(j.bodyB) && !fixedIds.has(j.bodyA)) {
        fixedIds.add(j.bodyA);
        progressed = true;
      }
    }
  }
  for (const b of bodies) {
    if (b.id !== camBodyId && b.id !== followerBodyId && !fixedIds.has(b.id)) {
      return null;
    }
  }

  const fixedPoseById = new Map<string, SolvedBodyPose>();
  if (otherJoints.length === 0) {
    for (const b of bodies) {
      if (b.id === camBodyId || b.id === followerBodyId) continue;
      fixedPoseById.set(b.id, {
        id: b.id,
        position: [b.position[0], b.position[1], b.position[2]],
        rotation: [b.rotation[0], b.rotation[1], b.rotation[2]],
        matrix: rotationMatrix(b.rotation),
      });
    }
  } else {
    const subBodies = bodies.filter(b => b.id !== camBodyId && b.id !== followerBodyId);
    const subSolved = solveClosedLoopMechanism(subBodies, otherJoints, solveOptions);
    if (!subSolved.converged || subSolved.maxResidual > 1e-8) return null;
    for (const p of subSolved.poses) {
      fixedPoseById.set(p.id, p);
    }
  }

  const camBasePose = fixedPoseById.get(camBaseId);
  const folBasePose = fixedPoseById.get(folBaseId);
  if (!camBasePose || !folBasePose) return null;

  const camFA = buildDirectOrthoFrame(camJoint.frameA);
  const camFB = buildDirectOrthoFrame(camJoint.frameB);
  const folFA = buildDirectOrthoFrame(folJoint.frameA);
  const folFB = buildDirectOrthoFrame(folJoint.frameB);

  const camBaseF = camIsB ? camFA : camFB;
  const camMovF = camIsB ? camFB : camFA;
  const camSign = camIsB ? 1 : -1;

  const folBaseF = folIsB ? folFA : folFB;
  const folMovF = folIsB ? folFB : folFA;
  const folSign = folIsB ? 1 : -1;

  const camWBaseO = add(camBasePose.position, applyMat3Vec(camBasePose.matrix, camBaseF.o));
  const camWBaseX = applyMat3Vec(camBasePose.matrix, camBaseF.x);
  const camWBaseY = applyMat3Vec(camBasePose.matrix, camBaseF.y);
  const camWBaseZ = applyMat3Vec(camBasePose.matrix, camBaseF.z);

  const folWBaseO = add(folBasePose.position, applyMat3Vec(folBasePose.matrix, folBaseF.o));
  const folWBaseX = applyMat3Vec(folBasePose.matrix, folBaseF.x);
  const folWBaseY = applyMat3Vec(folBasePose.matrix, folBaseF.y);
  const folWBaseZ = applyMat3Vec(folBasePose.matrix, folBaseF.z);

  const folSliderR = matMul(composeColumnsMat3(folWBaseX, folWBaseY, folWBaseZ), folMovF.basisT);
  const folSliderRot = eulerOf(folSliderR);
  const folSliderMovOW = applyMat3Vec(folSliderR, folMovF.o);

  let cachedCamDeg = NaN;
  let cachedCamPose: ContactPose = { position: [0, 0, 0], matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

  const computeCamContactPose = (camAngleDeg: number): ContactPose => {
    if (Object.is(camAngleDeg, cachedCamDeg)) return cachedCamPose;
    const camRad = (camSign * camAngleDeg * Math.PI) / 180;
    const cc = Math.cos(camRad);
    const cs = Math.sin(camRad);
    const camWMx = add(scale(camWBaseX, cc), scale(camWBaseY, cs));
    const camWMy = add(scale(camWBaseX, -cs), scale(camWBaseY, cc));
    const camR = matMul(composeColumnsMat3(camWMx, camWMy, camWBaseZ), camMovF.basisT);
    const camPos = sub(camWBaseO, applyMat3Vec(camR, camMovF.o));
    cachedCamDeg = camAngleDeg;
    cachedCamPose = { position: camPos, matrix: camR };
    return cachedCamPose;
  };

  const computeFolContactPose = (followerVal: number): ContactPose => {
    if (folJoint.kind === 'slider') {
      const disp = folSign * followerVal;
      const folPos: Vec3 = [
        folWBaseO[0] + folWBaseZ[0] * disp - folSliderMovOW[0],
        folWBaseO[1] + folWBaseZ[1] * disp - folSliderMovOW[1],
        folWBaseO[2] + folWBaseZ[2] * disp - folSliderMovOW[2],
      ];
      return { position: folPos, matrix: folSliderR };
    }
    const folRad = (folSign * followerVal * Math.PI) / 180;
    const fc = Math.cos(folRad);
    const fs = Math.sin(folRad);
    const folWMx = add(scale(folWBaseX, fc), scale(folWBaseY, fs));
    const folWMy = add(scale(folWBaseX, -fs), scale(folWBaseY, fc));
    const folR = matMul(composeColumnsMat3(folWMx, folWMy, folWBaseZ), folMovF.basisT);
    const folPos = sub(folWBaseO, applyMat3Vec(folR, folMovF.o));
    return { position: folPos, matrix: folR };
  };

  return {
    evalPosesFast(camAngleDeg: number, followerVal: number) {
      return {
        camPose: computeCamContactPose(camAngleDeg),
        folPose: computeFolContactPose(followerVal),
      };
    },
    materializeSolved(camAngleDeg: number, followerVal: number): MechanismSolveResult {
      const cp = computeCamContactPose(camAngleDeg);
      const fp = computeFolContactPose(followerVal);
      const camSolvedPose: SolvedBodyPose = {
        id: camBodyId,
        position: cp.position,
        rotation: eulerOf(cp.matrix),
        matrix: cp.matrix,
      };
      const folSolvedPose: SolvedBodyPose = {
        id: followerBodyId,
        position: fp.position,
        rotation: folJoint.kind === 'slider' ? folSliderRot : eulerOf(fp.matrix),
        matrix: fp.matrix,
      };
      const poses: SolvedBodyPose[] = bodies.map((b) => {
        if (b.id === camBodyId) return camSolvedPose;
        if (b.id === followerBodyId) return folSolvedPose;
        return fixedPoseById.get(b.id)!;
      });
      return {
        converged: true,
        iterations: 0,
        maxResidual: 0,
        rmsResidual: 0,
        poses,
        joints: [],
        limitViolations: [],
      };
    },
  };
}

interface FollowerContactKinematics {
  readonly isRevolute: boolean;
  /** World-space unit instantaneous follower motion direction at `contactPointW` for +d(followerValue) > 0. */
  readonly travelDirW: Vec3;
  /** World-space joint axis (slider translation axis or revolute pivot axis). */
  readonly jointAxisW: Vec3;
  /** World-space joint anchor (slider guide origin or revolute pivot origin). */
  readonly jointOriginW: Vec3;
  /** Radial lever arm from revolute pivot axis to `contactPointW` in mm (`1` for slider). */
  readonly leverArmMm: number;
}

function followerKinematicsAtContact(
  followerJoint: MechanismJoint,
  folBasePose: ContactPose | null,
  contactPointW: Vec3,
  followerBodyId?: string,
): FollowerContactKinematics {
  const folIsA = followerBodyId !== undefined && followerJoint.bodyA === followerBodyId && followerJoint.bodyB !== followerBodyId;
  const baseFrame = folIsA ? followerJoint.frameB : followerJoint.frameA;
  const polarity = folIsA ? -1 : 1;
  const rawAxisW = folBasePose
    ? safeUnit(toWorldDir(folBasePose, baseFrame.zAxis))
    : safeUnit(baseFrame.zAxis);
  const jointAxisW = polarity < 0 ? scale(rawAxisW, -1) : rawAxisW;
  const jointOriginW = folBasePose
    ? toWorldPoint(folBasePose, baseFrame.origin)
    : baseFrame.origin;
  if (followerJoint.kind === 'revolute') {
    const rFol = sub(contactPointW, jointOriginW);
    const tang = cross(jointAxisW, rFol);
    const leverArmMm = len(tang);
    const travelDirW = leverArmMm > 1e-9 ? scale(tang, 1 / leverArmMm) : jointAxisW;
    return { isRevolute: true, travelDirW, jointAxisW, jointOriginW, leverArmMm };
  }
  return { isRevolute: false, travelDirW: jointAxisW, jointAxisW, jointOriginW, leverArmMm: 1 };
}

/**
 * Sweep a driven mechanism joint from `driver.start` to `driver.end` with physical contact-stop
 * enforcement over active Contact Sets. Uses exact B-Rep analytic surface distance + bracketed
 * secant/bisection root finding to locate the first physical contact point without penetration.
 * Never throws on non-finite, degenerate, or non-contacting inputs.
 */
export function solveContactStopSweep(input: ContactStopSweepInput): ContactStopSweepResult {
  const diagnostics: ContactDiagnostic[] = [];
  const driverParam = input?.driver?.parameter ?? 'angleDeg';
  const fail = (status: ContactStopSweepResult['status'], diag: ContactDiagnostic): ContactStopSweepResult => ({
    ok: status === 'disabled' || status === 'no-contact',
    status,
    stopped: false,
    driverParameter: driverParam,
    stopValue: isFiniteNumber(input?.driver?.start) ? input.driver.start : 0,
    ...(driverParam === 'angleDeg' && isFiniteNumber(input?.driver?.start)
      ? { stopAngleRad: (input.driver.start * Math.PI) / 180 }
      : {}),
    contactPair: null,
    contactPoint: null,
    contactNormal: null,
    signedClearanceMm: Infinity,
    interferenceVolumeMm3: 0,
    poses: [],
    steps: [],
    diagnostics: [...diagnostics, diag],
  });

  if (!input || !input.driver) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Missing contact-stop sweep input or driver.' });
  }
  if (!isFiniteNumber(input.driver.start) || !isFiniteNumber(input.driver.end)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Driver start and end must be finite numbers.' });
  }
  if (input.driver.parameter !== 'angleDeg' && input.driver.parameter !== 'positionMm') {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Driver parameter must be "angleDeg" or "positionMm".' });
  }
  const clearanceMm = input.clearanceMm ?? input.doc?.contactSets?.clearanceMm ?? 0;
  if (!isFiniteNumber(clearanceMm) || clearanceMm < 0) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'clearanceMm must be a finite number >= 0.' });
  }
  const paramTol = input.parameterTolerance ?? 1e-8;
  if (!isFiniteNumber(paramTol) || !(paramTol > 0)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'parameterTolerance must be a finite positive number.' });
  }
  const totalSteps = input.steps ?? 48;
  if (!isFiniteNumber(totalSteps) || totalSteps < 1 || !Number.isInteger(totalSteps)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'steps must be a positive integer.' });
  }

  const mechDiag = validateMechanismBodiesAndJoints(input.bodies, input.joints);
  if (mechDiag) return fail('invalid', mechDiag);

  if (!input.joints.some(j => j.id === input.driver.jointId)) {
    return fail('invalid', {
      code: 'DEGENERATE_GEOMETRY',
      severity: 'error',
      message: `Driver joint "${input.driver.jointId}" was not found in mechanism joints.`,
    });
  }

  // Resolve contact pairs from explicit input or doc.contactSets
  let activePairs: readonly ContactSetPair[];
  if (input.contactPairs !== undefined) {
    activePairs = input.contactPairs;
  } else if (input.doc) {
    if (!input.doc.contactSets?.enabled) {
      return fail('disabled', {
        code: 'CONTACT_SETS_DISABLED',
        severity: 'info',
        message: 'Document contactSets are disabled; no contact pairs were evaluated.',
      });
    }
    activePairs = resolveActiveContactPairs(input.doc, input.bodies.map(b => b.id));
  } else {
    activePairs = [];
  }

  if (activePairs.length === 0) {
    return fail('no-contact', {
      code: 'NO_CONTACT',
      severity: 'info',
      message: 'No active contact pairs were provided.',
    });
  }

  const bodyIdSet = new Set(input.bodies.map(b => b.id));
  const preparedById = new Map<string, PreparedContactBody>();
  for (const g of input.geometries ?? []) {
    if (!g || typeof g.id !== 'string' || !g.id.trim()) continue;
    const prep = prepareContactBody(g.id, g.brep);
    if (!prep) {
      return fail('invalid', {
        code: 'DEGENERATE_GEOMETRY',
        severity: 'error',
        message: `Geometry for body "${g.id}" is empty or degenerate.`,
      });
    }
    preparedById.set(g.id, prep);
  }

  for (const pair of activePairs) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1]) {
      return fail('invalid', {
        code: 'INVALID_CONTACT_PAIR',
        severity: 'error',
        message: `Invalid contact pair ${JSON.stringify(pair)}.`,
      });
    }
    if (!bodyIdSet.has(pair[0]) || !bodyIdSet.has(pair[1])) {
      return fail('invalid', {
        code: 'UNKNOWN_BODY',
        severity: 'error',
        message: `Contact pair [${pair[0]}, ${pair[1]}] references an unknown mechanism body.`,
        pair,
      });
    }
    if (!preparedById.has(pair[0]) || !preparedById.has(pair[1])) {
      return fail('invalid', {
        code: 'DEGENERATE_GEOMETRY',
        severity: 'error',
        message: `Contact pair [${pair[0]}, ${pair[1]}] is missing B-Rep geometry.`,
        pair,
      });
    }
  }

  let warmBodies: MechanismBody[] = input.bodies.map(b => ({ ...b, position: [...b.position], rotation: [...b.rotation] }));
  const sweepSteps: ContactStopSweepStep[] = [];
  const startVal = input.driver.start;
  const endVal = input.driver.end;

  let prevVal = startVal;
  let prevClearance = Infinity;
  let prevWarm = warmBodies;
  let prevPoses: readonly SolvedBodyPose[] = [];
  let prevEval: ContactPairEvaluation | null = null;
  let minClearanceOverall = Infinity;
  let closestOverall: ContactPairEvaluation | null = null;

  for (let i = 0; i <= totalSteps; i++) {
    const u = i / totalSteps;
    const val = startVal + (endVal - startVal) * u;
    const solved = solveMechanismAtDriver(warmBodies, input.joints, {
      jointId: input.driver.jointId,
      parameter: driverParam,
      value: val,
    }, input.solveOptions);

    if (!solved.converged) {
      diagnostics.push({
        code: 'MECHANISM_NON_CONVERGENT',
        severity: 'warning',
        stepIndex: i,
        message: `Mechanism solver residual ${solved.maxResidual.toExponential(2)} at step ${i} (${driverParam}=${val}).`,
      });
    }

    const { minEval } = evaluateAllContactPairsAtPoses(activePairs, preparedById, solved.poses);
    const signedClearance = minEval ? minEval.signedClearanceMm : Infinity;
    const margin = signedClearance - clearanceMm;

    sweepSteps.push({
      stepIndex: i,
      driverValue: val,
      poses: solved.poses,
      minSignedClearanceMm: signedClearance,
      closestPair: minEval ? minEval.pair : null,
    });

    if (minEval && signedClearance < minClearanceOverall) {
      minClearanceOverall = signedClearance;
      closestOverall = minEval;
    }

    // Check initial penetration at step 0
    if (i === 0 && margin < -1e-6) {
      const vol = input.verifyInterferenceVolume !== false && minEval
        ? measureBrepInterferenceVolumeMm3(
            preparedById.get(minEval.pair[0])!.brep,
            poseOfBody(solved.poses, minEval.pair[0])!,
            preparedById.get(minEval.pair[1])!.brep,
            poseOfBody(solved.poses, minEval.pair[1])!,
          )
        : 0;
      diagnostics.push({
        code: 'INITIAL_PENETRATION',
        severity: 'error',
        stepIndex: 0,
        pair: minEval?.pair,
        message: `Contact pair ${minEval ? `[${minEval.pair[0]}, ${minEval.pair[1]}]` : ''} is already penetrating at start (${signedClearance.toFixed(6)} mm).`,
      });
      return {
        ok: false,
        status: 'initial-penetration',
        stopped: true,
        driverParameter: driverParam,
        stopValue: startVal,
        ...(driverParam === 'angleDeg' ? { stopAngleRad: (startVal * Math.PI) / 180 } : {}),
        contactPair: minEval?.pair ?? null,
        contactPoint: minEval?.contactPoint ?? null,
        contactNormal: minEval?.contactNormal ?? null,
        signedClearanceMm: signedClearance,
        interferenceVolumeMm3: vol,
        poses: solved.poses,
        steps: sweepSteps,
        diagnostics,
      };
    }

    if (i === 0 && margin <= 0) {
      diagnostics.push({
        code: 'CONTACT_STOPPED',
        severity: 'info',
        stepIndex: 0,
        pair: minEval?.pair,
        message: `Motion stopped immediately at ${driverParam}=${val.toFixed(6)} (flush contact) on contact pair ${minEval ? `[${minEval.pair[0]}, ${minEval.pair[1]}]` : ''}.`,
      });
      return {
        ok: true,
        status: 'stopped',
        stopped: true,
        driverParameter: driverParam,
        stopValue: val,
        ...(driverParam === 'angleDeg' ? { stopAngleRad: (val * Math.PI) / 180 } : {}),
        contactPair: minEval?.pair ?? null,
        contactPoint: minEval?.contactPoint ?? null,
        contactNormal: minEval?.contactNormal ?? null,
        signedClearanceMm: minEval?.signedClearanceMm ?? signedClearance,
        interferenceVolumeMm3: 0,
        poses: solved.poses,
        steps: sweepSteps,
        diagnostics,
      };
    }

    // Detect first bracketed crossing [prevVal, val] where margin drops below 0
    if (i > 0 && margin <= 0) {
      let loVal = prevVal;
      let hiVal = val;
      let fLo = prevClearance - clearanceMm;
      let fHi = margin;
      let loWarm = prevWarm;
      let loPoses = prevPoses;
      let loEval: ContactPairEvaluation | null = prevEval;
      let stagnantSide: -1 | 0 | 1 = 0;

      for (let iter = 0; iter < 60; iter++) {
        if (Math.abs(hiVal - loVal) <= paramTol && fLo >= 0 && fLo <= 1e-6) break;
        if (Math.abs(hiVal - loVal) <= paramTol * 0.1) break;

        let midVal = 0.5 * (loVal + hiVal);
        if (fLo > 0 && fHi < 0 && Math.abs(fLo - fHi) > 1e-12) {
          const secant = loVal + (hiVal - loVal) * (fLo / (fLo - fHi));
          const span = Math.abs(hiVal - loVal);
          const marginBand = 0.1 * span;
          const minV = Math.min(loVal, hiVal) + marginBand;
          const maxV = Math.max(loVal, hiVal) - marginBand;
          if (secant >= minV && secant <= maxV) {
            midVal = secant;
          }
        }

        const midSolved = solveMechanismAtDriver(loWarm, input.joints, {
          jointId: input.driver.jointId,
          parameter: driverParam,
          value: midVal,
        }, input.solveOptions);
        const { minEval: midEval } = evaluateAllContactPairsAtPoses(activePairs, preparedById, midSolved.poses);
        const fMid = (midEval ? midEval.signedClearanceMm : Infinity) - clearanceMm;

        if (fMid >= 0) {
          loVal = midVal;
          fLo = fMid;
          loPoses = midSolved.poses;
          if (midEval) loEval = midEval;
          if (stagnantSide === 1) fHi *= 0.5;
          stagnantSide = 1;
          if (midSolved.converged) {
            const pm = new Map(midSolved.poses.map(p => [p.id, p]));
            loWarm = loWarm.map(b => {
              const p = pm.get(b.id)!;
              return { ...b, position: [...p.position], rotation: [...p.rotation] };
            });
          }
        } else {
          hiVal = midVal;
          fHi = fMid;
          if (stagnantSide === -1) fLo *= 0.5;
          stagnantSide = -1;
        }
      }

      const bestEval = loEval ?? minEval;
      // Evaluate at `loVal` only if `loPoses` was never updated inside the loop
      let finalPoses = loPoses;
      let reportEval = bestEval;
      if (finalPoses.length === 0 || !loEval) {
        const finalSolved = solveMechanismAtDriver(loWarm, input.joints, {
          jointId: input.driver.jointId,
          parameter: driverParam,
          value: loVal,
        }, input.solveOptions);
        finalPoses = finalSolved.poses;
        reportEval = evaluateAllContactPairsAtPoses(activePairs, preparedById, finalPoses).minEval ?? bestEval;
      }

      const interferenceVol = input.verifyInterferenceVolume !== false && reportEval && reportEval.signedClearanceMm < 1e-5
        ? measureBrepInterferenceVolumeMm3(
            preparedById.get(reportEval.pair[0])!.brep,
            poseOfBody(finalPoses, reportEval.pair[0])!,
            preparedById.get(reportEval.pair[1])!.brep,
            poseOfBody(finalPoses, reportEval.pair[1])!,
          )
        : 0;

      diagnostics.push({
        code: 'CONTACT_STOPPED',
        severity: 'info',
        stepIndex: i,
        pair: reportEval?.pair,
        message: `Motion stopped at ${driverParam}=${loVal.toFixed(6)} on contact pair ${reportEval ? `[${reportEval.pair[0]}, ${reportEval.pair[1]}]` : ''}.`,
      });

      return {
        ok: true,
        status: 'stopped',
        stopped: true,
        driverParameter: driverParam,
        stopValue: loVal,
        ...(driverParam === 'angleDeg' ? { stopAngleRad: (loVal * Math.PI) / 180 } : {}),
        contactPair: reportEval?.pair ?? null,
        contactPoint: reportEval?.contactPoint ?? null,
        contactNormal: reportEval?.contactNormal ?? null,
        signedClearanceMm: reportEval?.signedClearanceMm ?? 0,
        interferenceVolumeMm3: interferenceVol,
        poses: finalPoses,
        steps: sweepSteps,
        diagnostics,
      };
    }

    prevVal = val;
    prevClearance = signedClearance;
    prevPoses = solved.poses;
    prevEval = minEval;
    if (solved.converged) {
      const pm = new Map(solved.poses.map(p => [p.id, p]));
      warmBodies = warmBodies.map(b => {
        const p = pm.get(b.id)!;
        return { ...b, position: [...p.position], rotation: [...p.rotation] };
      });
    }
    prevWarm = warmBodies;
  }

  diagnostics.push({
    code: 'NO_CONTACT',
    severity: 'info',
    message: `No physical contact occurred across ${driverParam} in [${startVal}, ${endVal}] (min clearance ${minClearanceOverall.toFixed(6)} mm).`,
  });
  return {
    ok: true,
    status: 'no-contact',
    stopped: false,
    driverParameter: driverParam,
    stopValue: endVal,
    ...(driverParam === 'angleDeg' ? { stopAngleRad: (endVal * Math.PI) / 180 } : {}),
    contactPair: closestOverall?.pair ?? null,
    contactPoint: closestOverall?.contactPoint ?? null,
    contactNormal: closestOverall?.contactNormal ?? null,
    signedClearanceMm: minClearanceOverall,
    interferenceVolumeMm3: 0,
    poses: prevPoses,
    steps: sweepSteps,
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Cam-Follower 1-Revolution Physical Contact Sweep Solver
// ---------------------------------------------------------------------------

/**
 * Solve a cam-follower contact sweep (e.g. 0..360 deg full revolution): at each cam angle,
 * finds the exact non-penetrating follower coordinate (`positionMm` or `angleDeg`) maintaining
 * physical surface contact against the cam's exact B-Rep geometry (cylindrical or NURBS lobe).
 * Never throws on non-finite, degenerate, or non-contacting inputs.
 */
export function solveCamFollowerContactSweep(
  input: CamFollowerSweepInput & { readonly allowDisengagement?: boolean },
): CamFollowerSweepResult {
  const diagnostics: ContactDiagnostic[] = [];
  const fail = (status: CamFollowerSweepResult['status'], diag: ContactDiagnostic): CamFollowerSweepResult => ({
    ok: status === 'disabled' || status === 'no-contact',
    status,
    steps: [],
    minFollowerValue: 0,
    maxFollowerValue: 0,
    totalLift: 0,
    maxPressureAngleDeg: 0,
    maxInterferenceVolumeMm3: 0,
    diagnostics: [...diagnostics, diag],
  });

  if (!input) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'Missing cam-follower sweep input.' });
  }
  if (input.doc && !input.doc.contactSets?.enabled) {
    return fail('disabled', {
      code: 'CONTACT_SETS_DISABLED',
      severity: 'info',
      message: 'Document contactSets are disabled.',
    });
  }
  if (
    !Array.isArray(input.followerRange)
    || input.followerRange.length !== 2
    || !isFiniteNumber(input.followerRange[0])
    || !isFiniteNumber(input.followerRange[1])
    || input.followerRange[0] === input.followerRange[1]
  ) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'followerRange must be two distinct finite numbers [min, max].' });
  }
  const [camStart, camEnd] = input.camAngleRangeDeg ?? [0, 360];
  if (!isFiniteNumber(camStart) || !isFiniteNumber(camEnd)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'camAngleRangeDeg must contain finite numbers.' });
  }
  const totalSteps = input.steps ?? 72;
  if (!isFiniteNumber(totalSteps) || totalSteps < 1 || !Number.isInteger(totalSteps)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'steps must be a positive integer.' });
  }
  const clearanceMm = input.clearanceMm ?? input.doc?.contactSets?.clearanceMm ?? 0;
  if (!isFiniteNumber(clearanceMm) || clearanceMm < 0) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'clearanceMm must be a finite number >= 0.' });
  }
  const fTol = input.followerTolerance ?? 1e-7;
  if (!isFiniteNumber(fTol) || !(fTol > 0)) {
    return fail('invalid', { code: 'NON_FINITE_INPUT', severity: 'error', message: 'followerTolerance must be a finite positive number.' });
  }

  const mechDiag = validateMechanismBodiesAndJoints(input.bodies, input.joints);
  if (mechDiag) return fail('invalid', mechDiag);

  const camJoint = input.joints.find(j => j.id === input.camJointId);
  const followerJoint = input.joints.find(j => j.id === input.followerJointId);
  if (!camJoint || !followerJoint) {
    return fail('invalid', {
      code: 'DEGENERATE_GEOMETRY',
      severity: 'error',
      message: `Cam joint "${input.camJointId}" or follower joint "${input.followerJointId}" not found.`,
    });
  }

  if (input.camBodyId === input.followerBodyId) {
    return fail('invalid', {
      code: 'INVALID_CONTACT_PAIR',
      severity: 'error',
      message: 'camBodyId and followerBodyId must be distinct bodies.',
    });
  }

  if (input.doc) {
    const activePairs = resolveActiveContactPairs(input.doc, input.bodies.map(b => b.id));
    const camPairKey = canonicalContactPairKey(input.camBodyId, input.followerBodyId);
    if (!activePairs.some(([a, b]) => canonicalContactPairKey(a, b) === camPairKey)) {
      return fail('no-contact', {
        code: 'NO_CONTACT',
        severity: 'info',
        pair: [input.camBodyId, input.followerBodyId],
        message: `Contact pair ["${input.camBodyId}", "${input.followerBodyId}"] is not active in document contactSets.`,
      });
    }
  }

  const camGeom = input.geometries.find(g => g.id === input.camBodyId);
  const folGeom = input.geometries.find(g => g.id === input.followerBodyId);
  if (!camGeom || !folGeom) {
    return fail('invalid', {
      code: 'UNKNOWN_BODY',
      severity: 'error',
      message: 'Missing B-Rep geometry for camBodyId or followerBodyId.',
    });
  }
  const prepCam = prepareContactBody(input.camBodyId, camGeom.brep);
  const prepFol = prepareContactBody(input.followerBodyId, folGeom.brep);
  if (!prepCam || !prepFol) {
    return fail('invalid', {
      code: 'DEGENERATE_GEOMETRY',
      severity: 'error',
      message: 'Cam or follower B-Rep geometry is degenerate.',
    });
  }

  const [fMin, fMax] = input.followerRange;
  const lowBound = Math.min(fMin, fMax);
  const highBound = Math.max(fMin, fMax);
  const fullSpan = highBound - lowBound;

  const directPoser = tryBuildDirectCamFollowerPoser(
    input.bodies,
    input.joints,
    input.camBodyId,
    input.followerBodyId,
    input.camJointId,
    input.followerJointId,
    input.followerParameter,
    input.solveOptions,
  );

  interface ProbeResult {
    readonly val: number;
    readonly solved: MechanismSolveResult | null;
    readonly ev: ContactPairEvaluation;
  }

  const evalAt = (warm: readonly MechanismBody[], camAngleDeg: number, followerVal: number): ProbeResult => {
    if (directPoser) {
      const { camPose, folPose } = directPoser.evalPosesFast(camAngleDeg, followerVal);
      const ev = evaluateBrepContactPair(prepCam, camPose, prepFol, folPose);
      return { val: followerVal, solved: null, ev };
    }
    const stepJoints = input.joints.map((j) => {
      if (j.id === input.camJointId) return { ...j, angleDeg: camAngleDeg };
      if (j.id === input.followerJointId) {
        return input.followerParameter === 'positionMm'
          ? { ...j, positionMm: followerVal }
          : { ...j, angleDeg: followerVal };
      }
      return j;
    });
    const solved = solveClosedLoopMechanism(warm, stepJoints, input.solveOptions);
    const poseCam = poseOfBody(solved.poses, input.camBodyId)!;
    const poseFol = poseOfBody(solved.poses, input.followerBodyId)!;
    const ev = evaluateBrepContactPair(prepCam, poseCam, prepFol, poseFol);
    return { val: followerVal, solved, ev };
  };

  const resolveSolved = (probeSolved: MechanismSolveResult | null, camAngleDeg: number, followerVal: number): MechanismSolveResult =>
    probeSolved ?? directPoser!.materializeSolved(camAngleDeg, followerVal);

  const folBaseBodyId = followerJoint.bodyA === input.followerBodyId ? followerJoint.bodyB : followerJoint.bodyA;

  let warmBodies: MechanismBody[] = input.bodies.map(b => ({ ...b, position: [...b.position], rotation: [...b.rotation] }));
  const steps: CamFollowerSweepStep[] = [];
  let minVal = Infinity;
  let maxVal = -Infinity;
  let maxPressureAngleDeg = 0;
  let maxInterferenceVolumeMm3 = 0;

  let prevVal1: number | null = null;
  let prevVal2: number | null = null;
  let prevVal3: number | null = null;
  // Direction sign from penetrating bound toward separated bound (+1 if lowBound penetrates, -1 if highBound penetrates)
  let sepDirSign = fMax >= fMin ? 1 : -1;

  for (let i = 0; i <= totalSteps; i++) {
    const u = i / totalSteps;
    const camAngleDeg = camStart + (camEnd - camStart) * u;

    let loVal = fMin;
    let hiVal = fMax;
    let gLo = 0;
    let gHi = 0;
    let hiSolved: MechanismSolveResult | null = null;
    let hiEval: ContactPairEvaluation | null = null;
    let bracketed = false;

    // Continuity warm-bracketing around secant / 3-point quadratic prediction for step i > 0
    if (prevVal1 !== null) {
      let pred = prevVal1;
      if (prevVal2 !== null) {
        const d1 = prevVal1 - prevVal2;
        if (prevVal3 !== null) {
          const d2 = d1 - (prevVal2 - prevVal3);
          pred = Math.abs(d2) <= 1.5 * Math.abs(d1) + 0.04 * fullSpan
            ? prevVal1 + d1 + 0.5 * d2
            : prevVal1 + d1;
        } else {
          pred = prevVal1 + d1;
        }
      }
      pred = clamp(pred, lowBound, highBound);
      const stepDelta = Math.abs(pred - prevVal1);
      let halfW = Math.max(0.45 * stepDelta, 0.008 * fullSpan, 1e-3);
      let curPenVal = clamp(pred - sepDirSign * halfW, lowBound, highBound);
      let curSepVal = clamp(pred + sepDirSign * halfW, lowBound, highBound);

      if (Math.abs(curSepVal - curPenVal) > fTol) {
        let pProbe = evalAt(warmBodies, camAngleDeg, curPenVal);
        let sProbe = evalAt(warmBodies, camAngleDeg, curSepVal);
        let gp = pProbe.ev.signedClearanceMm - clearanceMm;
        let gs = sProbe.ev.signedClearanceMm - clearanceMm;

        // Expand outward (2.5x per step) toward whichever side has not yet crossed zero,
        // keeping the tightest adjacent sign-change sub-interval — but abort to the 24-probe
        // outermost inward scan before a multi-step expansion (exp >= 1) makes a stride wider
        // than fullSpan / 6 that could leap over a thin overhanging lobe or interior air gap.
        const maxExpandStride = fullSpan / 6;
        for (let exp = 0; exp < 5 && !(gp < 0 && gs >= 0) && !(gs < 0 && gp >= 0); exp++) {
          halfW = Math.min(fullSpan, halfW * 2.5);
          if (gp >= 0 && gs >= 0) {
            const nextPen = clamp(pred - sepDirSign * halfW, lowBound, highBound);
            const stride = Math.abs(nextPen - curPenVal);
            if (stride <= 1e-12 || (exp >= 1 && stride > maxExpandStride)) break;
            const nextProbe = evalAt(warmBodies, camAngleDeg, nextPen);
            const gNext = nextProbe.ev.signedClearanceMm - clearanceMm;
            if (gNext < 0) {
              loVal = nextPen;
              hiVal = curPenVal;
              gLo = gNext;
              gHi = gp;
              hiSolved = pProbe.solved;
              hiEval = pProbe.ev;
              bracketed = true;
              break;
            }
            curPenVal = nextPen;
            pProbe = nextProbe;
            gp = gNext;
          } else if (gp < 0 && gs < 0) {
            const nextSep = clamp(pred + sepDirSign * halfW, lowBound, highBound);
            const stride = Math.abs(nextSep - curSepVal);
            if (stride <= 1e-12 || (exp >= 1 && stride > maxExpandStride)) break;
            const nextProbe = evalAt(warmBodies, camAngleDeg, nextSep);
            const gNext = nextProbe.ev.signedClearanceMm - clearanceMm;
            if (gNext >= 0) {
              loVal = curSepVal;
              hiVal = nextSep;
              gLo = gs;
              gHi = gNext;
              hiSolved = nextProbe.solved;
              hiEval = nextProbe.ev;
              bracketed = true;
              break;
            }
            curSepVal = nextSep;
            sProbe = nextProbe;
            gs = gNext;
          }
        }

        if (!bracketed) {
          if (gp < 0 && gs >= 0) {
            loVal = curPenVal;
            hiVal = curSepVal;
            gLo = gp;
            gHi = gs;
            hiSolved = sProbe.solved;
            hiEval = sProbe.ev;
            bracketed = true;
          } else if (gs < 0 && gp >= 0) {
            loVal = curSepVal;
            hiVal = curPenVal;
            gLo = gs;
            gHi = gp;
            hiSolved = pProbe.solved;
            hiEval = pProbe.ev;
            bracketed = true;
          }
        }
      }
    }

    // Full-range fallback bracketing on step 0 or discontinuous / multi-lobe jump
    const fallbackGrid: ProbeResult[] = [];
    if (!bracketed) {
      const atMin = evalAt(warmBodies, camAngleDeg, fMin);
      const atMax = evalAt(warmBodies, camAngleDeg, fMax);
      fallbackGrid.push(atMin, atMax);
      const gMin0 = atMin.ev.signedClearanceMm - clearanceMm;
      const gMax0 = atMax.ev.signedClearanceMm - clearanceMm;

      if (gMin0 >= 0 || gMax0 >= 0) {
        // Scan INWARD from the retracted/separated bound toward the approaching bound even when
        // the opposite bound penetrates so the outermost physical envelope contact is always
        // bracketed first on a tight [probeVal, lastSepVal] interval (never bisecting into an
        // interior pocket or overhang air gap).
        const probeN = 24;
        const sepAtMax = gMax0 >= 0 && (gMin0 < 0 || fMax >= fMin);
        const sepEnd = sepAtMax ? fMax : fMin;
        const penEnd = sepAtMax ? fMin : fMax;
        const penG = sepAtMax ? gMin0 : gMax0;
        let lastSepProbe = sepAtMax ? atMax : atMin;
        let lastSepG = sepAtMax ? gMax0 : gMin0;
        for (let p = 1; p < probeN; p++) {
          const probeVal = sepEnd + ((penEnd - sepEnd) * p) / probeN;
          const probe = evalAt(warmBodies, camAngleDeg, probeVal);
          fallbackGrid.push(probe);
          const gProbe = probe.ev.signedClearanceMm - clearanceMm;
          if (gProbe < 0) {
            loVal = probeVal;
            hiVal = lastSepProbe.val;
            gLo = gProbe;
            gHi = lastSepG;
            hiSolved = lastSepProbe.solved;
            hiEval = lastSepProbe.ev;
            sepDirSign = Math.sign(hiVal - loVal) || 1;
            bracketed = true;
            break;
          }
          lastSepProbe = probe;
          lastSepG = gProbe;
        }
        if (!bracketed && penG < 0) {
          loVal = penEnd;
          hiVal = lastSepProbe.val;
          gLo = penG;
          gHi = lastSepG;
          hiSolved = lastSepProbe.solved;
          hiEval = lastSepProbe.ev;
          sepDirSign = Math.sign(hiVal - loVal) || 1;
          bracketed = true;
        }
      }
    }

    if (!bracketed || !hiEval) {
      if (input.allowDisengagement === true) {
        const atFMin = fallbackGrid.find(s => s.val === fMin);
        let resting = atFMin && atFMin.ev.signedClearanceMm >= clearanceMm && !atFMin.ev.penetrating
          ? atFMin
          : null;
        if (!resting) {
          for (const sample of fallbackGrid) {
            if (sample.ev.signedClearanceMm >= 0 && !sample.ev.penetrating) {
              if (!resting || sample.ev.signedClearanceMm > resting.ev.signedClearanceMm) {
                resting = sample;
              }
            }
          }
        }
        if (resting) {
          const restingSolved = resolveSolved(resting.solved, camAngleDeg, resting.val);
          const folBasePose = poseOfBody(restingSolved.poses, folBaseBodyId);
          const folKin = followerKinematicsAtContact(followerJoint, folBasePose, resting.ev.contactPoint, input.followerBodyId);
          const cosAlpha = clamp(Math.abs(dot(resting.ev.contactNormal, folKin.travelDirW)), 0, 1);
          const pressureAngleDeg = (Math.acos(cosAlpha) * 180) / Math.PI;
          if (pressureAngleDeg > maxPressureAngleDeg) maxPressureAngleDeg = pressureAngleDeg;

          if (resting.val < minVal) minVal = resting.val;
          if (resting.val > maxVal) maxVal = resting.val;

          const stepInterference = input.verifyInterferenceVolume ? 0 : undefined;
          steps.push({
            stepIndex: i,
            camAngleDeg,
            followerValue: resting.val,
            contactPoint: resting.ev.contactPoint,
            contactNormal: resting.ev.contactNormal,
            pressureAngleDeg,
            signedClearanceMm: resting.ev.signedClearanceMm,
            ...(stepInterference !== undefined ? { interferenceVolumeMm3: stepInterference } : {}),
            poses: restingSolved.poses,
          });
          diagnostics.push({
            code: 'NO_CONTACT',
            severity: 'info',
            stepIndex: i,
            pair: [input.camBodyId, input.followerBodyId],
            message: `Follower disengaged at camAngleDeg=${camAngleDeg.toFixed(2)}; holding non-penetrating resting value ${resting.val.toFixed(6)}.`,
          });
          prevVal1 = null;
          prevVal2 = null;
          prevVal3 = null;
          if (!directPoser && restingSolved.converged) {
            const pm = new Map(restingSolved.poses.map(p => [p.id, p]));
            warmBodies = warmBodies.map(b => {
              const p = pm.get(b.id)!;
              return { ...b, position: [...p.position], rotation: [...p.rotation] };
            });
          }
          continue;
        }
      }
      return fail('no-contact', {
        code: 'NO_CONTACT',
        severity: 'warning',
        stepIndex: i,
        pair: [input.camBodyId, input.followerBodyId],
        message: `Follower range [${fMin}, ${fMax}] does not bracket contact at camAngleDeg=${camAngleDeg.toFixed(2)}.`,
      });
    }

    // Invariant: loVal has gLo < 0 (penetrating), hiVal has gHi >= 0 (non-penetrating), and hiSolved/hiEval match hiVal.
    let wLo = gLo;
    let wHi = gHi;
    let stagnantSide: -1 | 0 | 1 = 0;

    for (let iter = 0; iter < 56; iter++) {
      const bracketSpan = Math.abs(hiVal - loVal);
      if (bracketSpan <= fTol && gHi >= 0 && gHi <= 1e-6) break;
      if (gHi >= 0 && gHi <= Math.min(1e-8, fTol * 0.1) && bracketSpan <= 0.1 * fullSpan) break;
      if (bracketSpan <= fTol * 0.1) break;

      let midVal = 0.5 * (loVal + hiVal);
      if (wLo < 0 && wHi > 0 && Math.abs(wHi - wLo) > 1e-12) {
        const sec = loVal + (hiVal - loVal) * (-wLo / (wHi - wLo)) + sepDirSign * (fTol * 0.05);
        const guard = Math.min(0.02 * bracketSpan, Math.max(fTol * 0.25, 1e-9 * bracketSpan));
        const a = Math.min(loVal, hiVal) + guard;
        const b = Math.max(loVal, hiVal) - guard;
        midVal = a <= b ? clamp(sec, a, b) : 0.5 * (loVal + hiVal);
      }

      const mid = evalAt(warmBodies, camAngleDeg, midVal);
      const gMid = mid.ev.signedClearanceMm - clearanceMm;
      if (gMid >= 0) {
        hiVal = midVal;
        gHi = gMid;
        wHi = gMid;
        if (stagnantSide === 1) wLo *= 0.5;
        stagnantSide = 1;
        hiSolved = mid.solved;
        hiEval = mid.ev;
      } else {
        loVal = midVal;
        gLo = gMid;
        wLo = gMid;
        if (stagnantSide === -1) wHi *= 0.5;
        stagnantSide = -1;
      }
    }

    const bestSolved = resolveSolved(hiSolved, camAngleDeg, hiVal);
    const bestEval = hiEval;

    // Follower instantaneous travel direction in world space (handles both slider and revolute rocker-arm followers)
    const folBasePose = poseOfBody(bestSolved.poses, folBaseBodyId);
    const folKin = followerKinematicsAtContact(followerJoint, folBasePose, bestEval.contactPoint, input.followerBodyId);
    const cosAlpha = clamp(Math.abs(dot(bestEval.contactNormal, folKin.travelDirW)), 0, 1);
    const pressureAngleDeg = (Math.acos(cosAlpha) * 180) / Math.PI;
    if (pressureAngleDeg > maxPressureAngleDeg) maxPressureAngleDeg = pressureAngleDeg;

    let stepInterference: number | undefined;
    if (input.verifyInterferenceVolume) {
      if (bestEval.signedClearanceMm < -1e-7 || bestEval.penetrating) {
        const pCam = poseOfBody(bestSolved.poses, input.camBodyId)!;
        const pFol = poseOfBody(bestSolved.poses, input.followerBodyId)!;
        stepInterference = measureBrepInterferenceVolumeMm3(prepCam.brep, pCam, prepFol.brep, pFol);
      } else {
        stepInterference = 0;
      }
      if (stepInterference > maxInterferenceVolumeMm3) maxInterferenceVolumeMm3 = stepInterference;
    }

    if (hiVal < minVal) minVal = hiVal;
    if (hiVal > maxVal) maxVal = hiVal;

    steps.push({
      stepIndex: i,
      camAngleDeg,
      followerValue: hiVal,
      contactPoint: bestEval.contactPoint,
      contactNormal: bestEval.contactNormal,
      pressureAngleDeg,
      signedClearanceMm: bestEval.signedClearanceMm,
      ...(stepInterference !== undefined ? { interferenceVolumeMm3: stepInterference } : {}),
      poses: bestSolved.poses,
    });

    prevVal3 = prevVal2;
    prevVal2 = prevVal1;
    prevVal1 = hiVal;

    if (!directPoser && bestSolved.converged) {
      const pm = new Map(bestSolved.poses.map(p => [p.id, p]));
      warmBodies = warmBodies.map(b => {
        const p = pm.get(b.id)!;
        return { ...b, position: [...p.position], rotation: [...p.rotation] };
      });
    }
  }

  return {
    ok: true,
    status: 'solved',
    steps,
    minFollowerValue: minVal,
    maxFollowerValue: maxVal,
    totalLift: maxVal - minVal,
    maxPressureAngleDeg,
    maxInterferenceVolumeMm3,
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Motion Reaction Force Equilibrium & CAE Load Case Serializer
// ---------------------------------------------------------------------------

function toLocalLoadVector(pose: ContactPose, world: MotionCaeLoadVector): MotionCaeLoadVector {
  return {
    ...world,
    applicationPointMM: toLocalPoint(pose, world.applicationPointMM),
    forceN: toLocalDir(pose, world.forceN),
    ...(world.momentNMM ? { momentNMM: toLocalDir(pose, world.momentNMM) } : {}),
    ...(world.contactNormal ? { contactNormal: safeUnit(toLocalDir(pose, world.contactNormal)) } : {}),
  };
}

/**
 * Compute quasi-static/dynamic joint & contact reaction forces from a solved contact-stop or
 * cam-follower study and serialize the requested step (or peak reaction instant) into a
 * `@barocss/cad-cae` `MotionCaeLoadCase` ready for static FEA and fatigue evaluation.
 */
export function buildMotionLoadCaseFromContactStudy(
  spec: ContactStopLoadSpec | CamFollowerLoadSpec,
  options: { readonly selectionMode?: MotionLoadSelectionMode; readonly stepIndex?: number } = {},
): MotionLoadCaseBuildResult {
  const diagnostics: ContactDiagnostic[] = [];
  const selectionMode: MotionLoadSelectionMode = options.selectionMode ?? 'peak-contact';

  const fail = (diag: ContactDiagnostic): MotionLoadCaseBuildResult => ({
    ok: false,
    loadCase: null,
    reactionHistory: [],
    contactForceHistoryN: [],
    jointReactionHistoryN: [],
    diagnostics: [...diagnostics, diag],
  });

  if (!spec || typeof spec.targetBodyId !== 'string' || !spec.targetBodyId.trim()) {
    return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'targetBodyId must be a non-empty string.' });
  }
  const mu = spec.frictionCoefficient ?? 0;
  if (!isFiniteNumber(mu) || mu < 0) {
    return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'frictionCoefficient must be a finite number >= 0.' });
  }

  const reactionHistory: MotionReactionStep[] = [];

  if (spec.kind === 'contact-stop') {
    if (!isFiniteNumber(spec.actuatorLoad)) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'actuatorLoad must be a finite number.' });
    }
    if (!spec.sweep.ok || !spec.sweep.stopped || !spec.sweep.contactPair || !spec.sweep.contactPoint || !spec.sweep.contactNormal) {
      return fail({
        code: 'NO_CONTACT',
        severity: 'warning',
        message: 'Contact-stop sweep did not produce an active contact stop to serialize.',
      });
    }
    const targetPose = poseOfBody(spec.sweep.poses, spec.targetBodyId);
    if (!targetPose) {
      return fail({ code: 'UNKNOWN_BODY', severity: 'error', message: `Target body "${spec.targetBodyId}" not found in sweep poses.` });
    }
    const jointHostPose = poseOfBody(spec.sweep.poses, spec.supportJoint.bodyA) ?? targetPose;
    const jointOriginW = toWorldPoint(jointHostPose, spec.supportJoint.frameA.origin);
    const jointAxisW = safeUnit(toWorldDir(jointHostPose, spec.supportJoint.frameA.zAxis));

    const isTargetA = spec.sweep.contactPair[0] === spec.targetBodyId;
    const isTargetB = spec.sweep.contactPair[1] === spec.targetBodyId;
    if (!isTargetA && !isTargetB) {
      return fail({
        code: 'UNKNOWN_BODY',
        severity: 'error',
        message: `Target body "${spec.targetBodyId}" is not part of contact pair [${spec.sweep.contactPair[0]}, ${spec.sweep.contactPair[1]}].`,
      });
    }

    const normalIntoTarget = isTargetA ? scale(spec.sweep.contactNormal, -1) : spec.sweep.contactNormal;
    const rArm = sub(spec.sweep.contactPoint, jointOriginW);
    const isRotational = spec.supportJoint.kind === 'revolute' || spec.supportJoint.kind === 'cylindrical';

    const loadSign = Math.sign(spec.actuatorLoad) || 1;
    const rawMotion = isRotational
      ? cross(scale(jointAxisW, loadSign), rArm)
      : scale(jointAxisW, loadSign);
    const motionDir = len(rawMotion) > 1e-12 ? safeUnit(rawMotion) : ([0, 0, 0] as Vec3);
    const tangentRaw = sub(motionDir, scale(normalIntoTarget, dot(motionDir, normalIntoTarget)));
    const tangentDir = len(tangentRaw) > 1e-9 ? scale(safeUnit(tangentRaw), -1) : ([0, 0, 0] as Vec3);
    const unitContactDir = add(normalIntoTarget, scale(tangentDir, mu));

    let normalMag = 0;
    if (isRotational) {
      const normalArm = Math.abs(dot(cross(rArm, normalIntoTarget), jointAxisW));
      const effectiveArm = Math.abs(dot(cross(rArm, unitContactDir), jointAxisW));
      if (effectiveArm <= 1e-6) {
        return fail({
          code: mu > 0 && normalArm > 1e-6 ? 'SELF_LOCKING_FRICTION' : 'DEGENERATE_GEOMETRY',
          severity: 'error',
          message: mu > 0 && normalArm > 1e-6
            ? 'Contact stop is self-locking under friction (zero net resisting moment arm).'
            : 'Contact normal passes through the rotational pivot axis (zero moment arm).',
        });
      }
      normalMag = Math.abs(spec.actuatorLoad) / effectiveArm;
    } else {
      const normalProj = Math.abs(dot(normalIntoTarget, jointAxisW));
      const effectiveProj = Math.abs(dot(unitContactDir, jointAxisW));
      if (effectiveProj <= 1e-6) {
        return fail({
          code: mu > 0 && normalProj > 1e-6 ? 'SELF_LOCKING_FRICTION' : 'DEGENERATE_GEOMETRY',
          severity: 'error',
          message: mu > 0 && normalProj > 1e-6
            ? 'Contact stop is self-locking under friction (zero net axial resistance).'
            : 'Contact normal is perpendicular to slider actuator axis.',
        });
      }
      normalMag = Math.abs(spec.actuatorLoad) / effectiveProj;
    }

    const contactForceW = scale(unitContactDir, normalMag);
    const appliedExtW: Vec3 = spec.supportJoint.kind === 'slider'
      ? scale(jointAxisW, spec.actuatorLoad)
      : [0, 0, 0];
    const jointReactionW = scale(add(contactForceW, appliedExtW), -1);
    const jointMomentW = scale(cross(rArm, contactForceW), -1);

    const worldLoads: MotionCaeLoadVector[] = [
      {
        id: 'contact_stop_reaction',
        kind: 'contact',
        label: `Contact reaction (${spec.sweep.contactPair[0]} <-> ${spec.sweep.contactPair[1]})`,
        applicationPointMM: spec.sweep.contactPoint,
        forceN: contactForceW,
        contactNormal: normalIntoTarget,
        pair: spec.sweep.contactPair,
      },
      {
        id: `joint_reaction_${spec.supportJoint.id}`,
        kind: 'joint',
        label: `Joint reaction (${spec.supportJoint.id})`,
        applicationPointMM: jointOriginW,
        forceN: jointReactionW,
        momentNMM: jointMomentW,
        jointId: spec.supportJoint.id,
      },
    ];
    if (len(appliedExtW) > 1e-9) {
      worldLoads.push({
        id: `actuator_${spec.supportJoint.id}`,
        kind: 'external',
        label: `Actuator drive (${spec.supportJoint.id})`,
        applicationPointMM: jointOriginW,
        forceN: appliedExtW,
        jointId: spec.supportJoint.id,
      });
    }

    const netForce = worldLoads.reduce<Vec3>((acc, l) => add(acc, l.forceN), [0, 0, 0]);
    const localLoads = worldLoads.map(l => toLocalLoadVector(targetPose, l));
    const stepIdx = Math.max(0, spec.sweep.steps.length - 1);

    reactionHistory.push({
      stepIndex: stepIdx,
      driverValues: { [spec.supportJoint.id]: spec.sweep.stopValue },
      contactForceMagnitudeN: len(contactForceW),
      jointReactionMagnitudeN: len(jointReactionW),
      worldLoads,
      localLoads,
      netForceImbalanceN: len(netForce),
      bodyPose: {
        positionMM: targetPose.position,
        rotationDeg: eulerOf(targetPose.matrix),
      },
    });
  } else {
    // Cam-follower quasi-static + optional inertial reaction history over all sweep steps
    if (!spec.sweep.ok || spec.sweep.steps.length === 0) {
      return fail({ code: 'NO_CONTACT', severity: 'warning', message: 'Cam-follower sweep has no solved steps.' });
    }
    if (!isFiniteNumber(spec.springPreloadN) || spec.springPreloadN < 0) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'springPreloadN must be a finite number >= 0.' });
    }
    const stiffness = spec.springStiffnessNPerMm ?? 0;
    if (!isFiniteNumber(stiffness) || stiffness < 0) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'springStiffnessNPerMm must be a finite number >= 0.' });
    }
    const massKg = spec.followerMassKg ?? 0;
    const omega = spec.camAngularSpeedRadPerS ?? 0;
    if (!isFiniteNumber(massKg) || massKg < 0 || !isFiniteNumber(omega)) {
      return fail({ code: 'NON_FINITE_INPUT', severity: 'error', message: 'followerMassKg and camAngularSpeedRadPerS must be finite.' });
    }

    const nSteps = spec.sweep.steps.length;
    const isPeriodic360 =
      nSteps >= 3
      && Math.abs(Math.abs(spec.sweep.steps[nSteps - 1].camAngleDeg - spec.sweep.steps[0].camAngleDeg) - 360) < 1e-3;
    const minLift = spec.sweep.minFollowerValue;
    const isTargetFollower = spec.targetBodyId === spec.followerBodyId;
    const isTargetCam = spec.targetBodyId === spec.camBodyId;
    if (!isTargetFollower && !isTargetCam) {
      return fail({
        code: 'UNKNOWN_BODY',
        severity: 'error',
        message: `targetBodyId "${spec.targetBodyId}" must match camBodyId ("${spec.camBodyId}") or followerBodyId ("${spec.followerBodyId}").`,
      });
    }

    const neighborSampleWindow = (idx: number) => {
      const degToRad = Math.PI / 180;
      const s = spec.sweep.steps;
      if (idx > 0 && idx < nSteps - 1) {
        return {
          sPrev: s[idx - 1].followerValue,
          sMid: s[idx].followerValue,
          sNext: s[idx + 1].followerValue,
          hPrev: (s[idx].camAngleDeg - s[idx - 1].camAngleDeg) * degToRad,
          hNext: (s[idx + 1].camAngleDeg - s[idx].camAngleDeg) * degToRad,
          at: 'mid' as const,
        };
      }
      if (isPeriodic360) {
        return {
          sPrev: s[nSteps - 2].followerValue,
          sMid: s[idx].followerValue,
          sNext: s[1].followerValue,
          hPrev: (s[nSteps - 1].camAngleDeg - s[nSteps - 2].camAngleDeg) * degToRad,
          hNext: (s[1].camAngleDeg - s[0].camAngleDeg) * degToRad,
          at: 'mid' as const,
        };
      }
      if (idx === 0) {
        return {
          sPrev: s[0].followerValue,
          sMid: s[1].followerValue,
          sNext: s[2].followerValue,
          hPrev: (s[1].camAngleDeg - s[0].camAngleDeg) * degToRad,
          hNext: (s[2].camAngleDeg - s[1].camAngleDeg) * degToRad,
          at: 'start' as const,
        };
      }
      return {
        sPrev: s[nSteps - 3].followerValue,
        sMid: s[nSteps - 2].followerValue,
        sNext: s[nSteps - 1].followerValue,
        hPrev: (s[nSteps - 2].camAngleDeg - s[nSteps - 3].camAngleDeg) * degToRad,
        hNext: (s[nSteps - 1].camAngleDeg - s[nSteps - 2].camAngleDeg) * degToRad,
        at: 'end' as const,
      };
    };

    const firstDiffPerRad = (idx: number): number => {
      if (nSteps < 2) return 0;
      const degToRad = Math.PI / 180;
      if (nSteps === 2) {
        const dh = (spec.sweep.steps[1].camAngleDeg - spec.sweep.steps[0].camAngleDeg) * degToRad;
        return Math.abs(dh) > 1e-9 ? (spec.sweep.steps[1].followerValue - spec.sweep.steps[0].followerValue) / dh : 0;
      }
      const w = neighborSampleWindow(idx);
      if (Math.abs(w.hPrev) <= 1e-9 || Math.abs(w.hNext) <= 1e-9 || Math.abs(w.hPrev + w.hNext) <= 1e-9) return 0;
      if (w.at === 'mid') {
        return (w.hPrev * w.hPrev * (w.sNext - w.sMid) + w.hNext * w.hNext * (w.sMid - w.sPrev))
          / (w.hPrev * w.hNext * (w.hPrev + w.hNext));
      }
      if (w.at === 'start') {
        const h1 = w.hPrev;
        const h2 = w.hPrev + w.hNext;
        return (-(2 * h1 + w.hNext) / (h1 * h2)) * w.sPrev
          + (h2 / (h1 * w.hNext)) * w.sMid
          - (h1 / (w.hNext * h2)) * w.sNext;
      }
      const h1 = w.hNext;
      const h2 = w.hPrev + w.hNext;
      return (h1 / (w.hPrev * h2)) * w.sPrev
        - (h2 / (w.hPrev * h1)) * w.sMid
        + ((2 * h1 + w.hPrev) / (h1 * h2)) * w.sNext;
    };

    const secondDiffPerRad2 = (idx: number): number => {
      if (nSteps < 3) return 0;
      const w = neighborSampleWindow(idx);
      if (Math.abs(w.hPrev) <= 1e-9 || Math.abs(w.hNext) <= 1e-9 || Math.abs(w.hPrev + w.hNext) <= 1e-9) return 0;
      return (2 * ((w.sNext - w.sMid) / w.hNext - (w.sMid - w.sPrev) / w.hPrev)) / (w.hPrev + w.hNext);
    };

    const sweepRotSign = Math.abs(omega) > 1e-12
      ? Math.sign(omega)
      : (nSteps >= 2 && spec.sweep.steps[nSteps - 1].camAngleDeg < spec.sweep.steps[0].camAngleDeg ? -1 : 1);

    for (let i = 0; i < nSteps; i++) {
      const st = spec.sweep.steps[i];
      const targetPose = poseOfBody(st.poses, spec.targetBodyId);
      const folBasePose = poseOfBody(st.poses, spec.followerJoint.bodyA);
      const camBasePose = poseOfBody(st.poses, spec.camJoint.bodyA);
      if (!targetPose || !folBasePose || !camBasePose) continue;

      const folKin = followerKinematicsAtContact(spec.followerJoint, folBasePose, st.contactPoint);
      const travelDirW = folKin.travelDirW;
      const folGuideOriginW = folKin.jointOriginW;
      const camPivotW = toWorldPoint(camBasePose, spec.camJoint.frameA.origin);
      const camAxisW = safeUnit(toWorldDir(camBasePose, spec.camJoint.frameA.zAxis));

      const degToRad = Math.PI / 180;
      const leverMm = Math.max(folKin.leverArmMm, 1e-6);

      // Follower linear lift & acceleration at contact point (for slider in mm, for revolute arc lift lever * dPhi)
      let inertialForceN = 0;
      if (massKg > 0 && Math.abs(omega) > 1e-12 && nSteps >= 3) {
        const d2ValPerRad2 = secondDiffPerRad2(i);
        const d2LinearMmPerRad2 = folKin.isRevolute ? leverMm * (d2ValPerRad2 * degToRad) : d2ValPerRad2;
        const accelMPerS2 = (d2LinearMmPerRad2 * omega * omega) * 1e-3;
        inertialForceN = massKg * accelMPerS2;
      }

      const rawLiftDelta = Math.max(0, st.followerValue - minLift);
      const linearLiftMm = folKin.isRevolute ? leverMm * (rawLiftDelta * degToRad) : rawLiftDelta;
      const springForceN = spec.springPreloadN + stiffness * linearLiftMm;
      const axialRequiredN = Math.max(0, springForceN + inertialForceN);

      // Normal pointing from cam into follower
      const normalIntoFollower = dot(st.contactNormal, travelDirW) >= 0 ? st.contactNormal : scale(st.contactNormal, -1);

      // True 3D relative surface sliding velocity (per radian of cam rotation) of cam relative to follower at contactPoint
      const uCamPerRad = scale(cross(camAxisW, sub(st.contactPoint, camPivotW)), sweepRotSign);
      const dValPerRad = firstDiffPerRad(i);
      const uFolPerRad = folKin.isRevolute
        ? scale(cross(folKin.jointAxisW, sub(st.contactPoint, folGuideOriginW)), sweepRotSign * (dValPerRad * degToRad))
        : scale(travelDirW, sweepRotSign * dValPerRad);
      const uRel = sub(uCamPerRad, uFolPerRad);
      const uRelTangent = sub(uRel, scale(normalIntoFollower, dot(uRel, normalIntoFollower)));

      let tangentUnit: Vec3;
      if (len(uRelTangent) > 1e-9) {
        tangentUnit = safeUnit(uRelTangent);
      } else {
        const fallbackRaw = sub(
          scale(travelDirW, -1),
          scale(normalIntoFollower, dot(scale(travelDirW, -1), normalIntoFollower)),
        );
        tangentUnit = len(fallbackRaw) > 1e-9 ? safeUnit(fallbackRaw) : ([0, 0, 0] as Vec3);
      }

      const unitContactOnFollower = add(normalIntoFollower, scale(tangentUnit, mu));
      let denom: number;
      if (folKin.isRevolute) {
        const rFol = sub(st.contactPoint, folGuideOriginW);
        const normalSign = Math.sign(dot(cross(rFol, normalIntoFollower), folKin.jointAxisW)) || 1;
        denom = (normalSign * dot(cross(rFol, unitContactOnFollower), folKin.jointAxisW)) / leverMm;
      } else {
        denom = dot(unitContactOnFollower, travelDirW);
      }

      let normalMag: number;
      if (denom <= 1e-4) {
        diagnostics.push({
          code: 'SELF_LOCKING_FRICTION',
          severity: 'warning',
          stepIndex: st.stepIndex,
          message: `Cam-follower self-locking regime at camAngleDeg=${st.camAngleDeg.toFixed(2)} (pressure angle ${st.pressureAngleDeg.toFixed(1)} deg, mu=${mu}).`,
        });
        normalMag = axialRequiredN / 1e-4;
      } else {
        normalMag = axialRequiredN / denom;
      }

      const contactForceOnFollowerW = scale(unitContactOnFollower, normalMag);

      let worldLoads: MotionCaeLoadVector[];
      let jointReactionMag: number;
      if (isTargetFollower) {
        // On follower: 6-DOF force + moment equilibrium across contact load, spring/inertial load, and guide/pivot reaction
        const springAppPointW = folKin.isRevolute ? st.contactPoint : targetPose.position;
        const springVecW = scale(travelDirW, -axialRequiredN);
        const guideSideReactionW = scale(add(contactForceOnFollowerW, springVecW), -1);
        const mContact = cross(sub(st.contactPoint, folGuideOriginW), contactForceOnFollowerW);
        const mSpring = cross(sub(springAppPointW, folGuideOriginW), springVecW);
        const guideReactionMomentW = scale(add(mContact, mSpring), -1);
        jointReactionMag = len(guideSideReactionW);
        worldLoads = [
          {
            id: `cam_contact_step_${st.stepIndex}`,
            kind: 'contact',
            label: `Cam contact on ${spec.followerBodyId}`,
            applicationPointMM: st.contactPoint,
            forceN: contactForceOnFollowerW,
            contactNormal: normalIntoFollower,
            pair: [spec.camBodyId, spec.followerBodyId],
          },
          {
            id: `guide_reaction_${spec.followerJoint.id}`,
            kind: 'joint',
            label: `${folKin.isRevolute ? 'Follower pivot reaction' : 'Slider guide reaction'} (${spec.followerJoint.id})`,
            applicationPointMM: folGuideOriginW,
            forceN: guideSideReactionW,
            momentNMM: guideReactionMomentW,
            jointId: spec.followerJoint.id,
          },
          {
            id: `spring_preload_${spec.followerBodyId}`,
            kind: 'external',
            label: 'Follower spring & inertial load',
            applicationPointMM: springAppPointW,
            forceN: springVecW,
          },
        ];
      } else {
        // On cam: equal & opposite contact force + cam shaft bearing reaction & driving torque
        const contactForceOnCamW = scale(contactForceOnFollowerW, -1);
        const camShaftReactionW = scale(contactForceOnCamW, -1);
        const camShaftMomentW = scale(cross(sub(st.contactPoint, camPivotW), contactForceOnCamW), -1);
        jointReactionMag = len(camShaftReactionW);
        worldLoads = [
          {
            id: `follower_contact_step_${st.stepIndex}`,
            kind: 'contact',
            label: `Follower contact on ${spec.camBodyId}`,
            applicationPointMM: st.contactPoint,
            forceN: contactForceOnCamW,
            contactNormal: scale(normalIntoFollower, -1),
            pair: [spec.camBodyId, spec.followerBodyId],
          },
          {
            id: `cam_shaft_reaction_${spec.camJoint.id}`,
            kind: 'joint',
            label: `Cam shaft bearing reaction (${spec.camJoint.id})`,
            applicationPointMM: camPivotW,
            forceN: camShaftReactionW,
            momentNMM: camShaftMomentW,
            jointId: spec.camJoint.id,
          },
        ];
      }

      const netForce = worldLoads.reduce<Vec3>((acc, l) => add(acc, l.forceN), [0, 0, 0]);
      const localLoads = worldLoads.map(l => toLocalLoadVector(targetPose, l));
      reactionHistory.push({
        stepIndex: st.stepIndex,
        driverValues: { [spec.camJoint.id]: st.camAngleDeg, [spec.followerJoint.id]: st.followerValue },
        contactForceMagnitudeN: len(contactForceOnFollowerW),
        jointReactionMagnitudeN: jointReactionMag,
        worldLoads,
        localLoads,
        netForceImbalanceN: len(netForce),
        bodyPose: {
          positionMM: targetPose.position,
          rotationDeg: eulerOf(targetPose.matrix),
        },
      });
    }
  }

  if (reactionHistory.length === 0) {
    return fail({ code: 'NO_CONTACT', severity: 'warning', message: 'No motion reaction steps were produced.' });
  }

  let selected = reactionHistory[0];
  if (selectionMode === 'step') {
    const reqIdx = options.stepIndex ?? 0;
    const match = reactionHistory.find(r => r.stepIndex === reqIdx);
    if (!match) {
      return fail({
        code: 'NON_FINITE_INPUT',
        severity: 'error',
        message: `Requested stepIndex ${String(reqIdx)} was not found in motion reaction history.`,
      });
    }
    selected = match;
  } else if (selectionMode === 'peak-contact') {
    for (const r of reactionHistory) {
      if (r.contactForceMagnitudeN > selected.contactForceMagnitudeN) selected = r;
    }
  } else {
    for (const r of reactionHistory) {
      if (r.jointReactionMagnitudeN > selected.jointReactionMagnitudeN) selected = r;
    }
  }

  const contactForceHistoryN = reactionHistory.map(r => r.contactForceMagnitudeN);
  const jointReactionHistoryN = reactionHistory.map(r => r.jointReactionMagnitudeN);

  const loadCase: MotionCaeLoadCase = {
    schemaVersion: 1,
    targetBodyId: spec.targetBodyId,
    selectionMode,
    stepIndex: selected.stepIndex,
    driverValues: selected.driverValues,
    bodyPose: selected.bodyPose,
    worldLoads: selected.worldLoads,
    localLoads: selected.localLoads,
    peakContactForceN: Math.max(...contactForceHistoryN),
    peakJointReactionN: Math.max(...jointReactionHistoryN),
    netForceImbalanceN: selected.netForceImbalanceN,
    diagnostics: diagnostics.map(d => `${d.code}: ${d.message}`),
  };

  return {
    ok: true,
    loadCase,
    reactionHistory,
    contactForceHistoryN,
    jointReactionHistoryN,
    diagnostics,
  };
}
