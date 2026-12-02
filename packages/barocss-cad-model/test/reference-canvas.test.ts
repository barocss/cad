import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  applyCommand,
  calibrateCanvasScale,
  calibrateDocCanvas,
  canvasMimeFromFile,
  canvasPixelToPlane,
  canvasRayOnPlane,
  canvasWorldQuad,
  checkDocumentCanvases,
  createCommandStack,
  createDocCanvas,
  currentDoc,
  decodeStudioFile,
  emptyDoc,
  encodeStudioFile,
  evictBlobs,
  getBlob,
  hasBlob,
  isContainer,
  isPlanePointOnCanvas,
  planeToCanvasPixel,
  pushSnapshot,
  putBlob,
  readStudioDoc,
  readStudioFile,
  redo,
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
} from '../src/doc';
import { evaluatePart } from '../src/engine';
import { evaluatedPart } from '../src/engine/wireDoc';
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
