import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VECTOR_NETWORK_SCHEMA,
  VECTOR_NETWORK_VERSION,
  VectorNetworkGraphError,
  addNetworkSegment,
  addNetworkVertex,
  bendLineToArc,
  concentricSegmentGroups,
  convertSegmentToSpline,
  createVectorNetworkSketch,
  parseVectorNetworkSketch,
  removeNetworkSegment,
  removeNetworkVertex,
  serializeVectorNetworkSketch,
  splitNetworkSegment,
  vertexDegree,
} from '../src/sketch/vector-network.ts';

test('branching graph (degree >= 3) round-trips with identical IDs and topology', () => {
  let sk = createVectorNetworkSketch();
  const hub = addNetworkVertex(sk, 0, 0, true);
  sk = hub.sketch;
  const a = addNetworkVertex(sk, 10, 0);
  sk = a.sketch;
  const b = addNetworkVertex(sk, 0, 10);
  sk = b.sketch;
  const c = addNetworkVertex(sk, -10, 0);
  sk = c.sketch;

  const s1 = addNetworkSegment(sk, { kind: 'line', startVertexId: hub.vertexId, endVertexId: a.vertexId });
  sk = s1.sketch;
  const s2 = addNetworkSegment(sk, { kind: 'line', startVertexId: hub.vertexId, endVertexId: b.vertexId });
  sk = s2.sketch;
  const s3 = addNetworkSegment(sk, {
    kind: 'line',
    startVertexId: hub.vertexId,
    endVertexId: c.vertexId,
    construction: true,
  });
  sk = s3.sketch;

  assert.equal(vertexDegree(sk, hub.vertexId, true), 3);
  assert.equal(vertexDegree(sk, hub.vertexId, false), 2);

  const restored = parseVectorNetworkSketch(serializeVectorNetworkSketch(sk));
  assert.equal(restored.schema, VECTOR_NETWORK_SCHEMA);
  assert.equal(restored.version, VECTOR_NETWORK_VERSION);
  assert.deepEqual(restored, sk);
});

test('arc and circle segments share first-class center vertices for concentric grouping', () => {
  let sk = createVectorNetworkSketch();
  const center = addNetworkVertex(sk, 0, 0, true);
  sk = center.sketch;
  const pStart = addNetworkVertex(sk, 10, 0);
  sk = pStart.sketch;
  const pEnd = addNetworkVertex(sk, 0, 10);
  sk = pEnd.sketch;
  const pRing = addNetworkVertex(sk, 20, 0);
  sk = pRing.sketch;

  const arc = addNetworkSegment(sk, {
    kind: 'arc',
    startVertexId: pStart.vertexId,
    endVertexId: pEnd.vertexId,
    centerVertexId: center.vertexId,
    ccw: true,
  });
  sk = arc.sketch;
  const circle = addNetworkSegment(sk, {
    kind: 'circle',
    startVertexId: pRing.vertexId,
    endVertexId: pRing.vertexId,
    centerVertexId: center.vertexId,
  });
  sk = circle.sketch;

  const groups = concentricSegmentGroups(sk);
  assert.deepEqual(groups[center.vertexId], [arc.segmentId, circle.segmentId]);
});

test('deleted vertex and segment IDs are retired and never reused', () => {
  let sk = createVectorNetworkSketch();
  const v1 = addNetworkVertex(sk, 0, 0);
  sk = v1.sketch;
  const v2 = addNetworkVertex(sk, 10, 0);
  sk = v2.sketch;
  const s1 = addNetworkSegment(sk, { kind: 'line', startVertexId: v1.vertexId, endVertexId: v2.vertexId });
  sk = s1.sketch;

  sk = removeNetworkSegment(sk, s1.segmentId);
  assert.ok(sk.retiredIds.includes(s1.segmentId));
  const s2 = addNetworkSegment(sk, { kind: 'line', startVertexId: v1.vertexId, endVertexId: v2.vertexId });
  sk = s2.sketch;
  assert.notEqual(s2.segmentId, s1.segmentId);

  sk = removeNetworkVertex(sk, v2.vertexId);
  assert.ok(sk.retiredIds.includes(v2.vertexId));
  assert.ok(sk.retiredIds.includes(s2.segmentId));
  const v3 = addNetworkVertex(sk, 20, 0);
  assert.notEqual(v3.vertexId, v2.vertexId);
});

test('split, explicit bend-to-arc, and explicit spline conversion record derivedFrom and retire parent IDs', () => {
  let sk = createVectorNetworkSketch();
  const v1 = addNetworkVertex(sk, 0, 0);
  sk = v1.sketch;
  const v2 = addNetworkVertex(sk, 10, 0);
  sk = v2.sketch;
  const vMid = addNetworkVertex(sk, 5, 0);
  sk = vMid.sketch;
  const vCenter = addNetworkVertex(sk, 2.5, 5);
  sk = vCenter.sketch;

  const line = addNetworkSegment(sk, { kind: 'line', startVertexId: v1.vertexId, endVertexId: v2.vertexId });
  sk = line.sketch;

  const split = splitNetworkSegment(sk, line.segmentId, vMid.vertexId);
  sk = split.sketch;
  assert.ok(sk.retiredIds.includes(line.segmentId));
  const [leftId, rightId] = split.segmentIds;
  assert.equal(sk.segments.find(s => s.id === leftId)?.derivedFrom, line.segmentId);
  assert.equal(sk.segments.find(s => s.id === rightId)?.derivedFrom, line.segmentId);

  const bent = bendLineToArc(sk, leftId, vCenter.vertexId, false);
  sk = bent.sketch;
  const arcSeg = sk.segments.find(s => s.id === bent.segmentId);
  assert.equal(arcSeg?.kind, 'arc');
  assert.equal(arcSeg?.centerVertexId, vCenter.vertexId);
  assert.equal(arcSeg?.derivedFrom, leftId);

  const splined = convertSegmentToSpline(sk, rightId, { c1: [6, 2], c2: [8, 2] });
  sk = splined.sketch;
  const splineSeg = sk.segments.find(s => s.id === splined.segmentId);
  assert.equal(splineSeg?.kind, 'spline');
  assert.equal(splineSeg?.derivedFrom, rightId);
});

test('rejects non-finite coordinates and invalid circle self-loop specs', () => {
  const sk = createVectorNetworkSketch();
  assert.throws(
    () => addNetworkVertex(sk, Number.NaN, 0),
    err => err instanceof VectorNetworkGraphError && err.code === 'INVALID_INPUT',
  );
  const v1 = addNetworkVertex(sk, 0, 0);
  const v2 = addNetworkVertex(v1.sketch, 5, 0);
  const vCenter = addNetworkVertex(v2.sketch, 0, 5);
  assert.throws(
    () =>
      addNetworkSegment(vCenter.sketch, {
        kind: 'circle',
        startVertexId: v1.vertexId,
        endVertexId: v2.vertexId,
        centerVertexId: vCenter.vertexId,
      }),
    err => err instanceof VectorNetworkGraphError && err.code === 'INVALID_INPUT',
  );
});
