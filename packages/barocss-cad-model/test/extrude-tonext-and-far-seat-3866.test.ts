import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { flattenPlan } from '../src/engine/flatten';
import { addPart } from '../src/assembly/edit';
import { parentsOf, leafBodies } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { ExtrudeNodeSchema, HoleNodeSchema, RevolveNodeSchema } from '../src/schema/nodes';

function evalBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint} (${res.error.detail ?? ''})`);
  return res.bodies;
}

test('#3866 cad-model: Extrude To Next (stepped floor + Cut To Next + parametric rebuild + partial-miss refusal)', () => {
  // Stepped 2-level ceiling block: left z in [12, 22], right z in [18, 28], boss at z=0 spans both steps
  let doc: StudioDoc = { ...emptyDoc(), parameters: { STEP_Z: 12 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 20] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, from: { parameter: 'STEP_Z' }, height: 10 }); // 1
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [15, 0], max: [30, 20] }); // 2
  doc = withNode(doc, { kind: 'extrude', sketch: 2, from: 18, height: 10 }); // 3
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } }); // 4
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [25, 15] }); // 5
  doc = withNode(doc, { kind: 'extrude', sketch: 5, to: 'next', op: 'join', target: { node: 4, side: 'solid' } }); // 6

  // Schema, graph & label verification
  assert.equal(ExtrudeNodeSchema.safeParse(doc.nodes[6]).success, true);
  assert.deepEqual(parentsOf(doc.nodes[6]), [5, 4]);
  assert.equal(leafBodies(doc.nodes).length, 1);
  assert.match(featureLabel(doc.nodes[6], 6, doc.nodes), /To next/);

  const bodies1 = evalBodies(doc);
  assert.equal(bodies1.length, 1);
  const expected1 = 6000 + 100 * 12 + 100 * 18; // 9000
  assert.ok(Math.abs(bodies1[0].volume - expected1) < 0.1, `expected ${expected1}, got ${bodies1[0].volume}`);

  // Parametric rebuild: move STEP_Z from 12 -> 15
  const bodies2 = evalBodies({ ...doc, parameters: { STEP_Z: 15 } });
  const expected2 = 6000 + 100 * 15 + 100 * 18; // 9300
  assert.ok(Math.abs(bodies2[0].volume - expected2) < 0.1, `expected ${expected2}, got ${bodies2[0].volume}`);

  // Partial overhang refusal
  let badDoc = emptyDoc();
  badDoc = withNode(badDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  badDoc = withNode(badDoc, { kind: 'extrude', sketch: 0, from: 10, height: 10 });
  badDoc = withNode(badDoc, { kind: 'sketch', profile: 'rectangle', min: [15, 5], max: [25, 15] });
  badDoc = withNode(badDoc, { kind: 'extrude', sketch: 2, to: 'next', op: 'new' });
  const badRes = evaluateDoc(badDoc, 1);
  assert.equal(badRes.ok, false);
});

test('#3866 cad-model: Construction Plane & Construction Point (skeleton node) To/From on Extrude, Revolve, Hole', () => {
  // Skeleton node 0 holds parametric construction point [0, 0, TARGET_Z]
  let doc: StudioDoc = { ...emptyDoc(), parameters: { TARGET_Z: 18 } };
  doc = withNode(doc, { kind: 'skeleton', name: 'RefPoint', points: [[0, 0, { parameter: 'TARGET_Z' }]], segments: [] }); // 0
  doc = withNode(doc, { kind: 'offset-plane', source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 4 }); // 1
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }); // 2
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 2,
    fromObject: { planeRef: 1 },
    to: { constructPoint: 0 },
  }); // 3

  assert.equal(ExtrudeNodeSchema.safeParse(doc.nodes[3]).success, true);
  assert.deepEqual(parentsOf(doc.nodes[3]), [2, 1, 0]);

  const b1 = evalBodies(doc);
  assert.equal(b1.length, 1);
  assert.ok(Math.abs(b1[0].volume - 10 * 10 * (18 - 4)) < 0.05);

  // Move parametric construction point TARGET_Z -> 26 and verify rebuild follows
  const b2 = evalBodies({ ...doc, parameters: { TARGET_Z: 26 } });
  assert.ok(Math.abs(b2[0].volume - 10 * 10 * (26 - 4)) < 0.05);

  // Revolve to origin plane YZ (90°) + axis-not-contained plane refusal
  let revDoc = emptyDoc();
  revDoc = withNode(revDoc, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] }); // 0
  revDoc = withNode(revDoc, { kind: 'revolve', sketch: 0, axis: 'y', to: { plane: 'yz' } }); // 1
  assert.equal(RevolveNodeSchema.safeParse(revDoc.nodes[1]).success, true);
  assert.match(featureLabel(revDoc.nodes[1], 1, revDoc.nodes), /To object/);
  const rb = evalBodies(revDoc);
  const expectedRevVol = (2 * Math.PI * 15 * 100) * 0.25;
  assert.ok(Math.abs(rb[0].volume - expectedRevVol) < 0.25);

  let badRevDoc = emptyDoc();
  badRevDoc = withNode(badRevDoc, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] });
  badRevDoc = withNode(badRevDoc, { kind: 'revolve', sketch: 0, axis: 'y', to: { plane: 'xz' } });
  const badRevRes = evaluateDoc(badRevDoc, 1);
  assert.equal(badRevRes.ok, false);
});

test('#3866 cad-model: Patterned Through-Holes on stepped-bottom plate compute independent far-side exit seats', () => {
  // Stepped-bottom plate: top flat at z=20 across x in [0, 60], y in [0, 30].
  // Left half (x in [0, 30]) extends down to z=0 (thickness 20 mm).
  // Right half (x in [30, 60]) extends down to z=8 (thickness 12 mm).
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, from: 0, height: 20 }); // 1 (vol = 18000)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [60, 30] }); // 2
  doc = withNode(doc, { kind: 'extrude', sketch: 2, from: 8, height: 12 }); // 3 (vol = 10800)
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } }); // 4 (vol = 28800)
  // Linear pattern of 2 through holes: copy 0 at (15, 15) exits at z=0, copy 1 at (45, 15) exits at z=8!
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 4, side: 'solid' },
    center: [15, 15],
    radius: 3,
    counterbore: { diameter: 10, depth: 3 },
    far: 'same',
    pattern: { count: 2, step: [30, 0] },
  }); // 5

  assert.equal(HoleNodeSchema.safeParse(doc.nodes[5]).success, true);
  assert.match(featureLabel(doc.nodes[5], 5, doc.nodes), /Counterbored.*Far seat.*× 2/);

  const bodies = evalBodies(doc);
  assert.equal(bodies.length, 1);

  const baseVol = 30 * 30 * 20 + 30 * 30 * 12; // 28800
  const bore0 = Math.PI * 9 * 20; // copy 0 through 20 mm thick left step
  const bore1 = Math.PI * 9 * 12; // copy 1 through 12 mm thick right step
  const cbExtra = Math.PI * (25 - 9) * 3; // extra counterbore ring volume per seat
  // Both copies get BOTH near (z=20->17) AND independent far seats (copy 0 at z=0->3, copy 1 at z=8->11) => 4 counterbores total!
  const expectedVol = baseVol - bore0 - bore1 - 4 * cbExtra;
  assert.ok(
    Math.abs(bodies[0].volume - expectedVol) < 0.1,
    `expected ${expectedVol.toFixed(3)} (4 independent seats across stepped plate), got ${bodies[0].volume.toFixed(3)}`,
  );
});

test('#3866 cad-model: Circular pattern of 4 through-holes with far-side countersinks', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 }); // 1 (vol = 25000)
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [37, 25],
    radius: 2.5,
    far: { type: 'countersink', diameter: 9, angle: 90 },
    pattern: { count: 4, about: [25, 25] },
  }); // 2

  const bodies = evalBodies(doc);
  assert.equal(bodies.length, 1);

  const r = 2.5;
  const R = 4.5;
  const h = R - r; // 2 mm for 90° countersink
  const boreVol = Math.PI * r * r * 10;
  const cskExtra = (Math.PI * h / 3) * (R * R + R * r + r * r) - Math.PI * r * r * h;
  const expectedVol = 25000 - 4 * (boreVol + cskExtra);
  assert.ok(
    Math.abs(bodies[0].volume - expectedVol) < 0.1,
    `expected ${expectedVol.toFixed(3)}, got ${bodies[0].volume.toFixed(3)}`,
  );
});

test('#3983 cad-model: flattenPlan shifts extrude.to.faces feature IDs and buildPartDocument suppresses revolve/hole on suppressed boundaries', () => {
  // 1. Assembly with own base nodes (n0, n1) + instance containing extrude.to = { target, faces: ['n1.bottom'] }
  let baseDoc: StudioDoc = emptyDoc();
  baseDoc = withNode(baseDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }); // n0
  baseDoc = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 10 }); // n1

  let instDoc: StudioDoc = emptyDoc();
  instDoc = withNode(instDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }); // n0
  instDoc = withNode(instDoc, { kind: 'extrude', sketch: 0, from: 10, height: 10 }); // n1
  instDoc = withNode(instDoc, { kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [8, 8] }); // n2
  instDoc = withNode(instDoc, { kind: 'extrude', sketch: 2, to: { target: { node: 1, side: 'solid' }, faces: ['n1.bottom'] }, op: 'new' }); // n3

  const assemblyDoc = addPart(baseDoc, { name: 'inst1', doc: instDoc, position: [50, 0, 0] }).doc;

  const flat = flattenPlan(assemblyDoc);
  assert.equal(flat.placed.length, 1);
  const serial = flat.placed[0].serial;
  assert.ok(serial > 0, `expected positive serial shift, got ${serial}`);
  const shiftedExtrude = flat.doc.nodes.find(
    n => n.kind === 'extrude' && n.to && typeof n.to === 'object' && 'faces' in n.to,
  );
  assert.ok(shiftedExtrude && shiftedExtrude.kind === 'extrude' && shiftedExtrude.to && typeof shiftedExtrude.to === 'object' && 'faces' in shiftedExtrude.to);
  assert.deepEqual(shiftedExtrude.to.faces, [`n${1 + serial}.bottom`]);

  // Verify the flattened assembly actually evaluates cleanly through the kernel (proving the shifted face ref resolves!)
  const flatBodies = evalBodies(flat.doc);
  assert.equal(flatBodies.length, 3);

  // 2. Revolve & Hole referencing suppressed planeRef / skeleton must suppress cleanly without crashing
  let supDoc: StudioDoc = emptyDoc();
  supDoc = withNode(supDoc, { kind: 'offset-plane', source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 15, suppressed: true }); // 0
  supDoc = withNode(supDoc, { kind: 'skeleton', points: [[20, 20, 5], [20, 20, 15]], segments: [[0, 1]], suppressed: true }); // 1
  supDoc = withNode(supDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] }); // 2
  supDoc = withNode(supDoc, { kind: 'extrude', sketch: 2, height: 20 }); // 3
  // Hole referencing suppressed skeleton ONLY -> must pass unmodified base block through cleanly
  supDoc = withNode(supDoc, {
    kind: 'hole',
    parent: { node: 3, side: 'solid' },
    center: [20, 20],
    radius: 3,
    to: { constructPoint: { node: 1, point: 0 } },
  }); // 4
  // Hole referencing suppressed planeRef ONLY -> must also pass unmodified base block through cleanly
  supDoc = withNode(supDoc, {
    kind: 'hole',
    parent: { node: 4, side: 'solid' },
    center: [10, 10],
    radius: 2,
    fromObject: { planeRef: 0 },
  }); // 5
  supDoc = withNode(supDoc, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [15, 10] }); // 6
  // Revolve referencing suppressed planeRef -> must suppress cleanly without crashing
  supDoc = withNode(supDoc, {
    kind: 'revolve',
    sketch: 6,
    axis: 'y',
    origin: [0, 0],
    to: { planeRef: 0 },
  }); // 7
  // Revolve referencing suppressed skeleton -> must suppress cleanly without crashing
  supDoc = withNode(supDoc, {
    kind: 'revolve',
    sketch: 6,
    axis: 'y',
    origin: [0, 0],
    to: { constructPoint: { node: 1, point: 0 } },
  }); // 8

  const supBodies = evalBodies(supDoc);
  assert.equal(supBodies.length, 1, 'suppressed-boundary revolves must be dropped while holes pass base block through');
  assert.ok(Math.abs(supBodies[0].volume - 32000) < 0.05, `expected unmodified block volume 32000, got ${supBodies[0].volume}`);
});
