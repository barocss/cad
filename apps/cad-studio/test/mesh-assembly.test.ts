import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode, type PartInstance } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { meshAssemblyBatches, meshAssemblyPlan } from '../src/viewport/meshAssembly';

const part = withNode(emptyDoc(), { kind: 'mesh', name: 'Tetrahedron', unit: 'mm', representation: 'facets',
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] });
const rack: PartInstance = { id: 'rack', name: 'Rack', position: [5, 10, 0], rotation: [0, 0, 90],
  doc: { ...emptyDoc(), instances: Array.from({ length: 300 }, (_, i) => ({
    id: 'p' + i, name: 'Repeated mesh', doc: part, position: [i + 1, 0, 0], rotation: [0, 0, 0],
  })) } };

test('oversized native rack draws a definition under each original occurrence path and composed pose', () => {
  const doc = { ...emptyDoc(), instances: [rack] };
  const result = evaluateDoc(part, 1);
  assert.ok(result.ok);
  const leaf = rack.doc.instances![0], key = result.bodies[0].key;
  const edited = { ...rack, doc: { ...rack.doc, instances: [{ ...leaf, looks: { [key]: { color: '#ff0000' } } }, ...rack.doc.instances!.slice(1)] } };
  const plan = meshAssemblyPlan({ ...doc, instances: [edited] });
  assert.ok(plan);
  assert.equal(plan.parts.size, 1);
  const batches = meshAssemblyBatches(result.bodies, plan.parts.get(part)!);
  assert.equal(batches.length, 1);
  const [batch] = batches;
  assert.equal(batch.paths.length, 300);
  assert.deepEqual(batch.paths.slice(0, 2), ['rack/p0', 'rack/p1']);
  assert.deepEqual(batch.transforms.slice(12, 15), [5, 11, 0]);
  assert.deepEqual(batch.transforms.slice(28, 31), [5, 12, 0]);
  assert.deepEqual(batch.colors.slice(0, 3), [1, 0, 0]);
  assert.notDeepEqual(batch.colors.slice(3, 6), [1, 0, 0]);
  assert.equal(meshAssemblyPlan({ ...doc, instances: [{ ...rack, doc: { ...rack.doc, instances: [leaf] } }] }), null);
  assert.equal(meshAssemblyPlan({ ...doc, instances: [{ ...rack, rigidity: 'flexible' }] }), null);
});
