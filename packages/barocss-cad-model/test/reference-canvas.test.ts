import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  applyCommand,
  attachedCanvasPlaneError,
  calibrateCanvasScale,
  calibrateDocCanvas,
  canvasMimeFromFile,
  canvasPixelToPlane,
  canvasRayOnPlane,
  canvasWorldQuad,
  checkCanvases,
  checkDocumentCanvases,
  createCommandStack,
  createDocCanvas,
  currentDoc,
  decodeStudioFile,
  detachCanvasPlane,
  emptyDoc,
  encodeStudioFile,
  evictBlobs,
  findAttachedCanvasPlanes,
  getBlob,
  hasBlob,
  isContainer,
  isPlanePointOnCanvas,
  planeToCanvasPixel,
  pushSnapshot,
  putBlob,
  readStudioDoc,
  readStudioFile,
  reattachCanvasPlane,
  redo,
  remapDocCanvasPlaneRefs,
  removeCanvas,
  revisionOf,
  saveRecoveryBlobs,
  setBlobStore,
  setCanvasHidden,
  loadRecoveryBlobs,
  undo,
  updateCanvas,
  withCanvas,
  withNode,
  type BlobArray,
  type BlobStore,
  type BlobType,
  type DocCanvas,
  type DocPlane,
  type ModelNode,
  type StudioDoc,
} from '../src/doc';
import { evaluateConstructionPlaneNode, evaluatePart } from '../src/engine';
import { fontFromBytes } from '../src/engine/font/source';
import { evaluatedPart } from '../src/engine/wireDoc';
import { deleteFeature, deleteFeatures, moveFeature, replaceRange } from '../src/chat/features';
import { captureOp, mergeTurn } from '../src/chat/merge';
import { analyzeRemoveHistory, applyRemoveHistory } from '../src/app/removeHistoryCommand';
import { explodeTextNodeInDoc } from '../src/app/explodeTextCommand';
import { mergeDocs } from '../src/versions';
import { traceCanvasToSketchShapes, traceImageContours, tracedSketchNodeFromShapes } from '../src/sketch';

const XY_PLANE: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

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

/** Build a valid minimal RGBA PNG byte stream in pure Node without DOM dependencies. */
function makeSolidRgbaPng(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): { bytes: Uint8Array; rgba: Uint8ClampedArray } {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const rawScanlines = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width * 4);
    rawScanlines[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y);
      const p = (y * width + x) * 4;
      rgba[p] = r;
      rgba[p + 1] = g;
      rgba[p + 2] = b;
      rgba[p + 3] = a;
      rawScanlines[rowOff + 1 + x * 4] = r;
      rawScanlines[rowOff + 2 + x * 4] = g;
      rawScanlines[rowOff + 3 + x * 4] = b;
      rawScanlines[rowOff + 4 + x * 4] = a;
    }
  }
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(rawScanlines);
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', idat);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let at = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, at);
    at += part.length;
  }
  return { bytes: out, rgba };
}

test('reference canvas MIME resolution, coordinate transforms, flip, and rotation inverse round-trip', () => {
  assert.equal(canvasMimeFromFile('photo.PNG'), 'image/png');
  assert.equal(canvasMimeFromFile('scan.jpeg'), 'image/jpeg');
  assert.equal(canvasMimeFromFile('blueprint.svg'), 'image/svg+xml');
  assert.equal(canvasMimeFromFile('part.step'), null);

  const canvas = createDocCanvas({
    name: 'caliper.png',
    blob: 'a'.repeat(64),
    mimeType: 'image/png',
    widthPx: 400,
    heightPx: 200,
    plane: XY_PLANE,
    planeKind: 'xy',
    offsetX: 12,
    offsetY: -8,
    rotationDeg: 35,
    scale: 0.5,
    flipX: true,
    flipY: false,
    opacity: 0.65,
  });

  const samplePx: [number, number][] = [[0, 0], [400, 0], [200, 100], [73.5, 149.25]];
  for (const [px, py] of samplePx) {
    const planeUv = canvasPixelToPlane(canvas, px, py);
    const backPx = planeToCanvasPixel(canvas, planeUv);
    assert.ok(Math.abs(backPx[0] - px) < 1e-9);
    assert.ok(Math.abs(backPx[1] - py) < 1e-9);
  }
  assert.equal(isPlanePointOnCanvas(canvas, [12, -8]), true);
  assert.equal(isPlanePointOnCanvas(canvas, [500, 500]), false);

  const hit = canvasRayOnPlane(XY_PLANE, [12, -8, 100], [0, 0, -1]);
  assert.ok(hit);
  assert.ok(Math.hypot(hit[0] - 12, hit[1] + 8) < 1e-9);

  const quad = canvasWorldQuad(canvas);
  assert.equal(quad.widthMm, 200);
  assert.equal(quad.heightMm, 100);
  assert.ok(Math.abs(Math.hypot(quad.topRight[0] - quad.topLeft[0], quad.topRight[1] - quad.topLeft[1]) - 200) < 1e-9);
});

