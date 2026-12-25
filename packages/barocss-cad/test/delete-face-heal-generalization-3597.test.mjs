import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  deleteFacesAndHeal,
  evaluateCadPart,
  faceGeometry,
  finishBrepEdges,
  kernelDiagnosticOf,
  outputOf,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep, createExtrudedBrep } from '../dist/api/index.js';

const vol = brep => brepMassProperties(brep, 1).volume;

function evalPart(features, outId) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    name: `heal3597_${outId}`,
    units: 'mm',
    parameters: {},
    features,
  });
  return outputOf(snap, outId).brep;
}

test('#3597 Case 1 (out-of-pattern): L-bracket stepped corner notch heals analytically to full rectangular block', () => {
  // 40x30x12 block with [25..40]x[15..30] corner notch removed -> L-bracket (V = 14400 - 15*15*12 = 11700)
  const lBracket = createExtrudedBrep({
    id: 'lbr',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'line', start: [40, 15] },
      { kind: 'line', start: [25, 15] },
      { kind: 'line', start: [25, 30] },
      { kind: 'line', start: [0, 30] },
    ],
    height: 12,
  });
  assert.ok(Math.abs(vol(lBracket) - 11700) < 1e-4);

  // Locate the two interior step notch faces (y = 15 with +Y normal, x = 25 with +X normal).
  const notchFaces = lBracket.faces.filter(f => {
    const a = faceGeometry(f);
    if (a?.kind !== 'plane') return false;
    const isHorizStep = a.n[1] > 0.99 && Math.abs(a.o[1] - 15) < 1e-4;
    const isVertStep = a.n[0] > 0.99 && Math.abs(a.o[0] - 25) < 1e-4;
    return isHorizStep || isVertStep;
  });
  assert.equal(notchFaces.length, 2, 'expected 2 interior L-notch faces');

  const healed = deleteFacesAndHeal(
    lBracket,
    notchFaces.map(f => f.name ?? f.id),
    { id: 'heal_l_notch' },
  );
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(healed.volumeAfterMM3 - 40 * 30 * 12) < 1e-3, `expected 14400, got ${healed.volumeAfterMM3}`);
});

test('#3597 Case 2 (out-of-pattern): Open-side U-slot heals cleanly while preserving unrelated through-hole', () => {
  // 40x30x12 plate with a centered-left R=4 through-hole at (12, 15) AND an open-side U-slot [28..40]x[10..20]
  const plateWithHole = createExtrudedBrep({
    id: 'pl',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'line', start: [40, 10] },
      { kind: 'line', start: [28, 10] },
      { kind: 'line', start: [28, 20] },
      { kind: 'line', start: [40, 20] },
      { kind: 'line', start: [40, 30] },
      { kind: 'line', start: [0, 30] },
    ],
    holes: [
      [
        { kind: 'arc', start: [16, 15], center: [12, 15], direction: 'ccw' },
        { kind: 'arc', start: [8, 15], center: [12, 15], direction: 'ccw' },
      ],
    ],
    height: 12,
  });
  const expectedHealedVol = (40 * 30 - Math.PI * 16) * 12;
  const expectedBeforeVol = expectedHealedVol - 12 * 10 * 12;
  assert.ok(Math.abs(vol(plateWithHole) - expectedBeforeVol) < 1e-3);

  // Select the 3 inner U-slot walls: x=28 (+X), y=10 (+Y), y=20 (-Y).
  const slotFaces = plateWithHole.faces.filter(f => {
    const a = faceGeometry(f);
    if (a?.kind !== 'plane') return false;
    return (
      (a.n[0] > 0.99 && Math.abs(a.o[0] - 28) < 1e-4)
      || (a.n[1] > 0.99 && Math.abs(a.o[1] - 10) < 1e-4)
      || (a.n[1] < -0.99 && Math.abs(a.o[1] - 20) < 1e-4)
    );
  });
  assert.equal(slotFaces.length, 3, 'expected 3 inner U-slot walls');

  const healed = deleteFacesAndHeal(
    plateWithHole,
    slotFaces.map(f => f.name ?? f.id),
    { id: 'heal_u_slot' },
  );
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(
    Math.abs(healed.volumeAfterMM3 - expectedHealedVol) < 1e-2,
    `expected ${expectedHealedVol} (slot healed, hole preserved), got ${healed.volumeAfterMM3}`,
  );
});

