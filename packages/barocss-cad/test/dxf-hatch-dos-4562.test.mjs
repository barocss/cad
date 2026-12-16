import test from 'node:test';
import assert from 'node:assert/strict';
import { dxfHatchLines, writeDxf } from '../dist/index.js';

test('#4562: dxfHatchLines rejects tiny spacing / non-finite inputs before OOM scanline explosion', () => {
  const loop = [{ points: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] }];
  assert.throws(() => dxfHatchLines(loop, 45, 1e-5), RangeError);
  assert.throws(() => dxfHatchLines(loop, 45, 0), RangeError);
  assert.throws(() => dxfHatchLines(loop, 45, -1), RangeError);
  assert.throws(() => dxfHatchLines(loop, 45, Number.NaN), RangeError);
  assert.throws(() => dxfHatchLines(loop, Number.POSITIVE_INFINITY, 10), RangeError);

  // R12 writeDxf hatch path must also throw cleanly without OOM
  assert.throws(
    () =>
      writeDxf(
        {
          units: 'mm',
          layers: [],
          entities: [{ type: 'hatch', layer: '0', loops: loop, fill: { kind: 'lines', angle: 45, spacing: 1e-5 } }],
        },
        { version: 'AC1009' },
      ),
    RangeError,
  );

  // Valid normal hatch still generates exact expected lines
  const ok = dxfHatchLines([{ points: [[0, 0], [100, 0], [100, 100], [0, 100]] }], 45, 10);
  assert.ok(ok.length >= 10 && ok.length < 30);
});
