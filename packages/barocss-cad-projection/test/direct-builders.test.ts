import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import {
  BrepEditor,
  beltBand,
  bevelGear,
  brepFromPrismatic,
  brepFromTriangles,
  buildAxisRectangleExtrusion,
  buildBezierCoonsSurface,
  buildBrep,
  buildCircularGeometryPattern,
  buildCompatibleRuledSurface,
  buildDegreeMatchedBezierRuledSurface,
  buildExtrudedProfileSolid,
  buildInterpolatingCurve,
  buildInterpolatingSurface,
  buildLinearGeometryPattern,
  buildMultiSectionLoftSurface,
  buildPiecewiseRationalLoftSurface,
  buildProfileLoop,
  buildRationalRuledSurface,
  buildThreeSectionLoftSurface,
  buildTranslationalSweepSurface,
  buildWeightedInterpolatingCurve,
  buildXYAngleArc,
  buildXYArc,
  buildXYCirclePrismShell,
  buildXYProfile,
  buildZAxisRevolvedSurface,
  capSurface,
  checkBrep,
  compileCadModel,
  compressionSpring,
  connectorBody,
  connectorOpening,
  couplingEnvelope,
  decimateMesh,
  discCam,
  draftedExtrusion,
  editCurveControlPolygon,
  editSurfaceControlNet,
  elevateBezierCurveDegree,
  elevateSurfaceBezierAxisDegree,
  evaluateCadPart,
  exportStep,
  exportStl,
  extractCurveBezierSpans,
  extractCurveInterval,
  extractSurfaceBoundary,
  extractSurfaceIsoCurve,
  extractSurfaceRegion,
  extrudeCurve,
  extrudePolygonBoolean,
  extrudeProfileWithHoles,
  extrudedSurface,
  facetBrepFromTriangles,
  finishBrepEdges,
  generalShell,
  glandCut,
  helicalSweep,
  hookedSpring,
  importStep,
  insertCurveKnot,
  insertSurfaceKnot,
  instantiateLibraryPart,
  internalGear,
  interpolateCurvePlain,
  interpolateSurfacePlain,
  joinCurves,
  keySolid,
  keywayCut,
  loadCadLibrary,
  loadCadPart,
  marchingTetrahedra,
  mergeBreps,
  nurbsOf,
  oringInGland,
  outputOf,
  pinSolid,
  prismaticFromProfile,
  pulley,
  readObj,
  readStl,
  repairMesh,
  reverseCurve,
  reverseSurfaceAxis,
  ringSolid,
  saveCadPart,
  segmentCurve,
  sewSolid,
  shaftSolid,
  splitCurveAtParameter,
  splitFaceAlongCurve,
  splitFaceAlongIsocline,
  splitFacetBrep,
  splitSurfaceAtParameter,
  sprocket,
  spurRack,
  tessellateBrep,
  tessellateSurface,
  thickenSolid,
  throatedWormWheel,
  transformBrep,
  transformNativeGeometryAffine,
  transformPrismatic,
  voxelNode,
  worm,
  type Curve,
  type Point,
  type Surface,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, projectModel, renderPng, renderSvg, type ProjectionItem } from '../src/index.js';

const CAMERA = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] } as const;

function decodePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20);
  const rows = inflateSync(Buffer.concat(chunks));
  const stride = width * 3 + 1;
  assert.equal(rows.length, stride * height);
  let dark = 0;
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * stride], 0);
    for (let x = 0; x < width; x++) {
      const i = y * stride + 1 + 3 * x;
      if (rows[i] < 128 && rows[i + 1] < 128 && rows[i + 2] < 128) dark++;
    }
  }
  return { width, height, dark };
}

async function assertRenders(items: readonly ProjectionItem[], expectArcs = false) {
  for (const key of ['document', 'window', 'OffscreenCanvas']) assert.equal(key in globalThis, false);
  const single = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 12 });
  assert.equal(single.complete, true);
  assert.ok(single.coverage.every(c => c.status === 'projected'));
  const svg = renderSvg(single, { width: 900, height: 700, padding: 40, hiddenLines: false });
  const png = decodePng(await renderPng(single, { width: 900, height: 700, padding: 40, hiddenLines: false }));
  assert.deepEqual([png.width, png.height], [900, 700]);
  assert.ok(png.dark > 0);
  assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  if (expectArcs) assert.match(svg, / A 1 1 /);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 12 });
  assert.equal(four.complete, true);
  assert.deepEqual(four.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  const pngFour = decodePng(await renderPng(four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }));
  assert.deepEqual([pngFour.width, pngFour.height], [1000, 1000]);
  assert.ok(pngFour.dark > 0);
}

