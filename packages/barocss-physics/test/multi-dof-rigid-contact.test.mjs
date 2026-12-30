import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveMultiDofRigidContact,
  simulateSeesawDieMultiDof,
} from '../src/index.ts';

test('Multi-DOF rigid-body contact: (1) free return after punch release at t=1 drives both rockers back to rest stops without overshoot', () => {
  const res = simulateSeesawDieMultiDof({
    frictionMu: 0.1,
    targetStrokeMm: 18,
    releaseTimeS: 1.0,
    durationS: 2.0,
    dtS: 0.01,
  });

  assert.ok(res.frames.length >= 200, `expected >= 200 frames, got ${res.frames.length}`);

  // Before release (around t=0.8s), both rockers must be significantly deflected by the punch
  const pressFrame = res.frames.find(f => f.timeS >= 0.8);
  assert.ok(pressFrame, 'expected frame at t >= 0.8s');
  assert.ok(pressFrame.jointPositions.rocker_left_revolute > 10, `expected left rocker > 10 deg during press, got ${pressFrame.jointPositions.rocker_left_revolute}`);
  assert.ok(pressFrame.jointPositions.rocker_right_revolute > 10, `expected right rocker > 10 deg during press, got ${pressFrame.jointPositions.rocker_right_revolute}`);

  // After release at t=1.0s, both rockers must return to rest stop (0 deg) by t=2.0s
  const finalFrame = res.frames[res.frames.length - 1];
  assert.ok(Math.abs(finalFrame.jointPositions.rocker_left_revolute) <= 0.25, `expected left rocker settled near 0 deg, got ${finalFrame.jointPositions.rocker_left_revolute}`);
  assert.ok(Math.abs(finalFrame.jointPositions.rocker_right_revolute) <= 0.25, `expected right rocker settled near 0 deg, got ${finalFrame.jointPositions.rocker_right_revolute}`);
  assert.ok(Math.abs(finalFrame.jointPositions.punch_slider) <= 0.5, `expected punch retracted near 0 mm, got ${finalFrame.jointPositions.punch_slider}`);

  // Zero overshoot outside [0, 35] deg and [0, 25] mm across every single frame
  for (const frame of res.frames) {
    assert.ok(frame.jointPositions.rocker_left_revolute >= -1e-6 && frame.jointPositions.rocker_left_revolute <= 35 + 1e-6);
    assert.ok(frame.jointPositions.rocker_right_revolute >= -1e-6 && frame.jointPositions.rocker_right_revolute <= 35 + 1e-6);
    assert.ok(frame.jointPositions.punch_slider >= -1e-6 && frame.jointPositions.punch_slider <= 25 + 1e-6);
  }
});

test('Multi-DOF rigid-body contact: (2) increasing Coulomb friction mu from 0 to 0.3 monotonically increases peak punch force and bounds energy residual', () => {
  const muGrid = [0, 0.1, 0.2, 0.3];
  const results = muGrid.map(mu =>
    simulateSeesawDieMultiDof({
      frictionMu: mu,
      targetStrokeMm: 18,
      releaseTimeS: 1.0,
      durationS: 1.8,
      dtS: 0.01,
    }),
  );

  for (let i = 1; i < results.length; i++) {
    assert.ok(
      results[i].peakPunchForceN > results[i - 1].peakPunchForceN,
      `expected peakPunchForceN(mu=${muGrid[i]})=${results[i].peakPunchForceN} > peakPunchForceN(mu=${muGrid[i - 1]})=${results[i - 1].peakPunchForceN}`,
    );
  }

  // Verify unilateral normal force >= 0, exact Coulomb cone |lambdaT| <= mu * lambdaN, and bounded energy residual
  for (let i = 0; i < results.length; i++) {
    const mu = muGrid[i];
    const r = results[i];
    assert.ok(
      r.relativeEnergyResidual < 0.05,
      `expected relativeEnergyResidual < 0.05 for mu=${mu}, got ${r.relativeEnergyResidual}`,
    );
    for (const frame of r.frames) {
      for (const rockerId of ['rocker_left', 'rocker_right']) {
        const lambdaN = frame.normalForcesN[rockerId];
        const lambdaT = frame.frictionForcesN[rockerId];
        assert.ok(lambdaN >= 0, `unilateral lambdaN must be >= 0 (got ${lambdaN})`);
        assert.ok(
          Math.abs(lambdaT) <= mu * lambdaN + 1e-5,
          `Coulomb cone violated at mu=${mu}, t=${frame.timeS}: |${lambdaT}| > ${mu * lambdaN}`,
        );
      }
    }
  }
});

