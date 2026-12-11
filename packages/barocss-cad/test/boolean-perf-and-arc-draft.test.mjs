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