test('direct curve and surface builders + compileCadModel -> projectModel project cleanly', async () => {
  const arc = buildXYArc({ kind: 'circle', id: 'ring', center: [0, 0], radius: 20 });
  const interp = buildInterpolatingCurve(
    [
      { parameter: 0, pointMM: [0, 0, 0] },
      { parameter: 1, pointMM: [15, 10, 5] },
      { parameter: 2, pointMM: [30, 0, 15] },
      { parameter: 3, pointMM: [45, -10, 20] },
    ],
    { curveId: 'spline', degree: 3, maximumBasisEvaluations: 256, maximumEliminationSteps: 120 },
  );
  const extruded = extrudeCurve(arc.curve, { id: 'cyl-surf', vector: [0, 0, 25] });
  const boundary = extractSurfaceBoundary(extruded, { id: 'top-rim', boundary: 'v-max' });
  const meridian = buildInterpolatingCurve(
    [
      { parameter: 0, pointMM: [10, 0, 0] },
      { parameter: 1, pointMM: [16, 0, 12] },
      { parameter: 2, pointMM: [12, 0, 24] },
    ],
    { curveId: 'meridian', degree: 2, maximumBasisEvaluations: 256, maximumEliminationSteps: 120 },
  );
  const revolved = buildZAxisRevolvedSurface(meridian.curve, { surfaceId: 'vase-rev' });
  const upperArc = buildXYArc({ kind: 'quarter-arc', id: 'q0', center: [0, 0], radius: 15, quadrant: 0 });
  const shiftedArc = {
    ...upperArc.curve,
    id: 'q1',
    controlPoints: upperArc.curve.controlPoints.map(([x, y, z]) => [x, y, z + 18] as [number, number, number]),
  };
  const ruled = buildRationalRuledSurface(upperArc.curve, shiftedArc, { surfaceId: 'ruled-q' });
  const rail = buildInterpolatingCurve(
    [
      { parameter: 0, pointMM: [0, 0, 0] },
      { parameter: 1, pointMM: [0, 12, 8] },
      { parameter: 2, pointMM: [0, 24, 12] },
    ],
    { curveId: 'rail', degree: 2, maximumBasisEvaluations: 256, maximumEliminationSteps: 120 },
  );
  const swept = buildTranslationalSweepSurface(upperArc.curve, rail.curve, { surfaceId: 'swept-s', maximumObservations: 100 });

  await assertRenders([
    { id: 'arc', kind: 'curve', curve: arc.curve },
    { id: 'interp', kind: 'curve', curve: interp.curve },
    { id: 'boundary', kind: 'curve', curve: boundary },
    { id: 'extruded', kind: 'surface', surface: extruded },
    { id: 'revolved', kind: 'surface', surface: revolved.surface },
    { id: 'ruled', kind: 'surface', surface: ruled.surface },
    { id: 'swept', kind: 'surface', surface: swept.surface },
  ], true);

  const compiled = compileCadModel(arc.source, { sourceVersion: 0 });
  assert.equal(compiled.ok, true);
  if (compiled.ok) {
    const modelDoc = projectModel(compiled.model, { camera: CAMERA, segmentsPerQuarter: 12 });
    assert.equal(modelDoc.complete, true);
    const png = decodePng(await renderPng(modelDoc, { width: 320, height: 240, padding: 16 }));
    assert.ok(png.dark > 0);
  }
});

test('direct B-rep, facet split, STEP/STL/OBJ exchange, decimateMesh and save/load project cleanly', async () => {
  const solid = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [40, 0] },
      { kind: 'line', start: [40, 0], end: [40, 30] },
      { kind: 'line', start: [40, 30], end: [0, 30] },
      { kind: 'line', start: [0, 30], end: [0, 0] },
    ],
    height: 20,
    tag: 'box',
  });
  const solid2 = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [40, 0] },
      { kind: 'line', start: [40, 0], end: [40, 30] },
      { kind: 'line', start: [40, 30], end: [0, 30] },
      { kind: 'line', start: [0, 30], end: [0, 0] },
    ],
    height: 20,
    tag: 'box2',
  });
  const baseBrep = brepFromPrismatic(solid, { id: 'box' });
  const baseBrep2 = brepFromPrismatic(solid2, { id: 'box2' });
  const filleted = finishBrepEdges(baseBrep2, ['box2.side0|box2.top'], 3, 'fillet', 'fil');
  const shelled = generalShell(baseBrep, 2, new Set(['box.top']), 'sh');
  const shifted = transformBrep(filleted, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [55, 0, 0] });
  const merged = mergeBreps([shelled, shifted], { kind: 'direct', id: 'merged' });
  const mergedReport = checkBrep(merged, { strict: true });
  assert.equal(mergedReport.valid, true, mergedReport.issues.join('; '));

  // STEP round-trip
  const stepText = exportStep(baseBrep);
  const importedStep = importStep(stepText);
  assert.equal(checkBrep(importedStep, { strict: true }).valid, true);

  // Mesh / STL / OBJ / Facet split / Decimate
  const mesh = tessellateBrep(baseBrep, { segmentsPerQuarter: 8 });
  const facet = facetBrepFromTriangles(mesh.positions, mesh.indices, { id: 'fb' });
  const split = splitFacetBrep(facet, { normal: [0, 0, 1], offset: 10, at: 'cut' });
  assert.ok(split.below && split.above);
  const meshBrep = brepFromTriangles(mesh.positions, mesh.indices, { id: 'mb' });
  const decimated = decimateMesh(mesh.positions, mesh.indices, { targetTriangles: Math.max(4, Math.floor(mesh.indices.length / 6)) });

  const snap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  const reloaded = loadCadPart(saveCadPart(snap));
  const stlBytes = exportStl(snap.outputs[0]);
  const stlTriangles = readStl(stlBytes instanceof Uint8Array ? stlBytes : new TextEncoder().encode(stlBytes));
  const objParsed = readObj([
    'v 0 0 0', 'v 10 0 0', 'v 10 10 0', 'v 0 10 0',
    'v 0 0 10', 'v 10 0 10', 'v 10 10 10', 'v 0 10 10',
    'f 1 3 2', 'f 1 4 3', 'f 5 6 7', 'f 5 7 8',
    'f 1 2 6', 'f 1 6 5', 'f 2 3 7', 'f 2 7 6',
    'f 3 4 8', 'f 3 8 7', 'f 4 1 5', 'f 4 5 8',
  ].join('\n'));

  await assertRenders([
    { id: 'merged', kind: 'brep', brep: merged },
    { id: 'step', kind: 'brep', brep: importedStep },
    { id: 'split-below', kind: 'brep', brep: split.below },
    { id: 'split-above', kind: 'brep', brep: split.above },
    { id: 'mesh-brep', kind: 'brep', brep: meshBrep },
    { id: 'reloaded', kind: 'brep', brep: reloaded.outputs[0].brep },
    { id: 'decimated', kind: 'mesh', positions: decimated.positions, indices: decimated.indices },
    { id: 'stl-mesh', kind: 'mesh', positions: stlTriangles, indices: null },
    { id: 'obj-mesh', kind: 'mesh', positions: objParsed.positions, indices: objParsed.indices },
  ], true);
});

