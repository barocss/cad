import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BarocssError,
  evaluateCadPart,
  kernelDiagnosticOf,
  parseDxf,
  revolveProfile,
  type BrepProjection,
  type ProjectedCurve,
  type ProfileSegmentInput,
} from '@barocss/cad';
import { lookupStandardSection, registerCadFramesOperations } from '@barocss/cad-frames';
import {
  BREAK_LINE_EDGE_PREFIX,
  applyBreakView,
  applyBreakViewToDocument,
  clipCurveToAxisSlab,
  computeSheetLayout,
  exportDrawingDxf,
  isBreakLineEdge,
  parseDrawingScale,
  projectBreps,
  renderPdf,
  validateDetailRegion,
  renderSvg,
} from '../src/index.js';

registerCadFramesOperations();

function polygonProfile(pts: readonly (readonly [number, number])[]): ProfileSegmentInput[] {
  return pts.map((start, i) => ({ kind: 'line', start, end: pts[(i + 1) % pts.length] }));
}

function makeLongTurnedShaft() {
  // 400 mm stepped cylindrical shaft revolved directly about the X axis with flanged ends and central through-bore
  const profile = polygonProfile([
    [0, 6],
    [0, 24],
    [28, 24],
    [28, 16],
    [48, 16],
    [48, 12],
    [352, 12],
    [352, 16],
    [372, 16],
    [372, 24],
    [400, 24],
    [400, 6],
  ]);
  return revolveProfile({
    profile,
    axis: { origin: [0, 0], direction: [1, 0] },
    angle: 360,
  });
}

function makeStructuralBeam(lengthMm: number, vertical = false) {
  const ipe = lookupStandardSection('IPE 120');
  assert.ok(ipe, 'expected EN IPE 120 standard section');
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'beam',
        kind: 'frame',
        section: ipe.spec,
        points: vertical ? [[0, 0, 0], [0, 0, lengthMm]] : [[0, 0, 0], [lengthMm, 0, 0]],
        segments: [[0, 1]],
      } as never,
    ],
  });
  return part.outputs[0].brep;
}

function sampleCurvePoints(curve: ProjectedCurve): [number, number][] {
  if (curve.kind === 'line') return [curve.a, curve.b];
  if (curve.kind === 'polyline') return [...curve.points];
  const pts: [number, number][] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const t = curve.t0 + ((curve.t1 - curve.t0) * i) / n;
    pts.push([
      curve.center[0] + curve.u[0] * Math.cos(t) + curve.v[0] * Math.sin(t),
      curve.center[1] + curve.u[1] * Math.cos(t) + curve.v[1] * Math.sin(t),
    ]);
  }
  return pts;
}

test('#30740 clipCurveToAxisSlab clips lines, circles, rotated ellipses, and polylines exactly', () => {
  // 1. Line crossing a removed band [30, 70] -> left [0, 30] and right [70, 100] shifted by -30 to [40, 70]
  const line: ProjectedCurve = { kind: 'line', a: [0, 10], b: [100, 10] };
  const leftLine = clipCurveToAxisSlab(line, 0, -Infinity, 30, 0);
  const rightLine = clipCurveToAxisSlab(line, 0, 70, Infinity, -30);
  assert.equal(leftLine.length, 1);
  assert.equal(rightLine.length, 1);
  assert.equal(leftLine[0].kind, 'line');
  assert.deepEqual(leftLine[0].b, [30, 10]);
  assert.equal(rightLine[0].kind, 'line');
  assert.deepEqual(rightLine[0].a, [40, 10]);
  assert.deepEqual(rightLine[0].b, [70, 10]);

  // 2. Full circle centered at (50, 0) with radius 30 clipped to X <= 35 (exact analytical arc!)
  const circle: ProjectedCurve = {
    kind: 'arc',
    center: [50, 0],
    u: [30, 0],
    v: [0, 30],
    t0: 0,
    t1: 2 * Math.PI,
  };
  const leftCircle = clipCurveToAxisSlab(circle, 0, -Infinity, 35, 0);
  assert.equal(leftCircle.length, 1);
  assert.equal(leftCircle[0].kind, 'arc');
  for (const [x, y] of sampleCurvePoints(leftCircle[0])) {
    assert.ok(x <= 35 + 1e-6, `circle arc exceeded cut X=35: ${x}`);
    assert.ok(Math.abs(Math.hypot(x - 50, y) - 30) <= 1e-6, 'clipped point must lie exactly on original circle');
  }

  // 3. Rotated ellipse clipped along Y >= 12 and shifted by -10
  const ellipse: ProjectedCurve = {
    kind: 'arc',
    center: [20, 10],
    u: [18, 12],
    v: [-6, 14],
    t0: 0,
    t1: 2 * Math.PI,
  };
  const topEllipse = clipCurveToAxisSlab(ellipse, 1, 12, Infinity, -10);
  assert.ok(topEllipse.length >= 1);
  for (const piece of topEllipse) {
    assert.equal(piece.kind, 'arc');
    for (const [, y] of sampleCurvePoints(piece)) {
      assert.ok(y >= 2 - 1e-6, `shifted ellipse fell below cut Y=2: ${y}`);
    }
  }

  // 4. Polyline dipping in and out of a slab splits into disjoint shifted polylines
  const poly: ProjectedCurve = {
    kind: 'polyline',
    points: [[0, 0], [20, 5], [50, 10], [80, 5], [100, 0]],
  };
  const leftPoly = clipCurveToAxisSlab(poly, 0, -Infinity, 30, 0);
  const rightPoly = clipCurveToAxisSlab(poly, 0, 70, Infinity, -30);
  assert.equal(leftPoly.length, 1);
  assert.equal(rightPoly.length, 1);
  assert.equal(leftPoly[0].kind, 'polyline');
  assert.equal(rightPoly[0].kind, 'polyline');
  assert.ok(Math.abs(leftPoly[0].points[leftPoly[0].points.length - 1][0] - 30) <= 1e-6);
  assert.ok(Math.abs(rightPoly[0].points[0][0] - 40) <= 1e-6);
});

