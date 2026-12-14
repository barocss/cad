import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { decodeJpeg, decodePng, decodeReferenceImage } from '../src/imageCodec.ts';
import { CliRefusalError } from '../src/refusal.ts';

function assertImageDecodeRefusal(fn: () => unknown, label: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof CliRefusalError, `${label}: expected CliRefusalError, got ${String(caught)}`);
  assert.equal(caught.refusal.code, 'IMAGE_DECODE_FAILED', `${label}: expected IMAGE_DECODE_FAILED, got ${caught.refusal.code}`);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  // CRC32 not checked by decoder, left as 0
  return out;
}

function buildPng(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: number,
  rawScanlines: Uint8Array,
  extraChunks: readonly Uint8Array[] = [],
): Uint8Array {
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const iv = new DataView(ihdrData.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdrData[8] = bitDepth;
  ihdrData[9] = colorType;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = interlace;

  const chunks: Uint8Array[] = [
    sig,
    pngChunk('IHDR', ihdrData),
    ...extraChunks,
    pngChunk('IDAT', deflateSync(rawScanlines)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function jpegSeg(marker: number, payload: readonly number[] | Uint8Array): Uint8Array {
  const len = payload.length + 2;
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (len >> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(payload, 4);
  return out;
}

/** Minimal valid 8x8 grayscale baseline JPEG (1 component, DC value = 0 -> gray 128). */
function buildMinimalGrayBaselineJpeg(dcSymbol = 0, entropyBytes: readonly number[] = [0x00]): Uint8Array {
  const soi = Uint8Array.from([0xff, 0xd8]);
  const dqt = jpegSeg(0xdb, [0x00, ...Array.from({ length: 64 }, () => 1)]);
  const sof0 = jpegSeg(0xc0, [
    8, // precision
    0, 8, // height = 8
    0, 8, // width = 8
    1, // nComp = 1
    1, 0x11, 0, // id=1, h=1, v=1, tq=0
  ]);
  // DC table 0: 1 code of length 1 (bit '0') -> dcSymbol
  const dhtDc = jpegSeg(0xc4, [
    0x00,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    dcSymbol,
  ]);
  // AC table 0: 1 code of length 1 (bit '0') -> 0x00 (EOB)
  const dhtAc = jpegSeg(0xc4, [
    0x10,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x00,
  ]);
  const sos = jpegSeg(0xda, [
    1, // nScanComp = 1
    1, 0x00, // cid=1, td=0, ta=0
    0, 63, 0x00, // ss=0, se=63, ah=0, al=0
  ]);
  const eoi = Uint8Array.from([0xff, 0xd9]);
  return concatBytes(soi, dqt, sof0, dhtDc, dhtAc, sos, Uint8Array.from(entropyBytes), eoi);
}

test('#3906 (1): truncated or malformed JPEG DQT/DHT/DRI/SOF/SOS markers & receiveExtend > 16 refuse with CliRefusalError (never RangeError)', () => {
  // Exact issue #3906 PoCs:
  // 1a. Truncated 16-bit DQT
  assertImageDecodeRefusal(
    () => decodeJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x10, 0x00])),
    'truncated 16-bit DQT',
  );
  // 1b. Invalid DQT precision (> 1) & truncated 8-bit DQT
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xdb, [0x20, ...new Uint8Array(64)]))),
    'invalid DQT precision=2',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xdb, [0x00, ...new Uint8Array(20)]))),
    'truncated 8-bit DQT',
  );
  // 1c. Exact issue #3906 PoC: truncated DRI (segLen = 2) & oversized DRI (segLen = 6)
  assertImageDecodeRefusal(
    () => decodeJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xdd, 0x00, 0x02])),
    'truncated DRI segLen=2',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xdd, 0x00, 0x06, 0x00, 0x01, 0x00, 0x00])),
    'oversized DRI segLen=6',
  );
  // 1d. Exact issue #3906 PoC: truncated SOF header & truncated SOF component descriptors
  assertImageDecodeRefusal(
    () => decodeJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x03, 0x08])),
    'truncated SOF header',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xc0, [8, 0, 8, 0, 8, 3, 1, 0x11, 0]))),
    'truncated SOF component descriptors',
  );
  // 1e. Truncated DHT lengths, oversized total > 256, truncated DHT values, and over-subscribed Huffman tree
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xc4, [0x00, 1, 0, 0]))),
    'truncated DHT 16-byte counts',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xc4, [0x00, ...Array.from({ length: 16 }, () => 20)]))),
    'DHT total > 256',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xc4, [0x00, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]))),
    'truncated DHT symbol payload',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(Uint8Array.from([0xff, 0xd8]), jpegSeg(0xc4, [0x00, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]))),
    'over-subscribed Huffman tree (3 codes of length 1)',
  );
  // 1f. Truncated / invalid SOS (nScanComp=0, truncated body, ss > se, se > 63)
  const validPrefix = concatBytes(
    Uint8Array.from([0xff, 0xd8]),
    jpegSeg(0xdb, [0x00, ...Array.from({ length: 64 }, () => 1)]),
    jpegSeg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]),
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(validPrefix, jpegSeg(0xda, [0]))),
    'SOS nScanComp=0',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(validPrefix, jpegSeg(0xda, [1, 1, 0x00]))),
    'SOS truncated spectral/approx bytes',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(validPrefix, jpegSeg(0xda, [1, 1, 0x00, 10, 5, 0x00]))),
    'SOS ss > se',
  );
  assertImageDecodeRefusal(
    () => decodeJpeg(concatBytes(validPrefix, jpegSeg(0xda, [1, 1, 0x00, 0, 64, 0x00]))),
    'SOS se > 63',
  );
  // 1g. Malicious Huffman DC symbol > 16 triggering receiveExtend guard
  assertImageDecodeRefusal(
    () => decodeJpeg(buildMinimalGrayBaselineJpeg(20, [0x00, 0x00, 0x00, 0x00])),
    'receiveExtend length=20 > 16',
  );
});

