import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  calibrateDocCanvas,
  canvasMimeFromFile,
  canvasPixelToPlane,
  canvasRayOnPlane,
  canvasWorldQuad,
  createCommandStack,
  createDocCanvas,
  currentDoc,
  detachCanvasPlane,
  emptyDoc,
  encodeStudioFile,
  planeToCanvasPixel,
  pushSnapshot,
  putBlob,
  readStudioFile,
  reattachCanvasPlane,
  redo,
  undo,
  updateCanvas,
  withCanvas,
  withNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { evaluateConstructionPlaneNode, evaluatePart } from '@barocss/cad-model/engine';
import { planeOfDisplayFace, standardPlane, traceCanvasToSketchShapes, tracedSketchNodeFromShapes } from '@barocss/cad-model/sketch';
import { deleteFeature } from '@barocss/cad-model/chat/features';
import {
  analyzeCanvasTrace,
  buildTracedSketchDocFromCanvas,
  canvasPlaneChoicesForDoc,
  canvasPlaneKeyFor,
  DEFAULT_TRACE_OPTIONS,
  rasterHasTransparency,
  resolveCanvasPlaneForDoc,
  resolveConstructionPlaneMap,
  type CanvasTraceSessionState,
  type ReferenceCanvasesController,
} from '../src/state/useReferenceCanvases';
import { ReferenceCanvasPanel } from '../src/ui/ReferenceCanvasPanel';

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

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function zBounds(positions: ArrayLike<number>): { minZ: number; maxZ: number } {
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    const z = positions[i];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minZ, maxZ };
}

