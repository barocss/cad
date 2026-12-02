import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calibrateDocCanvas,
  canvasMimeFromFile,
  canvasPixelToPlane,
  canvasRayOnPlane,
  canvasWorldQuad,
  createDocCanvas,
  emptyDoc,
  encodeStudioFile,
  planeToCanvasPixel,
  putBlob,
  readStudioFile,
  updateCanvas,
  withCanvas,
  withNode,
} from '@barocss/cad-model/doc';
import { evaluateConstructionPlaneNode, evaluatePart } from '@barocss/cad-model/engine';
import { planeOfDisplayFace, standardPlane, traceCanvasToSketchShapes, tracedSketchNodeFromShapes } from '@barocss/cad-model/sketch';

test('Studio reference canvas placement resolves origin, construction, and planar face frames cleanly', () => {
  const xz = standardPlane('xz');
  const canvasXz = createDocCanvas({
    name: 'side-elevation.svg',
    blob: 'e'.repeat(64),
    mimeType: 'image/svg+xml',
    widthPx: 300,
    heightPx: 150,
    plane: xz,
    planeKind: 'xz',
    flipX: true,
    flipY: true,
    opacity: 0.65,
  });
  const quad = canvasWorldQuad(canvasXz);
  assert.equal(Math.abs(quad.normal[1] + 1) < 1e-9 || Math.abs(quad.normal[1] - 1) < 1e-9, true);

  // Planar top face placement on an extruded box (z = 12 top face).
  const docWithBox = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] }),
    { kind: 'extrude', sketch: 0, height: 12 },
  );
  const evalBox = evaluatePart(docWithBox, 1);
  assert.ok(evalBox.ok);
  const topFace = evalBox.bodies[0].mesh.faces.find(f => Math.abs(f.normal[2] - 1) < 1e-6);
  assert.ok(topFace);
  const facePlane = planeOfDisplayFace(topFace);
  assert.ok(facePlane);
  const faceCanvas = createDocCanvas({
    name: 'top-decal.png',
    blob: 'f'.repeat(64),
    mimeType: 'image/png',
    widthPx: 200,
    heightPx: 200,
    plane: facePlane,
    planeKind: 'face',
    offsetX: 5,
    offsetY: -5,
    rotationDeg: 45,
    scale: 0.2,
  });
  const faceQuad = canvasWorldQuad(faceCanvas);
  assert.ok(Math.abs(faceQuad.center[2] - 12) < 1e-6, 'canvas placed on top face lies on z=12 plane');

  // Parametric construction plane (z = 25) resolves via planeRef.
  const withPlane = withNode(docWithBox, {
    kind: 'three-point-plane',
    points: [
      { kind: 'point', point: [0, 0, 25] },
      { kind: 'point', point: [20, 0, 25] },
      { kind: 'point', point: [0, 20, 25] },
    ],
  });
  const cplane = evaluateConstructionPlaneNode(withPlane, 2);
  const cpCanvas = createDocCanvas({
    name: 'datum-blueprint.jpg',
    blob: '1'.repeat(64),
    mimeType: 'image/jpeg',
    widthPx: 100,
    heightPx: 50,
    plane: cplane.plane,
    planeRef: 2,
    planeKind: 'construction',
  });
  assert.equal(cpCanvas.planeRef, 2);
});

test('Studio calibration + Canvas-to-Sketch workflow rounds trips ray pick, scale calibration, BCADPACK, and solid extrusion', async () => {
  // 200x100 high-contrast PNG-style buffer with a centered dark bracket spanning pixels [40..160] x [20..80] (120x60 px) and a cutout [80..120] x [40..60] (40x20 px).
  const width = 200;
  const height = 100;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const outer = x >= 40 && x < 160 && y >= 20 && y < 80;
      const hole = x >= 80 && x < 120 && y >= 40 && y < 60;
      const on = outer && !hole;
      const o = (y * width + x) * 4;
      rgba[o] = on ? 0 : 255;
      rgba[o + 1] = on ? 0 : 255;
      rgba[o + 2] = on ? 0 : 255;
      rgba[o + 3] = 255;
    }
  }
  const fakePngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const hash = await putBlob(fakePngBytes);
  assert.equal(canvasMimeFromFile('caliper.png', 'image/png'), 'image/png');

  let doc = withCanvas(emptyDoc(), createDocCanvas({
    name: 'caliper.png',
    blob: hash,
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    plane: standardPlane('xy'),
    planeKind: 'xy',
    offsetX: 10,
    offsetY: -5,
    rotationDeg: 0,
    opacity: 0.7,
    flipY: false,
  }));

  // Simulate user clicking left/right edges of outer plate via orthographic top-down viewport rays.
  const pAWorld = canvasPlaneToRayHit(doc.canvases![0], [40, 50]);
  const pBWorld = canvasPlaneToRayHit(doc.canvases![0], [160, 50]);
  const calibrated = calibrateDocCanvas(doc, doc.canvases![0].id, pAWorld, pBWorld, 60);
  assert.ok(!('error' in calibrated));
  doc = calibrated.doc;

  // Verify 120 px span now measures exactly 60 mm in plane coords (`0.5 mm/px`).
  const pA2 = canvasPixelToPlane(doc.canvases![0], 40, 50);
  const pB2 = canvasPixelToPlane(doc.canvases![0], 160, 50);
  assert.ok(Math.abs(Math.hypot(pB2[0] - pA2[0], pB2[1] - pA2[1]) - 60) < 1e-6);

  // Also test flipX update preserves center & inverse projection.
  doc = updateCanvas(doc, doc.canvases![0].id, { flipX: true, opacity: 0.55 });
  const backPx = planeToCanvasPixel(doc.canvases![0], canvasPixelToPlane(doc.canvases![0], 40, 50));
  assert.ok(Math.hypot(backPx[0] - 40, backPx[1] - 50) < 1e-6);

  // Trace to sketch shapes & extrude solid -> exact expected plate-minus-hole volume!
  // 120x60 px * 0.5 mm/px = 60x30 mm (area 1800), cutout 40x20 px * 0.5 = 20x10 mm (area 200) -> net area = 1600 mm^2.
  const traced = traceCanvasToSketchShapes(
    { width, height, data: rgba },
    doc.canvases![0],
    { threshold: 128, smoothing: 0, simplifyPx: 1, minAreaPx: 16, includeHoles: true, curveMode: 'polyline' },
  );
  assert.equal(traced.outerCount, 1);
  assert.equal(traced.holeCount, 1);

  const built = tracedSketchNodeFromShapes(traced.shapes, doc.canvases![0].plane);
  assert.ok(!('error' in built));
  doc = withNode(doc, built.node);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });

  // Persist through BCADPACK container & reopen cleanly.
  const containerBytes = encodeStudioFile(doc);
  const reopened = await readStudioFile(containerBytes);
  assert.ok('doc' in reopened);
  const evaluated = evaluatePart(reopened.doc, 1);
  assert.ok(evaluated.ok);
  assert.equal(evaluated.bodies.length, 1);
  // 1600 mm^2 * 10 mm height = 16,000 mm^3
  assert.ok(Math.abs(evaluated.bodies[0].volume! - 16000) < 250, `expected ~16000 mm^3, got ${evaluated.bodies[0].volume}`);
});

function canvasPlaneToRayHit(canvas: NonNullable<ReturnType<typeof withCanvas>['canvases']>[number], px: [number, number]): [number, number] {
  const [u, v] = canvasPixelToPlane(canvas, px[0], px[1]);
  const hit = canvasRayOnPlane(canvas.plane, [u, v, 200], [0, 0, -1]);
  assert.ok(hit);
  return hit;
}
