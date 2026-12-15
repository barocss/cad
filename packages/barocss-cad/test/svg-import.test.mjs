import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  evaluateNurbs2D2,
} from '../dist/index.js';
import {
  SVG_IMPORTER_VERSION,
  isSvgImportError,
  parseSvgPathData,
  parseSvgTransform,
  svgToCadPartSketchFeatures,
  svgToSketchCurves,
} from '../dist/io/index.js';

function near(actual, expected, label, tol = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`,
  );
}

test('SVG units, viewBox scaling, preserveAspectRatio, and Y-axis flip produce exact CAD mm dimensions', () => {
  // 1. Millimetre SVG with matching viewBox: 100mm x 50mm plate, rect at (10, 10) size 80x30
  const mmSvg = `<?xml version="1.0" encoding="UTF-8"?>
    <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
      <rect id="outer" x="10" y="10" width="80" height="30" />
    </svg>`;
  const mmRes = svgToSketchCurves(mmSvg);
  assert.equal(mmRes.report.contract, SVG_IMPORTER_VERSION);
  assert.equal(mmRes.units, 'mm');
  near(mmRes.report.units.widthMM, 100, 'widthMM');
  near(mmRes.report.units.heightMM, 50, 'heightMM');
  near(mmRes.report.units.scaleXMM, 1, 'scaleXMM');
  assert.equal(mmRes.profiles.length, 1);
  near(mmRes.profiles[0].bounds.min[0], 10, 'minX');
  near(mmRes.profiles[0].bounds.max[0], 90, 'maxX');
  near(mmRes.profiles[0].bounds.min[1], 10, 'minY (Y-flipped)');
  near(mmRes.profiles[0].bounds.max[1], 40, 'maxY (Y-flipped)');
  near(mmRes.profiles[0].netArea, 2400, 'rect area 80x30 mm^2');

  // 2. Inch SVG with 100-user-unit-per-inch viewBox: 4in x 2in, circle r=0.5in (12.7mm) at center (2in, 1in)
  const inSvg = `<svg width="4in" height="2in" viewBox="0 0 400 200">
    <circle id="bore" cx="200" cy="100" r="50" />
  </svg>`;
  const inRes = svgToSketchCurves(inSvg);
  near(inRes.report.units.widthMM, 101.6, '4in in mm');
  near(inRes.report.units.heightMM, 50.8, '2in in mm');
  assert.equal(inRes.curves.length, 1);
  assert.equal(inRes.curves[0].kind, 'circle');
  near(inRes.curves[0].center[0], 50.8, 'circle cx');
  near(inRes.curves[0].center[1], 25.4, 'circle cy');
  near(inRes.curves[0].radius, 12.7, 'circle r = 0.5in');
  near(inRes.profiles[0].netArea, Math.PI * 12.7 * 12.7, 'exact circle area', 1e-4);

  // 3. Pixel SVG @ 96 DPI (96px = 25.4mm) and physical unit override on shape without viewBox
  const pxSvg = `<svg width="96px" height="96px">
    <rect x="0" y="0" width="96" height="48" />
  </svg>`;
  const pxRes = svgToSketchCurves(pxSvg);
  near(pxRes.profiles[0].bounds.max[0] - pxRes.profiles[0].bounds.min[0], 25.4, '96px = 25.4mm', 1e-6);
  near(pxRes.profiles[0].bounds.max[1] - pxRes.profiles[0].bounds.min[1], 12.7, '48px = 12.7mm', 1e-6);

  // 4. cm / pt / pc lengths without viewBox
  const physSvg = `<svg width="10cm" height="72pt">
    <rect x="0" y="0" width="2cm" height="6pc" />
  </svg>`;
  const physRes = svgToSketchCurves(physSvg);
  near(physRes.profiles[0].bounds.max[0] - physRes.profiles[0].bounds.min[0], 20, '2cm = 20mm', 1e-5);
  near(physRes.profiles[0].bounds.max[1] - physRes.profiles[0].bounds.min[1], 25.4, '6pc = 1in = 25.4mm', 1e-5);
});

test('Logo-style SVG path (all commands, compact arc flags, exact analytic arcs & Béziers) extrudes to strict watertight B-Rep', () => {
  // Compound logo badge: rounded outer shield using M/H/A/V/C/S/Q/T/Z + inner circular hole using compact arc flags `a10,10 0 1020,0`
  const logoSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="80mm" viewBox="0 0 100 80">
      <path id="badge" d="
        M 20,10
        H 80
        A 10,10 0 0190,20
        V 50
        C 90,65 75,70 50,70
        S 10,65 10,50
        V 20
        Q 10,10 20,10
        Z
        M 40,35
        a 10,10 0 1020,0
        a 10,10 0 10-20,0
        z
      " />
    </svg>`;

  const cmds = parseSvgPathData('M 0 0 a10,10 0 0120,0');
  assert.equal(cmds.length, 2);
  assert.deepEqual(cmds[1].args, [10, 10, 0, 0, 1, 20, 0]);

  const { features, sketch } = svgToCadPartSketchFeatures(logoSvg, { idPrefix: 'logo' });
  assert.equal(sketch.report.closedLoopCount, 2);
  assert.equal(sketch.report.profileCount, 1);
  assert.equal(sketch.report.openPathCount, 0);
  assert.equal(sketch.report.selfIntersections.length, 0);
  assert.equal(features.length, 1);
  assert.equal(features[0].holes?.length, 1);

  // Confirm analytic circular arcs were preserved (NOT destructively polyline-approximated!)
  assert.ok(features[0].segments.some(s => s.kind === 'arc'), 'outer shield must preserve exact circular arc');
  assert.ok(features[0].segments.some(s => s.kind === 'nurbs' && s.degree === 3), 'outer shield must preserve exact cubic Béziers');
  assert.ok(features[0].holes[0].every(s => s.kind === 'arc'), 'circular hole must consist of exact analytic circular arcs');

  // Native Sketch Feature -> Extrude -> Strict Watertight B-Rep
  const depth = 6;
  const partSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...features,
      { id: 'pad', kind: 'extrude', sketch: 'logo', height: depth },
    ],
  });
  assert.equal(partSnap.outputs.length, 1);
  const brep = partSnap.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict B-Rep failed: ${check.issues.join(', ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  near(vol, sketch.profiles[0].netArea * depth, 'extruded volume matches analytic netArea * depth', 0.25);
});

