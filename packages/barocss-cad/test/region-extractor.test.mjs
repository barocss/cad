import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPlanarRegions } from '../src/sketch/region-extractor.ts';

function rectGraph(idPrefix, x0, y0, x1, y1) {
  return {
    vertices: [
      { id: `${idPrefix}v0`, x: x0, y: y0 },
      { id: `${idPrefix}v1`, x: x1, y: y0 },
      { id: `${idPrefix}v2`, x: x1, y: y1 },
      { id: `${idPrefix}v3`, x: x0, y: y1 },
    ],
    segments: [
      { id: `${idPrefix}s0`, kind: 'line', startVertexId: `${idPrefix}v0`, endVertexId: `${idPrefix}v1` },
      { id: `${idPrefix}s1`, kind: 'line', startVertexId: `${idPrefix}v1`, endVertexId: `${idPrefix}v2` },
      { id: `${idPrefix}s2`, kind: 'line', startVertexId: `${idPrefix}v2`, endVertexId: `${idPrefix}v3` },
      { id: `${idPrefix}s3`, kind: 'line', startVertexId: `${idPrefix}v3`, endVertexId: `${idPrefix}v0` },
    ],
  };
}

test('extracts nested outer square and inner circular hole with exact analytic areas and excludes construction lines', () => {
  const outer = rectGraph('o', 0, 0, 20, 20);
  const graph = {
    vertices: [
      ...outer.vertices,
      { id: 'c0', x: 10, y: 10 },
      { id: 'c1', x: 15, y: 10 },
      { id: 'k0', x: 0, y: 10 },
      { id: 'k1', x: 20, y: 10 },
    ],
    segments: [
      ...outer.segments,
      { id: 'circle1', kind: 'circle', startVertexId: 'c1', endVertexId: 'c1', centerVertexId: 'c0' },
      { id: 'guide1', kind: 'line', startVertexId: 'k0', endVertexId: 'k1', construction: true },
    ],
  };

  const res = extractPlanarRegions(graph);
  assert.equal(res.regions.length, 2);

  const [rOuter, rHole] = res.regions;
  assert.equal(rOuter.depth, 0);
  assert.equal(rOuter.isHole, false);
  assert.ok(Math.abs(rOuter.area - 400) < 1e-6);
  assert.ok(Math.abs(rOuter.netArea - (400 - Math.PI * 25)) < 1e-6);
  assert.ok(!rOuter.boundarySegmentIds.includes('guide1'));
  assert.deepEqual(rOuter.holeRegionIds, [rHole.id]);

  assert.equal(rHole.depth, 1);
  assert.equal(rHole.isHole, true);
  assert.equal(rHole.parentRegionId, rOuter.id);
  assert.ok(Math.abs(rHole.area - Math.PI * 25) < 1e-6);
});

test('extracts two adjacent regions from a branched divider sharing vertices', () => {
  const graph = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 10, y: 0 },
      { id: 'v2', x: 20, y: 0 },
      { id: 'v3', x: 20, y: 10 },
      { id: 'v4', x: 10, y: 10 },
      { id: 'v5', x: 0, y: 10 },
    ],
    segments: [
      { id: 's0', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' },
      { id: 's1', kind: 'line', startVertexId: 'v1', endVertexId: 'v2' },
      { id: 's2', kind: 'line', startVertexId: 'v2', endVertexId: 'v3' },
      { id: 's3', kind: 'line', startVertexId: 'v3', endVertexId: 'v4' },
      { id: 's4', kind: 'line', startVertexId: 'v4', endVertexId: 'v5' },
      { id: 's5', kind: 'line', startVertexId: 'v5', endVertexId: 'v0' },
      { id: 'mid', kind: 'line', startVertexId: 'v1', endVertexId: 'v4' },
    ],
  };

  const res = extractPlanarRegions(graph);
  assert.equal(res.regions.length, 2);
  for (const r of res.regions) {
    assert.ok(Math.abs(r.area - 100) < 1e-6);
    assert.ok(r.boundarySegmentIds.includes('mid'));
  }
});

test('virtual intersection split reports SELF_INTERSECTION without mutating original segment IDs', () => {
  const graph = {
    vertices: [
      { id: 'a0', x: 0, y: 0 },
      { id: 'a1', x: 10, y: 10 },
      { id: 'b0', x: 0, y: 10 },
      { id: 'b1', x: 10, y: 0 },
    ],
    segments: [
      { id: 'diagA', kind: 'line', startVertexId: 'a0', endVertexId: 'a1' },
      { id: 'diagB', kind: 'line', startVertexId: 'b0', endVertexId: 'b1' },
    ],
  };
  const beforeIds = graph.segments.map(s => s.id);

  const res = extractPlanarRegions(graph);
  assert.equal(res.virtualSplits.length, 1);
  assert.deepEqual(res.virtualSplits[0].point, [5, 5]);
  assert.ok(res.diagnostics.some(d => d.code === 'SELF_INTERSECTION'));
  assert.deepEqual(
    graph.segments.map(s => s.id),
    beforeIds,
  );
});

test('reports DUPLICATE_SEGMENT, OPEN_ENDPOINT, and MICRO_GAP diagnostics with locations', () => {
  const graph = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 10, y: 0 },
      { id: 'v2', x: 10.002, y: 0 },
      { id: 'v3', x: 10, y: 10 },
    ],
    segments: [
      { id: 's0', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' },
      { id: 'sDup', kind: 'line', startVertexId: 'v1', endVertexId: 'v0' },
      { id: 'sGap', kind: 'line', startVertexId: 'v2', endVertexId: 'v3' },
    ],
  };

  const res = extractPlanarRegions(graph);
  const codes = new Set(res.diagnostics.map(d => d.code));
  assert.ok(codes.has('DUPLICATE_SEGMENT'));
  assert.ok(codes.has('OPEN_ENDPOINT'));
  assert.ok(codes.has('MICRO_GAP'));
});
