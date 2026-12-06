import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignedSmoothScrewSolid,
  checkBrep,
  evaluateSignedScrewPitchLaw,
  qualifySignedSmoothScrewSolid,
  sampleSignedScrewCenterline,
} from '../dist/index.js';

test('#790 pitch-law oracle: analytic integral is exact & sample-count invariant across 12/16/24/120 samples/turn', () => {
  // Exact QA scenario from #790 comment: 1.25 turns, R=8 mm, 4->12 mm/turn linear ramp vs 12->4 reversed vs constant 8.
  for (const samplesPerTurn of [12, 16, 24, 120]) {
    const rampUp = sampleSignedScrewCenterline({
      radiusMM: 8,
      turns: 1.25,
      pitchLaw: { kind: 'linear-ramp', startPitchMM: 4, endPitchMM: 12 },
    }, samplesPerTurn);
    const rampDown = sampleSignedScrewCenterline({
      radiusMM: 8,
      turns: 1.25,
      pitchLaw: { kind: 'linear-ramp', startPitchMM: 12, endPitchMM: 4 },
    }, samplesPerTurn);
    const constant = sampleSignedScrewCenterline({
      radiusMM: 8,
      turns: 1.25,
      pitchLaw: { kind: 'constant', pitchMM: 8 },
    }, samplesPerTurn);

    // Endpoint height MUST be exactly 10.0 mm regardless of sample count or ramp direction!
    assert.ok(Math.abs(rampUp.at(-1).axialHeightMM - 10) < 1e-12, `rampUp end at ${samplesPerTurn}`);
    assert.ok(Math.abs(rampDown.at(-1).axialHeightMM - 10) < 1e-12, `rampDown end at ${samplesPerTurn}`);
    assert.ok(Math.abs(constant.at(-1).axialHeightMM - 10) < 1e-12, `constant end at ${samplesPerTurn}`);

    // Exact halfway height at t = 0.5: 1.25 * (4*0.5 + 4*0.25) = 3.75 mm (rampUp), 6.25 mm (rampDown), 5.0 mm (constant)
    const halfUp = evaluateSignedScrewPitchLaw({ kind: 'linear-ramp', startPitchMM: 4, endPitchMM: 12 }, 1.25, 0.5);
    const halfDown = evaluateSignedScrewPitchLaw({ kind: 'linear-ramp', startPitchMM: 12, endPitchMM: 4 }, 1.25, 0.5);
    assert.ok(Math.abs(halfUp.axialHeightMM - 3.75) < 1e-12);
    assert.ok(Math.abs(halfDown.axialHeightMM - 6.25) < 1e-12);

    // Every sampled station's Z matches the exact analytic integral to machine precision.
    for (const s of rampUp) {
      const exactZ = 1.25 * (4 * s.t + 4 * s.t * s.t);
      assert.ok(Math.abs(s.point[2] - exactZ) < 1e-12);
    }
  }
});

test('#790 asymmetric convex polygon Smooth Screw: 1 / 1.25 / 2 turns, fractional turns, hand & advance reversal, tilted axis & variable pitch', () => {
  // Asymmetric strictly convex pentagon offset from external axis [0, 0]
  const asymmetricPentagon = {
    kind: 'polygon',
    points: [
      [10, -2.5],
      [16.5, -1.0],
      [17.2, 3.2],
      [13.0, 5.1],
      [9.6, 2.0],
    ],
  };
  const tiltedFrame = {
    origin: [11, -17, 23],
    axis: [0, 0.6, 0.8],
    xAxis: [1, 0, 0],
  };

  const cases = [
    { name: '1-turn RH constant', turns: 1, startAngleDeg: 0, advanceSign: 1, pitchLaw: { kind: 'constant', pitchMM: 28 }, frame: undefined },
    { name: '1.25-turn LH variable 4->12', turns: -1.25, startAngleDeg: 25, advanceSign: 1, pitchLaw: { kind: 'linear-ramp', startPitchMM: 14, endPitchMM: 34 }, frame: tiltedFrame },
    { name: '2-turn RH variable 12->28', turns: 2, startAngleDeg: 0, advanceSign: 1, pitchLaw: { kind: 'linear-ramp', startPitchMM: 12, endPitchMM: 28 }, frame: undefined },
    { name: '2-turn LH reversed ramp 28->12', turns: -2, startAngleDeg: -15, advanceSign: 1, pitchLaw: { kind: 'linear-ramp', startPitchMM: 28, endPitchMM: 12 }, frame: tiltedFrame },
    { name: 'fractional 1.65-turn reversed advance', turns: 1.65, startAngleDeg: 40, advanceSign: -1, pitchLaw: { kind: 'linear-ramp', startPitchMM: 16, endPitchMM: 24 }, frame: tiltedFrame },
  ];

  for (const c of cases) {
    const spec = {
      id: c.name,
      name: c.name,
      section: asymmetricPentagon,
      turns: c.turns,
      startAngleDeg: c.startAngleDeg,
      advanceSign: c.advanceSign,
      pitchLaw: c.pitchLaw,
      frame: c.frame,
    };
    const built = buildSignedSmoothScrewSolid(spec);
    const report = qualifySignedSmoothScrewSolid(built.brep, spec);
    assert.equal(report.qualified, true, `${c.name} failed: ${report.reasons.join('; ')}`);
    assert.equal(report.strictBrepValid, true);
    assert.ok(report.maxInteriorAxialErrorMM < 1e-8, `${c.name} axial err=${report.maxInteriorAxialErrorMM}`);
    assert.ok(report.volumeRelErr < 5e-4, `${c.name} volRelErr=${report.volumeRelErr}`);
    assert.ok(report.maxEndCapPlaneErrorMM < 1e-8, `${c.name} capErr=${report.maxEndCapPlaneErrorMM}`);
  }
});

