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

test('#5165: extracts arc & spline loops, splits T-junctions, classifies concave C-holes, prunes inward spurs, and guards null input', () => {
  // 1) Closed stadium (2 lines + 2 semicircular R=10 arcs) -> exact area = 40*20 + pi*100
  const slot = extractPlanarRegions({
    vertices: [
      { id: 'v0', x: 0, y: -10 },
      { id: 'v1', x: 40, y: -10 },
      { id: 'v2', x: 40, y: 10 },
      { id: 'v3', x: 0, y: 10 },
      { id: 'cR', x: 40, y: 0 },
      { id: 'cL', x: 0, y: 0 },
    ],
    segments: [
      { id: 'bot', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' },
      { id: 'arcR', kind: 'arc', startVertexId: 'v1', endVertexId: 'v2', centerVertexId: 'cR', ccw: true },
      { id: 'top', kind: 'line', startVertexId: 'v2', endVertexId: 'v3' },
      { id: 'arcL', kind: 'arc', startVertexId: 'v3', endVertexId: 'v0', centerVertexId: 'cL', ccw: true },
    ],
  });
  assert.equal(slot.regions.length, 1);
  assert.equal(slot.diagnostics.length, 0);
  assert.ok(Math.abs(slot.regions[0].area - (800 + Math.PI * 100)) < 1e-6);
  assert.ok(Math.abs(slot.regions[0].perimeter - (80 + 2 * Math.PI * 10)) < 1e-6);

  // 2) Closed quad with cubic Bezier spline edge
  const splineQuad = extractPlanarRegions({
    vertices: [
      { id: 'q0', x: 0, y: 0 },
      { id: 'q1', x: 20, y: 0 },
      { id: 'q2', x: 20, y: 10 },
      { id: 'q3', x: 0, y: 10 },
    ],
    segments: [
      { id: 'sp', kind: 'spline', startVertexId: 'q0', endVertexId: 'q1', handles: { c1: [6, -5], c2: [14, -5] } },
      { id: 'r', kind: 'line', startVertexId: 'q1', endVertexId: 'q2' },
      { id: 't', kind: 'line', startVertexId: 'q2', endVertexId: 'q3' },
      { id: 'l', kind: 'line', startVertexId: 'q3', endVertexId: 'q0' },
    ],
  });
  assert.equal(splineQuad.regions.length, 1);
  assert.equal(splineQuad.diagnostics.length, 0);
  assert.ok(splineQuad.regions[0].area > 200);

  // 3) T-junction partition splits 100x60 rectangle into two 3000 mm^2 regions without false OPEN_ENDPOINT
  const tj = extractPlanarRegions({
    vertices: [
      { id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 100, y: 60 }, { id: 'v3', x: 0, y: 60 },
      { id: 'm0', x: 50, y: 0 }, { id: 'm1', x: 50, y: 60 },
    ],
    segments: [
      { id: 'b', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' },
      { id: 'r', kind: 'line', startVertexId: 'v1', endVertexId: 'v2' },
      { id: 't', kind: 'line', startVertexId: 'v2', endVertexId: 'v3' },
      { id: 'l', kind: 'line', startVertexId: 'v3', endVertexId: 'v0' },
      { id: 'mid', kind: 'line', startVertexId: 'm0', endVertexId: 'm1' },
    ],
  });
  assert.equal(tj.regions.length, 2);
  assert.ok(tj.regions.every(r => Math.abs(r.area - 3000) < 1e-6));
  assert.equal(tj.diagnostics.filter(d => d.code === 'OPEN_ENDPOINT').length, 0);

  // 4) Deep concave C-shaped hole inside C-shaped outer ring
  const cOuter = [[0, 0], [100, 0], [100, 20], [20, 20], [20, 80], [100, 80], [100, 100], [0, 100]];
  const cInner = [[5, 5], [95, 5], [95, 15], [15, 15], [15, 85], [95, 85], [95, 95], [5, 95]];
  const cRes = extractPlanarRegions({
    vertices: [
      ...cOuter.map(([x, y], i) => ({ id: `o${i}`, x, y })),
      ...cInner.map(([x, y], i) => ({ id: `i${i}`, x, y })),
    ],
    segments: [
      ...cOuter.map((_, i) => ({ id: `os${i}`, kind: 'line', startVertexId: `o${i}`, endVertexId: `o${(i + 1) % cOuter.length}` })),
      ...cInner.map((_, i) => ({ id: `is${i}`, kind: 'line', startVertexId: `i${i}`, endVertexId: `i${(i + 1) % cInner.length}` })),
    ],
  });
  assert.equal(cRes.regions.length, 2);
  assert.equal(cRes.regions[0].area, 5200);
  assert.equal(cRes.regions[0].netArea, 2700);
  assert.equal(cRes.regions[1].isHole, true);
  assert.equal(cRes.regions[1].depth, 1);
  assert.equal(cRes.regions[1].parentRegionId, cRes.regions[0].id);

  // 5) Inward spur is pruned from perimeter & boundarySegmentIds while preserving OPEN_ENDPOINT diagnostic
  const spur = extractPlanarRegions({
    vertices: [
      { id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 100, y: 100 }, { id: 'v3', x: 0, y: 100 },
      { id: 'sp', x: 30, y: 30 },
    ],
    segments: [
      { id: 's0', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' },
      { id: 's1', kind: 'line', startVertexId: 'v1', endVertexId: 'v2' },
      { id: 's2', kind: 'line', startVertexId: 'v2', endVertexId: 'v3' },
      { id: 's3', kind: 'line', startVertexId: 'v3', endVertexId: 'v0' },
      { id: 'spur', kind: 'line', startVertexId: 'v0', endVertexId: 'sp' },
    ],
  });
  assert.equal(spur.regions.length, 1);
  assert.ok(Math.abs(spur.regions[0].perimeter - 400) < 1e-6);
  assert.ok(!spur.regions[0].boundarySegmentIds.includes('spur'));
  assert.equal(spur.diagnostics.filter(d => d.code === 'OPEN_ENDPOINT').length, 1);

  // 6) Null / malformed input guard (#5170)
  assert.throws(() => extractPlanarRegions(null), RangeError);
  assert.throws(() => extractPlanarRegions({}), RangeError);
});

test('#5308: splits closed circles analytically against circles, lines, rectangles, arcs, splines, and handles tangency/concentricity', () => {
  // 1) Two overlapping circles (r=10, d=10) -> 3 exact regions [191.3223, 191.3223, 122.8370], sum = 505.4816
  const r = 10, d = 10;
  const lensExpected = r * r * ((2 * Math.PI) / 3 - Math.sqrt(3) / 2);
  const crescentExpected = Math.PI * r * r - lensExpected;
  const ov = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: r, y: 0 },
      { id: 'c1', x: d, y: 0 },
      { id: 'p1', x: d + r, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'ci1', kind: 'circle', startVertexId: 'p1', endVertexId: 'p1', centerVertexId: 'c1' },
    ],
  });
  assert.equal(ov.regions.length, 3);
  assert.ok(ov.virtualSplits.length >= 2);
  const ovAreas = ov.regions.map(x => x.netArea).sort((a, b) => a - b);
  assert.ok(Math.abs(ovAreas[0] - lensExpected) < 1e-6, `lens=${ovAreas[0]} vs ${lensExpected}`);
  assert.ok(Math.abs(ovAreas[1] - crescentExpected) < 1e-6, `crescent1=${ovAreas[1]} vs ${crescentExpected}`);
  assert.ok(Math.abs(ovAreas[2] - crescentExpected) < 1e-6, `crescent2=${ovAreas[2]} vs ${crescentExpected}`);
  const ovSum = ovAreas.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(ovSum - (2 * crescentExpected + lensExpected)) < 1e-6);
  // Exact perimeters: lens = 2 * r * (2pi/3), crescent = r*(4pi/3) + r*(2pi/3) = 2*pi*r
  const lensRegion = ov.regions.find(x => Math.abs(x.area - lensExpected) < 1e-4);
  assert.ok(lensRegion && Math.abs(lensRegion.perimeter - (4 * Math.PI * r) / 3) < 1e-6);

  // 2) Circle bisected by a line chord -> 2 exact semicircles
  const cl = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
      { id: 'la', x: -15, y: 0 },
      { id: 'lb', x: 15, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'l0', kind: 'line', startVertexId: 'la', endVertexId: 'lb' },
    ],
  });
  assert.equal(cl.regions.length, 2);
  assert.ok(cl.virtualSplits.length >= 2);
  for (const reg of cl.regions) {
    assert.ok(Math.abs(reg.netArea - 0.5 * Math.PI * 100) < 1e-6);
    assert.ok(Math.abs(reg.perimeter - (Math.PI * 10 + 20)) < 1e-6);
  }

  // 3) Circle overlapping a rectangle (r=10 at (0,0), rect [0,20]x[-15,15]) -> 3 regions
  const rect = rectGraph('r', 0, -15, 20, 15);
  const cr = extractPlanarRegions({
    vertices: [
      ...rect.vertices,
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
    ],
    segments: [
      ...rect.segments,
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
    ],
  });
  assert.equal(cr.regions.length, 3);
  assert.ok(cr.virtualSplits.length >= 2);
  const crAreas = cr.regions.map(x => x.netArea).sort((a, b) => a - b);
  assert.ok(Math.abs(crAreas[0] - 0.5 * Math.PI * 100) < 1e-6);
  assert.ok(Math.abs(crAreas[1] - 0.5 * Math.PI * 100) < 1e-6);
  assert.ok(Math.abs(crAreas[2] - (600 - 0.5 * Math.PI * 100)) < 1e-6);

  // 4) Circle intersecting an arc (semicircular arc splitting a circle into 2 exact regions)
  const ca = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
      { id: 'ca', x: 10, y: 0 },
      { id: 'as', x: 10, y: -10 },
      { id: 'ae', x: 10, y: 10 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'arc0', kind: 'arc', startVertexId: 'as', endVertexId: 'ae', centerVertexId: 'ca', ccw: false },
    ],
  });
  assert.equal(ca.regions.length, 2);
  assert.ok(ca.virtualSplits.length >= 2);
  const caAreas = ca.regions.map(x => x.netArea).sort((a, b) => a - b);
  assert.ok(Math.abs(caAreas[0] - lensExpected) < 1e-5);
  assert.ok(Math.abs(caAreas[1] - crescentExpected) < 1e-5);

  // 5) Circle bisected by a cubic Bezier spline -> 2 regions summing to pi*r^2
  const cs = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
      { id: 'sa', x: -15, y: 0 },
      { id: 'sb', x: 15, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'sp0', kind: 'spline', startVertexId: 'sa', endVertexId: 'sb', handles: { c1: [-5, 4], c2: [5, -4] } },
    ],
  });
  assert.equal(cs.regions.length, 2);
  const csSum = cs.regions.reduce((s, reg) => s + reg.netArea, 0);
  assert.ok(Math.abs(csSum - Math.PI * 100) < 1e-3);

  // 6) Externally tangent circles -> 2 clean full-circle regions without degeneracy
  const tan = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
      { id: 'c1', x: 20, y: 0 },
      { id: 'p1', x: 30, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'ci1', kind: 'circle', startVertexId: 'p1', endVertexId: 'p1', centerVertexId: 'c1' },
    ],
  });
  assert.equal(tan.regions.length, 2);
  assert.equal(tan.virtualSplits.length, 0);
  for (const reg of tan.regions) assert.ok(Math.abs(reg.netArea - Math.PI * 100) < 1e-6);

  // 7) Concentric circles -> outer ring + inner hole (exact annulus netArea)
  const conc = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'pOuter', x: 10, y: 0 },
      { id: 'pInner', x: 5, y: 0 },
    ],
    segments: [
      { id: 'cOut', kind: 'circle', startVertexId: 'pOuter', endVertexId: 'pOuter', centerVertexId: 'c0' },
      { id: 'cIn', kind: 'circle', startVertexId: 'pInner', endVertexId: 'pInner', centerVertexId: 'c0' },
    ],
  });
  assert.equal(conc.regions.length, 2);
  assert.equal(conc.regions[0].isHole, false);
  assert.equal(conc.regions[1].isHole, true);
  assert.ok(Math.abs(conc.regions[0].netArea - Math.PI * (100 - 25)) < 1e-6);

  // 8) Coincident duplicate circles -> DUPLICATE_SEGMENT diagnostic and 1 region
  const dup = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'ci1', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
    ],
  });
  assert.equal(dup.regions.length, 1);
  assert.ok(dup.diagnostics.some(diag => diag.code === 'DUPLICATE_SEGMENT'));
});

