import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode, type CurveBodyPatternNode, type StudioDoc } from '../src/engine/doc';
import { curvesSource } from '../src/engine/curveSource';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { WireReceiver, WireSender } from '../src/engine/wireDoc';

function seedBoxDoc(w = 6, d = 2, h = 2): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: h });
  return doc;
}

const S_CURVE_POINTS: [number, number, number][] = [
  [0, 0, 0],
  [35, 45, 0],
  [65, -45, 0],
  [100, 0, 0],
];

function docWithDirectSCurve(): StudioDoc {
  const base = seedBoxDoc(8, 2.5, 2.5);
  const src = curvesSource('s_curve', [{
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    points: S_CURVE_POINTS,
    weights: [1, 1, 1, 1],
  }]);
  return {
    ...base,
    direct: {
      sources: { src_s: src },
      objects: [{ id: 'obj_s', name: 'S-Curve', source: 'src_s', geometry: 'c1' }],
    },
  };
}

test('curve-body-pattern: direct S-curve follow-tangent vs keep-orientation, .bcad round-trip, and wire transfer', () => {
  const base = docWithDirectSCurve();
  const followDoc = withNode(base, {
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { objectId: 'obj_s' },
    spacingMode: 'count',
    count: 7,
    orientation: 'follow-tangent',
    bankDeg: 20,
    result: 'separate',
  });

  // Evaluate directly
  const ev = evaluateDoc(followDoc, 1);
  assert.equal(ev.ok, true);
  assert.equal(ev.bodies.length, 7);
  assert.deepEqual(ev.bodies.map(b => b.key), ['b2_part0', 'b2_part1', 'b2_part2', 'b2_part3', 'b2_part4', 'b2_part5', 'b2_part6']);
  for (const body of ev.bodies) {
    assert.ok(Math.abs((body.volume ?? 0) - 50) < 1e-4);
  }

  // .bcad JSON save / open round-trip
  const saved = JSON.stringify(followDoc);
  const opened = readStudioDoc(saved);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : 'expected doc');
  assert.deepEqual(opened.doc.nodes[2], followDoc.nodes[2]);
  const evOpened = evaluateDoc(opened.doc, 2);
  assert.equal(evOpened.ok, true);
  assert.equal(evOpened.bodies.length, 7);

  // WireSender / WireReceiver preserves doc.direct for objectId guide curve
  const sender = new WireSender();
  const receiver = new WireReceiver();
  const unpacked = receiver.unpack(sender.pack(followDoc));
  assert.ok(unpacked.direct?.objects.some(o => o.id === 'obj_s'));
  const evWire = evaluateDoc(unpacked, 3);
  assert.equal(evWire.ok, true);
  assert.equal(evWire.bodies.length, 7);
  sender.dispose();
});

test('curve-body-pattern: sketch circle, 3D skeleton, and B-rep edge with surface-normal orientation', () => {
  // 1) Sketch circle guide with spacingMode = 'ratios' and result = 'one'
  let sketchDoc = seedBoxDoc(4, 2, 2);
  sketchDoc = withNode(sketchDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25 });
  sketchDoc = withNode(sketchDoc, {
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { sketch: 2 },
    spacingMode: 'ratios',
    ratios: [0, 0.25, 0.5, 0.75],
    orientation: 'follow-tangent',
    result: 'one',
  });
  const evSketch = evaluateDoc(sketchDoc, 1);
  assert.equal(evSketch.ok, true);
  assert.equal(evSketch.bodies.length, 1);
  assert.equal(evSketch.bodies[0].pieces, 4);
  assert.ok(Math.abs((evSketch.bodies[0].volume ?? 0) - 4 * 16) < 1e-4);

  // 2) 3D Skeleton polyline guide with spacingMode = 'spacing' and offsets
  let skelDoc = seedBoxDoc(4, 2, 2);
  skelDoc = withNode(skelDoc, {
    kind: 'skeleton',
    name: 'Rail 3D',
    points: [[0, 0, 0], [30, 0, 10], [60, 20, 25]],
    segments: [[0, 1], [1, 2]],
  });
  skelDoc = withNode(skelDoc, {
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { skeleton: 2 },
    spacingMode: 'spacing',
    spacing: 15,
    startOffset: 5,
    endOffset: 5,
    orientation: 'follow-tangent',
    result: 'separate',
  });
  const evSkel = evaluateDoc(skelDoc, 2);
  assert.equal(evSkel.ok, true);
  assert.ok(evSkel.bodies.length >= 4);
  const openedSkel = readStudioDoc(JSON.stringify(skelDoc));
  assert.ok('doc' in openedSkel);

  // 3) B-rep edge guide with surface-normal orientation
  let edgeDoc = emptyDoc();
  edgeDoc = withNode(edgeDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  edgeDoc = withNode(edgeDoc, { kind: 'extrude', sketch: 0, height: 10 }); // plate = node 1
  edgeDoc = withNode(edgeDoc, { kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2] });
  edgeDoc = withNode(edgeDoc, { kind: 'extrude', sketch: 2, height: 4 }); // clip = node 3
  const baseEv = evaluateDoc(edgeDoc, 3);
  assert.equal(baseEv.ok, true);
  const plateBody = baseEv.bodies.find(b => b.ref?.node === 1)!;
  const topEdge = plateBody.mesh.edges.find(e => e.a[2] > 9.5 && e.b[2] > 9.5 && Math.abs(e.b[0] - e.a[0]) > 50)!;
  assert.ok(topEdge?.names[0]);
  edgeDoc = withNode(edgeDoc, {
    kind: 'curve-body-pattern',
    parent: { node: 3, side: 'solid' },
    path: { body: { node: 1, side: 'solid' }, edges: [topEdge.names[0]], face: 'n1.top' },
    spacingMode: 'count',
    count: 5,
    startOffset: 5,
    endOffset: 5,
    orientation: 'surface-normal',
    bankDeg: 15,
    result: 'separate',
  });
  const evEdge = evaluateDoc(edgeDoc, 4);
  assert.equal(evEdge.ok, true);
  // 1 unconsumed plate + 5 patterned clip copies = 6 bodies.
  assert.equal(evEdge.bodies.length, 6);
});

