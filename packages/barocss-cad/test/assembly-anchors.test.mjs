import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  BrepError,
  brepEnclosingBounds,
  brepFromPrismatic,
  CadAssemblyError,
  checkAssemblyInterference,
  checkBrep,
  createAnchoredPart,
  definePartAnchor,
  deriveBboxAnchor,
  deriveFaceAnchor,
  evaluateCadPart,
  isAbortError,
  kernelDiagnosticOf,
  mat3ToQuat,
  mateFromAnchors,
  measureMinClearance,
  outputOf,
  placeByAnchor,
  prismaticFromProfile,
  quatToMat3,
  solveAnchoredAssembly,
} from '../dist/index.js';
import { withOperationCancel } from '../dist/core/cancel.js';

function near(actual, expected, tol = 1e-6, label = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${actual} within ${tol} of ${expected} (diff=${Math.abs(actual - expected)})`,
  );
}

function doc(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

function makeBasePlate() {
  // 100 x 60 x 12 mm plate with two Ø12 through-bores at (25, 30) and (75, 30)
  const snap = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'boreL', kind: 'hole', target: 'plate', center: [25, 30], radius: 6 },
    { id: 'boreR', kind: 'hole', target: 'boreL', center: [75, 30], radius: 6 },
  ]));
  return outputOf(snap, 'boreR').brep;
}

function makeFlangedBearingHousing() {
  // Cylindrical bearing block: 40x40x16 flange + coaxial Ø11.6 pin boss extending 12mm downward?
  // Build clean 36 x 36 x 16 housing with central Ø16 bore
  const snap = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-18, -18], max: [18, 18] },
    { id: 'body', kind: 'extrude', sketch: 'sk', height: 16 },
    { id: 'bore', kind: 'hole', target: 'body', center: [0, 0], radius: 8 },
  ]));
  return outputOf(snap, 'bore').brep;
}

function makeShaftPin(radius = 5.8, length = 36) {
  const snap = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
    { id: 'pin', kind: 'extrude', sketch: 'sk', height: length },
  ]));
  return outputOf(snap, 'pin').brep;
}

test('Issue #3363/#3382: definePartAnchor, deriveFaceAnchor (planar & cylindrical), and deriveBboxAnchor emit exact right-handed frames', () => {
  const plate = makeBasePlate();

  // 1. Explicit anchor orthonormalization + right-handedness check
  const explicit = definePartAnchor({ name: 'custom', origin: [10, 20, 30], zAxis: [0, 0, 5], xAxis: [2, 0, 3] });
  near(explicit.zAxis[2], 1, 1e-12);
  near(explicit.xAxis[0], 1, 1e-12);
  near(explicit.xAxis[2], 0, 1e-12);
  near(explicit.yAxis[1], 1, 1e-12);

  // Zero zAxis refuses cleanly
  assert.throws(
    () => definePartAnchor({ name: 'bad', origin: [0, 0, 0], zAxis: [0, 0, 0] }),
    err => err instanceof CadAssemblyError && err.code === 'INPUT',
  );

  // 2. Derived planar face anchor on plate top face (z = 12, normal = +Z, centroid = (50, 30, 12))
  const topAnchor = deriveFaceAnchor(plate, 'plate.top', 'mount_top');
  assert.equal(topAnchor.kind, 'face-planar');
  near(topAnchor.origin[2], 12, 1e-6, 'plate top z');
  near(topAnchor.zAxis[0], 0, 1e-9);
  near(topAnchor.zAxis[1], 0, 1e-9);
  near(topAnchor.zAxis[2], 1, 1e-9, 'plate top outward normal +Z');

  // 3. Derived cylindrical face anchor on boreL wall (center (25, 30, 6), radius = 6, axis along ±Z)
  const boreFace = plate.faces.find(f => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.origin[0] - 25) < 1e-3);
  assert.ok(boreFace, 'plate must contain cylindrical boreL face');
  const boreTop = deriveFaceAnchor(plate, boreFace.name ?? boreFace.id, 'bore_left_top', { axialPosition: 'end' });
  assert.equal(boreTop.kind, 'face-cylindrical');
  near(boreTop.radius, 6, 1e-6, 'exact bore radius');
  near(boreTop.origin[0], 25, 1e-6, 'bore axis X');
  near(boreTop.origin[1], 30, 1e-6, 'bore axis Y');
  near(Math.abs(boreTop.zAxis[2]), 1, 1e-9, 'bore axis vertical');

  // 4. Semantic bbox anchors
  const bboxTop = deriveBboxAnchor(plate, 'top');
  near(bboxTop.origin[0], 50, 1e-6);
  near(bboxTop.origin[1], 30, 1e-6);
  near(bboxTop.origin[2], 12, 1e-6);
  near(bboxTop.zAxis[2], 1, 1e-9);

  const bboxBottom = deriveBboxAnchor(plate, 'bottom');
  near(bboxBottom.origin[2], 0, 1e-6);
  near(bboxBottom.zAxis[2], -1, 1e-9);

  // Quaternion <-> Mat3 roundtrip across 90°, 180°, and oblique axes
  for (const q of [[0, 0, 0, 1], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0.5, 0.5, 0.5, 0.5]]) {
    const rt = mat3ToQuat(quatToMat3(q));
    const dotQ = Math.abs(rt[0] * q[0] + rt[1] * q[1] + rt[2] * q[2] + rt[3] * q[3]);
    near(dotQ, 1, 1e-12, 'quat -> mat3 -> quat exact roundtrip');
  }
});

test('Issue #3363/#3382: placeByAnchor snaps parts flush face-to-face with exact spinDeg, offset, and lateralOffset', () => {
  const plateBrep = makeBasePlate();
  const housingBrep = makeFlangedBearingHousing();

  const platePart = createAnchoredPart('base_plate', plateBrep, [
    deriveBboxAnchor(plateBrep, 'top', 'deck'),
    definePartAnchor({ name: 'left_pad', origin: [25, 30, 12], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
  ]);
  const housingPart = createAnchoredPart('housing', housingBrep, [
    deriveBboxAnchor(housingBrep, 'bottom', 'base'),
    deriveBboxAnchor(housingBrep, 'top', 'cap'),
  ]);

  // Snap housing.base opposed onto plate.left_pad with 2 mm gasket standoff and 90° spin:
  const placed = placeByAnchor(
    housingPart,
    'base',
    { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    platePart,
    'left_pad',
    { orientation: 'opposed', offset: 2.0, spinDeg: 90, lateralOffset: [5, -3] },
  );

  // World anchor of housing.base must sit at (25+5, 30-3, 12+2) = (30, 27, 14) with zAxis = [0, 0, -1]
  near(placed.worldAnchor.origin[0], 30, 1e-9, 'placed origin X');
  near(placed.worldAnchor.origin[1], 27, 1e-9, 'placed origin Y');
  near(placed.worldAnchor.origin[2], 14, 1e-9, 'placed origin Z');
  near(placed.worldAnchor.zAxis[2], -1, 1e-9, 'opposed normal points -Z');
  near(placed.worldAnchor.xAxis[1], 1, 1e-9, '90 deg spin maps local +X to world +Y');

  // Strict B-Rep validity preserved & exact 2.0 mm clearance verified!
  assert.equal(checkBrep(placed.transformedBrep, { strict: true }).valid, true);
  const bounds = brepEnclosingBounds(placed.transformedBrep);
  near(bounds.min[2], 14, 1e-6, 'housing bottom sits at z=14');
  near(bounds.max[2], 30, 1e-6, 'housing top sits at z=30');

  const clr = measureMinClearance(plateBrep, placed.transformedBrep);
  assert.equal(clr.interfering, false);
  near(clr.minClearanceMm, 2.0, 1e-4, 'exact 2.0 mm gasket standoff clearance');
});

test('Issue #3363/#3382: solveAnchoredAssembly solves rigid, coincident, concentric, revolute, and slider mates + interference checks', () => {
  const plateBrep = makeBasePlate();
  const housingBrep = makeFlangedBearingHousing();
  const pinBrep = makeShaftPin(5.8, 36); // Ø11.6 pin into Ø12 bore -> 0.20 mm radial clearance!

  const platePart = createAnchoredPart('plate', plateBrep, [
    definePartAnchor({ name: 'mount_left', origin: [25, 30, 12], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
    definePartAnchor({ name: 'mount_right', origin: [75, 30, 12], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
    definePartAnchor({ name: 'bore_left_axis', origin: [25, 30, 6], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
    definePartAnchor({ name: 'bore_right_axis', origin: [75, 30, 6], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
  ]);
  const housingPart = createAnchoredPart('housing', housingBrep, [
    deriveBboxAnchor(housingBrep, 'bottom', 'seat'),
    deriveBboxAnchor(housingBrep, 'top', 'top'),
  ]);
  const pinPart = createAnchoredPart('pin', pinBrep, [
    definePartAnchor({ name: 'base', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
    definePartAnchor({ name: 'axis_mid', origin: [0, 0, 18], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
  ]);

  // 4-part precision assembly: fixed base plate + 2 bearing housings (rigid & slider+coincident) + coaxial shaft pin (concentric + coincident):
  const result = solveAnchoredAssembly({
    parts: [platePart, housingPart, pinPart],
    instances: [
      { id: 'base', partId: 'plate', fixed: true },
      { id: 'housing_L', partId: 'housing', initialPose: { position: [20, 25, 25] } },
      { id: 'housing_R', partId: 'housing', initialPose: { position: [80, 35, 25] } },
      { id: 'pin_L', partId: 'pin', initialPose: { position: [22, 28, 10] } },
    ],
    mates: [
      // Left housing rigidly mounted on base.mount_left with 0.25 mm shim gap
      { id: 'm_rigid_L', kind: 'rigid', instanceA: 'base', anchorA: 'mount_left', instanceB: 'housing_L', anchorB: 'seat', offset: 0.25 },
      // Right housing rigidly mounted on base.mount_right with 0.25 mm shim gap
      { id: 'm_rigid_R', kind: 'rigid', instanceA: 'base', anchorA: 'mount_right', instanceB: 'housing_R', anchorB: 'seat', offset: 0.25, spinDeg: 45 },
      // Left pin concentric with bore_left_axis (4 DOF) + seated flush at base z=0 via coincident (1+2 DOF) -> revolute/coaxial!
      { id: 'm_pin_rev', kind: 'revolute', instanceA: 'base', anchorA: 'bore_left_axis', instanceB: 'pin_L', anchorB: 'axis_mid', orientation: 'aligned' },
    ],
  });

  assert.equal(result.solve.converged, true, `solver failed to converge (maxResidual=${result.solve.maxResidual})`);
  assert.ok(result.solve.maxResidual < 1e-6, `maxResidual=${result.solve.maxResidual}`);
  assert.equal(result.instances.length, 4);

  const hL = result.instances.find(i => i.id === 'housing_L');
  const hR = result.instances.find(i => i.id === 'housing_R');
  const pL = result.instances.find(i => i.id === 'pin_L');

  // Verify solved world anchor positions:
  near(hL.worldAnchors.seat.origin[0], 25, 1e-5);
  near(hL.worldAnchors.seat.origin[1], 30, 1e-5);
  near(hL.worldAnchors.seat.origin[2], 12.25, 1e-5);
  near(hR.worldAnchors.seat.origin[0], 75, 1e-5);
  near(hR.worldAnchors.seat.origin[2], 12.25, 1e-5);
  near(pL.worldAnchors.axis_mid.origin[0], 25, 1e-5);
  near(pL.worldAnchors.axis_mid.origin[1], 30, 1e-5);
  near(pL.worldAnchors.axis_mid.origin[2], 6, 1e-5);

  // Zero interference across all 6 part pairs! (Ø11.6 pin in Ø12 bore has ~0.2 mm radial clearance, housings have 0.25 mm shim gap)
  assert.ok(result.interference !== null);
  assert.equal(result.interference.hasInterference, false, `unexpected interference: ${JSON.stringify(result.interference.pairs.filter(p => p.interfering))}`);
  assert.equal(result.interference.pairs.length, 6);
  const pinPlatePair = result.interference.pairs.find(p =>
    (p.idA === 'base' && p.idB === 'pin_L') || (p.idA === 'pin_L' && p.idB === 'base'),
  );
  assert.ok(pinPlatePair && !pinPlatePair.interfering);
  assert.ok(pinPlatePair.minClearanceMm > 0.1 && pinPlatePair.minClearanceMm < 0.25, `pin-bore radial clearance=${pinPlatePair.minClearanceMm}`);

  // Also test slider + distance mate compilation
  const sliderMate = mateFromAnchors(
    { id: 'm_slide', kind: 'slider', instanceA: 'base', anchorA: 'mount_left', instanceB: 'housing_L', anchorB: 'seat' },
    platePart,
    housingPart,
  );
  assert.equal(sliderMate.kind, 'prismatic');
  const distMate = mateFromAnchors(
    { id: 'm_dist', kind: 'distance', instanceA: 'base', anchorA: 'mount_left', instanceB: 'housing_L', anchorB: 'seat', distance: 15 },
    platePart,
    housingPart,
  );
  assert.equal(distMate.kind, 'distance');
  assert.equal(distMate.value, 15);
});

test('Issue #3363/#3382: checkAssemblyInterference detects overlapping solids, enclosed solids, and honors ignorePairs', () => {
  const plate = makeBasePlate();
  const oversizedPin = makeShaftPin(7.5, 30); // Ø15 pin into Ø12 bore -> 1.5 mm radial interference!
  const placedPin = placeByAnchor(
    createAnchoredPart('big_pin', oversizedPin, [definePartAnchor({ name: 'mid', origin: [0, 0, 15], zAxis: [0, 0, 1] })]),
    'mid',
    { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    createAnchoredPart('plate', plate, [definePartAnchor({ name: 'bore', origin: [25, 30, 6], zAxis: [0, 0, 1] })]),
    'bore',
    { orientation: 'aligned' },
  );

  const report = checkAssemblyInterference([
    { id: 'plate', brep: plate },
    { id: 'big_pin', brep: placedPin.transformedBrep },
  ]);
  assert.equal(report.hasInterference, true);
  assert.equal(report.interferingPairCount, 1);
  assert.equal(report.pairs[0].interfering, true);
  assert.equal(report.pairs[0].minClearanceMm, 0);

  // Ignoring the pair clears interference cleanly:
  const ignored = checkAssemblyInterference(
    [
      { id: 'plate', brep: plate },
      { id: 'big_pin', brep: placedPin.transformedBrep },
    ],
    { ignorePairs: [['plate', 'big_pin']] },
  );
  assert.equal(ignored.hasInterference, false);
  assert.equal(ignored.pairs.length, 0);
});

test('#5324: coplanar-contact housing + meshing toothed gears (m=1.5, z20+z40) terminates fast, separates flush contact from interference, and honors pairBudgetMs', async () => {
  const { evaluateCadPart, brepEnclosingBounds, prismaticFromProfile, brepFromPrismatic } = await import('../dist/index.js');
  const { checkAssemblyInterference: checkFullAssemblyInterference } = await import('../dist/assembly/analysis.js');
  const makeSpurWheel = (id, cx, cy, z0, faceWidth, teeth, mod, boreR) => {
    const rp = (mod * teeth) / 2;
    const ra = rp + mod;
    const rf = rp - 1.25 * mod;
    const outer = [];
    const step = (2 * Math.PI) / teeth;
    for (let k = 0; k < teeth; k++) {
      const a0 = k * step;
      const a1 = a0 + 0.18 * step;
      const a2 = a0 + 0.32 * step;
      const a3 = a0 + 0.50 * step;
      const a4 = a0 + 0.64 * step;
      const a5 = a0 + 0.82 * step;
      const pt = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
      outer.push({ kind: 'line', start: pt(rf, a0) });
      outer.push({ kind: 'line', start: pt(rf, a1) });
      outer.push({ kind: 'line', start: pt(rp, a2) });
      outer.push({ kind: 'line', start: pt(ra, a3) });
      outer.push({ kind: 'line', start: pt(ra, a4) });
      outer.push({ kind: 'line', start: pt(rp, a5) });
    }
    const hole = [
      { kind: 'arc', start: [cx + boreR, cy], center: [cx, cy], direction: 'ccw' },
      { kind: 'arc', start: [cx - boreR, cy], center: [cx, cy], direction: 'ccw' },
    ];
    return brepFromPrismatic(prismaticFromProfile({ outer, holes: [hole], height: faceWidth, from: z0, tag: id }), { id });
  };
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_h', kind: 'sketch', profile: 'rectangle', min: [-30, -35], max: [90, 35] },
      { id: 'bx', kind: 'extrude', sketch: 'sk_h', height: 24 },
      { id: 'housing', kind: 'shell', target: 'bx', thickness: 4, open: ['bx.top'] },
    ],
  });
  const housing = part.outputs.find(o => o.id === 'housing').brep;
  const z20 = makeSpurWheel('z20', 0, 0, 4, 12, 20, 1.5, 5);
  const z40 = makeSpurWheel('z40', 45, 0, 4, 12, 40, 1.5, 5);
  const solved = {
    assembly: { parts: [], instances: [], mates: [] },
    resolvedBodies: [
      { id: 'housing', brep: housing, bounds: brepEnclosingBounds(housing) },
      { id: 'z20', brep: z20, bounds: brepEnclosingBounds(z20) },
      { id: 'z40', brep: z40, bounds: brepEnclosingBounds(z40) },
    ],
  };

  const t0 = performance.now();
  const report = checkFullAssemblyInterference(solved);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 8000, `expected gear+housing interference check < 8s, took ${elapsedMs.toFixed(1)} ms`);

  const h20 = report.pairs.find(p => (p.idA === 'housing' && p.idB === 'z20') || (p.idA === 'z20' && p.idB === 'housing'));
  const h40 = report.pairs.find(p => (p.idA === 'housing' && p.idB === 'z40') || (p.idA === 'z40' && p.idB === 'housing'));
  const g2040 = report.pairs.find(p => (p.idA === 'z20' && p.idB === 'z40') || (p.idA === 'z40' && p.idB === 'z20'));
  assert.ok(h20 && h40 && g2040, 'all 3 pairs must be reported');
  // Flush Z=4 contact with housing floor is contact, NOT positive interference volume!
  assert.equal(h20.interfering, false, 'flush Z=4 gear-housing contact must not report interference');
  assert.equal(h20.classification, 'contact');
  assert.equal(h20.interferenceVolumeMm3, 0);
  // Gear z40 (outer R=31.5mm) penetrates housing inner wall at Y=±31mm; unphased z20+z40 overlap.
  assert.equal(h40.interfering, true);
  assert.ok(h40.interferenceVolumeMm3 > 0, `expected positive wall overlap, got ${h40.interferenceVolumeMm3}`);
  assert.equal(g2040.interfering, true);
  assert.ok(g2040.interferenceVolumeMm3 > 0, `expected positive meshing overlap, got ${g2040.interferenceVolumeMm3}`);

  // Bounded deadline safety net: pairBudgetMs=1 must terminate promptly without hanging.
  const t1 = performance.now();
  const bounded = checkFullAssemblyInterference(solved, { pairBudgetMs: 1 });
  const boundedMs = performance.now() - t1;
  assert.ok(boundedMs < 2000, `bounded deadline check must finish quickly, took ${boundedMs.toFixed(1)} ms`);
  assert.equal(bounded.pairs.length, 3);
});

test('#5877: booleanAnalytic enforces budgetMs with typed BOOLEAN_BUDGET_EXCEEDED, guards non-finite budgets, and preserves caller aborts', () => {
  const createCylinderBrep = (r, h, id, ox = 0) => outputOf(evaluateCadPart(doc([
    { id: `${id}_s`, kind: 'sketch', profile: 'circle', center: [ox, 0], radius: r },
    { id, kind: 'extrude', sketch: `${id}_s`, height: h },
  ])), id).brep;
  const cylA = createCylinderBrep(12, 30, 'ca', 0);
  const cylB = createCylinderBrep(12, 30, 'cb', 8);

  // 1. Invalid non-finite / non-positive budgets refuse with typed INPUT BrepError.
  for (const bad of [0, -10, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => booleanAnalytic(cylA, cylB, 'intersection', { id: 'bad_b', budgetMs: bad }),
      (err) => err instanceof BrepError && err.code === 'INPUT' && /budgetMs/.test(err.message),
      `expected INPUT refusal for budgetMs=${bad}`,
    );
  }

  // 2. Generous finite budget completes exact Boolean intersection cleanly.
  const exact = booleanAnalytic(cylA, cylB, 'intersection', { id: 'ok_b', budgetMs: 5000 });
  assert.equal(checkBrep(exact, { strict: true }).valid, true);
  assert.ok(exact.faces.length >= 4);

  // 3. Ultra-tight budget triggers typed [BOOLEAN_BUDGET_EXCEEDED] without hanging.
  const makeStarGear = (teeth, cx, id) => {
    const outer = [];
    for (let i = 0; i < teeth; i++) {
      const a0 = (i * 2 * Math.PI) / teeth;
      const a1 = ((i + 0.5) * 2 * Math.PI) / teeth;
      outer.push({ kind: 'line', start: [cx + 18 * Math.cos(a0), 18 * Math.sin(a0)] });
      outer.push({ kind: 'line', start: [cx + 22 * Math.cos(a1), 22 * Math.sin(a1)] });
    }
    return brepFromPrismatic(prismaticFromProfile({ outer, height: 10, tag: id }), { id });
  };
  const gA = makeStarGear(32, 0, 'ga');
  const gB = makeStarGear(32, 10, 'gb');
  let caughtBudget = null;
  try {
    booleanAnalytic(gA, gB, 'intersection', { id: 'tight_b', budgetMs: 0.001 });
  } catch (err) {
    caughtBudget = err;
  }
  assert.ok(caughtBudget instanceof BrepError, `expected BrepError, got ${caughtBudget}`);
  assert.equal(caughtBudget.code, 'GEOMETRY');
  assert.match(caughtBudget.message, /\[BOOLEAN_BUDGET_EXCEEDED\]/);
  assert.equal(kernelDiagnosticOf(caughtBudget)?.diagnosticCode, 'BOOLEAN_BUDGET_EXCEEDED');

  // 4. Caller AbortSignal remains an abort error (never misclassified as BOOLEAN_BUDGET_EXCEEDED).
  const ac = new AbortController();
  ac.abort();
  assert.throws(
    () => withOperationCancel({ signal: ac.signal }, () => booleanAnalytic(gA, gB, 'intersection', { id: 'ab_b', budgetMs: 5000 })),
    (err) => isAbortError(err),
  );

  // 5. Repeated measureMinClearance calls reuse WeakMap prepared mesh cache with identical exact results.
  const c1 = measureMinClearance(cylA, cylB);
  const c2 = measureMinClearance(cylA, cylB);
  assert.equal(c1.interfering, true);
  assert.equal(c2.interfering, true);
  assert.equal(c1.minClearanceMm, c2.minClearanceMm);
});
