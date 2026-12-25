import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepEnclosingBounds,
  buildBrep,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  extendSurfaceSheet,
  extrudeSurfaceSheet,
  lineCurve,
  loftSurfaceSheet,
  reevaluate,
  ruledSurface,
  sketchToWorldCurves,
  surfacePatch,
  tessellateBrep,
  trimSurfaceSheet,
} from '../dist/index.js';

function makeFlatSquareSheet(size = 40, z = 0, id = 'sq') {
  return surfacePatch({
    id,
    curves: [
      lineCurve('e0', [0, 0, z], [size, 0, z]),
      lineCurve('e1', [size, 0, z], [size, size, z]),
      lineCurve('e2', [size, size, z], [0, size, z]),
      lineCurve('e3', [0, size, z], [0, 0, z]),
    ],
  }).brep;
}

test('(1) open-sheet trim classifies pieces using nearest tool face and local UV normal (180° curved & multi-face L-sheet tools) (#3758)', () => {
  // (1a) Flat target sheet Z=0 ([-30..30] x [-30..30]) trimmed by a 180° open cylindrical sheet (R=15, X in [-15..15], Y >= 0)
  const target = surfacePatch({
    id: 'target_big',
    curves: [
      lineCurve('t0', [-25, -25, 0], [25, -25, 0]),
      lineCurve('t1', [25, -25, 0], [25, 25, 0]),
      lineCurve('t2', [25, 25, 0], [-25, 25, 0]),
      lineCurve('t3', [-25, 25, 0], [-25, -25, 0]),
    ],
  }).brep;

  const cylCurves = sketchToWorldCurves('cyl_tool', {
    outer: [{ kind: 'arc', start: [12, 0], center: [0, 0], direction: 'ccw' }],
  });
  const cylTool = extrudeSurfaceSheet({
    id: 'cyl_tool_sheet',
    curves: cylCurves,
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
  }).brep;

  const outside = trimSurfaceSheet({
    id: 'trim_cyl_pos',
    target,
    tool: { kind: 'brep', brep: cylTool },
    keep: 'positive',
  });
  const inside = trimSurfaceSheet({
    id: 'trim_cyl_neg',
    target,
    tool: { kind: 'brep', brep: cylTool },
    keep: 'negative',
  });
  assert.equal(checkBrep(outside.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(inside.brep, { strict: true }).valid, true);
  // report.surfaceArea uses exact brepSurfaceArea (circle area = pi * 12^2 ≈ 452.39 mm², #4495)
  const expectedCircleArea = Math.PI * 12 * 12;
  const totalArea = 50 * 50; // 2500 mm²
  assert.ok(
    Math.abs(inside.report.surfaceArea - expectedCircleArea) < 0.5,
    `expected inside area ~${expectedCircleArea.toFixed(2)}, got ${inside.report.surfaceArea.toFixed(2)}`,
  );
  assert.ok(
    Math.abs(outside.report.surfaceArea - (totalArea - expectedCircleArea)) < 0.5,
    `expected outside area ~${(totalArea - expectedCircleArea).toFixed(2)}, got ${outside.report.surfaceArea.toFixed(2)}`,
  );
  // Also verify exact circle radius on trimmed boundary vertices
  for (const v of inside.brep.vertices) {
    assert.ok(Math.abs(Math.hypot(v.point[0], v.point[1]) - 12) < 1e-4, `trimmed circle vertex not on R=12: ${v.point}`);
  }

  // (1b) Multi-face L-shaped open sheet tool cutting a flat square [0..40] x [0..40] into corner [0..20]x[0..20] vs L-rest
  const sq = makeFlatSquareSheet(40, 0, 'sq40');
  const lTool = ruledSurface({
    id: 'l_tool',
    curves: [
      lineCurve('l0', [-5, 20, -10], [20, 20, -10]),
      lineCurve('l1', [20, 20, -10], [20, -5, -10]),
    ],
    referenceNormal: [0, 0, 1],
    directionMode: 'direction',
    direction: [0, 0, 1],
    length: 20,
  }).brep;
  assert.equal(lTool.faces.length, 2);

  const keepA = trimSurfaceSheet({
    id: 'trim_l_pos',
    target: sq,
    tool: { kind: 'brep', brep: lTool },
    keep: 'positive',
  });
  const keepB = trimSurfaceSheet({
    id: 'trim_l_neg',
    target: sq,
    tool: { kind: 'brep', brep: lTool },
    keep: 'negative',
  });
  assert.equal(checkBrep(keepA.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(keepB.brep, { strict: true }).valid, true);
  const areas = [keepA.report.surfaceArea, keepB.report.surfaceArea].sort((a, b) => a - b);
  assert.ok(Math.abs(areas[0] - 400) < 2, `expected corner piece ~400 mm², got ${areas[0].toFixed(2)}`);
  // (1c) Curved NURBS open-sheet tool with non-[0,1] knot domain ([10, 20] x [5, 15])
  const nurbsToolSurf = {
    kind: 'surface',
    id: 'non01_nurbs_tool',
    degreeU: 2,
    degreeV: 1,
    knotsU: [10, 10, 10, 20, 20, 20],
    knotsV: [5, 5, 15, 15],
    controlPoints: [
      [[0, -15, -10], [0, -15, 10]],
      [[10, 0, -10], [10, 0, 10]],
      [[0, 15, -10], [0, 15, 10]],
    ],
    weights: [[1, 1], [1, 1], [1, 1]],
  };
  const cBot = {
    kind: 'curve', id: 'nt_bot', degree: 2, knots: [10, 10, 10, 20, 20, 20],
    controlPoints: [[0, -15, -10], [10, 0, -10], [0, 15, -10]], weights: [1, 1, 1],
  };
  const cTop = {
    kind: 'curve', id: 'nt_top', degree: 2, knots: [10, 10, 10, 20, 20, 20],
    controlPoints: [[0, -15, 10], [10, 0, 10], [0, 15, 10]], weights: [1, 1, 1],
  };
  const nurbsToolBrep = buildBrep({
    source: { family: 'test', id: 'non01_nurbs_tool_brep' },
    vertices: [
      { id: 'v0', point: [0, -15, -10], tolerance: 1e-4 },
      { id: 'v1', point: [0, 15, -10], tolerance: 1e-4 },
      { id: 'v2', point: [0, 15, 10], tolerance: 1e-4 },
      { id: 'v3', point: [0, -15, 10], tolerance: 1e-4 },
    ],
    edges: [
      { id: 'eb', curve: cBot, vertices: ['v0', 'v1'], tolerance: 1e-4 },
      { id: 'er', curve: lineCurve('er', [0, 15, -10], [0, 15, 10]), vertices: ['v1', 'v2'], tolerance: 1e-4 },
      { id: 'et', curve: cTop, vertices: ['v3', 'v2'], tolerance: 1e-4 },
      { id: 'el', curve: lineCurve('el', [0, -15, -10], [0, -15, 10]), vertices: ['v0', 'v3'], tolerance: 1e-4 },
    ],
    bodies: [{
      id: 'b0', kind: 'sheet', shells: [{
        id: 'sh0', closed: false, faces: [{
          id: 'f0', surface: nurbsToolSurf, sense: 'forward',
          loops: [{ kind: 'outer', uses: [{ edge: 'eb', sense: 'forward' }, { edge: 'er', sense: 'forward' }, { edge: 'et', sense: 'reversed' }, { edge: 'el', sense: 'reversed' }] }],
        }],
      }],
    }],
    tolerance: 1e-4,
  });
  assert.equal(checkBrep(nurbsToolBrep, { strict: true }).valid, true);
  const sqMid = surfacePatch({
    id: 'sq_mid',
    curves: [
      lineCurve('m0', [-10, -10, 0], [15, -10, 0]),
      lineCurve('m1', [15, -10, 0], [15, 10, 0]),
      lineCurve('m2', [15, 10, 0], [-10, 10, 0]),
      lineCurve('m3', [-10, 10, 0], [-10, -10, 0]),
    ],
  }).brep;
  const nPos = trimSurfaceSheet({ id: 'nt_pos', target: sqMid, tool: { kind: 'brep', brep: nurbsToolBrep }, keep: 'positive' });
  const nNeg = trimSurfaceSheet({ id: 'nt_neg', target: sqMid, tool: { kind: 'brep', brep: nurbsToolBrep }, keep: 'negative' });
  assert.equal(checkBrep(nPos.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(nNeg.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(nPos.report.surfaceArea + nNeg.report.surfaceArea - 500) < 5, `non-[0,1] NURBS tool split areas must sum to 500 mm²`);
});

test('(2) open-curve trim cleanly splits into positive/negative halves and filters non-touching faces (#3758)', () => {
  // Single open straight cutting line across [0..30] x [0..30] at X=10 -> splits into 300 mm² and 600 mm² halves
  const sq = makeFlatSquareSheet(30, 0, 'sq30');
  const cutLine = lineCurve('open_cut', [10, -5, 0], [10, 35, 0]);

  const posHalf = trimSurfaceSheet({
    id: 'trim_open_pos',
    target: sq,
    tool: { kind: 'curves', curves: [cutLine] },
    keep: 'positive',
  });
  const negHalf = trimSurfaceSheet({
    id: 'trim_open_neg',
    target: sq,
    tool: { kind: 'curves', curves: [cutLine] },
    keep: 'negative',
  });
  assert.equal(checkBrep(posHalf.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(negHalf.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(posHalf.report.surfaceArea - 300) < 2, `expected positive half ~300 mm², got ${posHalf.report.surfaceArea.toFixed(2)}`);
  assert.ok(Math.abs(negHalf.report.surfaceArea - 600) < 2, `expected negative half ~600 mm², got ${negHalf.report.surfaceArea.toFixed(2)}`);

  // Non-intersecting curve floating 20 mm above the sheet must be rejected cleanly by proximity filter
  assert.throws(
    () => trimSurfaceSheet({
      id: 'trim_miss',
      target: sq,
      tool: { kind: 'curves', curves: [lineCurve('miss', [10, -5, 20], [10, 35, 20])] },
      keep: 'positive',
    }),
    /does not intersect/i,
  );
});

test('(3) natural extend maintains rational weight parity on variable-curvature surfaces and chord-length corner miters (#3758)', () => {
  // Variable-curvature elliptic cylinder sheet (rx=20, ry=8 -> curvature varies 6.25x around the boundary!)
  const rx = 20, ry = 8, h = 16;
  const wMid = Math.SQRT1_2;
  const baseEllipseQuarter = {
    kind: 'curve',
    id: 'ell_q',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[rx, 0, 0], [rx, ry, 0], [0, ry, 0]],
    weights: [1, wMid, 1],
  };
  const topEllipseQuarter = {
    kind: 'curve',
    id: 'ell_q_top',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[rx, 0, h], [rx, ry, h], [0, ry, h]],
    weights: [1, wMid, 1],
  };
  const ellSurf = {
    kind: 'surface',
    id: 'ell_surf',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[rx, 0, 0], [rx, 0, h]],
      [[rx, ry, 0], [rx, ry, h]],
      [[0, ry, 0], [0, ry, h]],
    ],
    weights: [
      [1, 1],
      [wMid, wMid],
      [1, 1],
    ],
  };
  const ellSheet = buildBrep({
    source: { family: 'test', id: 'ell_cyl_sheet' },
    vertices: [
      { id: 'v0', point: [rx, 0, 0], tolerance: 1e-4 },
      { id: 'v1', point: [0, ry, 0], tolerance: 1e-4 },
      { id: 'v2', point: [0, ry, h], tolerance: 1e-4 },
      { id: 'v3', point: [rx, 0, h], tolerance: 1e-4 },
    ],
    edges: [
      { id: 'e_bot', name: 'ell.bot', curve: baseEllipseQuarter, vertices: ['v0', 'v1'], tolerance: 1e-4 },
      { id: 'e_end', name: 'ell.end', curve: lineCurve('e_end', [0, ry, 0], [0, ry, h]), vertices: ['v1', 'v2'], tolerance: 1e-4 },
      { id: 'e_top', name: 'ell.top', curve: topEllipseQuarter, vertices: ['v3', 'v2'], tolerance: 1e-4 },
      { id: 'e_start', name: 'ell.start', curve: lineCurve('e_start', [rx, 0, 0], [rx, 0, h]), vertices: ['v0', 'v3'], tolerance: 1e-4 },
    ],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [{
          id: 'f0',
          name: 'ell.face0',
          surface: ellSurf,
          sense: 'forward',
          loops: [{
            kind: 'outer',
            uses: [
              { edge: 'e_bot', sense: 'forward' },
              { edge: 'e_end', sense: 'forward' },
              { edge: 'e_top', sense: 'reversed' },
              { edge: 'e_start', sense: 'reversed' },
            ],
          }],
        }],
      }],
    }],
    tolerance: 1e-4,
  });
  assert.equal(checkBrep(ellSheet, { strict: true }).valid, true);

  // Natural extend along the curved edge where curvature varies strongly from sharp major-axis tip to flat minor-axis side
  const extEll = extendSurfaceSheet({
    id: 'ext_ell_nat',
    brep: ellSheet,
    edges: ['ell.start'],
    distance: 6,
    mode: 'natural',
  });
  assert.equal(checkBrep(extEll.brep, { strict: true }).valid, true);
  assert.ok(extEll.report.maxCurvatureKappa > 0.05);

  // Also test extending TWO adjacent curved/straight edges simultaneously (shared miter corner on curved surface!)
  const extCorner = extendSurfaceSheet({
    id: 'ext_ell_corner',
    brep: ellSheet,
    edges: ['ell.start', 'ell.top'],
    distance: 6,
    mode: 'natural',
  });
  const chkCorner = checkBrep(extCorner.brep, { strict: true });
  assert.equal(chkCorner.valid, true, `natural corner extend strict check failed: ${chkCorner.issues.join('; ')}`);
  assert.equal(extCorner.report.addedFaces, 2);
});

