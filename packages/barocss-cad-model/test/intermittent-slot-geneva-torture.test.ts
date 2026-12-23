import test from 'node:test';
import assert from 'node:assert/strict';
import type { Brep } from '@barocss/cad';
import { emptyDoc, withNode } from '../src/engine/doc';
import { partBreps } from '../src/engine/evaluate';
import { dot, len, sub, type Vec3 } from '../src/engine/vec3';
import {
  evaluatePathAtRatio,
  evaluateSegmentAt,
  evaluateSegmentsPointTangent,
  projectPointOntoSegments,
  segmentsLength,
  type CurveSegment,
} from '../src/assembly/pathCurve';
import {
  solveCamFollowerContactSweep,
  solveContactStopSweep,
} from '../src/assembly/contactSolver';
import {
  solveClosedLoopMechanism,
  sweepMechanismMotion,
  type MechanismBody,
  type MechanismJoint,
} from '../src/assembly/mechanismSolver';

function buildBoxBrep(x0: number, x1: number, y0: number, y1: number, height: number): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Expected rectangular B-Rep');
  return breps[0].brep;
}

function buildCylinderBrep(cx: number, cy: number, radius: number, height: number): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [cx, cy], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Expected cylindrical B-Rep');
  return breps[0].brep;
}

function vecDist(a: Vec3, b: Vec3): number {
  return len(sub(a, b));
}

test('Intermittent Slot/Path Torture 1: Closed racetrack slot seam wraps u = 1 -> 0, respects seamBias, and normalizes arc axis', () => {
  const straightLen = 60;
  const arcR = 20;
  const expectedPerimeter = 2 * straightLen + 2 * Math.PI * arcR;

  const racetrack: readonly CurveSegment[] = [
    { kind: 'line', start: [0, 0, 0], end: [straightLen, 0, 0] },
    {
      kind: 'arc',
      center: [straightLen, arcR, 0],
      axis: [0, 0, 1],
      radius: arcR,
      start: [straightLen, 0, 0],
      end: [straightLen, 2 * arcR, 0],
      sweep: Math.PI,
    },
    { kind: 'line', start: [straightLen, 2 * arcR, 0], end: [0, 2 * arcR, 0] },
    {
      kind: 'arc',
      center: [0, arcR, 0],
      axis: [0, 0, 1],
      radius: arcR,
      start: [0, 2 * arcR, 0],
      end: [0, 0, 0],
      sweep: Math.PI,
    },
  ];

  const totalLen = segmentsLength(racetrack);
  assert.ok(
    Math.abs(totalLen - expectedPerimeter) <= 1e-9,
    `Expected perimeter ${expectedPerimeter}, got ${totalLen}`,
  );

  // Periodic wrap across u = 1 -> 0 seam (s = P - eps, P, P + eps, 2*P + 10).
  const eps = 1e-6;
  const atZero = evaluateSegmentsPointTangent(racetrack, 0, { closed: true });
  const atEndMinus = evaluateSegmentsPointTangent(racetrack, totalLen - eps, { closed: true });
  const atEnd = evaluateSegmentsPointTangent(racetrack, totalLen, { closed: true });
  const atEndPlus = evaluateSegmentsPointTangent(racetrack, totalLen + eps, { closed: true });
  const atTen = evaluateSegmentsPointTangent(racetrack, 10, { closed: true });
  const atTwoLapsPlusTen = evaluateSegmentsPointTangent(racetrack, 2 * totalLen + 10, { closed: true });

  assert.ok(vecDist(atEnd.point, atZero.point) <= 1e-9, 'Expected wrap at s=P to match s=0');
  assert.ok(dot(atEnd.tangent, atZero.tangent) >= 1 - 1e-9, 'Expected G1 tangent continuity at seam');
  assert.ok(vecDist(atEndMinus.point, atEndPlus.point) <= 3 * eps, 'Expected continuous position across seam');
  assert.ok(dot(atEndMinus.tangent, atEndPlus.tangent) >= 1 - 1e-8, 'Expected continuous tangent across seam');
  assert.ok(vecDist(atTwoLapsPlusTen.point, atTen.point) <= 1e-9, 'Expected s=2P+10 to wrap to s=10');
  assert.ok(dot(atTwoLapsPlusTen.tangent, atTen.tangent) >= 1 - 1e-9, 'Expected wrapped tangent match');

  const ratioWrap = evaluatePathAtRatio(racetrack, 1.25, 'tangent', [0, 0, 1], false, { closed: true });
  const ratioRef = evaluatePathAtRatio(racetrack, 0.25, 'tangent', [0, 0, 1], false, { closed: true });
  assert.ok(vecDist(ratioWrap.point, ratioRef.point) <= 1e-9, 'Expected u=1.25 to wrap to u=0.25');
  assert.ok(dot(ratioWrap.tangent, ratioRef.tangent) >= 1 - 1e-9, 'Expected wrapped ratio tangent match');

  // Verify open-mode default still clamps at s = totalLen.
  const openClamped = evaluateSegmentsPointTangent(racetrack, totalLen + 10);
  assert.ok(Math.abs(openClamped.s - totalLen) <= 1e-9, 'Expected default open mode to clamp at totalLen');

  // Verify seamBias picks left (1) vs right (-1) tangent at an exact C0 corner.
  const corner: readonly CurveSegment[] = [
    { kind: 'line', start: [0, 0, 0], end: [30, 0, 0] },
    { kind: 'line', start: [30, 0, 0], end: [30, 30, 0] },
  ];
  const leftLim = evaluateSegmentsPointTangent(corner, 30, { seamBias: 1 });
  const rightLim = evaluateSegmentsPointTangent(corner, 30, { seamBias: -1 });
  assert.ok(vecDist(leftLim.tangent, [1, 0, 0]) <= 1e-12, `Expected left tangent [1,0,0], got ${leftLim.tangent}`);
  assert.ok(vecDist(rightLim.tangent, [0, 1, 0]) <= 1e-12, `Expected right tangent [0,1,0], got ${rightLim.tangent}`);

  // Verify unnormalized arc axis produces identical evaluation and projection.
  const unitArc: Extract<CurveSegment, { kind: 'arc' }> = {
    kind: 'arc',
    center: [0, 0, 0],
    axis: [0, 0, 1],
    radius: 25,
    start: [25, 0, 0],
    end: [0, 25, 0],
    sweep: Math.PI / 2,
  };
  const scaledArc: Extract<CurveSegment, { kind: 'arc' }> = { ...unitArc, axis: [0, 0, 5] };
  const sMid = (unitArc.radius * unitArc.sweep) * 0.5;
  const evUnit = evaluateSegmentAt(unitArc, sMid);
  const evScaled = evaluateSegmentAt(scaledArc, sMid);
  assert.ok(vecDist(evUnit.point, evScaled.point) <= 1e-12, 'Expected identical point with scaled axis');
  assert.ok(vecDist(evUnit.tangent, evScaled.tangent) <= 1e-12, 'Expected identical tangent with scaled axis');

  const projUnit = projectPointOntoSegments([unitArc], [20, 20, 7]);
  const projScaled = projectPointOntoSegments([scaledArc], [20, 20, 7]);
  assert.ok(vecDist(projUnit.point, projScaled.point) <= 1e-12, 'Expected identical projection with scaled axis');
  assert.ok(Math.abs(projUnit.s - projScaled.s) <= 1e-12, 'Expected identical projected arc-length');
});

