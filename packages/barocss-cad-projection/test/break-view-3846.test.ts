import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BarocssError,
  extrudeProfileWithHoles,
  kernelDiagnosticOf,
  type BrepProjection,
  type ProfileSegmentInput,
} from '@barocss/cad';
import {
  applyBreakView,
  detectAutoCenterlines,
  projectBreps,
  renderPdf,
} from '../src/index.js';

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

test('#3846 applyBreakView translates intact slab edge.circle/ends and nulls clipped/multi-slab metadata across Top and Front views', () => {
  // 1. 200x40x10 mm plate with 3 through-holes along X:
  //    - left hole at x=20 (intact in left slab, shift=0)
  //    - clipped hole at x=60, r=6 (straddles break start=60 -> clipped!)
  //    - right hole at x=180 (intact in right slab, shift=-70 -> moves to x=110)
  const outer: ProfileSegmentInput[] = [
    { kind: 'line', start: [0, 0], end: [200, 0] },
    { kind: 'line', start: [200, 0], end: [200, 40] },
    { kind: 'line', start: [200, 40], end: [0, 40] },
    { kind: 'line', start: [0, 40], end: [0, 0] },
  ];
  const holes: ProfileSegmentInput[][] = [20, 60, 180].map(hx => [
    { kind: 'arc', start: [hx + 6, 20], end: [hx - 6, 20], center: [hx, 20], direction: 'cw' as const },
    { kind: 'arc', start: [hx - 6, 20], end: [hx + 6, 20], center: [hx, 20], direction: 'cw' as const },
  ]);
  const plate = extrudeProfileWithHoles({
    id: 'plate_with_3_holes',
    outer,
    holes,
    from: 0,
    height: 10,
  });

  const topDoc = projectBreps([plate], { view: 'top' });
  const topView = topDoc.views[0];
  const origCirclesByX = topView.projection.edges
    .filter(e => e.circle && Math.abs(e.circle.radius - 6) < 1e-4)
    .map(e => ({ edge: e, origCenter: [...e.circle!.center] as [number, number, number] }));
  assert.ok(origCirclesByX.some(c => Math.abs(c.origCenter[0] - 180) < 1e-4), 'expected right-slab hole at x=180');

  const broken = applyBreakView(topView, {
    orientation: 'vertical',
    start: 60,
    end: 140,
    gap: 10,
    style: 'zigzag',
  });
  assert.equal(broken.totalCollapsedLength, 70);

  // Verify original projection was NOT mutated
  for (const { edge, origCenter } of origCirclesByX) {
    assert.deepEqual(edge.circle!.center, origCenter);
  }

  // Right-slab hole circle.center MUST be translated from x=180 -> x=110 (matching piece.curve.center!)
  const rightCircles = broken.projection.edges.filter(
    e => e.circle && Math.abs(e.circle.radius - 6) < 1e-4 && Math.abs(dot3(e.circle.center, broken.projection.right) - 110) < 1e-4,
  );
  assert.ok(rightCircles.length >= 1, 'expected intact right-slab hole circle.center shifted to x=110');
  for (const rc of rightCircles) {
    for (const p of rc.pieces) {
      if (p.curve.kind === 'arc') {
        assert.ok(Math.abs(p.curve.center[0] - 110) < 1e-4);
        assert.ok(Math.abs(dot3(rc.circle!.center, broken.projection.right) - p.curve.center[0]) < 1e-6);
        assert.ok(Math.abs(dot3(rc.circle!.center, broken.projection.up) - p.curve.center[1]) < 1e-6);
      }
    }
  }

  // Zero stale circle.center left at x=180 or clipped x=60!
  const staleAt180 = broken.projection.edges.filter(
    e => e.circle && Math.abs(dot3(e.circle.center, broken.projection.right) - 180) < 1e-3,
  );
  assert.equal(staleAt180.length, 0, 'no stale pre-break circle.center at x=180');
  const staleClippedAt60 = broken.projection.edges.filter(
    e => e.circle && Math.abs(dot3(e.circle.center, broken.projection.right) - 60) < 1e-3,
  );
  assert.equal(staleClippedAt60.length, 0, 'clipped hole at x=60 must have circle === null');

  // Auto-centerlines & PDF output must place hole centerlines at x=20 and x=110 (never stale x=180)
  const centerlines = detectAutoCenterlines(broken.projection);
  assert.ok(centerlines.some(cl => Math.abs(0.5 * (cl.a[0] + cl.b[0]) - 20) < 1e-3), 'left hole centerline at x=20');
  assert.ok(centerlines.some(cl => Math.abs(0.5 * (cl.a[0] + cl.b[0]) - 110) < 1e-3), 'right hole centerline at x=110');
  assert.equal(
    centerlines.some(cl => Math.abs(0.5 * (cl.a[0] + cl.b[0]) - 180) < 1e-3),
    false,
    'no stale centerline at x=180',
  );
  const pdf = renderPdf({ views: [broken], diagnostics: [] }, { includeAutoCenterlines: true });
  assert.ok(pdf.bytes.byteLength > 200);

  // Spanning edges (splitting across left & right slabs) must have ends === null;
  // intact right-slab vertical edge at x=200 must have ends shifted to x=130!
  const rightVertEdges = broken.projection.edges.filter(
    e => e.kind === 'line' && e.ends !== null && Math.abs(dot3(e.ends[0], broken.projection.right) - 130) < 1e-4,
  );
  assert.ok(rightVertEdges.length >= 1, 'intact right-slab edge ends must shift from x=200 to x=130');
  const staleEndsAt200 = broken.projection.edges.filter(
    e => e.ends !== null && (
      Math.abs(dot3(e.ends[0], broken.projection.right) - 200) < 1e-3
      || Math.abs(dot3(e.ends[1], broken.projection.right) - 200) < 1e-3
    ),
  );
  assert.equal(staleEndsAt200.length, 0, 'no stale ends at x=200');

  // 2. Front view (right=[1,0,0], up=[0,0,1]) with horizontal break along view Y (3D Z axis):
  //    Verify shiftPoint3D translates along projection.up ([0,0,1]), NOT world Y!
  const syntheticFront: BrepProjection = {
    right: [1, 0, 0],
    up: [0, 0, 1],
    toward: [0, -1, 0],
    min: [0, 0],
    max: [40, 200],
    edges: [
      {
        name: 'upper_hole',
        kind: 'circle',
        ends: null,
        circle: { center: [20, 5, 180], radius: 5, normal: [0, -1, 0], full: true, sweep: 2 * Math.PI },
        cylinder: { origin: [20, 5, 180], axis: [0, 1, 0], radius: 5 },
        pieces: [{ visible: true, curve: { kind: 'arc', center: [20, 180], u: [5, 0], v: [0, 5], t0: 0, t1: 2 * Math.PI } }],
      },
      {
        name: 'spanning_side',
        kind: 'line',
        ends: [[0, 0, 0], [0, 0, 200]],
        circle: null,
        cylinder: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10 },
        pieces: [{ visible: true, curve: { kind: 'line', a: [0, 0], b: [0, 200] } }],
      },
      {
        name: 'upper_cap',
        kind: 'line',
        ends: [[0, 5, 200], [40, 5, 200]],
        circle: null,
        pieces: [{ visible: true, curve: { kind: 'line', a: [0, 200], b: [40, 200] } }],
      },
    ],
  };

  const brokenFront = applyBreakView(syntheticFront, {
    orientation: 'horizontal',
    start: 60,
    end: 140,
    gap: 10,
  });
  const upperHole = brokenFront.projection.edges.find(e => e.name === 'upper_hole')!;
  assert.ok(upperHole.circle);
  assert.deepEqual(upperHole.circle.center, [20, 5, 110]);
  assert.deepEqual(upperHole.cylinder?.origin, [20, 5, 110]);
  const spanningSide = brokenFront.projection.edges.find(e => e.name === 'spanning_side')!;
  assert.equal(spanningSide.ends, null);
  assert.equal(spanningSide.circle, null);
  assert.equal(spanningSide.cylinder, undefined);
  const upperCap = brokenFront.projection.edges.find(e => e.name === 'upper_cap')!;
  assert.deepEqual(upperCap.ends, [[0, 5, 130], [40, 5, 130]]);
});

