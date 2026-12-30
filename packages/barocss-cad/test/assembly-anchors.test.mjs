import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  BrepError,
  brepEnclosingBounds,
  brepFromPrismatic,
  brepMassProperties,
  CadAssemblyError,
  checkAssemblyInterference,
  checkBrep,
  createAnchoredPart,
  definePartAnchor,
  deriveBboxAnchor,
  deriveFaceAnchor,
  evaluateCadPart,
  faceGeometry,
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
  transformBrep,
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

test('#6004: 3D non-parallel smooth loft clearance & exact Boolean intersection stay fast, compact, and quantitatively exact across regimes', async () => {
  const circleLoop = (r) => [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
  ];
  const planeAtAngleY = (origin, angleDeg) => {
    const rad = (angleDeg * Math.PI) / 180;
    return { origin, normal: [Math.sin(rad), 0, Math.cos(rad)], xAxis: [0, 1, 0] };
  };
  const yzPlane = (origin) => ({ origin, normal: [1, 0, 0], xAxis: [0, 1, 0] });
  const loftDoc = evaluateCadPart(doc([
    { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 29, plane: yzPlane([-34, 0, 62]) },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 29, plane: yzPlane([2, 0, 62]) },
    { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 28, plane: planeAtAngleY([28, 0, 56], 107.5) },
    { id: 's3', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 26, plane: planeAtAngleY([56, 0, 40], 125) },
    { id: 'bent_barrel', kind: 'loft', smooth: true, sections: [{ sketch: 's0' }, { sketch: 's1' }, { sketch: 's2' }, { sketch: 's3' }] },
  ]));
  const bentBarrel = outputOf(loftDoc, 'bent_barrel').brep;
  assert.equal(checkBrep(bentBarrel, { strict: true }).valid, true);

  // Cylinder along +X centered at [cx, cy, cz] with radius r and length h.
  const makeCylX = (r, h, cx, cy, cz, id) => {
    const raw = brepFromPrismatic(prismaticFromProfile({ outer: circleLoop(r), height: h, tag: id }), { id });
    // Rotate Z -> X: [0,0,1; 0,1,0; -1,0,0]
    return transformBrep(raw, { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [cx - h / 2, cy, cz] }, `${id}_x`);
  };
  const flange = makeCylX(46, 10, -38, 0, 62, 'flange');

  // 1. Exact Boolean intersection: compact edge count (no 16x fitPieces explosion), strict validity, signed normals, exact volume.
  const tBool0 = performance.now();
  const inter = booleanAnalytic(bentBarrel, flange, 'intersection', { id: 'loft_flange_inter' });
  const boolMs = performance.now() - tBool0;
  assert.equal(checkBrep(inter, { strict: true }).valid, true);
  assert.equal(inter.faces.length, 6);
  assert.ok(inter.edges.length <= 16, `expected compact marched edges (<= 16, down from 72), got ${inter.edges.length}`);
  assert.ok(inter.vertices.length <= 12, `expected compact vertices (<= 12, down from 68), got ${inter.vertices.length}`);
  assert.ok(boolMs < 1000, `expected smooth loft x flange booleanAnalytic < 1000 ms, took ${boolMs.toFixed(1)} ms`);

  const mp = brepMassProperties(inter, 1);
  assert.equal(mp.method, 'quadrature');
  // Analytical cross-check: barrel slices x in [-34, -33] (~1 mm thick slice of r≈29 mm -> ~pi*29^2*1 = 2642.08 mm^3).
  assert.ok(mp.volume > 2640 && mp.volume < 2655, `bent_barrel ∩ flange volume=${mp.volume}`);
  near(mp.volume, 2647.497888, 5e-3, 'bent_barrel ∩ flange exact quadrature volume');

  // Verify signed outward normals on both planar caps (-X at x=-34 and +X at x=-33).
  const capNormals = inter.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'plane')
    .map(g => ({ x: g.o[0], nx: g.n[0] }))
    .sort((a, b) => a.x - b.x);
  assert.equal(capNormals.length, 2);
  near(capNormals[0].nx, -1, 1e-6, 'left cap outward normal (-X)');
  near(capNormals[1].nx, 1, 1e-6, 'right cap outward normal (+X)');

  // 2. measureMinClearance with computeExactVolume=true: fast (< 500 ms warm) and exact volume.
  measureMinClearance(bentBarrel, flange, { computeExactVolume: true }); // warm JIT
  const tClr0 = performance.now();
  const clrInter = measureMinClearance(bentBarrel, flange, { computeExactVolume: true });
  const clrMs = performance.now() - tClr0;
  assert.equal(clrInter.interfering, true);
  assert.equal(clrInter.minClearanceMm, 0);
  assert.equal(clrInter.exactBooleanChecked, true);
  near(clrInter.exactIntersectionVolumeMm3, mp.volume, 1e-3, 'clearance exact volume');
  assert.ok(clrMs < 500, `expected warm 2-body smooth loft clearance < 500 ms, took ${clrMs.toFixed(1)} ms`);

  // 3. Adversarial regimes: disjoint (exact gap), flush touching (0 clearance, non-interfering), and SE(3) tilted off-origin.
  const flangeDisjoint = makeCylX(46, 10, -58, 0, 62, 'flange_disj'); // x in [-63, -53], gap to x=-34 is 19.0 mm
  const clrDisj = measureMinClearance(bentBarrel, flangeDisjoint, { computeExactVolume: true });
  assert.equal(clrDisj.interfering, false);
  near(clrDisj.minClearanceMm, 19.0, 0.05, 'disjoint flange clearance');

  const flangeTouch = makeCylX(46, 10, -39, 0, 62, 'flange_touch'); // x in [-44, -34], flush with s0 at x=-34
  const clrTouch = measureMinClearance(bentBarrel, flangeTouch, { computeExactVolume: true });
  assert.equal(clrTouch.interfering, false);
  assert.ok(clrTouch.minClearanceMm <= 1e-3, `flush touching clearance=${clrTouch.minClearanceMm}`);

  // Rigid SE(3) rotation + off-origin translation: volume must be invariant.
  const ax = [0.3, -0.7, 0.5];
  const al = Math.hypot(...ax);
  const [ux, uy, uz] = ax.map(v => v / al);
  const ang = (37 * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang), oc = 1 - ca;
  const R = [
    ca + ux * ux * oc, ux * uy * oc - uz * sa, ux * uz * oc + uy * sa,
    uy * ux * oc + uz * sa, ca + uy * uy * oc, uy * uz * oc - ux * sa,
    uz * ux * oc - uy * sa, uz * uy * oc + ux * sa, ca + uz * uz * oc,
  ];
  const xform = { matrix: R, offset: [120, -85, 40] };
  const clrRot = measureMinClearance(
    transformBrep(bentBarrel, xform, 'bb_rot'),
    transformBrep(flange, xform, 'fl_rot'),
    { computeExactVolume: true },
  );
  assert.equal(clrRot.interfering, true);
  near(clrRot.exactIntersectionVolumeMm3, mp.volume, 5e-3, 'SE(3) tilted off-origin clearance volume');

  // 4. Tight strict edgeFitTolerance (< coalesceTol) exercises marchedCurveMeta re-fit fallback cleanly.
  const interTight = booleanAnalytic(bentBarrel, flange, 'intersection', { id: 'loft_flange_tight', edgeFitTolerance: 1e-8 });
  assert.equal(checkBrep(interTight, { strict: true }).valid, true);
  near(brepMassProperties(interTight, 1).volume, mp.volume, 5e-3, 'strict 1e-8 edgeFitTolerance volume');

  // 5. Multi-body assembly clearance (exercises planar + cylindrical Green's area fast paths and Boehm cylinder culling).
  const { checkAssemblyInterference: checkFullAssemblyInterference } = await import('../dist/assembly/analysis.js');
  const shaft = makeCylX(12, 35, -55, 0, 62, 'shaft');
  const capRear = makeCylX(28, 12, 52, 0, 38, 'cap_rear');
  const portA = brepFromPrismatic(prismaticFromProfile({ outer: circleLoop(10), height: 20, tag: 'port_a' }), { id: 'port_a' });
  const portAPlaced = transformBrep(portA, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 75] }, 'port_a_p');
  const portBPlaced = transformBrep(portA, { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [10, 22, 60] }, 'port_b_p');
  const asmBodies = [
    { id: 'bent_barrel', brep: bentBarrel },
    { id: 'flange', brep: flange },
    { id: 'shaft', brep: shaft },
    { id: 'cap_rear', brep: capRear },
    { id: 'port_a', brep: portAPlaced },
    { id: 'port_b', brep: portBPlaced },
  ];
  const tAsm0 = performance.now();
  const asmReport = checkFullAssemblyInterference({
    assembly: { parts: [], instances: [], mates: [] },
    resolvedBodies: asmBodies.map(b => ({ id: b.id, brep: b.brep, bounds: brepEnclosingBounds(b.brep) })),
  }, { computeExactVolume: true });
  const asmMs = performance.now() - tAsm0;
  assert.equal(asmReport.hasInterference, true);
  const bfPair = asmReport.pairs.find(p => p.idA === 'bent_barrel' && p.idB === 'flange');
  assert.ok(bfPair?.interfering);
  near(bfPair.interferenceVolumeMm3, mp.volume, 5e-3, 'assembly bent_barrel x flange volume');
  const paPair = asmReport.pairs.find(p => p.idA === 'bent_barrel' && p.idB === 'port_a');
  assert.ok(paPair?.interfering && paPair.interferenceVolumeMm3 > 1000);
  assert.ok(asmMs < 3000, `expected 6-body smooth loft assembly clearance < 3000 ms, took ${asmMs.toFixed(1)} ms`);
});