test('Mixed basic primitives, nested <g>/<use> transforms, and analytic vs affine-mapped ellipse accuracy', () => {
  const mixedSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="100mm" viewBox="0 0 120 100">
      <defs>
        <circle id="bolt" cx="0" cy="0" r="3" />
        <g id="slot_pair">
          <rect x="-5" y="-2" width="10" height="4" rx="2" ry="2" />
        </g>
      </defs>
      <g id="plate_group" transform="translate(10, 10)">
        <rect id="plate" x="0" y="0" width="100" height="80" rx="5" ry="5" />
        <g transform="translate(20, 20) rotate(90)">
          <use href="#bolt" />
        </g>
        <g transform="translate(80, 20) scale(2)">
          <use xlink:href="#bolt" />
        </g>
        <use href="#slot_pair" x="50" y="60" />
        <ellipse id="window" cx="50" cy="35" rx="15" ry="8" />
        <polygon id="tri" points="10,70 20,70 15,60" />
        <polyline id="guide_poly" points="0,0 10,5 20,0" />
        <line id="center_line" x1="0" y1="40" x2="100" y2="40" />
        <rect display="none" x="0" y="0" width="50" height="50" />
      </g>
    </svg>`;

  const res = svgToSketchCurves(mixedSvg);
  // Outer rounded rect (plate) contains 5 holes: 2 bolts + 1 rounded slot + 1 ellipse + 1 triangle
  assert.equal(res.profiles.length, 1);
  assert.equal(res.profiles[0].holes.length, 5);
  assert.equal(res.openPaths.length, 2, 'polyline and line must be classified as openPaths');

  // Verify uniform-scaled bolts stay exact circles (r=3mm and r=6mm)
  const circles = res.curves.filter(c => c.kind === 'circle');
  assert.equal(circles.length, 2);
  near(circles[0].radius, 3, 'first bolt radius');
  near(circles[1].radius, 6, 'scaled bolt radius');

  // Verify ellipse cubic Bézier accuracy against exact ellipse equation (center (60, 55) in Y-up mm, rx=15, ry=8)
  const ellipseLoop = res.loops.find(l => l.sourceId === 'window');
  assert.ok(ellipseLoop, 'ellipse loop found');
  assert.equal(ellipseLoop.role, 'hole');
  assert.equal(ellipseLoop.orientation, 'cw');
  assert.ok(ellipseLoop.segments.every(s => s.kind === 'nurbs' && s.degree === 3));
  for (const seg of ellipseLoop.segments) {
    const nc = { degree: seg.degree, knots: seg.knots, controlPoints: seg.controlPoints, weights: [1, 1, 1, 1] };
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const pt = evaluateNurbs2D2(nc, u).point;
      const lhs = ((pt[0] - 60) / 15) ** 2 + ((pt[1] - 55) / 8) ** 2;
      near(lhs, 1, `ellipse equation at u=${u}`, 1e-4);
    }
  }

  // Skewed circle must degrade cleanly to exact cubic Béziers (never corrupt a circular arc!)
  const skewedSvg = `<svg width="50mm" height="50mm" viewBox="0 0 50 50">
    <circle id="skewed" cx="25" cy="25" r="10" transform="skewX(20)" />
  </svg>`;
  const skewedRes = svgToSketchCurves(skewedSvg);
  assert.equal(skewedRes.loops.length, 1);
  assert.ok(skewedRes.loops[0].segments.every(s => s.kind === 'nurbs' && s.degree === 3));

  // Transform parser sanity check (matrix + rotate around pivot)
  const xf = parseSvgTransform('translate(10, 5) rotate(90, 0, 0)');
  near(xf[0], 0, 'cos90');
  near(xf[1], 1, 'sin90');
  near(xf[4], 10, 'tx');
  near(xf[5], 5, 'ty');
});

test('Unsupported elements, external/cyclic <use>, and strict mode are reported transparently (never silently dropped)', () => {
  const unsupportedSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
      <defs>
        <filter id="drop_shadow"><feGaussianBlur stdDeviation="2" /></filter>
        <clipPath id="clip1"><rect x="0" y="0" width="50" height="50" /></clipPath>
        <linearGradient id="grad1" />
        <g id="cycle_a"><use href="#cycle_b" /></g>
        <g id="cycle_b"><use href="#cycle_a" /></g>
      </defs>
      <style>.cls { fill: red; }</style>
      <rect id="valid_box" x="10" y="10" width="80" height="80" />
      <text id="label_1" x="20" y="50">BAROCSS</text>
      <image id="raster_1" href="photo.png" width="40" height="40" />
      <mask id="mask_1" />
      <foreignObject id="html_1" width="20" height="20" />
      <use id="ext_use" href="https://example.com/icons.svg#bolt" />
      <use id="missing_use" href="#does_not_exist" />
      <use id="cyclic_use" href="#cycle_a" />
      <path id="bad_path" d="M 10 10 L 20" />
    </svg>`;

  const res = svgToSketchCurves(unsupportedSvg);
  assert.equal(res.profiles.length, 1, 'valid geometry still imports cleanly');
  const tags = new Map(res.report.unsupportedElements.map(u => [u.tagName, u]));
  for (const expectedTag of ['filter', 'clippath', 'lineargradient', 'style', 'text', 'image', 'mask', 'foreignobject', 'use']) {
    assert.ok(tags.has(expectedTag), `expected <${expectedTag}> in report.unsupportedElements`);
  }
  assert.deepEqual(tags.get('text').ids, ['label_1']);
  assert.deepEqual(tags.get('image').ids, ['raster_1']);
  assert.deepEqual(tags.get('filter').ids, ['drop_shadow']);
  assert.ok(res.warnings.some(w => w.code === 'SVG_EXTERNAL_USE'));
  assert.ok(res.warnings.some(w => w.code === 'SVG_UNRESOLVED_USE'));
  assert.ok(res.warnings.some(w => w.code === 'SVG_USE_CYCLE'));
  assert.ok(res.warnings.some(w => w.code === 'SVG_MALFORMED_PATH'));

  // strict: true refuses on unsupported elements with typed BarocssError
  assert.throws(
    () => svgToSketchCurves(unsupportedSvg, { strict: true }),
    err => isSvgImportError(err) && err.code === 'UNSUPPORTED',
  );
  // Empty / non-SVG inputs refuse with typed errors
  assert.throws(
    () => svgToSketchCurves('   '),
    err => isSvgImportError(err) && err.code === 'EMPTY_INPUT',
  );
  assert.throws(
    () => svgToSketchCurves('<html><body>nope</body></html>'),
    err => isSvgImportError(err) && err.code === 'INVALID_FORMAT',
  );
  assert.throws(
    () => svgToSketchCurves(new Uint8Array(64), { maxBytes: 16 }),
    err => isSvgImportError(err) && err.code === 'BUDGET',
  );
});

