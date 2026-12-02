import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, massPropertiesOf, outputOf } from '../dist/index.js';

const BASE_POINTS = [[0, 0], [60, 0], [60, 20], [25, 20], [25, 50], [0, 50]];
const TOP_LOOP_EDGES = [
  'b.side0|b.top',
  'b.side1|b.top',
  'b.side2|b.top',
  'b.side3|b.top',
  'b.side4|b.top',
  'b.side5|b.top',
];

function rotatePoints(pts, deg) {
  const th = deg * Math.PI / 180;
  const c = Math.cos(th), s = Math.sin(th);
  return pts.map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

function scalePoints(pts, factor) {
  return pts.map(([x, y]) => [x * factor, y * factor]);
}

function exactLShapeTopLoopFilletVolume(radius, scale = 1, height = 20) {
  const perimeter = 220 * scale;
  const area = 1950 * scale * scale;
  const blockVolume = area * height;
  const intD = radius * radius * (1 - Math.PI / 4);
  const intD2 = radius * radius * radius * (5 / 3 - Math.PI / 2);
  // 5 convex 90-degree corners overlap (-d^2 each); 1 reflex 90-degree corner sweeps a quarter-disc (+(pi/4)*d^2).
  const removed = perimeter * intD - (5 - Math.PI / 4) * intD2;
  return blockVolume - removed;
}

function assertLShapeFillet({ points, height, radius, scale = 1, label }) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'polygon', points },
      { id: 'b', kind: 'extrude', sketch: 's', height },
      { id: 'f', kind: 'fillet', target: 'b', radius, edges: TOP_LOOP_EDGES },
    ],
  });
  const out = outputOf(snap, 'f');
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, `${label}: strict checkBrep failed: ${JSON.stringify(report.issues)}`);
  assert.equal(out.brep.bodies.length, 1, `${label}: expected 1 body`);
  assert.equal(report.topology[0]?.shells, 1, `${label}: expected 1 shell`);
  assert.equal(report.topology[0]?.genus, 0, `${label}: expected genus 0`);
  const actualVolume = massPropertiesOf(out).volume;
  const expectedVolume = exactLShapeTopLoopFilletVolume(radius, scale, height);
  const relErr = Math.abs(actualVolume - expectedVolume) / expectedVolume;
  assert.ok(relErr <= 1e-7, `${label}: volume ${actualVolume} vs exact ${expectedVolume} (relErr=${relErr})`);
}

test('L-shape closed top-loop fillet (#1196): succeeds across radius sweep R in [0.5, 8.0] with strict B-rep and exact volume', () => {
  const radii = [0.5, 1.0, 1.5, 2.0, 2.5, 2.9, 3.0, 3.1, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0];
  for (const radius of radii) {
    assertLShapeFillet({
      points: BASE_POINTS,
      height: 20,
      radius,
      scale: 1,
      label: `base R=${radius}`,
    });
  }
});

test('L-shape closed top-loop fillet (#1196): succeeds for rotated and scaled variants with strict B-rep and exact volume', () => {
  const cases = [
    { label: 'rot37 R=3.0', points: rotatePoints(BASE_POINTS, 37), height: 20, radius: 3.0, scale: 1 },
    { label: 'rot37 R=4.5', points: rotatePoints(BASE_POINTS, 37), height: 20, radius: 4.5, scale: 1 },
    { label: 'rot37 R=8.0', points: rotatePoints(BASE_POINTS, 37), height: 20, radius: 8.0, scale: 1 },
    { label: 'rot90 R=3.0', points: rotatePoints(BASE_POINTS, 90), height: 20, radius: 3.0, scale: 1 },
    { label: 'rot90 R=4.5', points: rotatePoints(BASE_POINTS, 90), height: 20, radius: 4.5, scale: 1 },
    { label: 'rot90 R=8.0', points: rotatePoints(BASE_POINTS, 90), height: 20, radius: 8.0, scale: 1 },
    { label: 'rot180 R=3.0', points: rotatePoints(BASE_POINTS, 180), height: 20, radius: 3.0, scale: 1 },
    { label: 'rot270 R=3.0', points: rotatePoints(BASE_POINTS, 270), height: 20, radius: 3.0, scale: 1 },
    { label: 'scale0.1 R=0.3', points: scalePoints(BASE_POINTS, 0.1), height: 2, radius: 0.3, scale: 0.1 },
    { label: 'scale0.1 R=0.45', points: scalePoints(BASE_POINTS, 0.1), height: 2, radius: 0.45, scale: 0.1 },
    { label: 'scale0.1 R=0.8', points: scalePoints(BASE_POINTS, 0.1), height: 2, radius: 0.8, scale: 0.1 },
    { label: 'scale10 R=30', points: scalePoints(BASE_POINTS, 10), height: 200, radius: 30, scale: 10 },
    { label: 'scale10 R=45', points: scalePoints(BASE_POINTS, 10), height: 200, radius: 45, scale: 10 },
    { label: 'scale10 R=80', points: scalePoints(BASE_POINTS, 10), height: 200, radius: 80, scale: 10 },
  ];
  for (const c of cases) assertLShapeFillet(c);
});
