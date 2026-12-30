import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluatePart } from '@barocss/cad-model/engine/evaluate';
import { dispatchTool } from '@barocss/cad-model/chat/tools';
import { encodePngBytes, renderPictureView } from '@barocss/cad-model/chat/views';
import {
  CliRefusalError,
  COMPARE_CROPS_SCHEMA,
  compareImageCrops,
  comparePictureAgainstModel,
  createMcpDispatcher,
  decodeJpeg,
  decodePng,
  decodePreAlignmentMask,
  decodeReferenceImage,
  detectImageFormat,
  extractForegroundSilhouette,
  runCli,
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

// -----------------------------------------------------------------------------
// Issue #1373 Regression Fixtures: Tight-Crop Cutout Ambiguity, Alpha & Overrides
// -----------------------------------------------------------------------------

function encodeRgbaPng(width: number, height: number, fillPixel: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const scanlines = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width * 4);
    scanlines[rowOff] = 0; // filter 0
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fillPixel(x, y);
      const p = rowOff + 1 + x * 4;
      scanlines[p] = r;
      scanlines[p + 1] = g;
      scanlines[p + 2] = b;
      scanlines[p + 3] = a;
    }
  }
  return encodeCustomPng(width, height, 6, scanlines);
}

test('#1373: comparePictureAgainstModel refuses ambiguous opaque tight-crops, preserves tight alpha parts, exposes provenance + preAlignmentMask, and supports overrides', async () => {
  const evalFn = async (doc: StudioDoc) => evaluatePart(doc, 1);
  const rBox = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'run_command', {
    command: 'box',
    values: { w: 50, d: 50, h: 5, x: 0, y: 0, z: 0 },
  }, evalFn);
  assert.ok(!rBox.isError);
  const boxDoc = rBox.state.doc;
  const boxEv = evaluatePart(boxDoc, 1);
  assert.ok(boxEv.ok);

  const isInNotch = (x: number, y: number) => x >= 80 && x <= 99 && y >= 0 && y <= 19;

  // Fixture 1: Tight opaque, notched (100x100 dark (35,44,60) except top-right 20x20 white notch)
  const tightOpaqueNotched = encodeRgbaPng(100, 100, (x, y) =>
    isInNotch(x, y) ? [255, 255, 255, 255] : [35, 44, 60, 255],
  );
  // Fixture 2: Padded opaque, notched (+ 2px white border -> 104x104)
  const paddedOpaqueNotched = encodeRgbaPng(104, 104, (x, y) => {
    const ix = x - 2;
    const iy = y - 2;
    if (ix < 0 || ix >= 100 || iy < 0 || iy >= 100 || isInNotch(ix, iy)) return [255, 255, 255, 255];
    return [35, 44, 60, 255];
  });
  // Fixture 3: Tight alpha, notched (9,600 opaque dark + 400 transparent notch)
  const tightAlphaNotched = encodeRgbaPng(100, 100, (x, y) =>
    isInNotch(x, y) ? [0, 0, 0, 0] : [35, 44, 60, 255],
  );
  // Fixture 4: Padded alpha, notched (+ 2px transparent border -> 104x104)
  const paddedAlphaNotched = encodeRgbaPng(104, 104, (x, y) => {
    const ix = x - 2;
    const iy = y - 2;
    if (ix < 0 || ix >= 100 || iy < 0 || iy >= 100 || isInNotch(ix, iy)) return [0, 0, 0, 0];
    return [35, 44, 60, 255];
  });
  // Fixture 5: Full square + 2px white border (positive control)
  const fullSquareWhiteBorder = encodeRgbaPng(104, 104, (x, y) => {
    const ix = x - 2;
    const iy = y - 2;
    if (ix < 0 || ix >= 100 || iy < 0 || iy >= 100) return [255, 255, 255, 255];
    return [35, 44, 60, 255];
  });
  // Extra adversarial cases: dark plate with interior white hole, and tight light-gray plate with white corner notch
  const interiorHoleDarkPlate = encodeRgbaPng(100, 100, (x, y) =>
    x >= 40 && x <= 59 && y >= 40 && y <= 59 ? [255, 255, 255, 255] : [35, 44, 60, 255],
  );
  const tightLightGrayNotched = encodeRgbaPng(100, 100, (x, y) =>
    isInNotch(x, y) ? [255, 255, 255, 255] : [205, 210, 215, 255],
  );

  // 1. Tight opaque notched + interior hole + light-gray tight-crop MUST be refused in default mode
  for (const bytes of [tightOpaqueNotched, interiorHoleDarkPlate, tightLightGrayNotched]) {
    await assert.rejects(
      () => comparePictureAgainstModel(boxDoc, boxEv.bodies, { referenceBytes: bytes, view: 'top' }),
      err => {
        assert.ok(err instanceof CliRefusalError);
        assert.equal(err.refusal.code, 'AMBIGUOUS_SILHOUETTE');
        assert.ok(err.refusal.hint && err.refusal.hint.includes('backgroundColor'));
        const seg = err.refusal.details?.segmentation as { ambiguityFlags?: string[] } | undefined;
        assert.ok(Array.isArray(seg?.ambiguityFlags) && seg.ambiguityFlags.length > 0);
        return true;
      },
    );
  }

  // 2. Padded opaque notched -> 9,600px foreground, ~0.96 IoU + provenance + framing
  const r2 = await comparePictureAgainstModel(boxDoc, boxEv.bodies, { referenceBytes: paddedOpaqueNotched, view: 'top' });
  assert.equal(r2.reference.foregroundPixels, 9600);
  assert.ok(r2.metrics.silhouetteIoU > 0.955 && r2.metrics.silhouetteIoU < 0.965, `IoU=${r2.metrics.silhouetteIoU}`);
  assert.equal(r2.segmentation.mode, 'color');
  assert.equal(r2.segmentation.method, 'border-median-color');
  assert.equal(r2.segmentation.background.classification, 'border-median-light');
  assert.equal(r2.segmentation.confidence, 'high');
  assert.deepEqual(r2.segmentation.ambiguityFlags, []);
  assert.equal(r2.silhouetteFraming.kind, 'selected-silhouette-comparison');
  assert.equal(r2.silhouetteFraming.notDimensionalProof, true);

  // 3. Tight alpha notched -> preserves 9,600px opaque part (NOT EMPTY_SILHOUETTE)
  const r3 = await comparePictureAgainstModel(boxDoc, boxEv.bodies, { referenceBytes: tightAlphaNotched, view: 'top' });
  assert.equal(r3.reference.foregroundPixels, 9600);
  assert.ok(r3.metrics.silhouetteIoU > 0.955 && r3.metrics.silhouetteIoU < 0.965, `IoU=${r3.metrics.silhouetteIoU}`);
  assert.equal(r3.segmentation.mode, 'alpha');
  assert.equal(r3.segmentation.background.perimeterMajorityOpaque, true);
  assert.equal(r3.reference.preAlignmentMask.width, 100);
  assert.equal(r3.reference.preAlignmentMask.height, 100);
  assert.equal(r3.reference.preAlignmentMask.foregroundPixels, 9600);
  const decodedR3Mask = decodePreAlignmentMask(r3.reference.preAlignmentMask);
  assert.equal(decodedR3Mask[0], 1);
  assert.equal(decodedR3Mask[99], 0); // inside top-right corner notch
  assert.equal(decodedR3Mask[19 * 100 + 80], 0);
  assert.equal(decodedR3Mask[20 * 100 + 80], 1);

  // 4. Padded alpha notched -> 9,600px foreground, ~0.96 IoU
  const r4 = await comparePictureAgainstModel(boxDoc, boxEv.bodies, { referenceBytes: paddedAlphaNotched, view: 'top' });
  assert.equal(r4.reference.foregroundPixels, 9600);
  assert.ok(r4.metrics.silhouetteIoU > 0.955 && r4.metrics.silhouetteIoU < 0.965);
  assert.equal(r4.segmentation.mode, 'alpha');
  assert.equal(r4.segmentation.background.perimeterMajorityOpaque, false);

  // 5. Full square + white border (positive control) -> 10,000px foreground, IoU 1.0
  const r5 = await comparePictureAgainstModel(boxDoc, boxEv.bodies, { referenceBytes: fullSquareWhiteBorder, view: 'top' });
  assert.equal(r5.reference.foregroundPixels, 10000);
  assert.equal(r5.metrics.silhouetteIoU, 1);

  // 6. Explicit overrides: backgroundColor & binary mask on tight opaque notched, and explicit alpha
  const rBgOverride = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
    referenceBytes: tightOpaqueNotched,
    view: 'top',
    segmentationMode: 'color',
    backgroundColor: [255, 255, 255],
  });
  assert.equal(rBgOverride.reference.foregroundPixels, 9600);
  assert.ok(rBgOverride.metrics.silhouetteIoU > 0.955 && rBgOverride.metrics.silhouetteIoU < 0.965);
  assert.equal(rBgOverride.segmentation.overrideApplied, true);
  assert.equal(rBgOverride.segmentation.method, 'explicit-background-color');

  const rMaskOverride = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
    referenceBytes: tightOpaqueNotched,
    view: 'top',
    mask: r3.reference.preAlignmentMask,
  });
  assert.equal(rMaskOverride.reference.foregroundPixels, 9600);
  assert.equal(rMaskOverride.segmentation.mode, 'mask');
  assert.equal(rMaskOverride.segmentation.method, 'supplied-binary-mask');
  assert.equal(rMaskOverride.reference.preAlignmentMask.sha256, r3.reference.preAlignmentMask.sha256);

  // Explicit alpha on opaque image refuses rather than matching 100% solid square
  await assert.rejects(
    () => comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: tightOpaqueNotched,
      view: 'top',
      segmentationMode: 'alpha',
    }),
    err => err instanceof CliRefusalError && err.refusal.code === 'AMBIGUOUS_SILHOUETTE',
  );

  // Invalid mask dimensions refuse cleanly
  await assert.rejects(
    () => comparePictureAgainstModel(boxDoc, boxEv.bodies, {
      referenceBytes: tightOpaqueNotched,
      view: 'top',
      mask: { width: 10, height: 10, data: new Array(100).fill(1) },
    }),
    err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_MASK',
  );

  // padding: 0 on rendered model view works cleanly in pixel mode against tight alpha notched
  const rTightPixel = await comparePictureAgainstModel(boxDoc, boxEv.bodies, {
    referenceBytes: tightAlphaNotched,
    view: 'top',
    size: 100,
    padding: 0,
    alignMode: 'pixel',
  });
  assert.equal(rTightPixel.reference.foregroundPixels, 9600);
  assert.equal(rTightPixel.metrics.silhouetteIoU, 0.96);
});

