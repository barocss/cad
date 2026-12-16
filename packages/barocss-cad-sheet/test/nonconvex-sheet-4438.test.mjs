import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '@barocss/cad';
import * as sheet from '../dist/index.js';

sheet.registerCadSheetOperations();

describe('Non-convex sheet metal blank concave inner edges (#4438)', () => {
  const baseFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [100, 0], [100, 40], [40, 40], [40, 100], [0, 100]] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.33 },
  ];

  it('supports sheet-flange, sheet-hem, sheet-jog, sheet-bend, and segmented flange on concave inner edges of an L-plate', () => {
    const cases = [
      { id: 'f1', kind: 'sheet-flange', target: 'base', edge: 'base.side2|base.top', length: 20, angle: 90, offsets: [10, 10], relief: { kind: 'rectangular', width: 2, depth: 3 } },
      { id: 'f2', kind: 'sheet-flange', target: 'base', edge: 'base.side3|base.top', length: 20, angle: 90, offsets: [10, 10], relief: { kind: 'rectangular', width: 2, depth: 3 } },
      { id: 'h1', kind: 'sheet-hem', target: 'base', edge: 'base.side2|base.top', hemType: 'open', length: 10, gap: 2, offsets: [10, 10] },
      { id: 'j1', kind: 'sheet-jog', target: 'base', edge: 'base.side2|base.top', offset: 10, length: 15, angle: 90, offsets: [10, 10] },
      { id: 'b1', kind: 'sheet-bend', target: 'base', edge: 'base.side2|base.top', distance: 12, angle: 90, offsets: [10, 10] },
      { id: 'm1', kind: 'sheet-flange', target: 'base', edge: 'base.side2|base.top', segments: [{ from: 0.2, to: 0.8, length: 20, angle: 90 }], relief: { kind: 'rectangular', width: 2, depth: 3 } },
    ];

    for (const feat of cases) {
      const res = cad.evaluateCadPart({ ...cad.emptyCadPart(), features: [...baseFeatures, feat] });
      const part = res.outputs[0];
      assert.ok(part?.brep, `${feat.id}: expected brep output`);
      assert.equal(cad.checkBrep(part.brep, { strict: true }).valid, true, `${feat.id}: strict check failed`);
      assert.ok((part.sheet?.bends?.length ?? 0) >= 1, `${feat.id}: expected >= 1 bend in sheet report`);
    }
  });
});
