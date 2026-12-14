import assert from 'node:assert/strict';
import test from 'node:test';
import { pickViewRay } from '../src/app/viewPick';
import { emptyDoc, rectanglePart, withNode } from '../src/engine/doc';

test('#3605 pickViewRay casts explicit world ray hitting known Box top/side and Fillet curved faces with TopoKey v2', () => {
  const box = rectanglePart(60, 40, 20);

  // 1. Explicit world ray straight down onto top face (z = 20)
  const topHit = pickViewRay(box, {
    origin: [30, 20, 100],
    direction: [0, 0, -1],
  });
  assert.equal(topHit.ok, true);
  assert.equal(topHit.hit, true);
  assert.equal(topHit.bodyIndex, 0);
  assert.equal(topHit.faceName, 'n1.top');
  assert.equal(topHit.surfaceType, 'plane');
  assert.ok(topHit.topoKey.startsWith('topokey:v2:'));
  assert.ok(topHit.topoKey.includes('n1.top'));
  assert.deepEqual(topHit.pointMm, [30, 20, 20]);
  assert.deepEqual(topHit.normal, [0, 0, 1]);
  assert.equal(topHit.depthMm, 80);
  assert.ok(topHit.topoKeySignature !== null);

  // 2. Explicit ray hitting a cylindrical fillet face on vertical edge n1.side0|n1.side1 (corner x=60, y=0)
  const filleted = withNode(box, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.side1'],
    radius: 5,
  });
  // Corner fillet centered at (55, 5, z=10), radius 5; cast ray from (75, -15, 10) toward (55, 5, 10)
  const filletHit = pickViewRay(filleted, {
    origin: [75, -15, 10],
    direction: [-1, 1, 0],
  });
  assert.equal(filletHit.ok, true);
  assert.equal(filletHit.hit, true);
  assert.equal(filletHit.surfaceType, 'cylinder');
  assert.ok(filletHit.topoKey.startsWith('topokey:v2:'));
  assert.ok(filletHit.faceRadiusMm !== null && Math.abs(filletHit.faceRadiusMm - 5) < 1e-3);
  assert.ok(filletHit.depthMm > 0);

  // 3. Ray miss returns hit: false cleanly
  const miss = pickViewRay(box, {
    origin: [500, 500, 100],
    direction: [0, 0, -1],
  });
  assert.equal(miss.ok, true);
  assert.equal(miss.hit, false);
  assert.equal(miss.topoKey, null);
  assert.equal(miss.faceName, null);
});

test('#3605 pickViewRay supports preset orthographic views, custom perspective cameras, and structured refusals', () => {
  const box = rectanglePart(40, 30, 20);

  // Preset top view center (u=0.5, v=0.5) hits n1.top
  const presetTop = pickViewRay(box, { view: 'top', u: 0.5, v: 0.5 });
  assert.equal(presetTop.ok, true);
  assert.equal(presetTop.hit, true);
  assert.equal(presetTop.faceName, 'n1.top');
  assert.deepEqual(presetTop.normal, [0, 0, 1]);

  // Custom perspective camera looking from +Z toward center (20, 15, 10)
  const customCam = pickViewRay(box, {
    camera: { origin: [20, 15, 80], target: [20, 15, 10], up: [0, 1, 0], fovDeg: 45 },
    u: 0.5,
    v: 0.5,
  });
  assert.equal(customCam.ok, true);
  assert.equal(customCam.hit, true);
  assert.equal(customCam.faceName, 'n1.top');
  assert.equal(customCam.depthMm, 60);

  // Refusals on empty doc and zero direction
  const emptyRes = pickViewRay(emptyDoc(), { view: 'iso' });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.refusal.code, 'NO_BODY');

  const zeroDir = pickViewRay(box, { origin: [0, 0, 50], direction: [0, 0, 0] });
  assert.equal(zeroDir.ok, false);
  assert.equal(zeroDir.refusal.code, 'VALUE');
});
