import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTpmsLatticeMesh } from '../src/index.ts';

function meshSignedVolumeFraction(mesh) {
  const p = mesh.positions, idx = mesh.indices;
  let v6 = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
    const x0 = p[i0], y0 = p[i0 + 1], z0 = p[i0 + 2];
    const x1 = p[i1], y1 = p[i1 + 1], z1 = p[i1 + 2];
    const x2 = p[i2], y2 = p[i2 + 1], z2 = p[i2 + 2];
    v6 += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
  }
  const [x0, y0, z0, x1, y1, z1] = mesh.bounds;
  return Math.abs(v6 / 6) / ((x1 - x0) * (y1 - y0) * (z1 - z0));
}

test('#4374 [P2]: generateTpmsLatticeMesh reports estimatedVolumeFraction matching true mesh signed volume fraction on thin sheet walls', () => {
  for (const kind of ['gyroid', 'schwarz-p']) {
    for (const res of [28, 56]) {
      const m = generateTpmsLatticeMesh({
        kind,
        mode: 'sheet',
        bounds: [0, 0, 0, 20, 20, 20],
        cellSizeMM: 10,
        isoThreshold: 0.1,
        resolution: [res, res, res],
      });
      const actual = meshSignedVolumeFraction(m);
      assert.ok(
        Math.abs(m.estimatedVolumeFraction - actual) < 1e-4,
        `${kind} res=${res}: estimated ${m.estimatedVolumeFraction} vs actual ${actual}`,
      );
    }
  }
});