test('Intermittent Slot/Path Torture 2: 4-slot Geneva kinematics, flush contact-stop boundary, and intermittent cam disengagement', () => {
  // Analytical 4-slot external Geneva oracle: C = 50 mm, R_p = C * sin(pi/4), engage sector [-45 deg, +45 deg].
  const C = 50;
  const nSlots = 4;
  const alpha0 = Math.PI / 2 - Math.PI / nSlots; // 45 deg
  const rPin = C * Math.sin(Math.PI / nSlots); // 25 * sqrt(2)
  const genevaBeta = (theta: number): number => Math.atan2(Math.sin(theta), C / rPin - Math.cos(theta));
  const genevaRate = (theta: number): number => {
    const ratio = C / rPin;
    return (ratio * Math.cos(theta) - 1) / (1 + ratio * ratio - 2 * ratio * Math.cos(theta));
  };

  assert.ok(Math.abs(genevaBeta(-alpha0) + Math.PI / 4) <= 1e-12);
  assert.ok(Math.abs(genevaBeta(alpha0) - Math.PI / 4) <= 1e-12);
  assert.ok(Math.abs(genevaBeta(0)) <= 1e-12);
  const expectedPeakRate = rPin / (C - rPin); // sqrt(2) + 1
  assert.ok(
    Math.abs(genevaRate(0) - expectedPeakRate) <= 1e-12,
    `Expected peak Geneva velocity ratio ${expectedPeakRate}, got ${genevaRate(0)}`,
  );

  // 1) Flush start boundary checks at step 0:
  //    (a) Sub-micron initial margin (-5e-7 mm within [-1e-6, 0]) must stop immediately at startVal = 0.
  const fixedStop = buildBoxBrep(20, 30, -10, 10, 10);
  const moverSubMicron = buildBoxBrep(0, 19.999998, -5, 5, 10); // signedClearance = 2.0e-6 mm
  const stopBodies: readonly MechanismBody[] = [
    { id: 'stop', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'mover', grounded: false, position: [0, 0, 0], rotation: [0, 0, 0] },
  ];
  const stopJoints: readonly MechanismJoint[] = [
    {
      id: 'jSlide',
      kind: 'slider',
      bodyA: 'stop',
      bodyB: 'mover',
      frameA: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      frameB: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      positionMm: 0,
    },
  ];
  const stopResSubMicron = solveContactStopSweep({
    bodies: stopBodies,
    joints: stopJoints,
    geometries: [
      { id: 'stop', brep: fixedStop },
      { id: 'mover', brep: moverSubMicron },
    ],
    contactPairs: [['mover', 'stop']],
    driver: { jointId: 'jSlide', parameter: 'positionMm', start: 0, end: 10 },
    steps: 10,
    clearanceMm: 2.5e-6, // margin = 2.0e-6 - 2.5e-6 = -5.0e-7 mm in [-1e-6, 0]
    verifyInterferenceVolume: false,
  });
  assert.equal(stopResSubMicron.status, 'stopped', `Expected -5e-7 mm flush margin to report stopped, got ${stopResSubMicron.status}`);
  assert.ok(Math.abs(stopResSubMicron.stopValue - 0) <= 1e-6, `Expected stopValue at 0, got ${stopResSubMicron.stopValue}`);
  assert.deepEqual(stopResSubMicron.contactPair, ['mover', 'stop']);
  assert.ok(
    Math.abs(stopResSubMicron.signedClearanceMm - 2e-6) <= 1e-6,
    `Expected signed clearance near 2e-6 mm, got ${stopResSubMicron.signedClearanceMm}`,
  );

  //    (b) Exact zero margin (margin === 0 at step 0 with clearanceMm = 0.5) must also stop immediately at startVal = 0.
  const moverFlushBand = buildBoxBrep(0, 19.5, -5, 5, 10);
  const stopResBand = solveContactStopSweep({
    bodies: stopBodies,
    joints: stopJoints,
    geometries: [
      { id: 'stop', brep: fixedStop },
      { id: 'mover', brep: moverFlushBand },
    ],
    contactPairs: [['mover', 'stop']],
    driver: { jointId: 'jSlide', parameter: 'positionMm', start: 0, end: 10 },
    steps: 10,
    clearanceMm: 0.5,
    verifyInterferenceVolume: false,
  });
  assert.equal(stopResBand.status, 'stopped', `Expected exact-zero margin boundary to report stopped, got ${stopResBand.status}`);
  assert.ok(Math.abs(stopResBand.stopValue - 0) <= 1e-6);
  assert.deepEqual(stopResBand.contactPair, ['mover', 'stop']);
  assert.ok(Math.abs(stopResBand.signedClearanceMm - 0.5) <= 1e-5);

  // 2) Multi-pair bracketed crossing attribution check: bystander pair starts closer (0.2 mm) than mover-stop (0.6 mm),
  //    but mover-stop crosses 0 at x = 0.6 mm and must be reported as the stopping contactPair.
  const bystanderA = buildBoxBrep(100, 110, -5, 5, 10);
  const bystanderB = buildBoxBrep(110.2, 120, -5, 5, 10);
  const moverBracket = buildBoxBrep(0, 19.4, -5, 5, 10);
  const bracketRes = solveContactStopSweep({
    bodies: [
      ...stopBodies,
      { id: 'bystanderA', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'bystanderB', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    ],
    joints: stopJoints,
    geometries: [
      { id: 'stop', brep: fixedStop },
      { id: 'mover', brep: moverBracket },
      { id: 'bystanderA', brep: bystanderA },
      { id: 'bystanderB', brep: bystanderB },
    ],
    contactPairs: [
      ['bystanderA', 'bystanderB'],
      ['mover', 'stop'],
    ],
    driver: { jointId: 'jSlide', parameter: 'positionMm', start: 0, end: 10 },
    steps: 10,
    clearanceMm: 0,
    verifyInterferenceVolume: false,
  });
  assert.equal(bracketRes.status, 'stopped');
  assert.ok(Math.abs(bracketRes.stopValue - 0.6) <= 1e-3, `Expected stopValue near 0.6 mm, got ${bracketRes.stopValue}`);
  assert.deepEqual(bracketRes.contactPair, ['mover', 'stop']);

  // 3) Intermittent disengagement check for solveCamFollowerContactSweep with allowDisengagement: true.
  //    Eccentric cam (center [15, 0], radius 12) sweeps x_max in [-3, 27]. Follower range [18, 40] loses
  //    contact on the back side where cam drops below x = 18 mm, then re-engages on the next lobe pass.
  const camBrep = buildCylinderBrep(15, 0, 12, 10);
  const followerBrep = buildBoxBrep(0, 10, -4, 4, 10);
  const camBodies: readonly MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', grounded: false, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'follower', grounded: false, position: [27, 0, 0], rotation: [0, 0, 0] },
  ];
  const camJoints: readonly MechanismJoint[] = [
    {
      id: 'jCam',
      kind: 'revolute',
      bodyA: 'ground',
      bodyB: 'cam',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      angleDeg: 0,
    },
    {
      id: 'jFol',
      kind: 'slider',
      bodyA: 'ground',
      bodyB: 'follower',
      frameA: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      frameB: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      positionMm: 27,
    },
  ];
  const camRes = solveCamFollowerContactSweep({
    bodies: camBodies,
    joints: camJoints,
    geometries: [
      { id: 'cam', brep: camBrep },
      { id: 'follower', brep: followerBrep },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'jCam',
    followerJointId: 'jFol',
    followerParameter: 'positionMm',
    followerRange: [18, 40],
    camAngleRangeDeg: [0, 360],
    steps: 36,
    verifyInterferenceVolume: false,
    allowDisengagement: true,
  });

  assert.equal(camRes.status, 'solved', `Expected intermittent sweep to complete without aborting, got ${camRes.status}`);
  assert.equal(camRes.steps.length, 37, 'Expected all 37 steps across 0..360 deg');
  assert.ok(camRes.steps.some(s => s.signedClearanceMm > 0.5), 'Expected disengaged dwell step with positive clearance');
  assert.ok(Math.abs(camRes.steps[0].followerValue - 27) <= 1e-3, `Expected engaged peak near 27 mm, got ${camRes.steps[0].followerValue}`);
  assert.ok(Math.abs(camRes.steps[36].followerValue - 27) <= 1e-3, 'Expected re-engaged peak near 27 mm at 360 deg');
});

test('Intermittent Slot/Path Torture 3: Simultaneous multi-joint unilateral limit saturation/release and +/-180 deg unwrap', () => {
  const bodies: readonly MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'sliderBody', grounded: false, position: [5, 0, 0], rotation: [0, 0, 0] },
    { id: 'crankBody', grounded: false, position: [0, 40, 0], rotation: [0, 0, 170] },
  ];
  const joints: readonly MechanismJoint[] = [
    {
      id: 'jSlider',
      kind: 'slider',
      bodyA: 'ground',
      bodyB: 'sliderBody',
      frameA: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      frameB: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      positionMm: 5,
      positionLimitsMm: [0, 20],
    },
    {
      id: 'jRev',
      kind: 'revolute',
      bodyA: 'ground',
      bodyB: 'crankBody',
      frameA: { origin: [0, 40, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      angleDeg: 170,
      angleLimitsDeg: [160, 210],
    },
  ];

  // 1) Single-shot simultaneous over-limit driven target must saturate both bounds cleanly.
  const clamped = solveClosedLoopMechanism(
    bodies,
    joints.map(j => (j.id === 'jSlider' ? { ...j, positionMm: 28 } : { ...j, angleDeg: 225 })),
    { enforceLimits: true },
  );
  assert.equal(clamped.converged, true, 'Expected active-set solve to converge');
  assert.deepEqual(clamped.limitViolations, [], 'Expected zero limit violations under enforceLimits');
  const jS = clamped.joints.find(j => j.id === 'jSlider')!;
  const jR = clamped.joints.find(j => j.id === 'jRev')!;
  assert.ok(Math.abs((jS.positionMm ?? 0) - 20) <= 1e-4, `Expected slider clamped to 20 mm, got ${jS.positionMm}`);
  assert.ok(Math.abs((jR.angleDeg ?? 0) - 210) <= 1e-3, `Expected revolute clamped to 210 deg, got ${jR.angleDeg}`);

  // 2) Forward saturation sweep across 180 deg branch cut, then return inside interior to verify release.
  const forwardSweep = sweepMechanismMotion({
    bodies,
    joints,
    drivers: [
      { jointId: 'jSlider', parameter: 'positionMm', start: 5, end: 30 },
      { jointId: 'jRev', parameter: 'angleDeg', start: 170, end: 230 },
    ],
    steps: 5,
    solveOptions: { enforceLimits: true },
  });
  assert.equal(forwardSweep.allConverged, true, 'Expected forward sweep convergence');
  assert.equal(forwardSweep.anyLimitViolations, false, 'Expected no false violation crossing 180 deg');
  const midStepRev = forwardSweep.steps[2].joints.find(j => j.id === 'jRev')!;
  assert.ok((midStepRev.angleDeg ?? 0) >= 160 && (midStepRev.angleDeg ?? 0) <= 210, `Expected unwrapped angle near 194 deg, got ${midStepRev.angleDeg}`);

  const releaseCheck = solveClosedLoopMechanism(
    clamped.poses.map(p => ({ id: p.id, grounded: p.id === 'ground', position: p.position, rotation: p.rotation })),
    joints.map(j => (j.id === 'jSlider' ? { ...j, positionMm: 10 } : { ...j, angleDeg: 185 })),
    { enforceLimits: true },
  );
  assert.equal(releaseCheck.converged, true, 'Expected return release solve to converge');
  assert.deepEqual(releaseCheck.limitViolations, [], 'Expected zero limit violations at 185 deg');
  const relS = releaseCheck.joints.find(j => j.id === 'jSlider')!;
  const relR = releaseCheck.joints.find(j => j.id === 'jRev')!;
  assert.ok(Math.abs((relS.positionMm ?? 0) - 10) <= 1e-4, `Expected slider released to 10 mm, got ${relS.positionMm}`);
  assert.ok(Math.abs((relR.angleDeg ?? 0) - 185) <= 1e-3, `Expected revolute unwrapped to 185 deg, got ${relR.angleDeg}`);

  // 3) Passive-joint outer active-set activation and release:
  //    (a) Free-DOF passive slider initialized outside [0, 20] activates bound and converges to 20 mm.
  const frameZ = { origin: [0, 0, 0] as const, xAxis: [1, 0, 0] as const, zAxis: [0, 0, 1] as const };
  const passiveFree = solveClosedLoopMechanism(
    [
      { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'block', grounded: false, position: [0, 0, 26], rotation: [0, 0, 0] },
    ],
    [
      { id: 'rail', kind: 'slider', bodyA: 'ground', bodyB: 'block', frameA: frameZ, frameB: frameZ, positionLimitsMm: [0, 20] },
    ],
    { enforceLimits: true },
  );
  assert.equal(passiveFree.converged, true, 'Expected passive free-DOF active-set clamp to converge');
  assert.deepEqual(passiveFree.limitViolations, []);
  assert.ok(Math.abs((passiveFree.joints.find(j => j.id === 'rail')?.positionMm ?? 0) - 20) <= 1e-4);

  //    (b) Distance-coupled passive slider pulled against upper stop (zPusher=35 => clamped at 20 mm), then released into interior (zPusher=22 => 12 mm).
  const coupledBodies = (zPusher: number, zInit: number): readonly MechanismBody[] => [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'block', grounded: false, position: [0, 0, zInit], rotation: [0, 0, 0] },
    { id: 'pusher', grounded: true, position: [0, 0, zPusher], rotation: [0, 0, 0] },
  ];
  const coupledJoints: readonly MechanismJoint[] = [
    { id: 'rail', kind: 'slider', bodyA: 'ground', bodyB: 'block', frameA: frameZ, frameB: frameZ, positionLimitsMm: [0, 20] },
    { id: 'link', kind: 'distance', bodyA: 'pusher', bodyB: 'block', frameA: frameZ, frameB: frameZ, distanceMm: 10 },
  ];
  const passiveSat = solveClosedLoopMechanism(coupledBodies(35, 25), coupledJoints, { enforceLimits: true });
  assert.deepEqual(passiveSat.limitViolations, []);
  assert.ok(Math.abs((passiveSat.joints.find(j => j.id === 'rail')?.positionMm ?? 0) - 20) <= 1e-4);

  const passiveRel = solveClosedLoopMechanism(coupledBodies(22, 15), coupledJoints, { enforceLimits: true });
  assert.equal(passiveRel.converged, true);
  assert.deepEqual(passiveRel.limitViolations, []);
  assert.ok(Math.abs((passiveRel.joints.find(j => j.id === 'rail')?.positionMm ?? 0) - 12) <= 1e-4);
});
