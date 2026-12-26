import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  closestPointOnSurface,
  draftedExtrusion,
  evaluateCadPart,
  exportStep,
  importStep,
  massPropertiesOf,
  outputOf,
  reevaluate,
  tessellateBrep,
} from '../dist/index.js';
import { booleanAnalyticBatch } from '../dist/brep/analytic-boolean.js';
import { prismaticFromProfile, brepFromPrismatic } from '../dist/features/prismatic-solid.js';
import { transformBrep } from '../dist/brep/brep-transform.js';

const DEG = Math.PI / 180;

/** Exact area of the lens bounded by two circular arcs of radii r1, r2 with center distance d. */
function lensArea(r1, r2, d) {
  const cos1 = (d * d + r1 * r1 - r2 * r2) / (2 * d * r1);
  const cos2 = (d * d + r2 * r2 - r1 * r1) / (2 * d * r2);
  const a1 = Math.acos(Math.max(-1, Math.min(1, cos1)));
  const a2 = Math.acos(Math.max(-1, Math.min(1, cos2)));
  const term = Math.max(0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
  return r1 * r1 * a1 + r2 * r2 * a2 - 0.5 * Math.sqrt(term);
}

/** Exact area of the crescent bounded by CCW outer circle r1 minus CW inner circle r2 (centers distance d apart). */
function crescentArea(r1, r2, d) {
  return Math.PI * r1 * r1 - lensArea(r1, r2, d);
}

/** Simpson quadrature of exact cross-sectional area A(z) over [0, h]. */
function integrateArea(areaAtZ, h, steps = 200) {
  let s = areaAtZ(0) + areaAtZ(h);
  for (let i = 1; i < steps; i++) {
    s += (i % 2 === 0 ? 2 : 4) * areaAtZ((h * i) / steps);
  }
  return (s * h) / (3 * steps);
}

function near(actual, expected, relTol = 2e-4) {
  return Math.abs(actual - expected) <= relTol * Math.max(1, Math.abs(expected));
}

test('non-tangent arc-arc drafted extrusion: asymmetric hyperbolic lens, elliptic crescent, outward vesica piscis', () => {
  // 1. Asymmetric lens (two CCW arcs of different radii -> hyperbolic cone-cone intersection seam)
  const r1 = 10, r2 = 8, dLens = 12, hLens = 8, draftLens = 5;
  const xInt = (dLens * dLens + r1 * r1 - r2 * r2) / (2 * dLens);
  const yInt = Math.sqrt(r1 * r1 - xInt * xInt);
  const lensProfile = [
    { kind: 'arc', start: [xInt, -yInt], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [xInt, yInt], center: [dLens, 0], direction: 'ccw' },
  ];
  const lens = draftedExtrusion({ profile: lensProfile, z0: 0, z1: hLens, draft: draftLens, tag: 'lens' });
  const lensRep = checkBrep(lens, { strict: true });
  assert.equal(lensRep.valid, true, `lens strict invalid: ${lensRep.issues.join('; ')}`);
  assert.equal(lens.faces.length, 4, '2 conic walls + bottom + top');
  const lensVol = brepMassProperties(lens, 1).volume;
  const lensExpected = integrateArea(z => {
    const off = z * Math.tan(draftLens * DEG);
    return lensArea(r1 - off, r2 - off, dLens);
  }, hLens);
  assert.ok(near(lensVol, lensExpected, 2e-4), `lens volume ${lensVol} vs expected ${lensExpected}`);

  // STEP round-trip for the hyperbolic conic-seam solid
  const stepText = exportStep(lens);
  const reimported = importStep(stepText);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true, 'lens STEP round-trip strict valid');
  assert.ok(near(brepMassProperties(reimported, 1).volume, lensVol, 1e-4), 'lens STEP volume preserved');

  // 2. Crescent (outer CCW arc + inner CW concave arc -> elliptic cone-cone intersection seam)
  const rc1 = 12, rc2 = 10, dCr = 6, hCr = 6, draftCr = 4;
  const xCr = (dCr * dCr + rc1 * rc1 - rc2 * rc2) / (2 * dCr);
  const yCr = Math.sqrt(rc1 * rc1 - xCr * xCr);
  const crescentProfile = [
    { kind: 'arc', start: [xCr, yCr], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [xCr, -yCr], center: [dCr, 0], direction: 'cw' },
  ];
  const crescent = draftedExtrusion({ profile: crescentProfile, z0: 0, z1: hCr, draft: draftCr, tag: 'cres' });
  const crRep = checkBrep(crescent, { strict: true });
  assert.equal(crRep.valid, true, `crescent strict invalid: ${crRep.issues.join('; ')}`);
  const crVol = brepMassProperties(crescent, 1).volume;
  const crExpected = integrateArea(z => {
    const off = z * Math.tan(draftCr * DEG);
    return crescentArea(rc1 - off, rc2 + off, dCr);
  }, hCr);
  assert.ok(near(crVol, crExpected, 2e-4), `crescent volume ${crVol} vs expected ${crExpected}`);

  // 3. Symmetric Vesica Piscis with outward (-5 deg) draft
  const rv = 10, dv = 10, hv = 5, draftV = -5;
  const yv = Math.sqrt(rv * rv - (dv / 2) ** 2);
  const vesicaProfile = [
    { kind: 'arc', start: [dv / 2, -yv], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [dv / 2, yv], center: [dv, 0], direction: 'ccw' },
  ];
  const vesica = draftedExtrusion({ profile: vesicaProfile, z0: 0, z1: hv, draft: draftV, tag: 'ves' });
  const vesRep = checkBrep(vesica, { strict: true });
  assert.equal(vesRep.valid, true, `vesica strict invalid: ${vesRep.issues.join('; ')}`);
  const vesVol = brepMassProperties(vesica, 1).volume;
  const vesExpected = integrateArea(z => {
    const off = z * Math.tan(draftV * DEG);
    return lensArea(rv - off, rv - off, dv);
  }, hv);
  assert.ok(near(vesVol, vesExpected, 2e-4), `vesica volume ${vesVol} vs expected ${vesExpected}`);
  const vesMesh = tessellateBrep(vesica);
  assert.ok(vesMesh.indices.length > 0 && vesMesh.positions.length > 0, 'vesica mesh non-empty');
});