test('Studio Trace-to-Sketch resolves construction planes for bound and XY canvases and stays at Z=10..15 across deletion (#1392)', async () => {
  // 64x48 PNG with a 44x28 dark rectangle inside.
  const width = 64;
  const height = 48;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const dark = x >= 10 && x < 54 && y >= 10 && y < 38;
      const v = dark ? 15 : 255;
      const roff = (y * width + x) * 4;
      const off = row + 1 + x * 4;
      rgba[roff] = rgba[roff + 1] = rgba[roff + 2] = v;
      rgba[roff + 3] = 255;
      raw[off] = raw[off + 1] = raw[off + 2] = v;
      raw[off + 3] = 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const pngBytes = new Uint8Array(
    8 + (12 + ihdr.length) + (12 + deflateSync(raw).length) + 12,
  );
  const idatData = deflateSync(raw);
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  pngBytes.set(sig, 0);
  pngBytes.set(pngChunk('IHDR', ihdr), 8);
  pngBytes.set(pngChunk('IDAT', idatData), 8 + 12 + ihdr.length);
  pngBytes.set(pngChunk('IEND', new Uint8Array(0)), 8 + 12 + ihdr.length + 12 + idatData.length);
  const blob = await putBlob(pngBytes);

  // 0: unrelated sketch, 1: Intended Z=10, 2: Other Z=40.
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-3, -3], max: [3, 3] });
  doc = withNode(doc, {
    kind: 'three-point-plane',
    name: 'Intended',
    points: [
      { kind: 'point', point: [0, 0, 10] },
      { kind: 'point', point: [10, 0, 10] },
      { kind: 'point', point: [0, 10, 10] },
    ],
  });
  doc = withNode(doc, {
    kind: 'three-point-plane',
    name: 'Other',
    points: [
      { kind: 'point', point: [0, 0, 40] },
      { kind: 'point', point: [10, 0, 40] },
      { kind: 'point', point: [0, 10, 40] },
    ],
  });

  // Unbound XY canvas alone must STILL see construction planes in Studio planeChoices.
  const xyCanvas = createDocCanvas({
    id: 'canvas-xy',
    name: 'xy-only.png',
    blob,
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    plane: standardPlane('xy'),
    planeKind: 'xy',
    scale: 1,
  });
  const docXyOnly = withCanvas(doc, xyCanvas);
  const xyPlaneMap = resolveConstructionPlaneMap(docXyOnly);
  const xyChoices = canvasPlaneChoicesForDoc(docXyOnly, xyPlaneMap);
  assert.ok(xyChoices.some(c => c.key === 'planeRef:1' && c.label.includes('Intended')));
  assert.ok(xyChoices.some(c => c.key === 'planeRef:2' && c.label.includes('Other')));

  // Attach Reference Canvas to Intended planeRef:1 and verify trace-to-sketch + extrude at Z=10..15.
  const intendedPlane = xyPlaneMap.get(1)!;
  doc = withCanvas(doc, createDocCanvas({
    id: 'canvas-studio-intended',
    name: 'StudioIntended.png',
    blob,
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    plane: intendedPlane,
    planeRef: 1,
    planeKind: 'construction',
    scale: 1,
  }));
  assert.equal(canvasPlaneKeyFor(doc.canvases![0]), 'planeRef:1');

  // Delete ONLY unrelated sketch 0 -> canvas planeRef remaps 1 -> 0!
  const deleted = deleteFeature(doc, 0);
  assert.ok('doc' in deleted, 'error' in deleted ? deleted.error : '');
  assert.equal(deleted.doc.canvases![0].planeRef, 0);
  assert.equal(canvasPlaneKeyFor(deleted.doc.canvases![0]), 'planeRef:0');

  // Reopen via native container and run Studio's resolveConstructionPlaneMap + buildTracedSketchDocFromCanvas!
  const reopened = await readStudioFile(encodeStudioFile(deleted.doc));
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  const reopenedMap = resolveConstructionPlaneMap(reopened.doc);
  const liveCanvas = reopened.doc.canvases![0];
  const resolved = resolveCanvasPlaneForDoc(reopened.doc, liveCanvas, reopenedMap);
  assert.ok(Math.abs(resolved.origin[2] - 10) < 1e-6);

  const traced = traceCanvasToSketchShapes(
    { width, height, data: rgba },
    liveCanvas,
    { threshold: 128, smoothing: 0, simplifyPx: 1, minAreaPx: 16, includeHoles: false, curveMode: 'polyline' },
  );
  const built = buildTracedSketchDocFromCanvas(reopened.doc, liveCanvas.id, traced.shapes, reopenedMap);
  assert.ok('doc' in built, 'error' in built ? built.error : '');
  const extruded = withNode(built.doc, { kind: 'extrude', sketch: built.sketchIndex, height: 5 });
  const evalOut = evaluatePart(extruded, extruded.nodes.length);
  assert.ok(evalOut.ok, evalOut.ok ? '' : evalOut.error.title);
  assert.equal(evalOut.bodies.length, 1);
  const zb = zBounds(evalOut.bodies[0].mesh.positions);
  assert.ok(Math.abs(zb.minZ - 10) < 1e-4, `expected minZ=10, got ${zb.minZ}`);
  assert.ok(Math.abs(zb.maxZ - 15) < 1e-4, `expected maxZ=15, got ${zb.maxZ}`);

  // Studio refusal on deleting Intended + explicit detach shows 'detached-construction' + still traces at Z=10.
  const refusePlane = deleteFeature(reopened.doc, 0);
  assert.ok('error' in refusePlane);
  assert.match(refusePlane.error, /StudioIntended\.png/);
  const detachedDoc = detachCanvasPlane(reopened.doc, liveCanvas.id, resolved);
  assert.equal(canvasPlaneKeyFor(detachedDoc.canvases![0]), 'detached-construction');
  const afterDelPlane = deleteFeature(detachedDoc, 0);
  assert.ok('doc' in afterDelPlane, 'error' in afterDelPlane ? afterDelPlane.error : '');
  const builtDetached = buildTracedSketchDocFromCanvas(afterDelPlane.doc, liveCanvas.id, traced.shapes);
  assert.ok('doc' in builtDetached, 'error' in builtDetached ? builtDetached.error : '');
  const extDetached = withNode(builtDetached.doc, { kind: 'extrude', sketch: builtDetached.sketchIndex, height: 5 });
  const evalDetached = evaluatePart(extDetached, extDetached.nodes.length);
  assert.ok(evalDetached.ok);
  const zbDetached = zBounds(evalDetached.bodies[0].mesh.positions);
  assert.ok(Math.abs(zbDetached.minZ - 10) < 1e-4);
  assert.ok(Math.abs(zbDetached.maxZ - 15) < 1e-4);

  // Reattach to Other (Z=40) and fail closed when a hand-built stale planeRef points to non-plane.
  const reattached = reattachCanvasPlane(reopened.doc, liveCanvas.id, 1, reopenedMap.get(1));
  assert.ok('doc' in reattached);
  assert.equal(canvasPlaneKeyFor(reattached.doc.canvases![0]), 'planeRef:1');
  const corruptDoc: StudioDoc = {
    ...detachedDoc,
    nodes: [{ kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [1, 1] }],
    canvases: [{ ...liveCanvas, planeRef: 0 }],
  };
  const failedTrace = buildTracedSketchDocFromCanvas(corruptDoc, liveCanvas.id, traced.shapes);
  assert.ok('error' in failedTrace);
  assert.match(failedTrace.error, /invalid construction plane/i);
});

