import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  BrepError,
  brepMassProperties,
  CadPartError,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  kernelDiagnosticOf,
  massPropertiesOf,
  measureMinClearance,
  outputOf,
  readObj,
  threadSolid,
} from '../dist/index.js';
import { generalShell } from '../dist/blend/general-shell.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const near = (actual, expected, rel = 1e-5) => Math.abs(actual - expected) <= rel * Math.max(1, Math.abs(expected));

const BOX_OBJ = `v 0 0 0
v 20 0 0
v 20 10 0
v 0 10 0
v 0 0 8
v 20 0 8
v 20 10 8
v 0 10 8
f 1 4 3 2
f 5 6 7 8
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
`;

test('3D-printable thread radial clearance: external inward (-c), internal outward (+c), zero bit-identical, mating measureMinClearance, and STEP round-trip (#28937)', () => {
  // 1. clearance: 0 is bit-identical to omitted clearance on external bolt (both helical and faceted)
  for (const form of ['helical', 'faceted']) {
    const base = threadSolid({ id: 'b0', diameter: 10, pitch: 1.5, length: 12, hex: { across: 16, height: 5 }, flankAngle: 90, form });
    const zero = threadSolid({ id: 'b0', diameter: 10, pitch: 1.5, length: 12, hex: { across: 16, height: 5 }, flankAngle: 90, form, clearance: 0 });
    assert.deepStrictEqual(zero, base, `${form}: clearance=0 must be bit-identical`);
  }

  // 2. Printable M10x1.5 90-deg flank mating bolt & nut with 0.15 mm radial clearance each
  const boltNominal = threadSolid({ id: 'bn', diameter: 10, pitch: 1.5, seat: 12, length: 12, hex: { across: 16, height: 5 }, flankAngle: 90 });
  const bolt = threadSolid({ id: 'bolt', diameter: 10, pitch: 1.5, seat: 12, length: 12, hex: { across: 16, height: 5 }, flankAngle: 90, clearance: 0.15 });
  const nutNominal = threadSolid({ id: 'nn', diameter: 10, pitch: 1.5, seat: 2, hex: { across: 16, height: 6, internal: true }, flankAngle: 90, clearance: 0 });
  const nut = threadSolid({ id: 'nut', diameter: 10, pitch: 1.5, seat: 2, hex: { across: 16, height: 6, internal: true }, flankAngle: 90, clearance: 0.15 });

  assert.equal(checkBrep(bolt, { strict: true }).valid, true, 'cleared bolt strict valid');
  assert.equal(checkBrep(nut, { strict: true }).valid, true, 'cleared nut strict valid');
  const vBolt = brepMassProperties(bolt, 1).volume;
  const vBoltNom = brepMassProperties(boltNominal, 1).volume;
  const vNut = brepMassProperties(nut, 1).volume;
  const vNutNom = brepMassProperties(nutNominal, 1).volume;
  assert.ok(vBolt < vBoltNom - 20, `external clearance shrinks bolt (${vBolt} < ${vBoltNom})`);
  assert.ok(vNut < vNutNom - 10, `internal clearance widens nut bore (${vNut} < ${vNutNom})`);

  // Verify mating bolt & nut have strictly positive physical clearance (zero interference!)
  const gap = measureMinClearance(bolt, nut);
  assert.equal(gap.interfering, false, 'mating printable bolt and nut must not interfere');
  assert.ok(gap.minClearanceMm > 0.10, `expected positive mating clearance > 0.10 mm, got ${gap.minClearanceMm}`);

  // STEP round-trip on cleared printable bolt
  const boltRT = importStep(exportStep(bolt));
  assert.equal(checkBrep(boltRT, { strict: true }).valid, true, 'cleared bolt STEP round-trip strict valid');
  assert.ok(near(brepMassProperties(boltRT, 1).volume, vBolt, 1e-4));

  // 3. Part-model standalone `thread` feature with `clearance` (external bolt + internal nut)
  const snap = evaluateCadPart(doc([
    { id: 'mb', kind: 'thread', form: 'helical', diameter: 10, pitch: 1.5, seat: 12, length: 12, hex: { across: 16, height: 5 }, flankAngle: 90, clearance: 0.15 },
    { id: 'mn', kind: 'thread', form: 'helical', diameter: 10, pitch: 1.5, seat: 2, hex: { across: 16, height: 6, internal: true }, flankAngle: 90, clearance: 0.15 },
  ]));
  const mb = outputOf(snap, 'mb'), mn = outputOf(snap, 'mn');
  assert.equal(checkBrep(mb.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(mn.brep, { strict: true }).valid, true);
  assert.ok(near(massPropertiesOf(mb, 1).volume, vBolt, 1e-6));
  assert.ok(near(massPropertiesOf(mn, 1).volume, vNut, 1e-6));
  assert.equal(measureMinClearance(mb.brep, mn.brep).interfering, false);

  // 4. Cleared bolt with startOffset > 0 stays strictly valid
  const pilotedBolt = threadSolid({ id: 'pb', diameter: 10, pitch: 1.5, seat: 14, length: 14, startOffset: 3, hex: { across: 16, height: 5 }, flankAngle: 90, clearance: 0.12 });
  assert.equal(checkBrep(pilotedBolt, { strict: true }).valid, true);

  // 5. Out-of-range clearance is cleanly refused
  assert.throws(
    () => evaluateCadPart(doc([{ id: 'bad', kind: 'thread', form: 'helical', diameter: 10, pitch: 1.5, length: 10, clearance: 0.4 }])),
    err => err instanceof CadPartError && err.code === 'PARAMETER',
  );
  assert.throws(
    () => threadSolid({ id: 'bad2', diameter: 10, pitch: 1.5, length: 10, clearance: -0.05 }),
    RangeError,
  );
});

test('actionable convert-mesh-to-cad recoveryHint on faceted mesh refusals (#30632)', () => {
  const { positions, indices } = readObj(BOX_OBJ);
  const meshFeature = { id: 'm', kind: 'mesh', positions, indices, representation: 'facets' };
  const meshBrep = outputOf(evaluateCadPart(doc([meshFeature])), 'm').brep;
  const edgeName = meshBrep.edges[0]?.name ?? 'm.region0|m.region1';
  const faceNames = meshBrep.faces.map(f => f.name);

  const checkHint = (fn, label) => {
    assert.throws(fn, err => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(diag, `${label}: expected structured KernelDiagnostic`);
      assert.equal(diag.diagnosticCode, 'FACETED_MESH_FACE', `${label}: expected FACETED_MESH_FACE`);
      assert.ok(diag.recoveryHint?.includes('convert-mesh-to-cad'), `${label}: expected convert-mesh-to-cad in recoveryHint, got ${diag.recoveryHint}`);
      return true;
    });
  };

  // Part-model exact ops rejecting faceted mesh faces
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'f', kind: 'fillet', target: 'm', edges: [edgeName], radius: 1 }])), 'fillet');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'c', kind: 'chamfer', target: 'm', edges: [edgeName], distance: 1 }])), 'chamfer');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'ff', kind: 'face-fillet', target: 'm', faces: [faceNames[0], faceNames[1]], radius: 1 }])), 'face-fillet');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'sh', kind: 'shell', target: 'm', thickness: 1, open: [faceNames[0]] }])), 'open-shell');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'fr', kind: 'full-round', target: 'm', faces: [faceNames[0]] }])), 'full-round');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'ft', kind: 'face-thread', target: 'm', face: faceNames[0], pitch: 1, diameter: 6 }])), 'face-thread');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'fk', kind: 'face-knurl', target: 'm', face: faceNames[0] }])), 'face-knurl');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'fd', kind: 'face-dome', target: 'm', face: faceNames[0] }])), 'face-dome');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'cr', kind: 'crush-rib', target: 'm', face: faceNames[0] }])), 'crush-rib');
  checkHint(() => evaluateCadPart(doc([meshFeature, { id: 'dr', kind: 'draft', target: 'm', faces: [faceNames[0]], pull: 'z', angle: 5 }])), 'draft');
  checkHint(() => evaluateCadPart(doc([{ id: 'bf', kind: 'base-feature', brep: meshBrep }])), 'base-feature');

  // Direct B-rep kernel ops rejecting faceted mesh faces
  checkHint(() => booleanAnalytic(meshBrep, meshBrep, 'union'), 'booleanAnalytic');
  checkHint(() => generalShell(meshBrep, 1, new Set([faceNames[0]]), 'gs'), 'generalShell');
});