test('#5318: deduplicates post-split collinear overlapping edges without collapsing distinct curved arcs', () => {
  // 1) Two overlapping rectangles sharing collinear top/bottom spans -> 3 cells of 50 mm^2 (total 150)
  const rectSegs = [
    [0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0],
    [5, 0, 15, 0], [15, 0, 15, 10], [15, 10, 5, 10], [5, 10, 5, 0],
  ];
  const rVerts = [];
  const rLines = [];
  rectSegs.forEach(([x1, y1, x2, y2], i) => {
    const a = `rv${i * 2}`, b = `rv${i * 2 + 1}`;
    rVerts.push({ id: a, x: x1, y: y1 }, { id: b, x: x2, y: y2 });
    rLines.push({ id: `rs${i}`, kind: 'line', startVertexId: a, endVertexId: b });
  });
  const rectRes = extractPlanarRegions({ vertices: rVerts, segments: rLines });
  assert.equal(rectRes.regions.length, 3);
  const rectTotal = rectRes.regions.reduce((s, r) => s + r.area, 0);
  assert.ok(Math.abs(rectTotal - 150) < 1e-6, `expected total 150, got ${rectTotal}`);
  for (const r of rectRes.regions) {
    assert.ok(Math.abs(r.area - 50) < 1e-6, `expected cell area 50, got ${r.area}`);
  }

  // 2) Two shifted cubic-arch profiles sharing a collinear flat baseline y=0 -> 3 elementary regions
  const archRes = extractPlanarRegions({
    vertices: [
      { id: 'a0', x: 0, y: 0 }, { id: 'a1', x: 10, y: 0 },
      { id: 'b0', x: 5, y: 0 }, { id: 'b1', x: 15, y: 0 },
    ],
    segments: [
      { id: 'baseA', kind: 'line', startVertexId: 'a0', endVertexId: 'a1' },
      { id: 'archA', kind: 'spline', startVertexId: 'a0', endVertexId: 'a1', handles: { c1: [0, 12], c2: [10, 12] } },
      { id: 'baseB', kind: 'line', startVertexId: 'b0', endVertexId: 'b1' },
      { id: 'archB', kind: 'spline', startVertexId: 'b0', endVertexId: 'b1', handles: { c1: [5, 12], c2: [15, 12] } },
    ],
  });
  assert.equal(archRes.regions.length, 3);

  // 3) Two distinct curved arcs sharing the same two endpoints must remain distinct (lens area = pi*r^2)
  const lensRes = extractPlanarRegions({
    vertices: [
      { id: 'p0', x: -10, y: 0 },
      { id: 'p1', x: 10, y: 0 },
      { id: 'c0', x: 0, y: 0 },
    ],
    segments: [
      { id: 'arcTop', kind: 'arc', startVertexId: 'p0', endVertexId: 'p1', centerVertexId: 'c0', ccw: false },
      { id: 'arcBot', kind: 'arc', startVertexId: 'p0', endVertexId: 'p1', centerVertexId: 'c0', ccw: true },
    ],
  });
  assert.equal(lensRes.regions.length, 1);
  assert.ok(Math.abs(lensRes.regions[0].area - Math.PI * 100) < 1e-6);
});