test('Multi-DOF rigid-body contact: (3) energy & stability checks refuse negative stiffness, negative damping, non-finite inputs, and unstable timesteps with RangeError', () => {
  const validInput = () => ({
    punch: {
      massKg: 2.0,
      minPositionMm: 0,
      maxPositionMm: 25,
      springStiffnessNPerMm: 2.0,
      dampingNsPerMm: 0.1,
      preloadN: 10,
      targetStrokeMm: 16,
      releaseTimeS: 0.8,
    },
    rockers: [
      {
        id: 'rocker_left',
        inertiaKgM2: 0.012,
        leverArmMm: 40,
        minAngleDeg: 0,
        maxAngleDeg: 35,
        springStiffnessNmmPerRad: 8000,
        dampingNmmSPerRad: 1200,
        preloadNmm: 1500,
      },
    ],
    frictionMu: 0.15,
    durationS: 1.5,
    dtS: 0.01,
  });

  // Valid baseline succeeds with all finite values
  const baseline = solveMultiDofRigidContact(validInput());
  for (const frame of baseline.frames) {
    assert.ok(Number.isFinite(frame.kineticEnergyJ));
    assert.ok(Number.isFinite(frame.potentialEnergyJ));
    assert.ok(Number.isFinite(frame.dissipatedEnergyJ));
    assert.ok(Number.isFinite(frame.energyResidualJ));
    assert.ok(Number.isFinite(frame.punchForceN));
  }

  // Negative rocker stiffness -> RangeError
  const negStiff = validInput();
  negStiff.rockers[0].springStiffnessNmmPerRad = -100;
  assert.throws(() => solveMultiDofRigidContact(negStiff), RangeError);

  // Negative rocker damping -> RangeError
  const negDamp = validInput();
  negDamp.rockers[0].dampingNmmSPerRad = -10;
  assert.throws(() => solveMultiDofRigidContact(negDamp), RangeError);

  // Negative punch stiffness -> RangeError
  const negPunchStiff = validInput();
  negPunchStiff.punch.springStiffnessNPerMm = -1;
  assert.throws(() => solveMultiDofRigidContact(negPunchStiff), RangeError);

  // Negative friction -> RangeError
  const negMu = validInput();
  negMu.frictionMu = -0.05;
  assert.throws(() => solveMultiDofRigidContact(negMu), RangeError);

  // Invalid / unstable timestep -> RangeError
  const zeroDt = validInput();
  zeroDt.dtS = 0;
  assert.throws(() => solveMultiDofRigidContact(zeroDt), RangeError);

  const hugeDt = validInput();
  hugeDt.dtS = 1.0;
  assert.throws(() => solveMultiDofRigidContact(hugeDt), RangeError);

  // Non-finite input -> RangeError
  const nanInput = validInput();
  nanInput.punch.massKg = Number.NaN;
  assert.throws(() => solveMultiDofRigidContact(nanInput), RangeError);

  // Inverted limits -> RangeError
  const badLimits = validInput();
  badLimits.rockers[0].minAngleDeg = 40;
  badLimits.rockers[0].maxAngleDeg = 10;
  assert.throws(() => solveMultiDofRigidContact(badLimits), RangeError);
});