test('non-tangent arc-arc drafted extrusion: multi-arc petal, holed lens, part-model extrude + hole, and collapse refusal', () => {
  // 3-arc Reuleaux-like convex triangle (all 3 corners are non-tangent arc-arc joints)
  const s = 12;
  const c0 = [0, 0];
  const c1 = [s, 0];
  const c2 = [s / 2, (s * Math.sqrt(3)) / 2];
  const reuleaux = [
    { kind: 'arc', start: c1, center: c0, direction: 'ccw' },
    { kind: 'arc', start: c2, center: c1, direction: 'ccw' },
    { kind: 'arc', start: c0, center: c2, direction: 'ccw' },
  ];
  const rBrep = draftedExtrusion({ profile: reuleaux, z0: 0, z1: 6, draft: 5, tag: 'reu' });
  const rRep = checkBrep(rBrep, { strict: true });
  assert.equal(rRep.valid, true, `reuleaux strict invalid: ${rRep.issues.join('; ')}`);
  assert.equal(rBrep.faces.length, 5, '3 conic walls + top + bottom');

  // Holed lens: outer symmetric lens (r=14, d=12) minus inner circular hole (r=2.5 at center [6, 0])
  const rOut = 14, dOut = 12, rHole = 2.5, h = 6, deg = 4;
  const yOut = Math.sqrt(rOut * rOut - (dOut / 2) ** 2);
  const holed = draftedExtrusion({
    profile: [
      { kind: 'arc', start: [dOut / 2, -yOut], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [dOut / 2, yOut], center: [dOut, 0], direction: 'ccw' },
    ],
    holes: [[{ kind: 'arc', start: [dOut / 2 + rHole, 0], center: [dOut / 2, 0], direction: 'cw' }]],
    z0: 0,
    z1: h,
    draft: deg,
    tag: 'hlens',
  });
  const hRep = checkBrep(holed, { strict: true });
  assert.equal(hRep.valid, true, `holed lens strict invalid: ${hRep.issues.join('; ')}`);
  const hExpected = integrateArea(z => {
    const off = z * Math.tan(deg * DEG);
    return lensArea(rOut - off, rOut - off, dOut) - Math.PI * (rHole + off) ** 2;
  }, h);
  assert.ok(near(brepMassProperties(holed, 1).volume, hExpected, 3e-4), 'holed lens volume matches integral');

  // Part-model integration: sketched non-tangent arc-arc lens -> drafted extrude -> drilled hole
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'arc', start: [6, -yOut], center: [0, 0], direction: 'ccw' },
          { kind: 'arc', start: [6, yOut], center: [12, 0], direction: 'ccw' },
        ],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 8, draft: 5 },
      { id: 'h', kind: 'hole', target: 'ex', center: [6, 0], radius: 2 },
    ],
  });
  const out = outputOf(snap, 'h');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(out).volume > 100);

  // Excessive draft angle that collapses the lens must throw cleanly
  assert.throws(
    () => draftedExtrusion({
      profile: [
        { kind: 'arc', start: [5, -Math.sqrt(75)], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [5, Math.sqrt(75)], center: [10, 0], direction: 'ccw' },
      ],
      z0: 0,
      z1: 20,
      draft: 35,
      tag: 'collapse',
    }),
  );
});