test('#790 circular coil, line-arc segment & scalene triangle Smooth Screws up to 2 turns with variable pitch + negative refusal controls', () => {
  const tiltedFrame = {
    origin: [-5, 12, 8],
    axis: [0.28, 0, 0.96],
    xAxis: [0, 1, 0],
  };

  // 1. Circular cross-section helical coil (2 full turns, variable pitch 10 -> 26 mm/turn)
  const coilSpec = {
    id: 'variable-pitch-coil',
    name: 'Variable Pitch Helical Coil',
    section: { kind: 'circle', center: [14, 0], radius: 2.5 },
    turns: 2,
    pitchLaw: { kind: 'linear-ramp', startPitchMM: 10, endPitchMM: 26 },
    frame: tiltedFrame,
  };
  const coil = buildSignedSmoothScrewSolid(coilSpec);
  const coilReport = qualifySignedSmoothScrewSolid(coil.brep, coilSpec);
  assert.equal(coilReport.qualified, true, `coil failed: ${coilReport.reasons.join('; ')}`);
  assert.equal(coilReport.stationCount, 25);
  assert.ok(Math.abs(coilReport.totalHeightMM - 36) < 1e-12);
  assert.ok(Math.abs(coilReport.halfwayHeightMM - 14) < 1e-12); // 2 * (10*0.5 + 8*0.25) = 14 mm
  assert.ok(coilReport.maxInteriorAxialErrorMM < 1e-8);
  assert.ok(coilReport.volumeRelErr < 1e-3);
  assert.equal(coilReport.acceptanceGroups.variablePitchLinearRamp, 'qualified');
  assert.equal(coilReport.acceptanceGroups.multiTurnUpTo2, 'qualified');
  assert.equal(coilReport.acceptanceGroups.circularSection, 'qualified');
  assert.equal(coilReport.acceptanceGroups.evolvingOrHoledSection, 'hold');
  assert.equal(coilReport.acceptanceGroups.openSheet, 'hold');
  assert.equal(coilReport.acceptanceGroups.joinCutBoolean, 'hold');

  // 2. Asymmetric line-and-arc circular segment (2 turns, LH, variable pitch)
  const lineArcSpec = {
    id: 'line-arc-2turn',
    section: {
      kind: 'line-arc',
      segments: [
        { kind: 'line', start: [13.5, 3 * Math.sin(Math.PI / 3)] },
        { kind: 'arc', start: [13.5, -3 * Math.sin(Math.PI / 3)], center: [12, 0], direction: 'ccw' },
      ],
    },
    turns: -2,
    pitchLaw: { kind: 'linear-ramp', startPitchMM: 14, endPitchMM: 26 },
  };
  const lineArc = buildSignedSmoothScrewSolid(lineArcSpec);
  const lineArcReport = qualifySignedSmoothScrewSolid(lineArc.brep, lineArcSpec);
  assert.equal(lineArcReport.qualified, true, `lineArc failed: ${lineArcReport.reasons.join('; ')}`);
  assert.ok(lineArcReport.maxInteriorAxialErrorMM < 1e-8);

  // 3. Asymmetric scalene triangle (1.5 turns, variable pitch)
  const triSpec = {
    id: 'scalene-triangle-screw',
    section: { kind: 'polygon', points: [[9, -2], [16, -0.5], [11.5, 4.2]] },
    turns: 1.5,
    pitchLaw: { kind: 'linear-ramp', startPitchMM: 12, endPitchMM: 24 },
  };
  const tri = buildSignedSmoothScrewSolid(triSpec);
  const triReport = qualifySignedSmoothScrewSolid(tri.brep, triSpec);
  assert.equal(triReport.qualified, true, `scalene triangle failed: ${triReport.reasons.join('; ')}`);
  assert.equal(checkBrep(tri.brep, { strict: true }).valid, true);

  // 4. Negative refusal controls
  assert.throws(() => buildSignedSmoothScrewSolid({ ...coilSpec, turns: 0 }), /turns/i);
  assert.throws(() => buildSignedSmoothScrewSolid({ ...coilSpec, turns: 2.25 }), /turns/i);
  assert.throws(() => buildSignedSmoothScrewSolid({ ...coilSpec, pitchLaw: { kind: 'linear-ramp', startPitchMM: -4, endPitchMM: 12 } }), /pitch/i);
});