test('multi-seam face-fillet blends all disconnected seams on planar×planar and parallel cylinder×plane pairs (#24567)', () => {
  // 1. Slotted L-bracket: base.top and wall.side2 meet along TWO collinear seams [0, 15] and [25, 40]
  const baseFeatures = [
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'base', kind: 'extrude', sketch: 'sk1', height: 10 },
    { id: 'sk2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 12] },
    { id: 'wall', kind: 'extrude', sketch: 'sk2', height: 15, from: 10 },
    { id: 'u', kind: 'union', target: 'base', tool: 'wall' },
    { id: 'sk3', kind: 'sketch', profile: 'rectangle', min: [15, 0], max: [25, 16] },
    { id: 'slot', kind: 'extrude', sketch: 'sk3', height: 20, from: 8 },
    { id: 'd', kind: 'difference', target: 'u', tool: 'slot' },
  ];
  const r = 2;
  const beforeVol = massPropertiesOf(outputOf(evaluateCadPart(doc(baseFeatures)), 'd'), 1).volume;
  const ffSnap = evaluateCadPart(doc([...baseFeatures, { id: 'ff', kind: 'face-fillet', target: 'd', faces: ['base.top', 'wall.side2'], radius: r }]));
  const ffOut = outputOf(ffSnap, 'ff');
  assert.equal(checkBrep(ffOut.brep, { strict: true }).valid, true);
  const roundNames = ffOut.brep.faces.filter(f => f.name?.startsWith('ff.round')).map(f => f.name).sort();
  assert.deepEqual(roundNames, ['ff.round', 'ff.round1']);
  const expectedAdded = 2 * (r * r * (1 - Math.PI / 4)) * 15;
  assert.ok(near(massPropertiesOf(ffOut, 1).volume - beforeVol, expectedAdded, 1e-6));
  assert.equal(checkBrep(importStep(exportStep(ffOut.brep)), { strict: true }).valid, true);

  // Oversized radius on multi-seam pair must still cleanly refuse with FACE_FILLET_RADIUS
  assert.throws(
    () => evaluateCadPart(doc([...baseFeatures, { id: 'ff_big', kind: 'face-fillet', target: 'd', faces: ['base.top', 'wall.side2'], radius: 20 }])),
    err => err instanceof CadPartError && /FACE_FILLET_RADIUS/.test(err.message),
  );

  // 2. Parallel cylinder × plane split by a central notch: blends ALL 4 disconnected seams (2 sides × 2 axial spans)
  const cylSnap = evaluateCadPart(doc([
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [0, -15], max: [40, 15] },
    { id: 'pl', kind: 'extrude', sketch: 'ps', height: 8 },
    { id: 'cs', kind: 'sketch', profile: 'circle', plane: { origin: [0, 0, 12], normal: [1, 0, 0], xAxis: [0, 1, 0] }, center: [0, 0], radius: 6 },
    { id: 'cy', kind: 'extrude', sketch: 'cs', height: 40 },
    { id: 'u', kind: 'union', target: 'pl', tool: 'cy' },
    { id: 'ns', kind: 'sketch', profile: 'rectangle', min: [15, -20], max: [25, 20] },
    { id: 'nt', kind: 'extrude', sketch: 'ns', height: 20, from: 6 },
    { id: 'd', kind: 'difference', target: 'u', tool: 'nt' },
    { id: 'ff', kind: 'face-fillet', target: 'd', faces: ['pl.top', 'cy.side0'], radius: 1.5 },
  ]));
  const cylOut = outputOf(cylSnap, 'ff');
  assert.equal(checkBrep(cylOut.brep, { strict: true }).valid, true);
  const cylRounds = cylOut.brep.faces.filter(f => f.name?.startsWith('ff.round')).map(f => f.name).sort();
  assert.deepEqual(cylRounds, ['ff.round', 'ff.round1', 'ff.round2', 'ff.round3']);
});

