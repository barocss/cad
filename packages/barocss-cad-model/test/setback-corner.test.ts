import test from 'node:test';
import { buildBrep, exportStep, lineCurve } from '@barocss/cad';
import { saddleBlock } from '../../barocss-cad/test/setback-fixtures.mjs';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { editFields } from '../src/app/editFields';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

const evaluate = (doc: StudioDoc) => evaluatePart(doc, 1);

function unequalCubeCornerDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  return withNode(doc, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side1|n1.top', 'n1.side2|n1.top', 'n1.side1|n1.side2'],
    radii: [
      { at: [20, 10, 20], radius: 2 },
      { at: [10, 20, 20], radius: 3 },
      { at: [20, 20, 10], radius: 4 },
    ],
  });
}

function pyramidSetbackDoc(w = 20, d = 30, h = 20): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [-w / 2, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    segments: [
      { kind: 'line', start: [-d / 2, 0] },
      { kind: 'line', start: [d / 2, 0] },
      { kind: 'line', start: [0, h] },
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: w });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [0, d / 2, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    segments: [
      { kind: 'line', start: [-w / 2, 0] },
      { kind: 'line', start: [w / 2, 0] },
      { kind: 'line', start: [0, h] },
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: d });
  doc = withNode(doc, { kind: 'intersect', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  const pre = evaluatePart(doc, 1);
  assert.ok(pre.ok);
  const slant = pre.bodies[0].mesh.edges
    .filter(e => e.a[2] > 10 || e.b[2] > 10)
    .map(e => e.names[0]);
  assert.equal(slant.length, 4);
  return withNode(doc, {
    kind: 'fillet',
    parent: { node: 4, side: 'solid' },
    edges: slant,
    radius: 1.5,
  });
}

test('evaluateDoc qualifies unequal 3-edge corner with filletFit, inspector editFields, and Save/Open round-trip', async () => {
  const doc = unequalCubeCornerDoc();
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  const body = res.bodies[0];
  assert.equal(body.topology?.kind, 'solid');
  assert.equal(body.topology?.boundaryEdges, 0);
  assert.ok(body.filletFit);
  assert.equal(body.filletFit.cornerCount, 1);
  assert.deepEqual(body.filletFit.poleGrid, [16, 16]);
  assert.equal(body.filletFit.angularBoundDeg, 2.0);
  assert.ok(body.filletFit.maxNormalDevDeg < 1.0);
  assert.ok(body.notes?.some(n => /Setback corners/.test(n.text)));

  // Per-edge editFields expose all 3 radii and editing updates evaluation cleanly
  const fields = editFields(doc.nodes, 2, undefined, undefined, { doc } as never);
  const rKeys = fields.filter(f => /^r\d+$/.test(f.key)).map(f => f.key);
  assert.deepEqual(rKeys, ['r0', 'r1', 'r2']);
  const r1Field = fields.find(f => f.key === 'r1')!;
  const updatedNodes = (r1Field as unknown as { set: (ns: readonly ModelNode[], v: number) => readonly ModelNode[] }).set(doc.nodes, 3.5);
  const updatedDoc: StudioDoc = { ...doc, nodes: updatedNodes as ModelNode[] };
  const updatedRes = evaluateDoc(updatedDoc, 1);
  assert.ok(updatedRes.ok);
  assert.ok((updatedRes.bodies[0].volume ?? 0) < (body.volume ?? Infinity));

  // Save/Open round-trip preserves radii & exact geometry metrics
  const bytes = encodeStudioFile(updatedDoc, { cachedBodies: updatedRes.bodies });
  const reopened = await readStudioFile(bytes);
  if ('error' in reopened) throw new Error(reopened.error);
  const res2 = evaluateDoc(reopened.doc, 1);
  assert.ok(res2.ok);
  assert.equal(res2.bodies[0].topology?.kind, 'solid');
  assert.ok(Math.abs((res2.bodies[0].volume ?? 0) - (updatedRes.bodies[0].volume ?? 0)) < 1e-9);
  assert.ok(res2.bodies[0].filletFit);
});

test('shuffled setback stations edit the radius at the displayed coordinates', () => {
  const doc = unequalCubeCornerDoc(), node = doc.nodes[2];
  assert.ok(node.kind === 'fillet' && node.radii);
  const [x, y, z] = node.radii;
  const shuffled = { ...doc, nodes: [...doc.nodes.slice(0, 2), { ...node, radii: [z, x, y] }] };
  const fields = editFields(shuffled.nodes, 2);
  const field = fields.find(candidate => candidate.label === 'Radius at (20, 20, 10)');
  assert.ok(field?.kind === 'number', fields.map(candidate => candidate.label).join(', '));
  assert.equal(field.get(shuffled.nodes), 4);
  const nodes = field.set(shuffled.nodes, 3.5), edited = nodes[2];
  assert.ok(edited.kind === 'fillet');
  assert.deepEqual(edited.radii, [{ ...z, radius: 3.5 }, x, y]);
  const ordered = { ...doc, nodes: [...doc.nodes.slice(0, 2), { ...node, radii: [x, y, { ...z, radius: 3.5 }] }] };
  assert.deepEqual(partSnapshot({ ...doc, nodes }).outputs[0].brep, partSnapshot(ordered).outputs[0].brep);
});

test('four absolute stations on three selected edges retain the schedule endpoint fields', () => {
  const doc = unequalCubeCornerDoc(), node = doc.nodes[2];
  assert.ok(node.kind === 'fillet' && node.radii);
  const radii = [...node.radii, { at: [20, 20, 15] as [number, number, number], radius: 1.5 }];
  const nodes = [...doc.nodes.slice(0, 2), { ...node, radius: 2, radii }];
  const fields = editFields(nodes, 2);
  const start = fields.find(field => field.label === 'Start radius');
  const end = fields.find(field => field.label === 'End radius');
  assert.ok(start?.kind === 'number' && end?.kind === 'number', fields.map(field => field.label).join(', '));
  const updated = end.set(start.set(nodes, 2.5), 1.75)[2];
  assert.ok(updated.kind === 'fillet');
  assert.equal(updated.radius, 2.5);
  assert.deepEqual(updated.radii, [{ ...radii[0], radius: 2.5 }, radii[1], radii[2], { ...radii[3], radius: 1.75 }]);
});

test('evaluateDoc qualifies 4-edge pyramid apex setback corner and preserves it across Save/Open', async () => {
  const pyrDoc = pyramidSetbackDoc();
  const res = evaluateDoc(pyrDoc, 1);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  const body = res.bodies[0];
  assert.equal(body.topology?.kind, 'solid');
  assert.ok(body.filletFit);
  assert.equal(body.filletFit.cornerCount, 1);
  assert.ok(body.filletFit.maxNormalDevDeg <= 2.0);

  const bytes = encodeStudioFile(pyrDoc, { cachedBodies: res.bodies });
  const reopened = await readStudioFile(bytes);
  if ('error' in reopened) throw new Error(reopened.error);
  const res2 = evaluateDoc(reopened.doc, 1);
  assert.ok(res2.ok);
  assert.equal(res2.bodies[0].topology?.kind, 'solid');

});

test('a saddle with alternating ridge and valley edges returns the mixed-corner diagnostic', () => {
  const saddle = saddleBlock({ buildBrep, lineCurve }, 'saddle', 20, 10, 2);
  const mixed = withNode(emptyDoc(), { kind: 'import', name: 'saddle', step: exportStep(saddle) });
  const pre = evaluate(mixed);
  assert.ok(pre.ok);
  const edges = pre.bodies[0].mesh.edges
    .filter(e => [e.a, e.b].some(p => Math.hypot(p[0], p[1], p[2] - 10) < 1e-6))
    .map(e => e.names[0]);
  assert.equal(edges.length, 4);
  const result = evaluateDoc(withNode(mixed, { kind: 'fillet', parent: { node: 0, side: 'solid' }, edges, radius: 1 }), 1);
  assert.ok(!result.ok);
  assert.equal(result.error.diagnostic?.diagnosticCode, 'VERTEX_BLEND_UNSUPPORTED');
});