const IDENTITY = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] as const };
const shift = (brep: Parameters<typeof transformBrep>[0], dx: number, dy = 0, dz = 0) =>
  transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });

test('direct machine, shaft, o-ring, connector, cam, drive and spring B-rep builders project cleanly (#871)', async () => {
  const shaft = shaftSolid(
    {
      steps: [
        { diameter: 20, length: 40, keyseats: [{ width: 6, depth: 3.5, length: 18, offset: 5, ends: 'end-mill' }], grooves: [{ diameter: 19, width: 1.3, at: 30 }] },
        { diameter: 25, length: 30 },
      ],
      holes: [{ diameter: 4, at: 55 }],
    },
    { id: 'sh' },
  );
  const placed = { report: shaft.report, place: IDENTITY };
  const hubSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'o', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20, plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'oe', kind: 'extrude', sketch: 'o', height: 18 },
      { id: 'b', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'be', kind: 'extrude', sketch: 'b', height: 40 },
      { id: 'h', kind: 'difference', target: 'oe', tool: 'be' },
    ],
  });
  const hub = outputOf(hubSnap, 'h').brep;
  const kw = keywayCut(hub, { face: 'be.side0', width: 6, depth: 2.8 }, 'kw');
  const key = keySolid(placed, { keyseat: 1, height: 6, hub: kw.report }, 'k');
  const ring = ringSolid(placed, { groove: 1, thickness: 1.2, outerDiameter: 24, row: { shaftDiameter: 20, grooveDiameter: 19, grooveWidth: 1.3, source: 'R1' } }, 'r');
  const pin = pinSolid(placed, { hole: 1, length: 28 }, 'p');

  // O-ring gland + installed torus
  const pistonSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'ps', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15.5 },
      { id: 'pe', kind: 'extrude', sketch: 'ps', height: 20 },
    ],
  });
  const gland = glandCut(
    outputOf(pistonSnap, 'pe').brep,
    { kind: 'piston', ring: { id: '214', dash: '2-214', insideDiameter: 24.99, crossSection: 3.53, source: 'AS568' }, grooveDiameter: 25.5, width: 4.7, sealDiameter: 31.1, face: 'pe.side0', at: 6 },
    'gl',
  );
  const oring = oringInGland(gland.report, gland.place, 'or');

  // Panel connector opening + mating body
  const panel = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [-25, -20], end: [25, -20] },
      { kind: 'line', start: [25, -20], end: [25, 20] },
      { kind: 'line', start: [25, 20], end: [-25, 20] },
      { kind: 'line', start: [-25, 20], end: [-25, -20] },
    ],
    height: 6,
    tag: 'pan',
  }), { id: 'pan' });
  const connRow = {
    id: 'conn-1',
    opening: { shape: 'stadium' as const, width: 14, height: 7, depth: 6 },
    body: { shape: 'stadium' as const, width: 13.4, height: 6.4, length: 14 },
    estimate: true,
  };
  const opening = connectorOpening(panel, { row: connRow, face: 'pan.top', center: [0, 0, 6] }, 'co');
  const connBody = connectorBody(opening.brep, opening.report, 'cb');

  // Cam, pulley, sprocket, belt band, coupling envelope
  const cam = discCam({
    baseRadius: 20, follower: 'roller', rollerRadius: 5, thickness: 8,
    segments: [{ angle: 120, to: 6, law: 'cycloidal' }, { angle: 60 }, { angle: 120, to: 0, law: 'cycloidal' }, { angle: 60 }],
  }, { id: 'cam' });
  const timingRow = { kind: 'timing-belt' as const, id: 'timing-a', pitch: 5, pitchLineOffset: 0.5, groove: [[-1.6, 0], [-1.1, 1.2], [1.1, 1.2], [1.6, 0]] as [number, number][], thickness: 2.2, estimate: true };
  const chainRow = { kind: 'chain' as const, id: 'chain-a', pitch: 12.7, rollerDiameter: 8.51, innerWidth: 7.75, plateHeight: 11.8, estimate: true };
  const flatRow = { kind: 'flat-belt' as const, id: 'flat-a', width: 20, thickness: 2, estimate: true };
  const tp = pulley({ belt: timingRow, teeth: 14, width: 8, boreDiameter: 8 }, { id: 'pul' });
  const sp = sprocket({ chain: chainRow, teeth: 11, tipDiameter: 49, width: 6, seatDiameter: 8.8, boreDiameter: 14 }, { id: 'spr' });
  const bb = beltBand({ row: flatRow, pitchRadii: [20, 14], centerDistance: 65 }, { id: 'bb' });
  const cpl = couplingEnvelope({ kind: 'coupling', id: 'R20', type: 'rigid sleeve', bore: [12, 14], outside: 30, length: 32, boreStep: 14, partNumber: 'T-1', supplier: 'test', estimate: true }, { id: 'cpl' });

  // Springs + direct helical sweep
  const compSpr = compressionSpring({ wireDiameter: 2, meanDiameter: 16, activeCoils: 3, pitch: 5, ends: 'open', shearModulus: 79300, load: 10 }, { id: 'cs' });
  const hookSpr = hookedSpring({ type: 'extension', wireDiameter: 2, meanDiameter: 16, activeCoils: 3, shearModulus: 79300, initialTension: 4, load: 10 }, { id: 'hs' });
  const hel = helicalSweep('hel', { helixRadius: 8, runs: [{ turns: 1.5, pitch: 6 }], section: { kind: 'circle', radius: 1 } });

  for (const b of [shaft.brep, kw.brep, key.brep, ring.brep, pin.brep, gland.brep, oring.brep, opening.brep, connBody.brep, cam.brep, tp.brep, sp.brep, bb.brep, cpl.brep, compSpr.brep, hookSpr.brep, hel.brep]) {
    assert.equal(checkBrep(b).valid, true);
  }

  await assertRenders([
    { id: 'shaft', kind: 'brep', brep: shaft.brep },
    { id: 'kw', kind: 'brep', brep: kw.brep },
    { id: 'key', kind: 'brep', brep: key.brep },
    { id: 'ring', kind: 'brep', brep: ring.brep },
    { id: 'pin', kind: 'brep', brep: pin.brep },
    { id: 'gland', kind: 'brep', brep: shift(gland.brep, 70) },
    { id: 'oring', kind: 'brep', brep: shift(oring.brep, 70) },
    { id: 'panel-opening', kind: 'brep', brep: shift(opening.brep, 140) },
    { id: 'conn-body', kind: 'brep', brep: shift(connBody.brep, 140) },
    { id: 'cam', kind: 'brep', brep: shift(cam.brep, 220) },
    { id: 'pulley', kind: 'brep', brep: shift(tp.brep, 0, 90) },
    { id: 'sprocket', kind: 'brep', brep: shift(sp.brep, 80, 90) },
    { id: 'belt-band', kind: 'brep', brep: shift(bb.brep, 160, 90) },
    { id: 'coupling', kind: 'brep', brep: shift(cpl.brep, 260, 90) },
    { id: 'comp-spring', kind: 'brep', brep: shift(compSpr.brep, 0, 180) },
    { id: 'hook-spring', kind: 'brep', brep: shift(hookSpr.brep, 60, 180) },
    { id: 'helical-sweep', kind: 'brep', brep: shift(hel.brep, 120, 180) },
  ], true);
});