test('#30740 applyBreakView shortens curved 400mm turned shaft (SVG + Vector PDF + Layered DXF)', () => {
  const shaft = makeLongTurnedShaft();
  const frontDoc = projectBreps([shaft], {
    view: 'front',
    fillMode: 'vector',
  });
  const isoDoc = projectBreps([shaft], { view: 'iso' });
  const front = frontDoc.views[0];
  const origWidth = front.projection.max[0] - front.projection.min[0];
  assert.ok(origWidth > 395, `expected ~400 mm shaft span, got ${origWidth}`);

  // Attach a representative vector fill polygon spanning the shaft to verify Sutherland-Hodgman gap clipping
  const frontWithFill = {
    ...front,
    fills: [{
      color: '#cbd5e1',
      polygons: [[[0, -12], [400, -12], [400, 12], [0, 12]] as [number, number][]],
    }],
  };

  // Break the uniform central span [95, 305] with a 12 mm curved break gap
  const brokenFront = applyBreakView(frontWithFill, {
    orientation: 'vertical',
    start: 95,
    end: 305,
    gap: 12,
    style: 'curved',
  });

  const brokenWidth = brokenFront.projection.max[0] - brokenFront.projection.min[0];
  assert.ok(brokenWidth < origWidth - 190, `expected ~198 mm collapsed length, got ${origWidth} -> ${brokenWidth}`);
  assert.equal(brokenFront.bands.length, 1);
  assert.equal(brokenFront.bands[0].gap, 12);
  assert.equal(brokenFront.totalCollapsedLength, 198);

  // mapPoint returns null strictly inside removed gap and exact shifted coords outside
  assert.equal(brokenFront.mapPoint([200, 0]), null);
  assert.deepEqual(brokenFront.mapPoint([40, 12]), [40, 12]);
  assert.deepEqual(brokenFront.mapPoint([360, 12]), [162, 12]);

  // Verify zero non-break model edges intrude into the open gap (leftCut, rightCut)
  const { leftCut, rightCut } = brokenFront.bands[0];
  let breakEdgeCount = 0;
  for (const edge of brokenFront.projection.edges) {
    if (isBreakLineEdge(edge)) {
      breakEdgeCount++;
      assert.ok(edge.name.startsWith(BREAK_LINE_EDGE_PREFIX));
      continue;
    }
    for (const piece of edge.pieces) {
      for (const [x] of sampleCurvePoints(piece.curve)) {
        assert.ok(
          x <= leftCut + 1e-5 || x >= rightCut - 1e-5,
          `model curve leaked into break gap (${leftCut}, ${rightCut}) at x=${x}`,
        );
      }
    }
  }
  assert.equal(breakEdgeCount, 2, 'expected paired left/right curved break lines');

  // Verify vector fills were clipped cleanly and do not cross the open break gap
  assert.ok(brokenFront.fills && brokenFront.fills.length > 0);
  for (const fill of brokenFront.fills) {
    for (const ring of fill.polygons) {
      const xs = ring.map(p => p[0]);
      const crossesGap = Math.min(...xs) < leftCut - 1e-4 && Math.max(...xs) > rightCut + 1e-4;
      assert.equal(crossesGap, false, 'fill polygon must not bridge across break gap');
    }
  }

  // Also test angled iso view where circular shaft rims project as curved ellipses!
  const iso = isoDoc.views[0];
  const isoMid = 0.5 * (iso.projection.min[0] + iso.projection.max[0]);
  const brokenIso = applyBreakView(iso, {
    orientation: 'vertical',
    start: isoMid - 60,
    end: isoMid + 60,
    gap: 10,
    style: 'curved',
  });
  const isoHasArcs = brokenIso.projection.edges.some(e => e.pieces.some(p => p.curve.kind === 'arc'));
  assert.equal(isoHasArcs, true, 'broken isometric shaft must retain analytical elliptical/circular arcs');

  // 1. SVG output with semantic metadata & hidden bore lines
  const brokenDoc = { views: [brokenFront], diagnostics: [] };
  const svg = renderSvg(brokenDoc, { hiddenLines: true, semanticMetadata: true, viewLabels: true, width: 800, height: 320 });
  assert.ok(svg.includes('data-edge-kind="break-line"'));
  assert.ok(svg.includes('stroke-dasharray="4 4"'), 'hidden bore lines preserved');

  // 2. Vector PDF output on A4 landscape -> larger scale than unbroken shaft!
  const unbrokenPdf = renderPdf({ views: [front], diagnostics: [] }, { sheetSize: 'A4', orientation: 'landscape' });
  const brokenPdf = renderPdf(brokenDoc, { sheetSize: 'A4', orientation: 'landscape', includeHidden: true });
  assert.ok(Buffer.from(brokenPdf.bytes.subarray(0, 8)).toString('ascii').startsWith('%PDF-1.4'));
  assert.ok(
    brokenPdf.layout.scale > unbrokenPdf.layout.scale,
    `broken view should fit at a larger sheet scale (${brokenPdf.layout.scale} vs ${unbrokenPdf.layout.scale})`,
  );

  // 3. Layered DXF output (strict roundtrip-parseable by parseDxf)
  const dxf = exportDrawingDxf(brokenDoc, { includeHidden: true });
  assert.ok(dxf.layerCounts.VISIBLE > 0);
  assert.ok(dxf.layerCounts.HIDDEN > 0);
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0);
  assert.ok(parsed.document.entities.length >= dxf.layerCounts.VISIBLE);

  // Also verify curved broken isometric shaft exports clean elliptical/arc DXF entities
  const isoDxf = exportDrawingDxf({ views: [brokenIso], diagnostics: [] }, { includeHidden: false });
  const parsedIso = parseDxf(isoDxf.text, { strict: true });
  assert.equal(parsedIso.warnings.length, 0);
  assert.ok(
    parsedIso.document.entities.some(e => e.type === 'arc' || e.type === 'ellipse'),
    'broken curved shaft DXF must preserve analytical arc/ellipse entities',
  );
});

