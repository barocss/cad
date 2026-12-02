import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluatePart } from '@barocss/cad-model/engine/evaluate';
import { dispatchTool } from '@barocss/cad-model/chat/tools';
import { encodePngBytes, renderPictureView } from '@barocss/cad-model/chat/views';
import {
  comparePictureAgainstModel,
  decodeJpeg,
  decodePng,
  decodeReferenceImage,
  detectImageFormat,
  extractForegroundSilhouette,
} from '../src/index.ts';

// -----------------------------------------------------------------------------
// Local Test Helpers: Multi-ColorType PNG + Real Baseline JPEG Encoder
// -----------------------------------------------------------------------------

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function encodeCustomPng(
  width: number,
  height: number,
  colorType: 0 | 2 | 3 | 6,
  scanlines: Uint8Array,
  palette?: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks: Uint8Array[] = [sig, makePngChunk('IHDR', ihdr)];
  if (palette) chunks.push(makePngChunk('PLTE', palette));
  chunks.push(makePngChunk('IDAT', new Uint8Array(deflateSync(scanlines))));
  chunks.push(makePngChunk('IEND', new Uint8Array(0)));
  return new Uint8Array(Buffer.concat(chunks));
}

// Standard ITU-T T.81 Annex K tables for encoding valid test JPEGs
const STD_LUM_QT = [
  16, 11, 12, 14, 12, 10, 16, 14,
  13, 14, 18, 17, 16, 19, 24, 40,
  26, 24, 22, 22, 24, 49, 35, 37,
  29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68,
  87, 69, 55, 56, 80, 109, 81, 87,
  95, 98, 103, 104, 103, 62, 77, 113,
  121, 112, 100, 120, 92, 101, 103, 99,
];
const STD_CHR_QT = [
  17, 18, 18, 24, 21, 24, 47, 26,
  26, 47, 99, 66, 56, 66, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
];
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
const DC_LUM_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_LUM_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CHR_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_CHR_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUM_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_LUM_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];
const AC_CHR_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_CHR_VALS = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

function buildHuffEncodeTable(bits: readonly number[], vals: readonly number[]) {
  const codes = new Map<number, { code: number; len: number }>();
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      codes.set(vals[k++], { code, len });
      code++;
    }
    code <<= 1;
  }
  return codes;
}

const DCT_COS = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: 8 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u === 0 ? Math.SQRT1_2 : 1) * 0.5),
);