test('Detects self-intersections, crossing loops, and multi-depth concentric outer/hole/island classification', () => {
  // 1. Figure-8 bowtie self-intersecting closed path
  const bowtieSvg = `<svg width="20mm" height="20mm" viewBox="0 0 20 20">
    <path id="bowtie" d="M 0 0 L 10 10 L 10 0 L 0 10 Z" />
  </svg>`;
  const bowtieRes = svgToSketchCurves(bowtieSvg);
  assert.equal(bowtieRes.loops.length, 1);
  assert.equal(bowtieRes.loops[0].selfIntersecting, true);
  assert.equal(bowtieRes.report.selfIntersections.length, 1);
  assert.equal(bowtieRes.report.selfIntersections[0].kind, 'self-intersection');
  near(bowtieRes.report.selfIntersections[0].point[0], 5, 'bowtie cross x');
  near(bowtieRes.report.selfIntersections[0].point[1], 15, 'bowtie cross y (flipped in 20mm viewBox)');
  assert.ok(bowtieRes.warnings.some(w => w.code === 'SVG_SELF_INTERSECTION'));

  // 2. Two overlapping/crossing rectangles
  const crossingSvg = `<svg width="40mm" height="40mm" viewBox="0 0 40 40">
    <rect id="r1" x="0" y="0" width="20" height="20" />
    <rect id="r2" x="10" y="10" width="20" height="20" />
  </svg>`;
  const crossRes = svgToSketchCurves(crossingSvg);
  assert.ok(crossRes.report.selfIntersections.some(s => s.kind === 'loop-crossing'));
  assert.ok(crossRes.warnings.some(w => w.code === 'SVG_LOOP_CROSSING'));

  // 3. Concentric depth 0 (outer 100x100) -> depth 1 (hole 60x60) -> depth 2 (inner island 20x20)
  const nestedSvg = `<svg width="100mm" height="100mm" viewBox="0 0 100 100">
    <rect id="outer" x="0" y="0" width="100" height="100" />
    <rect id="hole" x="20" y="20" width="60" height="60" />
    <rect id="island" x="40" y="40" width="20" height="20" />
  </svg>`;
  const nestedRes = svgToSketchCurves(nestedSvg);
  assert.equal(nestedRes.loops.length, 3);
  assert.equal(nestedRes.profiles.length, 2, 'outer+hole profile AND inner island outer profile');
  const byId = new Map(nestedRes.loops.map(l => [l.sourceId, l]));
  assert.equal(byId.get('outer').role, 'outer');
  assert.equal(byId.get('outer').orientation, 'ccw');
  assert.equal(byId.get('hole').role, 'hole');
  assert.equal(byId.get('hole').orientation, 'cw');
  assert.equal(byId.get('island').role, 'outer');
  assert.equal(byId.get('island').orientation, 'ccw');
  near(nestedRes.profiles[0].netArea, 100 * 100 - 60 * 60, 'outer frame netArea');
  near(nestedRes.profiles[1].netArea, 20 * 20, 'inner island netArea');
});