test('#30740 applyBreakView shortens 1200mm @barocss/cad-frames I-beam (vertical + horizontal zigzag & multi-break)', () => {
  // 1. Horizontal 1200 mm IPE 120 structural beam broken with two vertical zigzag bands
  const beam = makeStructuralBeam(1200, false);
  const beamDoc = projectBreps([beam], { view: 'front' });
  const brokenDoc = applyBreakViewToDocument(beamDoc, 'front', {
    orientation: 'vertical',
    style: 'zigzag',
    breaks: [
      { start: 180, end: 520, gap: 18 },
      { start: 680, end: 1020, gap: 18 },
    ],
  });
  const origSpan = beamDoc.views[0].projection.max[0] - beamDoc.views[0].projection.min[0];
  const nextSpan = brokenDoc.views[0].projection.max[0] - brokenDoc.views[0].projection.min[0];
  assert.ok(origSpan > 1195);
  assert.ok(nextSpan < 600, `expected two 340mm breaks to compress 1200mm beam below 600mm, got ${nextSpan}`);
  const breakLines = brokenDoc.views[0].projection.edges.filter(isBreakLineEdge);
  assert.equal(breakLines.length, 4, 'two break bands produce 4 zigzag break lines');

  const pdf = renderPdf(brokenDoc, { sheetSize: 'A4', orientation: 'landscape', includeHidden: true });
  const origPdf = renderPdf(beamDoc, { sheetSize: 'A4', orientation: 'landscape' });
  assert.ok(pdf.layout.scale > origPdf.layout.scale);
  const dxf = exportDrawingDxf(brokenDoc, { includeHidden: true });
  const parsedBeam = parseDxf(dxf.text, { strict: true });
  assert.equal(parsedBeam.warnings.length, 0);
  assert.ok(parsedBeam.document.entities.length > 10);

  // 2. Vertical 1000 mm structural column broken horizontally (orientation: 'horizontal')
  const column = makeStructuralBeam(1000, true);
  const colDoc = projectBreps([column], { view: 'front' });
  const colFront = colDoc.views[0];
  const origH = colFront.projection.max[1] - colFront.projection.min[1];
  assert.ok(origH > 995);

  const brokenCol = applyBreakView(colFront, {
    orientation: 'horizontal',
    start: 220,
    end: 780,
    gap: 20,
    style: 'zigzag',
  });
  const nextH = brokenCol.projection.max[1] - brokenCol.projection.min[1];
  assert.ok(nextH < origH - 520, `expected horizontal break to compress 1000mm column, got ${origH} -> ${nextH}`);
  assert.equal(brokenCol.mapPoint([0, 500]), null);
  assert.deepEqual(brokenCol.mapPoint([0, 900]), [0, 360]);
});

