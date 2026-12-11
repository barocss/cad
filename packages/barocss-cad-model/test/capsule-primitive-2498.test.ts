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

describe('Solid -> Shapes -> Capsule primitive (#2498)', () => {
  it('builds exact analytical capsules in Z, X, and Y orientations and refuses h < 2*r', () => {
    const cmd = commandById('capsule');
    assert.ok(cmd && cmd.build, 'capsule command must be registered');

    // 1. Default upright Z capsule: r=10, h=40 -> exact V = 4/3*pi*r^3 + pi*r^2*(h - 2r)
    const r = 10, h = 40;
    const expectedVol = (4 / 3) * Math.PI * r ** 3 + Math.PI * r ** 2 * (h - 2 * r);
    const docZ = cmd.build(emptyCtx(), { r, h, axis: 'z', x: 5, y: 12, z: 0 });
    const evZ = evaluateDoc(docZ, 0);
    assert.equal(evZ.ok, true);
    assert.equal(evZ.bodies.length, 1);
    const bZ = evZ.bodies[0];
    assert.ok(Math.abs(bZ.volume - expectedVol) / expectedVol < 1e-3, `Z volume ${bZ.volume} vs ${expectedVol}`);
    assert.ok(Math.abs((bZ.mesh.bounds.max[0] - bZ.mesh.bounds.min[0]) - 2 * r) < 0.2);
    assert.ok(Math.abs((bZ.mesh.bounds.max[1] - bZ.mesh.bounds.min[1]) - 2 * r) < 0.2);
    assert.ok(Math.abs((bZ.mesh.bounds.max[2] - bZ.mesh.bounds.min[2]) - h) < 0.2);
    assert.ok(Math.abs(bZ.mesh.bounds.min[2]) < 0.2, 'capsule must stand on At Z = 0');

    // 2. Horizontal X capsule: r=8, h=36
    const rX = 8, hX = 36;
    const expectedVolX = (4 / 3) * Math.PI * rX ** 3 + Math.PI * rX ** 2 * (hX - 2 * rX);
    const docX = cmd.build(emptyCtx(), { r: rX, h: hX, axis: 'x', x: 0, y: 0, z: 0 });
    const evX = evaluateDoc(docX, 0);
    assert.equal(evX.ok, true);
    const bX = evX.bodies[0];
    assert.ok(Math.abs(bX.volume - expectedVolX) / expectedVolX < 1e-3, `X volume ${bX.volume} vs ${expectedVolX}`);
    assert.ok(Math.abs((bX.mesh.bounds.max[0] - bX.mesh.bounds.min[0]) - hX) < 0.2);
    assert.ok(Math.abs((bX.mesh.bounds.max[2] - bX.mesh.bounds.min[2]) - 2 * rX) < 0.2);
    assert.ok(Math.abs(bX.mesh.bounds.min[2]) < 0.2, 'horizontal X capsule must stand on At Z = 0');

    // 3. Horizontal Y capsule: r=6, h=30
    const rY = 6, hY = 30;
    const expectedVolY = (4 / 3) * Math.PI * rY ** 3 + Math.PI * rY ** 2 * (hY - 2 * rY);
    const docY = cmd.build(emptyCtx(), { r: rY, h: hY, axis: 'y', x: 0, y: 0, z: 0 });
    const evY = evaluateDoc(docY, 0);
    assert.equal(evY.ok, true);
    const bY = evY.bodies[0];
    assert.ok(Math.abs(bY.volume - expectedVolY) / expectedVolY < 1e-3, `Y volume ${bY.volume} vs ${expectedVolY}`);
    assert.ok(Math.abs((bY.mesh.bounds.max[1] - bY.mesh.bounds.min[1]) - hY) < 0.2);

    // 4. Degenerate sphere limit h = 2*r
    const docSphere = cmd.build(emptyCtx(), { r: 10, h: 20, axis: 'z', x: 0, y: 0, z: 0 });
    const evSphere = evaluateDoc(docSphere, 0);
    assert.equal(evSphere.ok, true);
    const sphereVol = (4 / 3) * Math.PI * 10 ** 3;
    assert.ok(Math.abs(evSphere.bodies[0].volume - sphereVol) / sphereVol < 1e-3);

    // 5. Refusal when h < 2*r
    assert.throws(() => cmd.build(emptyCtx(), { r: 10, h: 15, axis: 'z', x: 0, y: 0, z: 0 }), /twice the radius/i);
  });
});