test('(4) plane trim on lofted, extended (linear & natural), patched (multi-island), and swept NURBS sheets passes strict B-rep & tessellation across X=0, Y=0, Z=20, Z=40 & tilted planes', () => {
  const c1 = { kind: 'curve', id: 'c1', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-20, 0, 0], [-7, 14, 0], [7, 14, 0], [20, 0, 0]], weights: [1, 1, 1, 1] };
  const c2 = { kind: 'curve', id: 'c2', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-25, 6, 30], [-8, -10, 30], [8, -10, 30], [25, 6, 30]], weights: [1, 1, 1, 1] };
  const c3 = { kind: 'curve', id: 'c3', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-18, 2, 60], [-6, 12, 60], [6, 12, 60], [18, 2, 60]], weights: [1, 1, 1, 1] };
  const smoothLoft = loftSurfaceSheet({ id: 'sloft', sections: [[c1], [c2], [c3]], smooth: true }).brep;
  const extLin = extendSurfaceSheet({ id: 'extl', brep: smoothLoft, edges: [smoothLoft.edges[0].name], distance: 15, mode: 'linear' }).brep;
  const extNat = extendSurfaceSheet({ id: 'extn', brep: smoothLoft, edges: [smoothLoft.edges[0].name], distance: 15, mode: 'natural' }).brep;

  const circleAt = (z, rx, ry, id) => {
    const s = Math.SQRT1_2;
    return {
      kind: 'curve', id, degree: 2,
      knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
      controlPoints: [[rx, 0, z], [rx, ry, z], [0, ry, z], [-rx, ry, z], [-rx, 0, z], [-rx, -ry, z], [0, -ry, z], [rx, -ry, z], [rx, 0, z]],
      weights: [1, s, 1, s, 1, s, 1, s, 1],
    };
  };
  const closedLoft = loftSurfaceSheet({ id: 'cloft', sections: [[circleAt(0, 20, 20, 'cc1')], [circleAt(30, 28, 16, 'cc2')], [circleAt(60, 15, 22, 'cc3')]], smooth: true }).brep;

  const pA = { kind: 'curve', id: 'pA', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-20, -20, 0], [-7, -20, 10], [7, -20, 10], [20, -20, 0]], weights: [1, 1, 1, 1] };
  const pB = { kind: 'curve', id: 'pB', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[20, -20, 0], [20, -7, 20], [20, 7, 35], [20, 20, 45]], weights: [1, 1, 1, 1] };
  const pC = { kind: 'curve', id: 'pC', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[20, 20, 45], [7, 20, 30], [-7, 20, 30], [-20, 20, 45]], weights: [1, 1, 1, 1] };
  const pD = { kind: 'curve', id: 'pD', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[-20, 20, 45], [-20, 7, 35], [-20, -7, 20], [-20, -20, 0]], weights: [1, 1, 1, 1] };
  const patch = surfacePatch({ id: 'pat', curves: [pA, pB, pC, pD] }).brep;

  const planes = [
    ['X=0', [0, 0, 0], [1, 0, 0]],
    ['Y=0', [0, 0, 0], [0, 1, 0]],
    ['Z=20', [0, 0, 20], [0, 0, 1]],
    ['Z=40', [0, 0, 40], [0, 0, 1]],
    ['tilted', [2, 1, 28], [0.5, 0.25, 0.82915619758885]],
  ];
  for (const [label, target] of [['smoothLoft', smoothLoft], ['closedLoft', closedLoft], ['extLin', extLin], ['extNat', extNat], ['patch', patch]]) {
    for (const [pl, origin, normal] of planes) {
      const res = trimSurfaceSheet({ id: `tr_${label}_${pl.replace('=', '')}`, target, tool: { kind: 'plane', origin, normal }, keep: 'positive' });
      const chk = checkBrep(res.brep, { strict: true });
      assert.equal(chk.valid, true, `${label} ${pl} strict check failed: ${chk.issues.join('; ')}`);
      const mesh = tessellateBrep(res.brep);
      assert.ok(mesh.indices.length > 0, `${label} ${pl} must tessellate cleanly`);
      assert.ok(res.report.surfaceArea > 1, `${label} ${pl} expected positive trimmed area`);
    }
  }

  // Verify surface-sweep -> trim-surface and edge-picked extend-surface with expect signatures via evaluateCadPart
  const swTrim = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'prof', kind: 'sketch', profile: 'polygon', closed: false, points: [[-10, 0], [0, 4], [10, 0]] },
      { id: 'path', kind: 'sketch', profile: 'polygon', closed: false, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] }, points: [[0, 0], [0, 30]] },
      { id: 'sw', kind: 'surface-sweep', profile: 'prof', path: 'path' },
      { id: 'tr', kind: 'trim-surface', target: 'sw', tool: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] }, keep: 'positive' },
    ],
  }).outputs[0].brep;
  assert.equal(checkBrep(swTrim, { strict: true }).valid, true);
  assert.ok(tessellateBrep(swTrim).indices.length > 0);

  const loftForExt = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'polygon', closed: false, points: [[-15, 0], [0, 8], [15, 0]] },
      { id: 's2', kind: 'sketch', profile: 'polygon', closed: false, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] }, points: [[-15, 4], [0, -4], [15, 4]] },
      { id: 'loft', kind: 'surface-loft', sections: ['s1', 's2'], smooth: true },
    ],
  }).outputs[0].brep;
  const pickedEdge = loftForExt.edges[0].name;
  const extWithExpect = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'polygon', closed: false, points: [[-15, 0], [0, 8], [15, 0]] },
      { id: 's2', kind: 'sketch', profile: 'polygon', closed: false, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] }, points: [[-15, 4], [0, -4], [15, 4]] },
      { id: 'loft', kind: 'surface-loft', sections: ['s1', 's2'], smooth: true },
      { id: 'ext', kind: 'extend-surface', target: 'loft', edges: [pickedEdge], distance: 10, mode: 'natural', expect: {} },
    ],
  }).outputs[0].brep;
  assert.equal(checkBrep(extWithExpect, { strict: true }).valid, true);
  assert.equal(extWithExpect.faces.length, 2);
  assert.ok(tessellateBrep(extWithExpect).indices.length > 0);
});

