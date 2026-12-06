import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePickPixel } from '../src/viewport/pickPixelCoords';

test('#853 resolvePickPixel aligns floating-point projected witnesses with CSS pointer coordinates across DPRs', () => {
  // Exact #853 witness: projected world point (458.99999999999994, 515) vs CSS pointer (459, 515) at DPR 1.
  const projected = resolvePickPixel(458.99999999999994, 515, 1000, 1000, 1000, 1000);
  const pointer = resolvePickPixel(459, 515, 1000, 1000, 1000, 1000);
  assert.equal(projected.px, pointer.px);
  assert.equal(projected.py, pointer.py);
  assert.equal(projected.px, 459);
  assert.equal(projected.py, 484);
  assert.equal(projected.inBounds, true);

  // Verify independent dprX/dprY and exact WebGL pixel-center NDC across fractional & integer DPRs.
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    const clientW = 1440;
    const clientH = 999;
    const fbW = Math.round(clientW * dpr);
    const fbH = Math.round(clientH * dpr);
    const a = resolvePickPixel(720 - 1e-12, 500 - 1e-12, clientW, clientH, fbW, fbH);
    const b = resolvePickPixel(720, 500, clientW, clientH, fbW, fbH);
    assert.equal(a.px, b.px, `dpr=${dpr} px mismatch`);
    assert.equal(a.py, b.py, `dpr=${dpr} py mismatch`);
    assert.ok(Math.abs(b.sampleNdcX - (2 * (b.px + 0.5) / fbW - 1)) < 1e-12);
    assert.ok(Math.abs(b.sampleNdcY - (2 * (b.py + 0.5) / fbH - 1)) < 1e-12);
  }
});
