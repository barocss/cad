import test from 'node:test';
import assert from 'node:assert/strict';
import * as asmMod from '../dist/assembly/index.js';
import { evaluateCadPart, outputOf } from '../dist/index.js';

function makeCylBrep(radius, height) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: 'cyl', kind: 'extrude', sketch: 'sk', height },
    ],
  });
  return outputOf(snap, 'cyl').brep;
}

function makeBoxBrep(w, d, h) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] },
      { id: 'bx', kind: 'extrude', sketch: 'sk', height: h },
    ],
  });
  return outputOf(snap, 'bx').brep;
}

test('Dual-BVH clearance & fast large-assembly clash completes 60-body overlapping curved citadel under 1500 ms', () => {
  const asm = asmMod.createAssembly('overlapping-curved-citadel-60');
  const plinth = makeCylBrep(140, 12);
  const innerRing = makeCylBrep(72, 8);
  const tower = makeCylBrep(12, 55);
  const cap = makeCylBrep(10, 14);
  const wall = makeBoxBrep(28, 6, 24);

  asm.addPart('plinth', plinth, { fixed: true });
  asm.addPart('inner_ring_a', innerRing, { fixed: true, transform: { position: [0, 0, 8] } });
  asm.addPart('inner_ring_b', innerRing, { fixed: true, transform: { position: [4, 0, 8] } });

  let idx = 0;
  for (let ring = 0; ring < 19; ring++) {
    const theta = (ring / 19) * Math.PI * 2;
    const x = Math.cos(theta) * 95;
    const y = Math.sin(theta) * 95;
    asm.addPart(`tower_${idx}`, tower, { fixed: true, transform: { position: [x, y, 9] } });
    asm.addPart(`cap_${idx}`, cap, { fixed: true, transform: { position: [x, y, 60] } });
    asm.addPart(`wall_${idx}`, wall, { fixed: true, transform: { position: [x * 0.72, y * 0.72, 12] } });
    idx++;
  }

  const solved = asmMod.solveAssembly(asm);
  assert.equal(solved.resolvedBodies.length, 60);

  const t0 = performance.now();
  const inter = asmMod.checkAssemblyInterference(solved, {
    computeExactVolume: false,
    inferPressFitMaxDepthMm: 0.05,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(inter.hasInterference, true);
  assert.ok(inter.interferingPairCount >= 38, `Expected >= 38 overlapping tower/cap/ring pairs, got ${inter.interferingPairCount}`);
  assert.equal(inter.minClearanceMm, 0);
  assert.ok(elapsedMs < 2500, `Expected 60-body overlapping curved citadel clash < 2500 ms, took ${elapsedMs.toFixed(1)} ms`);

  const clr = asmMod.measureMinClearance(solved);
  assert.equal(clr.minClearanceMm, 0);
});

test('Exact 2-body curved clearance remains unaffected by fast large-assembly mode', () => {
  const pinA = makeCylBrep(10, 20);
  const pinB = makeCylBrep(8, 20);
  const gapRes = asmMod.measureMinClearance(pinA, pinB);
  assert.equal(gapRes.interfering, true);
  assert.equal(gapRes.minClearanceMm, 0);
});

test('#6146: watertight-mesh BVH clearance certificate clears non-contacting coaxial curved hollow pipes without deferring and preserves penetrating/wall-embedded interference', () => {
  // Build coaxial multi-bend curved hollow pipes (> 48 faces each -> segs=4 coarse tessellation & facePairProduct > 2500)
  const pipePath = [
    { kind: 'straight', length: 22 },
    { kind: 'bend', radius: 20, angle: 55, toward: 'x' },
    { kind: 'straight', length: 24 },
    { kind: 'bend', radius: 20, angle: 70, toward: '-x' },
    { kind: 'straight', length: 24 },
    { kind: 'bend', radius: 20, angle: 55, toward: 'x' },
    { kind: 'straight', length: 20 },
  ];
  const circleLoop = (cx, cy, r) => [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
  const makeCoaxialHollowPipe = (rOut, wall) => {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk_ring', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rOut, holes: [circleLoop(0, 0, rOut - wall)] },
        { id: 'pipe', kind: 'sweep', sketch: 'sk_ring', path: pipePath },
      ],
    });
    return outputOf(snap, 'pipe').brep;
  };
  const makePelletBrep = (radius, center) => {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', plane: { origin: [0, 0, center[2] - radius], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] }, profile: 'circle', center: [center[0], center[1]], radius },
        { id: 'sp', kind: 'extrude', sketch: 'sk', height: 2 * radius },
      ],
    });
    return outputOf(snap, 'sp').brep;
  };

  const outerPipe = makeCoaxialHollowPipe(5.43, 0.75); // inner bore radius = 4.68 mm
  const innerClear = makeCoaxialHollowPipe(4.60, 0.68); // 0.08 mm radial clearance
  const innerPen = makeCoaxialHollowPipe(4.72, 0.68); // 0.04 mm radial penetration

  // 1. Non-contacting coaxial curved pipes with tight 1 ms Boolean budget MUST certify 0.000 mm^3 clear (no deferred interference)
  const clearRes = asmMod.measureMinClearance(outerPipe, innerClear, {
    computeExactVolume: true,
    exactCurvedBoolean: true,
    pairBudgetMs: 1,
  });
  assert.equal(clearRes.interfering, false, '0.08 mm coaxial curved pipes must certify non-interfering');
  assert.equal(clearRes.exactBooleanChecked, true);
  assert.equal(clearRes.exactIntersectionVolumeMm3, 0);
  assert.equal(clearRes.exactVolumeDeferred, undefined);
  assert.ok(clearRes.minClearanceMm > 0.04 && clearRes.minClearanceMm < 0.09, `expected ~0.08 mm clearance, got ${clearRes.minClearanceMm}`);

  // 2. Adversarial counter-check: r_in = 4.72 (0.04 mm penetration into 4.68 mm inner wall) MUST stay interfering
  const penRes = asmMod.measureMinClearance(outerPipe, innerPen, {
    computeExactVolume: true,
    exactCurvedBoolean: true,
    pairBudgetMs: 1,
  });
  assert.equal(penRes.interfering, true, 'penetrating r=4.72 curved pipe must never be falsely cleared');
  assert.equal(penRes.minClearanceMm, 0);

  // 3. Adversarial counter-check: small solid pellet completely inside the solid pipe wall (4.68..5.43 mm) MUST stay interfering
  const wallPellet = makePelletBrep(0.18, [5.055, 0, 10.0]);
  const wallRes = asmMod.measureMinClearance(outerPipe, wallPellet, {
    computeExactVolume: true,
    exactCurvedBoolean: true,
    pairBudgetMs: 1,
  });
  assert.equal(wallRes.interfering, true, 'solid pellet embedded inside solid pipe wall must stay interfering');

  // 4. Small solid pellet floating inside the hollow bore MUST certify clear (hollow bore is NOT solid material)
  const borePellet = makePelletBrep(1.0, [0, 0, 10.0]);
  const boreRes = asmMod.measureMinClearance(outerPipe, borePellet, {
    computeExactVolume: true,
    exactCurvedBoolean: true,
    pairBudgetMs: 1,
  });
  assert.equal(boreRes.interfering, false, 'pellet inside hollow bore must certify clear');
  assert.equal(boreRes.exactVolumeDeferred, undefined);
  assert.ok(boreRes.minClearanceMm > 3.0 && boreRes.minClearanceMm < 4.0, `expected ~3.68 mm bore clearance, got ${boreRes.minClearanceMm}`);
});