test('booleanAnalyticBatch: disjoint and overlapping multi-tool union/difference match sequential exactness', () => {
  const plate = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [90, 0] },
      { kind: 'line', start: [90, 30] },
      { kind: 'line', start: [0, 30] },
    ],
    height: 8,
    from: 0,
    tag: 'plate',
  }), { id: 'plate' });

  const makeCyl = (id, cx, cy, r, z0, h) => brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }],
    height: h,
    from: z0,
    tag: id,
  }), { id });

  // 1. 16 pairwise-disjoint bosses united in a single batch
  const disjointTools = [];
  for (let i = 0; i < 16; i++) {
    disjointTools.push(makeCyl(`b${i}`, 10 + 10 * Math.floor(i / 2), i % 2 ? 22 : 8, 3, 8, 6));
  }
  const batchedUnion = booleanAnalyticBatch(plate, disjointTools, 'union', { id: 'batch_union' });
  const batchRep = checkBrep(batchedUnion, { strict: true });
  assert.equal(batchRep.valid, true, `batch union strict invalid: ${batchRep.issues.join('; ')}`);
  const expectedUnionVol = 90 * 30 * 8 + 16 * Math.PI * 3 * 3 * 6;
  assert.ok(near(brepMassProperties(batchedUnion, 1).volume, expectedUnionVol, 1e-6));

  // 2. Overlapping bosses (must partition into multiple conflict-free batches and match sequential)
  const overlapTools = [
    makeCyl('ov0', 20, 15, 5, 8, 6),
    makeCyl('ov1', 26, 15, 5, 8, 6), // overlaps ov0
    makeCyl('ov2', 55, 15, 5, 8, 6), // disjoint from ov0/ov1
    makeCyl('ov3', 61, 15, 5, 8, 6), // overlaps ov2
  ];
  const batchedOverlap = booleanAnalyticBatch(plate, overlapTools, 'union', { id: 'ov_batch' });
  assert.equal(checkBrep(batchedOverlap, { strict: true }).valid, true);
  let seqOverlap = plate;
  for (let i = 0; i < overlapTools.length; i++) {
    seqOverlap = booleanAnalytic(seqOverlap, overlapTools[i], 'union', { id: `seq_${i}` });
  }
  assert.ok(near(brepMassProperties(batchedOverlap, 1).volume, brepMassProperties(seqOverlap, 1).volume, 1e-6));

  // 3. Disjoint difference pockets
  const pockets = [];
  for (let i = 0; i < 12; i++) {
    pockets.push(makeCyl(`p${i}`, 12 + 12 * Math.floor(i / 2), i % 2 ? 22 : 8, 2.5, 3, 7));
  }
  const batchedDiff = booleanAnalyticBatch(plate, pockets, 'difference', { id: 'batch_diff' });
  assert.equal(checkBrep(batchedDiff, { strict: true }).valid, true);
  const expectedDiffVol = 90 * 30 * 8 - 12 * Math.PI * 2.5 * 2.5 * 5;
  assert.ok(near(brepMassProperties(batchedDiff, 1).volume, expectedDiffVol, 1e-6));
});

