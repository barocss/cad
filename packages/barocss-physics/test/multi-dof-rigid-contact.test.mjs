import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveMultiDofRigidContact,
  simulateSeesawDieMultiDof,
} from '../dist/index.js';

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
