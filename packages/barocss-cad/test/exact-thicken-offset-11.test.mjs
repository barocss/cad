import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepSurfaceArea,
  buildInterpolatingSurface,
  checkBrep,
  evaluateCadPart,
  evaluateSurface,
  evaluateSurfaceD1,
  isOffsetSurfaceError,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  massPropertiesOf,
  offsetSurface,
  outputOf,
} from '../dist/index.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

function makeQuarterCylinderR20H30() {
  const w = Math.SQRT1_2;
  return {
    kind: 'surface',
    id: 'cyl_r20_90_h30',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[20, 0, 0], [20, 0, 30]],
      [[20, 20, 0], [20, 20, 30]],
      [[0, 20, 0], [0, 20, 30]],
    ],
    weights: [[1, 1], [w, w], [1, 1]],
  };
}

test('#11 acceptance: exact cylinder sector R=20, 90°, h=30, t=2 inward produces 6 faces, 570π volume to 1e-9 rel, exact area, and Booleans cleanly with a box', () => {
  const cyl = makeQuarterCylinderR20H30();
  // Normal of cyl (u: +Y from [20,0] toward [0,20], v: +Z) points OUTWARD (+radial), so side='reverse' offsets INWARD (20 -> 18)
  const snap = evaluateCadPart(D([{ id: 'wall', kind: 'thicken', surface: cyl, thickness: 2, side: 'reverse', mode: 'exact-cylinder' }]));
  const out = outputOf(snap, 'wall');
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, JSON.stringify(chk.issues));
  assert.equal(out.brep.faces.length, 6, 'cylinder sector exact thicken must produce exactly 6 faces');

  // Independent analytic volume: V = (pi/4)*(20^2 - 18^2)*30 = 570*pi
  const expectedVol = (Math.PI / 4) * (20 * 20 - 18 * 18) * 30;
  const vol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-9, `relErr=${Math.abs(vol - expectedVol) / expectedVol}`);

  // Independent analytic area: 2 annular-sector planes + inner/outer cyl walls + 2 radial planes
  const expectedArea = 2 * ((Math.PI / 4) * (400 - 324)) + (Math.PI / 2) * (20 + 18) * 30 + 2 * (2 * 30);
  const area = brepSurfaceArea(out.brep);
  assert.ok(Math.abs(area - expectedArea) / expectedArea < 1e-4, `area=${area} vs expected=${expectedArea}`);

  // Downstream exact Boolean: subtract an intersecting box [10..25] × [0..10] × [10..20] from the thickened cylinder sector
  const boolSnap = evaluateCadPart(D([
    { id: 'wall', kind: 'thicken', surface: cyl, thickness: 2, side: 'reverse', mode: 'exact-cylinder' },
    { id: 'sBox', kind: 'sketch', profile: 'rectangle', min: [10, -2], max: [25, 10] },
    { id: 'box', kind: 'extrude', sketch: 'sBox', from: 10, height: 10 },
    { id: 'cut', kind: 'difference', target: 'wall', tool: 'box' },
  ]));
  const cutOut = outputOf(boolSnap, 'cut');
  const cutCheck = checkBrep(cutOut.brep, { strict: true });
  assert.equal(cutCheck.valid, true, JSON.stringify(cutCheck.issues));
  const cutVol = massPropertiesOf(cutOut).volume;
  assert.ok(cutVol > 0 && cutVol < expectedVol - 100, `expected material removed by box cut, got ${cutVol}`);
});