function encodeBaselineJpeg(rgba: Uint8ClampedArray, width: number, height: number, qtScale = 1): Uint8Array {
  const dcLum = buildHuffEncodeTable(DC_LUM_BITS, DC_LUM_VALS);
  const dcChr = buildHuffEncodeTable(DC_CHR_BITS, DC_CHR_VALS);
  const acLum = buildHuffEncodeTable(AC_LUM_BITS, AC_LUM_VALS);
  const acChr = buildHuffEncodeTable(AC_CHR_BITS, AC_CHR_VALS);
  const scaledLumQt = STD_LUM_QT.map(q => Math.max(1, Math.min(255, Math.round(q * qtScale))));
  const scaledChrQt = STD_CHR_QT.map(q => Math.max(1, Math.min(255, Math.round(q * qtScale))));
  const qtLumZ = ZIGZAG.map(i => scaledLumQt[i]);
  const qtChrZ = ZIGZAG.map(i => scaledChrQt[i]);

  const bytes: number[] = [0xff, 0xd8]; // SOI
  const pushU16 = (v: number) => bytes.push((v >> 8) & 0xff, v & 0xff);
  const writeDqt = (id: number, tbl: number[]) => {
    bytes.push(0xff, 0xdb, 0x00, 67, id);
    bytes.push(...tbl);
  };
  const writeDht = (cls: number, id: number, bits: readonly number[], vals: readonly number[]) => {
    bytes.push(0xff, 0xc4);
    pushU16(2 + 1 + 16 + vals.length);
    bytes.push((cls << 4) | id, ...bits, ...vals);
  };

  writeDqt(0, qtLumZ);
  writeDqt(1, qtChrZ);
  // SOF0 4:4:4 YCbCr
  bytes.push(0xff, 0xc0);
  pushU16(8 + 3 * 3);
  bytes.push(8);
  pushU16(height);
  pushU16(width);
  bytes.push(3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1);

  writeDht(0, 0, DC_LUM_BITS, DC_LUM_VALS);
  writeDht(1, 0, AC_LUM_BITS, AC_LUM_VALS);
  writeDht(0, 1, DC_CHR_BITS, DC_CHR_VALS);
  writeDht(1, 1, AC_CHR_BITS, AC_CHR_VALS);

  // SOS
  bytes.push(0xff, 0xda);
  pushU16(6 + 3 * 2);
  bytes.push(3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0);

  let bitBuf = 0;
  let bitCount = 0;
  const writeBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bitBuf = (bitBuf << 1) | ((val >> i) & 1);
      bitCount++;
      if (bitCount === 8) {
        bytes.push(bitBuf);
        if (bitBuf === 0xff) bytes.push(0x00);
        bitBuf = 0;
        bitCount = 0;
      }
    }
  };
  const bitSize = (v: number) => (v === 0 ? 0 : Math.floor(Math.log2(Math.abs(v))) + 1);
  const encodeSigned = (v: number) => {
    const s = bitSize(v);
    if (s > 0) writeBits(v >= 0 ? v : v + (1 << s) - 1, s);
  };

  const blocksX = Math.ceil(width / 8);
  const blocksY = Math.ceil(height / 8);
  const preds = [0, 0, 0];
  const blockBuf = new Float64Array(64);
  const dctBuf = new Int32Array(64);

  const encodeBlock = (compIdx: number, qt: number[], dcT: Map<number, { code: number; len: number }>, acT: Map<number, { code: number; len: number }>) => {
    for (let v = 0; v < 8; v++) {
      for (let u = 0; u < 8; u++) {
        let sum = 0;
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            sum += blockBuf[y * 8 + x] * DCT_COS[u][x] * DCT_COS[v][y];
          }
        }
        dctBuf[v * 8 + u] = Math.round(sum / qt[v * 8 + u]);
      }
    }
    const dc = dctBuf[ZIGZAG[0]];
    const diff = dc - preds[compIdx];
    preds[compIdx] = dc;
    const dcLen = bitSize(diff);
    const dcSym = dcT.get(dcLen)!;
    writeBits(dcSym.code, dcSym.len);
    encodeSigned(diff);

    let lastNonZero = 63;
    while (lastNonZero > 0 && dctBuf[ZIGZAG[lastNonZero]] === 0) lastNonZero--;
    let i = 1;
    while (i <= lastNonZero) {
      let zeros = 0;
      while (i <= lastNonZero && dctBuf[ZIGZAG[i]] === 0) {
        zeros++;
        i++;
      }
      while (zeros >= 16) {
        const zrl = acT.get(0xf0)!;
        writeBits(zrl.code, zrl.len);
        zeros -= 16;
      }
      const val = dctBuf[ZIGZAG[i++]];
      const sz = bitSize(val);
      const acSym = acT.get((zeros << 4) | sz)!;
      writeBits(acSym.code, acSym.len);
      encodeSigned(val);
    }
    if (lastNonZero < 63) {
      const eob = acT.get(0x00)!;
      writeBits(eob.code, eob.len);
    }
  };

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      for (let comp = 0; comp < 3; comp++) {
        for (let y = 0; y < 8; y++) {
          const sy = Math.min(height - 1, by * 8 + y);
          for (let x = 0; x < 8; x++) {
            const sx = Math.min(width - 1, bx * 8 + x);
            const idx = (sy * width + sx) * 4;
            const r = rgba[idx];
            const g = rgba[idx + 1];
            const b = rgba[idx + 2];
            const val = comp === 0
              ? 0.299 * r + 0.587 * g + 0.114 * b
              : comp === 1
                ? 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
                : 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
            blockBuf[y * 8 + x] = val - 128;
          }
        }
        encodeBlock(comp, comp === 0 ? scaledLumQt : scaledChrQt, comp === 0 ? dcLum : dcChr, comp === 0 ? acLum : acChr);
      }
    }
  }
  if (bitCount > 0) writeBits((1 << (8 - bitCount)) - 1, 8 - bitCount);
  bytes.push(0xff, 0xd9); // EOI
  return Uint8Array.from(bytes);
}

// -----------------------------------------------------------------------------
// Codec & Silhouette Diff Tests
// -----------------------------------------------------------------------------