test('direct gear B-rep builders (rack, internal, bevel, worm, throated worm wheel) project cleanly (#871)', async () => {
  const rack = spurRack({ module: 2, teeth: 4, faceWidth: 6, height: 10, rootPolicy: 'filleted' }, { id: 'rk' });
  const internal = internalGear({ module: 2, teeth: 40, faceWidth: 5, rimDiameter: 110, profileShiftCoefficient: 0.5, rootPolicy: 'shaper-cut', cutter: { teeth: 20, profileShiftCoefficient: 0 } }, { id: 'ig' });
  const bevel = bevelGear({ module: 2, teeth: 16, mateTeeth: 16, faceWidth: 8, boreDiameter: 6 }, { id: 'bg' });
  const wormSpec = { axialModule: 2, starts: 1, diameter: 20, hand: 'right' as const, length: 30, form: 'ZA' as const };
  const wm = worm(wormSpec, { id: 'wm' });
  const tw = throatedWormWheel({ worm: wormSpec, teeth: 26, faceWidth: 10, boreDiameter: 8 }, { id: 'tw' });

  for (const b of [rack.brep, internal.brep, bevel.brep, wm.brep, tw.brep]) {
    assert.equal(checkBrep(b).valid, true);
  }

  await assertRenders([
    { id: 'rack', kind: 'brep', brep: rack.brep },
    { id: 'internal', kind: 'brep', brep: shift(internal.brep, 80) },
    { id: 'bevel', kind: 'brep', brep: shift(bevel.brep, 160) },
    { id: 'worm', kind: 'brep', brep: shift(wm.brep, 240) },
    { id: 'throated-wheel', kind: 'brep', brep: shift(tw.brep, 320) },
  ]);
});