test('reference canvas assets persist in BCADPACK with SHA-256 verification, blob eviction protection, and recovery store', async () => {
  evictBlobs([]);
  evictBlobs([]);
  const { bytes } = makeSolidRgbaPng(120, 80, (x, y) =>
    x >= 20 && x < 100 && y >= 15 && y < 65 ? [20, 20, 20, 255] : [255, 255, 255, 255],
  );
  const hash = await putBlob(bytes);
  const canvas = createDocCanvas({
    name: 'plate-blueprint.png',
    blob: hash,
    mimeType: 'image/png',
    widthPx: 120,
    heightPx: 80,
    plane: XY_PLANE,
    planeKind: 'xy',
    opacity: 0.7,
  });

  const base = emptyDoc();
  const withRef = withCanvas(base, canvas);
  assert.equal(revisionOf(withRef), revisionOf(base), 'display-only canvas leaves geometry revision unchanged');
  assert.equal('canvases' in evaluatedPart(withRef), false, 'evaluatedPart strips display-only canvases');

  const pack = encodeStudioFile(withRef);
  assert.equal(isContainer(pack), true, 'document with canvas image encodes as BCADPACK binary container');

  const decoded = await decodeStudioFile(pack);
  assert.equal(decoded.blobs, 1);
  assert.deepEqual(getBlob(hash), bytes);

  const readViaEntry = await readStudioFile(pack);
  assert.ok('doc' in readViaEntry, JSON.stringify(readViaEntry));
  assert.equal(readViaEntry.doc.canvases?.length, 1);
  assert.equal(readViaEntry.doc.canvases![0].blob, hash);
  assert.equal(readViaEntry.doc.canvases![0].name, 'plate-blueprint.png');

  // Corrupt payload byte inside BCADPACK and confirm SHA-256 tamper detection fails closed.
  const corrupted = pack.slice();
  corrupted[corrupted.length - 12] ^= 0xff;
  await assert.rejects(() => decodeStudioFile(corrupted), /does not match its hash|CONTAINER_DAMAGED/);

  // Verify eviction retains canvas blobs referenced only by undo/redo stack, then collects after dropping roots.
  const removed = removeCanvas(withRef, canvas.id);
  evictBlobs([removed, withRef]);
  assert.equal(hasBlob(hash), true, 'undo history keeps canvas blob alive');

  const memoryRecovery = new Map<string, { type: BlobType; data: BlobArray }>();
  const store: BlobStore = {
    async keys() { return new Set(memoryRecovery.keys()); },
    async get(hashes) {
      const out = new Map<string, { type: BlobType; data: BlobArray }>();
      for (const h of hashes) { const v = memoryRecovery.get(h); if (v) out.set(h, v); }
      return out;
    },
    async put(entries) {
      for (const e of entries) memoryRecovery.set(e.hash, { type: e.type, data: e.data });
      return true;
    },
    async delete(hashes) { for (const h of hashes) memoryRecovery.delete(h); },
  };
  setBlobStore(store);
  try {
    assert.equal(await saveRecoveryBlobs(withRef), true);
    evictBlobs([removed]);
    evictBlobs([removed]);
    assert.equal(hasBlob(hash), false, 'unreferenced canvas blob evicted after two sweeps');

    const missing = await loadRecoveryBlobs(withRef);
    assert.deepEqual(missing, []);
    assert.deepEqual(getBlob(hash), bytes);
  } finally {
    setBlobStore(null);
  }
});

test('corrupted canvas metadata fails closed on read and encode', () => {
  const valid: DocCanvas = createDocCanvas({
    name: 'ok.svg',
    blob: 'b'.repeat(64),
    mimeType: 'image/svg+xml',
    widthPx: 100,
    heightPx: 100,
    plane: XY_PLANE,
  });
  const doc = withCanvas(emptyDoc(), valid);
  assert.deepEqual(checkDocumentCanvases(doc), []);

  const invalidCases = [
    [{ ...valid, blob: 'not-a-sha256' }],
    [{ ...valid, mimeType: 'image/bmp' }],
    [{ ...valid, scale: 0 }],
    [{ ...valid, opacity: 1.5 }],
    [{ ...valid, widthPx: 0 }],
    [{ ...valid, planeRef: 4 }],
    [{ ...valid, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, 0, 1] } }],
  ];
  for (const badCanvases of invalidCases) {
    const raw = { ...emptyDoc(), canvases: badCanvases };
    assert.ok(checkDocumentCanvases(raw).length > 0);
    const read = readStudioDoc(JSON.stringify(raw));
    assert.ok('error' in read);
  }
});

test('2-point calibration computes exact uniform scale across transform and supports 1-step undo/redo', () => {
  const initial = createDocCanvas({
    name: 'part-photo.jpg',
    blob: 'c'.repeat(64),
    mimeType: 'image/jpeg',
    widthPx: 400,
    heightPx: 200,
    plane: XY_PLANE,
    offsetX: 15,
    offsetY: -10,
    rotationDeg: 27,
    scale: 0.25,
    flipX: true,
    opacity: 0.8,
  });

  // Pick two landmark pixels separated by 200 px along image width (currently 50 mm in plane space).
  const pxA: [number, number] = [100, 80];
  const pxB: [number, number] = [300, 80];
  const pABefore = canvasPixelToPlane(initial, pxA[0], pxA[1]);
  const pBBefore = canvasPixelToPlane(initial, pxB[0], pxB[1]);

  let stack = createCommandStack(withCanvas(emptyDoc(), initial));
  const res = calibrateDocCanvas(currentDoc(stack), initial.id, pABefore, pBBefore, 80);
  assert.ok(!('error' in res));
  assert.ok(Math.abs(res.previousDistanceMm - 50) < 1e-9);
  assert.ok(Math.abs(res.scaleFactor - 1.6) < 1e-9);
  assert.ok(Math.abs(res.canvas.scale - 0.4) < 1e-9);

  const pAAfter = canvasPixelToPlane(res.canvas, pxA[0], pxA[1]);
  const pBAfter = canvasPixelToPlane(res.canvas, pxB[0], pxB[1]);
  const calibratedDist = Math.hypot(pBAfter[0] - pAAfter[0], pBAfter[1] - pAAfter[1]);
  assert.ok(Math.abs(calibratedDist - 80) < 1e-9);

  stack = pushSnapshot(stack, res.doc, 'Calibrate canvas');
  assert.ok(Math.abs(currentDoc(stack).canvases![0].scale - 0.4) < 1e-9);

  stack = undo(stack);
  assert.ok(Math.abs(currentDoc(stack).canvases![0].scale - 0.25) < 1e-9);
  stack = redo(stack);
  assert.ok(Math.abs(currentDoc(stack).canvases![0].scale - 0.4) < 1e-9);
  void applyCommand;

  // Guard against degenerate zero-length pick or invalid distance.
  const badZero = calibrateCanvasScale(initial, pABefore, pABefore, 50);
  assert.ok('error' in badZero);
  const badDist = calibrateCanvasScale(initial, pABefore, pBBefore, -5);
  assert.ok('error' in badDist);
});

test('mergeDocs combines reference canvases cleanly across branches', () => {
  const c1 = createDocCanvas({ id: 'canvas-1', name: 'front.png', blob: '1'.repeat(64), mimeType: 'image/png', widthPx: 100, heightPx: 100, plane: XY_PLANE });
  const c2 = createDocCanvas({ id: 'canvas-2', name: 'side.png', blob: '2'.repeat(64), mimeType: 'image/png', widthPx: 100, heightPx: 100, plane: XY_PLANE });
  const base = emptyDoc();
  const ours = withCanvas(base, c1);
  const theirs = withCanvas(base, c2);
  const merged = mergeDocs(base, ours, theirs);
  assert.ok('doc' in merged, JSON.stringify(merged));
  assert.equal(merged.doc.canvases?.length, 2);
});