test('fillet & Boolean hardening: chamfer-into-cone pocket rim fillet, tangent-end seam, and twisted ruled-face Boolean (#30477, #30686, #30639)', () => {
  // 1. Sloped stadium pocket (chamfered planar walls tangent into cones) top rim fillet (propagated + non-propagated)
  const pktSnap = evaluateCadPart(doc([
    { id: 'sk0', kind: 'sketch', profile: 'rectangle', min: [-25, -20], max: [25, 20] },
    { id: 'blk', kind: 'extrude', sketch: 'sk0', height: 15 },
    {
      id: 'sk1',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [-8, -5] },
        { kind: 'arc', start: [8, -5], center: [8, 0], direction: 'ccw' },
        { kind: 'line', start: [8, 5] },
        { kind: 'arc', start: [-8, 5], center: [-8, 0], direction: 'ccw' },
      ],
    },
    { id: 'pkt', kind: 'extrude', sketch: 'sk1', height: 10, from: 6, draft: -30 },
    { id: 'd', kind: 'difference', target: 'blk', tool: 'pkt' },
  ]));
  const pktBrep = outputOf(pktSnap, 'd').brep;
  const rimEdges = pktBrep.edges.filter(e => /blk\.top/.test(e.name ?? '') && /pkt\.side/.test(e.name ?? '')).map(e => e.name);
  assert.equal(rimEdges.length, 4);
  const fFull = finishBrepEdges(pktBrep, [rimEdges[0]], 1, 'fillet', 'fsp_full');
  assert.equal(checkBrep(fFull, { strict: true }).valid, true, 'single-edge tangent propagation around chamfer-cone pocket rim');
  const fPartial = finishBrepEdges(pktBrep, [rimEdges[0]], 1, 'fillet', 'fsp_part', { propagate: false });
  assert.equal(checkBrep(fPartial, { strict: true }).valid, true, 'non-propagated tangent-end seam fillet');

  // 2. Twisted ruled-face loft Boolean (difference & union)
  const twistDiff = outputOf(evaluateCadPart(doc([
    { id: 's0', kind: 'sketch', profile: 'polygon', points: [[-10, -10], [10, -10], [10, 10], [-10, 10]] },
    { id: 's1', kind: 'sketch', profile: 'polygon', points: [[-10, 0], [0, -10], [10, 0], [0, 10]] },
    { id: 'lf', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 20 }] },
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [0, -15], max: [15, 15] },
    { id: 'bx', kind: 'extrude', sketch: 'bs', height: 24, from: -2 },
    { id: 'cut', kind: 'difference', target: 'lf', tool: 'bx' },
  ])), 'cut');
  assert.equal(checkBrep(twistDiff.brep, { strict: true }).valid, true);
  assert.ok(near(brepMassProperties(twistDiff.brep, 1).volume, 8000 / 3, 1e-4));
  assert.equal(checkBrep(importStep(exportStep(twistDiff.brep)), { strict: true }).valid, true);

  const twistUnion = outputOf(evaluateCadPart(doc([
    { id: 's0', kind: 'sketch', profile: 'polygon', points: [[-10, -10], [10, -10], [10, 10], [-10, 10]] },
    { id: 's1', kind: 'sketch', profile: 'polygon', points: [[-10, 0], [0, -10], [10, 0], [0, 10]] },
    { id: 'lf', kind: 'loft', sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 20 }] },
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [15, 15] },
    { id: 'bx', kind: 'extrude', sketch: 'bs', height: 12, from: 4 },
    { id: 'un', kind: 'union', target: 'lf', tool: 'bx' },
  ])), 'un');
  assert.equal(checkBrep(twistUnion.brep, { strict: true }).valid, true);
});
