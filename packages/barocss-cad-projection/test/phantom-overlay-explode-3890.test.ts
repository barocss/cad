import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, parseDxf, transformBrep, type Brep } from '@barocss/cad';
import {
  DRAWING_DXF_PHANTOM_LAYER,
  DRAWING_DXF_PHANTOM_LINETYPE,
  EXPLODE_TRAIL_CENTER_PREFIX,
  EXPLODE_TRAIL_EDGE_PREFIX,
  PHANTOM_OVERLAY_EDGE_PREFIX,
  appendExplodeTrailsToProjection,
  computeExplodeTrails,
  explodeBrepsWithTrails,
  exportDrawingDxf,
  isExplodeTrailEdge,
  isPhantomOverlayEdge,
  projectAssemblyViewWithOverlays,
  projectBreps,
  renderDrawingSheetSvg,
  renderPdf,
  renderSvg,
  type ProjectionDocument,
} from '../src/index.js';

function createBoxBrep(dims: { width: number; height: number; depth: number }): Brep {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [dims.width, dims.height] },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: dims.depth },
    ],
  });
  return res.outputs[0].brep;
}

function rotateZ90Matrix(): readonly [number, number, number, number, number, number, number, number, number] {
  return [0, -1, 0, 1, 0, 0, 0, 0, 1];
}

test('#3890: explodeBrepsWithTrails computes deterministic 3D trails and validates malformed inputs', () => {
  const base = createBoxBrep({ width: 40, height: 20, depth: 10 });
  const leaf = transformBrep(createBoxBrep({ width: 40, height: 20, depth: 10 }), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [50, 0, 0],
  });

  const radial = explodeBrepsWithTrails([base, leaf], { explodeFactor: 0.6 });
  assert.equal(radial.breps.length, 2);
  assert.equal(radial.trails.length, 2);
  assert.ok(radial.trails.every(t => t.lengthMm > 1), 'both moved bodies should have positive trail lengths');

  const explicit = explodeBrepsWithTrails([base, leaf], {
    offsets: [
      [0, 0, 0],
      [30, 0, 20],
    ],
  });
  assert.equal(explicit.trails.length, 1, 'stationary body should not emit a zero-length trail');
  assert.equal(explicit.trails[0].bodyIndex, 1);
  assert.ok(Math.abs(explicit.trails[0].lengthMm - Math.hypot(30, 20)) < 1e-6);

  assert.throws(() => computeExplodeTrails([base], [[0, 0, 0], [1, 0, 0]]), /match/);
  assert.throws(() => computeExplodeTrails([base], [[Number.NaN, 0, 0]]), RangeError);
});

