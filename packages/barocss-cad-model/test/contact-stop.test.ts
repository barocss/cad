import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { bodyToContactStopMesh, extractContactFaceHighlight, queryBodyContactStop, querySweptContact } from '../src/analysis/contactStop';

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

test('queryBodyContactStop detects shallow overlap on evaluated native 10x10x10 boxes across triangulation orders (#1233)', () => {
  const evalPair = (obsX: number) => {
    let doc = emptyDoc();
    doc = addBox(doc, 0, 0, 10, 10, 10);
    doc = addBox(doc, obsX, 0, 10, 10, 10);
    const evaluated = evaluateDoc(doc, 1);
    if (!evaluated.ok) assert.fail(`Expected evaluation at obsX=${obsX} to succeed`);
    assert.equal(evaluated.bodies.length, 2);
    return evaluated.bodies as [typeof evaluated.bodies[0], typeof evaluated.bodies[0]];
  };

  // Overlapping native boxes with identical Y/Z extents (0.5 mm, 0.1 mm, 0.05 mm overlap)
  for (const obsX of [9.5, 9.9, 9.95]) {
    const [moving, obstacle] = evalPair(obsX);
    for (const reqX of [0.25, 1, 5]) {
      const hit = queryBodyContactStop({ moving, obstacles: [obstacle], delta: [reqX, 0, 0], clearanceMm: 0 });
      assert.equal(hit.stopped, true, `obsX=${obsX} delta=[${reqX},0,0]`);
      assert.equal(hit.initiallyPenetrating, true, `obsX=${obsX} delta=[${reqX},0,0]`);
      assert.equal(hit.tHit, 0);
      assert.deepEqual(hit.clampedDelta, [0, 0, 0]);
      assert.equal(hit.hitBodyKey, obstacle.key);
    }

    // Also verify invariance after reversing/rotating triangle order & flipping quad diagonals on evaluated CAD meshes
    const reorderedMoving = bodyToContactStopMesh(moving);
    const reorderedObs = bodyToContactStopMesh(obstacle);
    const flipAndRotate = (src: ArrayLike<number>, shift: number): Uint32Array => {
      const triCount = Math.floor(src.length / 3);
      const tris: [number, number, number][] = [];
      for (let t = 0; t + 1 < triCount; t += 2) {
        // Flip shared quad diagonal when two consecutive triangles share 2 vertices
        const a0 = src[3 * t], a1 = src[3 * t + 1], a2 = src[3 * t + 2];
        const b0 = src[3 * t + 3], b1 = src[3 * t + 4], b2 = src[3 * t + 5];
        if (a0 === b0 && a2 === b1) {
          tris.push([a1, a2, b2], [a1, b2, a0]);
        } else {
          tris.push([a0, a1, a2], [b0, b1, b2]);
        }
      }
      const rotated = tris.map((_, i) => tris[(i + shift) % tris.length]).reverse();
      const out = new Uint32Array(rotated.length * 3);
      for (let i = 0; i < rotated.length; i++) {
        out[3 * i] = rotated[i][0];
        out[3 * i + 1] = rotated[i][1];
        out[3 * i + 2] = rotated[i][2];
      }
      return out;
    };
    const permHit = querySweptContact({
      moving: { ...reorderedMoving, key: `${reorderedMoving.key}-perm`, indices: flipAndRotate(reorderedMoving.indices, 4) },
      obstacles: [{ ...reorderedObs, key: `${reorderedObs.key}-perm`, indices: flipAndRotate(reorderedObs.indices, 7) }],
      delta: [5, 0, 0],
      clearanceMm: 0,
    });
    assert.equal(permHit.stopped, true);
    assert.equal(permHit.initiallyPenetrating, true);
    assert.equal(permHit.tHit, 0);
    assert.deepEqual(permHit.clampedDelta, [0, 0, 0]);
  }

  // Flush control (obsX = 10): stops at 0 without reporting initial penetration; sliding & pulling away work
  const [flushMoving, flushObstacle] = evalPair(10);
  const flushStop = queryBodyContactStop({ moving: flushMoving, obstacles: [flushObstacle], delta: [5, 0, 0], clearanceMm: 0 });
  assert.equal(flushStop.stopped, true);
  assert.equal(flushStop.initiallyPenetrating, false);
  assert.equal(flushStop.tHit, 0);
  assert.deepEqual(flushStop.clampedDelta, [0, 0, 0]);
  assert.equal(flushStop.hitBodyKey, flushObstacle.key);

  for (const freeDelta of [[0, 5, 0], [0, 0, 5], [-5, 0, 0]] as const) {
    const free = queryBodyContactStop({ moving: flushMoving, obstacles: [flushObstacle], delta: freeDelta, clearanceMm: 0 });
    assert.equal(free.stopped, false, `flush delta ${freeDelta.join(',')} should move freely`);
    assert.equal(free.initiallyPenetrating, false);
    assert.ok(Math.abs(free.tHit - 5) < 1e-6);
  }

  // Positive gap control (obsX = 10.5): stops after 0.5 mm
  const [gapMoving, gapObstacle] = evalPair(10.5);
  const gapHit = queryBodyContactStop({ moving: gapMoving, obstacles: [gapObstacle], delta: [5, 0, 0], clearanceMm: 0 });
  assert.equal(gapHit.stopped, true);
  assert.equal(gapHit.initiallyPenetrating, false);
  assert.ok(Math.abs(gapHit.tHit - 0.5) < 1e-5, `expected tHit=0.5, got ${gapHit.tHit}`);
  assert.ok(Math.abs(gapHit.clampedDelta[0] - 0.5) < 1e-5);
});