test('#3597 Case 3 (out-of-pattern): Truncated 3-plane corner bevel heals analytically back to sharp corner', () => {
  // Cut a 45-deg tetrahedral corner bevel off corner (40, 30, 12) using a tilted cutting box
  const box = createBoxBrep(40, 30, 12, { id: 'blk' });
  // Build a rotated half-space cutter slicing x + y + z >= 76 (distance 6 along each axis from (40,30,12),
  // removing a tetrahedron of volume 6^3 / 6 = 36 mm^3).
  const cutPoly = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 12 },
  ], 'b');
  // Create a 3-plane truncated corner by cutting with an angled prism through (34,30,12)-(40,24,12)-(40,30,6):
  // Using a simpler exact planar cut: bevel along plane x + y = 64 on the top-right vertical corner? Wait —
  // let's cut a true 3-axis corner truncation using a rotated block whose plane normal is (1,1,1)/sqrt(3)!
  const s3 = Math.sqrt(3);
  const n = [1 / s3, 1 / s3, 1 / s3];
  const u = [1 / Math.SQRT2, -1 / Math.SQRT2, 0];
  const v = [1 / Math.sqrt(6), 1 / Math.sqrt(6), -2 / Math.sqrt(6)];
  // Plane passes through (36, 30, 12) -> dot(n, p) = 78/sqrt(3), cutting corner (40,30,12) by leg=4 along X, Y, Z!
  // Removed tetrahedron volume = 4^3 / 6 = 64/6 = 10.666667 mm^3.
  const cutter = evalPart([
    {
      id: 'skc',
      kind: 'sketch',
      plane: { origin: [36, 30, 12], normal: n, xAxis: u },
      profile: 'rectangle',
      min: [-20, -20],
      max: [20, 20],
    },
    { id: 'ct', kind: 'extrude', sketch: 'skc', height: 20 },
  ], 'ct');
  void v;
  void cutPoly;
  const truncated = booleanAnalytic(box, cutter, 'difference', { id: 'trunc' });
  const expectedTruncVol = 40 * 30 * 12 - (64 / 6);
  assert.ok(Math.abs(vol(truncated) - expectedTruncVol) < 1e-3, `got ${vol(truncated)}`);

  const bevelFace = truncated.faces.find(f => {
    const a = f.analytic;
    return a?.kind === 'plane' && a.normal[0] > 0.5 && a.normal[1] > 0.5 && a.normal[2] > 0.5;
  });
  assert.ok(bevelFace, 'expected slanted trihedral corner bevel face');

  const healed = deleteFacesAndHeal(truncated, [bevelFace.name ?? bevelFace.id], { id: 'heal_corner_bevel' });
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(healed.volumeAfterMM3 - 40 * 30 * 12) < 1e-3, `expected 14400, got ${healed.volumeAfterMM3}`);
});

test('#3597 Case 4 (out-of-pattern): Protruding side tab/lug heals cleanly by analytic host-plane trim', () => {
  // 40x30x12 base block with a protruding 12x14x12 tab sticking out [40..52]x[8..22]
  const tabbed = createExtrudedBrep({
    id: 'tabbed',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'line', start: [40, 8] },
      { kind: 'line', start: [52, 8] },
      { kind: 'line', start: [52, 22] },
      { kind: 'line', start: [40, 22] },
      { kind: 'line', start: [40, 30] },
      { kind: 'line', start: [0, 30] },
    ],
    height: 12,
  });
  assert.ok(Math.abs(vol(tabbed) - (40 * 30 + 12 * 14) * 12) < 1e-3);

  // Select the 3 outer faces of the protruding tab: x=52 (+X), y=8 (-Y), y=22 (+Y).
  const tabFaces = tabbed.faces.filter(f => {
    const a = faceGeometry(f);
    if (a?.kind !== 'plane') return false;
    return (
      (a.n[0] > 0.99 && Math.abs(a.o[0] - 52) < 1e-4)
      || (a.n[1] < -0.99 && Math.abs(a.o[1] - 8) < 1e-4)
      || (a.n[1] > 0.99 && Math.abs(a.o[1] - 22) < 1e-4)
    );
  });
  assert.equal(tabFaces.length, 3, 'expected 3 outer tab faces');

  const healed = deleteFacesAndHeal(tabbed, tabFaces.map(f => f.name ?? f.id), { id: 'heal_side_tab' });
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(healed.volumeAfterMM3 - 40 * 30 * 12) < 1e-3, `expected 14400, got ${healed.volumeAfterMM3}`);
});

