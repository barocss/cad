import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateCadPart,
  parseDxf,
  revolveProfile,
  transformBrep,
  type BrepProjection,
  type ProjectedCurve,
} from '@barocss/cad';
import {
  DEFAULT_DIMENSION_TEXT_HEIGHT_MM,
  MAX_DIMENSION_TEXT_HEIGHT_MM,
  MIN_DIMENSION_TEXT_HEIGHT_MM,
  applyBreakView,
  detectSilhouetteExtrema,
  exportDrawingDxf,
  isBreakLineEdge,
  overallHeightDimensionForProjection,
  projectBreps,
  projectFourViews,
  renderPdf,
  renderSvg,
  resolveDimensionTextHeightMm,
  type DrawingDimension,
} from '../src/index.js';

function makeBoxPart(w: number, d: number, h: number) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: h },
    ],
  }).outputs[0].brep;
}

function makeBoxDomePart() {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'd', kind: 'dome', target: 'b', face: 'b.top', height: 15 },
    ],
  }).outputs[0].brep;
}

function makeSphereBrep(radius: number) {
  return revolveProfile({
    profile: [
      { kind: 'line', start: [0, 0], end: [0, radius * 2] },
      { kind: 'arc', start: [0, radius * 2], end: [0, 0], center: [0, radius], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeCylindricalCapDome() {
  return transformBrep(
    revolveProfile({
      profile: [
        { kind: 'line', start: [0, 0], end: [20, 0] },
        { kind: 'line', start: [20, 0], end: [20, 15] },
        { kind: 'arc', start: [20, 15], end: [0, 25], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [0, 25], end: [0, 0] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }),
    { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 0, 0] },
  );
}

function curveSpan(curve: ProjectedCurve): number {
  if (curve.kind === 'line') return Math.hypot(curve.b[0] - curve.a[0], curve.b[1] - curve.a[1]);
  if (curve.kind === 'polyline') {
    let total = 0;
    for (let i = 0; i + 1 < curve.points.length; i++) {
      total += Math.hypot(curve.points[i + 1][0] - curve.points[i][0], curve.points[i + 1][1] - curve.points[i][1]);
    }
    return total;
  }
  const scale = Math.max(Math.hypot(curve.u[0], curve.u[1]), Math.hypot(curve.v[0], curve.v[1]));
  return Math.abs(curve.t1 - curve.t0) * scale;
}

test('#30687 configurable dimensionTextHeightMm + per-dimension textHeightMm across SVG, PDF, and DXF', () => {
  // 1. Clamping & fallback contract
  assert.equal(DEFAULT_DIMENSION_TEXT_HEIGHT_MM, 3.5);
  assert.equal(MIN_DIMENSION_TEXT_HEIGHT_MM, 1);
  assert.equal(MAX_DIMENSION_TEXT_HEIGHT_MM, 50);
  assert.equal(resolveDimensionTextHeightMm(undefined, undefined), 3.5);
  assert.equal(resolveDimensionTextHeightMm(0.2), 1);
  assert.equal(resolveDimensionTextHeightMm(120), 50);
  assert.equal(resolveDimensionTextHeightMm(Number.NaN, 5), 5);
  assert.equal(resolveDimensionTextHeightMm(Number.NaN, Number.NaN), 3.5);
  assert.equal(resolveDimensionTextHeightMm(undefined, 6), 6);
  assert.equal(resolveDimensionTextHeightMm(9.5, 6), 9.5);

  const box = makeBoxPart(80, 50, 30);
  const doc = projectBreps([box], { view: 'front' });
  const dims: DrawingDimension[] = [
    { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [80, 0], axis: 'horizontal', offset: -12 },
    { kind: 'linear', viewId: 'front', p1: [80, 0], p2: [80, 30], axis: 'vertical', offset: 12, textHeightMm: 8.5 },
    { kind: 'radius', viewId: 'front', center: [40, 15], radius: 6, textHeightMm: 2 },
  ];

  // 2. SVG honors sheet dimensionTextHeightMm=5 and per-dim overrides (8.5, 2)
  const svg = renderSvg(doc, { dimensions: dims, dimensionTextHeightMm: 5, width: 700, height: 420 });
  assert.ok(svg.includes('data-dimension-text-height-mm="5"'));
  assert.ok(svg.includes('data-dimension-text-height-mm="8.5"'));
  assert.ok(svg.includes('data-dimension-text-height-mm="2"'));

  // 3. Vector PDF 1.4 encodes exact proportional font sizes (mm * 72 / 25.4 pt)
  const pdf = renderPdf(
    { projection: doc, dimensions: dims, dimensionTextHeightMm: 5 },
    { sheet: 'A4', orientation: 'landscape' },
  );
  const pdfText = Buffer.from(pdf.bytes).toString('latin1');
  const expectedPt5 = (5 * (72 / 25.4)).toFixed(4).replace(/\.?0+$/, '');
  const expectedPt85 = (8.5 * (72 / 25.4)).toFixed(4).replace(/\.?0+$/, '');
  const expectedPt2 = (2 * (72 / 25.4)).toFixed(4).replace(/\.?0+$/, '');
  assert.ok(pdfText.includes(`/F1 ${expectedPt5} Tf`), `expected /F1 ${expectedPt5} Tf in PDF`);
  assert.ok(pdfText.includes(`/F1 ${expectedPt85} Tf`), `expected /F1 ${expectedPt85} Tf in PDF`);
  assert.ok(pdfText.includes(`/F1 ${expectedPt2} Tf`), `expected /F1 ${expectedPt2} Tf in PDF`);

  // 4. Layered AC1015 DXF encodes exact group code 40 text heights (parsed strictly by parseDxf)
  const dxf = exportDrawingDxf(
    { projection: doc, dimensions: dims, dimensionTextHeightMm: 5 },
    { sheet: 'A4', orientation: 'landscape' },
  );
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0);
  const dimTexts = parsed.document.entities.filter(e => e.type === 'text' && e.layer === 'DIM') as Array<{ height: number; text: string }>;
  const heights = dimTexts.map(t => Number(t.height.toFixed(2))).sort((a, b) => a - b);
  assert.deepEqual(heights, [2, 5, 8.5], `expected DXF DIM text heights [2, 5, 8.5], got ${JSON.stringify(heights)}`);
});

test('#30806 break-view tangent arcs kissing vertical & horizontal cut lines produce 0 degenerate segments', () => {
  // Adversarial synthetic projection containing:
  // 1) Circle strictly on left kept side kissing X=40 tangentially (center (25, 0), r=15)
  // 2) Circle strictly inside removed band [40, 80] kissing BOTH X=40 & X=80 (center (60, 0), r=20)
  // 3) Circle strictly on right kept side kissing X=80 tangentially (center (95, 0), r=15)
  // 4) Rotated ellipse kissing X=40 tangentially from left (center (30, 20), u=[10, 0], v=[0, 6])
  // 5) Horizontal top/bottom rail lines spanning X=[0, 120]
  const proj: BrepProjection = {
    right: [1, 0, 0],
    up: [0, 1, 0],
    toward: [0, 0, 1],
    min: [0, -25],
    max: [120, 30],
    edges: [
      {
        name: 'top_rail', kind: 'line', ends: null, circle: null,
        pieces: [{ visible: true, curve: { kind: 'line', a: [0, 28], b: [120, 28] } }],
      },
      {
        name: 'bot_rail', kind: 'line', ends: null, circle: null,
        pieces: [{ visible: true, curve: { kind: 'line', a: [0, -25], b: [120, -25] } }],
      },
      {
        name: 'left_tangent_circle', kind: 'circle', ends: null, circle: null,
        pieces: [{ visible: true, curve: { kind: 'arc', center: [25, 0], u: [15, 0], v: [0, 15], t0: -Math.PI, t1: Math.PI } }],
      },
      {
        name: 'gap_double_tangent_circle', kind: 'circle', ends: null, circle: null,
        pieces: [{ visible: true, curve: { kind: 'arc', center: [60, 0], u: [20, 0], v: [0, 20], t0: 0, t1: 2 * Math.PI } }],
      },
      {
        name: 'right_tangent_circle', kind: 'circle', ends: null, circle: null,
        pieces: [{ visible: true, curve: { kind: 'arc', center: [95, 0], u: [15, 0], v: [0, 15], t0: 0, t1: 2 * Math.PI } }],
      },
      {
        name: 'left_tangent_ellipse', kind: 'curve', ends: null, circle: null,
        pieces: [{ visible: true, curve: { kind: 'arc', center: [30, 20], u: [10, 0], v: [0, 6], t0: -Math.PI, t1: Math.PI } }],
      },
    ],
  };

  // Vertical break removing [40, 80] with 8 mm gap
  const brokenV = applyBreakView(proj, { orientation: 'vertical', start: 40, end: 80, gap: 8, style: 'curved' });
  const namesV = new Set(brokenV.projection.edges.map(e => e.name));
  assert.equal(namesV.has('gap_double_tangent_circle'), false, 'circle kissing gap from inside must produce 0 degenerate segments');
  assert.equal(namesV.has('left_tangent_circle'), true);
  assert.equal(namesV.has('right_tangent_circle'), true);
  assert.equal(namesV.has('left_tangent_ellipse'), true);

  // Kept tangent circles must stay as a SINGLE intact 2π arc (never split at tangent point!)
  const leftCircleEdge = brokenV.projection.edges.find(e => e.name === 'left_tangent_circle')!;
  assert.equal(leftCircleEdge.pieces.length, 1, 'tangent kept circle must remain 1 unsplit piece');
  const rightCircleEdge = brokenV.projection.edges.find(e => e.name === 'right_tangent_circle')!;
  assert.equal(rightCircleEdge.pieces.length, 1);

  // Assert ZERO degenerate/zero-length pieces across entire broken projection
  for (const edge of brokenV.projection.edges) {
    assert.ok(edge.pieces.length > 0);
    for (const p of edge.pieces) {
      assert.ok(curveSpan(p.curve) > 1e-4, `degenerate zero-length piece on ${edge.name}`);
    }
  }

  // Horizontal tangent break removing Y=[0, 20] (top of left circle at Y=15 is clipped, bottom of ellipse at Y=14 is clipped, tangent line at Y=0 kisses)
  const brokenH = applyBreakView(proj, { orientation: 'horizontal', start: -15, end: 15, gap: 6, style: 'zigzag' });
  for (const edge of brokenH.projection.edges) {
    for (const p of edge.pieces) {
      assert.ok(curveSpan(p.curve) > 1e-4, `degenerate zero-length piece in horizontal break on ${edge.name}`);
    }
  }

  // Verify clean SVG, Vector PDF, and strict parseDxf roundtrip on both vertical & horizontal tangent breaks
  for (const broken of [brokenV, brokenH]) {
    const bDoc = { views: [{ id: 'front', projection: broken.projection }], diagnostics: [] };
    const svg = renderSvg(bDoc, { semanticMetadata: true });
    assert.ok(svg.includes('data-edge-kind="break-line"'));
    const pdf = renderPdf(bDoc, { sheet: 'A4', orientation: 'landscape' });
    assert.ok(Buffer.from(pdf.bytes.subarray(0, 8)).toString('ascii').startsWith('%PDF-1.4'));
    const dxf = exportDrawingDxf(bDoc, { sheet: 'A4', orientation: 'landscape' });
    const parsed = parseDxf(dxf.text, { strict: true });
    assert.equal(parsed.warnings.length, 0);
    assert.ok(broken.projection.edges.some(isBreakLineEdge));
  }
});

test('#30807 sphere & dome silhouette apex extrema snap overall height dimensions to exact apex', () => {
  // 1. Full sphere R=20 (diameter 40): hardened bounds eliminate polyline chord sag
  const sphere = makeSphereBrep(20);
  const sphereViews = projectFourViews([sphere]);
  const sphereFront = sphereViews.views.find(v => v.id === 'front')!;
  assert.ok(Math.abs(sphereFront.projection.min[0] - (-20)) <= 1e-9, `sphere minX=${sphereFront.projection.min[0]}`);
  assert.ok(Math.abs(sphereFront.projection.max[0] - 20) <= 1e-9, `sphere maxX=${sphereFront.projection.max[0]}`);
  assert.ok(Math.abs(sphereFront.projection.min[1] - (-20)) <= 1e-9, `sphere minY=${sphereFront.projection.min[1]}`);
  assert.ok(Math.abs(sphereFront.projection.max[1] - 20) <= 1e-9, `sphere maxY=${sphereFront.projection.max[1]}`);

  const sphereExtrema = detectSilhouetteExtrema(sphereFront.projection);
  assert.ok(sphereExtrema);
  assert.ok(Math.abs((sphereExtrema.top.point[1] - sphereExtrema.bottom.point[1]) - 40) < 1e-3);
  assert.ok(sphereExtrema.curvedApexes.length >= 2);

  // 2. Box (40x40x20) + Dome (h=15) -> true overall height = 35.00 mm at dome apex (20, 35)
  const boxDome = makeBoxDomePart();
  const bdViews = projectFourViews([boxDome]);
  const bdFront = bdViews.views.find(v => v.id === 'front')!;
  const bdExtrema = detectSilhouetteExtrema(bdFront.projection);
  assert.ok(bdExtrema);
  assert.ok(Math.abs(bdExtrema.top.point[1] - 35) < 1e-3, `expected dome apex Y=35, got ${bdExtrema.top.point[1]}`);
  assert.ok(Math.abs(bdExtrema.top.point[0] - 20) < 0.1, `expected dome apex X=20, got ${bdExtrema.top.point[0]}`);
  assert.ok(Math.abs(bdExtrema.bottom.point[1] - 0) < 1e-6);

  const heightDim = overallHeightDimensionForProjection(bdFront.projection, { viewId: 'front', textHeightMm: 4.5 });
  assert.ok(heightDim && heightDim.kind === 'linear');
  assert.ok(Math.abs(heightDim.p2[1] - 35) < 1e-3);

  // Verify dome overall height dimension renders cleanly across SVG, PDF, and DXF
  const svg = renderSvg({ views: [bdFront], diagnostics: [] }, { dimensions: [heightDim] });
  assert.ok(svg.includes('35'));
  assert.ok(svg.includes('data-dimension-text-height-mm="4.5"'));
  const pdf = renderPdf({ projection: { views: [bdFront], diagnostics: [] }, dimensions: [heightDim] }, { sheet: 'A4' });
  assert.ok(Buffer.from(pdf.bytes.subarray(0, 8)).toString('ascii').startsWith('%PDF-1.4'));
  const dxf = exportDrawingDxf({ projection: { views: [bdFront], diagnostics: [] }, dimensions: [heightDim] }, { sheet: 'A4' });
  const parsedDxf = parseDxf(dxf.text, { strict: true });
  assert.equal(parsedDxf.warnings.length, 0);
  const dimText = parsedDxf.document.entities.find(e => e.type === 'text' && e.layer === 'DIM') as { height: number; text: string } | undefined;
  assert.ok(dimText && Math.abs(dimText.height - 4.5) < 1e-6);

  // 3. Cylindrical base + partial spherical cap (Z=0..25) -> true overall height = 25.00 mm (underside NOT extended!)
  const cap = makeCylindricalCapDome();
  const capFront = projectBreps([cap], { view: 'front' }).views[0];
  assert.ok(Math.abs(capFront.projection.min[1] - 0) <= 1e-6, `cap minY should stay 0, got ${capFront.projection.min[1]}`);
  assert.ok(Math.abs(capFront.projection.max[1] - 25) <= 1e-6, `cap maxY should be 25, got ${capFront.projection.max[1]}`);
  const capDim = overallHeightDimensionForProjection(capFront.projection, { viewId: 'front' });
  assert.ok(capDim && capDim.kind === 'linear' && Math.abs((capDim.p2[1] - capDim.p1[1]) - 25) < 1e-3);

  // 4. Verify co-spherical apex silhouette is solid visible (no false self-occlusion),
  //    while a genuine front occluder wall still keeps the occluded dome silhouette hidden!
  const domeSil = bdFront.projection.edges.find(e => e.kind === 'silhouette')!;
  assert.equal(domeSil.pieces.every(p => p.visible), true, 'unoccluded dome apex silhouette must be fully visible');
  const frontWall = transformBrep(makeBoxPart(50, 5, 45), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [-5, -15, 0],
  });
  const occludedFront = projectBreps([boxDome, frontWall], { view: 'front' }).views[0];
  const occludedDomeSil = occludedFront.projection.edges.find(e => e.name === domeSil.name);
  assert.ok(occludedDomeSil && occludedDomeSil.pieces.some(p => !p.visible), 'genuinely occluded dome silhouette must stay hidden');
});
