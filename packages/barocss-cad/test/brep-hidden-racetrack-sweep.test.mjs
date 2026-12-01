import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, projectBrepHiddenLines } from '../dist/index.js';

const TOP = { toward: [0, 0, 1], up: [0, 1, 0] };
const BOTTOM = { toward: [0, 0, -1], up: [0, 1, 0] };

function rail({ length = 36, radius = 10, offset = 0, backwards = false, place = p => p, gauge = 1 } = {}) {
  const a = length / 2, r = radius, w = Math.SQRT1_2;
  const spans = [
    [[-a, -r, 0], [0, -r, 0], [a, -r, 0], 1],
    [[a, -r, 0], [a + r, -r, 0], [a + r, 0, 0], w],
    [[a + r, 0, 0], [a + r, r, 0], [a, r, 0], w],
    [[a, r, 0], [0, r, 0], [-a, r, 0], 1],
    [[-a, r, 0], [-a - r, r, 0], [-a - r, 0, 0], w],
    [[-a - r, 0, 0], [-a - r, -r, 0], [-a, -r, 0], w],
  ];
  const ordered = [...spans.slice(offset), ...spans.slice(0, offset)];
  if (backwards) ordered.reverse().forEach(span => { [span[0], span[2]] = [span[2], span[0]]; });
  return {
    degree: 2,
    knots: [-2, -2, -2, -1, -1, .2, .2, .7, .7, 2, 2, 4, 4, 7, 7, 7],
    controlPoints: [...ordered.flatMap(span => span.slice(0, 2)), ordered.at(-1)[2]].map(place),
    weights: [...ordered.flatMap(span => [gauge, gauge * span[3]]), gauge],
  };
}

function sweepDoc(path, radius = 2, section = {}) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'disk', kind: 'sketch', profile: 'circle', center: [0, 0], radius, ...section },
      { id: 'w', kind: 'sweep-curve', sketch: 'disk', path, mode: 'exact' },
    ],
  };
}

function rectDoc(path, radial = 2, axial = 1) {
  return sweepDoc(path, 2, {
    profile: 'rectangle',
    min: [4 - radial, 7 - axial],
    max: [4 + radial, 7 + axial],
    plane: { origin: [3, 2, 1], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    sideTags: { outer: ['low', 'right', 'high', 'left'] },
  });
}

const hole = (radius, center = [0, 0]) => [{ kind: 'arc', center, start: [center[0], center[1] + radius], direction: 'cw' }];

function box(minX, maxX, minY, maxY, minZ, maxZ) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [maxX, maxY] },
      { id: 'b', kind: 'extrude', sketch: 's', from: minZ, height: maxZ - minZ },
    ],
  }).outputs[0].brep;
}

function samplePiece2D(curve) {
  if (curve.kind === 'line') return [curve.a, curve.b];
  if (curve.kind === 'polyline') return curve.points;
  const pts = [];
  for (let i = 0; i <= 32; i++) {
    const t = curve.t0 + (curve.t1 - curve.t0) * i / 32;
    pts.push([
      curve.center[0] + curve.u[0] * Math.cos(t) + curve.v[0] * Math.sin(t),
      curve.center[1] + curve.u[1] * Math.cos(t) + curve.v[1] * Math.sin(t),
    ]);
  }
  return pts;
}

function classifyOuterSemicircles(proj, length, outerRadius = 12) {
  const cx = length / 2;
  const visible = [];
  const hidden = [];
  for (const edge of proj.edges) {
    for (const piece of edge.pieces) {
      if (piece.ink === false) continue;
      const pts = samplePiece2D(piece.curve);
      if (!pts.length) continue;
      const rightOuter = pts.every(([x, y]) => x >= cx - 0.05 && Math.abs(Math.hypot(x - cx, y) - outerRadius) <= 0.05);
      const leftOuter = pts.every(([x, y]) => x <= -cx + 0.05 && Math.abs(Math.hypot(x + cx, y) - outerRadius) <= 0.05);
      if (!rightOuter && !leftOuter) continue;
      const side = rightOuter ? 'R' : 'L';
      const cX = rightOuter ? cx : -cx;
      const a0 = Math.atan2(pts[0][1], pts[0][0] - cX) * 180 / Math.PI;
      const a1 = Math.atan2(pts.at(-1)[1], pts.at(-1)[0] - cX) * 180 / Math.PI;
      let span = Math.abs(a1 - a0);
      if (span > 180) span = 360 - span;
      const entry = { edge: edge.name, kind: piece.curve.kind, side, a0, a1, span };
      if (piece.visible) visible.push(entry);
      else hidden.push(entry);
    }
  }
  return { visible, hidden };
}

