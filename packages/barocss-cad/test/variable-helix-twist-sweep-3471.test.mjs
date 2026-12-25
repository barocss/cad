import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  booleanAnalytic,
  brepMassProperties,
  buildSketch3DArcCurve,
  buildVariableHelixCurves,
  buildTwistLawSweepSolid,
  checkBrep,
  evaluateSurface,
  lineCurve,
  transformBrep,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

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

test('circular twist-law sweep skins into 6 exact rational NURBS faces and accelerates 3-start helical Boolean (#5101)', () => {
  const hx = buildVariableHelixCurves({
    id: 'helix_3start_perf',
    turns: 1.5,
    radiusLaw: { kind: 'constant', radiusMM: 12 },
    pitchLaw: { kind: 'constant', pitchMM: 18 },
    starts: 3,
    samplesPerTurn: 28,
  });

  const baseShaft = transformBrep(
    createCylinderBrep(11.0, hx.totalHeightMM + 8, { id: 'shaft' }),
    { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -4] },
  );

  const sweeps = [];
  for (let s = 0; s < 3; s++) {
    const sw = buildTwistLawSweepSolid({
      id: `flute_${s}`,
      spineCurve: hx.starts[s].curve,
      profile: { kind: 'circle', radiusMM: 2.0 },
      twistLaw: { kind: 'constant', angleDeg: 0 },
      stationCount: 32,
    });
    assert.equal(sw.valid, true, `Sweep ${s} strict check failed: ${JSON.stringify(sw.checkReport)}`);
    assert.equal(sw.brep.faces.length, 6, `Expected 6 faces (4 skinned NURBS walls + 2 caps), got ${sw.brep.faces.length}`);
    assert.equal(sw.brep.vertices.length, 8);
    assert.equal(sw.brep.edges.length, 12);
    sweeps.push(sw.brep);
  }

  let unionShaft = baseShaft;
  for (let s = 0; s < 3; s++) {
    unionShaft = booleanAnalytic(unionShaft, sweeps[s], 'union', `u_${s}`);
  }
  const uChk = checkBrep(unionShaft, { strict: true });
  assert.equal(uChk.valid, true, `3-start helical union invalid: ${uChk.issues.join('; ')}`);
  assert.ok(unionShaft.faces.length <= 60, `Expected compact union face count <= 60, got ${unionShaft.faces.length}`);
  const uVol = brepMassProperties(unionShaft, 1).volume;
  assert.ok(uVol > 16000 && uVol < 18000, `Unexpected 3-start union volume: ${uVol}`);

  let diffShaft = baseShaft;
  for (let s = 0; s < 3; s++) {
    diffShaft = booleanAnalytic(diffShaft, sweeps[s], 'difference', `d_${s}`);
  }
  const dChk = checkBrep(diffShaft, { strict: true });
  assert.equal(dChk.valid, true, `3-start helical difference invalid: ${dChk.issues.join('; ')}`);
  assert.ok(diffShaft.faces.length <= 60, `Expected compact difference face count <= 60, got ${diffShaft.faces.length}`);
  const dVol = brepMassProperties(diffShaft, 1).volume;
  assert.ok(dVol > 11800 && dVol < 13200, `Unexpected 3-start difference volume: ${dVol}`);
});

