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

describe('Solid -> Shapes -> Ellipsoid / Dome primitive (#2522)', () => {
  it('builds exact rational NURBS full ellipsoids and flat-bottomed domes standing on At Z', () => {
    const cmd = commandById('ellipsoid');
    assert.ok(cmd && cmd.build, 'ellipsoid command must be registered');

    // 1. Full 3-axis Ellipsoid: rx=20, ry=14, rz=10 -> V = 4/3*pi*rx*ry*rz
    const docFull = cmd.build(emptyCtx(), { shape: 'full', rx: 20, ry: 14, rz: 10, x: 5, y: 10, z: 0 });
    const evFull = evaluateDoc(docFull, 0);
    assert.equal(evFull.ok, true);
    assert.equal(evFull.bodies.length, 1);
    const bF = evFull.bodies[0];
    const volFull = (4 / 3) * Math.PI * 20 * 14 * 10;
    assert.ok(Math.abs(bF.volume - volFull) / volFull < 1e-3, `full volume ${bF.volume} vs ${volFull}`);
    assert.ok(Math.abs((bF.mesh.bounds.max[0] - bF.mesh.bounds.min[0]) - 40) < 0.3);
    assert.ok(Math.abs((bF.mesh.bounds.max[1] - bF.mesh.bounds.min[1]) - 28) < 0.3);
    assert.ok(Math.abs((bF.mesh.bounds.max[2] - bF.mesh.bounds.min[2]) - 20) < 0.3);
    assert.ok(Math.abs(bF.mesh.bounds.min[2]) < 0.2, 'full ellipsoid stands on At Z = 0');

    // 2. Half-Ellipsoid Dome: rx=24, ry=16, rz=12 -> V = 2/3*pi*rx*ry*rz
    const docDome = cmd.build(emptyCtx(), { shape: 'dome', rx: 24, ry: 16, rz: 12, x: 0, y: 0, z: 2 });
    const evDome = evaluateDoc(docDome, 0);
    assert.equal(evDome.ok, true);
    assert.equal(evDome.bodies.length, 1);
    const bD = evDome.bodies[0];
    const volDome = (2 / 3) * Math.PI * 24 * 16 * 12;
    assert.ok(Math.abs(bD.volume - volDome) / volDome < 1e-3, `dome volume ${bD.volume} vs ${volDome}`);
    assert.ok(Math.abs((bD.mesh.bounds.max[0] - bD.mesh.bounds.min[0]) - 48) < 0.3);
    assert.ok(Math.abs((bD.mesh.bounds.max[1] - bD.mesh.bounds.min[1]) - 32) < 0.3);
    assert.ok(Math.abs((bD.mesh.bounds.max[2] - bD.mesh.bounds.min[2]) - 12) < 0.3);
    assert.ok(Math.abs(bD.mesh.bounds.min[2] - 2) < 0.2, 'dome stands on At Z = 2');

    // 3. Uniform hemisphere dome (no extra scale node needed)
    const docHemi = cmd.build(emptyCtx(), { shape: 'dome', rx: 15, ry: 15, rz: 15, x: 0, y: 0, z: 0 });
    assert.equal(docHemi.nodes.some(n => n.kind === 'scale'), false);
    const evHemi = evaluateDoc(docHemi, 0);
    assert.equal(evHemi.ok, true);
    const volHemi = (2 / 3) * Math.PI * 15 ** 3;
    assert.ok(Math.abs(evHemi.bodies[0].volume - volHemi) / volHemi < 1e-3);

    // 4. Refuses non-positive semi-axes
    assert.throws(() => cmd.build(emptyCtx(), { shape: 'full', rx: 0, ry: 10, rz: 10, x: 0, y: 0, z: 0 }), /positive/i);
  });
});
