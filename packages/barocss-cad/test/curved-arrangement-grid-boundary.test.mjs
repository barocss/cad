import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanCurveRegions, curveArrangementVertices, curveRegionArea } from '../dist/index.js';

const GRID_BIAS = 33554432;
const EPS = 1e-7;
const CELL = EPS * 64;

const rectX = (l, r, y0 = 0, y1 = 1) => {
  const p = [[l, y0], [r, y0], [r, y1], [l, y1]];
  return p.map((a, i) => ({ kind: 'line', a, b: p[(i + 1) % p.length] }));
};

const rectY = (b, t, x0 = 0, x1 = 1) => {
  const p = [[x0, b], [x1, b], [x1, t], [x0, t]];
  return p.map((a, i) => ({ kind: 'line', a, b: p[(i + 1) % p.length] }));
};

test('curved-arrangement preserves planar union across integer/fallback grid key boundaries (#896)', () => {
  const boundaries = [
    ['positive old transition (+(GRID_BIAS-1)*cell)', (GRID_BIAS - 1) * CELL],
    ['negative old transition (-(GRID_BIAS-1)*cell)', -(GRID_BIAS - 1) * CELL],
    ['positive canonical transition (+GRID_BIAS*cell)', GRID_BIAS * CELL],
    ['negative canonical transition (-GRID_BIAS*cell)', -GRID_BIAS * CELL],
    ['interior fast-path control (+2mm)', (GRID_BIAS - 1) * CELL - 2],
    ['exterior fallback control (+2mm)', (GRID_BIAS - 1) * CELL + 2],
    ['origin control', 0],
  ];

  for (const [label, seam] of boundaries) {
    for (const axis of ['x', 'y']) {
      const make = axis === 'x' ? rectX : rectY;
      // Within tolerance (gap = eps/2 <= eps): must snap to 6 vertices and merge into one ~2 mm^2 region.
      const a = [make(seam - 1, seam - EPS / 4)];
      const b = [make(seam + EPS / 4, seam + 1)];

      for (const [orderLabel, first, second] of [['(a,b)', a, b], ['(b,a)', b, a]]) {
        const tag = `${label} [${axis}] ${orderLabel}`;
        const vertices = curveArrangementVertices([...first, ...second]);
        assert.equal(vertices.length, 6, `${tag}: expected 6 snapped vertices, got ${vertices.length}`);

        const union = booleanCurveRegions(first, second, 'union');
        assert.equal(union.length, 1, `${tag}: expected 1 merged union region, got ${union.length}`);
        const area = curveRegionArea(union[0]);
        assert.ok(Math.abs(area - 2) < 1e-5, `${tag}: expected area ~2 mm^2, got ${area}`);
      }

      // Wider gap above tolerance (8*eps): must NOT merge; must produce two separate ~1 mm^2 regions.
      const aGap = [make(seam - 1, seam - 4 * EPS)];
      const bGap = [make(seam + 4 * EPS, seam + 1)];
      const splitUnion = booleanCurveRegions(aGap, bGap, 'union');
      assert.equal(splitUnion.length, 2, `${label} [${axis}] 8*eps gap: expected 2 separate regions, got ${splitUnion.length}`);
      for (const region of splitUnion) {
        const area = curveRegionArea(region);
        assert.ok(Math.abs(area - 1) < 1e-5, `${label} [${axis}] 8*eps gap: expected each region ~1 mm^2, got ${area}`);
      }
    }
  }
});
