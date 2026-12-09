import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function pickTopFace(doc: StudioDoc): Ctx {
  const res = evaluateDoc(doc, doc.nodes.length - 1);
  assert.ok(res.ok, res.ok ? '' : res.error.title);
  const topIndex = res.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIndex >= 0, 'expected +Z top face');
  return {
    doc,
    bodies: res.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: topIndex }] },
  };
}

const holeCmd = commandById('hole')!;

function expectedCountersunkThroughVolume(stockVol: number, h: number, d: number, csd: number, csaDeg: number): number {
  const r = d / 2;
  const R = csd / 2;
  const cskDepth = (R - r) / Math.tan((csaDeg * Math.PI) / 360);
  const frustumVol = (Math.PI * cskDepth / 3) * (R * R + R * r + r * r);
  const cylVol = Math.PI * r * r * (h - cskDepth);
  return stockVol - frustumVol - cylVol;
}

test('hole countersinkAngle defaults to 90° and matches exact frustum volume across 82° ANSI, 90° ISO, and 100° Aerospace', () => {
  const stock = rectanglePart(40, 40, 15);
  const ctx = pickTopFace(stock);
  const stockVol = ctx.bodies[0].volume;
  const base = holeCmd.defaults!(ctx);
  assert.equal(base.csa, 90);

  for (const csa of [82, 90, 100] as const) {
    const built = holeCmd.build!(ctx, {
      ...base,
      type: 'countersink',
      d: 6,
      csd: 14,
      csa,
      tend: 'through',
      x: 20,
      y: 20,
    });
    const holeNode = built.nodes[built.nodes.length - 1];
    assert.equal(holeNode.kind, 'hole');
    assert.equal(holeNode.countersink, 14);
    assert.equal(holeNode.countersinkAngle, csa === 90 ? undefined : csa);

    const ev = evaluateDoc(built, built.nodes.length - 1);
    assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
    const expected = expectedCountersunkThroughVolume(stockVol, 15, 6, 14, csa);
    assert.ok(
      Math.abs(ev.bodies[0].volume - expected) / expected < 1e-3,
      `csa=${csa}°: expected vol ~${expected.toFixed(2)}, got ${ev.bodies[0].volume.toFixed(2)}`,
    );
  }
});

test('hole countersinkAngle is editable in History editFields and validates blind depth for steep 82° vs shallow 100°', () => {
  const ctx = pickTopFace(rectanglePart(40, 40, 15));
  const base = holeCmd.defaults!(ctx);

  // For d=6, csd=14:
  // 90° depth = 4.000 mm
  // 82° depth = 4 / tan(41°) ≈ 4.601 mm -> blind depth 4.2 mm must be refused!
  assert.throws(
    () => holeCmd.build!(ctx, { ...base, type: 'countersink', d: 6, csd: 14, csa: 82, tend: 'blind', depth: 4.2, x: 20, y: 20 }),
    /82° countersink depth/i,
  );
  // 100° depth = 4 / tan(50°) ≈ 3.356 mm -> blind depth 4.2 mm succeeds!
  const built100 = holeCmd.build!(ctx, { ...base, type: 'countersink', d: 6, csd: 14, csa: 100, tend: 'blind', depth: 4.2, x: 20, y: 20 });
  const ev100 = evaluateDoc(built100, built100.nodes.length - 1);
  assert.ok(ev100.ok, ev100.ok ? '' : ev100.error.title);

  // History editFields exposes Countersink angle and updates it
  const fields = editFields(built100.nodes, built100.nodes.length - 1, built100.parameters);
  const csaField = fields.find(f => f.key === 'csa');
  assert.ok(csaField && csaField.kind === 'number', 'expected csa field in History editFields');
  assert.equal(csaField.get(built100.nodes), 100);
  const updatedNodes = csaField.set(built100.nodes, 120);
  const updatedNode = updatedNodes[updatedNodes.length - 1];
  assert.equal(updatedNode.kind, 'hole');
  assert.equal(updatedNode.countersinkAngle, 120);

  // Invalid angles refused
  assert.throws(
    () => holeCmd.build!(ctx, { ...base, type: 'countersink', d: 6, csd: 14, csa: 0, tend: 'through', x: 20, y: 20 }),
    /countersink angle/i,
  );
  assert.throws(
    () => holeCmd.build!(ctx, { ...base, type: 'countersink', d: 6, csd: 14, csa: 180, tend: 'through', x: 20, y: 20 }),
    /countersink angle/i,
  );
});