test('#3597 Case 5 (out-of-pattern): Curved semi-circular edge groove heals while preserving unrelated hole', () => {
  // 40x30x12 block with R=4 through-hole at (12, 15) AND semi-circular R=5 groove cut into x=40 at (40, 15)
  const baseWithHole = createExtrudedBrep({
    id: 'bh',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'line', start: [40, 30] },
      { kind: 'line', start: [0, 30] },
    ],
    holes: [
      [
        { kind: 'arc', start: [16, 15], center: [12, 15], direction: 'ccw' },
        { kind: 'arc', start: [8, 15], center: [12, 15], direction: 'ccw' },
      ],
    ],
    height: 12,
  });
  const grooveTool = createCylinderBrep(5, 16, { center: [40, 15, -2], id: 'grv' });
  const grooved = booleanAnalytic(baseWithHole, grooveTool, 'difference', { id: 'grooved' });
  const expectedHealedVol = (40 * 30 - Math.PI * 16) * 12;
  const expectedBeforeVol = expectedHealedVol - (0.5 * Math.PI * 25) * 12;
  assert.ok(Math.abs(vol(grooved) - expectedBeforeVol) < 1e-2);

  // Locate cylindrical groove face(s) centered near x=40 (distinct from hole centered at x=12).
  const grooveFaces = grooved.faces.filter(
    f => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.origin[0] - 40) < 1,
  );
  assert.ok(grooveFaces.length >= 1, 'expected curved cylindrical edge groove face');

  const healed = deleteFacesAndHeal(
    grooved,
    grooveFaces.map(f => f.name ?? f.id),
    { id: 'heal_edge_groove', expandCoaxial: false },
  );
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(
    Math.abs(healed.volumeAfterMM3 - expectedHealedVol) < 1e-2,
    `expected ${expectedHealedVol}, got ${healed.volumeAfterMM3}`,
  );
});

test('#3597 Case 6 (out-of-pattern): Converging 3-edge corner fillets + spherical corner patch heal back to sharp box', () => {
  const box = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 12 },
  ], 'b');
  // Fillet all 3 edges meeting at corner (40, 0, 12): b.side0|b.top, b.side1|b.top, b.side0|b.side1
  const filleted = finishBrepEdges(
    box,
    ['b.side0|b.top', 'b.side1|b.top', 'b.side0|b.side1'],
    3,
    'fillet',
    'f3c',
  );
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);
  assert.ok(vol(filleted) < 40 * 30 * 12 - 50);

  // Select all blend faces created by f3c (3 cylindrical fillets + spherical corner patch).
  const blendFaces = filleted.faces.filter(f => (f.name ?? '').startsWith('f3c.'));
  assert.ok(blendFaces.length >= 4, `expected >= 4 blend faces, got ${blendFaces.length}`);

  const healed = deleteFacesAndHeal(
    filleted,
    blendFaces.map(f => f.name ?? f.id),
    { id: 'heal_3edge_corner', expandCoaxial: false },
  );
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(healed.volumeAfterMM3 - 40 * 30 * 12) < 1e-2, `expected 14400, got ${healed.volumeAfterMM3}`);
});

test('#3597 Unhealable cases return structured KernelDiagnostic refusal receipts without silent corruption', () => {
  const box = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 12 },
  ], 'b');

  // 1. Deleting one outer wall of a 6-face cube leaves an unbounded half-space.
  assert.throws(
    () => deleteFacesAndHeal(box, ['b.top']),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(diag, 'expected structured KernelDiagnostic receipt');
      assert.equal(diag.diagnosticCode, 'HEAL_UNBOUNDED_OPENING');
      assert.deepEqual(diag.entityIds, ['b.top']);
      assert.ok(typeof diag.recoveryHint === 'string' && diag.recoveryHint.length > 0);
      assert.ok(Array.isArray(diag.context?.attemptedStrategies) && diag.context.attemptedStrategies.length >= 2);
      assert.ok(Array.isArray(diag.context?.neighborFaceNames) && diag.context.neighborFaceNames.length === 4);
      return true;
    },
  );

  // 2. Deleting 4 of 6 faces leaves only 2 surviving faces (insufficient to close a 3D solid).
  assert.throws(
    () => deleteFacesAndHeal(box, ['b.top', 'b.bottom', 'b.side0', 'b.side1']),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(diag, 'expected structured KernelDiagnostic receipt');
      assert.equal(diag.diagnosticCode, 'HEAL_INSUFFICIENT_SURVIVING_FACES');
      assert.equal(diag.measured, 2);
      return true;
    },
  );

  // 3. Deleting two opposite faces of a 6-face box cannot converge to a finite closure.
  assert.throws(
    () => deleteFacesAndHeal(box, ['b.top', 'b.bottom']),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(diag, 'expected structured KernelDiagnostic receipt');
      assert.equal(diag.diagnosticCode, 'HEAL_UNBOUNDED_OPENING');
      return true;
    },
  );

  // 4. Deleting the cylindrical wall of a cylinder leaves only 2 parallel planar caps.
  const cyl = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'c', kind: 'extrude', sketch: 'sk', height: 20 },
  ], 'c');
  const cylWall = cyl.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(cylWall);
  assert.throws(
    () => deleteFacesAndHeal(cyl, [cylWall.name ?? cylWall.id]),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(diag, 'expected structured KernelDiagnostic receipt');
      assert.ok(
        diag.diagnosticCode === 'HEAL_UNBOUNDED_OPENING' || diag.diagnosticCode === 'HEAL_INSUFFICIENT_SURVIVING_FACES',
        `unexpected diagnosticCode ${diag.diagnosticCode}`,
      );
      return true;
    },
  );
});

