import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { commandById } from '../src/app/commands';
import { rectanglePart, withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';

function evalBodies(doc: ReturnType<typeof rectanglePart>) {
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, `doc failed to evaluate: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
  return ev.ok ? ev.bodies : [];
}

function makeShelledBox(thickness: number) {
  const base = rectanglePart(40, 30, 20);
  const bodies = evalBodies(base);
  const topIdx = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIdx >= 0);
  const shellCmd = commandById('shell')!;
  const ctx = { doc: base, bodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  return shellCmd.build!(ctx as never, { ...shellCmd.defaults!(ctx as never), t: thickness });
}

test('#152 thin-wall shelled body clamps fillet & chamfer defaults safely (< t/2) and previews cleanly', () => {
  const filletCmd = commandById('fillet')!;
  const chamferCmd = commandById('chamfer')!;

  // 1. Thin shell (t = 2.5 mm): default fillet R=3 and chamfer D=2 would fail 2*R >= t; clamped to 0.9 mm
  const shell25 = makeShelledBox(2.5);
  const bodies25 = evalBodies(shell25);
  const rimEdgeIdx = bodies25[0].mesh.edges.findIndex(e => e.names.some(n => n.includes('n1.top') || n.includes('n1.side0')));
  assert.ok(rimEdgeIdx >= 0);
  const ctx25 = { doc: shell25, bodies: bodies25, selection: { faces: [], edges: [{ body: 0, edge: rimEdgeIdx }], bodies: [] } };

  const fDefs25 = filletCmd.defaults!(ctx25 as never);
  assert.equal(fDefs25.radius, 0.9);
  assert.equal(fDefs25.stationRadius, 0.9);
  assert.equal(fDefs25.station2Radius, 0.9);
  assert.ok(2 * Number(fDefs25.radius) < 2.5);

  const cDefs25 = chamferCmd.defaults!(ctx25 as never);
  assert.equal(cDefs25.distance, 0.9);
  assert.equal(cDefs25.distance2, 1.1);
  assert.ok(2 * Number(cDefs25.distance) < 2.5);
  assert.ok(2 * Number(cDefs25.distance2) < 2.5);

  // Applying default fillet & default chamfer directly must produce strict valid B-Reps (green preview!)
  const filleted25 = filletCmd.build!(ctx25 as never, fDefs25);
  const fEv25 = evaluateDoc(filleted25, 1);
  assert.equal(fEv25.ok, true, `default thin-wall fillet failed: ${!fEv25.ok ? JSON.stringify(fEv25.error) : ''}`);
  assert.equal(checkBrep(partSnapshot(filleted25).outputs[0].brep, { strict: true }).valid, true);

  const chamfered25 = chamferCmd.build!(ctx25 as never, cDefs25);
  const cEv25 = evaluateDoc(chamfered25, 2);
  assert.equal(cEv25.ok, true, `default thin-wall chamfer failed: ${!cEv25.ok ? JSON.stringify(cEv25.error) : ''}`);
  assert.equal(checkBrep(partSnapshot(chamfered25).outputs[0].brep, { strict: true }).valid, true);

  // Verify every edge on the thin-walled shell previews green with clamped defaults (outer, inner cavity, and top rim)
  for (let ei = 0; ei < bodies25[0].mesh.edges.length; ei++) {
    const eCtx = { doc: shell25, bodies: bodies25, selection: { faces: [], edges: [{ body: 0, edge: ei }], bodies: [] } };
    const fDef = filletCmd.defaults!(eCtx as never);
    assert.equal(fDef.radius, 0.9);
    const fRes = filletCmd.build!(eCtx as never, fDef);
    assert.equal(evaluateDoc(fRes, 10 + ei).ok, true, `default fillet failed on shelled edge #${ei}`);
  }

  // 2. Ultra-thin shell (t = 0.4 mm): strictly below t/2 = 0.2 mm
  const shell04 = makeShelledBox(0.4);
  const bodies04 = evalBodies(shell04);
  const ctx04 = { doc: shell04, bodies: bodies04, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };
  const fDefs04 = filletCmd.defaults!(ctx04 as never);
  const cDefs04 = chamferCmd.defaults!(ctx04 as never);
  assert.ok(Number(fDefs04.radius) > 0 && 2 * Number(fDefs04.radius) < 0.4, `expected 2*R < 0.4, got R=${fDefs04.radius}`);
  assert.ok(Number(cDefs04.distance) > 0 && 2 * Number(cDefs04.distance) < 0.4, `expected 2*D < 0.4, got D=${cDefs04.distance}`);
  assert.ok(2 * Number(cDefs04.distance2) < 0.4, `expected 2*D2 < 0.4, got D2=${cDefs04.distance2}`);
});

test('#152 thin-wall clamping walks post-shell ancestors, resolves parametric Dim, and leaves thick/solid bodies unchanged', () => {
  const filletCmd = commandById('fillet')!;
  const chamferCmd = commandById('chamfer')!;

  // 1. Post-shell chain: box -> shell(t = param wallT = 2) -> fillet -> next fillet still sees t = 2 -> R = 0.7
  let doc = rectanglePart(40, 30, 20);
  doc = { ...doc, parameters: { ...doc.parameters, wallT: 2 } };
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: { expr: 'wallT' } as never, open: ['n1.top'] });
  const shellBodies = evalBodies(doc);
  const ctxShell = { doc, bodies: shellBodies, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };
  assert.equal(filletCmd.defaults!(ctxShell as never).radius, 0.7);
  assert.equal(chamferCmd.defaults!(ctxShell as never).distance, 0.7);

  // Chain another feature after shell
  const afterFillet = filletCmd.build!(ctxShell as never, filletCmd.defaults!(ctxShell as never));
  const afterBodies = evalBodies(afterFillet);
  const ctxAfter = { doc: afterFillet, bodies: afterBodies, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };
  assert.equal(filletCmd.defaults!(ctxAfter as never).radius, 0.7);

  // 2. Thick shell (t = 8 mm): 2*3 = 6 < 8 -> untouched defaults (radius=3, distance=2)
  const thickShell = makeShelledBox(8);
  const thickBodies = evalBodies(thickShell);
  const ctxThick = { doc: thickShell, bodies: thickBodies, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };
  assert.equal(filletCmd.defaults!(ctxThick as never).radius, 3);
  assert.equal(chamferCmd.defaults!(ctxThick as never).distance, 2);

  // 3. Solid unshelled box: untouched defaults (radius=3, distance=2)
  const solid = rectanglePart(40, 30, 20);
  const solidBodies = evalBodies(solid);
  const ctxSolid = { doc: solid, bodies: solidBodies, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };
  assert.equal(filletCmd.defaults!(ctxSolid as never).radius, 3);
  assert.equal(chamferCmd.defaults!(ctxSolid as never).distance, 2);
});