test('curve-body-pattern Studio command: availability, fields, onPick edge, build, and History editFields', () => {
  const cmd = commands.find(c => c.id === 'curve-body-pattern');
  assert.ok(cmd, 'curve-body-pattern must be registered in commands');
  assert.equal(cmd.group, 'pattern');

  const base = docWithDirectSCurve();
  const ev = evaluateDoc(base, 1);
  assert.equal(ev.ok, true);

  const emptyCtx: Ctx = { doc: base, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
  assert.equal(cmd.available(emptyCtx).ok, false);

  const ctx: Ctx = { doc: base, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [0] }, direct: ['obj_s'] };
  assert.equal(cmd.available(ctx).ok, true);
  const defs = cmd.defaults!(ctx);
  assert.equal(defs.guide, 'direct:obj_s');
  assert.equal(defs.spacingMode, 'count');
  assert.equal(defs.orientation, 'follow-tangent');

  const built = cmd.build!(ctx, { ...defs, count: 6, orientation: 'follow-tangent', bankDeg: 10, result: 'separate' });
  const node = built.nodes[2] as CurveBodyPatternNode;
  assert.equal(node.kind, 'curve-body-pattern');
  assert.equal(node.count, 6);
  assert.equal(node.bankDeg, 10);
  assert.equal(node.result, 'separate');

  const fields = editFields(built.nodes, 2, built.parameters);
  const countField = fields.find(f => f.key === 'count');
  assert.ok(countField && countField.kind === 'number');
  const updatedNodes = countField.set(built.nodes, 9);
  assert.equal((updatedNodes[2] as CurveBodyPatternNode).count, 9);
  const evUpdated = evaluateDoc({ ...built, nodes: updatedNodes }, 2);
  assert.equal(evUpdated.ok, true);
  assert.equal(evUpdated.bodies.length, 9);
});

test('curve-body-pattern refuses invalid fields on readStudioDoc', () => {
  const base = docWithDirectSCurve();
  const valid = withNode(base, {
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { objectId: 'obj_s' },
    spacingMode: 'count',
    count: 4,
    orientation: 'follow-tangent',
  });
  for (const patch of [
    { spacingMode: 'bogus' },
    { count: 0 },
    { orientation: 'frenet-flip' },
    { spacingMode: 'ratios', ratios: [-0.1, 0.5] },
    { startOffset: -5 },
    { result: 'invalid' },
  ]) {
    const bad = { ...valid, nodes: [...valid.nodes.slice(0, 2), { ...valid.nodes[2], ...patch }] };
    const opened = readStudioDoc(JSON.stringify(bad));
    assert.ok('error' in opened, `expected error for patch ${JSON.stringify(patch)}`);
  }
});

test('sketchNodeToCurvePaths preserves open arc and open polygon endpoints when closed === false', async () => {
  const { sketchNodeToCurvePaths } = await import('../src/engine/curveBodyPattern');
  // Single open 90° arc (R = 12.4 mm)
  const R = 12.4;
  const openArc = {
    kind: 'sketch' as const,
    profile: 'loop' as const,
    closed: false as const,
    segments: [{
      kind: 'arc' as const,
      start: [R, 0] as [number, number],
      end: [0, R] as [number, number],
      center: [0, 0] as [number, number],
      direction: 'ccw' as const,
    }],
    end: [0, R] as [number, number],
  };
  const res = sketchNodeToCurvePaths(openArc, {});
  assert.equal(res.curves.length, 1);
  const cps = res.curves[0].controlPoints;
  assert.ok(Math.hypot(cps[0][0] - R, cps[0][1]) < 1e-6, 'open arc start preserved');
  assert.ok(Math.hypot(cps[cps.length - 1][0], cps[cps.length - 1][1] - R) < 1e-6, 'open arc end preserved (not closed to 360°)');
  assert.ok(Math.hypot(cps[0][0] - cps[cps.length - 1][0], cps[0][1] - cps[cps.length - 1][1]) > 10);

  // Open polygon polyline
  const openPoly = {
    kind: 'sketch' as const,
    profile: 'polygon' as const,
    closed: false as const,
    points: [[0, 0], [20, 0], [20, 15]] as [number, number][],
  };
  const polyRes = sketchNodeToCurvePaths(openPoly, {});
  assert.equal(polyRes.curves.length, 1);
  assert.equal(polyRes.curves[0].controlPoints.length, 3);
  assert.deepEqual(polyRes.curves[0].controlPoints[2], [20, 15, 0]);
});