test('canvas-to-sketch traces rectangular plate with hole, L-bracket, and spline profile into extrudable 3D solids', () => {
  // 1. Plate with rectangular outer boundary (80x60 mm at 1 mm/px -> centered) + inner circular hole (r = 12 px).
  const width = 120;
  const height = 100;
  const plate = makeSolidRgbaPng(width, height, (x, y) => {
    const insideOuter = x >= 20 && x < 100 && y >= 20 && y < 80;
    const dx = x + 0.5 - 60;
    const dy = y + 0.5 - 50;
    const insideHole = dx * dx + dy * dy <= 12 * 12;
    return insideOuter && !insideHole ? [10, 10, 10, 255] : [255, 255, 255, 255];
  });

  const canvas = createDocCanvas({
    name: 'plate.png',
    blob: 'd'.repeat(64),
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    plane: XY_PLANE,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    opacity: 0.8,
  });

  const tracedPlate = traceCanvasToSketchShapes(
    { width, height, data: plate.rgba },
    canvas,
    { threshold: 128, smoothing: 0, simplifyPx: 1.0, minAreaPx: 25, curveMode: 'polyline', includeHoles: true },
  );
  assert.equal(tracedPlate.outerCount, 1);
  assert.equal(tracedPlate.holeCount, 1);
  assert.equal(tracedPlate.shapes.length, 2);

  const builtNode = tracedSketchNodeFromShapes(tracedPlate.shapes, canvas.plane);
  assert.ok(!('error' in builtNode), JSON.stringify(builtNode));
  let doc = withNode(emptyDoc(), builtNode.node);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const evalPlate = evaluatePart(doc, 1);
  assert.ok(evalPlate.ok);
  assert.equal(evalPlate.bodies.length, 1);
  // Plate area = 80*60 = 4800, hole area ~ pi*12^2 ~ 452.39 -> net area ~ 4347.61, volume ~ 43,476 mm^3.
  const volume = evalPlate.bodies[0].volume!;
  assert.ok(volume > 40000 && volume < 47000, `unexpected extruded plate+hole volume ${volume}`);

  // 2. Non-convex L-bracket silhouette.
  const bracket = makeSolidRgbaPng(120, 120, (x, y) => {
    const inVert = x >= 20 && x < 50 && y >= 20 && y < 100;
    const inHoriz = x >= 20 && x < 100 && y >= 70 && y < 100;
    return inVert || inHoriz ? [15, 15, 15, 255] : [255, 255, 255, 255];
  });
  const tracedBracket = traceCanvasToSketchShapes(
    { width: 120, height: 120, data: bracket.rgba },
    { ...canvas, widthPx: 120, heightPx: 120 },
    { threshold: 128, smoothing: 0, simplifyPx: 1.0, curveMode: 'polyline' },
  );
  assert.equal(tracedBracket.shapes.length, 1);
  const bracketNode = tracedSketchNodeFromShapes(tracedBracket.shapes, XY_PLANE);
  assert.ok(!('error' in bracketNode));
  const bracketDoc = withNode(withNode(emptyDoc(), bracketNode.node), { kind: 'extrude', sketch: 0, height: 5 });
  const evalBracket = evaluatePart(bracketDoc, 1);
  assert.ok(evalBracket.ok);
  const bracketVol = evalBracket.bodies[0].volume!;
  // Area = 30*80 + 50*30 = 3900 mm^2 -> volume ~ 19,500 mm^3.
  assert.equal(tracedBracket.shapes[0].kind, 'polygon');
  assert.equal(tracedBracket.shapes[0].points.length, 6);
  // Raster boundary discretization at 1 mm/px shifts edges <= 0.5 px (area ~3840-3900 mm^2 -> volume ~19,200-19,500 mm^3).
  assert.ok(Math.abs(bracketVol - 19500) < 400, `unexpected L-bracket volume ${bracketVol}`);

  // 3. Spline curveMode produces closed spline shapes ready for extrusion.
  const disc = makeSolidRgbaPng(100, 100, (x, y) => {
    const dx = x + 0.5 - 50;
    const dy = y + 0.5 - 50;
    return dx * dx + dy * dy <= 30 * 30 ? [250, 250, 250, 255] : [0, 0, 0, 0];
  });
  const tracedSpline = traceCanvasToSketchShapes(
    { width: 100, height: 100, data: disc.rgba },
    { ...canvas, widthPx: 100, heightPx: 100 },
    { curveMode: 'spline', simplifyPx: 1.8, smoothing: 1 },
  );
  assert.equal(tracedSpline.channelUsed, 'alpha', 'bright opaque shape on transparent background auto-selects alpha channel');
  assert.equal(tracedSpline.shapes.length, 1);
  assert.equal(tracedSpline.shapes[0].kind, 'polygon');
  assert.equal(tracedSpline.shapes[0].fromSpline, true);
  const splineNode = tracedSketchNodeFromShapes(tracedSpline.shapes, XY_PLANE);
  assert.ok(!('error' in splineNode));
  const splineSolid = evaluatePart(withNode(withNode(emptyDoc(), splineNode.node), { kind: 'extrude', sketch: 0, height: 4 }), 1);
  assert.ok(splineSolid.ok);
  assert.equal(splineSolid.bodies.length, 1);
  // Area = pi * 30^2 ~ 2827.43 -> volume ~ 11,310 mm^3.
  assert.ok(Math.abs(splineSolid.bodies[0].volume! - Math.PI * 900 * 4) < 800);

  // 4. Inverted luminance tracing (white silhouette on black background).
  const invertedImg = makeSolidRgbaPng(100, 100, (x, y) =>
    x >= 25 && x < 75 && y >= 25 && y < 75 ? [245, 245, 245, 255] : [10, 10, 10, 255],
  );
  const invertedContours = traceImageContours({ width: 100, height: 100, data: invertedImg.rgba }, { invert: true, smoothing: 0, simplifyPx: 1 });
  assert.equal(invertedContours.contours.length, 1);
  assert.ok(Math.abs(Math.abs(invertedContours.contours[0].signedAreaPx) - 2500) < 50);

  // Check updateCanvas & setCanvasHidden & removeCanvas visibility helper consistency.
  const toggled = setCanvasHidden(withCanvas(emptyDoc(), canvas), canvas.id, true);
  assert.equal(toggled.canvases![0].hidden, true);
  const edited = updateCanvas(toggled, canvas.id, { opacity: 0.4, rotationDeg: 90, hidden: false });
  assert.equal(edited.canvases![0].opacity, 0.4);
  assert.equal(edited.canvases![0].rotationDeg, 90);
  assert.equal(edited.canvases![0].hidden, undefined);
});

function zBoundsOfPositions(positions: ArrayLike<number>): { minZ: number; maxZ: number } {
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    const z = positions[i];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minZ, maxZ };
}

function makeThreePointPlaneNode(name: string, z: number): ModelNode {
  return {
    kind: 'three-point-plane',
    name,
    points: [
      { kind: 'point', point: [0, 0, z] },
      { kind: 'point', point: [10, 0, z] },
      { kind: 'point', point: [0, 10, z] },
    ],
  };
}

