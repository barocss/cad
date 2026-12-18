import type { MotionCaeLoadCase, MotionCaeLoadVector, MotionLoadSelectionMode } from '@barocss/cad-cae';
import { eulerOf } from '../engine/placement';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { canonicalContactPairKey } from '../doc/contactSets';
import type { ContactSetPair } from '../doc/types';
import { resolveActiveContactPairs } from './contactSets';
import { solveClosedLoopMechanism, type MechanismBody, type MechanismJoint, type MechanismSolveOptions, type SolvedBodyPose } from './mechanismSolver';
import { type ContactDiagnostic, type ContactPose, type ContactPairEvaluation, type ContactStopSweepInput, type ContactStopSweepStep, type ContactStopSweepResult, type CamFollowerSweepInput, type CamFollowerSweepStep, type CamFollowerSweepResult, type ContactStopLoadSpec, type CamFollowerLoadSpec, type MotionReactionStep, type MotionLoadCaseBuildResult, isFiniteNumber, isFiniteVec3, toWorldPoint, toWorldDir, toLocalPoint, toLocalDir, safeUnit, clamp, type PreparedContactBody } from './contactSolverGeometry';
import { prepareContactBody } from './contactSolverPairs';
import { evaluateBrepContactPair, measureBrepInterferenceVolumeMm3, poseOfBody } from './contactSolverKinematics';
export type { ContactDiagnosticCode, ContactDiagnostic, ContactBodyInput, ContactPose, ContactPairEvaluation, ContactStopDriverSpec, ContactStopSweepInput, ContactStopSweepStep, ContactStopSweepResult, CamFollowerSweepInput, CamFollowerSweepStep, CamFollowerSweepResult, ContactStopLoadSpec, CamFollowerLoadSpec, MotionReactionStep, MotionLoadCaseBuildResult, PreparedContactBody } from './contactSolverGeometry';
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

    // Detect first bracketed crossing [prevVal, val] where margin drops below 0
    if (i > 0 && margin <= 0) {
      let loVal = prevVal;
      let hiVal = val;
      let fLo = prevClearance - clearanceMm;
      let fHi = margin;
      let loWarm = prevWarm;
      let bestEval: ContactPairEvaluation | null = minEval;

      for (let iter = 0; iter < 60; iter++) {
        if (Math.abs(hiVal - loVal) <= paramTol && fLo >= 0 && fLo <= 1e-6) break;
        if (Math.abs(hiVal - loVal) <= paramTol * 0.1) break;

        // Safeguarded secant-bisection step
        let midVal = 0.5 * (loVal + hiVal);
        if (iter > 1 && fLo > 0 && fHi < 0 && Math.abs(fLo - fHi) > 1e-12) {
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
          if (midSolved.converged) {
            const pm = new Map(midSolved.poses.map(p => [p.id, p]));
            loWarm = loWarm.map(b => {
              const p = pm.get(b.id)!;
              return { ...b, position: [...p.position], rotation: [...p.rotation] };
            });
          }
          if (midEval) bestEval = midEval;
        } else {
          hiVal = midVal;
          fHi = fMid;
          if (midEval) bestEval = midEval;
        }
      }

      // Final evaluation strictly on the non-penetrating side `loVal`
      const finalSolved = solveMechanismAtDriver(loWarm, input.joints, {
        jointId: input.driver.jointId,
        parameter: driverParam,
        value: loVal,
      }, input.solveOptions);
      const { minEval: finalEval } = evaluateAllContactPairsAtPoses(activePairs, preparedById, finalSolved.poses);
      const reportEval = finalEval ?? bestEval;

      const interferenceVol = input.verifyInterferenceVolume !== false && reportEval
        ? measureBrepInterferenceVolumeMm3(
            preparedById.get(reportEval.pair[0])!.brep,
            poseOfBody(finalSolved.poses, reportEval.pair[0])!,
            preparedById.get(reportEval.pair[1])!.brep,
            poseOfBody(finalSolved.poses, reportEval.pair[1])!,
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
        poses: finalSolved.poses,
        steps: sweepSteps,
        diagnostics,
      };
    }

    prevVal = val;
    prevClearance = signedClearance;
    prevPoses = solved.poses;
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
export function solveCamFollowerContactSweep(input: CamFollowerSweepInput): CamFollowerSweepResult {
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
  const evalAt = (warm: readonly MechanismBody[], camAngleDeg: number, followerVal: number) => {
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
    return { solved, ev };
  };

  let warmBodies: MechanismBody[] = input.bodies.map(b => ({ ...b, position: [...b.position], rotation: [...b.rotation] }));
  const steps: CamFollowerSweepStep[] = [];
  let minVal = Infinity;
  let maxVal = -Infinity;
  let maxPressureAngleDeg = 0;
  let maxInterferenceVolumeMm3 = 0;

  for (let i = 0; i <= totalSteps; i++) {
    const u = i / totalSteps;
    const camAngleDeg = camStart + (camEnd - camStart) * u;

    // Bracket contact along followerRange: fMin penetrates (g < clearanceMm), fMax is separated (g >= clearanceMm).
    const atMin = evalAt(warmBodies, camAngleDeg, fMin);
    const atMax = evalAt(warmBodies, camAngleDeg, fMax);
    let gMin = atMin.ev.signedClearanceMm - clearanceMm;
    let gMax = atMax.ev.signedClearanceMm - clearanceMm;

    let loVal = fMin;
    let hiVal = fMax;

    // Handle reversed sign convention (if fMin is separated and fMax penetrates)
    if (gMin >= 0 && gMax < 0) {
      loVal = fMax;
      hiVal = fMin;
      const tmp = gMin;
      gMin = gMax;
      gMax = tmp;
    }

    if (!(gMin < 0 && gMax >= 0)) {
      // Try intermediate scan to find a penetrating sample if fMin overshot completely through the cam
      let foundBracket = false;
      const probeN = 16;
      for (let p = 1; p < probeN; p++) {
        const probeVal = fMin + ((fMax - fMin) * p) / probeN;
        const probe = evalAt(warmBodies, camAngleDeg, probeVal);
        const gProbe = probe.ev.signedClearanceMm - clearanceMm;
        if (gProbe < 0 && gMax >= 0) {
          loVal = probeVal;
          hiVal = fMax;
          gMin = gProbe;
          foundBracket = true;
          break;
        }
      }
      if (!foundBracket) {
        return fail('no-contact', {
          code: 'NO_CONTACT',
          severity: 'warning',
          stepIndex: i,
          pair: [input.camBodyId, input.followerBodyId],
          message: `Follower range [${fMin}, ${fMax}] does not bracket contact at camAngleDeg=${camAngleDeg.toFixed(2)}.`,
        });
      }
    }

    // Invariant: loVal has g < 0 (penetrating), hiVal has g >= 0 (non-penetrating).
    let bestSolved = atMax.solved;
    let bestEval = atMax.ev;

    for (let iter = 0; iter < 56; iter++) {
      if (Math.abs(hiVal - loVal) <= fTol && gMax >= 0 && gMax <= 1e-6) break;
      if (Math.abs(hiVal - loVal) <= fTol * 0.1) break;

      let midVal = 0.5 * (loVal + hiVal);
      if (iter > 1 && gMin < 0 && gMax > 0 && Math.abs(gMax - gMin) > 1e-12) {
        const sec = loVal + (hiVal - loVal) * (-gMin / (gMax - gMin));
        const band = 0.1 * Math.abs(hiVal - loVal);
        const a = Math.min(loVal, hiVal) + band;
        const b = Math.max(loVal, hiVal) - band;
        if (sec >= a && sec <= b) midVal = sec;
      }

      const mid = evalAt(warmBodies, camAngleDeg, midVal);
      const gMid = mid.ev.signedClearanceMm - clearanceMm;
      if (gMid >= 0) {
        hiVal = midVal;
        gMax = gMid;
        bestSolved = mid.solved;
        bestEval = mid.ev;
      } else {
        loVal = midVal;
        gMin = gMid;
      }
    }

    // Final non-penetrating pose at `hiVal`
    const finalStep = evalAt(warmBodies, camAngleDeg, hiVal);
    bestSolved = finalStep.solved;
    bestEval = finalStep.ev;

    // Follower travel axis in world space (frameA.zAxis on followerJoint.bodyA)
    const folBasePose = poseOfBody(bestSolved.poses, followerJoint.bodyA);
    const travelAxisW = folBasePose
      ? safeUnit(toWorldDir(folBasePose, followerJoint.frameA.zAxis))
      : safeUnit(followerJoint.frameA.zAxis);
    const cosAlpha = clamp(Math.abs(dot(bestEval.contactNormal, travelAxisW)), 0, 1);
    const pressureAngleDeg = (Math.acos(cosAlpha) * 180) / Math.PI;
    if (pressureAngleDeg > maxPressureAngleDeg) maxPressureAngleDeg = pressureAngleDeg;

    let stepInterference: number | undefined;
    if (input.verifyInterferenceVolume) {
      const pCam = poseOfBody(bestSolved.poses, input.camBodyId)!;
      const pFol = poseOfBody(bestSolved.poses, input.followerBodyId)!;
      stepInterference = measureBrepInterferenceVolumeMm3(prepCam.brep, pCam, prepFol.brep, pFol);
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

    if (bestSolved.converged) {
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

    // Contact normal pointing INTO targetBodyId (pushing back against penetration):
    // contactNormal points from pair[0] -> pair[1], so force on pair[0] is along -contactNormal,
    // and force on pair[1] is along +contactNormal.
    const normalIntoTarget = isTargetA ? scale(spec.sweep.contactNormal, -1) : spec.sweep.contactNormal;
    const rArm = sub(spec.sweep.contactPoint, jointOriginW);
    const isRotational = spec.supportJoint.kind === 'revolute' || spec.supportJoint.kind === 'cylindrical';

    // Tangential Coulomb friction direction opposing incipient motion at the contact point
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
    // Static equilibrium at support joint: F_joint + F_contact + F_ext = 0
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

    const secondDiffMmPerRad2 = (idx: number): number => {
      if (nSteps < 3) return 0;
      const degToRad = Math.PI / 180;
      const s = spec.sweep.steps;
      let sPrev: number;
      let sMid: number;
      let sNext: number;
      let hPrev: number;
      let hNext: number;
      if (idx > 0 && idx < nSteps - 1) {
        sPrev = s[idx - 1].followerValue;
        sMid = s[idx].followerValue;
        sNext = s[idx + 1].followerValue;
        hPrev = (s[idx].camAngleDeg - s[idx - 1].camAngleDeg) * degToRad;
        hNext = (s[idx + 1].camAngleDeg - s[idx].camAngleDeg) * degToRad;
      } else if (isPeriodic360) {
        // Periodic 360° wrap: steps[0] and steps[nSteps - 1] represent the same cam angle.
        sPrev = s[nSteps - 2].followerValue;
        sMid = s[idx].followerValue;
        sNext = s[1].followerValue;
        hPrev = (s[nSteps - 1].camAngleDeg - s[nSteps - 2].camAngleDeg) * degToRad;
        hNext = (s[1].camAngleDeg - s[0].camAngleDeg) * degToRad;
      } else if (idx === 0) {
        // One-sided 3-point 2nd difference at start of non-periodic sweep (no bogus wrap!)
        sPrev = s[0].followerValue;
        sMid = s[1].followerValue;
        sNext = s[2].followerValue;
        hPrev = (s[1].camAngleDeg - s[0].camAngleDeg) * degToRad;
        hNext = (s[2].camAngleDeg - s[1].camAngleDeg) * degToRad;
      } else {
        // One-sided 3-point 2nd difference at end of non-periodic sweep
        sPrev = s[nSteps - 3].followerValue;
        sMid = s[nSteps - 2].followerValue;
        sNext = s[nSteps - 1].followerValue;
        hPrev = (s[nSteps - 2].camAngleDeg - s[nSteps - 3].camAngleDeg) * degToRad;
        hNext = (s[nSteps - 1].camAngleDeg - s[nSteps - 2].camAngleDeg) * degToRad;
      }
      if (Math.abs(hPrev) <= 1e-9 || Math.abs(hNext) <= 1e-9 || Math.abs(hPrev + hNext) <= 1e-9) return 0;
      return (2 * ((sNext - sMid) / hNext - (sMid - sPrev) / hPrev)) / (hPrev + hNext);
    };

    for (let i = 0; i < nSteps; i++) {
      const st = spec.sweep.steps[i];
      const targetPose = poseOfBody(st.poses, spec.targetBodyId);
      const folBasePose = poseOfBody(st.poses, spec.followerJoint.bodyA);
      const camBasePose = poseOfBody(st.poses, spec.camJoint.bodyA);
      if (!targetPose || !folBasePose || !camBasePose) continue;

      const travelAxisW = safeUnit(toWorldDir(folBasePose, spec.followerJoint.frameA.zAxis));
      const camPivotW = toWorldPoint(camBasePose, spec.camJoint.frameA.origin);
      const folGuideOriginW = toWorldPoint(folBasePose, spec.followerJoint.frameA.origin);

      // Finite-difference follower acceleration d^2 s / dt^2 (m/s^2) when omega != 0 and massKg > 0
      let inertialForceN = 0;
      if (massKg > 0 && Math.abs(omega) > 1e-12 && nSteps >= 3) {
        const d2sMmPerRad2 = secondDiffMmPerRad2(i);
        const accelMPerS2 = (d2sMmPerRad2 * omega * omega) * 1e-3;
        inertialForceN = massKg * accelMPerS2;
      }

      const springForceN = spec.springPreloadN + stiffness * Math.max(0, st.followerValue - minLift);
      const axialRequiredN = Math.max(0, springForceN + inertialForceN);

      // Normal pointing from cam into follower (+contactNormal since pair is [cam, follower])
      const normalIntoFollower = dot(st.contactNormal, travelAxisW) >= 0 ? st.contactNormal : scale(st.contactNormal, -1);
      const alphaRad = (st.pressureAngleDeg * Math.PI) / 180;
      const denom = Math.cos(alphaRad) - mu * Math.sin(alphaRad);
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

      // Tangential friction component along surface tangent opposing lift motion
      const tangentRaw = sub(travelAxisW, scale(normalIntoFollower, dot(travelAxisW, normalIntoFollower)));
      const tangentUnit = len(tangentRaw) > 1e-9 ? safeUnit(tangentRaw) : ([0, 0, 0] as Vec3);
      const contactForceOnFollowerW = add(scale(normalIntoFollower, normalMag), scale(tangentUnit, -mu * normalMag));

      let worldLoads: MotionCaeLoadVector[];
      let jointReactionMag: number;
      if (isTargetFollower) {
        // On follower: contact force from cam + spring/inertial axial force + guide side reaction = 0
        const springVecW = scale(travelAxisW, -axialRequiredN);
        const guideSideReactionW = scale(add(contactForceOnFollowerW, springVecW), -1);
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
            label: `Slider guide reaction (${spec.followerJoint.id})`,
            applicationPointMM: folGuideOriginW,
            forceN: guideSideReactionW,
            jointId: spec.followerJoint.id,
          },
          {
            id: `spring_preload_${spec.followerBodyId}`,
            kind: 'external',
            label: 'Follower spring & inertial load',
            applicationPointMM: targetPose.position,
            forceN: springVecW,
          },
        ];
      } else {
        // On cam: equal & opposite contact force + cam shaft bearing reaction & torque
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