test('#6222: measureMinClearance eliminates chordal sagitta under-reporting on coarse-tessellated concentric/eccentric/flush/axially-separated bores even with exactCurvedBoolean=false', () => {
  // Build a holed 64-sided prismatic body (> 48 faces so default measureMinClearance downgrades segs=4 16-gon!)
  const nSides = 64;
  const outerR = 16;
  const outerSegs = [];
  for (let i = 0; i < nSides; i++) {
    const a = (i / nSides) * Math.PI * 2;
    outerSegs.push({ kind: 'line', start: [outerR * Math.cos(a), outerR * Math.sin(a)] });
  }
  const boreHole = [{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'cw' }];
  const holedHub = brepFromPrismatic(
    prismaticFromProfile({ outer: outerSegs, holes: [boreHole], height: 10, tag: 'hub' }),
    { id: 'hub' },
  );
  assert.ok(holedHub.faces.length > 48, `expected > 48 faces, got ${holedHub.faces.length}`);

  const makePin = (r, h, offset) => transformBrep(
    brepFromPrismatic(prismaticFromProfile({
      outer: [{ kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' }],
      height: h,
      tag: 'pin',
    }), { id: 'pin' }),
    { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset },
  );

  // 1. Concentric pin (r=4.85, z=[-3,13]) with exactCurvedBoolean=false -> exact 0.150000 mm (not 0.053926 mm)
  const clrCoax = measureMinClearance(holedHub, makePin(4.85, 16, [0, 0, -3]), { exactCurvedBoolean: false });
  assert.equal(clrCoax.interfering, false);
  near(clrCoax.minClearanceMm, 0.15, 1e-6, 'concentric coarse bore clearance');

  // 2. Flush-end coaxial pin (z=[0,10]) -> exact 0.150000 mm
  const clrFlush = measureMinClearance(holedHub, makePin(4.85, 10, [0, 0, 0]), { exactCurvedBoolean: false });
  assert.equal(clrFlush.interfering, false);
  near(clrFlush.minClearanceMm, 0.15, 1e-6, 'flush-end bore clearance');

  // 3. Eccentric pin (dx=0.05) -> exact 0.100000 mm
  const clrEcc = measureMinClearance(holedHub, makePin(4.85, 16, [0.05, 0, -3]), { exactCurvedBoolean: false });
  assert.equal(clrEcc.interfering, false);
  near(clrEcc.minClearanceMm, 0.10, 1e-6, 'eccentric bore clearance');

  // 4. Axially non-overlapping narrow pin (z=[12,22]) -> exact hypot(0.15, 2.0)
  const clrAxial = measureMinClearance(holedHub, makePin(4.85, 10, [0, 0, 12]), { exactCurvedBoolean: false });
  assert.equal(clrAxial.interfering, false);
  near(clrAxial.minClearanceMm, Math.hypot(0.15, 2.0), 1e-5, 'axially separated bore clearance');

  // 5. Distant pin (x=50) -> never false 0 from inner-outer bore formula
  const clrDist = measureMinClearance(holedHub, makePin(4.85, 16, [50, 0, -3]), { exactCurvedBoolean: false });
  assert.equal(clrDist.interfering, false);
  assert.ok(clrDist.minClearanceMm > 29.0, `distant pin got ${clrDist.minClearanceMm}`);

  // 6. Interfering pin (r=5.05) -> interfering=true, clearance=0, exact volume
  const clrInter = measureMinClearance(holedHub, makePin(5.05, 16, [0, 0, -3]), { computeExactVolume: true });
  assert.equal(clrInter.interfering, true);
  assert.equal(clrInter.minClearanceMm, 0);
  near(clrInter.exactIntersectionVolumeMm3, Math.PI * (5.05 * 5.05 - 25) * 10, 1e-2, 'interfering bore volume');

  // 7. Coarse 128-sided D-bore hub (> 120 faces -> segs=2 8-gon, sagitta ~0.38 mm!):
  //    R=5.0 bore with vertical flat D-wall at x=4.75 vs pin r=4.70 -> MUST report exact 0.050000 mm, NOT 0.300 mm!
  const outer128 = [];
  for (let i = 0; i < 128; i++) {
    const a = (i / 128) * Math.PI * 2;
    outer128.push({ kind: 'line', start: [outerR * Math.cos(a), outerR * Math.sin(a)] });
  }
  const dFlatX = 4.75;
  const dFlatY = Math.sqrt(25 - dFlatX * dFlatX);
  // CW hole winding: vertical flat from +Y to -Y at x=4.75, then 324° CW major arc back to +Y.
  const dBoreHole = [
    { kind: 'line', start: [dFlatX, dFlatY] },
    { kind: 'arc', start: [dFlatX, -dFlatY], center: [0, 0], direction: 'cw' },
  ];
  const dBoreHub = brepFromPrismatic(
    prismaticFromProfile({ outer: outer128, holes: [dBoreHole], height: 10, tag: 'dhub' }),
    { id: 'dhub' },
  );
  assert.ok(dBoreHub.faces.length > 120, `expected > 120 faces for coarse segs=2 D-bore test, got ${dBoreHub.faces.length}`);
  const clrDBore = measureMinClearance(dBoreHub, makePin(4.70, 16, [0, 0, -3]), { exactCurvedBoolean: false });
  assert.equal(clrDBore.interfering, false);
  near(clrDBore.minClearanceMm, 0.05, 1e-5, 'D-bore flat wall clearance (must NOT be masked to 0.300 mm)');
  const clrDBoreExact = measureMinClearance(dBoreHub, makePin(4.70, 16, [0, 0, -3]), { exactCurvedBoolean: true });
  assert.equal(clrDBoreExact.interfering, false);
  near(clrDBoreExact.minClearanceMm, 0.05, 1e-5, 'D-bore flat wall clearance (exactCurvedBoolean=true)');

  // 8. #6248 exactBooleanDisjoint=true skips duplicate exact Boolean CSG while preserving
  //    analytic coaxial bore & D-bore flat wall refinement and exactBooleanChecked=true metadata.
  const clrDisjointBore = measureMinClearance(holedHub, makePin(4.85, 16, [0, 0, -3]), {
    exactCurvedBoolean: true,
    exactBooleanDisjoint: true,
  });
  assert.equal(clrDisjointBore.interfering, false);
  assert.equal(clrDisjointBore.exactBooleanChecked, true);
  assert.equal(clrDisjointBore.exactIntersectionVolumeMm3, 0);
  near(clrDisjointBore.minClearanceMm, 0.15, 1e-6, 'exactBooleanDisjoint=true concentric bore clearance');

  const clrDisjointDBore = measureMinClearance(dBoreHub, makePin(4.70, 16, [0, 0, -3]), {
    exactCurvedBoolean: true,
    exactBooleanDisjoint: true,
  });
  assert.equal(clrDisjointDBore.interfering, false);
  assert.equal(clrDisjointDBore.exactBooleanChecked, true);
  near(clrDisjointDBore.minClearanceMm, 0.05, 1e-5, 'exactBooleanDisjoint=true D-bore flat wall clearance');
});