test('Multi-DOF rigid-body contact: (4) output schema emits contact intervals, contact & torque_exceedance events, and FEA load-case handoff', () => {
  const res = simulateSeesawDieMultiDof({
    frictionMu: 0.15,
    targetStrokeMm: 18,
    releaseTimeS: 1.0,
    durationS: 2.0,
    dtS: 0.01,
    torqueThresholdNmm: 2500,
    contactForceThresholdN: 1.0,
  });

  // Contacts array has intervals for both rockers with positive peak normal forces
  assert.ok(res.contacts.length >= 2, `expected >= 2 contact intervals, got ${res.contacts.length}`);
  const leftContact = res.contacts.find(c => c.pair[0] === 'punch' && c.pair[1] === 'rocker_left');
  const rightContact = res.contacts.find(c => c.pair[0] === 'punch' && c.pair[1] === 'rocker_right');
  assert.ok(leftContact && rightContact, 'expected contact intervals for both rockers');
  assert.ok(leftContact.endTimeS > leftContact.startTimeS);
  assert.ok(leftContact.peakNormalForceN > 10);
  assert.ok(leftContact.peakFrictionForceN > 0);

  // Events include both 'contact' and 'torque_exceedance' at expected thresholds
  const contactEvents = res.events.filter(e => e.kind === 'contact');
  const torqueEvents = res.events.filter(e => e.kind === 'torque_exceedance');
  assert.equal(contactEvents.length, 2, 'expected contact events for both rockers');
  assert.equal(torqueEvents.length, 2, 'expected torque_exceedance events for both rockers');
  for (const ev of contactEvents) {
    assert.ok(ev.value >= ev.threshold);
    assert.equal(ev.threshold, 1.0);
    assert.equal(ev.unit, 'N');
  }
  for (const ev of torqueEvents) {
    assert.ok(ev.value >= ev.threshold);
    assert.equal(ev.threshold, 2500);
    assert.equal(ev.unit, 'N·mm');
  }

  // Raising torqueThresholdNmm above peak suppresses torque_exceedance events
  const highThresh = simulateSeesawDieMultiDof({
    frictionMu: 0.15,
    targetStrokeMm: 18,
    releaseTimeS: 1.0,
    durationS: 2.0,
    dtS: 0.01,
    torqueThresholdNmm: 500_000,
  });
  assert.equal(highThresh.events.filter(e => e.kind === 'torque_exceedance').length, 0);

  // FEA load case handoff conforms to MotionCaeLoadCase schemaVersion 1
  const handoff = res.feaLoadCaseHandoff;
  assert.equal(handoff.schemaVersion, 1);
  assert.equal(handoff.selectionMode, 'peak-contact');
  assert.ok(handoff.peakContactForceN > 10);
  assert.equal(handoff.worldLoads.length, 2);
  assert.equal(handoff.localLoads.length, 2);
  assert.equal(handoff.netForceImbalanceN, 0);
});

