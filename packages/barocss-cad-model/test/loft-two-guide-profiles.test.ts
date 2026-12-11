import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, brepMassProperties } from '@barocss/cad';
import { part, sketch, BarocssError, type StudioPart } from '../src/api';
import { emptyDoc, withNode, type DocPlane, type ModelNode, type SketchNode, type StudioDoc } from '../src/engine/doc';
import { emptyDirect, importSource } from '../src/engine/direct';
import { loadDirect } from '../src/engine/directModule';
import { loftCommand } from '../src/app/profileCommands';
import { editFields } from '../src/app/editFields';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { friendly } from '../src/engine/errors';
import type { Ctx } from '../src/app/commands';

type Point = [number, number, number];
type QuadraticControls = [Point, Point, Point];

const close = (actual: number, expected: number, tol = 1e-6) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} != ${expected}`);
const vecClose = (actual: readonly number[], expected: readonly number[], tol = 1e-6) => {
  assert.equal(actual.length, expected.length);
  expected.forEach((value, i) => close(actual[i], value, tol));
};

const hexagonPoints = (s: number, x0 = 0, y0 = 0): [number, number][] => {
  const h = s * Math.sqrt(3) / 2;
  return [[x0, y0], [x0 + s, y0], [x0 + 1.5 * s, y0 + h], [x0 + s, y0 + 2 * h], [x0, y0 + 2 * h], [x0 - 0.5 * s, y0 + h]];
};
const stadiumSegments = (w: number, x0 = 0, y0 = 0) => {
  const r = w / 2;
  return [
    { kind: 'line' as const, start: [x0, y0] as [number, number] },
    { kind: 'arc' as const, start: [x0 + w, y0] as [number, number], center: [x0 + w, y0 + r] as [number, number], direction: 'ccw' as const },
    { kind: 'line' as const, start: [x0 + w, y0 + 2 * r] as [number, number] },
    { kind: 'arc' as const, start: [x0, y0 + 2 * r] as [number, number], center: [x0, y0 + r] as [number, number], direction: 'ccw' as const },
  ];
};
const curveSource = (name: string, a: QuadraticControls, b: QuadraticControls) => `@model ${name} {
  version: 0; length-unit: mm;
  @curve #g1 { type: nurbs; degree: 2; knots: [0,0,0,1,1,1]; control-points: ${JSON.stringify(a)}; weights: [1,1,1]; }
  @curve #g2 { type: nurbs; degree: 2; knots: [0,0,0,1,1,1]; control-points: ${JSON.stringify(b)}; weights: [1,1,1]; }
}`;

before(async () => { await loadDirect(); });

async function verifyNativeReopen(made: StudioPart, expectedVolume: number, expectedFaces: number, expectedEdges: number, expectedCoedges: number) {
  const doc = made.doc, beforeDoc = structuredClone(doc);
  const eval1 = evaluateDoc(doc, 1);
  assert.ok(eval1.ok, eval1.ok ? '' : eval1.error.detail);
  assert.equal(eval1.bodies.length, 1);
  close(eval1.bodies[0].volume!, expectedVolume);
  const [{ brep }] = partBreps(doc);
  const check = checkBrep(brep, { strict: true, pcurveSamples: 13 });
  assert.ok(check.valid, check.issues.join('\n'));
  assert.equal(check.counts.faces, expectedFaces);
  assert.equal(check.counts.edges, expectedEdges);
  assert.equal(check.counts.coedges, expectedCoedges);
  assert.equal(check.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve !== null));
  close(brepMassProperties(brep, 1).volume, expectedVolume);

  const reopened = await readStudioFile(encodeStudioFile(doc));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, doc);
  const eval2 = evaluateDoc(reopened.doc, 2);
  assert.ok(eval2.ok, eval2.ok ? '' : eval2.error.detail);
  close(eval2.bodies[0].volume!, expectedVolume);
  assert.deepEqual(made.doc, beforeDoc);
}

test('public API: two-guide circular, hexagon, and stadium Lofts survive strict native check and Save/Open', async () => {
  // 2-section circular two-guide loft
  const circ = sketch().circle({ r: 5 });
  const circGuides: [ { kind: 'quadratic-bezier'; controlPoints: QuadraticControls }, { kind: 'quadratic-bezier'; controlPoints: QuadraticControls } ] = [
    { kind: 'quadratic-bezier', controlPoints: [[-5, 0, 0], [-7, 0, 6], [-5, 0, 12]] },
    { kind: 'quadratic-bezier', controlPoints: [[5, 0, 0], [11, 0, 6], [5, 0, 12]] },
  ];
  const madeCirc = part('two-guide circle').loft([{ sketch: circ, z: 0 }, { sketch: circ, z: 12 }], { guides: circGuides });
  await verifyNativeReopen(madeCirc, (2428 / 5) * Math.PI, 6, 12, 24);
  vecClose(madeCirc.mass({ density: 1 }).centroid, [3062 / 4249, 0, 6]);

  // 3-section tilted+shifted circular two-guide loft
  const world = ([x, y, z]: Point): Point => [20 + x, 0.6 * y + 0.8 * z - 10, -0.8 * y + 0.6 * z + 7];
  const place = ([x, y, z]: Point): Point => world([x + 0.2 * z, y, z]);
  const frameAt = (z: number) => ({ origin: place([0, 0, z]), xAxis: [1, 0, 0] as Point, yAxis: [0, 0.6, -0.8] as Point });
  const circ3Guides = [
    { kind: 'quadratic-bezier' as const, controlPoints: ([[-5, 0, 0], [-7, 0, 10], [-5, 0, 20]] as QuadraticControls).map(place) as QuadraticControls },
    { kind: 'quadratic-bezier' as const, controlPoints: ([[5, 0, 0], [11, 0, 10], [5, 0, 20]] as QuadraticControls).map(place) as QuadraticControls },
  ] as const;
  const madeCirc3 = part('tilted 3-sec circle').loft([
    { sketch: sketch().circle({ r: 5 }), frame: frameAt(0) },
    { sketch: sketch().circle({ r: 7, x: 1, y: 0 }), frame: frameAt(10) },
    { sketch: sketch().circle({ r: 5 }), frame: frameAt(20) },
  ], { guides: circ3Guides });
  await verifyNativeReopen(madeCirc3, (2428 / 3) * Math.PI, 10, 20, 40);
  vecClose(madeCirc3.mass({ density: 1 }).centroid, place([3062 / 4249, 0, 10]));

  // 2-section regular hexagon two-guide loft
  const hex = sketch().polygon(hexagonPoints(6));
  const hexGuides = [
    { kind: 'quadratic-bezier' as const, controlPoints: [[0, 0, 0], [-1, 0, 6], [0, 0, 12]] as QuadraticControls },
    { kind: 'quadratic-bezier' as const, controlPoints: [[6, 0, 0], [9, 0, 6], [6, 0, 12]] as QuadraticControls },
  ] as const;
  const madeHex = part('two-guide hex').loft([{ sketch: hex, z: 0 }, { sketch: hex, z: 12 }], { guides: hexGuides });
  await verifyNativeReopen(madeHex, (4872 / 5) * Math.sqrt(3), 8, 18, 36);

  // 2-section mixed stadium two-guide loft (via loop SketchNode in StudioDoc + StudioPart)
  const slotDoc: StudioDoc = {
    format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 3, outputs: { b2: { node: 2, side: 'solid' } },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'loop', segments: stadiumSegments(10) },
      { id: 'n1', kind: 'sketch', profile: 'loop', segments: stadiumSegments(10) },
      {
        id: 'n2', kind: 'loft',
        sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 12 }],
        guides: [
          { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 6], [0, 0, 12]] },
          { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [13, 0, 6], [10, 0, 12]] },
        ],
      },
    ],
  };
  await verifyNativeReopen(part('two-guide stadium', slotDoc), (7728 / 5) * (1 + Math.PI / 4), 8, 18, 36);

  // Refusals preserve accepted part and caller inputs
  const acceptedBefore = madeCirc.doc;
  assert.throws(() => madeCirc.loft([
    { sketch: sketch().circle({ r: 5 }), z: 0 },
    { sketch: sketch().rectangle({ w: 10, d: 6 }), z: 12 },
  ], { guides: circGuides }), e => e instanceof BarocssError && e.code === 'GEOMETRY');
  assert.deepEqual(madeCirc.doc, acceptedBefore);
});

test('Studio Loft command and History editing own tilted 3-section circle sources and refuse off-rail edits', async () => {
  const world = ([x, y, z]: Point): Point => [20 + x, 0.6 * y + 0.8 * z - 10, -0.8 * y + 0.6 * z + 7];
  const planeAt = (z: number): DocPlane => ({ origin: world([0, 0, z]), normal: [0, 0.8, 0.6], xAxis: [1, 0, 0] });
  const g1 = ([[-5, 0, 0], [-7, 0, 10], [-5, 0, 20]] as QuadraticControls).map(world) as QuadraticControls;
  const g2 = ([[5, 0, 0], [11, 0, 10], [5, 0, 20]] as QuadraticControls).map(world) as QuadraticControls;
  let doc = emptyDoc();
  const sketches: SketchNode[] = [
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: planeAt(0) },
    { kind: 'sketch', profile: 'circle', center: [1, 0], radius: 7, plane: planeAt(10) },
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: planeAt(20) },
    // Alternate same-frame circle with wrong radius (must be offered as same-frame candidate, then refused by kernel)
    { kind: 'sketch', profile: 'circle', center: [1, 0], radius: 8, plane: planeAt(10) },
    // Alternate same-frame valid circle (same radius/center, separate source ownership)
    { kind: 'sketch', profile: 'circle', center: [1, 0], radius: 7, plane: planeAt(10) },
    // Off-station circle (must NOT be offered for Section 2 source)
    { kind: 'sketch', profile: 'circle', center: [1, 0], radius: 7, plane: planeAt(11) },
  ];
  for (const s of sketches) doc = withNode(doc, s);
  doc = { ...doc, direct: importSource(emptyDirect(), curveSource('circle_rails', g1, g2), 'circle rails') };
  const [id1, id2] = doc.direct!.objects.map(o => o.id);

  // Pick sketches out of height order: [2, 0, 1]
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [2, 0, 1] } };
  const built = loftCommand.build!(ctx, { smooth: 'no', guide: id1, guideB: id2 });
  const loftIdx = built.nodes.length - 1;
  const loftNode = built.nodes[loftIdx];
  assert.ok(loftNode.kind === 'loft');
  assert.deepEqual(loftNode.from, [0, 1, 2]);
  assert.deepEqual(built.nodes.slice(0, 6), doc.nodes);

  const evalBuilt = evaluateDoc(built, 1);
  assert.ok(evalBuilt.ok, evalBuilt.ok ? '' : evalBuilt.error.detail);
  close(evalBuilt.bodies[0].volume!, (2428 / 3) * Math.PI);

  // History edit fields expose Section 2 source + 4 guide middle controls
  const fields = editFields(built.nodes, loftIdx);
  const srcField = fields.find(f => f.key === 'loftSource1');
  assert.ok(srcField && srcField.kind === 'choice');
  assert.deepEqual(srcField.options.map(o => o.value), ['n1', 'n3', 'n4'], 'off-station n5 is excluded');

  // Off-rail middle source (n3, radius 8) is refused atomically by evaluation
  const badReplaceDoc = { ...built, nodes: srcField.set(built.nodes, 'n3') };
  const badReplaceEval = evaluateDoc(badReplaceDoc, 2);
  assert.equal(badReplaceEval.ok, false);
  if (!badReplaceEval.ok) {
    assert.match(badReplaceEval.error.detail, /middle conic antipodes/);
    assert.equal(friendly(badReplaceEval.error.detail).title, 'A guide misses the middle section');
  }

  // Valid same-frame source replacement (n4) succeeds and updates `from` while preserving sources
  const goodReplaceDoc = { ...built, nodes: srcField.set(built.nodes, 'n4') };
  const goodReplaceEval = evaluateDoc(goodReplaceDoc, 3);
  assert.ok(goodReplaceEval.ok, goodReplaceEval.ok ? '' : goodReplaceEval.error.detail);
  assert.deepEqual((goodReplaceDoc.nodes[loftIdx] as Extract<ModelNode, { kind: 'loft' }>).from, [0, 4, 2]);

  // Moving Guide 2 middle X off the middle circle is refused cleanly
  const guide2X = fields.find(f => f.key === 'loftGuideControl10');
  assert.ok(guide2X && guide2X.kind === 'number');
  const badGuideDoc = { ...built, nodes: guide2X.set(built.nodes, 12) };
  const badGuideEval = evaluateDoc(badGuideDoc, 4);
  assert.equal(badGuideEval.ok, false);
  if (!badGuideEval.ok) assert.match(badGuideEval.error.detail, /middle conic antipodes/);

  // Codec Save + Open preserves exact doc & geometry
  const opened = await readStudioFile(encodeStudioFile(goodReplaceDoc));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, goodReplaceDoc);
  const evalOpened = evaluateDoc(opened.doc, 5);
  assert.ok(evalOpened.ok);
  close(evalOpened.bodies[0].volume!, (2428 / 3) * Math.PI);
});