test('exact closed racetrack sweep Top/Bottom views keep both outer semicircles continuous analytic arcs across q8/12/24 (#784)', () => {
  for (const length of [36, 30]) {
    for (const [label, section, expectedHiddenPieces] of [
      ['solid', {}, 0],
      ['R1 bore', { holes: [hole(1)] }, 8],
      ['R1.5 bore', { holes: [hole(1.5)] }, 8],
    ]) {
      const brep = evaluateCadPart(sweepDoc(rail({ length }), 2, section)).outputs[0].brep;
      assert.equal(checkBrep(brep, { strict: true }).valid, true, `${length}mm ${label} strict B-rep`);
      const before = JSON.stringify(brep);

      for (const view of [TOP, BOTTOM]) {
        for (const q of [8, 12, 24]) {
          const proj = projectBrepHiddenLines([brep], view, { segmentsPerQuarter: q });
          const outer = classifyOuterSemicircles(proj, length, 12);
          assert.equal(outer.hidden.length, 0, `${length}mm ${label} q=${q}: unobstructed outer arcs must have zero hidden segments`);
          assert.equal(outer.visible.length, 2, `${length}mm ${label} q=${q}: expected exactly 2 visible outer semicircles without duplicate polylines`);
          assert.ok(outer.visible.every(p => p.kind === 'arc' && Math.abs(p.span - 180) < 1e-6),
            `${length}mm ${label} q=${q}: outer semicircles must be exact 180° analytic arcs`);

          // Zero duplicate marched polylines anywhere on the axial projection (both visible and hidden bore bends).
          const polylines = proj.edges.flatMap(e => e.pieces.filter(p => p.ink !== false && p.curve.kind === 'polyline'));
          assert.equal(polylines.length, 0, `${length}mm ${label} q=${q}: certified circular silhouettes must not emit duplicate marched polylines`);

          // Genuine hidden bore contours remain properly hidden (4 straight lines + 4 exact 180° analytic arcs).
          const allHidden = proj.edges.flatMap(e => e.pieces.filter(p => !p.visible && p.ink !== false));
          assert.equal(allHidden.length, expectedHiddenPieces, `${length}mm ${label} q=${q}: hidden bore count`);
          if (expectedHiddenPieces > 0) {
            assert.equal(allHidden.filter(p => p.curve.kind === 'arc').length, 4);
            assert.equal(allHidden.filter(p => p.curve.kind === 'line').length, 4);
          }
        }
      }
      assert.equal(JSON.stringify(brep), before, 'input B-rep must not be mutated');
    }
  }
});

test('racetrack sweep distinguishes a genuine foreground box occluder from a rear box across q8/12/24 (#784)', () => {
  const brep = evaluateCadPart(sweepDoc(rail({ length: 36 }), 2, {})).outputs[0].brep;
  const frontBox = box(27.5, 29.5, 5, 6, 3, 4);
  const rearBox = box(27.5, 29.5, 5, 6, -4, -3);
  const analyticLo = Math.asin(5 / 12) * 180 / Math.PI; // 24.6243°
  const analyticHi = Math.asin(6 / 12) * 180 / Math.PI; // 30.0000°

  for (const q of [8, 12, 24]) {
    const frontProj = projectBrepHiddenLines([brep, frontBox], TOP, { segmentsPerQuarter: q });
    const frontOuter = classifyOuterSemicircles(frontProj, 36, 12);
    assert.equal(frontOuter.hidden.length, 1, `frontBox q=${q}: expected exactly 1 hidden outer arc segment`);
    assert.equal(frontOuter.visible.length, 3, `frontBox q=${q}: expected 3 visible outer arc segments (2 right + 1 left)`);
    assert.equal(frontOuter.hidden[0].kind, 'arc');
    assert.equal(frontOuter.hidden[0].side, 'R');
    const lo = Math.min(frontOuter.hidden[0].a0, frontOuter.hidden[0].a1);
    const hi = Math.max(frontOuter.hidden[0].a0, frontOuter.hidden[0].a1);
    assert.ok(Math.abs(lo - analyticLo) < 0.1, `frontBox q=${q}: hidden start ${lo} vs ${analyticLo}`);
    assert.ok(Math.abs(hi - analyticHi) < 0.1, `frontBox q=${q}: hidden end ${hi} vs ${analyticHi}`);

    const rearProj = projectBrepHiddenLines([brep, rearBox], TOP, { segmentsPerQuarter: q });
    const rearOuter = classifyOuterSemicircles(rearProj, 36, 12);
    assert.equal(rearOuter.hidden.length, 0, `rearBox q=${q}: rear box must not hide outer semicircle`);
    assert.equal(rearOuter.visible.length, 2, `rearBox q=${q}: rear box must leave 2 clean visible outer arcs`);
  }
});

