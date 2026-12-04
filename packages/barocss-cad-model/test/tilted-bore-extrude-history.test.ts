import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, faceGeometry, massPropertiesOf } from '@barocss/cad';
import { editFields } from '../src/app/editFields';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { toPartDocument } from '../src/engine/part';

const origin = [7, -8, 11] as const;
const normal = [0, -0.6, 0.8] as const;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, `${a} vs ${b}`);
const station = (p: readonly number[]) => p.reduce((sum, v, i) => sum + (v - origin[i]) * normal[i], 0);

function make(tilted = true) {
  const first = withNode(emptyDoc(), {
    kind: 'sketch', profile: 'circle', center: [3, -2], radius: 10,
    holes: [[{ kind: 'arc', start: [7, 1], center: [5, 1], direction: 'cw' }]],
    ...(tilted ? { plane: { origin: [...origin], normal: [...normal], xAxis: [1, 0, 0] } } : {}),
  });
  return withNode(first, { kind: 'extrude', sketch: 0, from: 4, height: 7 });
}

function field(doc: StudioDoc, key: string) {
  const d = editFields(doc.nodes, 1, doc.parameters, undefined, { doc }).find(f => f.key === key);
  assert.ok(d?.kind === 'number');
  return d;
}
const edit = (doc: StudioDoc, key: string, value: number): StudioDoc => ({ ...doc, nodes: field(doc, key).set(doc.nodes, value) });

function measure(doc: StudioDoc, start: number, height: number) {
  const outputs = evaluateCadPart(toPartDocument(doc)).outputs;
  assert.equal(outputs.length, 1);
  const [body] = outputs;
  assert.equal(body.id, 'n1');
  assert.equal(checkBrep(body.brep, { strict: true }).valid, true);
  assert.deepEqual(body.brep.bodies.map(b => b.kind), ['solid']);
  const geometry = body.brep.faces.map(f => [f, faceGeometry(f)] as const);
  const capPositions = geometry.flatMap(([f, g]) => {
    if (g.kind !== 'plane') return [];
    assert.equal(f.loops.length, 2, 'one outer rim and one through-bore loop on both caps');
    near(Math.abs(g.n.reduce((sum, v, i) => sum + v * normal[i], 0)), 1);
    return [station(g.o)];
  }).sort((a, b) => a - b);
  assert.equal(capPositions.length, 2);
  near(capPositions[0], Math.min(start, start + height));
  near(capPositions[1], Math.max(start, start + height));
  const cylinders = geometry.flatMap(([, g]) => g.kind === 'cylinder' ? [g] : []);
  assert.equal(cylinders.length, 4, 'two analytic halves for each of the two walls');
  assert.deepEqual(cylinders.map(g => Math.round(g.r)).sort((a, b) => a - b), [2, 2, 10, 10]);
  for (const g of cylinders) {
    const isBore = g.r < 5;
    near(g.r, isBore ? 2 : 10);
    near(g.c[0] - origin[0], isBore ? 5 : 3);
    near((g.c[1] - origin[1]) * 0.8 + (g.c[2] - origin[2]) * 0.6, isBore ? 1 : -2);
    near(Math.abs(g.a.reduce((sum, v, i) => sum + v * normal[i], 0)), 1);
  }
  const mass = massPropertiesOf(body);
  near(mass.volume, Math.PI * (100 - 4) * Math.abs(height));
  near(station(mass.centroid), start + height / 2);
}

test('tilted eccentric bore preserves signed native cap stations and radius through History and cold Open', async () => {
  const original = make();
  const snapshot = structuredClone(original);
  measure(original, 4, 7);
  assert.throws(() => measure(edit(original, 'h', 0), 4, 0), /extrud|height|distance/i);
  const moved = edit(original, 'from', 2);
  const signed = edit(moved, 'h', -5);
  measure(signed, 2, -5);
  assert.deepEqual(signed.nodes[0], original.nodes[0]);
  assert.deepEqual(signed.outputs, original.outputs);
  assert.deepEqual(original, snapshot);
  const opened = await readStudioFile(encodeStudioFile(signed));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, signed);
  const reedited = edit(opened.doc, 'h', -9);
  measure(reedited, 2, -9);
  assert.deepEqual(reedited.outputs, original.outputs);
});

test('Start offset is named for a tilted profile but the legacy XY label stays available', () => {
  assert.equal(field(make(), 'from').label, 'Start offset');
  assert.equal(field(make(false), 'from').label, 'Start Z');
});