function traceCanvasAndExtrudeZ(
  doc: StudioDoc,
  canvasId: string,
  png: { rgba: Uint8ClampedArray; width: number; height: number },
  extrudeHeight = 5,
) {
  const canvas = doc.canvases?.find(c => c.id === canvasId);
  assert.ok(canvas, `missing canvas ${canvasId}`);
  const plane = canvas.planeRef !== undefined
    ? evaluateConstructionPlaneNode(doc, canvas.planeRef).plane
    : canvas.plane;
  const traced = traceCanvasToSketchShapes(
    { width: png.width, height: png.height, data: png.rgba },
    canvas,
    { threshold: 128, smoothing: 0, simplifyPx: 1, minAreaPx: 16, includeHoles: false, curveMode: 'polyline' },
  );
  assert.equal(traced.shapes.length, 1);
  const built = tracedSketchNodeFromShapes(
    traced.shapes,
    plane,
    canvas.planeRef !== undefined ? { planeRef: canvas.planeRef } : {},
  );
  assert.ok(!('error' in built), 'error' in built ? built.error : '');
  const withSketch = withNode(doc, built.node);
  const sketchIndex = withSketch.nodes.length - 1;
  const withExtrude = withNode(withSketch, { kind: 'extrude', sketch: sketchIndex, height: extrudeHeight });
  const evaluated = evaluatePart(withExtrude, withExtrude.nodes.length);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.title);
  assert.equal(evaluated.bodies.length, 1);
  return {
    doc: withExtrude,
    plane,
    zBounds: zBoundsOfPositions(evaluated.bodies[0].mesh.positions),
  };
}

test('issue #1392 two-plane probe: preserve construction-plane identity across unrelated deletion, Undo/Redo, and save/reopen', async () => {
  evictBlobs([]);
  // 64x48 PNG with 44x28 dark rectangle inside.
  const png = makeSolidRgbaPng(64, 48, (x, y) =>
    x >= 10 && x < 54 && y >= 10 && y < 38 ? [15, 15, 15, 255] : [255, 255, 255, 255],
  );
  const blob = await putBlob(png.bytes);

  // 0: unrelated sketch, 1: Intended plane Z=10, 2: Other plane Z=40.
  let baseDoc: StudioDoc = emptyDoc();
  baseDoc = withNode(baseDoc, { kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] });
  baseDoc = withNode(baseDoc, makeThreePointPlaneNode('Intended', 10));
  baseDoc = withNode(baseDoc, makeThreePointPlaneNode('Other', 40));

  const intendedPlane = evaluateConstructionPlaneNode(baseDoc, 1).plane;
  assert.ok(Math.abs(intendedPlane.origin[2] - 10) < 1e-6);

  const intendedCanvas = createDocCanvas({
    id: 'canvas-intended',
    name: 'intended-ref.png',
    blob,
    mimeType: 'image/png',
    widthPx: 64,
    heightPx: 48,
    plane: intendedPlane,
    planeRef: 1,
    planeKind: 'construction',
    scale: 1,
    offsetX: 3,
    offsetY: -2,
    rotationDeg: 15,
    opacity: 0.75,
  });
  const xyControlCanvas = createDocCanvas({
    id: 'canvas-xy-control',
    name: 'xy-control.png',
    blob,
    mimeType: 'image/png',
    widthPx: 64,
    heightPx: 48,
    plane: XY_PLANE,
    planeKind: 'xy',
    scale: 0.5,
    offsetX: 1,
    offsetY: 2,
    rotationDeg: 0,
    opacity: 0.5,
  });

  const preTraceDoc = withCanvas(withCanvas(baseDoc, intendedCanvas), xyControlCanvas);

  // Baseline round-trip + trace -> Extrude 5 mm: world Z = 10..15.
  const reopenedBefore = await readStudioFile(encodeStudioFile(preTraceDoc));
  assert.ok('doc' in reopenedBefore, 'error' in reopenedBefore ? reopenedBefore.error : '');
  assert.equal(reopenedBefore.doc.canvases![0].planeRef, 1);
  const extrudedBefore = traceCanvasAndExtrudeZ(reopenedBefore.doc, 'canvas-intended', { rgba: png.rgba, width: 64, height: 48 }, 5);
  assert.ok(Math.abs(extrudedBefore.zBounds.minZ - 10) < 1e-4, `expected minZ=10, got ${extrudedBefore.zBounds.minZ}`);
  assert.ok(Math.abs(extrudedBefore.zBounds.maxZ - 15) < 1e-4, `expected maxZ=15, got ${extrudedBefore.zBounds.maxZ}`);

  // Delete ONLY the unrelated sketch at index 0; Intended shifts 1 -> 0, Other shifts 2 -> 1.
  const del = deleteFeature(preTraceDoc, 0);
  assert.ok('doc' in del, 'error' in del ? del.error : '');
  const afterDoc = del.doc;
  assert.equal(afterDoc.nodes.length, 2);
  assert.equal((afterDoc.nodes[0] as { name?: string }).name, 'Intended');
  assert.equal((afterDoc.nodes[1] as { name?: string }).name, 'Other');

  const remappedCanvas = afterDoc.canvases!.find(c => c.id === 'canvas-intended')!;
  const untouchedXy = afterDoc.canvases!.find(c => c.id === 'canvas-xy-control')!;
  assert.equal(remappedCanvas.planeRef, 0, 'canvas planeRef must remap from 1 to 0 alongside Intended');
  assert.equal(remappedCanvas.blob, intendedCanvas.blob);
  assert.equal(remappedCanvas.scale, intendedCanvas.scale);
  assert.equal(remappedCanvas.offsetX, intendedCanvas.offsetX);
  assert.equal(remappedCanvas.offsetY, intendedCanvas.offsetY);
  assert.equal(remappedCanvas.rotationDeg, intendedCanvas.rotationDeg);
  assert.deepEqual(remappedCanvas.plane, intendedCanvas.plane);
  assert.deepEqual(untouchedXy, xyControlCanvas, 'unbound XY control canvas must stay unchanged');
  assert.deepEqual(checkDocumentCanvases(afterDoc), []);

  // Verify Undo/Redo preserves exact planeRef identity.
  let stack = createCommandStack(preTraceDoc);
  stack = pushSnapshot(stack, afterDoc, 'Delete unrelated sketch');
  assert.equal(currentDoc(stack).canvases![0].planeRef, 0);
  stack = undo(stack);
  assert.equal(currentDoc(stack).nodes.length, 3);
  assert.equal(currentDoc(stack).canvases![0].planeRef, 1);
  assert.equal((currentDoc(stack).nodes[1] as { name?: string }).name, 'Intended');
  stack = redo(stack);
  assert.equal(currentDoc(stack).nodes.length, 2);
  assert.equal(currentDoc(stack).canvases![0].planeRef, 0);
  assert.equal((currentDoc(stack).nodes[0] as { name?: string }).name, 'Intended');

  // Fresh save + reopen after deletion -> trace + extrude 5 mm MUST stay at Z = 10..15 (NOT 40..45).
  const reopenedAfter = await readStudioFile(encodeStudioFile(currentDoc(stack)));
  assert.ok('doc' in reopenedAfter, 'error' in reopenedAfter ? reopenedAfter.error : '');
  assert.equal(reopenedAfter.doc.canvases![0].planeRef, 0);
  const extrudedAfter = traceCanvasAndExtrudeZ(reopenedAfter.doc, 'canvas-intended', { rgba: png.rgba, width: 64, height: 48 }, 5);
  assert.ok(Math.abs(extrudedAfter.plane.origin[2] - 10) < 1e-6);
  assert.ok(Math.abs(extrudedAfter.zBounds.minZ - 10) < 1e-4, `expected minZ=10, got ${extrudedAfter.zBounds.minZ}`);
  assert.ok(Math.abs(extrudedAfter.zBounds.maxZ - 15) < 1e-4, `expected maxZ=15, got ${extrudedAfter.zBounds.maxZ}`);
});

