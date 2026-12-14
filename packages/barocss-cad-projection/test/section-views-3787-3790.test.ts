import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BarocssError,
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  extrudeProfileWithHoles,
  kernelDiagnosticOf,
} from '@barocss/cad';
import {
  createBrokenOutSectionView,
  createSteppedSectionView,
  VIEWS,
} from '../src/index.js';

function makeBox(w: number, d: number, h: number, id = 'box'): ReturnType<typeof extrudeProfileWithHoles> {
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    from: 0,
    height: h,
  });
}

function makeCircleSegments(cx: number, cy: number, r: number, sides = 16, reverse = false): { kind: 'line'; start: [number, number] }[] {
  const segs: { kind: 'line'; start: [number, number] }[] = [];
  for (let i = 0; i < sides; i++) {
    const idx = reverse ? (sides - i) % sides : i;
    const a = (2 * Math.PI * idx) / sides;
    segs.push({ kind: 'line', start: [cx + r * Math.cos(a), cy + r * Math.sin(a)] });
  }
  return segs;
}

function makeOffsetBorePlate(): ReturnType<typeof extrudeProfileWithHoles> {
  return extrudeProfileWithHoles({
    id: 'stepped-plate-3787',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [100, 0] },
      { kind: 'line', start: [100, 60] },
      { kind: 'line', start: [0, 60] },
    ],
    holes: [
      makeCircleSegments(25, 20, 6, 16, true),
      makeCircleSegments(75, 42, 6, 16, true),
    ],
    from: 0,
    height: 20,
  });
}

function makeBlindBoreBlock(): ReturnType<typeof booleanAnalytic> {
  const block = makeBox(80, 40, 50, 'blind-bore-block-3790');
  const blindBore = extrudeProfileWithHoles({
    id: 'blind-bore-3790',
    outer: makeCircleSegments(40, 20, 8, 16, false),
    from: 18,
    height: 36,
  });
  return booleanAnalytic(block, blindBore, 'difference');
}

