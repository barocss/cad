import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { dispatchTool } from '../src/chat/tools';
import { revisionOf } from '../src/util/revision';
import { featureId } from '../src/engine/ids';

function assertValidSingleVolume(doc: StudioDoc, expectedVol: number, tol = 1e-1) {
  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true, ev.ok ? '' : ev.error.detail);
  assert.equal(ev.bodies.length, 1);
  assert.ok(Math.abs(ev.bodies[0].volume! - expectedVol) <= tol, `volume ${ev.bodies[0].volume} vs ${expectedVol}`);
  const breps = partBreps(doc);
  assert.equal(breps.length, 1);
  const rep = checkBrep(breps[0].brep, { strict: true });
  assert.equal(rep.valid, true, rep.issues.join('; '));
  return ev;
}

test('3D boss-face picking resolves earlier Union boss across downstream Hole and Fillet for Linear, Rectangular, and Circular Feature Patterns', async () => {
  // n0: base sketch, n1: base plate (90x60x10), n2: boss sketch, n3: boss extrude (8x8x6 on top), n4: union, n5: hole
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [18, 18] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 6, from: 10 });
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  doc = withNode(doc, { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [76, 48], radius: 4 });

  const baseEv = evaluateDoc(doc, 1);
  assert.equal(baseEv.ok, true);
  const bossToolId = featureId(doc.nodes, 3);
  const bossTopFaceIdx = baseEv.bodies[0].mesh.faces.findIndex(f => f.name.startsWith(`${bossToolId}.`));
  assert.ok(bossTopFaceIdx >= 0, 'boss tool face should remain traceable on post-hole solid');

  // Selecting the 3D face of the earlier raised boss (`n3.top`) while leaf is `n5` (hole) must resolve source = `{ node: 4, side: 'solid' }`
  const facePickCtx: Ctx = {
    doc,
    bodies: baseEv.bodies,
    selection: { faces: [{ body: 0, face: bossTopFaceIdx }], edges: [], bodies: [] },
  };

  const linCmd = commandById('linear-feature-pattern')!;
  const rectCmd = commandById('rectangular-feature-pattern')!;
  const circCmd = commandById('circular-feature-pattern')!;

  assert.deepEqual(linCmd.available(facePickCtx), { ok: true });
  assert.deepEqual(rectCmd.available(facePickCtx), { ok: true });
  assert.deepEqual(circCmd.available(facePickCtx), { ok: true });

  const plateMinusHole = 90 * 60 * 10 - Math.PI * 16 * 10;
  const bossVol = 8 * 8 * 6;

  // 1. Linear feature pattern via 3D boss-face pick
  const linDoc = linCmd.build!(facePickCtx, { axis: 'x', spacing: 18, count: 3 });
  const linNode = linDoc.nodes.at(-1)!;
  assert.equal(linNode.kind, 'linear-feature-pattern');
  assert.deepEqual(linNode.source, { node: 4, side: 'solid' });
  assertValidSingleVolume(linDoc, plateMinusHole + 3 * bossVol);
  const reopenedLin = readStudioDoc(JSON.stringify(linDoc));
  assert.ok('doc' in reopenedLin, JSON.stringify(reopenedLin));

  // 2. Rectangular feature pattern via 3D boss-face pick
  const rectDoc = rectCmd.build!(facePickCtx, { axis: 'x', spacing: 18, count: 3, axis2: 'y', spacing2: 18, count2: 2 });
  const rectNode = rectDoc.nodes.at(-1)!;
  assert.equal(rectNode.kind, 'rectangular-feature-pattern');
  assert.deepEqual(rectNode.source, { node: 4, side: 'solid' });
  assertValidSingleVolume(rectDoc, plateMinusHole + 6 * bossVol);
  const reopenedRect = readStudioDoc(JSON.stringify(rectDoc));
  assert.ok('doc' in reopenedRect, JSON.stringify(reopenedRect));

  // 3. Circular feature pattern on flange with earlier cylindrical boss + downstream center hole via Agent explicit source
  let flange = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 40 });
  flange = withNode(flange, { kind: 'extrude', sketch: 0, height: 10 });
  flange = withNode(flange, { kind: 'sketch', profile: 'circle', center: [26, 0], radius: 4 });
  flange = withNode(flange, { kind: 'extrude', sketch: 2, height: 7, from: 10 });
  flange = withNode(flange, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  flange = withNode(flange, { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [0, 0], radius: 8 });
  const flangeEv = evaluateDoc(flange, 1);
  assert.equal(flangeEv.ok, true);

  const agentRes = await dispatchTool(
    { doc: flange, bodies: flangeEv.bodies },
    'features',
    {
      action: 'command',
      command: 'circular-feature-pattern',
      bodies: [flangeEv.bodies[0].key],
      expectedRevision: revisionOf(flange),
      values: { source: featureId(flange.nodes, 4), axis: 'z', count: 5, span: 360, px: 0, py: 0, pz: 0 },
    },
    async candidate => evaluateDoc(candidate, 1),
  );
  assert.equal(agentRes.isError, false, agentRes.content);
  const expectedFlangeVol = Math.PI * 1600 * 10 - Math.PI * 64 * 10 + 5 * (Math.PI * 16 * 7);
  assertValidSingleVolume(agentRes.state.doc, expectedFlangeVol);
});

test('earlier hole before a downstream Union boss remains reachable as a feature-pattern source', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [12, 20], radius: 3 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [62, 14], max: [72, 26] });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 6, from: 10 });
  doc = withNode(doc, { kind: 'union', left: { node: 2, side: 'solid' }, right: { node: 4, side: 'solid' } });

  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true);
  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
    rectangularCutSource: { node: 2, side: 'solid' },
  };
  const linCmd = commandById('linear-feature-pattern')!;
  assert.deepEqual(linCmd.available(ctx), { ok: true });
  const built = linCmd.build!(ctx, { axis: 'x', spacing: 14, count: 3 });
  assertValidSingleVolume(built, 80 * 40 * 10 + 10 * 12 * 6 - 3 * (Math.PI * 9 * 10));
});