test('part-model automatic multi-tool Boolean chain batching preserves exactness, names, and reevaluate', () => {
  const n = 16;
  const features = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10 * (n / 2) + 10, 30] },
    { id: 'p', kind: 'extrude', sketch: 's', height: 8 },
  ];
  const pOut = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }), 'p');
  const topEdge = pOut.brep.edges.map(x => x.name).filter(x => x && /top/.test(x))[0];
  features.push({ id: 'r', kind: 'fillet', target: 'p', edges: [topEdge], radius: 2 });
  let last = 'r';
  for (let k = 0; k < n; k++) {
    features.push(
      {
        id: `c${k}s`,
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [10 + 10 * Math.floor(k / 2), k % 2 ? 22 : 8],
        radius: 3,
      },
      { id: `c${k}`, kind: 'extrude', sketch: `c${k}s`, height: { parameter: 'bossH' } },
      { id: `b${k}`, kind: 'union', target: last, tool: `c${k}` },
    );
    last = `b${k}`;
  }
  const doc = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { bossH: 6 }, features };
  const snap = evaluateCadPart(doc);
  const out = outputOf(snap, last);
  const rep = checkBrep(out.brep, { strict: true });
  assert.equal(rep.valid, true, `batched rounded-plate-bosses invalid: ${rep.issues.join('; ')}`);

  // Compare against profiled (non-batched) evaluation for exact volume & face-name parity
  const unbatchedSnap = evaluateCadPart(doc, undefined, { profile: true });
  const unbatchedOut = outputOf(unbatchedSnap, last);
  assert.ok(near(massPropertiesOf(out).volume, massPropertiesOf(unbatchedOut).volume, 1e-9), 'batched vs unbatched exact volume');
  for (let k = 0; k < n; k++) {
    assert.ok(out.brep.faces.some(f => f.name === `c${k}.top`), `missing persistent face name c${k}.top`);
  }

  // Reevaluate with updated boss height parameter
  const updated = reevaluate(snap, { parameters: { bossH: 10 } });
  const updatedOut = outputOf(updated, last);
  assert.equal(checkBrep(updatedOut.brep, { strict: true }).valid, true);
  const deltaExpected = n * Math.PI * 3 * 3 * (10 - 6);
  assert.ok(near(massPropertiesOf(updatedOut).volume - massPropertiesOf(out).volume, deltaExpected, 1e-6));
});

