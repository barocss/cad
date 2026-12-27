import test from 'node:test';
import assert from 'node:assert/strict';
import { thickenSheetExact } from '../dist/features/offset-surface-sheet.js';
import {
  brepMassProperties,
  capSurfaceSheet,
  checkBrep,
  evaluateCadPart,
  evaluateSurface,
  evaluateSurfaceD1,
  isOffsetSurfaceError,
  lineCurve,
  offsetSurface,
  offsetSurfaceSheet,
  outputOf,
  revolveSurfaceSheet,
} from '../dist/index.js';

test('#4565: offsetSurfaceSheet on 360-deg closed torus preserves analytic torus seams into 1 closed solid shell with exact volume', () => {
  const rTorus = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
        profile: 'circle',
        center: [30, 0],
        radius: 10,
      },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  });
  const torus = outputOf(rTorus, 'rv').brep;
  const off = offsetSurfaceSheet({ brep: torus, faces: torus.faces.map(f => f.id), distance: 2 });
  const chk = checkBrep(off.brep, { strict: true });
  assert.equal(chk.valid, true, `offset torus strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(off.brep.shells.length, 1, 'offset torus must remain 1 connected shell');
  assert.equal(off.brep.shells[0].closed, true, 'offset torus shell must remain closed');
  assert.equal(off.brep.bodies[0].kind, 'solid');

  const vol = brepMassProperties(off.brep, 1).volume;
  const expectedVol = 2 * Math.PI * Math.PI * 30 * 12 * 12;
  assert.ok(
    Math.abs(vol - expectedVol) / expectedVol < 1e-4,
    `expected volume ~${expectedVol.toFixed(1)}, got ${vol.toFixed(1)}`,
  );
});

test('#4565: offsetSurfaceSheet on drafted conical frustum merges G1 seams into 1 shell and caps into strict solid', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const rCone = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30, draft: -10 },
    ],
  });
  const cone = outputOf(rCone, 'ex').brep;
  const coneSideIds = cone.faces.filter(f => f.analytic?.kind === 'cone').map(f => f.id);
  assert.ok(coneSideIds.length >= 2);

  const off = offsetSurfaceSheet({ brep: cone, faces: coneSideIds, distance: 2 });
  const chk = checkBrep(off.brep, { strict: true });
  assert.equal(chk.valid, true, `offset cone strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(off.brep.shells.length, 1, 'G1 conical frustum side faces must stitch into 1 shell');

  const capped = capSurfaceSheet({ brep: off.brep, mode: 'solid' });
  const capChk = checkBrep(capped.brep, { strict: true });
  assert.equal(capChk.valid, true, `capped offset cone strict check failed: ${capChk.issues.join('; ')}`);
  assert.equal(capped.brep.shells.length, 1);
  assert.equal(capped.brep.shells[0].closed, true);
});