test('#3890: hinge 0° baseline + 90° ISO 128 PHANTOM overlay preserves PHANTOM across SVG, PDF, and strict DXF', () => {
  // Base plate stationary at X=[0..40], Y=[0..20], Z=[0..10]
  const basePlate = createBoxBrep({ width: 40, height: 20, depth: 10 });
  // Hinge leaf at 0° extending along +X from hinge pivot (40, 10, 5)
  const leaf0 = transformBrep(createBoxBrep({ width: 40, height: 20, depth: 10 }), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [40, 0, 0],
  });
  // Hinge leaf swung 90° around Z at pivot (40, 0, 0)
  const leaf90 = transformBrep(createBoxBrep({ width: 40, height: 20, depth: 10 }), {
    matrix: rotateZ90Matrix(),
    offset: [40, 20, 0],
  });

  const baseOnlyProj = projectAssemblyViewWithOverlays([basePlate, leaf0], 'top');
  const overlaidProj = projectAssemblyViewWithOverlays([basePlate, leaf0], 'top', {
    prefixes: ['base/', 'leaf/'],
    overlays: [
      {
        assemblyPositionId: 'hinge_90deg',
        breps: [leaf90],
        prefixes: ['leaf/'],
        lineStyle: 'phantom',
      },
    ],
  });

  const phantomEdges = overlaidProj.edges.filter(isPhantomOverlayEdge);
  assert.ok(phantomEdges.length > 0, 'expected ISO 128 phantom edges for 90° overlay position');
  assert.ok(phantomEdges.every(e => e.name.startsWith(`${PHANTOM_OVERLAY_EDGE_PREFIX}hinge_90deg:`)));
  // Swinging leaf 90° expands Y extent beyond the 0° top view
  assert.ok(overlaidProj.max[1] > baseOnlyProj.max[1] + 20, 'view bounds must expand to include 90° overlay');

  const doc: ProjectionDocument = {
    views: [{ id: 'top', projection: overlaidProj }],
    diagnostics: [],
  };

  // 1. SVG (both renderSvg and renderDrawingSheetSvg)
  const svgSimple = renderSvg(doc, { hiddenLines: true });
  assert.ok(svgSimple.includes('data-layer="PHANTOM"'), 'renderSvg must emit PHANTOM group');
  assert.ok(svgSimple.includes('stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5"'), 'renderSvg must use ISO 128 phantom dash pattern');
  assert.ok(svgSimple.includes('data-phantom-overlay="true"'));

  const svgSheet = renderDrawingSheetSvg(doc, { sheet: 'A3', hiddenLines: true });
  assert.ok(svgSheet.includes('data-layer="PHANTOM"'), 'renderDrawingSheetSvg must emit PHANTOM group');
  assert.ok(svgSheet.includes('stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5"'));

  // 2. Vector PDF
  const pdf = renderPdf(doc, { sheet: 'A3', hiddenLines: true });
  assert.ok(pdf.text.includes('[10 1.5 1.5 1.5 1.5 1.5] 0 d'), 'PDF must emit ISO 128 phantom dash pattern');

  // 3. Layered DXF (strict parseDxf round-trip with 0 warnings)
  const dxf = exportDrawingDxf(doc, { sheet: 'A3', version: 'AC1015', hiddenLines: true });
  assert.ok((dxf.phantomEntityCount ?? 0) > 0, 'DXF must report phantomEntityCount > 0');
  assert.ok(
    dxf.dxfDocument.layers?.some(l => l.name === DRAWING_DXF_PHANTOM_LAYER.name && l.linetype === 'PHANTOM'),
    'DXF document must declare PHANTOM layer',
  );
  assert.ok(
    dxf.dxfDocument.linetypes?.some(lt => lt.name === DRAWING_DXF_PHANTOM_LINETYPE.name),
    'DXF document must declare PHANTOM linetype',
  );
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0, `unexpected strict parseDxf warnings: ${JSON.stringify(parsed.warnings)}`);
  assert.ok(
    parsed.document.entities.some(e => e.layer === 'PHANTOM'),
    'round-tripped DXF must contain entities on PHANTOM layer',
  );
  assert.ok(
    (parsed.document.layers ?? []).some(l => l.name === 'PHANTOM'),
    'round-tripped DXF layer table must declare PHANTOM',
  );

  // 4. Backward compatibility: standard projection without phantom overlays does NOT emit PHANTOM layer
  const plainDoc = projectBreps([basePlate], { view: 'top' });
  const plainDxf = exportDrawingDxf(plainDoc, { sheet: 'A4', version: 'AC1015' });
  assert.equal(plainDxf.phantomEntityCount, undefined);
  assert.ok(!plainDxf.dxfDocument.layers?.some(l => l.name === 'PHANTOM'));
});

test('#3890: explode trails project in phantom and center styles across SVG, PDF, and DXF', () => {
  const b1 = createBoxBrep({ width: 30, height: 20, depth: 10 });
  const b2 = transformBrep(createBoxBrep({ width: 30, height: 20, depth: 10 }), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [40, 0, 0],
  });
  const exploded = explodeBrepsWithTrails([b1, b2], {
    offsets: [
      [0, 0, 0],
      [35, 0, 25],
    ],
  });

  const phantomTrailProj = projectAssemblyViewWithOverlays(exploded.breps, 'iso', {
    trails: exploded.trails,
    trailStyle: 'phantom',
  });
  const phantomTrails = phantomTrailProj.edges.filter(isExplodeTrailEdge);
  assert.equal(phantomTrails.length, 1);
  assert.ok(phantomTrails[0].name.startsWith(EXPLODE_TRAIL_EDGE_PREFIX));

  const centerTrailProj = appendExplodeTrailsToProjection(
    projectAssemblyViewWithOverlays(exploded.breps, 'iso'),
    exploded.trails,
    'center',
  );
  const centerTrails = centerTrailProj.edges.filter(isExplodeTrailEdge);
  assert.equal(centerTrails.length, 1);
  assert.ok(centerTrails[0].name.startsWith(EXPLODE_TRAIL_CENTER_PREFIX));

  const phantomSvg = renderDrawingSheetSvg({ views: [{ id: 'iso', projection: phantomTrailProj }], diagnostics: [] });
  assert.ok(phantomSvg.includes('data-explode-trail="true"'));
  assert.ok(phantomSvg.includes('data-layer="PHANTOM"'));

  const centerDxf = exportDrawingDxf({ views: [{ id: 'iso', projection: centerTrailProj }], diagnostics: [] }, { sheet: 'A4' });
  assert.equal(centerDxf.phantomEntityCount, undefined, 'center-style trails should route to CENTER layer');
  assert.ok(centerDxf.layerCounts.CENTER > 0);
});