test('imageCodec decodes PNG (RGBA, RGB, Grayscale, Indexed PLTE) and Baseline JPEG accurately and refuses corrupt bytes', async () => {
  // Grayscale PNG (colorType=0, 2x2 with filter=1 Sub on row 0)
  const grayScan = Uint8Array.from([
    0, 10, 200, // filter 0, pixels 10, 200
    0, 50, 255, // filter 0, pixels 50, 255
  ]);
  const grayPng = encodeCustomPng(2, 2, 0, grayScan);
  assert.equal(detectImageFormat(grayPng), 'png');
  const decGray = decodePng(grayPng);
  assert.equal(decGray.width, 2);
  assert.equal(decGray.height, 2);
  assert.equal(decGray.data[0], 10);
  assert.equal(decGray.data[4], 200);
  assert.equal(decGray.data[8], 50);
  assert.equal(decGray.data[12], 255);

  // Indexed PLTE PNG (colorType=3)
  const plte = Uint8Array.from([255, 0, 0, 0, 200, 100]);
  const idxScan = Uint8Array.from([0, 0, 1, 0, 1, 0]);
  const idxPng = encodeCustomPng(2, 2, 3, idxScan, plte);
  const decIdx = decodePng(idxPng);
  assert.equal(decIdx.data[0], 255);
  assert.equal(decIdx.data[1], 0);
  assert.equal(decIdx.data[4], 0);
  assert.equal(decIdx.data[5], 200);
  assert.equal(decIdx.data[6], 100);

  // Real Baseline JPEG encode -> decode round-trip
  const rgba = new Uint8ClampedArray(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const p = (y * 16 + x) * 4;
      const inside = x >= 4 && x < 12 && y >= 4 && y < 12;
      rgba[p] = inside ? 30 : 255;
      rgba[p + 1] = inside ? 60 : 255;
      rgba[p + 2] = inside ? 200 : 255;
      rgba[p + 3] = 255;
    }
  }
  const jpgBytes = encodeBaselineJpeg(rgba, 16, 16);
  assert.equal(detectImageFormat(jpgBytes), 'jpeg');
  const decJpg = decodeJpeg(jpgBytes);
  assert.equal(decJpg.width, 16);
  assert.equal(decJpg.height, 16);
  // Corner should stay near white; center should stay dark/blueish
  assert.ok(decJpg.data[0] > 235 && decJpg.data[1] > 235 && decJpg.data[2] > 235);
  const centerIdx = (8 * 16 + 8) * 4;
  assert.ok(decJpg.data[centerIdx] < 80 && decJpg.data[centerIdx + 2] > 140);

  // Transparent PNG silhouette detection (explicit colorType=6 RGBA since encodePngBytes strips alpha)
  const transScan = new Uint8Array(10 * (1 + 10 * 4));
  for (let y = 3; y <= 6; y++) {
    for (let x = 2; x <= 7; x++) {
      const p = y * (1 + 10 * 4) + 1 + x * 4;
      transScan[p] = 255;
      transScan[p + 3] = 255;
    }
  }
  const transPng = encodeCustomPng(10, 10, 6, transScan);
  const decTrans = decodeReferenceImage(transPng);
  const sil = extractForegroundSilhouette(decTrans.data, 10, 10);
  assert.equal(sil.backgroundMode, 'alpha');
  assert.deepEqual([sil.bbox.minX, sil.bbox.minY, sil.bbox.maxX, sil.bbox.maxY, sil.foregroundPixels], [2, 3, 7, 6, 24]);

  // Verify encodePngBytes helper encodes valid opaque RGB PNG
  const rgbPng = await encodePngBytes(new Uint8ClampedArray(4 * 4 * 4).fill(180), 4, 4);
  assert.equal(detectImageFormat(rgbPng), 'png');

  // Refusals on bad bytes
  assert.throws(() => decodeReferenceImage(Uint8Array.from([1, 2, 3, 4])), /expected a valid PNG or JPEG header/i);
  assert.throws(() => decodePng(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 5])), /truncated|No IDAT|IHDR|dimensions/i);
});