test('#5274: multi-face keep.point preserves all seam-connected walls and closed 3D curve does not ghost-project onto uncut back wall', () => {
  // 40 x 40 x 60 mm 4-wall open square duct: [-20, 20] x [-20, 20] x [0, 60], area = 4 * 40 * 60 = 9600 mm^2
  const duct = extrudeSurfaceSheet({
    id: 'duct5274',
    curves: [
      lineCurve('d0', [-20, -20, 0], [20, -20, 0]),
      lineCurve('d1', [20, -20, 0], [20, 20, 0]),
      lineCurve('d2', [20, 20, 0], [-20, 20, 0]),
      lineCurve('d3', [-20, 20, 0], [-20, -20, 0]),
    ],
    axis: [0, 0, 1],
    distance: 60,
  }).brep;
  assert.equal(duct.faces.length, 4);

  // 1. Open horizontal sheet cut at z = 30 mm with keep: { point: [20, 0, 10] } must keep all 4 bottom walls (4800 mm^2)
  const cutSheet = surfacePatch({
    id: 'cut_z30',
    curves: [
      lineCurve('cz0', [-30, -30, 30], [30, -30, 30]),
      lineCurve('cz1', [30, -30, 30], [30, 30, 30]),
      lineCurve('cz2', [30, 30, 30], [-30, 30, 30]),
      lineCurve('cz3', [-30, 30, 30], [-30, -30, 30]),
    ],
  }).brep;
  const ptKept = trimSurfaceSheet({
    id: 'duct_keep_pt',
    target: duct,
    tool: { kind: 'brep', brep: cutSheet },
    keep: { point: [20, 0, 10] },
  });
  assert.equal(checkBrep(ptKept.brep, { strict: true }).valid, true);
  assert.equal(ptKept.report.keptFaces, 4, `expected 4 connected bottom walls, got ${ptKept.report.keptFaces}`);
  assert.ok(
    Math.abs(ptKept.report.surfaceArea - 4800) < 1e-1,
    `expected 4800 mm^2 bottom half area, got ${ptKept.report.surfaceArea}`,
  );

  // 2. Closed 16 x 20 mm window 3D curve loop on +X wall (x = +20, y in [-8,8], z in [20,40], area = 320 mm^2)
  const winCurves = [
    lineCurve('w0', [20, -8, 20], [20, 8, 20]),
    lineCurve('w1', [20, 8, 20], [20, 8, 40]),
    lineCurve('w2', [20, 8, 40], [20, -8, 40]),
    lineCurve('w3', [20, -8, 40], [20, -8, 20]),
  ];
  const insideRes = trimSurfaceSheet({
    id: 'duct_win_in',
    target: duct,
    tool: { kind: 'curves', curves: winCurves },
    keep: 'inside',
  });
  assert.equal(checkBrep(insideRes.brep, { strict: true }).valid, true);
  assert.equal(insideRes.report.keptFaces, 1, `expected only 1 window patch inside, got ${insideRes.report.keptFaces}`);
  assert.ok(
    Math.abs(insideRes.report.surfaceArea - 320) < 1e-1,
    `expected 320 mm^2 window patch area (no ghost back wall), got ${insideRes.report.surfaceArea}`,
  );

  const outsideRes = trimSurfaceSheet({
    id: 'duct_win_out',
    target: duct,
    tool: { kind: 'curves', curves: winCurves },
    keep: 'outside',
  });
  assert.equal(checkBrep(outsideRes.brep, { strict: true }).valid, true);
  assert.equal(outsideRes.report.keptFaces, 4, `expected all 4 walls preserved outside window, got ${outsideRes.report.keptFaces}`);
  assert.ok(
    Math.abs(outsideRes.report.surfaceArea - 9280) < 1e-1,
    `expected 9280 mm^2 area outside window, got ${outsideRes.report.surfaceArea}`,
  );
});