function totalCutVolume(cutSolids: readonly ReturnType<typeof makeBox>[]): number {
  let sum = 0;
  for (const s of cutSolids) {
    const chk = checkBrep(s, { strict: true });
    assert.equal(chk.valid, true, `cut solid must be strictly valid B-Rep: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(s, 1).volume;
    assert.ok(Number.isFinite(vol) && vol > 0, `cut solid must have positive volume, got ${vol}`);
    sum += vol;
  }
  return sum;
}

function visibleCount(proj: { readonly edges: readonly { readonly pieces: readonly { readonly visible: boolean }[] }[] }): number {
  let n = 0;
  for (const e of proj.edges) for (const p of e.pieces) if (p.visible) n++;
  return n;
}

test('1. #3787: createSteppedSectionView viewDirection="right" uses strictly right-handed slabs, conserves exact analytic volume, and produces valid hatches', () => {
  const block = makeBox(100, 60, 20, 'solid-block');
  const path: readonly [number, number][] = [
    [-5, 20],
    [50, 20],
    [50, 42],
    [105, 42],
  ];

  const leftSec = createSteppedSectionView([block], {
    label: 'L',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path,
    viewDirection: 'left',
  });
  const rightSec = createSteppedSectionView([block], {
    label: 'R',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path,
    viewDirection: 'right',
  });

  assert.equal(leftSec.segmentCount, 2);
  assert.equal(rightSec.segmentCount, 2);
  assert.ok(leftSec.hatches.length >= 2);
  assert.ok(rightSec.hatches.length >= 2);
  assert.ok(visibleCount(rightSec.view.projection) > 0, 'right-direction stepped section must have visible HLR edges');
  assert.deepEqual(leftSec.callout.arrowDirection, [0, 1]);
  assert.deepEqual(rightSec.callout.arrowDirection, [0, -1]);

  // Exact closed-form volume conservation:
  // Left retains x in [0,50], y in [20,60] (40,000) + x in [50,100], y in [42,60] (18,000) = 58,000 mm^3
  // Right retains x in [0,50], y in [0,20] (20,000) + x in [50,100], y in [0,42] (42,000) = 62,000 mm^3
  const volLeft = totalCutVolume(leftSec.cutSolids);
  const volRight = totalCutVolume(rightSec.cutSolids);
  assert.ok(Math.abs(volLeft - 58000) < 1e-2, `expected left volume 58000, got ${volLeft}`);
  assert.ok(Math.abs(volRight - 62000) < 1e-2, `expected right volume 62000, got ${volRight}`);
  assert.ok(Math.abs(volLeft + volRight - 100 * 60 * 20) < 1e-2, 'left + right cut volumes must sum to original solid volume');

  // Also verify offset-bore plate with viewDirection: 'right' (both bores bisected -> 4 split hatch regions)
  const plate = makeOffsetBorePlate();
  const plateRight = createSteppedSectionView([plate], {
    label: 'B',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path,
    viewDirection: 'right',
  });
  assert.equal(plateRight.segmentCount, 2);
  assert.ok(plateRight.hatches.length >= 4, `expected >=4 bore-split hatch regions, got ${plateRight.hatches.length}`);
  assert.ok(totalCutVolume(plateRight.cutSolids) > 0);
  const spanX = plateRight.view.projection.max[0] - plateRight.view.projection.min[0];
  assert.ok(Math.abs(spanX - 100) < 1.0, `expected 100 mm span in right stepped section, got ${spanX}`);
});

test('2. #3787: tall-step horizontal path (step height > horizontal span), wide-step vertical path, reversed path, and non-top parentView preserve all cutting segments', () => {
  // 2a. Tall-step horizontal path: horizontal span = 50 mm, vertical step riser = 80 mm (> 50 mm!)
  const tallPlate = makeBox(50, 100, 20, 'tall-plate');
  const tallPath: readonly [number, number][] = [
    [0, 10],
    [25, 10],
    [25, 90],
    [50, 90],
  ];

  const tallLeft = createSteppedSectionView([tallPlate], {
    label: 'T',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path: tallPath,
    viewDirection: 'left',
  });
  const tallRight = createSteppedSectionView([tallPlate], {
    label: 'TR',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path: tallPath,
    viewDirection: 'right',
  });

  assert.equal(tallLeft.segmentCount, 2, 'must keep both horizontal segments and skip 80mm riser');
  assert.equal(tallRight.segmentCount, 2, 'right viewDirection must also keep both horizontal segments');
  assert.ok(tallLeft.hatches.length >= 2);
  assert.ok(tallRight.hatches.length >= 2);
  // Left retains 25*90*20 + 25*10*20 = 50,000; Right retains 25*10*20 + 25*90*20 = 50,000
  const vTallL = totalCutVolume(tallLeft.cutSolids);
  const vTallR = totalCutVolume(tallRight.cutSolids);
  assert.ok(Math.abs(vTallL - 50000) < 1e-2, `expected 50000, got ${vTallL}`);
  assert.ok(Math.abs(vTallR - 50000) < 1e-2, `expected 50000, got ${vTallR}`);

  // 2b. Reversed tall-step horizontal path walking -X
  const reversedTall = createSteppedSectionView([tallPlate], {
    label: 'RV',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path: [[50, 90], [25, 90], [25, 10], [0, 10]],
    viewDirection: 'right',
  });
  assert.equal(reversedTall.segmentCount, 2);
  assert.ok(Math.abs(totalCutVolume(reversedTall.cutSolids) - 50000) < 1e-2);

  // 2c. Wide-step vertical cutting path (horizontal jog 80 mm > vertical span 50 mm!)
  const widePlate = makeBox(100, 50, 20, 'wide-plate');
  const vertSec = createSteppedSectionView([widePlate], {
    label: 'V',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path: [[10, 0], [10, 25], [90, 25], [90, 50]],
    viewDirection: 'right',
  });
  assert.equal(vertSec.segmentCount, 2, 'must keep both vertical cutting segments and skip 80mm horizontal jog');
  assert.ok(vertSec.hatches.length >= 2);
  assert.ok(Math.abs(totalCutVolume(vertSec.cutSolids) - 50000) < 1e-2);

  // 2d. Non-top parentView (VIEWS.front) with viewDirection: 'right'
  const frontBlock = makeBox(80, 40, 50, 'front-block');
  const frontRight = createSteppedSectionView([frontBlock], {
    label: 'F',
    parentViewId: 'front',
    parentView: VIEWS.front,
    path: [[-5, 15], [40, 15], [40, 35], [85, 35]],
    viewDirection: 'right',
  });
  assert.equal(frontRight.segmentCount, 2);
  assert.ok(frontRight.hatches.length >= 2);
  // In front view (right=+X, up=+Z, toward=-Y), right of +X is -Z: retains z in [0,15] for x in [0,40] + z in [0,35] for x in [40,80]
  const expectedFrontVol = (40 * 15 + 40 * 35) * 40; // 80,000 mm^3
  assert.ok(Math.abs(totalCutVolume(frontRight.cutSolids) - expectedFrontVol) < 1e-2);

  // 2e. Degenerate & non-finite path rejections
  assert.throws(
    () => createSteppedSectionView([tallPlate], { path: [[10, 10], [10, 10]] }),
    err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'STEPPED_SECTION_DEGENERATE_PATH',
  );
  assert.throws(
    () => createSteppedSectionView([tallPlate], { path: [[0, 10], [25, 10], [Number.NaN, 90]] }),
    err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'STEPPED_SECTION_DEGENERATE_PATH',
  );
});

test('3. #3790: createBrokenOutSectionView validates depth strictly before adding margin (rejects depthMm <= 0, cutPlaneDepth >= front, non-finite)', () => {
  const block = makeBlindBoreBlock();
  const boundary: readonly [number, number][] = [
    [22, 12],
    [58, 12],
    [60, 46],
    [20, 46],
  ];

  // For VIEWS.front (toward = [0, -1, 0]) on y in [0, 40]: depthRange is [-40, 0], front-most depthRange.max === 0
  const badDepthMmValues = [0, -2, -0.5, 1e-6, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const depthMm of badDepthMmValues) {
    assert.throws(
      () => createBrokenOutSectionView([block], { view: VIEWS.front, boundaryPoints: boundary, depthMm }),
      err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BROKEN_OUT_DEPTH_INVALID',
      `depthMm=${depthMm} must be refused with BROKEN_OUT_DEPTH_INVALID`,
    );
  }

  // cutPlaneDepth at or in front of front-most surface (depthRange.max === 0), including inside the old margin (+2, +4)
  const badCutPlaneDepths = [0, 2, 4, -1e-6, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const cutPlaneDepth of badCutPlaneDepths) {
    assert.throws(
      () => createBrokenOutSectionView([block], { view: VIEWS.front, boundaryPoints: boundary, cutPlaneDepth }),
      err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BROKEN_OUT_DEPTH_INVALID',
      `cutPlaneDepth=${cutPlaneDepth} must be refused with BROKEN_OUT_DEPTH_INVALID`,
    );
  }

  // Non-finite boundary point refusal
  assert.throws(
    () => createBrokenOutSectionView([block], {
      view: VIEWS.front,
      boundaryPoints: [[22, 12], [Number.NaN, 12], [60, 46]],
      depthMm: 15,
    }),
    err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BROKEN_OUT_DEGENERATE_BOUNDARY',
  );

  // Valid positive depthMm = 20 penetrates the solid cleanly, reduces volume, and emits cut-plane hatches
  const origVol = brepMassProperties(block, 1).volume;
  const validByDepth = createBrokenOutSectionView([block], {
    id: 'broken-valid-depth',
    view: VIEWS.front,
    boundaryPoints: boundary,
    depthMm: 20,
  });
  const cutVol = totalCutVolume(validByDepth.cutSolids);
  assert.ok(cutVol < origVol - 100, `broken-out cut must remove material (${cutVol} vs ${origVol})`);
  assert.ok(validByDepth.hatches.length >= 1, 'valid broken-out section must produce cut-plane hatch');
  assert.ok(Math.abs(validByDepth.cutPlaneDepth - (-20)) < 1e-6);

  // Valid explicit cutPlaneDepth strictly behind depthRange.max also succeeds
  const validByPlane = createBrokenOutSectionView([block], {
    id: 'broken-valid-plane',
    view: VIEWS.front,
    boundaryPoints: boundary,
    cutPlaneDepth: -15,
  });
  assert.ok(totalCutVolume(validByPlane.cutSolids) < origVol - 100);
  assert.ok(validByPlane.hatches.length >= 1);

  // Also verify non-zero front surface (VIEWS.top has depthRange.max === 50)
  const topBoundary: readonly [number, number][] = [[20, 10], [60, 10], [60, 30], [20, 30]];
  assert.throws(
    () => createBrokenOutSectionView([block], { view: VIEWS.top, boundaryPoints: topBoundary, cutPlaneDepth: 50 }),
    err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BROKEN_OUT_DEPTH_INVALID',
  );
  assert.throws(
    () => createBrokenOutSectionView([block], { view: VIEWS.top, boundaryPoints: topBoundary, cutPlaneDepth: 52 }),
    err => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BROKEN_OUT_DEPTH_INVALID',
  );
  const validTop = createBrokenOutSectionView([block], {
    id: 'broken-valid-top',
    view: VIEWS.top,
    boundaryPoints: topBoundary,
    depthMm: 15,
  });
  assert.ok(Math.abs(validTop.cutPlaneDepth - 35) < 1e-6);
  assert.ok(totalCutVolume(validTop.cutSolids) < origVol - 100);
  assert.ok(validTop.hatches.length >= 1);
});
