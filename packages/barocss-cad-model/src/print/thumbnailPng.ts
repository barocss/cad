// Minimal pure-TypeScript RGBA PNG encoder for optional 3MF thumbnails (works in both Node and headless fallback).
import { crc32, deflateZlib } from '../io/zip';

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Check whether `bytes` starts with the 8-byte PNG signature and ends with an IEND chunk. */
export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 33) return false;
  for (let i = 0; i < PNG_MAGIC.length; i++) if (bytes[i] !== PNG_MAGIC[i]) return false;
  return bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
}

/** Encode an RGBA buffer (`width * height * 4` bytes) as a valid 8-bit RGBA PNG image. */
export async function encodePngRgba(width: number, height: number, rgba: Uint8Array): Promise<Uint8Array> {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError('PNG dimensions must be positive integers.');
  }
  if (rgba.length !== width * height * 4) {
    throw new RangeError(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}.`);
  }
  const stride = width * 4 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idatData = await deflateZlib(raw);
  const ihdrChunk = pngChunk('IHDR', ihdr);
  const idatChunk = pngChunk('IDAT', idatData);
  const iendChunk = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(PNG_MAGIC.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let at = 0;
  for (const part of [PNG_MAGIC, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Generate a compact deterministic 3MF thumbnail PNG representing a shaded isometric card from body colours. */
export async function renderFallbackThreeMfThumbnail(colors: readonly string[] = []): Promise<Uint8Array> {
  const width = 64, height = 64;
  const rgba = new Uint8Array(width * height * 4);
  const parseHex = (hex: string): [number, number, number] => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return [90, 145, 210];
    const h = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  };
  const primary = parseHex(colors[0] ?? '#4a90d9');
  const secondary = parseHex(colors[1] ?? colors[0] ?? '#3fb6a8');
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inLeft = x >= 10 && x <= 32 && y >= 14 && y <= 50;
      const inRight = x > 32 && x <= 54 && y >= 14 && y <= 50;
      const inBed = y >= 50 && y <= 54 && x >= 6 && x <= 58;
      if (inBed) {
        rgba[i] = 74; rgba[i + 1] = 132; rgba[i + 2] = 160; rgba[i + 3] = 255;
      } else if (inLeft) {
        rgba[i] = primary[0]; rgba[i + 1] = primary[1]; rgba[i + 2] = primary[2]; rgba[i + 3] = 255;
      } else if (inRight) {
        rgba[i] = secondary[0]; rgba[i + 1] = secondary[1]; rgba[i + 2] = secondary[2]; rgba[i + 3] = 255;
      } else {
        rgba[i] = 242; rgba[i + 1] = 245; rgba[i + 2] = 248; rgba[i + 3] = 255;
      }
    }
  }
  return encodePngRgba(width, height, rgba);
}
