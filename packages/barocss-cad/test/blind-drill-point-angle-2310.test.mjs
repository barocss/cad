import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { blindDrillPointHeight, evaluateCadPart, emptyCadPart, checkBrep, massPropertiesOf } from '../dist/index.js';

describe('blind-drill-hole configurable pointAngle (#2310)', () => {
  it('computes exact cone heights and volumes for 90°, 118° (default), and 135° drill points', () => {
    const r = 4, d = 8, H = 20;
    const h90 = blindDrillPointHeight(r, 90);
    const h118 = blindDrillPointHeight(r);
    const h135 = blindDrillPointHeight(r, 135);
    assert.ok(Math.abs(h90 - r) < 1e-12, `90° cone height must equal radius ${r}, got ${h90}`);
    assert.ok(h90 > h118 && h118 > h135, 'Steeper angle must produce deeper drill point');

    for (const angle of [90, 118, 135, 140]) {
      const snap = evaluateCadPart({
        ...emptyCadPart(),
        features: [
          { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
          { id: 'b1', kind: 'extrude', sketch: 's1', height: H },
          { id: 'd1', kind: 'blind-drill-hole', target: 'b1', face: 'b1.top', center: [15, 15], radius: r, depth: d, ...(angle !== 118 ? { pointAngle: angle } : {}) },
        ],
      });
      const out = snap.outputs[0];
      assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
      const expectedTip = blindDrillPointHeight(r, angle);
      const expectedVol = 30 * 30 * H - Math.PI * r * r * (d + expectedTip / 3);
      const actualVol = massPropertiesOf(out, 1).volume;
      assert.ok(Math.abs(actualVol - expectedVol) < 1e-5, `Angle ${angle}°: expected vol ${expectedVol}, got ${actualVol}`);
    }
  });

  it('rejects out-of-range pointAngle (<60° or >170°)', () => {
    for (const bad of [45, 175]) {
      assert.throws(() => evaluateCadPart({
        ...emptyCadPart(),
        features: [
          { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
          { id: 'b1', kind: 'extrude', sketch: 's1', height: 20 },
          { id: 'd1', kind: 'blind-drill-hole', target: 'b1', face: 'b1.top', center: [15, 15], radius: 4, depth: 8, pointAngle: bad },
        ],
      }), /pointAngle/);
    }
  });
});