test('comparePictureAgainstModel scores identical PNG & JPEG self-renders high and quantifies geometry mismatches with diff PNG', async () => {
  const evalFn = async (doc: StudioDoc) => evaluatePart(doc, 1);

  // Build box 80 x 40 x 20
  const rBox = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'run_command', {
    command: 'box',
    values: { w: 80, d: 40, h: 20, x: 0, y: 0, z: 0 },
  }, evalFn);
  assert.ok(!rBox.isError);
  const boxDoc = rBox.state.doc;
  const boxEv = evaluatePart(boxDoc, 1);
  assert.ok(boxEv.ok);

  // 1. Render exact front view as PNG and compare against itself -> near-perfect score
  const selfFront = await renderPictureView(boxDoc, boxEv.bodies, { view: 'front', size: 300 });
  assert.ok(typeof selfFront !== 'string');
  const tmpDir = mkdtempSync(join(tmpdir(), 'barocss-compare-pic-'));
  try {
    const diffPath = join(tmpDir, 'diff.png');
    const identicalReport = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: selfFront.png,
      view: 'front',
      size: 300,
      diffOut: diffPath,
      includeDiffImage: true,
    });
    assert.equal(identicalReport.metrics.silhouetteIoU, 1);
    assert.equal(identicalReport.metrics.silhouetteOverlap, 1);
    assert.equal(identicalReport.metrics.bboxMatchRatio, 1);
    assert.equal(identicalReport.metrics.edgeChamferDistancePx, 0);
    assert.equal(identicalReport.metrics.edgeHausdorffDistancePx, 0);
    assert.ok(identicalReport.diffImage && identicalReport.diffImageSha256);
    const diffBytes = readFileSync(diffPath);
    assert.equal(detectImageFormat(diffBytes), 'png');

    // 2. Compare same model at different scale (200px PNG reference vs 300px render) -> aligned bbox-fit keeps IoU > 0.96
    const smallFront = await renderPictureView(boxDoc, boxEv.bodies, { view: 'front', size: 200 });
    assert.ok(typeof smallFront !== 'string');
    const scaledReport = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: smallFront.png,
      view: 'front',
      size: 300,
    });
    assert.ok(scaledReport.metrics.silhouetteIoU > 0.96, `expected >0.96 IoU, got ${scaledReport.metrics.silhouetteIoU}`);
    assert.ok(scaledReport.metrics.aspectRatioMatch > 0.98);
    assert.ok(scaledReport.metrics.edgeChamferDistancePx < 1.5);

    // 3. Re-encode selfFront as real Baseline JPEG (standard high-quality Q~90 for light face fills) and compare
    const decFront = decodePng(selfFront.png);
    const frontJpg = encodeBaselineJpeg(decFront.data, decFront.width, decFront.height, 0.2);
    const jpgMatchReport = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: frontJpg,
      view: 'front',
      size: 300,
    });
    assert.equal(jpgMatchReport.reference.format, 'jpeg');
    assert.ok(jpgMatchReport.metrics.silhouetteIoU > 0.96, `expected JPEG match IoU > 0.96, got ${jpgMatchReport.metrics.silhouetteIoU}`);
    assert.ok(jpgMatchReport.metrics.edgeChamferDistancePx < 1.5);

    // 4. Modify geometry significantly (tall cylinder vs flat box front view) -> degraded IoU, high Hausdorff/Chamfer
    const rCyl = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'run_command', {
      command: 'cylinder',
      values: { r: 20, h: 100, x: 0, y: 0, z: 0 },
    }, evalFn);
    assert.ok(!rCyl.isError);
    const cylEv = evaluatePart(rCyl.state.doc, 1);
    assert.ok(cylEv.ok);
    const mismatchReport = await comparePictureAgainstModel(rCyl.state.doc, cylEv.bodies, {
      referenceBytes: selfFront.png,
      view: 'front',
      size: 300,
      includeDiffImage: true,
    });
    assert.ok(mismatchReport.metrics.silhouetteIoU < 0.7, `expected degraded IoU, got ${mismatchReport.metrics.silhouetteIoU}`);
    assert.ok(mismatchReport.metrics.edgeHausdorffDistancePx > 5);
    assert.ok(mismatchReport.metrics.renderedOnlyPixels > 0);
    assert.ok(mismatchReport.metrics.aspectRatioMatch < 0.5);

    // 5. Default isometric view & custom camera view work cleanly
    const isoRef = await renderPictureView(boxDoc, boxEv.bodies, { size: 300 });
    assert.ok(typeof isoRef !== 'string');
    const isoReport = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: isoRef.png,
      size: 300,
    });
    assert.equal(isoReport.view, 'isometric');
    assert.ok(isoReport.metrics.silhouetteIoU >= 0.999, `expected >=0.999 isometric self-IoU, got ${isoReport.metrics.silhouetteIoU}`);
    const isoExactReport = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: isoRef.png,
      size: 300,
      threshold: 14,
    });
    assert.equal(isoExactReport.metrics.silhouetteIoU, 1);

    const camReport = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: selfFront.png,
      camera: { position: [0, -100, 0], target: [0, 0, 0], up: [0, 0, 1] },
      size: 300,
    });
    assert.equal(camReport.view, 'camera');
    assert.ok(camReport.metrics.silhouetteIoU > 0.98);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
