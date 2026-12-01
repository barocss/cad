import test from 'node:test';
import assert from 'node:assert/strict';
import { part, param, BarocssError, type StudioPart } from '../src/api';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { checkBrep } from '@barocss/cad';

// Frozen oracle.json: base12000 + rib240 - overlap40 =12200mm3, at density1 mass12.2g.
const close = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);
const seed = () => part('rib').box({ w: 40, d: 30, h: 10 });
const corners = () => ({ min: [10, 14, 9] as [number, number, number], max: [30, 16, 15] as [number, number, number] });
function result(p: StudioPart, volume = 12200, top = 15) {
  const doc = p.doc, evaluated = evaluateDoc(doc, 1); assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.detail);
  assert.equal(evaluated.bodies.length, 1); assert.ok(evaluated.bodies[0].volume !== null); close(evaluated.bodies[0].volume, volume);
  const box = evaluated.bodies[0].mesh.bounds;
  box.min.forEach((v, i) => close(v, [0, 0, 0][i])); box.max.forEach((v, i) => close(v, [40, 30, top][i]));
  const mass = p.mass({ density: 1 }); close(mass.volume, volume); close(mass.mass, volume / 1000);
  return mass;
}

test('public rib: one rectangular addition stores the same corners and parent, evaluates and reopens through the codec', async () => {
  const base = seed(), before = base.doc, input = corners(), inputBefore = structuredClone(input), made = base.rib(input);
  const doc = made.doc, node = doc.nodes.at(-1); assert.ok(node && node.kind === 'rib');
  assert.deepEqual(node.parent, { node: before.nodes.length - 1, side: 'solid' });
  assert.deepEqual(node.min, inputBefore.min); assert.deepEqual(node.max, inputBefore.max);
  assert.deepEqual(doc.nodes.slice(0, -1), before.nodes); const expected = result(made);
  const breps = partBreps(doc); assert.equal(breps.length, 1); const brep = breps[0].brep, report = checkBrep(brep);
  assert.equal(report.valid, true, report.issues.join('; ')); assert.equal(brep.bodies.length, 1); assert.equal(brep.bodies[0].kind, 'solid');
  assert.equal(brep.shells.length, 1); assert.equal(brep.shells[0].closed, true);
  assert.deepEqual(input, inputBefore); assert.deepEqual(base.doc, before);
  input.min[0] = -100; input.max[2] = 99; assert.deepEqual(made.doc, doc); assert.deepEqual(result(made), expected);
  const opened = await readStudioFile(encodeStudioFile(doc)); assert.ok('doc' in opened, JSON.stringify(opened)); assert.deepEqual(opened.doc, doc);
  assert.deepEqual(result(part('reopened rib', opened.doc)), expected); assert.deepEqual(made.doc, doc);
});

test('public rib: world corner parameter references remain stored and edits add the fixed extra prism volume', () => {
  const base = seed().parameter('RibTop', 15), before = base.doc;
  const input = { min: [10, 14, 9] as const, max: [30, 16, param('RibTop')] as const }, inputBefore = structuredClone(input);
  const made = base.rib(input), doc = made.doc, node = doc.nodes.at(-1); assert.ok(node && node.kind === 'rib');
  assert.deepEqual(node.max, [30, 16, { parameter: 'RibTop' }]); result(made);
  // Same fixed20x2 section: raising top by1 adds40mm3, independently of production output.
  const edited = made.withParameters({ RibTop: 16 }); result(edited, 12240, 16);
  const after = edited.doc.nodes.at(-1); assert.ok(after && after.kind === 'rib'); assert.deepEqual(after.max, node.max);
  assert.throws(() => made.withParameters({ RibTop: 9 }), error => error instanceof BarocssError && error.code === 'PARAMETER' && error.where === 'evaluate');
  assert.deepEqual(input, inputBefore); assert.deepEqual(base.doc, before); assert.deepEqual(made.doc, doc);
});

test('public rib: zero contact, no added material, invalid corners and hole-interior ribs refuse atomically', () => {
  const base = seed(), before = base.doc, accepted = base.rib(corners()), acceptedDoc = accepted.doc, acceptedMass = accepted.mass({ density: 1 });
  const cases = [
    { input: { min: [10, 14, 10], max: [30, 16, 15] }, code: 'GEOMETRY' },
    { input: { min: [50, 14, 9], max: [70, 16, 15] }, code: 'GEOMETRY' },
    { input: { min: [10, 14, 2], max: [30, 16, 8] }, code: 'GEOMETRY' },
    { input: { min: [10, 14, 9], max: [30, 16, 9] }, code: 'PARAMETER' },
    { input: { min: [30, 14, 9], max: [10, 16, 15] }, code: 'PARAMETER' },
    { input: { min: [NaN, 14, 9], max: [30, 16, 15] }, code: 'VALUE' },
  ];
  for (const { input, code } of cases) {
    const snapshot = structuredClone(input);
    assert.throws(() => Reflect.apply(base.rib, base, [input]), error => error instanceof BarocssError && error.code === code);
    assert.deepEqual(input, snapshot); assert.deepEqual(base.doc, before);
    assert.deepEqual(accepted.doc, acceptedDoc); assert.deepEqual(accepted.mass({ density: 1 }), acceptedMass);
  }
  // Rib lying entirely inside a circular hole must still refuse atomically.
  let holed = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  holed = withNode(holed, { kind: 'extrude', sketch: 0, height: 10 });
  holed = withNode(holed, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 20], radius: 8 });
  const holedPart = part('holed', holed), holedBefore = holedPart.doc;
  assert.throws(() => holedPart.rib({ min: [28, 18, 2], max: [32, 22, 15] }), error => error instanceof BarocssError && error.code === 'GEOMETRY');
  assert.deepEqual(holedPart.doc, holedBefore);
});

