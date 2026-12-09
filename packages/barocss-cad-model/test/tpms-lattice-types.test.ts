import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { planHollow } from '../src/print/hollow';
import { planLattice, TPMS_KINDS, type TpmsKind } from '../src/print/lattice';
import { commandById } from '../src/app/commands';

function hollowedBox() {
  const boxCmd = commandById('box')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const base = boxCmd.build!(baseCtx as never, { ...boxCmd.defaults(baseCtx as never), w: 30, d: 30, h: 30, x: 0, y: 0, z: 0 });
  const ev0 = evaluatePart(base, base.nodes.length - 1);
  assert.equal(ev0.ok, true);
  const hol = planHollow(base, ev0.bodies, { t: 2, h: 1, drain: 4 });
  const ev1 = evaluatePart(hol.doc, hol.doc.nodes.length - 1);
  assert.equal(ev1.ok, true);
  return { doc: hol.doc, bodies: ev1.bodies };
}

test('planLattice generates valid drained TPMS lattice meshes for all 4 topologies', () => {
  const { doc, bodies } = hollowedBox();
  const volumes: Record<string, number> = {};
  for (const kind of TPMS_KINDS) {
    const res = planLattice(doc, bodies, { kind, cell: 12, k: 0.45, h: 1.5 });
    assert.equal(res.report.kind, kind);
    assert.ok(res.report.triangles > 0, `expected >0 triangles for ${kind}`);
    assert.ok(res.report.volume > 0, `expected >0 volume for ${kind}`);
    volumes[kind] = res.report.volume;
    const ev = evaluatePart(res.doc, res.doc.nodes.length - 1);
    assert.equal(ev.ok, true, `re-evaluation failed for ${kind}`);
  }
  // Distinct TPMS topologies produce distinct volumes
  assert.notEqual(Math.round(volumes.gyroid), Math.round(volumes['schwarz-p']));
});

test('lattice command exposes TPMS type choice field and builds schwarz-p', () => {
  const cmd = commandById('lattice');
  assert.ok(cmd);
  const { doc, bodies } = hollowedBox();
  const ctx = {
    doc,
    bodies,
    selection: { faces: [], edges: [], bodies: [], sketches: [] },
    sketches: [],
    direct: [],
  };
  const fields = cmd.fields(ctx as never, {});
  const kindField = fields.find(f => f.key === 'kind');
  assert.ok(kindField && kindField.kind === 'choice');
  assert.deepEqual(
    kindField.options.map(o => o.value),
    ['gyroid', 'schwarz-p', 'schwarz-d', 'lidinoid'] as TpmsKind[],
  );
  const next = cmd.build!(ctx as never, { kind: 'schwarz-p', cell: 12, thickness: 0.5, h: 1.5 });
  assert.ok(next.nodes.some(n => n.kind === 'mesh' && n.name === 'lattice'));
});
