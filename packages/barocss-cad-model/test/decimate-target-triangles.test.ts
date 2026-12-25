import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { putNow } from '../src/print/hollow';

function facetedSphereDoc() {
  const sphereCmd = commandById('sphere')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const src = sphereCmd.build!(baseCtx as never, sphereCmd.defaults(baseCtx as never));
  const ev = evaluatePart(src, src.nodes.length - 1);
  assert.equal(ev.ok, true);
  const pos = Float32Array.from(ev.bodies[0].mesh.positions);
  const idx = Uint32Array.from(ev.bodies[0].mesh.indices);
  const doc = {
    ...emptyDoc(),
    nodes: [{
      kind: 'mesh' as const,
      name: 'scan',
      unit: 'mm' as const,
      representation: 'facets' as const,
      blob: { positions: putNow(pos), indices: putNow(idx) },
    }],
  };
  const evMesh = evaluatePart(doc, doc.nodes.length - 1);
  assert.equal(evMesh.ok, true);
  return { doc, bodies: evMesh.bodies };
}

test('Simplify mesh (decimate) supports exact target triangle count in HUD and History edit', () => {
  const { doc, bodies } = facetedSphereDoc();
  const origTris = Math.floor(bodies[0].mesh.indices.length / 3);
  assert.ok(origTris > 80, `expected >80 triangles on sphere mesh, got ${origTris}`);

  const cmd = commandById('decimate');
  assert.ok(cmd);
  const ctx = {
    doc,
    bodies,
    selection: { faces: [], edges: [], bodies: [0], sketches: [] },
    sketches: [],
    direct: [],
  };
  assert.equal(cmd.available(ctx as never).ok, true);
  const defs = cmd.defaults(ctx as never);
  assert.equal(defs.target, 'ratio');
  assert.ok(Number(defs.triangles) >= 4);

  const fields = cmd.fields(ctx as never, { ...defs, target: 'triangles' });
  assert.ok(fields.some(f => f.key === 'target'));
  assert.ok(fields.some(f => f.key === 'triangles'));

  const targetCount = Math.max(24, Math.floor(origTris * 0.4));
  const next = cmd.build!(ctx as never, { target: 'triangles', triangles: targetCount, maxError: 0, crease: 0 });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'decimate');
  if (node.kind === 'decimate') {
    assert.equal(node.triangles, targetCount);
    assert.equal(node.ratio, undefined);
  }
  const ev1 = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev1.ok, true);
  const reducedTris = Math.floor(ev1.bodies[0].mesh.indices.length / 3);
  assert.ok(reducedTris < origTris, `expected reducedTris (${reducedTris}) < origTris (${origTris})`);

  // History edit exposes Target triangles when node.triangles is set
  const ef = editFields(next.nodes, next.nodes.length - 1);
  assert.ok(ef.some(f => f.key === 'triangles'));

  // Rejects invalid target count < 4
  assert.throws(() => cmd.build!(ctx as never, { target: 'triangles', triangles: 2, maxError: 0, crease: 0 }), /at least 4/i);
});

test('#5470: Simplify mesh (decimate) accepts converted planar mesh bodies (kind === "mesh" without representation: "facets")', () => {
  const sphereCmd = commandById('sphere')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const src = sphereCmd.build!(baseCtx as never, sphereCmd.defaults(baseCtx as never));
  const ev = evaluatePart(src, src.nodes.length - 1);
  assert.equal(ev.ok, true);
  const pos = Float32Array.from(ev.bodies[0].mesh.positions);
  const idx = Uint32Array.from(ev.bodies[0].mesh.indices);
  // Converted mesh node without representation: 'facets' evaluates to family: 'planar'
  const doc = {
    ...emptyDoc(),
    nodes: [{
      kind: 'mesh' as const,
      name: 'ConvertedSphereMesh',
      unit: 'mm' as const,
      blob: { positions: putNow(pos), indices: putNow(idx) },
    }],
  };
  const evMesh = evaluatePart(doc, doc.nodes.length - 1);
  assert.equal(evMesh.ok, true);
  assert.equal(evMesh.bodies[0].family, 'planar');

  const cmd = commandById('decimate')!;
  const ctx = { doc, bodies: evMesh.bodies, selection: { faces: [], edges: [], bodies: [0], sketches: [] }, sketches: [], direct: [] };
  assert.equal(cmd.available(ctx as never).ok, true, 'decimate must be available on converted mesh bodies');
  const next = cmd.build!(ctx as never, { target: 'ratio', keep: 25, maxError: 0, crease: 0 });
  const evDec = evaluatePart(next, next.nodes.length - 1);
  assert.equal(evDec.ok, true, evDec.ok ? '' : evDec.error.detail);
  assert.ok(evDec.bodies[0].mesh.indices.length < evMesh.bodies[0].mesh.indices.length);
});