test('#30740 applyBreakView validates invalid options and supports raw BrepProjection input', () => {
  const proj: BrepProjection = {
    right: [1, 0, 0],
    up: [0, 1, 0],
    toward: [0, 0, 1],
    min: [0, 0],
    max: [100, 20],
    edges: [
      { name: 'e0', kind: 'line', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [0, 0], b: [100, 0] } }] },
    ],
  };

  // Raw BrepProjection overload
  const res = applyBreakView(proj, { start: 30, end: 70, gap: 6, style: 'straight' });
  assert.equal(res.totalCollapsedLength, 34);
  assert.equal(res.projection.edges.filter(isBreakLineEdge).length, 2);

  // Validation guards
  assert.throws(() => applyBreakView(proj, {}), /at least one break interval/i);
  assert.throws(() => applyBreakView(proj, { start: 60, end: 40 }), /end > start/i);
  assert.throws(() => applyBreakView(proj, { start: 30, end: 50, gap: 20 }), /0 <= gap < \(end - start\)/i);
  assert.throws(() => applyBreakView(proj, { breaks: [{ start: 20, end: 50 }, { start: 45, end: 70 }] }), /non-overlapping/i);
  assert.throws(() => applyBreakViewToDocument({ views: [{ id: 'front', projection: proj }], diagnostics: [] }, 'top', { start: 20, end: 50 }), /not found/i);
});

test('Top-14 #8: projection validation errors throw BarocssError with structured KernelDiagnostic and recoveryHint', () => {
  const proj: BrepProjection = {
    right: [1, 0, 0],
    up: [0, 1, 0],
    toward: [0, 0, 1],
    min: [0, 0],
    max: [100, 20],
    edges: [
      { name: 'e0', kind: 'line', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [0, 0], b: [100, 0] } }] },
    ],
  };

  const cases: Array<{ label: string; run: () => unknown; expectedCode: string }> = [
    { label: 'break orientation', run: () => applyBreakView(proj, { orientation: 'diagonal' as 'vertical', start: 20, end: 50 }), expectedCode: 'BREAK_VIEW_ORIENTATION_INVALID' },
    { label: 'break gap', run: () => applyBreakView(proj, { start: 30, end: 50, gap: 25 }), expectedCode: 'BREAK_VIEW_GAP_INVALID' },
    { label: 'break missing target', run: () => applyBreakViewToDocument({ views: [{ id: 'front', projection: proj }], diagnostics: [] }, 'rear', { start: 20, end: 50 }), expectedCode: 'BREAK_VIEW_TARGET_NOT_FOUND' },
    { label: 'detail radius', run: () => validateDetailRegion({ shape: 'circle', center: [10, 10], radius: -4 }), expectedCode: 'DETAIL_REGION_RADIUS_INVALID' },
    { label: 'drawing scale', run: () => parseDrawingScale('1:0'), expectedCode: 'DRAWING_SCALE_RATIO_INVALID' },
    { label: 'sheet empty views', run: () => computeSheetLayout({ views: [], diagnostics: [] }), expectedCode: 'SHEET_VIEW_COUNT_INVALID' },
  ];

  for (const c of cases) {
    let caught: unknown;
    try {
      c.run();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof BarocssError, `${c.label}: expected BarocssError`);
    assert.equal(caught.code, c.expectedCode, `${c.label}: unexpected code`);
    const diag = kernelDiagnosticOf(caught);
    assert.ok(diag, `${c.label}: expected KernelDiagnostic`);
    assert.equal(diag.diagnosticCode, c.expectedCode, `${c.label}: unexpected diagnosticCode`);
    assert.ok(typeof diag.recoveryHint === 'string' && diag.recoveryHint.length > 10, `${c.label}: expected actionable recoveryHint`);
  }
});