test('closestPointOnSurface cache returns bit-exact results across repeated queries', () => {
  const cyl = transformBrep(
    brepFromPrismatic(prismaticFromProfile({
      outer: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }],
      height: 20,
      from: 0,
      tag: 'cyl',
    }), { id: 'cyl' }),
    { matrix: [1, 0, 0, 0, 0.8, -0.6, 0, 0.6, 0.8], offset: [5, -3, 2] },
  );
  const curvedFace = cyl.faces.find(f => f.surface.kind === 'surface' && (f.surface.degreeU > 1 || f.surface.degreeV > 1));
  assert.ok(curvedFace && curvedFace.surface.kind === 'surface');
  const S = curvedFace.surface;
  const queries = [
    [15, 2, 8],
    [10, 5, 12],
    [2, -8, 6],
    [12, -2, 15],
  ];
  const first = queries.map(q => closestPointOnSurface(S, q));
  const second = queries.map(q => closestPointOnSurface(S, q));
  for (let i = 0; i < queries.length; i++) {
    assert.equal(second[i].u, first[i].u);
    assert.equal(second[i].v, first[i].v);
    assert.equal(second[i].distance, first[i].distance);
    assert.deepEqual(second[i].point, first[i].point);
  }
});

test('chained booleanAnalytic multi-hole scaling, TNP lineage integrity, and boundary self-touch refusals against certified frozen faces', async () => {
  const { BrepError } = await import('../dist/index.js');
  const { validateLineageTable } = await import('../dist/brep/brep-lineage.js');
  const {
    makeLShapePolygon2D,
    makeUShapePolygon2D,
    makeCwPolygon2D,
    makeThroughHolePlate,
    makeHalfCellShift,
    makeNonFiniteValues,
  } = await import('./helpers/adversarial-fixtures.mjs');

  const makeBoxPlate = (w, d, h, id = 'plate') => brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    height: h,
    from: 0,
    tag: id,
  }), { id });

  const makeHoleCyl = (id, cx, cy, r, z0 = -2, h = 14) => brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }],
    height: h,
    from: z0,
    tag: id,
  }), { id });

  // 1. Chained sequential 80-hole difference plate: closed-form volume, strict B-Rep validity, TNP lineage validity.
  const W = 110, D = 90, H = 10, R = 2.0, COLS = 10, ROWS = 8, N = COLS * ROWS;
  let plate = makeBoxPlate(W, D, H, 'chained_plate');
  const tStart = performance.now();
  for (let i = 0; i < N; i++) {
    const cx = 10 + (i % COLS) * 10;
    const cy = 10 + Math.floor(i / COLS) * 10;
    plate = booleanAnalytic(plate, makeHoleCyl(`hole_${i}`, cx, cy, R), 'difference', { id: `cut_${i}` });
  }
  const chainMs = performance.now() - tStart;
  const strictRep = checkBrep(plate, { strict: true });
  assert.equal(strictRep.valid, true, `80-hole plate strict check failed: ${strictRep.issues.join('; ')}`);
  assert.equal(plate.bodies.length, 1);
  assert.equal(plate.shells.length, 1);
  assert.equal(plate.faces.length, 6 + 2 * N, '6 box faces + 2 half-cylinder faces per hole');
  const expectedVol = (W * D - N * Math.PI * R * R) * H;
  assert.ok(near(brepMassProperties(plate, 1).volume, expectedVol, 1e-6), '80-hole closed-form volume mismatch');
  assert.ok(plate.lineage, 'expected TNP lineage table on chained boolean output');
  assert.equal(validateLineageTable(plate.lineage), null);
  assert.ok(chainMs < 5000, `80-hole sequential booleanAnalytic regressed: ${chainMs.toFixed(1)} ms`);

  // 2. Adversarial Counterexample A: Curved-surface boundary tangency against a certified frozen hole cylinder!
  // Hole 0 is centered at (10, 10) with radius 2.0 (certified frozen since step 1). Subtracting a new cylinder of
  // radius 2.0 at (14, 10) creates an externally tangent zero-thickness internal wall pinch at (12, 10, z in [0, 10]).
  // Dirty × certified-frozen curved-surface self-touch MUST still be caught and refused with BrepError!
  assert.throws(
    () => booleanAnalytic(plate, makeHoleCyl('tangent_to_frozen_hole', 14, 10, 2.0), 'difference', { id: 'bad_tangent_hole' }),
    (err) => err instanceof BrepError,
    'externally tangent hole grazing a certified frozen hole must be refused',
  );

  // 3. Adversarial Counterexample B: Edge-on-face / 1D line pinch against a certified frozen planar outer wall!
  // `chained_plate`'s x = 0 outer wall is a certified frozen planar face. Subtracting an interior tilted diamond prism
  // touching x = 0 ONLY along the vertical 1D edge (0, 30, z) creates a closed-shell edge-on-face self-touch against
  // the certified frozen planar wall (`edge ... lies on interior of face ...`) and MUST throw BrepError!
  const interiorGrazingPrism = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 30] },
      { kind: 'line', start: [6, 25] },
      { kind: 'line', start: [12, 30] },
      { kind: 'line', start: [6, 35] },
    ],
    height: H,
    from: 0,
    tag: 'graze_prism_in',
  }), { id: 'graze_prism_in' });
  assert.throws(
    () => booleanAnalytic(plate, interiorGrazingPrism, 'difference', { id: 'bad_edge_graze' }),
    (err) => err instanceof BrepError && /lies on interior of face|not a manifold solid/.test(err.message),
    '1D vertical edge grazing certified frozen planar side wall must be refused',
  );

  // 3b. Adversarial Counterexample B2: Coplanar merged planar face (sources.length === 2 -> subsetFaceOrigin = -1)
  // expanding underneath an existing certified frozen edge of operand A!
  // Build certified solid A: base [0, 30] x [0, 20] x [0, 10] + tower [0, 10] x [0, 20] x [10, 25] + overhang
  // prism over x in [12, 24] whose bottom triangular ridge edge lies at z = 10 above the step [10, 30] x [0, 20] x [0, 5].
  let steppedA = makeBoxPlate(30, 20, 5, 'step_base');
  const leftTower = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [10, 20] },
      { kind: 'line', start: [0, 20] },
    ],
    height: 20,
    from: 5,
    tag: 'tower',
  }), { id: 'tower' });
  steppedA = booleanAnalytic(steppedA, leftTower, 'union', { id: 'step_tower' });
  // Overhanging V-beam connected to tower at x in [8, 22], y in [6, 14], with bottom knife-edge at (x=18, z=10, y in [6, 14])
  // strictly in empty air (5 mm above the z = 5 step floor), so `steppedA` is a certified 2-manifold solid.
  // Transform maps [x, zProf, yExt] -> [x, yExt, 22 - zProf] (det = +1), so zProf=12 -> z=10 knife-edge, zProf=6 -> z=16 top.
  const vBeamKnifeAt10 = transformBrep(
    brepFromPrismatic(prismaticFromProfile({
      outer: [
        { kind: 'line', start: [8, 6] },
        { kind: 'line', start: [18, 12] },
        { kind: 'line', start: [22, 6] },
      ],
      height: 8,
      from: 6,
      tag: 'vknife',
    }), { id: 'vknife' }),
    { matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0], offset: [0, 0, 22] },
  );
  steppedA = booleanAnalytic(steppedA, vBeamKnifeAt10, 'union', { id: 'cert_overhang' });
  assert.equal(checkBrep(steppedA, { strict: true }).valid, true);
  // Now union filler slab [10, 30] x [0, 20] x [5, 10] whose z = 10 top merges coplanarly with tower's z = 10 level
  // AND grazes `vknife`'s certified frozen bottom edge at (x=18, y in [6, 14], z=10) along a 1D non-manifold line!
  const fillerSlab = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [10, 0] },
      { kind: 'line', start: [30, 0] },
      { kind: 'line', start: [30, 20] },
      { kind: 'line', start: [10, 20] },
    ],
    height: 5,
    from: 5,
    tag: 'filler',
  }), { id: 'filler' });
  assert.throws(
    () => booleanAnalytic(steppedA, fillerSlab, 'union', { id: 'bad_coplanar_expand_graze' }),
    (err) => err instanceof BrepError,
    'coplanar planar union expanding under a certified frozen edge of A must be refused',
  );

  // 4. Adversarial Counterexample C: 5-Pillar non-convex L-shape, empty-kernel U-shape, CW winding, through-hole plate,
  // half-cell shift, and non-finite sentinel refusals.
  const polyToLines = (pts) => pts.map((pt) => ({ kind: 'line', start: pt }));
  const lPoly = makeLShapePolygon2D(); // exact area = 700 mm^2, centroid (13.57, 13.57) strictly outside!
  const lCw = makeCwPolygon2D(lPoly);
  const lSolid = brepFromPrismatic(prismaticFromProfile({ outer: polyToLines(lPoly), height: 12, from: 0, tag: 'l_ccw' }), { id: 'l_ccw' });
  const lCwSolid = brepFromPrismatic(prismaticFromProfile({ outer: polyToLines(lCw), height: 12, from: 0, tag: 'l_cw' }), { id: 'l_cw' });
  assert.ok(near(brepMassProperties(lSolid, 1).volume, 700 * 12, 1e-6));
  assert.ok(near(brepMassProperties(lCwSolid, 1).volume, 700 * 12, 1e-6));

  let lDrilled = lSolid;
  const lHoles = [[5, 5], [20, 5], [35, 5], [5, 20], [5, 35]];
  for (let i = 0; i < lHoles.length; i++) {
    lDrilled = booleanAnalytic(lDrilled, makeHoleCyl(`lh_${i}`, lHoles[i][0], lHoles[i][1], 1.5, -2, 16), 'difference', { id: `lcut_${i}` });
  }
  assert.equal(checkBrep(lDrilled, { strict: true }).valid, true);
  assert.ok(near(brepMassProperties(lDrilled, 1).volume, (700 - lHoles.length * Math.PI * 1.5 * 1.5) * 12, 1e-6));

  const uPoly = makeUShapePolygon2D(); // exact area = 1400 mm^2, empty star kernel
  let uSolid = brepFromPrismatic(prismaticFromProfile({ outer: polyToLines(uPoly), height: 10, from: 0, tag: 'u_chan' }), { id: 'u_chan' });
  const uBoss = makeHoleCyl('uboss', 30, 5, 2.0, 10, 6);
  const uHole = makeHoleCyl('uhole', 5, 30, 1.8, -2, 14);
  uSolid = booleanAnalytic(uSolid, uBoss, 'union', { id: 'u_add_boss' });
  uSolid = booleanAnalytic(uSolid, uHole, 'difference', { id: 'u_cut_hole' });
  assert.equal(checkBrep(uSolid, { strict: true }).valid, true);
  assert.ok(near(brepMassProperties(uSolid, 1).volume, 1400 * 10 + Math.PI * 4 * 6 - Math.PI * 1.8 * 1.8 * 10, 1e-6));

  // Through-hole plate + half-cell shifted hole center (`(k + 0.5) * tol +/- 1e-9`)
  const shift = makeHalfCellShift(1e-4);
  const basePlate = makeThroughHolePlate(60, 40, 8, 6);
  const shiftedHole = makeHoleCyl('half_cell_hole', 12 + shift.roundBoundaryPair[0][0], 12 + shift.floorBoundaryPair[1][1], 2.5, -1, 10);
  const drilledBase = booleanAnalytic(basePlate, shiftedHole, 'difference', { id: 'half_cell_cut' });
  assert.equal(checkBrep(drilledBase, { strict: true }).valid, true);
  assert.ok(near(brepMassProperties(drilledBase, 1).volume, (60 * 40 - Math.PI * 36 - Math.PI * 6.25) * 8, 1e-6));

  // Non-finite option refusal
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1e-4]) {
    assert.ok(makeNonFiniteValues().includes(bad) || bad <= 0);
    assert.throws(
      () => booleanAnalytic(basePlate, shiftedHole, 'difference', { edgeFitTolerance: bad }),
      (err) => err instanceof BrepError,
    );
  }
});