test('#5292: single-face Delete Face on 4-edge box top Fillet R3 auto-expands connected blend loop and heals back to exact 16384 mm3 box', () => {
  const sk = { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 32] };
  const box = { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 16 };
  const boxBrep = evalPart([sk, box], 'b1');
  const topEdges = boxBrep.edges
    .filter(e => Math.abs(e.curve.controlPoints[0][2] - 16) < 1e-4 && Math.abs(e.curve.controlPoints.at(-1)[2] - 16) < 1e-4)
    .map(e => e.name);
  assert.equal(topEdges.length, 4);

  const fil = { id: 'f1', kind: 'fillet', target: 'b1', edges: topEdges, radius: 3 };
  const filBrep = evalPart([sk, box, fil], 'f1');
  assert.ok(vol(filBrep) < 16384 - 200, `expected filleted volume < 16184, got ${vol(filBrep)}`);

  const singleFilletFace = filBrep.faces.find(f => f.name?.startsWith('f1.face#'));
  assert.ok(singleFilletFace, 'expected numbered fillet face on 4-edge box top fillet');

  const healedDirect = deleteFacesAndHeal(filBrep, [singleFilletFace.name]);
  assert.equal(healedDirect.check.valid, true);
  assert.equal(healedDirect.brep.faces.length, 6);
  assert.equal(healedDirect.removedFaceNames.length, 4);
  assert.ok(Math.abs(healedDirect.volumeAfterMM3 - 16384) < 1e-3,
    `expected exact 16384 mm3 after healing 4-edge fillet loop, got ${healedDirect.volumeAfterMM3}`);

  const healedPart = evalPart(
    [sk, box, fil, { id: 'df1', kind: 'delete-face', target: 'f1', face: singleFilletFace.name, generalized: true }],
    'df1',
  );
  assert.equal(checkBrep(healedPart, { strict: true }).valid, true);
  assert.equal(healedPart.faces.length, 6);
  assert.ok(Math.abs(vol(healedPart) - 16384) < 1e-3);
});

test('#5292 adversarial: connected blend-chain BFS does not over-delete a separate named cylinder feature sharing the fillet radius', () => {
  const sk = { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 32] };
  const box = { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 16 };
  const boxBrep = evalPart([sk, box], 'b1');
  const topEdges = boxBrep.edges
    .filter(e => Math.abs(e.curve.controlPoints[0][2] - 16) < 1e-4 && Math.abs(e.curve.controlPoints.at(-1)[2] - 16) < 1e-4)
    .map(e => e.name);
  const fil = { id: 'f1', kind: 'fillet', target: 'b1', edges: topEdges, radius: 3 };
  const filBrep = evalPart([sk, box, fil], 'f1');
  const numbered = filBrep.faces.filter(f => f.name?.startsWith('f1.face#'));
  assert.equal(numbered.length, 4);
  // Rename one sibling fillet face to a DIFFERENT named feature prefix (`boss1.side`) while keeping the
  // exact same R=3 radius and shared edges/tangency. Strategy 4 must NOT cross into `boss1.side`.
  const renamed = {
    ...filBrep,
    faces: filBrep.faces.map(f => f.id === numbered[1].id ? { ...f, name: 'boss1.side' } : f),
  };
  assert.throws(
    () => deleteFacesAndHeal(renamed, [numbered[0].name]),
    err => err instanceof Error && /cannot heal deletion/.test(err.message) && !err.message.includes('boss1.side'),
    'expected clean refusal rather than silently over-deleting separate named feature boss1.side',
  );
});

