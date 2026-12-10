import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  untrimSurfaceSheet,
} from '../dist/index.js';

const evalOut = (features, id) => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  const out = res.outputs.find(o => o.id === id);
  assert.ok(out, `expected output "${id}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  return out;
};

describe('Surface -> Edit -> Untrim (#2548)', () => {
  it('removes internal hole trim loops on a sheet face and solid face, and restores full underlying surface domain in mode=all', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'hole', kind: 'hole', target: 'plate', face: 'plate.top', center: [30, 20], radius: 7 },
    ];

    // 1. Offset top face (distance 0) -> single-face open sheet with 1 circular hole inner loop
    const topSheet = evalOut([
      ...base,
      { id: 'top_sheet', kind: 'offset-surface', target: 'hole', faces: ['plate.top'], distance: 0 },
    ], 'top_sheet');
    assert.equal(topSheet.brep.loops.filter(l => l.kind === 'inner').length, 1, 'top sheet should have 1 inner hole loop');

    // 2. Untrim (mode: 'internal') on sheet removes the circular hole loop cleanly
    const untrimmedInternal = evalOut([
      ...base,
      { id: 'top_sheet', kind: 'offset-surface', target: 'hole', faces: ['plate.top'], distance: 0 },
      { id: 'untrimmed_internal', kind: 'untrim-surface', target: 'top_sheet', mode: 'internal' },
    ], 'untrimmed_internal');
    assert.equal(checkBrep(untrimmedInternal.brep, { strict: true }).valid, true);
    assert.equal(untrimmedInternal.brep.loops.filter(l => l.kind === 'inner').length, 0, 'inner loop removed');
    assert.equal(untrimmedInternal.untrimSurface?.mode, 'internal');
    assert.equal(untrimmedInternal.untrimSurface?.removedInnerLoopCount, 1);
    assert.equal(untrimmedInternal.untrimSurface?.untrimmedFaceCount, 1);

    // 3. Direct Untrim on a solid face extracts a clean untrimmed sheet without requiring Unstitch first
    const fromSolid = evalOut([
      ...base,
      { id: 'untrimmed_from_solid', kind: 'untrim-surface', target: 'hole', faces: ['plate.top'], mode: 'internal' },
    ], 'untrimmed_from_solid');
    assert.equal(checkBrep(fromSolid.brep, { strict: true }).valid, true);
    assert.equal(fromSolid.brep.bodies[0].kind, 'sheet');
    assert.equal(fromSolid.brep.loops.filter(l => l.kind === 'inner').length, 0);

    // 4. Trim sheet in half (X <= 30), then Untrim (mode: 'all') restores the full underlying surface domain (X: 0..60)
    const trimmed = evalOut([
      ...base,
      { id: 'top_sheet', kind: 'offset-surface', target: 'hole', faces: ['plate.top'], distance: 0 },
      { id: 'untrimmed_internal', kind: 'untrim-surface', target: 'top_sheet', mode: 'internal' },
      { id: 'trimmed', kind: 'trim-surface', target: 'untrimmed_internal', tool: { kind: 'plane', origin: [30, 20, 8], normal: [1, 0, 0] }, keep: 'negative' },
    ], 'trimmed');
    const trimmedMaxX = Math.max(...trimmed.brep.vertices.map(v => v.point[0]));
    assert.ok(Math.abs(trimmedMaxX - 30) < 0.05, `expected trimmed maxX ≈ 30, got ${trimmedMaxX}`);

    const untrimmedAll = evalOut([
      ...base,
      { id: 'top_sheet', kind: 'offset-surface', target: 'hole', faces: ['plate.top'], distance: 0 },
      { id: 'untrimmed_internal', kind: 'untrim-surface', target: 'top_sheet', mode: 'internal' },
      { id: 'trimmed', kind: 'trim-surface', target: 'untrimmed_internal', tool: { kind: 'plane', origin: [30, 20, 8], normal: [1, 0, 0] }, keep: 'negative' },
      { id: 'untrimmed_all', kind: 'untrim-surface', target: 'trimmed', mode: 'all' },
    ], 'untrimmed_all');
    assert.equal(checkBrep(untrimmedAll.brep, { strict: true }).valid, true);
    assert.equal(untrimmedAll.untrimSurface?.mode, 'all');
    const restoredMaxX = Math.max(...untrimmedAll.brep.vertices.map(v => v.point[0]));
    assert.ok(restoredMaxX > 59.5, `expected mode=all to restore underlying domain up to X≈60, got ${restoredMaxX}`);

    // 5. Refuses internal mode when no inner holes exist
    assert.throws(
      () => untrimSurfaceSheet({ brep: untrimmedInternal.brep, mode: 'internal' }),
      /no internal hole trim loops/i,
    );
  });
});
