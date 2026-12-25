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

test('Solid -> Modify -> Split Line axial plane intersection on cylinder + Offset Face on 1/4 cylindrical sub-face (#5455)', () => {
  const cylCmd = commands.find(c => c.id === 'cylinder')!;
  const splitCmd = commands.find(c => c.id === 'split-line')!;
  const offsetCmd = commands.find(c => c.id === 'offset-face')!;
  assert.ok(cylCmd && splitCmd && offsetCmd);

  const R = 22, H = 40;
  const ctx0: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const cylDoc = cylCmd.build(ctx0, { ...cylCmd.defaults(ctx0), r: R, h: H });
  const cylEv = evaluateDoc(cylDoc, 0);
  assert.equal(cylEv.ok, true, cylEv.ok ? '' : cylEv.error.message);
  const cylBody = cylEv.bodies[0];
  const baseVol = cylBody.volume ?? 0;
  const sideIdx = cylBody.mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  assert.ok(sideIdx >= 0);

  // 1. Axial plane intersection split-line (X = 0) on Ø44x40 cylinder
  const splitCtx: Ctx = {
    doc: cylDoc,
    bodies: cylEv.bodies,
    selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] },
  };
  const axialDoc = splitCmd.build(splitCtx, { mode: 'intersection', planeAxis: 'x', planeOffset: 0 });
  const axialEv = evaluateDoc(axialDoc, 1);
  assert.equal(axialEv.ok, true, axialEv.ok ? '' : `${axialEv.error.summary}: ${axialEv.error.detail}`);
  const axialBody = axialEv.bodies[0];
  const quarterIndices = axialBody.mesh.faces
    .map((f, i) => (f.exact?.kind === 'cylinder' ? i : -1))
    .filter(i => i >= 0);
  assert.equal(quarterIndices.length, 4, 'axial X=0 split must produce 4 quarter-cylinder faces');
  assert.ok(Math.abs((axialBody.volume ?? 0) - baseVol) < 0.05);

  // 2. Offset Face (+2 mm outward pad & -1 mm inward relief) on a 1/4 cylindrical sub-face
  const offCtx: Ctx = {
    doc: axialDoc,
    bodies: axialEv.bodies,
    selection: { faces: [{ body: 0, face: quarterIndices[0] }], edges: [], bodies: [] },
  };
  const avail = offsetCmd.available(offCtx);
  assert.equal(avail.ok, true, avail.ok ? '' : avail.reason);
  const handles = offsetCmd.handles?.(offCtx, offsetCmd.defaults(offCtx)) ?? [];
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'd');

  for (const dr of [2, -1]) {
    const offDoc = offsetCmd.build(offCtx, { d: dr });
    const offEv = evaluateDoc(offDoc, 2);
    assert.equal(offEv.ok, true, offEv.ok ? '' : `${offEv.error.summary}: ${offEv.error.detail}`);
    const expectedDelta = (Math.PI / 4) * ((R + dr) * (R + dr) - R * R) * H;
    const actualDelta = (offEv.bodies[0].volume ?? 0) - baseVol;
    assert.ok(
      Math.abs(actualDelta - expectedDelta) < 0.1,
      `Studio offset-face ${dr} mm on 1/4 cylinder: volume delta ${actualDelta.toFixed(4)} vs ${expectedDelta.toFixed(4)}`,
    );
  }

  // 3. Silhouette parting line -> Offset Face (+2 mm) on a 1/4 cylindrical sub-face
  const silDoc = splitCmd.build(splitCtx, { mode: 'silhouette', pullAxis: 'x' });
  const silEv = evaluateDoc(silDoc, 3);
  assert.equal(silEv.ok, true, silEv.ok ? '' : `${silEv.error.summary}: ${silEv.error.detail}`);
  const silQuarterIdx = silEv.bodies[0].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  assert.ok(silQuarterIdx >= 0);
  const silOffCtx: Ctx = {
    doc: silDoc,
    bodies: silEv.bodies,
    selection: { faces: [{ body: 0, face: silQuarterIdx }], edges: [], bodies: [] },
  };
  assert.equal(offsetCmd.available(silOffCtx).ok, true);
  const silOffDoc = offsetCmd.build(silOffCtx, { d: 2 });
  const silOffEv = evaluateDoc(silOffDoc, 4);
  assert.equal(silOffEv.ok, true, silOffEv.ok ? '' : `${silOffEv.error.summary}: ${silOffEv.error.detail}`);
  const expectedSilDelta = (Math.PI / 4) * ((R + 2) * (R + 2) - R * R) * H;
  assert.ok(Math.abs(((silOffEv.bodies[0].volume ?? 0) - baseVol) - expectedSilDelta) < 0.1);
});