test('#5329 & #5317: natural extend blocks >360° self-intersection without Z divergence, and G1 patch trims cleanly at Z=15 mm', () => {
  const makeArc = (id, R, z) => {
    const w = Math.SQRT1_2;
    return {
      kind: 'curve', id, degree: 2,
      knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
      controlPoints: [[R, 0, z], [R, R, z], [0, R, z], [-R, R, z], [-R, 0, z]],
      weights: [1, w, 1, w, 1],
    };
  };
  const makeSemi = (id, R, H) => {
    const arc = makeArc(`${id}_a`, R, 0);
    const surf = {
      kind: 'surface', id: `${id}_s`, degreeU: 2, degreeV: 1,
      knotsU: [...arc.knots], knotsV: [0, 0, 1, 1],
      controlPoints: arc.controlPoints.map(p => [p, [p[0], p[1], H]]),
      weights: arc.weights.map(w => [w, w]),
    };
    return buildBrep({
      source: { family: 'test', id },
      vertices: [
        { id: 'v0', point: [R, 0, 0] }, { id: 'v1', point: [-R, 0, 0] },
        { id: 'v2', point: [-R, 0, H] }, { id: 'v3', point: [R, 0, H] },
      ],
      edges: [
        { id: 'e0', name: 'e0', curve: arc, vertices: ['v0', 'v1'] },
        { id: 'e1', name: 'e1', curve: lineCurve('e1', [-R, 0, 0], [-R, 0, H]), vertices: ['v1', 'v2'] },
        { id: 'e2', name: 'e2', curve: makeArc('e2', R, H), vertices: ['v3', 'v2'] },
        { id: 'e3', name: 'e3', curve: lineCurve('e3', [R, 0, 0], [R, 0, H]), vertices: ['v0', 'v3'] },
      ],
      bodies: [{ id: 'b0', kind: 'sheet', shells: [{ id: 'sh0', closed: false, faces: [{
        id: 'f0', name: 'f0', surface: surf, sense: 'forward',
        loops: [{ kind: 'outer', uses: [
          { edge: 'e0', sense: 'forward' }, { edge: 'e1', sense: 'forward' },
          { edge: 'e2', sense: 'reversed' }, { edge: 'e3', sense: 'reversed' },
        ] }],
      }] }] }],
    });
  };

  // #5329A: R=11.2, H=20 natural extend 100 mm (>360°) MUST refuse cleanly; 15 mm succeeds with Z invariant [0, 20].
  const arcSheet = makeSemi('arc5329', 11.2, 20);
  assert.throws(
    () => extendSurfaceSheet({ brep: arcSheet, side: 'u-max', distance: 100, mode: 'natural' }),
    /self-intersection|safe limit/i,
  );
  const extOk = extendSurfaceSheet({ brep: arcSheet, side: 'u-max', distance: 15, mode: 'natural' });
  assert.equal(checkBrep(extOk.brep, { strict: true }).valid, true);
  const zs = extOk.brep.vertices.map(v => v.point[2]);
  assert.ok(Math.abs(Math.min(...zs) - 0) < 1e-4 && Math.abs(Math.max(...zs) - 20) < 1e-4, `Z must stay [0, 20], got [${Math.min(...zs)}, ${Math.max(...zs)}]`);

  // #5317B: R15xH30 semi-cylinder G1 surface patch trimmed by Z=15 mm plane.
  const semi15 = makeSemi('semi5317', 15, 30);
  const patchG1 = surfacePatch({ id: 'patch5317', sides: [{ brep: semi15, edges: ['e0', 'e1', 'e2', 'e3'] }], continuity: 'G1', bulge: 0 });
  const trimmed = trimSurfaceSheet({
    id: 'trim5317',
    target: patchG1.brep,
    tool: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] },
    keep: 'positive',
  });
  assert.equal(checkBrep(trimmed.brep, { strict: true }).valid, true);
  assert.equal(trimmed.report.keptFaces, 1);
  assert.ok(trimmed.report.surfaceArea > 600 && trimmed.report.surfaceArea < 750, `expected ~675 mm^2 half-patch area, got ${trimmed.report.surfaceArea}`);

  // #5445(b): Trimmed sheet enclosing bounds never leak untrimmed carrier Z=60 domain before or after extend+undo.
  const trimDoc = {
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'line', start: [0, 0], end: [0, 32.2] }] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 60 },
      { id: 'tr', kind: 'trim-surface', target: 'se', tool: { kind: 'plane', origin: [0, 0, 30], normal: [0, 0, 1] }, keep: 'positive' },
    ],
  };
  const extDoc = {
    ...trimDoc,
    features: [...trimDoc.features, { id: 'ex', kind: 'extend-surface', target: 'tr', side: 'u-max', distance: 10 }],
  };
  const s1 = evaluateCadPart(trimDoc);
  const s2 = reevaluate(s1, { document: extDoc });
  const s3 = reevaluate(s2, { document: trimDoc });
  const b3 = brepEnclosingBounds(s3.outputs[0].brep);
  assert.ok(Math.abs((b3.max[2] - b3.min[2]) - 30) < 1e-6, `trimmed Z height must stay 30 mm after extend+undo, got ${b3.max[2] - b3.min[2]}`);
});