test('#5437 applyBreakView rejects out-of-bounds or full-annihilation break bands with BREAK_VIEW_BAND_OUT_OF_BOUNDS', () => {
  const proj: BrepProjection = {
    right: [1, 0, 0],
    up: [0, 1, 0],
    toward: [0, 0, 1],
    min: [0, 0],
    max: [60, 20],
    edges: [
      { name: 'e0', kind: 'line', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [0, 0], b: [60, 0] } }] },
      { name: 'e1', kind: 'line', ends: null, circle: null, pieces: [{ visible: true, curve: { kind: 'line', a: [60, 0], b: [60, 20] } }] },
    ],
  };

  const badCases: Array<{ label: string; run: () => unknown }> = [
    { label: 'vertical covers 100% [-100, 200]', run: () => applyBreakView(proj, { orientation: 'vertical', start: -100, end: 200, gap: 4 }) },
    { label: 'vertical touches min [0, 30]', run: () => applyBreakView(proj, { orientation: 'vertical', start: 0, end: 30, gap: 4 }) },
    { label: 'vertical touches max [30, 60]', run: () => applyBreakView(proj, { orientation: 'vertical', start: 30, end: 60, gap: 4 }) },
    { label: 'vertical entirely left of min [-40, -10]', run: () => applyBreakView(proj, { orientation: 'vertical', start: -40, end: -10, gap: 2 }) },
    { label: 'vertical entirely right of max [70, 90]', run: () => applyBreakView(proj, { orientation: 'vertical', start: 70, end: 90, gap: 2 }) },
    { label: 'horizontal covers 100% [-10, 50]', run: () => applyBreakView(proj, { orientation: 'horizontal', start: -10, end: 50, gap: 2 }) },
    { label: 'multi-band with second band touching max', run: () => applyBreakView(proj, { breaks: [{ start: 10, end: 20, gap: 2 }, { start: 40, end: 60, gap: 2 }] }) },
    {
      label: 'degenerate zero-span projection bounds',
      run: () => applyBreakView({ ...proj, min: [10, 0], max: [10, 20] }, { orientation: 'vertical', start: 9, end: 11, gap: 0.5 }),
    },
    {
      label: 'non-finite projection bounds',
      run: () => applyBreakView({ ...proj, min: [NaN, 0], max: [60, 20] }, { orientation: 'vertical', start: 10, end: 50, gap: 2 }),
    },
  ];

  for (const c of badCases) {
    let caught: unknown;
    try {
      c.run();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof BarocssError, `${c.label}: expected BarocssError`);
    assert.equal(caught.code, 'BREAK_VIEW_BAND_OUT_OF_BOUNDS', `${c.label}: unexpected code`);
    const diag = kernelDiagnosticOf(caught);
    assert.ok(diag, `${c.label}: expected KernelDiagnostic`);
    assert.equal(diag.diagnosticCode, 'BREAK_VIEW_BAND_OUT_OF_BOUNDS', `${c.label}: unexpected diagnosticCode`);
    assert.ok(typeof diag.recoveryHint === 'string' && diag.recoveryHint.length > 10);
  }

  // Strictly interior band succeeds and preserves both end segments
  const valid = applyBreakView(proj, { orientation: 'vertical', start: 15, end: 45, gap: 4, style: 'zigzag' });
  assert.equal(valid.totalCollapsedLength, 26);
  assert.ok(valid.projection.edges.some(e => !isBreakLineEdge(e)));
});
