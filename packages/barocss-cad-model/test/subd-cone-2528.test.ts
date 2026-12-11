import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const emptyCtx = (doc = emptyDoc()) => ({
  doc,
  bodies: [],
  selection: { bodies: [], faces: [], edges: [], sketches: [], planes: [], direct: [] },
  activeSketch: null,
  sketchPlane: null,
});

describe('SubD -> Primitives -> Cone / Frustum (#2528)', () => {
  it('builds watertight SubD frustums (pure quads), creased frustums, and pointed cones', () => {
    const cmd = commandById('subd-cone');
    assert.ok(cmd && cmd.build, 'subd-cone command must be registered');

    // 1. Default frustum (r=14, rt=4, h=30, n=2, nh=3) -> pure quads, watertight solid
    const docFrustum = cmd.build(emptyCtx(), { r: 14, rt: 4, h: 30, n: 2, nh: 3, creased: 'no', x: 0, y: 0, z: 0 });
    const nodeF = docFrustum.nodes[0];
    assert.equal(nodeF.kind, 'subd');
    assert.ok(nodeF.cage.faces.every(f => f.length === 4), 'frustum cage must be 100% pure quads');
    const evF = evaluateDoc(docFrustum, 0);
    assert.equal(evF.ok, true);
    assert.equal(evF.bodies.length, 1);
    assert.ok(evF.bodies[0].volume > 2000, `expected positive frustum volume, got ${evF.bodies[0].volume}`);

    // 2. Creased frustum -> sharp top & bottom rim creases
    const docCreased = cmd.build(emptyCtx(), { r: 14, rt: 6, h: 24, n: 2, nh: 2, creased: 'yes', x: 0, y: 0, z: 0 });
    const nodeC = docCreased.nodes[0];
    assert.equal(nodeC.kind, 'subd');
    assert.ok((nodeC.cage.creases?.length ?? 0) === 16, 'expected 8 bottom + 8 top rim crease edges');
    const evC = evaluateDoc(docCreased, 0);
    assert.equal(evC.ok, true);
    assert.ok(evC.bodies[0].volume > evF.bodies[0].volume * 0.5);

    // 3. Pointed cone (rt = 0)
    const docPoint = cmd.build(emptyCtx(), { r: 12, rt: 0, h: 28, n: 2, nh: 3, creased: 'yes', x: 0, y: 0, z: 0 });
    const evP = evaluateDoc(docPoint, 0);
    assert.equal(evP.ok, true);
    assert.equal(evP.bodies.length, 1);
    assert.ok(evP.bodies[0].volume > 1000, `expected positive pointed cone volume, got ${evP.bodies[0].volume}`);
  });
});