test('Multi-DOF rigid-body contact: (5) exact tangential Jacobian sign reversal, free-impact energy conservation, joint_limit events & rotated local FEA loads', () => {
  // 1. Free high-velocity impact (damping=0, mu=0 & mu=0.3): exact PGS constraint dissipation & strict E_after <= E_before
  for (const mu of [0, 0.3]) {
    const impact = solveMultiDofRigidContact({
      punch: {
        massKg: 2.0,
        initialPositionMm: 0,
        initialVelocityMmPerS: 1000,
        minPositionMm: 0,
        maxPositionMm: 25,
        springStiffnessNPerMm: 0,
        dampingNsPerMm: 0,
        preloadN: 0,
        driveMode: 'force',
        driveForceN: 0,
      },
      rockers: [{
        id: 'r1',
        inertiaKgM2: 0.012,
        leverArmMm: 40,
        padOffsetHeightMm: 10,
        engagePositionMm: 2,
        minAngleDeg: 0,
        maxAngleDeg: 35,
        springStiffnessNmmPerRad: 8000,
        dampingNmmSPerRad: 0,
        preloadNmm: 0,
      }],
      frictionMu: mu,
      durationS: 0.1,
      dtS: 0.005,
      substepsPerFrame: 8,
    });
    assert.ok(
      impact.relativeEnergyResidual < 0.005,
      `free impact (mu=${mu}) must account for inelastic contact dissipation (< 0.5%), got ${impact.relativeEnergyResidual}`,
    );
    const eInit = impact.frames[0].kineticEnergyJ + impact.frames[0].potentialEnergyJ;
    for (let i = 1; i < impact.frames.length; i++) {
      const eNow = impact.frames[i].kineticEnergyJ + impact.frames[i].potentialEnergyJ;
      assert.ok(eNow <= eInit + 1e-4, `free coast (mu=${mu}) must not create energy: ${eNow} > ${eInit}`);
    }
  }

  // 2. Exact pad tangential Jacobian jT = -r*sin(theta) + h*cos(theta):
  //    with r=40, h=40, zero-slip angle is theta=45 deg, so friction reverses sign between 30 deg (jT>0 -> lambdaT<0) and 60 deg (jT<0 -> lambdaT>0)!
  const runAtAngle = (angleDeg) => solveMultiDofRigidContact({
    punch: {
      massKg: 2.0,
      initialPositionMm: 2,
      minPositionMm: 0,
      maxPositionMm: 40,
      springStiffnessNPerMm: 0,
      dampingNsPerMm: 0,
      preloadN: 0,
      driveMode: 'force',
      driveForceN: 50,
    },
    rockers: [{
      id: 'r1',
      inertiaKgM2: 0.02,
      leverArmMm: 40,
      padOffsetHeightMm: 40,
      engagePositionMm: 2,
      initialAngleDeg: angleDeg,
      minAngleDeg: angleDeg,
      maxAngleDeg: angleDeg + 5,
      springStiffnessNmmPerRad: 1000,
      dampingNmmSPerRad: 0,
      preloadNmm: 0,
    }],
    frictionMu: 0.4,
    durationS: 0.01,
    dtS: 0.005,
    substepsPerFrame: 8,
  });
  const lowAng = runAtAngle(30);
  const highAng = runAtAngle(60);
  assert.ok(
    lowAng.frames[1].frictionForcesN.r1 < -1.0,
    `at 30 deg (< 45 deg zero-slip), jT > 0 so lambdaT must oppose +x (< 0), got ${lowAng.frames[1].frictionForcesN.r1}`,
  );
  assert.ok(
    highAng.frames[1].frictionForcesN.r1 > 1.0,
    `at 60 deg (> 45 deg zero-slip), jT < 0 so lambdaT must oppose -x (> 0), got ${highAng.frames[1].frictionForcesN.r1}`,
  );

  // 3. Travel stop engagement emits 'joint_limit' events & feaLoadCaseHandoff rotates localLoads into body frame
  const hitStop = solveMultiDofRigidContact({
    punch: {
      massKg: 2.0,
      initialPositionMm: -50, // clamped to minPositionMm=0 without negative servo spike
      minPositionMm: 0,
      maxPositionMm: 20,
      driveMode: 'stroke',
      targetStrokeMm: 25,
      strokeRampS: 0.15,
    },
    rockers: [{
      id: 'r1',
      inertiaKgM2: 0.012,
      leverArmMm: 40,
      padOffsetHeightMm: 10,
      engagePositionMm: 2,
      minAngleDeg: 0,
      maxAngleDeg: 15,
      springStiffnessNmmPerRad: 4000,
      dampingNmmSPerRad: 400,
      preloadNmm: 500,
    }],
    frictionMu: 0.1,
    durationS: 0.3,
    dtS: 0.01,
    substepsPerFrame: 8,
  });
  // Clamped zInit must not generate massive negative servo pull on frame 1
  assert.ok(hitStop.frames[1].punchForceN >= -1, `clamped zInit should not pull backward, got ${hitStop.frames[1].punchForceN}`);
  const limitEvents = hitStop.events.filter(e => e.kind === 'joint_limit');
  assert.ok(limitEvents.length >= 1, 'hitting travel stop must emit joint_limit event');

  // Verify body-local FEA load vector preserves exact force magnitude while rotating relative to deflected world load
  const handoff = hitStop.feaLoadCaseHandoff;
  const wf = handoff.worldLoads[0].forceN;
  const lf = handoff.localLoads[0].forceN;
  const wMag = Math.hypot(wf[0], wf[1], wf[2]);
  const lMag = Math.hypot(lf[0], lf[1], lf[2]);
  assert.ok(Math.abs(wMag - lMag) < 1e-4, `local and world FEA load magnitudes must match (${wMag} vs ${lMag})`);
  assert.ok(
    Math.abs(handoff.bodyPose.rotationDeg[1]) > 5 && Math.abs(lf[0] - wf[0]) > 1.0,
    `deflected rocker (${handoff.bodyPose.rotationDeg[1]} deg) must rotate localLoads into body frame`,
  );

  // 4. Rigid rest-stop impact kinetic energy accounting (both rocker thetaMin & punch zMin stops)
  const rockerStopImpact = solveMultiDofRigidContact({
    punch: {
      massKg: 2.0,
      initialPositionMm: 0,
      minPositionMm: 0,
      maxPositionMm: 25,
      springStiffnessNPerMm: 0,
      dampingNsPerMm: 0,
      preloadN: 0,
      driveMode: 'force',
      driveForceN: 0,
    },
    rockers: [{
      id: 'r1',
      inertiaKgM2: 0.001,
      leverArmMm: 40,
      padOffsetHeightMm: 10,
      engagePositionMm: 2,
      initialAngleDeg: 5,
      initialAngularVelocityRadPerS: -10,
      minAngleDeg: 0,
      maxAngleDeg: 35,
      springStiffnessNmmPerRad: 0,
      dampingNmmSPerRad: 0,
      preloadNmm: 0,
    }],
    frictionMu: 0,
    durationS: 0.05,
    dtS: 0.005,
    substepsPerFrame: 8,
  });
  const finalStopFrame = rockerStopImpact.frames[rockerStopImpact.frames.length - 1];
  assert.equal(finalStopFrame.jointPositions.r1_revolute, 0);
  assert.equal(finalStopFrame.jointVelocities.r1_revolute, 0);
  assert.ok(
    Math.abs(finalStopFrame.dissipatedEnergyJ - 0.05) < 1e-4,
    `expected exact 0.5*I*omega^2 = 0.05 J stop dissipation, got ${finalStopFrame.dissipatedEnergyJ}`,
  );
  assert.ok(
    rockerStopImpact.relativeEnergyResidual < 0.01,
    `free rocker rest-stop impact relativeEnergyResidual must be < 0.01, got ${rockerStopImpact.relativeEnergyResidual}`,
  );

  // Free punch impact + spring return slamming back into both thetaMin=0 and zMin=0 stops
  const springReturnStop = solveMultiDofRigidContact({
    punch: {
      massKg: 1.5,
      initialPositionMm: 10,
      initialVelocityMmPerS: 400,
      minPositionMm: 0,
      maxPositionMm: 25,
      springStiffnessNPerMm: 3.0,
      dampingNsPerMm: 0,
      preloadN: 15,
      freePositionMm: 0,
      driveMode: 'force',
      driveForceN: 0,
    },
    rockers: [{
      id: 'r1',
      inertiaKgM2: 0.008,
      leverArmMm: 40,
      padOffsetHeightMm: 10,
      engagePositionMm: 2,
      initialAngleDeg: 15,
      minAngleDeg: 0,
      maxAngleDeg: 35,
      springStiffnessNmmPerRad: 6000,
      dampingNmmSPerRad: 0,
      preloadNmm: 800,
    }],
    frictionMu: 0,
    durationS: 0.3,
    dtS: 0.005,
    substepsPerFrame: 16,
  });
  const finalReturnFrame = springReturnStop.frames[springReturnStop.frames.length - 1];
  assert.equal(finalReturnFrame.jointPositions.punch_slider, 0);
  assert.equal(finalReturnFrame.jointPositions.r1_revolute, 0);
  assert.ok(
    springReturnStop.relativeEnergyResidual < 0.01,
    `free punch + rocker spring return into stops must satisfy relativeEnergyResidual < 0.01, got ${springReturnStop.relativeEnergyResidual}`,
  );
});