test('public rib (#1169): upright plates with circular holes, holed sketches, curved outer walls, and fillets succeed with strict B-rep and round-trip', async () => {
  const expectedHoledVol = 60 * 40 * 10 - Math.PI * 9 * 10 + 50 * 4 * 14;

  // 1. Minimal repro from #1169: hole feature + rib
  let holeDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  holeDoc = withNode(holeDoc, { kind: 'extrude', sketch: 0, height: 10 });
  holeDoc = withNode(holeDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 });
  holeDoc = withNode(holeDoc, { kind: 'rib', parent: { node: 2, side: 'solid' }, min: [5, 28, 5], max: [55, 32, 24] });

  const holeEval = evaluateDoc(holeDoc, 1);
  assert.ok(holeEval.ok, holeEval.ok ? '' : holeEval.error.detail);
  assert.equal(holeEval.bodies.length, 1);
  assert.ok(holeEval.bodies[0].volume !== null);
  close(holeEval.bodies[0].volume, expectedHoledVol);
  const holeBreps = partBreps(holeDoc);
  assert.equal(holeBreps.length, 1);
  const holeReport = checkBrep(holeBreps[0].brep, { strict: true });
  assert.equal(holeReport.valid, true, holeReport.issues.join('; '));
  assert.equal(holeReport.topology[0].genus, 1);
  const holeReopened = await readStudioFile(encodeStudioFile(holeDoc));
  assert.ok('doc' in holeReopened, JSON.stringify(holeReopened));
  assert.deepEqual(holeReopened.doc, holeDoc);
  const holeReopenedEval = evaluateDoc(holeReopened.doc, 1);
  assert.ok(holeReopenedEval.ok);
  close(holeReopenedEval.bodies[0].volume!, expectedHoledVol);

  // 2. Multi-loop holed sketch + rib
  let sketchDoc = withNode(emptyDoc(), {
    kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40],
    holes: [[{ kind: 'arc', start: [13, 10], center: [10, 10], direction: 'ccw' }]],
  });
  sketchDoc = withNode(sketchDoc, { kind: 'extrude', sketch: 0, height: 10 });
  sketchDoc = withNode(sketchDoc, { kind: 'rib', parent: { node: 1, side: 'solid' }, min: [5, 28, 5], max: [55, 32, 24] });
  const sketchEval = evaluateDoc(sketchDoc, 1);
  assert.ok(sketchEval.ok, sketchEval.ok ? '' : sketchEval.error.detail);
  close(sketchEval.bodies[0].volume!, expectedHoledVol);
  assert.equal(checkBrep(partBreps(sketchDoc)[0].brep, { strict: true }).valid, true);

  // 3. Curved outer wall (cylinder) via fluent part API + Save/reopen round-trip
  const curved = part('curved rib').cylinder({ r: 10, h: 10 }).rib({ min: [0, -1, 9], max: [2, 1, 15] });
  const curvedVol = Math.PI * 100 * 10 + 2 * 2 * 5;
  close(curved.mass({ density: 1 }).volume, curvedVol);
  const curvedReport = checkBrep(partBreps(curved.doc)[0].brep, { strict: true });
  assert.equal(curvedReport.valid, true, curvedReport.issues.join('; '));
  const curvedReopened = await readStudioFile(encodeStudioFile(curved.doc));
  assert.ok('doc' in curvedReopened);
  close(part('reopened curved rib', curvedReopened.doc).mass({ density: 1 }).volume, curvedVol);

  // 4. Filleted + holed upright plate via evaluateDoc (general curved B-rep union path)
  let filletDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  filletDoc = withNode(filletDoc, { kind: 'extrude', sketch: 0, height: 10 });
  filletDoc = withNode(filletDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 });
  filletDoc = withNode(filletDoc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 2 });
  filletDoc = withNode(filletDoc, { kind: 'rib', parent: { node: 3, side: 'solid' }, min: [5, 28, 5], max: [55, 32, 24] });
  const filletEval = evaluateDoc(filletDoc, 1);
  assert.ok(filletEval.ok, filletEval.ok ? '' : filletEval.error.detail);
  const expectedFilletVol = 60 * 40 * 10 - (1 - Math.PI / 4) * 4 * 60 - Math.PI * 9 * 10 + 50 * 4 * 14;
  close(filletEval.bodies[0].volume!, expectedFilletVol, 1e-6);
  const filletReport = checkBrep(partBreps(filletDoc)[0].brep, { strict: true });
  assert.equal(filletReport.valid, true, filletReport.issues.join('; '));
  assert.equal(filletReport.topology[0].genus, 1);
});

test('public rib: one-body focus semantics preserve unrelated bodies and reject an ambiguous target', () => {
  const multi = seed().box({ w: 4, d: 4, h: 4, x: 80 }), before = multi.doc, keys = multi.bodies(); assert.equal(keys.length, 2);
  assert.throws(() => multi.rib(corners()), error => error instanceof BarocssError && error.code === 'BODY_AMBIGUOUS');
  const otherBefore = multi.body(keys[1]).mass({ density: 1 }), made = multi.body(keys[0]).rib(corners());
  assert.equal(made.bodies().length, 2); close(made.mass({ density: 1 }).volume, 12200);
  assert.deepEqual(made.body(keys[1]).mass({ density: 1 }), otherBefore); assert.deepEqual(multi.doc, before);
  const implicit = seed().rib(corners()).box({ w: 4, d: 4, h: 4, x: 80 });
  assert.throws(() => implicit.select(), error => error instanceof BarocssError && error.code === 'BODY_AMBIGUOUS');
});