test('issue #1392 one-plane control, atomic refusal on plane deletion, and explicit detach/reattach', async () => {
  evictBlobs([]);
  const png = makeSolidRgbaPng(64, 48, (x, y) =>
    x >= 10 && x < 54 && y >= 10 && y < 38 ? [20, 20, 20, 255] : [255, 255, 255, 255],
  );
  const blob = await putBlob(png.bytes);

  // One-plane control: sketch at 0, Intended at 1.
  let onePlaneDoc: StudioDoc = emptyDoc();
  onePlaneDoc = withNode(onePlaneDoc, { kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4] });
  onePlaneDoc = withNode(onePlaneDoc, makeThreePointPlaneNode('Intended', 10));
  const intendedPlane = evaluateConstructionPlaneNode(onePlaneDoc, 1).plane;
  onePlaneDoc = withCanvas(onePlaneDoc, createDocCanvas({
    id: 'canvas-solo',
    name: 'SoloBlueprint.png',
    blob,
    mimeType: 'image/png',
    widthPx: 64,
    heightPx: 48,
    plane: intendedPlane,
    planeRef: 1,
    planeKind: 'construction',
    scale: 1,
  }));

  // Deleting unrelated sketch 0 shifts Intended 1 -> 0 and keeps native save valid.
  const delUnrelated = deleteFeature(onePlaneDoc, 0);
  assert.ok('doc' in delUnrelated, 'error' in delUnrelated ? delUnrelated.error : '');
  assert.equal(delUnrelated.doc.canvases![0].planeRef, 0);
  const reopenedOne = await readStudioFile(encodeStudioFile(delUnrelated.doc));
  assert.ok('doc' in reopenedOne, 'error' in reopenedOne ? reopenedOne.error : '');
  const extrudedOne = traceCanvasAndExtrudeZ(reopenedOne.doc, 'canvas-solo', { rgba: png.rgba, width: 64, height: 48 }, 5);
  assert.ok(Math.abs(extrudedOne.zBounds.minZ - 10) < 1e-4);
  assert.ok(Math.abs(extrudedOne.zBounds.maxZ - 15) < 1e-4);

  // Attempting to delete Intended itself while canvas-solo is attached refuses atomically and identifies canvas.
  const delPlane = deleteFeature(delUnrelated.doc, 0);
  assert.ok('error' in delPlane);
  assert.match(delPlane.error, /SoloBlueprint\.png/);
  assert.match(delPlane.error, /canvas-solo/);
  assert.deepEqual(checkDocumentCanvases(delUnrelated.doc), []);
  // Still saves cleanly because failed deletion left doc untouched.
  assert.ok('doc' in await readStudioFile(encodeStudioFile(delUnrelated.doc)));

  // Multiple canvases attached to the same plane report both atomically.
  const twoAttached = withCanvas(delUnrelated.doc, createDocCanvas({
    id: 'canvas-second',
    name: 'Overlay2.png',
    blob,
    mimeType: 'image/png',
    widthPx: 64,
    heightPx: 48,
    plane: intendedPlane,
    planeRef: 0,
    planeKind: 'construction',
    scale: 1,
  }));
  const multiRefuse = deleteFeature(twoAttached, 0);
  assert.ok('error' in multiRefuse);
  assert.match(multiRefuse.error, /SoloBlueprint\.png.*canvas-solo/);
  assert.match(multiRefuse.error, /Overlay2\.png.*canvas-second/);
  assert.equal(findAttachedCanvasPlanes(twoAttached, new Set([0])).length, 2);
  assert.ok(attachedCanvasPlaneError(twoAttached, new Set([0]))?.includes('Overlay2.png'));

  // Explicit detach preserves Z=10 world plane, clears planeRef, allows plane deletion, and still traces/saves cleanly.
  const detachedDoc = detachCanvasPlane(delUnrelated.doc, 'canvas-solo', intendedPlane);
  assert.equal(detachedDoc.canvases![0].planeRef, undefined);
  assert.equal(detachedDoc.canvases![0].planeKind, 'construction');
  assert.ok(Math.abs(detachedDoc.canvases![0].plane.origin[2] - 10) < 1e-6);
  const delAfterDetach = deleteFeature(detachedDoc, 0);
  assert.ok('doc' in delAfterDetach, 'error' in delAfterDetach ? delAfterDetach.error : '');
  assert.equal(delAfterDetach.doc.nodes.length, 0);
  const reopenedDetached = await readStudioFile(encodeStudioFile(delAfterDetach.doc));
  assert.ok('doc' in reopenedDetached, 'error' in reopenedDetached ? reopenedDetached.error : '');
  const extrudedDetached = traceCanvasAndExtrudeZ(reopenedDetached.doc, 'canvas-solo', { rgba: png.rgba, width: 64, height: 48 }, 5);
  assert.ok(Math.abs(extrudedDetached.zBounds.minZ - 10) < 1e-4);
  assert.ok(Math.abs(extrudedDetached.zBounds.maxZ - 15) < 1e-4);

  // Explicit reattach to a valid construction plane & invalid target guard.
  const withOther = withNode(delAfterDetach.doc, makeThreePointPlaneNode('Other', 40));
  const otherPlane = evaluateConstructionPlaneNode(withOther, 0).plane;
  const badReattach = reattachCanvasPlane(withOther, 'canvas-solo', 99, otherPlane);
  assert.ok('error' in badReattach);
  const goodReattach = reattachCanvasPlane(withOther, 'canvas-solo', 0, otherPlane);
  assert.ok('doc' in goodReattach, 'error' in goodReattach ? goodReattach.error : '');
  assert.equal(goodReattach.doc.canvases![0].planeRef, 0);
  assert.equal(goodReattach.doc.canvases![0].planeKind, 'construction');
  assert.ok(Math.abs(goodReattach.doc.canvases![0].plane.origin[2] - 40) < 1e-6);

  // Removing the canvas also unblocks deleting the plane via deleteFeatures.
  const delRemoved = deleteFeatures(removeCanvas(goodReattach.doc, 'canvas-solo'), [0]);
  assert.ok('doc' in delRemoved, 'error' in delRemoved ? delRemoved.error : '');
  assert.equal(delRemoved.doc.nodes.length, 0);

  // checkCanvases rejects mismatched planeRef + non-construction planeKind.
  assert.ok(checkCanvases([{ ...intendedCanvasLike(blob, intendedPlane), planeRef: 0, planeKind: 'xy' }], 'canvases', withOther.nodes).length > 0);
});