test('#5652: offsetSurface detects and offsets exact cones (U/V azimuth, tilted, bore, apex, and fold refusal)', () => {
  const w = Math.SQRT1_2;
  const coneU = {
    kind: 'surface', id: 'cone_u', degreeU: 2, degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[6, 0, 0], [12, 0, 8]], [[6, 6, 0], [12, 12, 8]], [[0, 6, 0], [0, 12, 8]]],
    weights: [[1, 1], [w, w], [1, 1]],
  };
  const coneV = {
    kind: 'surface', id: 'cone_v', degreeU: 1, degreeV: 2,
    knotsU: [0, 0, 1, 1], knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints: [[[6, 0, 0], [6, 6, 0], [0, 6, 0]], [[12, 0, 8], [12, 12, 8], [0, 12, 8]]],
    weights: [[1, w, 1], [1, w, 1]],
  };
  const unitN = (s, u, v) => {
    const d1 = evaluateSurfaceD1(s, u, v);
    const n = [
      d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1],
      d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2],
      d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0],
    ];
    const l = Math.hypot(...n);
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  const checkExactConeOffset = (sf, d, label) => {
    const off = offsetSurface(sf, d);
    assert.equal(off.exact, true, `${label}: expected exact`);
    assert.equal(off.deviationMM, 0, `${label}: expected 0 deviation`);
    assert.equal(off.surfaceKind, 'cone', `${label}: expected cone`);
    let maxErr = 0;
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
      const u = i / 8, v = j / 8;
      const p = evaluateSurface(sf, u, v), n = unitN(sf, u, v);
      const tgt = [p[0] + d * n[0], p[1] + d * n[1], p[2] + d * n[2]];
      const act = evaluateSurface(off.surface, u, v);
      maxErr = Math.max(maxErr, Math.hypot(act[0] - tgt[0], act[1] - tgt[1], act[2] - tgt[2]));
    }
    assert.ok(maxErr < 1e-10, `${label}: maxErr=${maxErr}`);
    return off;
  };
  // coneU normal points inward (r0=6, cosA=0.8 -> fold at +7.5); coneV normal points outward (fold at -7.5)
  const nU = unitN(coneU, 0.5, 0.5), pU = evaluateSurface(coneU, 0.5, 0.5);
  const inSignU = pU[0] * nU[0] + pU[1] * nU[1] >= 0 ? -1 : 1;
  const nV = unitN(coneV, 0.5, 0.5), pV = evaluateSurface(coneV, 0.5, 0.5);
  const inSignV = pV[0] * nV[0] + pV[1] * nV[1] >= 0 ? -1 : 1;
  checkExactConeOffset(coneU, -inSignU * 2, 'coneU_out');
  checkExactConeOffset(coneU, inSignU * 7.499, 'coneU_near_fold');
  assert.throws(() => offsetSurface(coneU, inSignU * 7.501), e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS');
  checkExactConeOffset(coneV, -inSignV * 2, 'coneV_out');
  checkExactConeOffset(coneV, inSignV * 2, 'coneV_in');
  assert.throws(() => offsetSurface(coneV, inSignV * 7.501), e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS');

  // Tilted, off-origin cone (axis [-0.8, 0, 0.6], origin [10, -20, 15])
  const a = [-0.8, 0, 0.6], e1 = [0.6, 0, 0.8], e2 = [0, 1, 0], org = [10, -20, 15];
  const mapPt = ([x, y, z]) => [
    org[0] + x * e1[0] + y * e2[0] + z * a[0],
    org[1] + x * e1[1] + y * e2[1] + z * a[1],
    org[2] + x * e1[2] + y * e2[2] + z * a[2],
  ];
  const tiltedCone = { ...coneV, id: 'cone_tilted', controlPoints: coneV.controlPoints.map(row => row.map(mapPt)) };
  checkExactConeOffset(tiltedCone, 2, 'tilted_pos');
  checkExactConeOffset(tiltedCone, -2, 'tilted_neg');

  // Apex cone (r0=0): inward folds with OFFSET_FOLDS; outward fails cleanly without NaN
  const apexCone = {
    kind: 'surface', id: 'cone_apex', degreeU: 2, degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 0], [10, 0, 20]], [[0, 0, 0], [10, 10, 20]], [[0, 0, 0], [0, 10, 20]]],
    weights: [[1, 1], [w, w], [1, 1]],
  };
  const nA = unitN(apexCone, 0.5, 0.5), pA = evaluateSurface(apexCone, 0.5, 0.5);
  const inSignA = pA[0] * nA[0] + pA[1] * nA[1] >= 0 ? -1 : 1;
  assert.throws(() => offsetSurface(apexCone, inSignA * 1), e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS');
  assert.throws(() => offsetSurface(apexCone, -inSignA * 1), /degenerate normal/);
});