test('skinned circular sweep matches closed-form frustum/torus volumes, outward normals, open sheet, and closed twist guard (#5101)', () => {
  // 1. Tapered circular frustum: exact closed-form volume and signed outward normals
  const frustum = buildTwistLawSweepSolid({
    id: 'frustum_circle_exact',
    spineCurve: lineCurve('s_fr', [0, 0, 0], [0, 0, 30]),
    profile: { kind: 'circle', radiusMM: 5 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    startScale: 1.0,
    endScale: 0.4,
    stationCount: 16,
    capped: true,
  });
  assert.equal(frustum.valid, true, JSON.stringify(frustum.checkReport));
  assert.equal(frustum.brep.faces.length, 6);
  const exactFrustumVol = (Math.PI * 30 / 3) * (25 + 10 + 4);
  const actualFrustumVol = brepMassProperties(frustum.brep, 1).volume;
  assert.ok(
    Math.abs(actualFrustumVol - exactFrustumVol) / exactFrustumVol < 1e-6,
    `Frustum volume mismatch: got ${actualFrustumVol}, expected ${exactFrustumVol}`,
  );
  // Signed outward normal check on all 4 lateral NURBS faces at (u=0.5, v=0.5)
  const lateralFaces = frustum.brep.faces.filter((f) => f.id.includes('/wall_0_'));
  assert.equal(lateralFaces.length, 4);
  for (const f of lateralFaces) {
    const p = evaluateSurface(f.surface, 0.5, 0.5);
    const pu = evaluateSurface(f.surface, 0.5 + 1e-4, 0.5);
    const pv = evaluateSurface(f.surface, 0.5, 0.5 + 1e-4);
    const du = [pu[0] - p[0], pu[1] - p[1], pu[2] - p[2]];
    const dv = [pv[0] - p[0], pv[1] - p[1], pv[2] - p[2]];
    const n = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]];
    const radialDot = n[0] * p[0] + n[1] * p[1];
    assert.ok(radialDot > 0, `Skinned lateral face ${f.id} normal points inward (radialDot=${radialDot})`);
  }

  // 2. Closed circular torus with 90° twist -> 8 faces, V - E + F = 0, Pappus volume parity
  const torusSpine = buildSketch3DArcCurve({
    id: 'torus_c',
    kind: 'arc',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    startPoint: [20, 0, 0],
    sweepAngleDeg: 360,
  });
  const torus = buildTwistLawSweepSolid({
    id: 'torus_circle_90',
    spineCurve: torusSpine,
    profile: { kind: 'circle', radiusMM: 2.5 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 90 },
    stationCount: 32,
    capped: true,
  });
  assert.equal(torus.valid, true, JSON.stringify(torus.checkReport));
  assert.equal(torus.brep.faces.length, 8);
  assert.equal(torus.brep.vertices.length - torus.brep.edges.length + torus.brep.faces.length, 0);
  const exactTorusVol = 2 * Math.PI * Math.PI * 20 * 2.5 * 2.5;
  const actualTorusVol = brepMassProperties(torus.brep, 1).volume;
  assert.ok(
    Math.abs(actualTorusVol - exactTorusVol) / exactTorusVol < 1e-4,
    `Torus volume mismatch: got ${actualTorusVol}, expected ${exactTorusVol}`,
  );

  // Non-90° twist on closed circular spine refuses cleanly
  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        id: 'torus_circle_30_bad',
        spineCurve: torusSpine,
        profile: { kind: 'circle', radiusMM: 2.5 },
        twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 30 },
        stationCount: 24,
      }),
    /\[INVALID_INPUT\]/,
  );

  // 3. Uncapped circular sweep produces valid 4-face open sheet
  const sheet = buildTwistLawSweepSolid({
    id: 'sheet_circle',
    spineCurve: lineCurve('s_sh', [0, 0, 0], [0, 0, 20]),
    profile: { kind: 'circle', radiusMM: 3 },
    twistLaw: { kind: 'constant', angleDeg: 0 },
    stationCount: 12,
    capped: false,
  });
  assert.equal(sheet.valid, true, JSON.stringify(sheet.checkReport));
  assert.equal(sheet.brep.faces.length, 4);
  assert.equal(sheet.brep.bodies[0].kind, 'sheet');
  assert.equal(sheet.brep.shells[0].closed, false);
});

