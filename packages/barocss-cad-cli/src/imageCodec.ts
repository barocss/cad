import { inflateSync } from 'node:zlib';
import { CliRefusalError } from './refusal.ts';

export interface DecodedRgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  format: 'png' | 'jpeg';
}

const MAX_PIXELS = 36_000_000;

function decodeFail(message: string): never {
  throw new CliRefusalError({ code: 'IMAGE_DECODE_FAILED', message });
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;

export function detectImageFormat(bytes: Uint8Array): 'png' | 'jpeg' | null {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  return null;
}

/** Decodes PNG or JPEG bytes into RGBA (`Uint8ClampedArray`) pixels cleanly in pure TypeScript. */
export function decodeReferenceImage(bytes: Uint8Array): DecodedRgbaImage {
  const fmt = detectImageFormat(bytes);
  if (fmt === 'png') return decodePng(bytes);
  if (fmt === 'jpeg') return decodeJpeg(bytes);
  decodeFail('Unsupported or corrupted image bytes: expected a valid PNG or JPEG header.');
}

// -----------------------------------------------------------------------------
// PNG Decoder (color types 0/2/3/4/6, bit depths 1/2/4/8/16, Adam7 interlace)
// -----------------------------------------------------------------------------

const ADAM7_PASSES = [
  { x0: 0, y0: 0, dx: 8, dy: 8 },
  { x0: 4, y0: 0, dx: 8, dy: 8 },
  { x0: 0, y0: 4, dx: 4, dy: 8 },
  { x0: 2, y0: 0, dx: 4, dy: 4 },
  { x0: 0, y0: 2, dx: 2, dy: 4 },
  { x0: 1, y0: 0, dx: 2, dy: 2 },
  { x0: 0, y0: 1, dx: 1, dy: 2 },
] as const;

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterPngPass(
  raw: Uint8Array,
  offset: number,
  passW: number,
  passH: number,
  bppBits: number,
): { scanlines: Uint8Array; nextOffset: number } {
  const rowBytes = Math.ceil((passW * bppBits) / 8);
  const filterBpp = Math.max(1, Math.ceil(bppBits / 8));
  const out = new Uint8Array(passH * rowBytes);
  let pos = offset;
  for (let y = 0; y < passH; y++) {
    if (pos + 1 + rowBytes > raw.length) decodeFail('PNG image stream is truncated during scanline unfiltering.');
    const filter = raw[pos++];
    const rowOff = y * rowBytes;
    const prevOff = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const fByte = raw[pos++];
      const a = x >= filterBpp ? out[rowOff + x - filterBpp] : 0;
      const b = y > 0 ? out[prevOff + x] : 0;
      const c = y > 0 && x >= filterBpp ? out[prevOff + x - filterBpp] : 0;
      let recon: number;
      if (filter === 0) recon = fByte;
      else if (filter === 1) recon = (fByte + a) & 0xff;
      else if (filter === 2) recon = (fByte + b) & 0xff;
      else if (filter === 3) recon = (fByte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (fByte + paethPredictor(a, b, c)) & 0xff;
      else decodeFail(`Unsupported PNG scanline filter type ${filter}.`);
      out[rowOff + x] = recon;
    }
  }
  return { scanlines: out, nextOffset: pos };
}

function sampleFromRow(row: Uint8Array, rowOffset: number, col: number, bitDepth: number, channels: number, ch: number): number {
  const idx = col * channels + ch;
  if (bitDepth === 8) return row[rowOffset + idx];
  if (bitDepth === 16) return row[rowOffset + idx * 2];
  const samplesPerByte = 8 / bitDepth;
  const byteIdx = Math.floor(idx / samplesPerByte);
  const sub = idx % samplesPerByte;
  const shift = 8 - bitDepth * (sub + 1);
  const mask = (1 << bitDepth) - 1;
  const val = (row[rowOffset + byteIdx] >> shift) & mask;
  return bitDepth === 1 ? val * 255 : Math.round((val * 255) / mask);
}

const PNG_VALID_BIT_DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

function computeExpectedPngInflatedBytes(width: number, height: number, bppBits: number, interlace: number): number {
  if (interlace === 0) {
    return height * (1 + Math.ceil((width * bppBits) / 8));
  }
  let total = 0;
  for (const pass of ADAM7_PASSES) {
    const pw = Math.ceil(Math.max(0, width - pass.x0) / pass.dx);
    const ph = Math.ceil(Math.max(0, height - pass.y0) / pass.dy);
    if (pw <= 0 || ph <= 0) continue;
    total += ph * (1 + Math.ceil((pw * bppBits) / 8));
  }
  return total;
}

export function decodePng(bytes: Uint8Array): DecodedRgbaImage {
  if (detectImageFormat(bytes) !== 'png') decodeFail('Invalid PNG signature.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let hasIhdr = false;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idats: Uint8Array[] = [];

  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    pos += 8;
    if (pos + len + 4 > bytes.length) decodeFail(`PNG chunk "${type}" is truncated.`);
    const chunk = bytes.subarray(pos, pos + len);
    pos += len + 4; // skip payload + CRC32

    if (type === 'IHDR') {
      if (len !== 13) decodeFail('Invalid PNG IHDR chunk length.');
      const cv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      width = cv.getUint32(0, false);
      height = cv.getUint32(4, false);
      bitDepth = chunk[8];
      colorType = chunk[9];
      if (chunk[10] !== 0 || chunk[11] !== 0) decodeFail('Unsupported PNG compression or filter method.');
      interlace = chunk[12];
      if (interlace !== 0 && interlace !== 1) decodeFail(`Unsupported PNG interlace method ${interlace}.`);
      hasIhdr = true;
    } else if (type === 'PLTE') {
      palette = chunk;
    } else if (type === 'tRNS') {
      trns = chunk;
    } else if (type === 'IDAT') {
      idats.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!hasIhdr || width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
    decodeFail(`Invalid or oversized PNG dimensions (${width}x${height}).`);
  }
  if (!idats.length) decodeFail('PNG file has no IDAT image data.');

  const channelsMap: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsMap[colorType];
  const allowedDepths = PNG_VALID_BIT_DEPTHS[colorType];
  if (!channels || !allowedDepths) decodeFail(`Unsupported PNG color type ${colorType}.`);
  if (!allowedDepths.includes(bitDepth)) {
    decodeFail(`Unsupported PNG bit depth ${bitDepth} for color type ${colorType}.`);
  }
  if (colorType === 3 && (!palette || palette.length < 3)) {
    decodeFail('Indexed PNG is missing a valid PLTE palette chunk.');
  }

  const bppBits = channels * bitDepth;
  const expectedInflatedBytes = computeExpectedPngInflatedBytes(width, height, bppBits, interlace);
  if (!Number.isSafeInteger(expectedInflatedBytes) || expectedInflatedBytes <= 0) {
    decodeFail(`Invalid PNG scanline byte budget (${expectedInflatedBytes}).`);
  }

  let raw: Uint8Array;
  try {
    raw = new Uint8Array(inflateSync(Buffer.concat(idats), { maxOutputLength: expectedInflatedBytes }));
  } catch (error) {
    decodeFail(`PNG zlib decompression failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const writePixel = (x: number, y: number, row: Uint8Array, rowOffset: number, col: number) => {
    const outIdx = (y * width + x) * 4;
    if (colorType === 3) {
      const idx = bitDepth === 8
        ? row[rowOffset + col]
        : (() => {
            const perByte = 8 / bitDepth;
            const b = row[rowOffset + Math.floor(col / perByte)];
            const shift = 8 - bitDepth * ((col % perByte) + 1);
            return (b >> shift) & ((1 << bitDepth) - 1);
          })();
      const pOff = idx * 3;
      rgba[outIdx] = pOff + 2 < palette!.length ? palette![pOff] : 0;
      rgba[outIdx + 1] = pOff + 2 < palette!.length ? palette![pOff + 1] : 0;
      rgba[outIdx + 2] = pOff + 2 < palette!.length ? palette![pOff + 2] : 0;
      rgba[outIdx + 3] = trns && idx < trns.length ? trns[idx] : 255;
      return;
    }
    if (colorType === 0 || colorType === 4) {
      const g = sampleFromRow(row, rowOffset, col, bitDepth, channels, 0);
      const a = colorType === 4
        ? sampleFromRow(row, rowOffset, col, bitDepth, channels, 1)
        : (trns && trns.length >= 2 && g === trns[1] ? 0 : 255);
      rgba[outIdx] = g;
      rgba[outIdx + 1] = g;
      rgba[outIdx + 2] = g;
      rgba[outIdx + 3] = a;
      return;
    }
    const r = sampleFromRow(row, rowOffset, col, bitDepth, channels, 0);
    const g = sampleFromRow(row, rowOffset, col, bitDepth, channels, 1);
    const b = sampleFromRow(row, rowOffset, col, bitDepth, channels, 2);
    const a = colorType === 6
      ? sampleFromRow(row, rowOffset, col, bitDepth, channels, 3)
      : (trns && trns.length >= 6 && r === trns[1] && g === trns[3] && b === trns[5] ? 0 : 255);
    rgba[outIdx] = r;
    rgba[outIdx + 1] = g;
    rgba[outIdx + 2] = b;
    rgba[outIdx + 3] = a;
  };

  if (interlace === 0) {
    const { scanlines } = unfilterPngPass(raw, 0, width, height, bppBits);
    const rowBytes = Math.ceil((width * bppBits) / 8);
    for (let y = 0; y < height; y++) {
      const rowOff = y * rowBytes;
      for (let x = 0; x < width; x++) writePixel(x, y, scanlines, rowOff, x);
    }
  } else {
    let rawOff = 0;
    for (const pass of ADAM7_PASSES) {
      const pw = Math.ceil(Math.max(0, width - pass.x0) / pass.dx);
      const ph = Math.ceil(Math.max(0, height - pass.y0) / pass.dy);
      if (pw <= 0 || ph <= 0) continue;
      const res = unfilterPngPass(raw, rawOff, pw, ph, bppBits);
      rawOff = res.nextOffset;
      const rowBytes = Math.ceil((pw * bppBits) / 8);
      for (let py = 0; py < ph; py++) {
        const y = pass.y0 + py * pass.dy;
        const rowOff = py * rowBytes;
        for (let px = 0; px < pw; px++) {
          writePixel(pass.x0 + px * pass.dx, y, res.scanlines, rowOff, px);
        }
      }
    }
  }

  return { width, height, data: rgba, format: 'png' };
}

// -----------------------------------------------------------------------------
// Pure TypeScript Baseline & Progressive JPEG Decoder (ITU-T T.81)
// -----------------------------------------------------------------------------

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
] as const;

interface HuffmanTable {
  minCode: Int32Array;
  maxCode: Int32Array;
  valPtr: Int32Array;
  huffVal: Uint8Array;
}

function buildHuffmanTable(bits: Uint8Array, vals: Uint8Array): HuffmanTable {
  const minCode = new Int32Array(17);
  const maxCode = new Int32Array(17).fill(-1);
  const valPtr = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    const count = bits[len];
    if (count > 0) {
      valPtr[len] = k;
      minCode[len] = code;
      k += count;
      code += count;
      if (code > (1 << len)) decodeFail('Invalid JPEG Huffman table: code space exceeded.');
      maxCode[len] = code - 1;
    }
    code <<= 1;
  }
  if (k !== vals.length) decodeFail('Invalid JPEG Huffman table symbol count.');
  return { minCode, maxCode, valPtr, huffVal: vals };
}

interface JpegComponent {
  id: number;
  h: number;
  v: number;
  tq: number;
  blocksPerLine: number;
  blocksPerCol: number;
  blocks: Int16Array;
  pred: number;
}

function receiveExtend(bits: JpegBitReader, length: number): number {
  if (!Number.isInteger(length) || length < 0 || length > 16) {
    decodeFail(`Invalid JPEG Huffman magnitude length ${length}.`);
  }
  if (length === 0) return 0;
  const v = bits.readBits(length);
  const half = 1 << (length - 1);
  return v < half ? v - (2 * half - 1) : v;
}

class JpegBitReader {
  pos: number;
  private bitBuf = 0;
  private bitCount = 0;

  constructor(readonly bytes: Uint8Array, startPos: number) {
    this.pos = startPos;
  }

  alignByte(): void {
    this.bitBuf = 0;
    this.bitCount = 0;
  }

  private nextEntropyByte(): number {
    if (this.pos >= this.bytes.length) decodeFail('JPEG entropy stream ended unexpectedly.');
    const b = this.bytes[this.pos++];
    if (b !== 0xff) return b;
    while (this.pos < this.bytes.length && this.bytes[this.pos] === 0xff) this.pos++;
    if (this.pos >= this.bytes.length) decodeFail('JPEG marker truncated inside entropy stream.');
    const next = this.bytes[this.pos++];
    if (next === 0x00) return 0xff;
    decodeFail(`Unexpected JPEG marker 0xFF${next.toString(16).padStart(2, '0')} inside entropy scan.`);
  }

  readBits(n: number): number {
    if (!Number.isInteger(n) || n < 0 || n > 16) {
      decodeFail(`Invalid JPEG bit read count ${n}.`);
    }
    if (n === 0) return 0;
    while (this.bitCount < n) {
      this.bitBuf = (this.bitBuf << 8) | this.nextEntropyByte();
      this.bitCount += 8;
    }
    this.bitCount -= n;
    const out = (this.bitBuf >> this.bitCount) & ((1 << n) - 1);
    this.bitBuf = this.bitCount > 0 ? (this.bitBuf & ((1 << this.bitCount) - 1)) : 0;
    return out;
  }

  readBit(): number {
    if (this.bitCount === 0) {
      this.bitBuf = this.nextEntropyByte();
      this.bitCount = 8;
    }
    this.bitCount--;
    const out = (this.bitBuf >> this.bitCount) & 1;
    this.bitBuf = this.bitCount > 0 ? (this.bitBuf & ((1 << this.bitCount) - 1)) : 0;
    return out;
  }

  decodeHuffman(table: HuffmanTable): number {
    let code = 0;
    for (let len = 1; len <= 16; len++) {
      code = (code << 1) | this.readBit();
      if (table.maxCode[len] >= 0 && code <= table.maxCode[len]) {
        const idx = table.valPtr[len] + (code - table.minCode[len]);
        if (idx < 0 || idx >= table.huffVal.length) {
          decodeFail('Corrupted Huffman symbol index inside JPEG entropy stream.');
        }
        return table.huffVal[idx];
      }
    }
    decodeFail('Corrupted Huffman code inside JPEG entropy stream.');
  }

  consumeRestart(expectedRstIdx: number): void {
    this.alignByte();
    while (this.pos + 1 < this.bytes.length && this.bytes[this.pos] === 0xff && this.bytes[this.pos + 1] === 0xff) {
      this.pos++;
    }
    if (
      this.pos + 1 < this.bytes.length &&
      this.bytes[this.pos] === 0xff &&
      this.bytes[this.pos + 1] === (0xd0 + (expectedRstIdx & 7))
    ) {
      this.pos += 2;
    }
  }
}

const IDCT_COS = Array.from({ length: 8 }, (_, k) =>
  Array.from({ length: 8 }, (_, n) => Math.cos(((2 * n + 1) * k * Math.PI) / 16) * (k === 0 ? Math.SQRT1_2 : 1) * 0.5),
);

function idct8x8(block: Int16Array, blockOffset: number, qTable: Int32Array, outPixels: Uint8ClampedArray): void {
  const workspace = new Float64Array(64);
  for (let i = 0; i < 64; i++) workspace[i] = block[blockOffset + i] * qTable[i];

  const tmp = new Float64Array(64);
  for (let row = 0; row < 8; row++) {
    const r = row * 8;
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let u = 0; u < 8; u++) sum += workspace[r + u] * IDCT_COS[u][x];
      tmp[r + x] = sum;
    }
  }
  for (let col = 0; col < 8; col++) {
    for (let y = 0; y < 8; y++) {
      let sum = 0;
      for (let v = 0; v < 8; v++) sum += tmp[v * 8 + col] * IDCT_COS[v][y];
      const clamped = Math.round(sum + 128);
      outPixels[y * 8 + col] = clamped < 0 ? 0 : clamped > 255 ? 255 : clamped;
    }
  }
}

export function decodeJpeg(bytes: Uint8Array): DecodedRgbaImage {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) decodeFail('Invalid JPEG SOI header.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2;

  const qTables = new Map<number, Int32Array>();
  const dcTables = new Map<number, HuffmanTable>();
  const acTables = new Map<number, HuffmanTable>();
  let width = 0;
  let height = 0;
  let maxH = 1;
  let maxV = 1;
  let restartInterval = 0;
  let isProgressive = false;
  let hasSos = false;
  let components: JpegComponent[] = [];

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos++;
      continue;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === 0x00) continue;
    if (marker === 0xd9) break; // EOI
    if (marker >= 0xd0 && marker <= 0xd7) continue; // RSTn
    if (pos + 2 > bytes.length) decodeFail('Truncated JPEG marker segment.');
    const segLen = view.getUint16(pos, false);
    if (segLen < 2 || pos + segLen > bytes.length) decodeFail(`Invalid length in JPEG marker 0x${marker.toString(16)}.`);
    const segEnd = pos + segLen;
    let p = pos + 2;

    if (marker === 0xdb) {
      // DQT
      while (p < segEnd) {
        const info = bytes[p++];
        const precision = (info >> 4) & 0x0f;
        const id = info & 0x0f;
        if (precision > 1) decodeFail(`Unsupported JPEG DQT precision ${precision}.`);
        if (id > 3) decodeFail(`Invalid JPEG DQT table id ${id}.`);
        const tableBytes = precision === 0 ? 64 : 128;
        if (p + tableBytes > segEnd) decodeFail('Truncated JPEG DQT quantization table.');
        const tbl = new Int32Array(64);
        for (let i = 0; i < 64; i++) {
          if (precision === 0) {
            tbl[ZIGZAG[i]] = bytes[p++];
          } else {
            tbl[ZIGZAG[i]] = view.getUint16(p, false);
            p += 2;
          }
        }
        qTables.set(id, tbl);
      }
    } else if (marker === 0xc4) {
      // DHT
      while (p < segEnd) {
        const info = bytes[p++];
        const cls = (info >> 4) & 0x0f;
        const id = info & 0x0f;
        if (cls > 1 || id > 3) decodeFail(`Invalid JPEG DHT class/id (${cls}/${id}).`);
        if (p + 16 > segEnd) decodeFail('Truncated JPEG DHT code-length table.');
        const bits = new Uint8Array(17);
        let total = 0;
        for (let i = 1; i <= 16; i++) {
          bits[i] = bytes[p++];
          total += bits[i];
        }
        if (total > 256 || p + total > segEnd) {
          decodeFail('Truncated or oversized JPEG DHT symbol table.');
        }
        const vals = bytes.subarray(p, p + total);
        p += total;
        const table = buildHuffmanTable(bits, vals);
        if (cls === 0) dcTables.set(id, table);
        else acTables.set(id, table);
      }
    } else if (marker === 0xdd) {
      if (segLen !== 4 || p + 2 > segEnd) decodeFail(`Invalid JPEG DRI segment length ${segLen}.`);
      restartInterval = view.getUint16(p, false);
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      isProgressive = marker === 0xc2;
      if (p + 6 > segEnd) decodeFail('Truncated JPEG SOF frame header.');
      const sampleBits = bytes[p++];
      if (sampleBits !== 8) decodeFail(`Unsupported JPEG sample precision ${sampleBits}.`);
      height = view.getUint16(p, false);
      width = view.getUint16(p + 2, false);
      const nComp = bytes[p + 4];
      p += 5;
      if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
        decodeFail(`Invalid or oversized JPEG dimensions (${width}x${height}).`);
      }
      if (nComp !== 1 && nComp !== 3) decodeFail(`Unsupported JPEG component count ${nComp}.`);
      if (p + nComp * 3 > segEnd) decodeFail('Truncated JPEG SOF component descriptors.');
      components = [];
      maxH = 1;
      maxV = 1;
      const seenCompIds = new Set<number>();
      for (let i = 0; i < nComp; i++) {
        const id = bytes[p++];
        const hv = bytes[p++];
        const h = (hv >> 4) & 0x0f;
        const v = hv & 0x0f;
        const tq = bytes[p++];
        if (h < 1 || h > 4 || v < 1 || v > 4) decodeFail('Invalid JPEG sampling factors.');
        if (tq > 3) decodeFail(`Invalid JPEG component quantization table id ${tq}.`);
        if (seenCompIds.has(id)) decodeFail(`Duplicate JPEG component id ${id} in SOF.`);
        seenCompIds.add(id);
        maxH = Math.max(maxH, h);
        maxV = Math.max(maxV, v);
        components.push({ id, h, v, tq, blocksPerLine: 0, blocksPerCol: 0, blocks: new Int16Array(0), pred: 0 });
      }
      const mcuW = maxH * 8;
      const mcuH = maxV * 8;
      const mcuCols = Math.ceil(width / mcuW);
      const mcuRows = Math.ceil(height / mcuH);
      for (const comp of components) {
        comp.blocksPerLine = mcuCols * comp.h;
        comp.blocksPerCol = mcuRows * comp.v;
        comp.blocks = new Int16Array(comp.blocksPerLine * comp.blocksPerCol * 64);
      }
    } else if (marker === 0xda) {
      // SOS
      if (!components.length) decodeFail('JPEG SOS encountered before SOF frame header.');
      if (p + 1 > segEnd) decodeFail('Truncated JPEG SOS header.');
      const nScanComp = bytes[p++];
      if (nScanComp < 1 || nScanComp > components.length) {
        decodeFail(`Invalid JPEG SOS component count ${nScanComp}.`);
      }
      if (p + nScanComp * 2 + 3 > segEnd) decodeFail('Truncated JPEG SOS scan descriptor.');
      const scanComps: { comp: JpegComponent; td: number; ta: number }[] = [];
      const seenScanIds = new Set<number>();
      for (let i = 0; i < nScanComp; i++) {
        const cid = bytes[p++];
        const tdta = bytes[p++];
        const comp = components.find(c => c.id === cid);
        if (!comp) decodeFail(`JPEG SOS references unknown component id ${cid}.`);
        if (seenScanIds.has(cid)) decodeFail(`Duplicate JPEG component id ${cid} in SOS.`);
        seenScanIds.add(cid);
        const td = (tdta >> 4) & 0x0f;
        const ta = tdta & 0x0f;
        if (td > 3 || ta > 3) decodeFail(`Invalid JPEG SOS Huffman table selector (${td}/${ta}).`);
        scanComps.push({ comp, td, ta });
      }
      const ss = bytes[p++];
      const se = bytes[p++];
      const ahal = bytes[p++];
      const ah = (ahal >> 4) & 0x0f;
      const al = ahal & 0x0f;
      if (ss > 63 || se > 63 || ss > se) {
        decodeFail(`Invalid JPEG SOS spectral selection (${ss}..${se}).`);
      }
      if (ah > 13 || al > 13) {
        decodeFail(`Invalid JPEG SOS successive approximation (${ah}/${al}).`);
      }
      if (isProgressive) {
        if (ss === 0 && se !== 0) decodeFail('Invalid JPEG progressive scan mixing DC and AC.');
        if (ss > 0 && nScanComp !== 1) decodeFail('Invalid JPEG progressive AC scan with multiple components.');
      }
      hasSos = true;

      for (const c of components) c.pred = 0;
      const reader = new JpegBitReader(bytes, segEnd);
      let eobRun = 0;
      let mcuCounter = 0;
      let rstIdx = 0;

      const decodeSequentialBlock = (comp: JpegComponent, bOff: number, td: number, ta: number) => {
        const dcTable = dcTables.get(td);
        const acTable = acTables.get(ta);
        if (!dcTable || !acTable) decodeFail('JPEG scan references missing Huffman table.');
        const dcCat = reader.decodeHuffman(dcTable);
        const diff = receiveExtend(reader, dcCat);
        comp.pred += diff;
        comp.blocks[bOff] = comp.pred;
        let k = 1;
        while (k < 64) {
          const rs = reader.decodeHuffman(acTable);
          if (rs === 0x00) break;
          if (rs === 0xf0) {
            k += 16;
            continue;
          }
          const run = rs >> 4;
          const size = rs & 0x0f;
          k += run;
          if (k >= 64) break;
          comp.blocks[bOff + ZIGZAG[k]] = receiveExtend(reader, size);
          k++;
        }
      };

      const decodeProgressiveBlock = (comp: JpegComponent, bOff: number, td: number, ta: number) => {
        if (ss === 0 && se === 0) {
          const dcTable = dcTables.get(td);
          if (!dcTable) decodeFail('JPEG progressive DC scan missing table.');
          if (ah === 0) {
            const cat = reader.decodeHuffman(dcTable);
            comp.pred += receiveExtend(reader, cat);
            comp.blocks[bOff] = comp.pred << al;
          } else {
            comp.blocks[bOff] |= reader.readBit() << al;
          }
          return;
        }
        const acTable = acTables.get(ta);
        if (!acTable) decodeFail('JPEG progressive AC scan missing table.');
        if (ah === 0) {
          if (eobRun > 0) {
            eobRun--;
            return;
          }
          let k = ss;
          while (k <= se) {
            const rs = reader.decodeHuffman(acTable);
            const r = rs >> 4;
            const s = rs & 0x0f;
            if (s === 0) {
              if (r === 15) {
                k += 16;
              } else {
                eobRun = (1 << r) + (r > 0 ? reader.readBits(r) : 0) - 1;
                break;
              }
            } else {
              k += r;
              if (k > se) break;
              comp.blocks[bOff + ZIGZAG[k]] = receiveExtend(reader, s) << al;
              k++;
            }
          }
          return;
        }

        // Progressive AC successive approximation refinement (`Ah > 0`)
        const bitVal = 1 << al;
        let k = ss;
        if (eobRun === 0) {
          while (k <= se) {
            const rs = reader.decodeHuffman(acTable);
            let r = rs >> 4;
            const s = rs & 0x0f;
            let newCoeff = 0;
            if (s === 0) {
              if (r < 15) {
                eobRun = (1 << r) + (r > 0 ? reader.readBits(r) : 0);
                break;
              }
            } else {
              if (s > 1) decodeFail(`Invalid JPEG progressive AC refinement magnitude ${s}.`);
              newCoeff = reader.readBit() === 1 ? bitVal : -bitVal;
            }
            while (k <= se) {
              const zIdx = ZIGZAG[k];
              const existing = comp.blocks[bOff + zIdx];
              if (existing !== 0) {
                if (reader.readBit() === 1) {
                  comp.blocks[bOff + zIdx] += existing >= 0 ? bitVal : -bitVal;
                }
              } else {
                if (r === 0) {
                  if (s !== 0) comp.blocks[bOff + zIdx] = newCoeff;
                  break;
                }
                r--;
              }
              k++;
            }
            k++;
          }
        }
        if (eobRun > 0) {
          while (k <= se) {
            const zIdx = ZIGZAG[k];
            const existing = comp.blocks[bOff + zIdx];
            if (existing !== 0 && reader.readBit() === 1) {
              comp.blocks[bOff + zIdx] += existing >= 0 ? bitVal : -bitVal;
            }
            k++;
          }
          eobRun--;
        }
      };

      const checkRestart = () => {
        if (restartInterval > 0 && mcuCounter > 0 && mcuCounter % restartInterval === 0) {
          reader.consumeRestart(rstIdx++);
          for (const c of components) c.pred = 0;
          eobRun = 0;
        }
        mcuCounter++;
      };

      if (nScanComp === 1) {
        const sc = scanComps[0];
        const comp = sc.comp;
        const rows = Math.ceil(height * (comp.v / maxV) / 8);
        const cols = Math.ceil(width * (comp.h / maxH) / 8);
        for (let by = 0; by < rows; by++) {
          for (let bx = 0; bx < cols; bx++) {
            const bOff = (by * comp.blocksPerLine + bx) * 64;
            checkRestart();
            if (isProgressive) decodeProgressiveBlock(comp, bOff, sc.td, sc.ta);
            else decodeSequentialBlock(comp, bOff, sc.td, sc.ta);
          }
        }
      } else {
        const mcuCols = Math.ceil(width / (maxH * 8));
        const mcuRows = Math.ceil(height / (maxV * 8));
        for (let my = 0; my < mcuRows; my++) {
          for (let mx = 0; mx < mcuCols; mx++) {
            checkRestart();
            for (const sc of scanComps) {
              for (let vy = 0; vy < sc.comp.v; vy++) {
                for (let hx = 0; hx < sc.comp.h; hx++) {
                  const by = my * sc.comp.v + vy;
                  const bx = mx * sc.comp.h + hx;
                  const bOff = (by * sc.comp.blocksPerLine + bx) * 64;
                  if (isProgressive) decodeProgressiveBlock(sc.comp, bOff, sc.td, sc.ta);
                  else decodeSequentialBlock(sc.comp, bOff, sc.td, sc.ta);
                }
              }
            }
          }
        }
      }

      pos = reader.pos;
      continue;
    }
    pos = segEnd;
  }

  if (!width || !height || !components.length || !hasSos) decodeFail('JPEG image contains no valid frame.');

  // Inverse DCT per component into dense plane buffers
  const planes = components.map(comp => {
    const qTable = qTables.get(comp.tq);
    if (!qTable) decodeFail(`JPEG component ${comp.id} references missing DQT table ${comp.tq}.`);
    const pw = comp.blocksPerLine * 8;
    const ph = comp.blocksPerCol * 8;
    const plane = new Uint8ClampedArray(pw * ph);
    const blockPx = new Uint8ClampedArray(64);
    for (let by = 0; by < comp.blocksPerCol; by++) {
      for (let bx = 0; bx < comp.blocksPerLine; bx++) {
        idct8x8(comp.blocks, (by * comp.blocksPerLine + bx) * 64, qTable, blockPx);
        const y0 = by * 8;
        const x0 = bx * 8;
        for (let row = 0; row < 8; row++) {
          plane.set(blockPx.subarray(row * 8, row * 8 + 8), (y0 + row) * pw + x0);
        }
      }
    }
    return { plane, pw, hRatio: comp.h / maxH, vRatio: comp.v / maxV };
  });

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (planes.length === 1) {
    const { plane, pw } = planes[0];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const g = plane[y * pw + x];
        const idx = (y * width + x) * 4;
        rgba[idx] = g;
        rgba[idx + 1] = g;
        rgba[idx + 2] = g;
        rgba[idx + 3] = 255;
      }
    }
  } else {
    const [yp, cbp, crp] = planes;
    for (let y = 0; y < height; y++) {
      const cy = Math.floor(y * cbp.vRatio);
      const ry = Math.floor(y * crp.vRatio);
      for (let x = 0; x < width; x++) {
        const yVal = yp.plane[y * yp.pw + x];
        const cbVal = cbp.plane[cy * cbp.pw + Math.floor(x * cbp.hRatio)];
        const crVal = crp.plane[ry * crp.pw + Math.floor(x * crp.hRatio)];
        const r = Math.round(yVal + 1.402 * (crVal - 128));
        const g = Math.round(yVal - 0.344136 * (cbVal - 128) - 0.714136 * (crVal - 128));
        const b = Math.round(yVal + 1.772 * (cbVal - 128));
        const idx = (y * width + x) * 4;
        rgba[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
        rgba[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
        rgba[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        rgba[idx + 3] = 255;
      }
    }
  }

  return { width, height, data: rgba, format: 'jpeg' };
}