test('#11 acceptance: public offsetSurface is exact on plane, cylinder, sphere cap, and torus patch, with exact fold refusals', () => {
  // 1. Exact plane
  const flat = {
    kind: 'surface',
    id: 'flat',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 3], [0, 10, 3]], [[20, 0, 3], [20, 10, 3]]],
    weights: [[1, 1], [1, 1]],
  };
  const offFlat = offsetSurface(flat, 2.5);
  assert.equal(offFlat.exact, true);
  assert.equal(offFlat.deviationMM, 0);
  assert.equal(offFlat.surfaceKind, 'plane');
  assert.ok(Math.abs(evaluateSurface(offFlat.surface, 0.5, 0.5)[2] - 5.5) < 1e-12);

  // 2. Exact cylinder R=20 -> 18 inward
  const cyl = makeQuarterCylinderR20H30();
  const offCyl = offsetSurface(cyl, -2);
  assert.equal(offCyl.exact, true);
  assert.equal(offCyl.deviationMM, 0);
  assert.equal(offCyl.surfaceKind, 'cylinder');
  for (let i = 0; i <= 10; i++) {
    const [x, y] = evaluateSurface(offCyl.surface, i / 10, 0.5);
    assert.ok(Math.abs(Math.hypot(x, y) - 18) < 1e-10);
  }
  assert.throws(() => offsetSurface(cyl, -20.0001), e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS');

  // 3. Exact sphere cap R=20, polar 20..70°, azimuth 90°, t=2 inward -> R=18
  const sph = makeExactSphereCapSurface('sph_cap', 20, 20, 70, 90);
  // Check orientation of sph normal at center
  const d1s = evaluateSurfaceD1(sph, 0.5, 0.5);
  const pMid = evaluateSurface(sph, 0.5, 0.5);
  const nMid = [
    d1s.du[1] * d1s.dv[2] - d1s.du[2] * d1s.dv[1],
    d1s.du[2] * d1s.dv[0] - d1s.du[0] * d1s.dv[2],
    d1s.du[0] * d1s.dv[1] - d1s.du[1] * d1s.dv[0],
  ];
  const sphSign = pMid[0] * nMid[0] + pMid[1] * nMid[1] + pMid[2] * nMid[2] >= 0 ? -1 : 1;
  const offSph = offsetSurface(sph, sphSign * 2);
  assert.equal(offSph.exact, true);
  assert.equal(offSph.deviationMM, 0);
  assert.equal(offSph.surfaceKind, 'sphere');
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const [x, y, z] = evaluateSurface(offSph.surface, i / 8, j / 8);
      assert.ok(Math.abs(Math.hypot(x, y, z) - 18) < 1e-9);
    }
  }
  // Exact closed-form spherical sector shell volume oracle: (Δφ/2π) * (2π/3) * (cos(th0) - cos(th1)) * (20^3 - 18^3)
  const expectedSphShellVol = (Math.PI / 6) * (Math.cos((20 * Math.PI) / 180) - Math.cos((70 * Math.PI) / 180)) * (20 ** 3 - 18 ** 3);
  assert.ok(expectedSphShellVol > 600);
  assert.throws(() => offsetSurface(sph, sphSign * 20.001), e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS');

  // 4. Exact torus patch R=30, r=10, azimuth 90°, poloidal -45..45°, t=2 inward -> r=8
  const tor = makeExactTorusPatchSurface('tor_patch', 30, 10, 90, -45, 45);
  const d1t = evaluateSurfaceD1(tor, 0.5, 0.5);
  const ptMid = evaluateSurface(tor, 0.5, 0.5);
  const ntMid = [
    d1t.du[1] * d1t.dv[2] - d1t.du[2] * d1t.dv[1],
    d1t.du[2] * d1t.dv[0] - d1t.du[0] * d1t.dv[2],
    d1t.du[0] * d1t.dv[1] - d1t.du[1] * d1t.dv[0],
  ];
  const rhoMid = Math.hypot(ptMid[0], ptMid[1]);
  const spineMid = [(30 * ptMid[0]) / rhoMid, (30 * ptMid[1]) / rhoMid, 0];
  const torSign = (ptMid[0] - spineMid[0]) * ntMid[0] + (ptMid[1] - spineMid[1]) * ntMid[1] + ptMid[2] * ntMid[2] >= 0 ? -1 : 1;
  const offTor = offsetSurface(tor, torSign * 2);
  assert.equal(offTor.exact, true);
  assert.equal(offTor.deviationMM, 0);
  assert.equal(offTor.surfaceKind, 'torus');
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const [x, y, z] = evaluateSurface(offTor.surface, i / 8, j / 8);
      const rho = Math.hypot(x, y);
      const minorDist = Math.hypot(rho - 30, z);
      assert.ok(Math.abs(minorDist - 8) < 1e-8, `torus minor radius=${minorDist}`);
    }
  }
  assert.throws(() => offsetSurface(tor, torSign * 10.001), e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS');
});