test('direct topology editors, drafted/profile/boolean extrusions, sew, thicken and face splits project cleanly (#871)', async () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [
    { kind: 'line' as const, start: [x0, y0] as [number, number], end: [x1, y0] as [number, number] },
    { kind: 'line' as const, start: [x1, y0] as [number, number], end: [x1, y1] as [number, number] },
    { kind: 'line' as const, start: [x1, y1] as [number, number], end: [x0, y1] as [number, number] },
    { kind: 'line' as const, start: [x0, y1] as [number, number], end: [x0, y0] as [number, number] },
  ];
  const drafted = draftedExtrusion({ profile: rect(0, 0, 24, 18), z0: 0, z1: 12, draft: 6, tag: 'dr' });
  const withHole = extrudeProfileWithHoles({
    outer: rect(0, 0, 30, 24),
    holes: [[
      { kind: 'arc', start: [19, 12], end: [11, 12], center: [15, 12], direction: 'ccw' },
      { kind: 'arc', start: [11, 12], end: [19, 12], center: [15, 12], direction: 'ccw' },
    ]],
    height: 8,
    id: 'ph',
  });
  const sq = (x0: number, y0: number, x1: number, y1: number) => ({
    outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as [number, number][],
    holes: [] as [number, number][][],
  });
  const polyBool = extrudePolygonBoolean([sq(0, 0, 20, 16)], [sq(10, 4, 28, 20)], 'union', { height: 6, id: 'pb' });

  const bil = (a: Point, b: Point, c: Point, d: Point): Surface => ({
    kind: 'surface', id: 'p', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[a, b], [c, d]], weights: [[1, 1], [1, 1]],
  });
  const topBump: Surface = {
    kind: 'surface', id: 'top', degreeU: 2, degreeV: 2, knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints: [0, 1, 2].map(i => [0, 1, 2].map(j => [10 * i, 8 * j, i === 1 && j === 1 ? 14 : 10] as Point)),
    weights: [[1, 1, 1], [1, 1, 1], [1, 1, 1]],
  };
  const sewed = sewSolid({
    id: 'sew',
    surfaces: [
      topBump,
      bil([0, 0, 0], [20, 0, 0], [0, 16, 0], [20, 16, 0]),
      bil([0, 0, 0], [0, 0, 10], [20, 0, 0], [20, 0, 10]),
      bil([20, 0, 0], [20, 0, 10], [20, 16, 0], [20, 16, 10]),
      bil([20, 16, 0], [20, 16, 10], [0, 16, 0], [0, 16, 10]),
      bil([0, 16, 0], [0, 16, 10], [0, 0, 0], [0, 0, 10]),
    ],
  });
  const thickened = thickenSolid({ id: 'th', surface: topBump, thickness: 2, grid: 16 });

  // Split planar face along line curve + split cylindrical face along isocline
  const splitBase = brepFromPrismatic(prismaticFromProfile({ outer: rect(0, 0, 20, 16), height: 10, tag: 'sb' }), { id: 'sb' });
  const diag: Curve = { kind: 'curve', id: 'diag', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 8, 10], [20, 8, 10]], weights: [1, 1] };
  const splitCurve = splitFaceAlongCurve(splitBase, 'sb.top', diag);
  const cylSnap = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'e', kind: 'extrude', sketch: 'c', height: 16 },
    ],
  });
  const splitIso = splitFaceAlongIsocline(outputOf(cylSnap, 'e').brep, 'e.side0#1', [1, 0, 0]);

  // Direct buildBrep + BrepEditor Euler prism construction
  const ed = new BrepEditor('eu_');
  const sqSegs = buildProfileLoop(rect(0, 0, 12, 12));
  const r0 = ed.mvfs([sqSegs.segments[0].start[0], sqSegs.segments[0].start[1], 0]);
  const verts = [r0.vertex];
  for (let i = 1; i < sqSegs.segments.length; i++) {
    verts.push(ed.mev(r0.loop, verts[i - 1], [sqSegs.segments[i].start[0], sqSegs.segments[i].start[1], 0], segmentCurve(sqSegs.segments[i - 1], 0, `eu_b${i - 1}`)).vertex);
  }
  const closed = ed.mef(ed.outOf(r0.loop, verts[verts.length - 1]), ed.outOf(r0.loop, verts[0]), segmentCurve(sqSegs.segments[verts.length - 1], 0, `eu_b${verts.length - 1}`));
  const cs = ed.loopCoedges(r0.loop);
  const struts = cs.map(c => {
    const v = ed.start(c), p = ed.vertices.get(v)!.point;
    return ed.mev(r0.loop, v, [p[0], p[1], 10], null, c);
  });
  let firstKept = '';
  cs.forEach((c, i) => {
    const coedge = ed.coedges.get(c)!;
    const base = ed.edges.get(coedge.edge)!.curve!;
    const topCurve: Curve = { ...base, id: `${base.id}_top`, controlPoints: base.controlPoints.map(([x, y]) => [x, y, 10] as Point) };
    const b = i < cs.length - 1 ? struts[i + 1].down : firstKept;
    const side = ed.mef(struts[i].down, b, topCurve);
    if (i === 0) firstKept = side.kept;
    ed.setSurface(side.face, extrudedSurface(base, 0, 10, `${base.id}_side`), coedge.sense);
  });
  ed.setSurface(r0.face, capSurface(sqSegs.bounds, 10, 'eu_top', true), 'forward');
  ed.setSurface(closed.face, capSurface(sqSegs.bounds, 0, 'eu_bot', false), 'forward');
  const eulerBrep = ed.toBrep({ family: 'euler', id: 'eu' });
  const loopById = new Map(eulerBrep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(eulerBrep.coedges.map(c => [c.id, c]));
  const shellById = new Map(eulerBrep.shells.map(sh => [sh.id, sh]));
  const rebuilt = buildBrep({
    source: { family: 'direct', id: 'rb' },
    vertices: eulerBrep.vertices.map(v => ({ id: v.id, point: v.point })),
    edges: eulerBrep.edges.map(e => ({ id: e.id, curve: e.curve, vertices: e.vertices })),
    bodies: eulerBrep.bodies.map(b => ({
      id: b.id,
      kind: b.kind,
      shells: b.shells.map(sid => {
        const sh = shellById.get(sid)!;
        return {
          id: sh.id,
          closed: sh.closed,
          faces: sh.faces.map(fid => {
            const f = eulerBrep.faces.find(x => x.id === fid)!;
            return {
              id: f.id,
              name: f.name,
              surface: f.surface,
              sense: f.sense,
              loops: f.loops.map(lid => {
                const l = loopById.get(lid)!;
                return {
                  kind: l.kind,
                  uses: l.coedges.map(cid => {
                    const c = coedgeById.get(cid)!;
                    return { edge: c.edge, sense: c.sense };
                  }),
                };
              }),
            };
          }),
        };
      }),
    })),
  });

  for (const b of [drafted, withHole, polyBool.brep, sewed, thickened, splitCurve.brep, splitIso.brep, eulerBrep, rebuilt]) {
    assert.equal(checkBrep(b).valid, true);
  }

  await assertRenders([
    { id: 'drafted', kind: 'brep', brep: drafted },
    { id: 'with-hole', kind: 'brep', brep: shift(withHole, 40) },
    { id: 'poly-bool', kind: 'brep', brep: shift(polyBool.brep, 85) },
    { id: 'sewed', kind: 'brep', brep: shift(sewed, 130) },
    { id: 'thickened', kind: 'brep', brep: shift(thickened, 170) },
    { id: 'split-curve', kind: 'brep', brep: shift(splitCurve.brep, 0, 40) },
    { id: 'split-iso', kind: 'brep', brep: shift(splitIso.brep, 50, 40) },
    { id: 'euler-brep', kind: 'brep', brep: shift(eulerBrep, 90, 40) },
    { id: 'build-brep', kind: 'brep', brep: shift(rebuilt, 130, 40) },
  ], true);
});