test('buildTwistLawSweepSolid refuses zero-length spines and non-finite/missing twistLaw angles with BarocssError (#5485)', () => {
  const validSpine = lineCurve('valid_spine', [0, 0, 0], [0, 0, 20]);
  const validProfile = { kind: 'rectangle', widthMM: 6, heightMM: 4 };
  const assertInvalidInput = (fn, label) => {
    assert.throws(
      fn,
      (err) => err instanceof BarocssError && err.code === 'INVALID_INPUT' && !(err instanceof TypeError),
      `Expected BarocssError(INVALID_INPUT) for ${label}`,
    );
  };

  // 1. Zero-length & sub-tolerance degenerate spines must refuse as degenerate arc length, never as closed loop
  const zeroSpine = lineCurve('zero_spine', [5, 5, 5], [5, 5, 5]);
  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: zeroSpine,
        profile: validProfile,
        twistLaw: { kind: 'constant', angleDeg: 0 },
      }),
    (err) =>
      err instanceof BarocssError &&
      err.code === 'INVALID_INPUT' &&
      /arc length/i.test(err.message),
  );

  const microSpine = lineCurve('micro_spine', [0, 0, 0], [0, 0, 1e-8]);
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: microSpine,
        profile: validProfile,
        twistLaw: { kind: 'constant', angleDeg: 0 },
      }),
    'sub-tolerance 1e-8 mm spine',
  );

  const nanSpine = lineCurve('nan_spine', [0, 0, 0], [0, NaN, 10]);
  assert.throws(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: nanSpine,
        profile: validProfile,
        twistLaw: { kind: 'constant', angleDeg: 0 },
      }),
    (err) => err instanceof BarocssError && !(err instanceof TypeError),
  );

  // 2. Non-finite & missing twistLaw angles across all twistLaw kinds
  const badNumbers = [NaN, Infinity, -Infinity, undefined];
  for (const bad of badNumbers) {
    assertInvalidInput(
      () =>
        buildTwistLawSweepSolid({
          spineCurve: validSpine,
          profile: validProfile,
          twistLaw: { kind: 'constant', angleDeg: bad },
        }),
      `constant.angleDeg=${String(bad)}`,
    );
    assertInvalidInput(
      () =>
        buildTwistLawSweepSolid({
          spineCurve: validSpine,
          profile: validProfile,
          twistLaw: { kind: 'linear', startAngleDeg: bad, endAngleDeg: 90 },
        }),
      `linear.startAngleDeg=${String(bad)}`,
    );
    assertInvalidInput(
      () =>
        buildTwistLawSweepSolid({
          spineCurve: validSpine,
          profile: validProfile,
          twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: bad },
        }),
      `linear.endAngleDeg=${String(bad)}`,
    );
    assertInvalidInput(
      () =>
        buildTwistLawSweepSolid({
          spineCurve: validSpine,
          profile: validProfile,
          twistLaw: { kind: 'cubic-ease', startAngleDeg: bad, endAngleDeg: 90 },
        }),
      `cubic-ease.startAngleDeg=${String(bad)}`,
    );
    assertInvalidInput(
      () =>
        buildTwistLawSweepSolid({
          spineCurve: validSpine,
          profile: validProfile,
          twistLaw: { kind: 'cubic-ease', startAngleDeg: 0, endAngleDeg: bad },
        }),
      `cubic-ease.endAngleDeg=${String(bad)}`,
    );
  }

  // 3. Expression evaluating to non-finite value, non-finite parameter, and unknown twistLaw kind
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: validProfile,
        twistLaw: { kind: 'expression', expr: '1 / (s - s)' },
      }),
    'expression division by zero',
  );
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: validProfile,
        twistLaw: { kind: 'expression', expr: 'k * s', parameters: { k: NaN } },
      }),
    'expression NaN parameter',
  );
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: validProfile,
        twistLaw: { kind: 'unknown-law' },
      }),
    'unsupported twistLaw kind',
  );

  // 4. Non-finite scale, stationCount, and rectangle dimensions
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: validProfile,
        twistLaw: { kind: 'constant', angleDeg: 0 },
        startScale: NaN,
      }),
    'NaN startScale',
  );
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: validProfile,
        twistLaw: { kind: 'constant', angleDeg: 0 },
        endScale: Infinity,
      }),
    'Infinity endScale',
  );
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: validProfile,
        twistLaw: { kind: 'constant', angleDeg: 0 },
        stationCount: NaN,
      }),
    'NaN stationCount',
  );
  assertInvalidInput(
    () =>
      buildTwistLawSweepSolid({
        spineCurve: validSpine,
        profile: { kind: 'rectangle', widthMM: NaN, heightMM: 4 },
        twistLaw: { kind: 'constant', angleDeg: 0 },
      }),
    'NaN rectangle widthMM',
  );
});
