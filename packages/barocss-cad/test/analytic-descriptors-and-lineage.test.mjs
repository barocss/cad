import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachBooleanLineage,
  ancestorsOfEntity,
  booleanAnalytic,
  booleanPolyhedra,
  checkBrep,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  importStep,
  resolveEntityAcrossLineage,
  revolveProfile,
  traceEntityLineage,
  transformBrep,
  validateAnalyticDescriptor,
  validateLineageTable,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const rectSketch = (id, x0, y0, x1, y1) => ({ id, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
const circleSketch = (id, cx, cy, r) => ({ id, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r });
const extrude = (id, sketch, height, from, extra = {}) => ({ id, kind: 'extrude', sketch, height, ...(from === undefined ? {} : { from }), ...extra });

const extrudeBox = (id, x0, y0, x1, y1, height, from = 0) => evaluateCadPart(D([
  rectSketch(`${id}_sk`, x0, y0, x1, y1),
  extrude(id, `${id}_sk`, height, from),
])).outputs[0].brep;

test('analytic descriptors: primitives, extrude, revolve, hole, countersink, fillet, drafted-extrusion record exact descriptors', () => {
  // 1. Box extrude -> all planes
  const box = extrudeBox('box', 0, 0, 10, 8, 6);
  assert.ok(checkBrep(box).valid);
  assert.equal(box.faces.length, 6);
  for (const f of box.faces) {
    assert.equal(f.analytic?.kind, 'plane');
    assert.equal(validateAnalyticDescriptor(f.analytic), null);
  }

  // 2. Cylinder extrude -> planes + cylinders
  const cyl = evaluateCadPart(D([
    circleSketch('cs', 0, 0, 5),
    extrude('c1', 'cs', 12),
  ])).outputs[0].brep;
  assert.ok(checkBrep(cyl).valid);
  const cylKinds = new Set(cyl.faces.map(f => f.analytic?.kind));
  assert.ok(cylKinds.has('plane') && cylKinds.has('cylinder'));
  for (const f of cyl.faces.filter(x => x.analytic?.kind === 'cylinder')) {
    assert.ok(Math.abs(f.analytic.radius - 5) < 1e-9);
    assert.equal(f.analytic.outward, 1);
  }

  // 3. Revolve -> cone + plane (frustum), sphere (semicircle on axis), torus (offset circle)
  const frustum = revolveProfile({
    id: 'frustum',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [6, 0] },
      { kind: 'line', start: [3, 8] },
      { kind: 'line', start: [0, 8] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 2 * Math.PI,
  });
  assert.ok(checkBrep(frustum).valid);
  assert.ok(frustum.faces.some(f => f.analytic?.kind === 'cone'));
  assert.ok(frustum.faces.some(f => f.analytic?.kind === 'plane'));

  const sphere = revolveProfile({
    id: 'sph',
    profile: [
      { kind: 'arc', start: [0, -5], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 5] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 2 * Math.PI,
  });
  assert.ok(checkBrep(sphere).valid);
  const sphFace = sphere.faces.find(f => f.analytic?.kind === 'sphere');
  assert.ok(sphFace && Math.abs(sphFace.analytic.radius - 5) < 1e-9);

  const torus = revolveProfile({
    id: 'tor',
    profile: [
      { kind: 'arc', start: [12, 0], center: [10, 0], direction: 'ccw' },
      { kind: 'arc', start: [8, 0], center: [10, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 2 * Math.PI,
  });
  assert.ok(checkBrep(torus).valid);
  const torFace = torus.faces.find(f => f.analytic?.kind === 'torus');
  assert.ok(torFace);
  assert.ok(Math.abs(torFace.analytic.majorRadius - 10) < 1e-9);
  assert.ok(Math.abs(torFace.analytic.minorRadius - 2) < 1e-9);

  // 4. Countersunk hole -> inward cylinder + cone + planes
  const csDoc = evaluateCadPart(D([
    rectSketch('s', 0, 0, 20, 20),
    extrude('b1', 's', 10),
    { id: 'h1', kind: 'hole', target: 'b1', center: [10, 10], radius: 3, countersink: 10 },
  ]));
  const csBrep = csDoc.outputs[0].brep;
  assert.ok(checkBrep(csBrep).valid);
  assert.ok(csBrep.faces.some(f => f.analytic?.kind === 'cylinder' && f.analytic.outward === -1 && Math.abs(f.analytic.radius - 3) < 1e-9));
  assert.ok(csBrep.faces.some(f => f.analytic?.kind === 'cone'));

  // 5. Fillet -> cylindrical blend face + surviving planes
  const filDoc = evaluateCadPart(D([
    rectSketch('s', 0, 0, 12, 12),
    extrude('b1', 's', 8),
    { id: 'f1', kind: 'fillet', target: 'b1', edges: ['b1.side0|b1.side1'], radius: 2 },
  ]));
  const filBrep = filDoc.outputs[0].brep;
  assert.ok(checkBrep(filBrep).valid);
  assert.ok(filBrep.faces.some(f => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.radius - 2) < 1e-9));

  // 6. Drafted extrusion -> plane + cone
  const draftDoc = evaluateCadPart(D([
    circleSketch('cs', 0, 0, 6),
    extrude('d1', 'cs', 10, 0, { draft: 5 }),
  ]));
  assert.ok(draftDoc.outputs[0].brep.faces.some(f => f.analytic?.kind === 'cone'));
});

test('analytic descriptors: STEP import, transformBrep, and backwards-compatible fallback', async () => {
  // STEP import from AP214 analytic fixtures preserves plane, cylinder, cone, and sphere descriptors
  const { cylinderStep, holedBoxStep, frustumStep, sphereStep } = await import('./step-fixtures.mjs');
  const impCyl = importStep(cylinderStep());
  assert.ok(impCyl.faces.some(f => f.analytic?.kind === 'plane'));
  assert.ok(impCyl.faces.some(f => f.analytic?.kind === 'cylinder' && f.analytic.outward === 1));

  const impHole = importStep(holedBoxStep());
  assert.ok(impHole.faces.some(f => f.analytic?.kind === 'plane'));
  assert.ok(impHole.faces.some(f => f.analytic?.kind === 'cylinder' && f.analytic.outward === -1));

  const impCone = importStep(frustumStep());
  assert.ok(impCone.faces.some(f => f.analytic?.kind === 'cone'));

  const impSphere = importStep(sphereStep());
  assert.ok(impSphere.faces.some(f => f.analytic?.kind === 'sphere'));

  // STEP export -> import round-trip preserves planes
  const doc = evaluateCadPart(D([
    rectSketch('s', 0, 0, 20, 20),
    extrude('b1', 's', 10),
  ]));
  const importedBox = importStep(exportStep(doc.outputs[0].brep, { name: 'box' }));
  assert.equal(importedBox.faces.filter(f => f.analytic?.kind === 'plane').length, 6);

  // Similarity transform scales cylinder radius & preserves descriptor; non-uniform scale drops cylinder descriptor
  const cyl = evaluateCadPart(D([
    circleSketch('cs', 0, 0, 4),
    extrude('c1', 'cs', 10),
  ])).outputs[0].brep;
  const scaledUniform = transformBrep(cyl, { matrix: [2, 0, 0, 0, 2, 0, 0, 0, 2], offset: [5, 0, 0] });
  assert.ok(checkBrep(scaledUniform).valid);
  const uCyl = scaledUniform.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(uCyl && Math.abs(uCyl.analytic.radius - 8) < 1e-9);

  const scaledNonUniform = transformBrep(cyl, { matrix: [2, 0, 0, 0, 1, 0, 0, 0, 1] });
  assert.ok(checkBrep(scaledNonUniform).valid);
  assert.ok(scaledNonUniform.faces.some(f => f.analytic?.kind === 'plane'));
  assert.equal(scaledNonUniform.faces.filter(f => f.analytic?.kind === 'cylinder').length, 0);

  // Backwards compatibility: stripping `analytic` from legacy JSON still resolves via NURBS fallback
  const stripped = JSON.parse(JSON.stringify(cyl));
  for (const f of stripped.faces) delete f.analytic;
  assert.ok(checkBrep(stripped).valid);
  assert.ok(stripped.faces.some(f => faceGeometry(f).kind === 'cylinder'));
  assert.ok(stripped.faces.some(f => faceGeometry(f).kind === 'plane'));

  // Safety: tampering with face.sense without updating face.analytic does not return stale outward normal
  const topFace = cyl.faces.find(f => f.analytic?.kind === 'plane' && f.analytic.normal[2] > 0.5);
  assert.ok(topFace);
  const flipped = { ...topFace, sense: topFace.sense === 'forward' ? 'reversed' : 'forward' };
  const gOrig = faceGeometry(topFace);
  const gFlip = faceGeometry(flipped);
  assert.equal(gOrig.kind, 'plane');
  assert.equal(gFlip.kind, 'plane');
  assert.ok(gOrig.n[2] > 0.9 && gFlip.n[2] < -0.9);
});

test('lineage (TNP v2): Boolean, Split, Fillet, Chamfer, Shell, Pattern emit serializable lineage and pass checkBrep', () => {
  // 1. Boolean difference splitting a face and edge into #1 / #2
  const slotDoc = evaluateCadPart(D([
    rectSketch('s1', 0, 0, 30, 12),
    extrude('b1', 's1', 10),
    rectSketch('s2', 12, -2, 18, 6),
    extrude('slot', 's2', 12, -1),
    { id: 'cut1', kind: 'difference', target: 'b1', tool: 'slot' },
  ]));
  const cutOut = slotDoc.outputs[0];
  assert.ok(checkBrep(cutOut.brep).valid);
  assert.ok(cutOut.lineage && cutOut.brep.lineage);
  assert.equal(validateLineageTable(cutOut.lineage), null);
  const roundTrip = JSON.parse(JSON.stringify(cutOut.brep));
  assert.ok(checkBrep(roundTrip).valid);
  assert.deepEqual(roundTrip.lineage, cutOut.lineage);

  const edgeTrace = traceEntityLineage(cutOut.lineage, 'b1.side0|b1.top', 'edge');
  assert.equal(edgeTrace.status, 'split');
  assert.equal(edgeTrace.targets.length, 2);
  assert.ok(edgeTrace.targets.every(t => t.includes('b1.side0#') && t.includes('b1.top')));
  for (const piece of edgeTrace.targets) {
    assert.deepEqual(ancestorsOfEntity(cutOut.lineage, piece, 'edge'), ['b1.side0|b1.top']);
  }
  const backEdgeTrace = traceEntityLineage(cutOut.lineage, 'b1.side2|b1.top', 'edge');
  assert.equal(backEdgeTrace.status, 'retained');
  assert.deepEqual(backEdgeTrace.targets, ['b1.side2|b1.top']);

  // 2. Split
  const splitDoc = evaluateCadPart(D([
    rectSketch('s1', 0, 0, 20, 10),
    extrude('b1', 's1', 10),
    { id: 'sp1', kind: 'split', target: 'b1', axis: 'x', at: 10 },
  ]));
  assert.equal(splitDoc.outputs.length, 2);
  for (const out of splitDoc.outputs) {
    assert.ok(checkBrep(out.brep).valid);
    assert.ok(out.lineage?.entries.some(e => e.opId === 'sp1'));
    assert.ok(out.lineage.entries.some(e => e.opId === 'sp1' && e.relation === 'generated'));
    assert.ok(out.lineage.entries.some(e => e.opId === 'sp1' && e.relation === 'deleted'));
  }

  // 3. Fillet + Chamfer chained after Boolean
  const chainDoc = evaluateCadPart(D([
    rectSketch('s1', 0, 0, 30, 12),
    extrude('b1', 's1', 10),
    rectSketch('s2', 12, -2, 18, 6),
    extrude('slot', 's2', 12, -1),
    { id: 'cut1', kind: 'difference', target: 'b1', tool: 'slot' },
    { id: 'fil1', kind: 'fillet', target: 'cut1', edges: ['b1.side2|b1.top'], radius: 1.5 },
    { id: 'ch1', kind: 'chamfer', target: 'fil1', edges: ['b1.bottom|b1.side2'], distance: 1 },
  ]));
  const chOut = chainDoc.outputs[0];
  assert.ok(checkBrep(chOut.brep).valid);
  assert.ok(chOut.lineage.entries.some(e => e.opId === 'cut1'));
  assert.ok(chOut.lineage.entries.some(e => e.opId === 'fil1' && e.relation === 'generated' && e.sourceEntityIds.includes('b1.side2|b1.top')));
  assert.ok(chOut.lineage.entries.some(e => e.opId === 'ch1' && e.relation === 'generated' && e.sourceEntityIds.includes('b1.bottom|b1.side2')));
  assert.equal(traceEntityLineage(chOut.lineage, 'b1.side2|b1.top', 'edge').status, 'deleted');
  assert.equal(traceEntityLineage(chOut.lineage, 'b1.bottom|b1.side2', 'edge').status, 'deleted');
  const survivingSplit = traceEntityLineage(chOut.lineage, 'b1.side0|b1.top', 'edge');
  assert.equal(survivingSplit.status, 'split');
  assert.equal(survivingSplit.targets.length, 2);

  // 4. Shell (open top becomes the hollowed rim -> modified; inner walls/floor -> generated; bottom -> retained)
  const shellDoc = evaluateCadPart(D([
    rectSketch('s1', 0, 0, 20, 20),
    extrude('b1', 's1', 10),
    { id: 'sh1', kind: 'shell', target: 'b1', open: ['b1.top'], thickness: 2 },
  ]));
  const shOut = shellDoc.outputs[0];
  assert.ok(checkBrep(shOut.brep).valid);
  assert.equal(traceEntityLineage(shOut.lineage, 'b1.top', 'face').status, 'modified');
  assert.ok(shOut.lineage.entries.some(e => e.opId === 'sh1' && e.relation === 'generated' && e.entityKind === 'face'));
  assert.equal(traceEntityLineage(shOut.lineage, 'b1.bottom', 'face').status, 'retained');

  // 5. Pattern (linear-pattern & circular-pattern)
  const patDoc = evaluateCadPart(D([
    rectSketch('s1', 0, 0, 6, 6),
    extrude('b1', 's1', 6),
    { id: 'pat1', kind: 'linear-pattern', target: 'b1', axis: 'x', count: 3, spacing: 10 },
  ]));
  const patOut = patDoc.outputs[0];
  assert.ok(checkBrep(patOut.brep).valid);
  assert.ok(patOut.lineage.entries.some(e => e.opId === 'pat1' && e.relation === 'generated' && e.sourceEntityIds.includes('b1.top')));
  // Seed entity stays retained, not hijacked by patterned @1/@2 copies
  const seedTop = traceEntityLineage(patOut.lineage, 'b1.top', 'face');
  assert.equal(seedTop.status, 'retained');
  assert.deepEqual(seedTop.targets, ['b1.top']);

  const circPatDoc = evaluateCadPart(D([
    circleSketch('c1', 20, 0, 3),
    extrude('p1', 'c1', 4),
    { id: 'cp1', kind: 'circular-pattern', target: 'p1', axis: 'z', angle: 90, count: 4 },
  ]));
  const cpOut = circPatDoc.outputs[0];
  assert.ok(checkBrep(cpOut.brep).valid);
  assert.ok(cpOut.lineage.entries.some(e => e.opId === 'cp1' && e.relation === 'generated'));

  // 6. Direct booleanAnalytic & booleanPolyhedra emit lineage and resolveEntityAcrossLineage works across edits
  const a1 = extrudeBox('a', 0, 0, 20, 10, 8);
  const c1 = extrudeBox('c', 8, -2, 12, 5, 10, -1);
  const r1 = booleanAnalytic(a1, c1, 'difference', { id: 'bool1' });
  const rPoly = booleanPolyhedra(a1, c1, 'difference', { id: 'poly1' });
  assert.ok(r1.lineage?.entries.some(e => e.opId === 'bool1'));
  assert.ok(rPoly.lineage?.entries.some(e => e.opId === 'poly1'));
  assert.equal(attachBooleanLineage(r1, a1, c1, 'bool1', 'difference').lineage?.version, 1);

  const a2 = extrudeBox('a', 0, 0, 60, 10, 8);
  const r2 = booleanAnalytic(a2, c1, 'difference', { id: 'bool1' });
  const cross = resolveEntityAcrossLineage(r1.lineage, r2.lineage, 'a.side2|a.top', 'edge');
  assert.equal(cross.status, 'unique');
  assert.deepEqual(cross.targets, ['a.side2|a.top']);
});