function intendedCanvasLike(blob: string, plane: DocPlane): DocCanvas {
  return createDocCanvas({
    id: 'canvas-check',
    name: 'check.png',
    blob,
    mimeType: 'image/png',
    widthPx: 10,
    heightPx: 10,
    plane,
    scale: 1,
  });
}

test('moveFeature, replaceRange, removeHistory, explodeText, mergeDocs, and mergeTurn preserve canvas planeRef', async () => {
  evictBlobs([]);
  const blob = await putBlob(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));

  // 1. moveFeature: swap Intended (1) and Other (2) -> planeRef updates 1 -> 2.
  let base = emptyDoc();
  base = withNode(base, { kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] });
  base = withNode(base, makeThreePointPlaneNode('Intended', 10));
  base = withNode(base, makeThreePointPlaneNode('Other', 40));
  const pIntended = evaluateConstructionPlaneNode(base, 1).plane;
  const docMove = withCanvas(base, createDocCanvas({
    id: 'canvas-m',
    name: 'MoveRef.png',
    blob,
    mimeType: 'image/png',
    widthPx: 32,
    heightPx: 32,
    plane: pIntended,
    planeRef: 1,
    planeKind: 'construction',
  }));
  const moved = moveFeature(docMove, 1, 1);
  assert.ok('doc' in moved, 'error' in moved ? moved.error : '');
  assert.equal(moved.doc.canvases![0].planeRef, 2);
  assert.equal((moved.doc.nodes[2] as { name?: string }).name, 'Intended');

  // 2. replaceRange: expanding upstream node count shifts downstream Intended 1 -> 2.
  const replaced = replaceRange(docMove, 0, 1, [
    { kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6] },
    { kind: 'extrude', sketch: 0, height: 8 },
  ]);
  assert.equal(replaced.canvases![0].planeRef, 2);
  assert.equal((replaced.nodes[2] as { name?: string }).name, 'Intended');
  // Replacing the referenced plane itself with a non-plane refuses cleanly.
  assert.throws(() => replaceRange(docMove, 1, 1, [{ kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 }]), /MoveRef\.png/);

  // 3. Remove History: collapsing an upstream body removes its sketch (0) before independent Intended plane (2 -> 1).
  let rhDoc = emptyDoc();
  rhDoc = withNode(rhDoc, { kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4] });
  rhDoc = withNode(rhDoc, { kind: 'extrude', sketch: 0, height: 10 });
  rhDoc = withNode(rhDoc, makeThreePointPlaneNode('Intended', 10));
  rhDoc = withCanvas(rhDoc, createDocCanvas({
    id: 'canvas-rh',
    name: 'RhRef.png',
    blob,
    mimeType: 'image/png',
    widthPx: 32,
    heightPx: 32,
    plane: pIntended,
    planeRef: 2,
    planeKind: 'construction',
  }));
  const rhEval = evaluatePart(rhDoc, rhDoc.nodes.length);
  assert.ok(rhEval.ok);
  const rhAnalysis = analyzeRemoveHistory(rhDoc, { node: 1, side: 'solid' }, rhEval.bodies[0].family);
  assert.equal(rhAnalysis.ok, true);
  const rhApplied = applyRemoveHistory(rhDoc, rhEval.bodies, 0);
  assert.equal(rhApplied.canvases![0].planeRef, 1);
  assert.equal((rhApplied.nodes[1] as { name?: string }).name, 'Intended');
  // If an attached plane IS in toRemove (0: plane -> 1: sketch -> 2: extrude with canvas on planeRef: 0), analyzeRemoveHistory refuses!
  let rhBlockDoc = emptyDoc();
  rhBlockDoc = withNode(rhBlockDoc, makeThreePointPlaneNode('BasePlane', 10));
  rhBlockDoc = withNode(rhBlockDoc, { kind: 'sketch', profile: 'rectangle', planeRef: 0, min: [-5, -5], max: [5, 5] });
  rhBlockDoc = withNode(rhBlockDoc, { kind: 'extrude', sketch: 1, height: 10 });
  rhBlockDoc = withCanvas(rhBlockDoc, createDocCanvas({
    id: 'canvas-rh-block',
    name: 'RhBlocked.png',
    blob,
    mimeType: 'image/png',
    widthPx: 32,
    heightPx: 32,
    plane: pIntended,
    planeRef: 0,
    planeKind: 'construction',
  }));
  const rhBlockEval = evaluatePart(rhBlockDoc, rhBlockDoc.nodes.length);
  assert.ok(rhBlockEval.ok);
  const rhBlocked = analyzeRemoveHistory(rhBlockDoc, { node: 2, side: 'solid' }, rhBlockEval.bodies[0].family);
  assert.equal(rhBlocked.ok, false);
  if (!rhBlocked.ok) {
    assert.equal(rhBlocked.code, 'REMOVE_HISTORY_DEPENDENCY');
    assert.match(rhBlocked.reason, /RhBlocked\.png.*canvas-rh-block/);
  }
  assert.throws(() => applyRemoveHistory(rhBlockDoc, rhBlockEval.bodies, 0), /RhBlocked\.png.*canvas-rh-block/);
  const forcedRemap = remapDocCanvasPlaneRefs(rhDoc, {
    beforeNodes: rhDoc.nodes,
    afterNodes: rhDoc.nodes.slice(1),
    mapIndex: old => (old === 2 ? undefined : old),
    removed: new Set([2]),
  });
  assert.ok('error' in forcedRemap);
  assert.match(forcedRemap.error, /RhRef\.png.*canvas-rh/);

  // Also test upstream plane-with-canvas blocking deleteFeatures when deleting parent body.
  let depDoc = emptyDoc();
  depDoc = withNode(depDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  depDoc = withNode(depDoc, { kind: 'extrude', sketch: 0, height: 12 });
  depDoc = withNode(depDoc, {
    kind: 'tangent-plane',
    name: 'CylTan',
    source: { parent: { node: 1, side: 'solid' }, faces: ['n1.side0'] },
    angleDeg: 0,
  });
  const evalDep = evaluatePart(depDoc, depDoc.nodes.length);
  assert.ok(evalDep.ok);
  depDoc = withCanvas(depDoc, createDocCanvas({
    id: 'canvas-dep',
    name: 'CylTanBlueprint.png',
    blob,
    mimeType: 'image/png',
    widthPx: 32,
    heightPx: 32,
    plane: { origin: [10, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    planeRef: 2,
    planeKind: 'construction',
  }));
  const cascadeDel = deleteFeatures(depDoc, [1, 2]);
  assert.ok('error' in cascadeDel);
  assert.match(cascadeDel.error, /CylTanBlueprint\.png.*canvas-dep/);

  // 4. explodeTextNodeInDoc: expanding a TextNode at 0 that has a downstream reference shifts Intended 2 -> 3.
  const fontBytes = new Uint8Array(readFileSync(resolve(import.meta.dirname, '../../../apps/cad-studio/test/fixtures/fonts/abeezee/ABeeZee-Regular.ttf')));
  const font = await fontFromBytes(fontBytes, { filename: 'ABeeZee-Regular.ttf' });
  let textDoc = emptyDoc();
  textDoc = withNode(textDoc, { kind: 'text', text: 'A', font, size: 10, height: 2, tolerance: 0.02 });
  textDoc = withNode(textDoc, { kind: 'fillet', parent: { node: 0, side: 'solid' }, edges: ['n0.top'], radius: 0.5 });
  textDoc = withNode(textDoc, makeThreePointPlaneNode('Intended', 10));
  textDoc = withCanvas(textDoc, createDocCanvas({
    id: 'canvas-txt',
    name: 'TextAfter.png',
    blob,
    mimeType: 'image/png',
    widthPx: 32,
    heightPx: 32,
    plane: pIntended,
    planeRef: 2,
    planeKind: 'construction',
  }));
  const exploded = explodeTextNodeInDoc(textDoc, 0);
  assert.equal(exploded.doc.canvases![0].planeRef, 3);
  assert.equal((exploded.doc.nodes[3] as { name?: string }).name, 'Intended');

  // 5. Three-way merge (versions/mergeDocs): ours deletes sketch 0 (shifting Intended 1 -> 0);
  //    theirs edits parameter -> merged doc keeps canvas bound to Intended at 0 with zero conflicts!
  const mergeBase: StudioDoc = { ...docMove, parameters: { W: 10 } };
  const mergeOurs = deleteFeature(mergeBase, 0);
  assert.ok('doc' in mergeOurs);
  const mergeTheirs: StudioDoc = { ...mergeBase, parameters: { W: 20 } };
  const merged = mergeDocs(mergeBase, mergeOurs.doc, mergeTheirs);
  assert.ok('doc' in merged, 'conflicts' in merged ? merged.conflicts.map(c => c.message).join('; ') : '');
  assert.equal(merged.doc.canvases![0].planeRef, 0);
  assert.equal((merged.doc.nodes[0] as { name?: string }).name, 'Intended');
  assert.equal(merged.doc.parameters?.W, 20);

  // If one branch deletes Intended while the other attaches a canvas on it, mergeDocs reports MERGE_DANGLING citing canvas.
  const withoutIntended = deleteFeature(base, 1);
  assert.ok('doc' in withoutIntended);
  const conflictMerge = mergeDocs(base, withoutIntended.doc, docMove);
  assert.ok('conflicts' in conflictMerge);
  assert.equal(conflictMerge.conflicts[0].code, 'MERGE_DANGLING');
  assert.match(conflictMerge.conflicts[0].message, /MoveRef\.png.*canvas-m/);
});

test('chat mergeTurn resolves canvas planeRef across concurrent deletion and blocks plane deletion', async () => {
  evictBlobs([]);
  const blob = await putBlob(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
  let turnBase = emptyDoc();
  turnBase = withNode(turnBase, { kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] });
  turnBase = withNode(turnBase, makeThreePointPlaneNode('Intended', 10));
  turnBase = withNode(turnBase, makeThreePointPlaneNode('Other', 40));
  const pIntended = evaluateConstructionPlaneNode(turnBase, 1).plane;
  turnBase = withCanvas(turnBase, createDocCanvas({
    id: 'canvas-turn',
    name: 'TurnCanvas.png',
    blob,
    mimeType: 'image/png',
    widthPx: 32,
    heightPx: 32,
    plane: pIntended,
    planeRef: 1,
    planeKind: 'construction',
  }));

  // Case 1: human deletes unrelated sketch 0 while AI adds a new cylinder -> both keep & canvas points to Intended at 0.
  const aiDoc = withNode(
    withNode(turnBase, { kind: 'sketch', profile: 'circle', center: [30, 0], radius: 4 }),
    { kind: 'extrude', sketch: turnBase.nodes.length, height: 6 },
  );
  const aiOp = captureOp(turnBase, aiDoc, 'add_cyl', {});
  const humanDoc = deleteFeature(turnBase, 0);
  assert.ok('doc' in humanDoc);
  const merged = await mergeTurn(
    turnBase,
    humanDoc.doc,
    { id: 't1', by: { agent: 'ai' }, base: revisionOf(turnBase), nextId: turnBase.nextId ?? turnBase.nodes.length, ops: [aiOp] },
    async d => evaluatePart(d, d.nodes.length),
  );
  assert.deepEqual(merged.applied, [0]);
  assert.equal(merged.doc.canvases![0].planeRef, 0);
  assert.equal((merged.doc.nodes[0] as { name?: string }).name, 'Intended');

  // Case 2: human attaches a canvas to Intended while AI deletes Intended -> TURN_NODE_GONE defers AI deletion!
  const noCanvasBase = removeCanvas(turnBase, 'canvas-turn');
  const aiDelIntended = deleteFeature(noCanvasBase, 1);
  assert.ok('doc' in aiDelIntended);
  const delOp = captureOp(noCanvasBase, aiDelIntended.doc, 'delete_feature', { index: 1 });
  const deferred = await mergeTurn(
    noCanvasBase,
    turnBase,
    { id: 't2', by: { agent: 'ai' }, base: revisionOf(noCanvasBase), nextId: noCanvasBase.nextId ?? noCanvasBase.nodes.length, ops: [delOp] },
    async d => evaluatePart(d, d.nodes.length),
  );
  assert.deepEqual(deferred.applied, []);
  assert.equal(deferred.deferred.length, 1);
  assert.equal(deferred.deferred[0].code, 'TURN_NODE_GONE');
  assert.equal(deferred.doc.canvases![0].planeRef, 1);
});

test('issue #1400: auto transparency tracing keeps opaque white/multicolor artwork solid without turning it into holes', async () => {
  // Exact #1400 fixture: 48x32 RGBA canvas at 1 mm/px, opaque black rectangle [8,40)x[6,26),
  // opaque white label [18,34)x[11,21), transparent 6x6 hole [10,16)x[13,19), transparent exterior.
  const width = 48;
  const height = 32;
  const { bytes, rgba } = makeSolidRgbaPng(width, height, (x, y) => {
    const inRect = x >= 8 && x < 40 && y >= 6 && y < 26;
    const inHole = x >= 10 && x < 16 && y >= 13 && y < 19;
    const inLabel = x >= 18 && x < 34 && y >= 11 && y < 21;
    if (!inRect || inHole) return [0, 0, 0, 0];
    if (inLabel) return [255, 255, 255, 255];
    return [0, 0, 0, 255];
  });
  const hash = await putBlob(bytes);
  const canvas = createDocCanvas({
    name: 'plate-with-white-label.png',
    blob: hash,
    mimeType: 'image/png',
    widthPx: width,
    heightPx: height,
    plane: XY_PLANE,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  });

  const studioDefaults = {
    threshold: 128,
    smoothing: 1,
    simplifyPx: 1.5,
    minAreaPx: 16,
    includeHoles: true,
    curveMode: 'polyline' as const,
  };

  // Auto must select alpha for transparent inputs so opaque white artwork stays solid (1 hole, ~2852.53 mm^3).
  const autoTraced = traceCanvasToSketchShapes({ width, height, data: rgba }, canvas, { ...studioDefaults, channel: 'auto' });
  assert.equal(autoTraced.channelUsed, 'alpha');
  assert.equal(autoTraced.outerCount, 1);
  assert.equal(autoTraced.holeCount, 1);
  assert.equal(autoTraced.shapes.length, 2);

  // Explicit alpha matches auto identically.
  const alphaTraced = traceCanvasToSketchShapes({ width, height, data: rgba }, canvas, { ...studioDefaults, channel: 'alpha' });
  assert.equal(alphaTraced.channelUsed, 'alpha');
  assert.equal(alphaTraced.outerCount, 1);
  assert.equal(alphaTraced.holeCount, 1);

  // Explicit luminance treats the opaque white label as a second through-hole (~2159.18 mm^3).
  const lumTraced = traceCanvasToSketchShapes({ width, height, data: rgba }, canvas, { ...studioDefaults, channel: 'luminance' });
  assert.equal(lumTraced.channelUsed, 'luminance');
  assert.equal(lumTraced.outerCount, 1);
  assert.equal(lumTraced.holeCount, 2);

  const extrudeAndReopen = async (traced: typeof autoTraced) => {
    const built = tracedSketchNodeFromShapes(traced.shapes, canvas.plane);
    assert.ok(!('error' in built));
    let doc = withCanvas(emptyDoc(), canvas);
    doc = withNode(doc, built.node);
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 });
    const ev = evaluatePart(doc, 1);
    assert.ok(ev.ok);
    const pack = encodeStudioFile(doc);
    const reopened = await readStudioFile(pack);
    assert.ok('doc' in reopened);
    const evReopen = evaluatePart(reopened.doc, 1);
    assert.ok(evReopen.ok);
    assert.equal(reopened.doc.canvases?.length, 1);
    assert.deepEqual(reopened.doc.canvases![0], canvas);
    return { vol: ev.bodies[0].volume!, reopenVol: evReopen.bodies[0].volume! };
  };

  const autoVol = await extrudeAndReopen(autoTraced);
  const alphaVol = await extrudeAndReopen(alphaTraced);
  const lumVol = await extrudeAndReopen(lumTraced);
  assert.ok(Math.abs(autoVol.vol - 2852.529987) < 1e-4, `expected ~2852.529987, got ${autoVol.vol}`);
  assert.equal(autoVol.vol, autoVol.reopenVol);
  assert.equal(alphaVol.vol, autoVol.vol);
  assert.ok(Math.abs(lumVol.vol - 2159.181877) < 1e-4, `expected ~2159.181877, got ${lumVol.vol}`);
  assert.equal(lumVol.vol, lumVol.reopenVol);

  // Multicolor dark+bright artwork on transparent background with a small transparent hole in a larger plate.
  const multi = makeSolidRgbaPng(120, 80, (x, y) => {
    const inPart = x >= 10 && x < 110 && y >= 10 && y < 70;
    const inCut = x >= 24 && x < 34 && y >= 32 && y < 48;
    const inStripe = x >= 48 && x < 96 && y >= 22 && y < 58;
    if (!inPart || inCut) return [0, 0, 0, 0];
    if (inStripe) return [250, 230, 80, 255];
    return [20, 40, 85, 255];
  });
  const multiTraced = traceCanvasToSketchShapes(
    { width: 120, height: 80, data: multi.rgba },
    { ...canvas, widthPx: 120, heightPx: 80 },
    studioDefaults,
  );
  assert.equal(multiTraced.channelUsed, 'alpha');
  assert.equal(multiTraced.outerCount, 1);
  assert.equal(multiTraced.holeCount, 1);

  // Opaque dark-on-white drawings (and images with < minAreaPx stray alpha) remain on luminance unchanged.
  const opaqueWithTinyCornerNoise = makeSolidRgbaPng(100, 100, (x, y) => {
    if (x < 2 && y < 2) return [255, 255, 255, 0]; // 4 px < minAreaPx (16)
    const inOuter = x >= 20 && x < 80 && y >= 20 && y < 80;
    const inHole = x >= 42 && x < 58 && y >= 42 && y < 58;
    return inOuter && !inHole ? [10, 10, 10, 255] : [255, 255, 255, 255];
  });
  const opaqueTraced = traceCanvasToSketchShapes(
    { width: 100, height: 100, data: opaqueWithTinyCornerNoise.rgba },
    { ...canvas, widthPx: 100, heightPx: 100 },
    studioDefaults,
  );
  assert.equal(opaqueTraced.channelUsed, 'luminance');
  assert.equal(opaqueTraced.outerCount, 1);
  assert.equal(opaqueTraced.holeCount, 1);
});
