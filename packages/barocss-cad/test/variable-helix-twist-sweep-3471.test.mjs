import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVariableHelixCurves,
  buildTwistLawSweepSolid,
  checkBrep,
  lineCurve,
} from '../dist/index.js';

test('buildVariableHelixCurves generates tapered NPT, progressive variable-pitch, barrel, and 3-start helices (#3471)', () => {
  // 1. Tapered conical + linear progressive pitch + 3-start helix
  const multi = buildVariableHelixCurves({
    id: 'npt_3start',
    turns: 3,
    starts: 3,
    radiusLaw: { kind: 'tapered', startRadiusMM: 10, endRadiusMM: 16 },
    pitchLaw: { kind: 'linear', startPitchMM: 4, endPitchMM: 8 },
  });

  assert.equal(multi.starts.length, 3);
  assert.ok(Math.abs(multi.starts[0].phaseAngleDeg - 0) < 1e-9);
  assert.ok(Math.abs(multi.starts[1].phaseAngleDeg - 120) < 1e-9);
  assert.ok(Math.abs(multi.starts[2].phaseAngleDeg - 240) < 1e-9);
  // Exact integral of pitch(s) = 4 + 4s over 3 turns: 3 * avg(4, 8) = 18 mm
  assert.ok(Math.abs(multi.totalHeightMM - 18) < 1e-6, `Expected 18 mm height, got ${multi.totalHeightMM}`);
  assert.ok(Math.abs(multi.minRadiusMM - 10) < 1e-6);
  assert.ok(Math.abs(multi.maxRadiusMM - 16) < 1e-6);
  for (const st of multi.starts) {
    assert.equal(st.curve.degree, 3);
    assert.equal(st.pcurve.degree, 3);
    assert.ok(st.maxRadialErrorMM < 0.02, `Expected radial error < 0.02 mm, got ${st.maxRadialErrorMM}`);
    assert.ok(st.arcLengthMM > 200);
  }

  // 2. Barrel spring with piecewise dead-coil + active pitch
  const barrel = buildVariableHelixCurves({
    id: 'barrel_spring',
    turns: 4,
    radiusLaw: { kind: 'barrel', endRadiusMM: 8, midRadiusMM: 14 },
    pitchLaw: {
      kind: 'piecewise',
      stations: [
        { s: 0, pitchMM: 2 },
        { s: 0.25, pitchMM: 6 },
        { s: 0.75, pitchMM: 6 },
        { s: 1, pitchMM: 2 },
      ],
    },
  });
  assert.equal(barrel.starts.length, 1);
  assert.ok(barrel.maxRadiusMM > 13.9);
  assert.ok(barrel.minRadiusMM < 8.01);
  assert.ok(barrel.starts[0].maxRadialErrorMM < 0.02);
});

test('buildTwistLawSweepSolid builds watertight RMF twist-law φ(s) solid passing strict checkBrep (#3471)', () => {
  const spine = lineCurve('straight_spine', [0, 0, 0], [0, 0, 60]);
  const res = buildTwistLawSweepSolid({
    id: 'twisted_bar',
    spineCurve: spine,
    profile: { kind: 'rectangle', widthMM: 10, heightMM: 4 },
    twistLaw: { kind: 'cubic-ease', startAngleDeg: 0, endAngleDeg: 90 },
    frameMode: 'rmf',
    stationCount: 16,
    capped: true,
  });

  assert.equal(res.valid, true, `Expected strict valid B-Rep: ${JSON.stringify(res.checkReport)}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.totalTwistDeg, 90);
  // 10 * 4 * 60 = 2400 mm^3
  assert.ok(Math.abs(res.volumeEstimateMM3 - 2400) < 1e-3);
});

test('buildTwistLawSweepSolid supports guide-surface normal frame & helical spring sweep (#3471)', () => {
  const helix = buildVariableHelixCurves({
    id: 'spring_spine',
    turns: 1.5,
    radiusLaw: { kind: 'constant', radiusMM: 15 },
    pitchLaw: { kind: 'constant', pitchMM: 12 },
    samplesPerTurn: 18,
  });

  const guidePlane = {
    kind: 'surface',
    id: 'guide_xy',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[-30, -30, 0], [-30, 30, 0]],
      [[30, -30, 0], [30, 30, 0]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };

  const res = buildTwistLawSweepSolid({
    id: 'helical_guide_sweep',
    spineCurve: helix.starts[0].curve,
    profile: { kind: 'circle', radiusMM: 2, segments: 8 },
    twistLaw: { kind: 'expression', expr: '45 * sin(pi * s)', angleUnit: 'deg' },
    frameMode: 'guide-surface',
    guideSurface: guidePlane,
    stationCount: 20,
    capped: true,
  });

  assert.equal(res.valid, true, `Expected strict valid helical sweep: ${JSON.stringify(res.checkReport)}`);
  assert.equal(res.frameMode, 'guide-surface');
  assert.ok(res.volumeEstimateMM3 > 1000);
});

test('buildVariableHelixCurves and buildTwistLawSweepSolid reject invalid inputs with [INVALID_INPUT] (#3471)', () => {
  assert.throws(
    () =>
      buildVariableHelixCurves({
        turns: 0,
        radiusLaw: { kind: 'constant', radiusMM: 10 },
        pitchLaw: { kind: 'constant', pitchMM: 5 },
      }),
    /\[INVALID_INPUT\]/,
  );

  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: lineCurve('s', [0, 0, 0], [0, 0, 10]),
        profile: { kind: 'circle', radiusMM: 2 },
        twistLaw: { kind: 'constant', angleDeg: 0 },
        frameMode: 'guide-surface',
      }),
    /\[INVALID_INPUT\]/,
  );
});
