import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { extractContactFaceHighlight, queryBodyContactStop } from '../src/analysis/contactStop';

function addBox(doc: StudioDoc, minX: number, minY: number, w: number, d: number, h: number): StudioDoc {
  const s = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [minX + w, minY + d] });
  return withNode(s, { kind: 'extrude', sketch: s.nodes.length - 1, height: h });
}

function addCylinder(doc: StudioDoc, cx: number, cy: number, r: number, h: number): StudioDoc {
  const s = withNode(doc, { kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r });
  return withNode(s, { kind: 'extrude', sketch: s.nodes.length - 1, height: h });
}

test('queryBodyContactStop stops evaluated CAD B-rep box cleanly at 0.00 mm against wall and cylinder', () => {
  let doc = emptyDoc();
  // Moving box: x in [0, 20], y in [0, 20], z in [0, 20]
  doc = addBox(doc, 0, 0, 20, 20, 20);
  // Vertical wall: x in [50, 60], y in [-10, 30], z in [0, 40]
  doc = addBox(doc, 50, -10, 10, 40, 40);
  // Cylinder obstacle on -Y side: centered at (10, -40), radius 10, height 30
  doc = addCylinder(doc, 10, -40, 10, 30);

  const evaluated = evaluateDoc(doc, 1);
  if (!evaluated.ok) assert.fail('Expected evaluation to succeed');
  const { bodies } = evaluated;
  assert.equal(bodies.length, 3);
  const [mover, wall, pillar] = bodies;

  // 1. Move toward wall along +X by 45 mm -> must stop at exact 30.00 mm
  const wallHit = queryBodyContactStop({
    moving: mover,
    obstacles: [wall, pillar],
    delta: [45, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(wallHit.stopped, true);
  assert.equal(wallHit.hitBodyKey, wall.key);
  assert.ok(Math.abs(wallHit.tHit - 30) < 1e-4, `expected tHit=30, got ${wallHit.tHit}`);
  assert.ok(wallHit.hitFaceIndex !== null && wallHit.hitFaceIndex >= 0);

  const highlight = extractContactFaceHighlight(wall, wallHit.hitFaceIndex);
  assert.ok(highlight !== null);
  assert.ok(highlight.triangles.length >= 2);
  assert.ok(highlight.perimeter.length >= 4);

  // 2. Move toward wall with 2 mm clearance -> stops at 28.00 mm
  const clearanceHit = queryBodyContactStop({
    moving: mover,
    obstacles: [wall, pillar],
    delta: [45, 0, 0],
    clearanceMm: 2,
  });
  assert.equal(clearanceHit.stopped, true);
  assert.ok(Math.abs(clearanceHit.tHit - 28) < 1e-3, `expected tHit=28, got ${clearanceHit.tHit}`);

  // 3. Move toward cylinder along -Y by 50 mm: mover minY = 0, pillar maxY = -30 -> tHit = 30 mm
  const cylHit = queryBodyContactStop({
    moving: mover,
    obstacles: [wall, pillar],
    delta: [0, -50, 0],
    clearanceMm: 0,
  });
  assert.equal(cylHit.stopped, true);
  assert.equal(cylHit.hitBodyKey, pillar.key);
  assert.ok(Math.abs(cylHit.tHit - 30) < 0.05, `expected cylinder tHit~=30, got ${cylHit.tHit}`);
});