test('#3906 (2): PNG inflateSync enforces exact maxOutputLength budget (blocks zlib bombs on both non-interlaced and Adam7)', () => {
  // 1x1 RGBA PNG expects exactly 1 * (1 + 4) = 5 inflated bytes; feed a 1 MiB zero zlib bomb (~1 KiB compressed)
  const bombPayload = new Uint8Array(1024 * 1024);
  const bombNonInterlaced = buildPng(1, 1, 8, 6, 0, bombPayload);
  assertImageDecodeRefusal(() => decodePng(bombNonInterlaced), 'non-interlaced PNG zlib bomb');

  // 5x5 RGBA Adam7 PNG: expected bytes across 7 passes =
  // pass0(1x1): 5, pass1(1x1): 5, pass2(2x1): 9, pass3(1x2): 10, pass4(3x1): 13, pass5(2x3): 27, pass6(5x2): 42 -> total 111 bytes
  const bombAdam7 = buildPng(5, 5, 8, 6, 1, new Uint8Array(256));
  assertImageDecodeRefusal(() => decodePng(bombAdam7), 'Adam7 interlaced PNG over-limit IDAT');
});

test('#3906 (3): PNG strictly enforces spec-allowed (colorType, bitDepth) pairs', () => {
  const plte = pngChunk('PLTE', Uint8Array.from([255, 0, 0, 0, 255, 0]));
  const invalidPairs: readonly (readonly [number, number])[] = [
    [3, 16], // indexed + 16-bit (formerly caused negative bit shift & buffer corruption!)
    [2, 1], [2, 2], [2, 4], // truecolor < 8-bit
    [4, 1], [4, 2], [4, 4], // grayscale+alpha < 8-bit
    [6, 1], [6, 2], [6, 4], // rgba < 8-bit
    [0, 3], [6, 32], // bogus bit depths
    [1, 8], [5, 8], // bogus color types
  ];
  for (const [colorType, bitDepth] of invalidPairs) {
    const png = buildPng(2, 2, bitDepth, colorType, 0, new Uint8Array(64), colorType === 3 ? [plte] : []);
    assertImageDecodeRefusal(() => decodePng(png), `invalid PNG (colorType=${colorType}, bitDepth=${bitDepth})`);
  }
});