test('direct curve/surface operations, knot/degree/split/pattern/affine owned builders project cleanly (#871)', async () => {
  const angleArc = buildXYAngleArc({ id: 'ang', lengthUnit: 'mm', angleUnit: 'rad', centerMM: [0, 0], radiusMM: 18, startAngleRad: 0, sweepAngleRad: Math.PI / 2 });
  const xyRect = buildXYProfile({ kind: 'rectangle', id: 'xyr', origin: [0, 0], width: 20, height: 12 });
  const weighted = buildWeightedInterpolatingCurve(
    [
      { parameter: 0, pointMM: [0, 0, 0] },
      { parameter: 1, pointMM: [10, 8, 4] },
      { parameter: 2, pointMM: [20, 0, 8] },
    ],
    [1, 1.5, 1],
    { curveId: 'wcrv', degree: 2, maximumBasisEvaluations: 128, maximumEliminationSteps: 64 },
  );
  const subInterval = extractCurveInterval(weighted.curve, { curveId: 'subc', interval: [0.4, 1.6], resultIdPrefix: 'sub' });
  const spans = extractCurveBezierSpans(weighted.curve, { resultIdPrefix: 'bz' });
  const revCurve = reverseCurve(angleArc.curve, { curveId: 'revc' });
  const leftLine: Curve = { kind: 'curve', id: 'jl', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [10, 0, 0]], weights: [1, 1] };
  const rightLine: Curve = { kind: 'curve', id: 'jr', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10, 0, 0], [20, 8, 0]], weights: [1, 1] };
  const joined = joinCurves(leftLine, rightLine, { curveId: 'jn' });
  const editedCurve = editCurveControlPolygon(leftLine, { poleEdits: [{ index: 1, xMM: 12, yMM: 4, zMM: 2 }] });
  const seg = segmentCurve({ kind: 'line', start: [0, 0], end: [15, 10], length: Math.hypot(15, 10) }, 5, 'segc');
  const extSurf = extrudedSurface(seg, 5, 12, 'exts');
  const cap = capSurface({ min: [0, 0], max: [15, 10] }, 12, 'caps', true);
  const isoCurve = extractSurfaceIsoCurve(extSurf, { fixedAxis: 'v', parameter: 0.5, curveId: 'isoc' });

  // Coons, compatible ruled, degree-matched ruled, interpolating surface, lofts, region, reversal, control net edit
  const mkBez = (id: string, degree: number, poles: Point[]): Curve => ({
    kind: 'curve', id, degree,
    knots: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
    controlPoints: poles,
    weights: Array(degree + 1).fill(1),
  });
  const coons = buildBezierCoonsSurface({
    bottom: mkBez('b', 2, [[0, 0, 0], [6, 0, 4], [12, 0, 0]]),
    top: mkBez('t', 2, [[0, 8, 0], [6, 8, 4], [12, 8, 0]]),
    left: mkBez('l', 2, [[0, 0, 0], [0, 4, 3], [0, 8, 0]]),
    right: mkBez('r', 2, [[12, 0, 0], [12, 4, 3], [12, 8, 0]]),
  }, { surfaceId: 'coons' });
  const c0 = mkBez('c0', 2, [[0, 0, 0], [6, 2, 0], [12, 0, 0]]);
  const c1 = mkBez('c1', 2, [[0, 0, 8], [6, 4, 8], [12, 0, 8]]);
  const c2 = mkBez('c2', 2, [[0, 0, 16], [6, 1, 16], [12, 0, 16]]);
  const cLin = mkBez('clin', 1, [[0, 0, 10], [12, 0, 10]]);
  const compatRuled = buildCompatibleRuledSurface(c0, c1, { surfaceId: 'crul' });
  const degMatched = buildDegreeMatchedBezierRuledSurface(c0, cLin, { surfaceId: 'dmrul', targetDegree: 2 });
  const interpSurf = buildInterpolatingSurface(
    [0, 1, 2], [0, 1, 2],
    [0, 1, 2].map(i => [0, 1, 2].map(j => [i * 6, j * 5, (i === 1 && j === 1) ? 4 : 0] as Point)),
    { surfaceId: 'isurf', degreeU: 2, degreeV: 2, maximumBasisEvaluations: 256, maximumEliminationSteps: 120, maximumSurfaceEvaluations: 128 },
  );
  const loft3 = buildThreeSectionLoftSurface(c0, c1, c2, { surfaceId: 'l3' });
  const loftMulti = buildMultiSectionLoftSurface([c0, c1, c2], [0, 1, 2], { surfaceId: 'lm', degreeV: 2, maximumBasisEvaluations: 256, maximumEliminationSteps: 120, maximumObservations: 64 });
  const loftPiecewise = buildPiecewiseRationalLoftSurface([c0, c1, c2], [0, 1, 2], { surfaceId: 'lpw', modelName: 'pw', maximumSections: 15, maximumUPoles: 16, maximumPointObservations: 87, maximumDerivativeObservations: 87 });
  const surfRegion = extractSurfaceRegion(coons.surface, { surfaceId: 'sreg', uInterval: [0.2, 0.8], vInterval: [0.2, 0.8], resultIdPrefix: 'sr' });
  const revSurf = reverseSurfaceAxis(coons.surface, { surfaceId: 'srev', axis: 'u', resultIdPrefix: 'rv' });
  const editedSurf = editSurfaceControlNet(coons.surface, { poleEdits: [{ uIndex: 1, vIndex: 1, zMM: 8 }] });

  // Owned curve/surface refinement, split, degree elevation, plain fit, pattern & affine transform
  const splitC = splitCurveAtParameter(c0, { parameter: 0.5, lowerCurveId: 'scl', upperCurveId: 'scu' });
  const splitS = splitSurfaceAtParameter(coons.surface, { axis: 'u', parameter: 0.5, lowerSurfaceId: 'ssl', upperSurfaceId: 'ssu' });
  const knotC = insertCurveKnot(c0, { knot: 0.5, insertions: 1 });
  const knotS = insertSurfaceKnot(coons.surface, { axis: 'u', knot: 0.5, insertions: 1 });
  const elevC = elevateBezierCurveDegree(c0, { targetDegree: 3 });
  const elevS = elevateSurfaceBezierAxisDegree(coons.surface, { axis: 'u', targetDegree: 3 });
  const plainC = interpolateCurvePlain([[0, 0, 0], [8, 4, 2], [16, 0, 4]], 2);
  const plainCurveObj: Curve = { kind: 'curve', id: 'plainc', degree: plainC.degree, knots: plainC.knots, controlPoints: plainC.points, weights: plainC.weights };
  const plainS = interpolateSurfacePlain([0, 1, 2].map(i => [0, 1, 2].map(j => [i * 5, j * 5, i * j] as Point)));
  const plainSurfObj: Surface = { kind: 'surface', id: 'plains', degreeU: plainS.degreeU, degreeV: plainS.degreeV, knotsU: plainS.knotsU, knotsV: plainS.knotsV, controlPoints: plainS.points, weights: plainS.weights };
  const linPat = buildLinearGeometryPattern(c0, { patternId: 'lp', idPrefix: 'lpc', count: 3, spacingMM: [0, 8, 0], maximumCopyObservations: 32 });
  const circPat = buildCircularGeometryPattern(c0, { patternId: 'cp', idPrefix: 'cpc', count: 3, axisOriginMM: [0, 0, 0], axisDirection: [0, 0, 1], angleStepDegrees: 90, maximumCopyObservations: 32 });
  const affGeom = transformNativeGeometryAffine(c0, [1, 0, 0, 30, 0, 1, 0, 10, 0, 0, 1, 5], { geometryId: 'affc', maximumObservations: 32 });

  const boxBrep = brepFromPrismatic(prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [10, 0] },
      { kind: 'line', start: [10, 0], end: [10, 10] },
      { kind: 'line', start: [10, 10], end: [0, 10] },
      { kind: 'line', start: [0, 10], end: [0, 0] },
    ],
    height: 10,
    tag: 'nb',
  }), { id: 'nb' });
  const faceNurbs = nurbsOf(boxBrep.faces[0]);

  const shiftC = (curve: Curve, col: number, row: number): Curve => ({
    ...curve,
    controlPoints: curve.controlPoints.map(([x, y, z]) => [x + col * 30, y + row * 30, z] as Point),
  });
  const shiftS = (surface: Surface, col: number, row: number): Surface => ({
    ...surface,
    controlPoints: surface.controlPoints.map(r => r.map(([x, y, z]) => [x + col * 30, y + row * 30, z] as Point)),
  });

  await assertRenders([
    { id: 'ang', kind: 'curve', curve: shiftC(angleArc.curve, 0, 0) },
    { id: 'xyr', kind: 'curve', curve: shiftC(xyRect.curve, 1, 0) },
    { id: 'wcrv', kind: 'curve', curve: shiftC(weighted.curve, 2, 0) },
    { id: 'subc', kind: 'curve', curve: shiftC(subInterval.curve, 3, 0) },
    { id: 'bz0', kind: 'curve', curve: shiftC(spans.model.objects[0] as Curve, 4, 0) },
    { id: 'revc', kind: 'curve', curve: shiftC(revCurve.curve, 5, 0) },
    { id: 'joined', kind: 'curve', curve: shiftC(joined.curve, 0, 1) },
    { id: 'editc', kind: 'curve', curve: shiftC(editedCurve.curve, 1, 1) },
    { id: 'segc', kind: 'curve', curve: shiftC(seg, 2, 1) },
    { id: 'isoc', kind: 'curve', curve: shiftC(isoCurve.curve, 3, 1) },
    { id: 'scl', kind: 'curve', curve: shiftC(splitC.lower, 4, 1) },
    { id: 'knotc', kind: 'curve', curve: shiftC(knotC.refined, 5, 1) },
    { id: 'elevc', kind: 'curve', curve: shiftC(elevC.elevated, 0, 2) },
    { id: 'plainc', kind: 'curve', curve: shiftC(plainCurveObj, 1, 2) },
    { id: 'linpat', kind: 'curve', curve: shiftC(linPat.instances[1].geometry as Curve, 2, 2) },
    { id: 'circpat', kind: 'curve', curve: shiftC(circPat.instances[1].geometry as Curve, 3, 2) },
    { id: 'affc', kind: 'curve', curve: shiftC(affGeom.geometry as Curve, 4, 2) },
    { id: 'exts', kind: 'surface', surface: shiftS(extSurf, 0, 3) },
    { id: 'cap', kind: 'surface', surface: shiftS(cap, 1, 3) },
    { id: 'nurbsf', kind: 'surface', surface: shiftS(faceNurbs, 2, 3) },
    { id: 'coons', kind: 'surface', surface: shiftS(coons.surface, 3, 3) },
    { id: 'crul', kind: 'surface', surface: shiftS(compatRuled.surface, 4, 3) },
    { id: 'dmrul', kind: 'surface', surface: shiftS(degMatched.surface, 5, 3) },
    { id: 'isurf', kind: 'surface', surface: shiftS(interpSurf.surface, 0, 4) },
    { id: 'l3', kind: 'surface', surface: shiftS(loft3.surface, 1, 4) },
    { id: 'lm', kind: 'surface', surface: shiftS(loftMulti.surface, 2, 4) },
    { id: 'lpw', kind: 'surface', surface: shiftS(loftPiecewise.surface, 3, 4) },
    { id: 'sreg', kind: 'surface', surface: shiftS(surfRegion.surface, 4, 4) },
    { id: 'srev', kind: 'surface', surface: shiftS(revSurf.surface, 5, 4) },
    { id: 'edits', kind: 'surface', surface: shiftS(editedSurf.surface, 0, 5) },
    { id: 'ssl', kind: 'surface', surface: shiftS(splitS.lower, 1, 5) },
    { id: 'knots', kind: 'surface', surface: shiftS(knotS.refined, 2, 5) },
    { id: 'elevs', kind: 'surface', surface: shiftS(elevS.elevated, 3, 5) },
    { id: 'plains', kind: 'surface', surface: shiftS(plainSurfObj, 4, 5) },
  ], true);
});

