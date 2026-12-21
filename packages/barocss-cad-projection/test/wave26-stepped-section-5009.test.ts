import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, kernelDiagnosticOf, revolveProfile } from '@barocss/cad';
import { createSteppedSectionView } from '../src/index.js';

function makeRevolvedFrustumCone() {
  return revolveProfile({
    id: 'cone',
    profile: [
      { kind: 'line', start: [1, 0], end: [16, 0] },
      { kind: 'line', start: [16, 0], end: [6, 24] },
      { kind: 'line', start: [6, 24], end: [1, 24] },
      { kind: 'line', start: [1, 24], end: [1, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

test('1. #5009: createSteppedSectionView rejects non-orthogonal slanted path instead of silently snapping to empty hatches', () => {
  const cone = makeRevolvedFrustumCone();

  assert.throws(
    () =>
      createSteppedSectionView([cone], {
        label: 'A',
        parentViewId: 'top',
        path: [[-35, -8], [0, 0], [0, 28]],
        material: 'steel',
      }),
    (err) =>
      err instanceof BarocssError &&
      kernelDiagnosticOf(err)?.diagnosticCode === 'STEPPED_SECTION_NON_ORTHOGONAL_PATH',
  );
});

test('2. #5009: createSteppedSectionView supports slanted orthogonal stepped cutting paths with non-empty hatches matching cutSolids', () => {
  const cone = makeRevolvedFrustumCone();

  // Build an exact rotated orthogonal stepped path (angle = atan2(1, 4) ≈ 14.04°) passing through the cone (Y in [0, 24]):
  // u = (4, 1) / sqrt(17), leftV = (-1, 4) / sqrt(17)
  // Segment 0: from (-20, 4) to (-4, 8)  -> delta = (16, 4) = 4 * (4, 1)  (along u)
  // Riser 1:   from (-4, 8) to (-5, 12)  -> delta = (-1, 4)               (along leftV, exact 90°)
  // Segment 2: from (-5, 12) to (19, 18) -> delta = (24, 6) = 6 * (4, 1)  (along u)
  const slanted = createSteppedSectionView([cone], {
    label: 'B',
    parentViewId: 'top',
    path: [[-20, 4], [-4, 8], [-5, 12], [19, 18]],
    material: 'steel',
  });

  assert.ok(slanted.cutSolids.length > 0, 'expected non-empty cutSolids');
  assert.ok(slanted.view.projection.edges.length > 0, 'expected projected edges');
  const hatchLoops = slanted.hatches.flatMap((h) => h.loops);
  assert.ok(
    hatchLoops.length > 0,
    `expected non-empty hatch loops for slanted stepped section, got ${hatchLoops.length}`,
  );
  assert.equal(slanted.segmentCount, 2, 'expected both slanted cutting segments to intersect the cone');
});

test('3. #5009: axis-aligned stepped section paths remain unchanged with valid hatches', () => {
  const cone = makeRevolvedFrustumCone();

  const sec = createSteppedSectionView([cone], {
    label: 'C',
    parentViewId: 'top',
    path: [[-35, 6], [0, 6], [0, 28]],
    material: 'steel',
  });

  assert.ok(sec.cutSolids.length > 0);
  assert.ok(sec.hatches.flatMap((h) => h.loops).length > 0);
});