test('#3846 normalizeBreakOptions rejects NaN, Infinity, and negative overhang/amplitude with BREAK_VIEW_OPTION_INVALID', () => {
  const proj: BrepProjection = {
    right: [1, 0, 0],
    up: [0, 1, 0],
    toward: [0, 0, 1],
    min: [0, 0],
    max: [100, 20],
    edges: [
      {
        name: 'e0',
        kind: 'line',
        ends: [[0, 0, 0], [100, 0, 0]],
        circle: null,
        pieces: [{ visible: true, curve: { kind: 'line', a: [0, 0], b: [100, 0] } }],
      },
    ],
  };

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.01]) {
    assert.throws(
      () => applyBreakView(proj, { start: 30, end: 70, overhang: bad }),
      (err: unknown) => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BREAK_VIEW_OPTION_INVALID',
      `overhang=${String(bad)} must throw BREAK_VIEW_OPTION_INVALID`,
    );
    assert.throws(
      () => applyBreakView(proj, { start: 30, end: 70, amplitude: bad }),
      (err: unknown) => err instanceof BarocssError && kernelDiagnosticOf(err)?.diagnosticCode === 'BREAK_VIEW_OPTION_INVALID',
      `amplitude=${String(bad)} must throw BREAK_VIEW_OPTION_INVALID`,
    );
  }

  // Zero overhang & zero amplitude are valid boundary inputs
  const zeroOpt = applyBreakView(proj, { start: 30, end: 70, overhang: 0, amplitude: 0 });
  assert.ok(Number.isFinite(zeroOpt.projection.min[0]) && Number.isFinite(zeroOpt.projection.max[0]));
  assert.ok(Number.isFinite(zeroOpt.projection.min[1]) && Number.isFinite(zeroOpt.projection.max[1]));
});