test('direct mesh adapters, owned solid shells and library instantiation project cleanly (#871)', async () => {
  const basePrism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [20, 0] },
      { kind: 'line', start: [20, 0], end: [20, 14] },
      { kind: 'line', start: [20, 14], end: [0, 14] },
      { kind: 'line', start: [0, 14], end: [0, 0] },
    ],
    height: 10,
    tag: 'pr',
  });
  const shiftedPrism = transformPrismatic(basePrism, { matrix: [1, 0, 0, 1], offset: [30, 0] });
  const shiftedBrep = brepFromPrismatic(shiftedPrism, { id: 'spr' });

  const loop = buildProfileLoop([
    { kind: 'line', start: [0, 0], end: [18, 0] },
    { kind: 'line', start: [18, 0], end: [18, 12] },
    { kind: 'line', start: [18, 12], end: [0, 12] },
    { kind: 'line', start: [0, 12], end: [0, 0] },
  ]);
  const extrudedOwned = buildExtrudedProfileSolid(loop, { id: 'eps', height: 8, from: 0 });
  const axisRect = buildAxisRectangleExtrusion({
    bodyId: 'ar',
    profile: { kind: 'rectangle', id: 'ar_p', origin: [0, 0], width: 16, height: 12 },
    distance: 8,
  });
  const circleShell = buildXYCirclePrismShell(
    { kind: 'circle', id: 'cc', center: [0, 0], radius: 10 },
    { shellId: 'cshell', heightMM: 12 },
  );

  // Mesh adapters: tessellateBrep, tessellateSurface, repairMesh, marchingTetrahedra
  const brepMesh = tessellateBrep(shiftedBrep, { segmentsPerQuarter: 8 });
  const repaired = repairMesh(brepMesh.positions, brepMesh.indices);
  assert.equal(repaired.report.closed, true);
  const surfMesh = tessellateSurface(extrudedOwned.faces[0].surface, { countU: 4, countV: 4, revision: 1 });
  const G = { o: [-8, -8, -8] as Point, h: 2.0, n: [9, 9, 9] as [number, number, number] };
  const phi = new Float64Array(G.n[0] * G.n[1] * G.n[2]);
  for (let id = 0; id < phi.length; id++) {
    const pt = voxelNode({ ...G, phi }, id);
    phi[id] = 6 - Math.hypot(pt[0], pt[1], pt[2]);
  }
  const isoMesh = marchingTetrahedra({ ...G, phi });
  assert.ok(isoMesh.positions.length > 0 && isoMesh.indices.length > 0);

  // Native library import + instantiation (inline self-contained library)
  const lib = loadCadLibrary({
    format: 'barocss-cad-library',
    version: 1,
    id: 'mini-lib',
    name: 'Mini test library',
    libraryVersion: '0.1.0',
    units: 'mm',
    license: 'MIT',
    provenance: 'Inline test fixture for direct library instantiation.',
    parts: [
      {
        id: 'block',
        name: 'Parametric block',
        category: 'test',
        parameters: {
          w: { value: 16, unit: 'mm', min: 2, max: 100, source: 'test' },
          d: { value: 12, unit: 'mm', min: 2, max: 100, source: 'test' },
          h: { value: 8, unit: 'mm', min: 2, max: 100, source: 'test' },
        },
        recipe: [
          { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ expr: 'w' }, { expr: 'd' }] },
          { id: 'ex', kind: 'extrude', sketch: 'sk', height: { expr: 'h' } },
        ],
        outputs: ['ex'],
      },
    ],
  });
  const inst = instantiateLibraryPart(lib, 'block', { params: { w: 20, d: 14, h: 10 } });
  const libSnap = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: inst.features });
  const libBrep = shift(outputOf(libSnap, inst.outputs[0]).brep, 70);

  await assertRenders([
    { id: 'shifted-prism', kind: 'brep', brep: shiftedBrep },
    { id: 'owned-ext-face', kind: 'surface', surface: extrudedOwned.faces[0].surface },
    { id: 'axis-rect-face', kind: 'surface', surface: axisRect.faces[0].geometry.objects[0] as Surface },
    { id: 'circle-shell-wall', kind: 'surface', surface: circleShell.bundle.geometry.objects.find(o => o.kind === 'surface') as Surface },
    { id: 'repaired-mesh', kind: 'mesh', positions: repaired.positions, indices: repaired.indices },
    { id: 'surf-mesh', kind: 'mesh', positions: surfMesh.packet.positions, indices: surfMesh.packet.indices },
    { id: 'voxel-iso-mesh', kind: 'mesh', positions: isoMesh.positions, indices: isoMesh.indices },
    { id: 'lib-tslot', kind: 'brep', brep: libBrep },
  ]);
});
