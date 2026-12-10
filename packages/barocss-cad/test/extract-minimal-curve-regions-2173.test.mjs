// #2173 Part 2: Kernel trim-free minimal curve region extraction & multi-region union.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMinimalCurveRegions,
  mergeCurveRegions,
  regionMoments,
  locateInRegion,
} from '../dist/index.js';

const close = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('#2173 extractMinimalCurveRegions prunes overhanging tails (# grid) and preserves source tags', () => {
  // 4 extended lines forming a 10x10 square [0,10]x[0,10] with 5mm overhanging spurs on all 8 ends.
  const segs = [
    { kind: 'line', a: [-5, 0], b: [15, 0], tag: 'bottom' },
    { kind: 'line', a: [10, -5], b: [10, 15], tag: 'right' },
    { kind: 'line', a: [15, 10], b: [-5, 10], tag: 'top' },
    { kind: 'line', a: [0, 15], b: [0, -5], tag: 'left' },
  ];

  const regions = extractMinimalCurveRegions(segs);
  assert.equal(regions.length, 1, 'extracts single enclosed 10x10 square');
  assert.ok(close(regionMoments(regions[0])[0], 100), `area = ${regionMoments(regions[0])[0]}`);
  const tags = new Set(regions[0].outer.map(s => s.tag));
  assert.deepEqual([...tags].sort(), ['bottom', 'left', 'right', 'top']);
});

test('#2173 extractMinimalCurveRegions splits overlapping rectangles into 3 elementary regions and merges subsets', () => {
  const rectSegs = (x0, y0, x1, y1, prefix) => [
    { kind: 'line', a: [x0, y0], b: [x1, y0], tag: `${prefix}_b` },
    { kind: 'line', a: [x1, y0], b: [x1, y1], tag: `${prefix}_r` },
    { kind: 'line', a: [x1, y1], b: [x0, y1], tag: `${prefix}_t` },
    { kind: 'line', a: [x0, y1], b: [x0, y0], tag: `${prefix}_l` },
  ];
  const regions = extractMinimalCurveRegions([
    ...rectSegs(0, 0, 20, 10, 'r1'),
    ...rectSegs(10, 0, 30, 10, 'r2'),
  ]);

  assert.equal(regions.length, 3, 'two overlapping rectangles yield 3 elementary regions');
  const areas = regions.map(r => regionMoments(r)[0]).sort((a, b) => a - b);
  assert.ok(areas.every(a => close(a, 100)), `each region area is 100 mm²: ${areas}`);

  // Pick left (contains (5,5)) and center (contains (15,5)) and merge them -> 200 mm² single region.
  const left = regions.find(r => locateInRegion([5, 5], r, 1e-5) === 'in');
  const center = regions.find(r => locateInRegion([15, 5], r, 1e-5) === 'in');
  assert.ok(left && center);

  const merged = mergeCurveRegions([left, center]);
  assert.equal(merged.length, 1);
  assert.ok(close(regionMoments(merged[0])[0], 200));
});

test('#2173 extractMinimalCurveRegions handles overlapping circles (Venn diagram) with exact arc boundaries', () => {
  const r = 10;
  const d = 10;
  const segs = [
    { kind: 'arc', c: [0, 0], r, t0: 0, sweep: 2 * Math.PI, tag: 'c1' },
    { kind: 'arc', c: [d, 0], r, t0: 0, sweep: 2 * Math.PI, tag: 'c2' },
  ];
  const regions = extractMinimalCurveRegions(segs);
  assert.equal(regions.length, 3, 'two overlapping circles produce 3 regions (left crescent, lens, right crescent)');

  // Exact analytical lens area for two equal circles of radius r at separation d = r:
  // A_lens = 2 r^2 acos(d / (2r)) - (d/2) sqrt(4r^2 - d^2)
  const expectedLens = 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
  const expectedCrescent = Math.PI * r * r - expectedLens;
  const expectedUnion = 2 * Math.PI * r * r - expectedLens;

  const lens = regions.find(reg => locateInRegion([5, 0], reg, 1e-4) === 'in');
  const leftCrescent = regions.find(reg => locateInRegion([-5, 0], reg, 1e-4) === 'in');
  const rightCrescent = regions.find(reg => locateInRegion([15, 0], reg, 1e-4) === 'in');
  assert.ok(lens && leftCrescent && rightCrescent);

  assert.ok(close(regionMoments(lens)[0], expectedLens, 1e-3));
  assert.ok(close(regionMoments(leftCrescent)[0], expectedCrescent, 1e-3));
  assert.ok(close(regionMoments(rightCrescent)[0], expectedCrescent, 1e-3));

  const fullUnion = mergeCurveRegions(regions);
  assert.equal(fullUnion.length, 1);
  assert.ok(close(regionMoments(fullUnion[0])[0], expectedUnion, 1e-3));
});