test('#5652: surface_revolve C0 meridian chains thicken analytically across sweeps, sides, closed polygons, CW, tilted axes, and folds', () => {
  const segs = [lineCurve('c0', [15, 0, 0], [25, 0, 10]), lineCurve('c1', [25, 0, 10], [20, 0, 30])];

  const runThicken = (id, brep, thickness, side) => {
    const th = thickenSheetExact({ id, brep, thickness, side });
    assert.ok(th, `${id}: expected exact thickened solid`);
    return th;
  };
  const makeRevThicken = (id, curves, axisOrigin, axisDirection, angle, thickness, side) => {
    const sr = revolveSurfaceSheet({ id: `${id}_sr`, curves, axisOrigin, axisDirection, angle }).brep;
    return { sr, th: runThicken(id, sr, thickness, side) };
  };

  // Sweep coverage 90/180/270/360 x side normal/reverse/both with exact mitered Pappus volumes
  for (const angle of [90, 180, 270, 360]) {
    const frac = angle / 360;
    const expected = { normal: 8668.9324 * frac, reverse: 10134.4104 * frac, both: 9387.825 * frac };
    for (const side of ['normal', 'reverse', 'both']) {
      const { sr, th } = makeRevThicken(`rv_${angle}_${side}`, segs, [0, 0, 0], [0, 0, 1], angle, 2, side);
      const chk = checkBrep(th, { strict: true });
      assert.equal(chk.valid, true, `${angle}/${side}: ${chk.issues.join('; ')}`);
      assert.ok(th.faces.length <= 16, `${angle}/${side}: faces=${th.faces.length}`);
      const vol = brepMassProperties(th, 1).volume;
      assert.ok(Math.abs(vol - expected[side]) / expected[side] < 1e-4, `${angle}/${side}: vol=${vol} vs ${expected[side]}`);
      if (angle === 180 && side === 'reverse') {
        const ySrc = Math.sign(evaluateSurface(sr.faces[0].surface, 0.5, 0.5)[1]);
        const coneFaces = th.faces.filter(f => f.analytic?.kind === 'cone');
        assert.ok(coneFaces.length > 0);
        for (const f of coneFaces) {
          assert.equal(Math.sign(evaluateSurface(f.surface, 0.5, 0.5)[1]), ySrc, '180-deg thicken must stay in original half-space');
        }
      }
    }
  }

  // Tilted off-origin axis (210 deg)
  const tilted = makeRevThicken(
    'rv_tilt',
    [lineCurve('c0', [25, -5, 20], [35, -5, 30]), lineCurve('c1', [35, -5, 30], [40, -5, 50])],
    [10, -5, 20], [0.6, 0, 0.8], 210, 2, 'normal',
  ).th;
  assert.equal(checkBrep(tilted, { strict: true }).valid, true);
  assert.equal(tilted.faces.length, 14);
  assert.ok(brepMassProperties(tilted, 1).volume > 2500);

  // Closed sharp polygon (no corner_r): 360 -> 2 closed shells, 180 -> 1 closed shell
  const rect = [
    lineCurve('c0', [12, 0, 0], [22, 0, 0]),
    lineCurve('c1', [22, 0, 0], [22, 0, 20]),
    lineCurve('c2', [22, 0, 20], [12, 0, 20]),
    lineCurve('c3', [12, 0, 20], [12, 0, 0]),
  ];
  const expClosed = Math.PI * (22 * 22 - 12 * 12) * 20 - Math.PI * (20 * 20 - 14 * 14) * 16;
  const cl360 = makeRevThicken('cl360', rect, [0, 0, 0], [0, 0, 1], 360, 2, 'normal').th;
  assert.equal(checkBrep(cl360, { strict: true }).valid, true);
  assert.equal(cl360.shells.length, 2);
  assert.equal(cl360.faces.length, 16);
  assert.ok(Math.abs(brepMassProperties(cl360, 1).volume - expClosed) / expClosed < 1e-4);
  const cl180 = makeRevThicken('cl180', rect, [0, 0, 0], [0, 0, 1], 180, 2, 'normal').th;
  assert.equal(checkBrep(cl180, { strict: true }).valid, true);
  assert.equal(cl180.shells.length, 1);
  assert.equal(cl180.faces.length, 10);
  assert.ok(Math.abs(brepMassProperties(cl180, 1).volume - expClosed / 2) / (expClosed / 2) < 1e-4);

  // CW reversed meridian chain matches CCW volume identically when thickened toward the same side
  const cwTh = makeRevThicken(
    'rv_cw',
    [lineCurve('c0', [20, 0, 30], [25, 0, 10]), lineCurve('c1', [25, 0, 10], [15, 0, 0])],
    [0, 0, 0], [0, 0, 1], 360, 2, 'reverse',
  ).th;
  assert.equal(checkBrep(cwTh, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(cwTh, 1).volume - 8668.9324) / 8668.9324 < 1e-4);

  // OFFSET_FOLDS refusal when inward offset crosses the axis
  const foldSr = revolveSurfaceSheet({
    id: 'rv_fold_sr',
    curves: [lineCurve('c0', [5, 0, 0], [10, 0, 10]), lineCurve('c1', [10, 0, 10], [6, 0, 20])],
    axisOrigin: [0, 0, 0], axisDirection: [0, 0, 1], angle: 360,
  }).brep;
  assert.throws(() => runThicken('rv_fold', foldSr, 20, 'normal'), /OFFSET_FOLDS/);
});
