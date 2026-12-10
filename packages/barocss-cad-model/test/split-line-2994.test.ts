import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app.ts';
import { emptyDoc, starterDoc, type StudioDoc } from '../src/doc.ts';
import { featureLabel } from '../src/doc/labels.ts';
import { evaluateDoc } from '../src/engine.ts';
import { readStudioDoc } from '../src/engine/migrate.ts';

test('Solid -> Modify -> Split Line splits planar face by intersection plane with drag handle, History edit & .bcad round-trip (#2994)', () => {
  const baseDoc = starterDoc();
  const baseEv = evaluateDoc(baseDoc, 0);
  assert.equal(baseEv.ok, true, baseEv.ok ? '' : baseEv.error.message);
  const baseBody = baseEv.bodies[0];
  const baseFaceCount = baseBody.mesh.faces.length;
  const baseMass = baseBody.mass ?? 0;

  const topIdx = baseBody.mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIdx >= 0, 'expected +Z top planar face on Bracket-01');

  const cmd = commands.find(c => c.id === 'split-line');
  assert.ok(cmd, 'split-line command must be registered');

  const ctx: Ctx = {
    doc: baseDoc,
    bodies: baseEv.bodies,
    selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults(ctx);
  assert.equal(defaults.mode, 'intersection');
  assert.equal(defaults.planeAxis, 'x');

  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'planeOffset');

  // Split the top face at X = 20 mm (clear of the central Ø8 hole at X = 32 mm)
  const splitDoc = cmd.build(ctx, { ...defaults, planeAxis: 'x', planeOffset: 20 });
  const slIdx = splitDoc.nodes.length - 1;
  const slNode = splitDoc.nodes[slIdx];
  assert.equal(slNode.kind, 'split-line');
  assert.match(featureLabel(slNode, slIdx, splitDoc.nodes), /Split line · X = 20 mm/);

  const splitEv = evaluateDoc(splitDoc, 1);
  assert.equal(splitEv.ok, true, splitEv.ok ? '' : splitEv.error.message);
  assert.ok(splitEv.bodies[0].mesh.faces.length > baseFaceCount, `expected face count (${splitEv.bodies[0].mesh.faces.length}) > baseline (${baseFaceCount})`);
  assert.ok(Math.abs((splitEv.bodies[0].mass ?? 0) - baseMass) < 0.05, 'split line must preserve solid mass');

  // .bcad save & reload round-trip
  const loaded = readStudioDoc(JSON.stringify(splitDoc));
  assert.ok('doc' in loaded, 'error' in loaded ? loaded.error : '');
  assert.equal(loaded.doc.nodes[slIdx]?.kind, 'split-line');

  // History edit: move split plane to X = 48 mm
  const fields = editFields(splitDoc.nodes, slIdx, splitDoc.parameters);
  const offField = fields.find(f => f.key === 'planeOffset' && f.kind === 'number');
  assert.ok(offField && offField.kind === 'number');
  const nextDoc: StudioDoc = { ...splitDoc, nodes: offField.set(splitDoc.nodes, 48) };
  assert.match(featureLabel(nextDoc.nodes[slIdx], slIdx, nextDoc.nodes), /Split line · X = 48 mm/);
  const nextEv = evaluateDoc(nextDoc, 2);
  assert.equal(nextEv.ok, true, nextEv.ok ? '' : nextEv.error.message);
  assert.ok(nextEv.bodies[0].mesh.faces.length > baseFaceCount);
});

test('Solid -> Modify -> Split Line silhouette mode divides a cylinder along mold pull direction (#2994)', () => {
  const cylCmd = commands.find(c => c.id === 'cylinder');
  assert.ok(cylCmd);
  const ctx0: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const cylDoc = cylCmd.build(ctx0, { ...cylCmd.defaults(ctx0), r: 12, h: 24 });
  const cylEv = evaluateDoc(cylDoc, 0);
  assert.equal(cylEv.ok, true, cylEv.ok ? '' : cylEv.error.message);
  const cylBody = cylEv.bodies[0];
  const baseFaceCount = cylBody.mesh.faces.length;
  const sideIdx = cylBody.mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(sideIdx >= 0, 'expected cylindrical side face');

  const cmd = commands.find(c => c.id === 'split-line')!;
  const ctx: Ctx = {
    doc: cylDoc,
    bodies: cylEv.bodies,
    selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] },
  };
  const defaults = cmd.defaults(ctx);
  assert.equal(defaults.mode, 'silhouette');

  const silDoc = cmd.build(ctx, { ...defaults, mode: 'silhouette' });
  const silEv = evaluateDoc(silDoc, 1);
  assert.equal(silEv.ok, true, silEv.ok ? '' : `${silEv.error.summary}: ${silEv.error.detail}`);
  assert.ok(silEv.bodies[0].mesh.faces.length > baseFaceCount, 'silhouette split must divide cylindrical face into halves');
});