test('Studio Canvas-to-Sketch channel analysis surfaces transparency vs brightness disagreements, preserves undo/redo and canvas, and renders UI choices', async () => {
  const w = 48;
  const h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inRect = x >= 8 && x < 40 && y >= 6 && y < 26;
      const inHole = x >= 10 && x < 16 && y >= 13 && y < 19;
      const inLabel = x >= 18 && x < 34 && y >= 11 && y < 21;
      const o = (y * w + x) * 4;
      if (!inRect || inHole) {
        rgba[o] = 0; rgba[o + 1] = 0; rgba[o + 2] = 0; rgba[o + 3] = 0;
      } else if (inLabel) {
        rgba[o] = 255; rgba[o + 1] = 255; rgba[o + 2] = 255; rgba[o + 3] = 255;
      } else {
        rgba[o] = 0; rgba[o + 1] = 0; rgba[o + 2] = 0; rgba[o + 3] = 255;
      }
    }
  }
  const hash = await putBlob(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6]));
  const canvas = createDocCanvas({
    name: 'label-plate.png',
    blob: hash,
    mimeType: 'image/png',
    widthPx: w,
    heightPx: h,
    plane: standardPlane('xy'),
    planeKind: 'xy',
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  });

  // 1. Default Auto chooses Transparency (alpha) so the white label is retained solid (1 hole) and surfaces disagreement with Brightness (2 holes).
  assert.equal(rasterHasTransparency({ width: w, height: h, data: rgba }, DEFAULT_TRACE_OPTIONS.threshold, DEFAULT_TRACE_OPTIONS.minAreaPx), true);
  const autoAnalysis = analyzeCanvasTrace({ width: w, height: h, data: rgba }, canvas, DEFAULT_TRACE_OPTIONS);
  assert.equal(autoAnalysis.preview.channelUsed, 'alpha');
  assert.equal(autoAnalysis.preview.outerCount, 1);
  assert.equal(autoAnalysis.preview.holeCount, 1);
  assert.ok(autoAnalysis.disagreement);
  assert.deepEqual(autoAnalysis.disagreement.alpha, { channel: 'alpha', outerCount: 1, holeCount: 1, contourCount: 2 });
  assert.deepEqual(autoAnalysis.disagreement.luminance, { channel: 'luminance', outerCount: 1, holeCount: 2, contourCount: 3 });

  // 2. Switching between Brightness and Transparency toggles 2 cuts vs 1 cut and preserves Undo/Redo + BCADPACK reopen + untouched canvas.
  const lumAnalysis = analyzeCanvasTrace({ width: w, height: h, data: rgba }, canvas, { ...DEFAULT_TRACE_OPTIONS, channel: 'luminance' });
  assert.equal(lumAnalysis.preview.channelUsed, 'luminance');
  assert.equal(lumAnalysis.preview.holeCount, 2);
  assert.ok(lumAnalysis.disagreement);

  const alphaAnalysis = analyzeCanvasTrace({ width: w, height: h, data: rgba }, canvas, { ...DEFAULT_TRACE_OPTIONS, channel: 'alpha' });
  assert.equal(alphaAnalysis.preview.channelUsed, 'alpha');
  assert.equal(alphaAnalysis.preview.holeCount, 1);
  assert.ok(alphaAnalysis.disagreement);

  const baseDoc = withCanvas(emptyDoc(), canvas);
  let stack = createCommandStack(baseDoc);
  const alphaSketch = tracedSketchNodeFromShapes(alphaAnalysis.preview.shapes, canvas.plane);
  assert.ok(!('error' in alphaSketch));
  const withSketchDoc = withNode(currentDoc(stack), alphaSketch.node);
  stack = pushSnapshot(stack, withSketchDoc, 'Create traced sketch');
  const withExtrudeDoc = withNode(currentDoc(stack), { kind: 'extrude', sketch: 0, height: 5 });
  stack = pushSnapshot(stack, withExtrudeDoc, 'Extrude traced sketch');
  assert.deepEqual(currentDoc(stack).canvases, [canvas], 'original reference canvas remains untouched after sketch+extrude');

  // Undo extrude + sketch -> restores base doc with untouched canvas; Redo -> restores sketch + extrude.
  stack = undo(stack);
  assert.equal(currentDoc(stack).nodes.length, 1);
  stack = undo(stack);
  assert.equal(currentDoc(stack).nodes.length, 0);
  assert.deepEqual(currentDoc(stack).canvases, [canvas]);
  stack = redo(stack);
  stack = redo(stack);
  assert.equal(currentDoc(stack).nodes.length, 2);

  // Fresh reopen via BCADPACK container matches exact 1-cut volume (2852.529987 mm^3) vs 2-cut Brightness volume (2159.181877 mm^3).
  const reopenedAlpha = await readStudioFile(encodeStudioFile(currentDoc(stack)));
  assert.ok('doc' in reopenedAlpha);
  assert.deepEqual(reopenedAlpha.doc.canvases, [canvas]);
  const evAlpha = evaluatePart(reopenedAlpha.doc, 1);
  assert.ok(evAlpha.ok);
  assert.ok(Math.abs(evAlpha.bodies[0].volume! - 2852.529987) < 1e-4);

  const lumSketch = tracedSketchNodeFromShapes(lumAnalysis.preview.shapes, canvas.plane);
  assert.ok(!('error' in lumSketch));
  const reopenedLum = await readStudioFile(
    encodeStudioFile(withNode(withNode(baseDoc, lumSketch.node), { kind: 'extrude', sketch: 0, height: 5 })),
  );
  assert.ok('doc' in reopenedLum);
  const evLum = evaluatePart(reopenedLum.doc, 1);
  assert.ok(evLum.ok);
  assert.ok(Math.abs(evLum.bodies[0].volume! - 2159.181877) < 1e-4);

  // 3. High-res rasterized SVG equivalent (512x341 scaled down to 48x32 mm) traces 1 hole on Auto/Transparency vs 2 holes on Brightness.
  const svgW = 512;
  const svgH = 341;
  const svgPixels = new Uint8ClampedArray(svgW * svgH * 4);
  for (let y = 0; y < svgH; y++) {
    const sy = (y + 0.5) * (h / svgH);
    for (let x = 0; x < svgW; x++) {
      const sx = (x + 0.5) * (w / svgW);
      const inRect = sx >= 8 && sx < 40 && sy >= 6 && sy < 26;
      const inHole = sx >= 10 && sx < 16 && sy >= 13 && sy < 19;
      const inLabel = sx >= 18 && sx < 34 && sy >= 11 && sy < 21;
      const o = (y * svgW + x) * 4;
      if (!inRect || inHole) {
        svgPixels[o + 3] = 0;
      } else if (inLabel) {
        svgPixels[o] = 255; svgPixels[o + 1] = 255; svgPixels[o + 2] = 255; svgPixels[o + 3] = 255;
      } else {
        svgPixels[o] = 0; svgPixels[o + 1] = 0; svgPixels[o + 2] = 0; svgPixels[o + 3] = 255;
      }
    }
  }
  const svgTracedCanvas = { ...canvas, mimeType: 'image/svg+xml' as const, widthPx: svgW, heightPx: svgH, scale: w / svgW };
  const svgAuto = analyzeCanvasTrace({ width: svgW, height: svgH, data: svgPixels }, svgTracedCanvas, DEFAULT_TRACE_OPTIONS);
  assert.equal(svgAuto.preview.channelUsed, 'alpha');
  assert.equal(svgAuto.preview.outerCount, 1);
  assert.equal(svgAuto.preview.holeCount, 1);
  assert.ok(svgAuto.disagreement);
  assert.equal(svgAuto.disagreement.luminance.holeCount, 2);

  // 4. Transparent single-color dark silhouette with transparent hole has no disagreement; opaque dark-on-white uses Brightness without notice.
  const singleDark = new Uint8ClampedArray(w * h * 4);
  const opaqueDraw = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inRect = x >= 8 && x < 40 && y >= 6 && y < 26;
      const inHole = x >= 10 && x < 16 && y >= 13 && y < 19;
      const o = (y * w + x) * 4;
      singleDark[o + 3] = inRect && !inHole ? 255 : 0;
      const dark = inRect && !inHole;
      opaqueDraw[o] = dark ? 15 : 255;
      opaqueDraw[o + 1] = dark ? 15 : 255;
      opaqueDraw[o + 2] = dark ? 15 : 255;
      opaqueDraw[o + 3] = 255;
    }
  }
  const singleDarkAnalysis = analyzeCanvasTrace({ width: w, height: h, data: singleDark }, canvas, DEFAULT_TRACE_OPTIONS);
  assert.equal(singleDarkAnalysis.preview.channelUsed, 'alpha');
  assert.equal(singleDarkAnalysis.disagreement, null);

  const opaqueAnalysis = analyzeCanvasTrace({ width: w, height: h, data: opaqueDraw }, canvas, DEFAULT_TRACE_OPTIONS);
  assert.equal(opaqueAnalysis.hasTransparency, false);
  assert.equal(opaqueAnalysis.preview.channelUsed, 'luminance');
  assert.equal(opaqueAnalysis.disagreement, null);

  // 5. ReferenceCanvasPanel renders Channel selector (Auto / Transparency / Brightness), active channel in preview, and disagreement choices.
  const makeController = (session: CanvasTraceSessionState): ReferenceCanvasesController => ({
    canvases: [canvas],
    selectedId: canvas.id,
    setSelectedId: () => {},
    selected: canvas,
    planeChoices: [{ key: 'xy', label: 'XY Plane', kind: 'xy', plane: standardPlane('xy') }],
    planeKeyFor: () => 'xy',
    resolveCanvasPlane: c => c.plane,
    viewportCanvases: [],
    calibrating: null,
    traceSession: session,
    tracePreview: session.preview ? { plane: session.plane, shapes: session.preview.shapes } : null,
    tool: null,
    addFromFile: async () => null,
    dropFilesOnViewport: () => {},
    previewPatch: () => {},
    commitPatch: () => false,
    commitDraftIfAny: () => {},
    setHidden: () => false,
    remove: () => false,
    setPlaneChoice: () => false,
    detachPlane: () => false,
    startCalibration: () => {},
    cancelCalibration: () => {},
    setCalibrationTargetText: () => {},
    applyCalibration: () => false,
    openTrace: () => {},
    closeTrace: () => {},
    updateTraceOptions: () => {},
    commitTraceToSketch: () => false,
  });

  const autoHtml = renderToStaticMarkup(createElement(ReferenceCanvasPanel, {
    controller: makeController({
      canvasId: canvas.id,
      options: DEFAULT_TRACE_OPTIONS,
      preview: autoAnalysis.preview,
      hasTransparency: autoAnalysis.hasTransparency,
      alphaSummary: autoAnalysis.alphaSummary,
      luminanceSummary: autoAnalysis.luminanceSummary,
      disagreement: autoAnalysis.disagreement,
      plane: canvas.plane,
      running: false,
      error: null,
    }),
  }));
  assert.match(autoHtml, /aria-label="Trace channel"/);
  assert.match(autoHtml, /<option value="auto"[^>]*>Auto<\/option>/);
  assert.match(autoHtml, /<option value="alpha">Transparency<\/option>/);
  assert.match(autoHtml, /<option value="luminance">Brightness<\/option>/);
  assert.match(autoHtml, /Preview \(Auto · Transparency\): 1 outer, 1 hole loop/);
  assert.match(autoHtml, /aria-label="Trace channel choice notice"/);
  assert.match(autoHtml, /Transparency \(1 hole\)/);
  assert.match(autoHtml, /Brightness \(2 holes\)/);

  const lumHtml = renderToStaticMarkup(createElement(ReferenceCanvasPanel, {
    controller: makeController({
      canvasId: canvas.id,
      options: { ...DEFAULT_TRACE_OPTIONS, channel: 'luminance' },
      preview: lumAnalysis.preview,
      hasTransparency: lumAnalysis.hasTransparency,
      alphaSummary: lumAnalysis.alphaSummary,
      luminanceSummary: lumAnalysis.luminanceSummary,
      disagreement: lumAnalysis.disagreement,
      plane: canvas.plane,
      running: false,
      error: null,
    }),
  }));
  assert.match(lumHtml, /Preview \(Brightness\): 1 outer, 2 hole loops/);
  assert.match(lumHtml, /aria-label="Trace channel choice notice"/);

  const opaqueHtml = renderToStaticMarkup(createElement(ReferenceCanvasPanel, {
    controller: makeController({
      canvasId: canvas.id,
      options: DEFAULT_TRACE_OPTIONS,
      preview: opaqueAnalysis.preview,
      hasTransparency: opaqueAnalysis.hasTransparency,
      alphaSummary: opaqueAnalysis.alphaSummary,
      luminanceSummary: opaqueAnalysis.luminanceSummary,
      disagreement: opaqueAnalysis.disagreement,
      plane: canvas.plane,
      running: false,
      error: null,
    }),
  }));
  assert.match(opaqueHtml, /Preview \(Auto · Brightness\): 1 outer, 1 hole loop/);
  assert.doesNotMatch(opaqueHtml, /aria-label="Trace channel choice notice"/);
});