test('racetrack sweep outer arcs stay invariant across rail offset, direction, 3D placement and large bend radius (#784)', () => {
  for (const offset of [0, 1, 2, 3, 4, 5]) {
    for (const backwards of [false, true]) {
      const brep = evaluateCadPart(sweepDoc(rail({ length: 36, offset, backwards, gauge: 3 }), 2, {})).outputs[0].brep;
      const proj = projectBrepHiddenLines([brep], TOP, { segmentsPerQuarter: 12 });
      const outer = classifyOuterSemicircles(proj, 36, 12);
      assert.equal(outer.hidden.length, 0, `offset=${offset} backwards=${backwards}: zero hidden`);
      assert.equal(outer.visible.length, 2, `offset=${offset} backwards=${backwards}: 2 visible arcs`);
      assert.ok(outer.visible.every(p => p.kind === 'arc'));
    }
  }

  // Oblique 3D rigid placement viewed along its exact binormal.
  const place = ([x, y]) => [13 + .6 * x - .48 * y, -7 + .8 * x + .36 * y, 4 + .8 * y];
  const placed = evaluateCadPart(sweepDoc(rail({ length: 36, place, gauge: 3 }), 2, {})).outputs[0].brep;
  const placedProj = projectBrepHiddenLines([placed], { toward: [.64, -.48, .6], up: [-.48, .36, .8] }, { segmentsPerQuarter: 12 });
  assert.equal(placedProj.edges.flatMap(e => e.pieces.filter(p => !p.visible && p.ink !== false)).length, 0);
  assert.equal(placedProj.edges.flatMap(e => e.pieces.filter(p => p.ink !== false && p.curve.kind === 'polyline')).length, 0);
  assert.equal(placedProj.edges.flatMap(e => e.pieces.filter(p => p.visible && p.ink !== false && p.curve.kind === 'arc')).length, 4);

  // Large bend radius where unguarded boundary normal roundoff previously shattered into 90+ polyline scraps.
  const largeR = evaluateCadPart(sweepDoc(rail({ length: 36, radius: 100 }), 2, {})).outputs[0].brep;
  const largeProj = projectBrepHiddenLines([largeR], TOP, { segmentsPerQuarter: 12 });
  assert.equal(largeProj.edges.flatMap(e => e.pieces.filter(p => !p.visible && p.ink !== false)).length, 0);
  assert.equal(largeProj.edges.flatMap(e => e.pieces.filter(p => p.ink !== false && p.curve.kind === 'polyline')).length, 0);
  const largeOuter = classifyOuterSemicircles(largeProj, 36, 102);
  assert.equal(largeOuter.visible.length, 2);
  assert.equal(largeOuter.hidden.length, 0);
});

test('filled rectangular racetrack control and oblique racetrack view remain intact (#784)', () => {
  for (const length of [30, 36]) {
    const rect = evaluateCadPart(rectDoc(rail({ length }))).outputs[0].brep;
    assert.equal(checkBrep(rect, { strict: true }).valid, true);
    for (const q of [8, 12, 24]) {
      const proj = projectBrepHiddenLines([rect], TOP, { segmentsPerQuarter: q });
      const outer = classifyOuterSemicircles(proj, length, 12);
      assert.equal(outer.hidden.length, 0, `rect ${length}mm q=${q}: zero hidden outer arcs`);
      assert.equal(outer.visible.length, 2, `rect ${length}mm q=${q}: 2 visible analytic outer arcs`);
      assert.ok(outer.visible.every(p => p.kind === 'arc'));
    }
  }

  // Oblique isometric view still produces genuine interior torus silhouettes.
  const brep = evaluateCadPart(sweepDoc(rail({ length: 36 }), 2, {})).outputs[0].brep;
  const iso = projectBrepHiddenLines([brep], { toward: [1, -1, 1], up: [0, 0, 1] }, { segmentsPerQuarter: 12 });
  const isoSil = iso.edges.flatMap(e => e.pieces.filter(p => p.visible && p.ink !== false && p.curve.kind === 'polyline'));
  assert.ok(isoSil.length > 0, 'oblique views must retain genuine interior torus silhouettes');
});