test('#3906 (4): valid non-interlaced PNGs, Adam7 interlaced PNG, and baseline JPEG decode cleanly', () => {
  // 4a. Valid 4-bit indexed PNG (colorType=3, bitDepth=4)
  const plte = pngChunk('PLTE', Uint8Array.from([10, 20, 30, 200, 100, 50]));
  // 2x1 row: filter=0, byte=(idx0=0 << 4) | (idx1=1) = 0x01
  const idx4Png = buildPng(2, 1, 4, 3, 0, Uint8Array.from([0, 0x01]), [plte]);
  const decIdx4 = decodeReferenceImage(idx4Png);
  assert.equal(decIdx4.format, 'png');
  assert.deepEqual(Array.from(decIdx4.data), [10, 20, 30, 255, 200, 100, 50, 255]);

  // 4b. Valid 5x5 RGBA Adam7 interlaced PNG (exact 111 inflated bytes across all 7 passes)
  const passes = [
    { x0: 0, y0: 0, dx: 8, dy: 8 },
    { x0: 4, y0: 0, dx: 8, dy: 8 },
    { x0: 0, y0: 4, dx: 4, dy: 8 },
    { x0: 2, y0: 0, dx: 4, dy: 4 },
    { x0: 0, y0: 2, dx: 2, dy: 4 },
    { x0: 1, y0: 0, dx: 2, dy: 2 },
    { x0: 0, y0: 1, dx: 1, dy: 2 },
  ] as const;
  const passChunks: Uint8Array[] = [];
  for (const pass of passes) {
    const pw = Math.ceil(Math.max(0, 5 - pass.x0) / pass.dx);
    const ph = Math.ceil(Math.max(0, 5 - pass.y0) / pass.dy);
    if (pw <= 0 || ph <= 0) continue;
    const buf = new Uint8Array(ph * (1 + pw * 4));
    for (let py = 0; py < ph; py++) {
      const rowOff = py * (1 + pw * 4);
      buf[rowOff] = 0; // filter None
      const y = pass.y0 + py * pass.dy;
      for (let px = 0; px < pw; px++) {
        const x = pass.x0 + px * pass.dx;
        const pOff = rowOff + 1 + px * 4;
        buf[pOff] = x * 40;
        buf[pOff + 1] = y * 50;
        buf[pOff + 2] = 123;
        buf[pOff + 3] = 255;
      }
    }
    passChunks.push(buf);
  }
  const adam7Raw = concatBytes(...passChunks);
  assert.equal(adam7Raw.length, 111);
  const adam7Png = buildPng(5, 5, 8, 6, 1, adam7Raw);
  const decAdam7 = decodePng(adam7Png);
  assert.equal(decAdam7.width, 5);
  assert.equal(decAdam7.height, 5);
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const idx = (y * 5 + x) * 4;
      assert.deepEqual(Array.from(decAdam7.data.slice(idx, idx + 4)), [x * 40, y * 50, 123, 255]);
    }
  }

  // 4c. Valid minimal 8x8 grayscale baseline JPEG (dcSymbol=0 -> DC=0 -> uniform mid-gray 128)
  const validJpg = buildMinimalGrayBaselineJpeg(0, [0x00]);
  const decJpg = decodeReferenceImage(validJpg);
  assert.equal(decJpg.format, 'jpeg');
  assert.equal(decJpg.width, 8);
  assert.equal(decJpg.height, 8);
  assert.equal(decJpg.data[0], 128);
  assert.equal(decJpg.data[3], 255);
});