test('#5450 history-free base-feature: chamfer & fillet delete-face, adjacent planar offset-face auto-reblend, and disjoint union guard', () => {
  // 1. Simple box 40x40x20 + Chamfer 3mm -> delete-face heals on both parametric & history-free base-feature
  const ch2 = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    { id: 'ch', kind: 'chamfer', target: 'box', edges: ['box.side0|box.top'], distance: 3 },
  ], 'ch');
  const healedChBase = evalPart([
    { id: 'bf', kind: 'base-feature', brep: ch2 },
    { id: 'df', kind: 'delete-face', target: 'bf', face: 'ch.face' },
  ], 'df');
  assert.equal(checkBrep(healedChBase, { strict: true }).valid, true);
  assert.equal(healedChBase.faces.length, 6);
  assert.ok(Math.abs(vol(healedChBase) - 32000) < 1e-4, `expected 32000 mm3, got ${vol(healedChBase)}`);

  // 2. Compound housing: Box 80x60x30 + Boss D20x12 + Hole D10 + Fillet R4 + Chamfer 3 -> frozen as base-feature
  const f3base = [
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk1', height: 30 },
    { id: 'sk2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'boss', kind: 'extrude', sketch: 'sk2', height: 12 },
    { id: 'u1', kind: 'union', target: 'box', tool: 'boss' },
    { id: 'h1', kind: 'hole', target: 'u1', center: [20, 0], radius: 5 },
  ];
  const u1h1 = evalPart(f3base, 'h1');
  const topFrontEdge = u1h1.edges.map(e => e.name).find(n => n && n.includes('side0') && n.includes('top'));
  const topBackEdge = u1h1.edges.map(e => e.name).find(n => n && n.includes('side2') && n.includes('top'));
  const housing = evalPart([
    ...f3base,
    { id: 'fil', kind: 'fillet', target: 'h1', edges: [topFrontEdge], radius: 4 },
    { id: 'ch', kind: 'chamfer', target: 'fil', edges: [topBackEdge], distance: 3 },
  ], 'ch');
  const housingVol = vol(housing);

  // 2a. Delete Face on R4 fillet after remove-history (base-feature) recovers exact R^2*(1-pi/4)*80 mm3
  const healedFillet = evalPart([
    { id: 'bf', kind: 'base-feature', brep: housing },
    { id: 'df', kind: 'delete-face', target: 'bf', face: 'fil.face' },
  ], 'df');
  assert.equal(checkBrep(healedFillet, { strict: true }).valid, true);
  const expectedFilletDelta = 16 * (1 - Math.PI / 4) * 80;
  assert.ok(
    Math.abs((vol(healedFillet) - housingVol) - expectedFilletDelta) < 1e-2,
    `expected fillet heal delta ${expectedFilletDelta.toFixed(3)}, got ${(vol(healedFillet) - housingVol).toFixed(3)}`,
  );

  // 2b. Offset Face +5 mm on vertical planar face adjacent to R4 fillet after base-feature auto-reblends R4
  const offsetHousing = evalPart([
    { id: 'bf', kind: 'base-feature', brep: housing },
    { id: 'of', kind: 'offset-face', target: 'bf', face: 'box.side0', distance: 5 },
  ], 'of');
  assert.equal(checkBrep(offsetHousing, { strict: true }).valid, true);
  const expectedOffsetDelta = 80 * 30 * 5;
  assert.ok(
    Math.abs((vol(offsetHousing) - housingVol) - expectedOffsetDelta) < 1e-1,
    `expected offset delta ${expectedOffsetDelta}, got ${(vol(offsetHousing) - housingVol).toFixed(3)}`,
  );

  // 3. Disjoint floating boss union guard: refuse mode throws UNION_DISCONNECTED; split mode returns 2 single-body solids
  const disjointFeatures = (disjointPolicy) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk1', height: 15 },
      { id: 'sk2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'boss', kind: 'extrude', sketch: 'sk2', height: 12 },
      { id: 'u1', kind: 'union', target: 'box', tool: 'boss', disjointPolicy },
    ],
  });
  assert.throws(
    () => evaluateCadPart(disjointFeatures('refuse')),
    err => err instanceof Error && /UNION_DISCONNECTED.*2 disconnected pieces/.test(err.message),
    'disjoint union with disjointPolicy=refuse must refuse floating boss cleanly',
  );
  const splitSnap = evaluateCadPart(disjointFeatures('split'));
  assert.equal(splitSnap.outputs.length, 2, 'disjoint union with disjointPolicy=split must return 2 independent bodies');
  for (const out of splitSnap.outputs) {
    assert.equal(out.brep.bodies.length, 1);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  }
  const vols = splitSnap.outputs.map(o => vol(o.brep)).sort((a, b) => a - b);
  assert.ok(Math.abs(vols[0] - Math.PI * 100 * 12) < 1e-3, `boss volume ${vols[0]}`);
  assert.ok(Math.abs(vols[1] - 80 * 60 * 15) < 1e-3, `box volume ${vols[1]}`);
});