test('#3890 review hardening: phantom overlay circular holes do NOT emit bogus CENTER crosshairs in SVG, PDF, or DXF', () => {
  // Plain rectangular base (zero circles -> 0 auto centerlines)
  const basePlate = createBoxBrep({ width: 40, height: 20, depth: 10 });
  // Moved overlay part containing a circular hole (would emit CENTER crosshairs if unfiltered!)
  const holedOverlay = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'h1', kind: 'hole', target: 'ext', center: [20, 10], radius: 5 },
    ],
  }).outputs[0].brep;
  const movedOverlay = transformBrep(holedOverlay, {
    matrix: rotateZ90Matrix(),
    offset: [40, 20, 0],
  });

  // Positive control: when the holed part itself is the primary solid, autoCenterlines emits CENTER crosshairs
  const primaryHoledProj = projectAssemblyViewWithOverlays([holedOverlay], 'top');
  const primaryDoc: ProjectionDocument = { views: [{ id: 'top', projection: primaryHoledProj }], diagnostics: [] };
  const primaryDxf = exportDrawingDxf(primaryDoc, { sheet: 'A4', version: 'AC1015', titleBlock: false, autoCenterlines: true });
  assert.ok(primaryDxf.layerCounts.CENTER > 0, 'positive control: primary holed solid should emit CENTER crosshairs');

  // Overlay check: when the holed part is an ISO 128 PHANTOM overlay on a plain rectangular base,
  // autoCenterlines must NOT emit bogus CENTER crosshairs for the overlay's circular hole!
  const proj = projectAssemblyViewWithOverlays([basePlate], 'top', {
    overlays: [{ assemblyPositionId: 'pos_90', breps: [movedOverlay], lineStyle: 'phantom' }],
  });
  const doc: ProjectionDocument = { views: [{ id: 'top', projection: proj }], diagnostics: [] };

  const dxfNoTitle = exportDrawingDxf(doc, { sheet: 'A4', version: 'AC1015', titleBlock: false, autoCenterlines: true });
  assert.ok((dxfNoTitle.phantomEntityCount ?? 0) > 0, 'overlay geometry should emit on PHANTOM layer');
  assert.equal(dxfNoTitle.layerCounts.CENTER, 0, 'phantom overlay circles must NOT emit CENTER crosshairs in DXF');

  const dxfWithTitleAuto = exportDrawingDxf(doc, { sheet: 'A4', version: 'AC1015', autoCenterlines: true });
  const dxfWithTitleNoAuto = exportDrawingDxf(doc, { sheet: 'A4', version: 'AC1015', autoCenterlines: false });
  assert.equal(
    dxfWithTitleAuto.layerCounts.CENTER,
    dxfWithTitleNoAuto.layerCounts.CENTER,
    'autoCenterlines on phantom overlay must add 0 CENTER entities beyond the title-block projection symbol',
  );

  const pdf = renderPdf(doc, { sheet: 'A4', autoCenterlines: true });
  assert.equal(pdf.stats.centerlinePaths, 0, 'phantom overlay circles must NOT emit centerlinePaths in PDF');

  const svg = renderDrawingSheetSvg(doc, { sheet: 'A4', autoCenterlines: true });
  assert.equal(svg.includes('data-role="centerlines"'), false, 'phantom overlay circles must NOT emit centerlines group in SVG');
});
