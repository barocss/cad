import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateCadPart } from '@barocss/cad';
import { compactFillPolygons, projectBreps, projectFourViews, renderPng, renderSvg } from '../src/index.js';
import { compactCoord } from '../src/compact-fills.js';

function nonzeroWinding(polygons: readonly (readonly (readonly [number, number])[])[], x: number, y: number): boolean {
  let winding = 0;
  for (const polygon of polygons) {
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      const cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      if (a[1] <= y && b[1] > y && cross > 0) winding++;
      if (a[1] > y && b[1] <= y && cross < 0) winding--;
    }
  }
  return winding !== 0;
}

test('compactFillPolygons cancels shared interior mesh edges and simplifies collinear runs exactly', () => {
  // 4x4 grid of quads split into 32 CCW triangles covering [0,4] x [0,4].
  const tris: [number, number][][] = [];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      tris.push([[x, y], [x + 1, y], [x + 1, y + 1]]);
      tris.push([[x, y], [x + 1, y + 1], [x, y + 1]]);
    }
  }
  const merged = compactFillPolygons(tris);
  assert.equal(merged.length, 1, 'all 32 interior-tiled triangles merge into one single outer loop');
  assert.equal(merged[0].length, 4, 'collinear grid vertices along the outer square simplify to 4 corners');
  for (const [px, py, expected] of [
    [0.5, 0.5, true], [2.1, 3.7, true], [3.9, 0.1, true], [-0.1, 2, false], [4.1, 2, false],
  ] as const) {
    assert.equal(nonzeroWinding(merged, px, py), expected);
    assert.equal(nonzeroWinding(tris, px, py), expected);
  }
});

test('compactFillPolygons preserves holes with opposite winding under nonzero fill rule', () => {
  // 3x3 grid of quads with the center cell [1,2]x[1,2] removed -> 16 triangles.
  const tris: [number, number][][] = [];
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) {
      if (x === 1 && y === 1) continue;
      tris.push([[x, y], [x + 1, y], [x + 1, y + 1]]);
      tris.push([[x, y], [x + 1, y + 1], [x, y + 1]]);
    }
  }
  const merged = compactFillPolygons(tris);
  assert.equal(merged.length, 2, 'outer square boundary and inner hole boundary survive');
  assert.equal(nonzeroWinding(merged, 0.5, 0.5), true);
  assert.equal(nonzeroWinding(merged, 2.5, 2.5), true);
  assert.equal(nonzeroWinding(merged, 1.5, 1.5), false, 'center hole remains unfilled');
});

test('accept-worm-reducer completes two-color fills across all views with >10x compact SVG reduction', async () => {
  const fixturePath = resolve(process.cwd(), '../barocss-cad-parts/conformance/r12b/accept-worm-reducer.json');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const snapshot = evaluateCadPart(fixture.input.partDocument);
  const breps = snapshot.outputs.map(output => output.brep);
  assert.equal(breps.length, 2);

  const fills = [
    { bodyIndex: 0, color: '#dbeafe' },
    { bodyIndex: 1, color: '#fde68a' },
  ];
  const single = projectBreps(breps, {
    segmentsPerQuarter: 12,
    camera: { position: [275, -420, 235], target: [0, 0, 0], up: [0, 0, 1] },
    fills,
  });
  const four = projectFourViews(breps, { segmentsPerQuarter: 12, fills });

  const singleRaw = renderSvg(single, { width: 900, height: 700, padding: 36 });
  const singleCompact = renderSvg(single, { width: 900, height: 700, padding: 36, compactFills: true });
  assert.ok(singleCompact.length * 10 < singleRaw.length, `expected >10x SVG reduction (raw=${singleRaw.length}, compact=${singleCompact.length})`);
  assert.ok(singleCompact.includes('fill="#dbeafe"') && singleCompact.includes('fill="#fde68a"'));

  const fourCompact = renderSvg(four, { width: 1000, height: 1000, padding: 32, compactFills: true });
  assert.ok(fourCompact.length < 5 * 1024 * 1024, `expected four-view compact SVG < 5MB, got ${fourCompact.length}`);
  assert.ok(fourCompact.includes('fill="#dbeafe"') && fourCompact.includes('fill="#fde68a"'));

  const png = await renderPng(four, { width: 1000, height: 1000, padding: 32 });
  assert.ok(png.length > 1024);
});

test('#5405 compactCoord and compactFillPolygons reject non-finite values across single- and multi-polygon paths', () => {
  assert.equal(compactCoord(-0, 2), '0');
  assert.equal(compactCoord(12.34, 2), '12.34');

  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => compactCoord(bad, 2), RangeError);
    assert.throws(() => compactCoord(1.25, bad), RangeError);
    // Single-polygon fast path
    assert.throws(() => compactFillPolygons([[[bad, 0], [1, 0], [1, 1]]]), RangeError);
    assert.throws(() => compactFillPolygons([[[0, bad], [1, 0], [1, 1]]]), RangeError);
    // Multi-polygon path
    assert.throws(
      () =>
        compactFillPolygons([
          [[bad, 0], [1, 0], [1, 1]],
          [[1, 0], [2, 0], [2, 1]],
        ]),
      RangeError,
    );
  }
  assert.throws(() => compactCoord(1.25, -1), RangeError);
  assert.throws(() => compactCoord(1.25, 1.5), RangeError);
});