// -----------------------------------------------------------------------------
// Issue #6220: Evidence Gate G3 — ROI Crop Material Parity & HF Aliasing
// -----------------------------------------------------------------------------

test('#6220: compareImageCrops detects RT/PT luminance drift, HF aliasing risk, excludes studio white background, writes contact sheet, and wires MCP image.compare_crops + CLI compare-crops', async () => {
  const W = 80;
  const H = 80;
  // Build PT image: studio white background outside [10..70, 10..70], smooth mid-gray (120) inside
  const ptPng = encodeRgbaPng(W, H, (x, y) => {
    if (x < 10 || x >= 70 || y < 10 || y >= 70) return [255, 255, 255, 255];
    // Gentle linear gradient so ptHfVar is small and positive
    const v = 115 + Math.round(((x - 10) / 60) * 10);
    return [v, v, v, 255];
  });

  // Matching RT image (within 2 luma units and same smoothness)
  const rtMatchPng = encodeRgbaPng(W, H, (x, y) => {
    if (x < 10 || x >= 70 || y < 10 || y >= 70) return [255, 255, 255, 255];
    const v = 117 + Math.round(((x - 10) / 60) * 10);
    return [v, v, v, 255];
  });

  // Drifted + aliased RT image:
  // Top-half ROI [12..68, 12..36]: +35 brightness drift (dark/light mismatch)
  // Bottom-half ROI [12..68, 44..68]: checkerboard high-frequency speckle around luma 120
  const rtBadPng = encodeRgbaPng(W, H, (x, y) => {
    if (x < 10 || x >= 70 || y < 10 || y >= 70) return [255, 255, 255, 255];
    if (y < 40) {
      const v = 155 + Math.round(((x - 10) / 60) * 10);
      return [v, v, v, 255];
    }
    const v = (x + y) % 2 === 0 ? 150 : 90;
    return [v, v, v, 255];
  });

  const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-compare-crops-6220-')));
  try {
    const sheetPath = join(tmpDir, 'sheet.png');
    // 1. Clean matching RT vs PT with normalized ROI & studio white background exclusion
    const passRep = await compareImageCrops({
      rtBytes: rtMatchPng,
      ptBytes: ptPng,
      refBytes: ptPng,
      rois: [{ name: 'body_center', x: 0.05, y: 0.05, w: 0.9, h: 0.9 }],
      excludeBackground: true,
      contactSheetOut: sheetPath,
    });
    assert.equal(passRep.schema, COMPARE_CROPS_SCHEMA);
    assert.equal(passRep.passed, true);
    assert.equal(passRep.gateG3.passed, true);
    assert.equal(passRep.rois.length, 1);
    assert.deepEqual(passRep.rois[0].flags, []);
    assert.ok(passRep.rois[0].rtPtLumaDiff !== null && passRep.rois[0].rtPtLumaDiff <= 3.0, `expected <=3 luma diff, got ${passRep.rois[0].rtPtLumaDiff}`);
    assert.ok(passRep.rois[0].rtPtHfRatio !== null && passRep.rois[0].rtPtHfRatio <= 1.35, `expected <=1.35 HF ratio, got ${passRep.rois[0].rtPtHfRatio}`);
    assert.ok(passRep.rois[0].refLuma !== null && passRep.rois[0].ptLuma !== null && Math.abs(passRep.rois[0].refLuma - passRep.rois[0].ptLuma) < 1e-6);
    // White border was excluded so foregroundPixels < full ROI area (72*72=5184, inner is 60*60=3600)
    assert.equal(passRep.rois[0].foregroundPixelsRt, 3600);
    assert.equal(passRep.contactSheetOut, sheetPath);
    assert.ok(passRep.contactSheetSha256 && passRep.contactSheetSha256.length === 64);
    assert.equal(detectImageFormat(readFileSync(sheetPath)), 'png');

    // 2. Failing RT vs PT: top ROI fails luma drift, bottom ROI fails HF aliasing risk
    const failRep = await compareImageCrops({
      rtBytes: rtBadPng,
      ptBytes: ptPng,
      coordinateMode: 'pixel',
      rois: [
        { name: 'top_luma_drift', x: 12, y: 12, w: 56, h: 24 },
        { name: 'bottom_hf_speckle', x: 12, y: 44, w: 56, h: 24 },
      ],
    });
    assert.equal(failRep.passed, false);
    assert.equal(failRep.gateG3.passed, false);
    assert.equal(failRep.gateG3.failCount, 2);
    assert.ok(failRep.rois[0].flags.includes('rt_pt_luma_drift'), `expected luma drift flag, got ${JSON.stringify(failRep.rois[0])}`);
    assert.ok(failRep.rois[0].rtPtLumaDiff !== null && failRep.rois[0].rtPtLumaDiff > 30);
    assert.ok(failRep.rois[1].flags.includes('rt_hf_aliasing_risk'), `expected HF aliasing flag, got ${JSON.stringify(failRep.rois[1])}`);
    assert.ok(failRep.rois[1].rtPtHfRatio !== null && failRep.rois[1].rtPtHfRatio > 1.35);

    // 2b. R2 regression (CE3e): all-white ROI with excludeBackground=true must NOT fall back to background pixels
    const allWhitePng = encodeRgbaPng(50, 50, () => [255, 255, 255, 255]);
    const emptyFgRep = await compareImageCrops({
      rtBytes: allWhitePng,
      ptBytes: allWhitePng,
      excludeBackground: true,
      coordinateMode: 'pixel',
      rois: [{ name: 'blank_bg', x: 0, y: 0, w: 50, h: 50 }],
    });
    assert.equal(emptyFgRep.passed, false);
    assert.equal(emptyFgRep.gateG3.passed, false);
    assert.equal(emptyFgRep.rois[0].foregroundPixelsRt, 0);
    assert.equal(emptyFgRep.rois[0].foregroundPixelsPt, 0);
    assert.equal(emptyFgRep.rois[0].rtLuma, null);
    assert.equal(emptyFgRep.rois[0].ptLuma, null);
    assert.equal(emptyFgRep.rois[0].rtPtLumaDiff, null);
    assert.ok(emptyFgRep.rois[0].flags.includes('empty_foreground'));

    // 2c. R2 regression (CE3f/CE3g): strict validation of contactSheetTilePx and backgroundWhiteThreshold
    for (const badTile of [Number.NaN, 0, -16, 31, 64.5, 4096, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        () => compareImageCrops({
          rtBytes: rtMatchPng,
          ptBytes: ptPng,
          rois: [{ name: 'tile_check', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          contactSheetOut: sheetPath,
          contactSheetTilePx: badTile,
        }),
        err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_PARAMS',
        `expected INVALID_PARAMS for contactSheetTilePx=${String(badTile)}`,
      );
    }
    for (const badBg of [-10, -0.1, 255.5, 999, Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        () => compareImageCrops({
          rtBytes: rtMatchPng,
          ptBytes: ptPng,
          rois: [{ name: 'bg_check', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          excludeBackground: true,
          backgroundWhiteThreshold: badBg,
        }),
        err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_PARAMS',
        `expected INVALID_PARAMS for backgroundWhiteThreshold=${String(badBg)}`,
      );
    }

    // 3. Adversarial ROI validation refusals
    await assert.rejects(
      () => compareImageCrops({ rtBytes: rtMatchPng, ptBytes: ptPng, rois: [{ name: '__proto__', x: 0, y: 0, w: 10, h: 10 }] }),
      err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_CROP_ROI',
    );
    await assert.rejects(
      () => compareImageCrops({ rtBytes: rtMatchPng, ptBytes: ptPng, coordinateMode: 'pixel', rois: [{ name: 'oob', x: 70, y: 70, w: 20, h: 20 }] }),
      err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_CROP_ROI',
    );
    await assert.rejects(
      () => compareImageCrops({ rtBytes: rtMatchPng, ptBytes: ptPng, rois: [{ name: 'dup', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { name: 'dup', x: 0.3, y: 0.3, w: 0.2, h: 0.2 }] }),
      err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_CROP_ROI',
    );

    // 4. MCP `image` action `compare_crops` + path traversal guard + CLI `compare-crops`
    const rtFile = join(tmpDir, 'rt.png');
    const ptFile = join(tmpDir, 'pt.png');
    const outJson = join(tmpDir, 'crops.json');
    writeFileSync(rtFile, rtBadPng);
    writeFileSync(ptFile, ptPng);

    const mcp = await createMcpDispatcher({
      workspaceDir: tmpDir,
      allowedDirs: [tmpDir],
      toolExposure: 'full',
      loadEnvPlugins: false,
      paramCheck: 'off',
    });
    try {
      const mcpRes = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'image',
          arguments: {
            action: 'compare_crops',
            rtPath: rtFile,
            ptPath: ptFile,
            coordinateMode: 'pixel',
            rois: [{ name: 'speckle', x: 12, y: 44, w: 56, h: 24 }],
          },
        },
      });
      const sc = (mcpRes?.result as { isError: boolean; structuredContent: Record<string, unknown> }).structuredContent;
      assert.equal((mcpRes?.result as { isError: boolean }).isError, false);
      assert.equal(sc.passed, false);
      assert.equal((sc.gateG3 as { passed: boolean }).passed, false);

      // Path traversal blocked
      const escRes = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'image',
          arguments: {
            action: 'compare_crops',
            rtPath: '../outside-escape.png',
            ptPath: ptFile,
            rois: [{ name: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          },
        },
      });
      assert.equal((escRes?.result as { isError: boolean }).isError, true);

      // Non-numeric maxLumaDiff & out-of-range contactSheetTilePx/backgroundWhiteThreshold refused even with paramCheck='off'
      const badNumRes = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'image',
          arguments: {
            action: 'compare_crops',
            rtPath: rtFile,
            ptPath: ptFile,
            maxLumaDiff: 'evil',
            rois: [{ name: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          },
        },
      });
      assert.equal((badNumRes?.result as { isError: boolean }).isError, true);

      const badTileMcp = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'image',
          arguments: {
            action: 'compare_crops',
            rtPath: rtFile,
            ptPath: ptFile,
            contactSheetTilePx: 0,
            rois: [{ name: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          },
        },
      });
      assert.equal((badTileMcp?.result as { isError: boolean }).isError, true);

      const badBgMcp = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'image',
          arguments: {
            action: 'compare_crops',
            rtPath: rtFile,
            ptPath: ptFile,
            backgroundWhiteThreshold: 999,
            rois: [{ name: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
          },
        },
      });
      assert.equal((badBgMcp?.result as { isError: boolean }).isError, true);
    } finally {
      mcp.dispose();
    }

    // CLI compare-crops returns exit code 1 when Gate G3 fails and writes deterministic JSON report
    const cliCode = await runCli([
      'compare-crops',
      '--rt', rtFile,
      '--pt', ptFile,
      '--coord-mode', 'pixel',
      '--rois', JSON.stringify([{ name: 'speckle', x: 12, y: 44, w: 56, h: 24 }]),
      '--out', outJson,
    ]);
    assert.equal(cliCode, 1);
    const cliParsed = JSON.parse(readFileSync(outJson, 'utf8')) as { gateG3: { passed: boolean }; rois: Array<{ flags: string[] }> };
    assert.equal(cliParsed.gateG3.passed, false);
    assert.ok(cliParsed.rois[0].flags.includes('rt_hf_aliasing_risk'));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