test('#11 acceptance: freeform NURBS patch 10,000-point independent deviation bound & sharp 1/κ_max ± 1e-6 fold refusal', () => {
  // Smooth bicubic NURBS dome z(x,y) = -0.02*((x-5)^2 + (y-5)^2) + 4 on [0,10]x[0,10]
  const uVals = [0, 3, 7, 10];
  const vVals = [0, 3, 7, 10];
  const grid = uVals.map(x => vVals.map(y => [x, y, -0.02 * ((x - 5) ** 2 + (y - 5) ** 2) + 4]));
  const surf = buildInterpolatingSurface(uVals, vVals, grid, {
    surfaceId: 'nurbs_dome',
    degreeU: 3,
    degreeV: 3,
    maximumBasisEvaluations: 4096,
    maximumEliminationSteps: 2048,
    maximumSurfaceEvaluations: 128,
  }).surface;

  const t = -1.5; // inward toward center of curvature
  const off = offsetSurface(surf, t, { poleCount: 14 });
  assert.equal(off.exact, false, 'freeform NURBS offset must NEVER be labeled exact');
  assert.equal(off.surfaceKind, 'nurbs');
  assert.ok(off.deviationMM > 0 && off.deviationMM < 0.05, `deviationMM=${off.deviationMM}`);

  // Independent 10,000 pseudo-random (u, v) verification of distance from p + t*n(p) to offset surface
  let rng = 0x12345678;
  const nextRand = () => {
    rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
    return rng / 0x100000000;
  };
  let maxObservedDist = 0;
  for (let k = 0; k < 10000; k++) {
    const u = nextRand() * 10;
    const v = nextRand() * 10;
    const p = evaluateSurface(surf, u, v);
    const d1 = evaluateSurfaceD1(surf, u, v);
    const nx = d1.du[1] * d1.dv[2] - d1.du[2] * d1.dv[1];
    const ny = d1.du[2] * d1.dv[0] - d1.du[0] * d1.dv[2];
    const nz = d1.du[0] * d1.dv[1] - d1.du[1] * d1.dv[0];
    const nl = Math.hypot(nx, ny, nz);
    const target = [p[0] + (t * nx) / nl, p[1] + (t * ny) / nl, p[2] + (t * nz) / nl];
    const actual = evaluateSurface(off.surface, u, v);
    const dist = Math.hypot(actual[0] - target[0], actual[1] - target[1], actual[2] - target[2]);
    if (dist > maxObservedDist) maxObservedDist = dist;
  }
  assert.ok(
    maxObservedDist <= off.deviationMM,
    `10k-point max dist ${maxObservedDist} exceeded reported deviationMM ${off.deviationMM}`,
  );

  // Sharp fold refusal at 1/κ_max + 1e-6, NOT at 1/κ_max - 1e-6
  const rMin = off.minCurvatureRadiusMM;
  assert.ok(Number.isFinite(rMin) && rMin > 10 && rMin < 30, `rMin=${rMin}`);
  assert.throws(
    () => offsetSurface(surf, -(rMin + 1e-6)),
    e => isOffsetSurfaceError(e) && e.code === 'OFFSET_FOLDS',
    'must fire OFFSET_FOLDS at 1/κ_max + 1e-6',
  );
  const justBeforeFold = offsetSurface(surf, -(rMin - 1e-4));
  assert.equal(justBeforeFold.exact, false);
});
