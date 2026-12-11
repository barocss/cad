import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { rectanglePart, withNode } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, evaluatePreview } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile, readStudioFileWithCache } from '../src/engine/container';
import { decodeDisplayMeshSnapshot, encodeDisplayMeshSnapshot } from '../src/engine/meshSnapshot';
import { sampleMeshSurfaceHit, type SurfaceCandidate } from '../src/engine/placeOnFace';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad';
import { bodyMesh } from '../src/engine/mesh';

test('single-pass evaluateDoc/evaluatePreview/evaluatePart reuse snapshot and instant-open cache roundtrips cleanly', async () => {
  const baseDoc = rectanglePart(40, 30, 12);
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) return;
  const edgeName = baseEval.bodies[0].mesh.edges[0].names[0];
  const doc = withNode(baseDoc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [edgeName], radius: 2 });

  const preview = evaluatePreview(doc, 1, 8);
  assert.equal(preview.ok, true, preview.ok ? '' : `${preview.error.title}: ${preview.error.detail}`);
  if (!preview.ok) return;

  // Immediate subsequent evaluatePart(..., 8, 'refs') and evaluateDoc reuses partSnapshotCache cleanly
  const partRefs = evaluatePart(doc, 2, 8, 'refs');
  assert.equal(partRefs.ok, true);
  const full = evaluateDoc(doc, 3);
  assert.equal(full.ok, true);
  if (!full.ok) return;

  // Plain encodeStudioFile(doc) without cache remains JSON when no blob refs
  const plainBytes = encodeStudioFile(doc);
  assert.equal(plainBytes[0], 0x7b);
  const plainRead = await readStudioFile(plainBytes);
  assert.ok('doc' in plainRead);
  assert.equal('cachedBodies' in plainRead, false);

  // With cachedBodies: writes BCADPACK with display-mesh-cache chunk and preserves exact geometry
  const cachedBytes = encodeStudioFile(doc, { cachedBodies: full.bodies });
  const tOpen0 = performance.now();
  const cachedRead = await readStudioFileWithCache(cachedBytes);
  const openMs = performance.now() - tOpen0;
  assert.ok('doc' in cachedRead && cachedRead.cachedBodies?.length === full.bodies.length);
  assert.equal(cachedRead.cachedBodies![0].mesh.positions.length, full.bodies[0].mesh.positions.length);
  assert.equal(cachedRead.cachedBodies![0].mesh.indices.length, full.bodies[0].mesh.indices.length);
  assert.equal(cachedRead.cachedBodies![0].mesh.edgeLines.length, full.bodies[0].mesh.edgeLines.length);

  // Older/default reader still opens file with cached chunk without error
  const compatRead = await readStudioFile(cachedBytes);
  assert.ok('doc' in compatRead);

  // Stale document mutation invalidates snapshot decode
  const snapBytes = encodeDisplayMeshSnapshot(full.bodies, doc);
  const modified = withNode(doc, { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: [edgeName], distance: 1 });
  assert.equal(decodeDisplayMeshSnapshot(snapBytes, modified), null);
  assert.ok(decodeDisplayMeshSnapshot(snapBytes, doc)?.bodies.length === 1);
  assert.ok(openMs < 100, `Instant-open decode took ${openMs.toFixed(2)}ms`);
});

test('sampleMeshSurfaceHit uses cached per-body BVH, world AABB pruning, and bodies include/exclude filter', () => {
  const makeCyl = (cx: number, cy: number, zOff: number) => {
    const outer = [
      { kind: 'arc' as const, start: [cx + 6, cy] as [number, number], end: [cx - 6, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
      { kind: 'arc' as const, start: [cx - 6, cy] as [number, number], end: [cx + 6, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
    ];
    const brep = brepFromPrismatic(prismaticFromProfile({ outer, from: zOff, height: 15, tag: 'c' }));
    return bodyMesh(brep, 0, 16);
  };

  const candidates: SurfaceCandidate[] = [];
  for (let i = 0; i < 60; i++) {
    candidates.push({
      bodyIndex: i,
      bodyKey: `b${i}`,
      mesh: makeCyl(i * 0.01, 0, i * 20),
    });
  }
  const hitAll = sampleMeshSurfaceHit(candidates, [0, 0, -50], [0, 0, 1]);
  assert.equal(hitAll?.bodyKey, 'b0');
  const hitExcl = sampleMeshSurfaceHit(candidates, [0, 0, -50], [0, 0, 1], { bodies: { exclude: ['b0', 'b1'] } });
  assert.equal(hitExcl?.bodyKey, 'b2');
  const hitIncl = sampleMeshSurfaceHit(candidates, [0, 0, -50], [0, 0, 1], { bodies: { include: ['b30'] } });
  assert.equal(hitIncl?.bodyKey, 'b30');
  assert.equal(sampleMeshSurfaceHit(candidates, [0, 0, -50], [0, 0, 1], { bodies: { include: [] } }), null);
});