test('#4110 Preserves exact W3C SVG 1.1 F.6.5 rotated elliptical arcs (xAxisRotation = 90°, 30°, 45°) with accurate bounds, area, points, and tangents', () => {
  const evalCubic = (seg, u) => {
    const om = 1 - u;
    const [p0, p1, p2, p3] = seg.controlPoints;
    return [
      om * om * om * p0[0] + 3 * om * om * u * p1[0] + 3 * om * u * u * p2[0] + u * u * u * p3[0],
      om * om * om * p0[1] + 3 * om * om * u * p1[1] + 3 * om * u * u * p2[1] + u * u * u * p3[1],
    ];
  };
  const unit2 = (dx, dy) => {
    const l = Math.hypot(dx, dy);
    return [dx / l, dy / l];
  };

  // Case 1: Vertical ellipse via xAxisRotation=90°, rx=20, ry=10 centered at SVG (50, 50) -> CAD (50, 50)
  // Exact extents: x in [40, 60] (width 20), y in [30, 70] (height 40), area = pi * 20 * 10
  const rot90Svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
    <path d="M 50 30 A 20 10 90 0 1 60 50 A 20 10 90 0 1 50 70 A 20 10 90 0 1 40 50 A 20 10 90 0 1 50 30 Z" />
  </svg>`;
  const res90 = svgToSketchCurves(rot90Svg);
  assert.equal(res90.profiles.length, 1);
  const loop90 = res90.loops[0];
  assert.equal(loop90.selfIntersecting, false);
  near(loop90.bounds.min[0], 40, 'rot90 minX', 1e-3);
  near(loop90.bounds.max[0], 60, 'rot90 maxX', 1e-3);
  near(loop90.bounds.min[1], 30, 'rot90 minY', 1e-3);
  near(loop90.bounds.max[1], 70, 'rot90 maxY', 1e-3);
  near(loop90.area, Math.PI * 20 * 10, 'rot90 ellipse area', 0.05);

  // Verify every cubic segment has exact endpoint continuity, ellipse equation residual < 1e-4, and C1 tangent alignment
  for (let i = 0; i < loop90.segments.length; i++) {
    const seg = loop90.segments[i];
    const next = loop90.segments[(i + 1) % loop90.segments.length];
    assert.equal(seg.kind, 'nurbs');
    assert.equal(seg.degree, 3);
    assert.ok(Math.hypot(seg.end[0] - next.start[0], seg.end[1] - next.start[1]) < 1e-9, 'endpoint continuity');
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const [px, py] = evalCubic(seg, u);
      const dx = (px - 50) / 10;
      const dy = (py - 50) / 20;
      const radialErr = Math.abs(Math.hypot(dx, dy) - 1) * 10;
      assert.ok(radialErr < 1e-4, `rot90 u=${u} radial residual ${radialErr} mm exceeds 1e-4 mm`);
    }
    // C1 tangent continuity between consecutive cubic sub-arcs
    const cp2 = seg.controlPoints[2];
    const nextCp1 = next.controlPoints[1];
    const tOut = unit2(seg.end[0] - cp2[0], seg.end[1] - cp2[1]);
    const tIn = unit2(nextCp1[0] - next.start[0], nextCp1[1] - next.start[1]);
    const dotT = tOut[0] * tIn[0] + tOut[1] * tIn[1];
    assert.ok(dotT > 1 - 1e-6, `rot90 C1 tangent discontinuity at seg ${i}: dot=${dotT}`);
  }

  // Case 2 & 3: Oblique rotated ellipses (xAxisRotation = 30° and 45°, rx = 40, ry = 10)
  for (const rotDeg of [30, 45]) {
    const phi = (rotDeg * Math.PI) / 180;
    const rx = 40, ry = 10, cx = 60, cy = 60;
    const cosP = Math.cos(phi), sinP = Math.sin(phi);
    // Start at t = 0 and mid at t = pi (exact antipodal points on rotated ellipse in SVG space)
    const sx0 = cx + cosP * rx, sy0 = cy + sinP * rx;
    const sx1 = cx - cosP * rx, sy1 = cy - sinP * rx;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="120mm" viewBox="0 0 120 120">
      <path d="M ${sx0} ${sy0} A ${rx} ${ry} ${rotDeg} 0 1 ${sx1} ${sy1} A ${rx} ${ry} ${rotDeg} 0 1 ${sx0} ${sy0} Z" />
    </svg>`;
    const res = svgToSketchCurves(svg);
    assert.equal(res.profiles.length, 1, `rot${rotDeg}: expected 1 profile`);
    const loop = res.loops[0];
    assert.equal(loop.selfIntersecting, false);
    // Exact analytical extents of a rotated ellipse
    const halfW = Math.hypot(rx * cosP, ry * sinP);
    const halfH = Math.hypot(rx * sinP, ry * cosP);
    near(loop.bounds.min[0], cx - halfW, `rot${rotDeg} minX`, 0.05);
    near(loop.bounds.max[0], cx + halfW, `rot${rotDeg} maxX`, 0.05);
    near(loop.bounds.min[1], (120 - cy) - halfH, `rot${rotDeg} minY`, 0.05);
    near(loop.bounds.max[1], (120 - cy) + halfH, `rot${rotDeg} maxY`, 0.05);
    near(loop.area, Math.PI * rx * ry, `rot${rotDeg} area`, 0.5);

    // Every sample point on every cubic segment lies on the exact Y-flipped rotated ellipse (angle -phi in CAD Y-up)
    const cadCy = 120 - cy;
    const cadCos = Math.cos(-phi), cadSin = Math.sin(-phi);
    for (let i = 0; i < loop.segments.length; i++) {
      const seg = loop.segments[i];
      const next = loop.segments[(i + 1) % loop.segments.length];
      assert.equal(seg.kind, 'nurbs');
      assert.equal(seg.degree, 3);
      assert.ok(Math.hypot(seg.end[0] - next.start[0], seg.end[1] - next.start[1]) < 1e-6);
      for (const u of [0, 0.5, 1]) {
        const [px, py] = evalCubic(seg, u);
        const dx = px - cx;
        const dy = py - cadCy;
        // Inverse-rotate by -(-phi) = +phi to align with ellipse principal axes
        const lx = dx * cadCos + dy * cadSin;
        const ly = -dx * cadSin + dy * cadCos;
        const relErr = Math.abs(Math.hypot(lx / rx, ly / ry) - 1);
        assert.ok(relErr < 1e-4 && relErr * rx < 2e-3, `rot${rotDeg} seg ${i} u=${u} ellipse residual ${relErr * rx} mm (rel ${relErr})`);
      }
      // Tangent at segment endpoints must be orthogonal to the ellipse gradient (lx/rx^2, ly/ry^2)
      const [px0, py0] = seg.start;
      const dx0 = px0 - cx, dy0 = py0 - cadCy;
      const lx0 = dx0 * cadCos + dy0 * cadSin, ly0 = -dx0 * cadSin + dy0 * cadCos;
      const gxLocal = lx0 / (rx * rx), gyLocal = ly0 / (ry * ry);
      const gx = gxLocal * cadCos - gyLocal * cadSin;
      const gy = gxLocal * cadSin + gyLocal * cadCos;
      const [gnx, gny] = unit2(gx, gy);
      const cp1 = seg.controlPoints[1];
      const [tx, ty] = unit2(cp1[0] - seg.start[0], cp1[1] - seg.start[1]);
      assert.ok(Math.abs(tx * gnx + ty * gny) < 1e-4, `rot${rotDeg} seg ${i} start tangent not orthogonal to ellipse normal`);
    }
  }
});
