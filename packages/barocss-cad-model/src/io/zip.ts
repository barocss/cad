// Our own ZIP writer (AM5, D76) for packages such as 3MF: CRC-32 and the archive's headers written here, the deflate
// by the web-standard CompressionStream (Node and browsers; no dependency). No ZIP64: an entry or archive past 4 GiB,
// or more than 65 535 entries, is refused.
import { refusal } from '../engine/refusal';

import { crc32, compress } from '@barocss/cad-projection/compression';
export { crc32, deflateZlib } from '@barocss/cad-projection/compression';

/** Raw deflate, as ZIP holds; where 'deflate-raw' is not supported, the zlib stream without its header and trailer. */
export async function deflateRaw(raw: Uint8Array): Promise<Uint8Array> {
  let raw0: boolean;
  try { new CompressionStream('deflate-raw'); raw0 = true; } catch { raw0 = false; }
  if (raw0) return compress(raw, 'deflate-raw');
  const z = await compress(raw, 'deflate');
  return z.subarray(2, z.length - 4);
}

export interface ZipEntry { readonly name: string; readonly data: Uint8Array; /** Deflate it (kept stored when that is not smaller). */ readonly deflate?: boolean }
const MAX32 = 0xffffffff;
/** Fixed DOS epoch (`1980-01-01 00:00:00`) used for deterministic byte-for-byte ZIP archives (#3869). */
export const FIXED_ZIP_DOS_TIME = 0x0000;
export const FIXED_ZIP_DOS_DAY = 0x0021; // (1980 - 1980) << 9 | (1 << 5) | 1

/** Whether `bytes` begins with a ZIP local file header (`PK\x03\x04`) or empty ZIP EOCD (`PK\x05\x06`). */
export function isZipContainer(bytes: Uint8Array): boolean {
  return bytes.length >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06));
}

async function writeZipWithDosStamp(entries: readonly ZipEntry[], time: number, day: number): Promise<Uint8Array> {
  if (entries.length > 0xffff) throw refusal('ZIP_LIMIT', `zip: ${entries.length} entries (at most 65 535 without ZIP64)`);
  const enc = new TextEncoder(), parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    if (e.data.length > MAX32) throw refusal('ZIP_LIMIT', `zip: ${e.name} is past 4 GiB (no ZIP64)`);
    const name = enc.encode(e.name), crc = crc32(e.data);
    let body = e.data, method = 0;
    if (e.deflate) { const d = await deflateRaw(e.data); if (d.length < e.data.length) { body = d; method = 8; } }
    const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, method, true);
    lv.setUint16(10, time, true); lv.setUint16(12, day, true); lv.setUint32(14, crc, true); lv.setUint32(18, body.length, true);
    lv.setUint32(22, e.data.length, true); lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true); local.set(name, 30);
    const dir = new Uint8Array(46 + name.length), cv = new DataView(dir.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, method, true);
    cv.setUint16(12, time, true); cv.setUint16(14, day, true); cv.setUint32(16, crc, true); cv.setUint32(20, body.length, true); cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); dir.set(name, 46);
    parts.push(local, body); central.push(dir);
    offset += local.length + body.length;
    if (offset > MAX32) throw refusal('ZIP_LIMIT', 'zip: the archive is past 4 GiB (no ZIP64)');
  }
  const dirSize = central.reduce((n, d) => n + d.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, dirSize, true); ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const p of [...parts, ...central, end]) { out.set(p, at); at += p.length; }
  return out;
}

/** The entries as one ZIP archive (UTF-8 names, deflated or stored), stamped with `date` (DOS time, 2-second steps). */
export async function writeZip(entries: readonly ZipEntry[], date: Date = new Date()): Promise<Uint8Array> {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return writeZipWithDosStamp(entries, time, day);
}

/**
 * Write a 100% deterministic ZIP archive (#3869): entries are sorted canonically by UTF-8 path and
 * stamped with the fixed DOS epoch (`1980-01-01 00:00:00`, timezone-independent), so identical
 * inputs always yield identical SHA-256 output bytes.
 */
export async function writeDeterministicZip(entries: readonly ZipEntry[]): Promise<Uint8Array> {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return writeZipWithDosStamp(sorted, FIXED_ZIP_DOS_TIME, FIXED_ZIP_DOS_DAY);
}

/** Hard upper bounds for untrusted ZIP decompression (blocks deflate-bomb OOM DoS, #3869). */
const MAX_ZIP_ENTRY_BYTES = 256 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024;

async function inflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const copy = new Uint8Array(compressed);
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  // Always attach a rejection handler so corrupt deflate streams never emit unhandled rejections.
  const writeDone = writer.write(copy).then(() => writer.close()).catch(() => undefined);
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw refusal('CONTAINER_DAMAGED', `zip: decompressed payload exceeds limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await writeDone;
    if (err instanceof Error && err.message.startsWith('[CONTAINER_DAMAGED]')) throw err;
    throw refusal('CONTAINER_DAMAGED', `zip: corrupt deflate stream (${err instanceof Error ? err.message : String(err)})`);
  }
  await writeDone;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Read a ZIP archive into a map of UTF-8 entry path -> verified bytes (supports stored `method=0`
 * and raw deflate `method=8`), validating EOCD, central directory, CRC-32, size limits, and path traversal safety (#3869).
 */
export async function readZip(bytes: Uint8Array): Promise<ReadonlyMap<string, Uint8Array>> {
  if (bytes.length < 22) throw refusal('CONTAINER_DAMAGED', 'zip: archive is truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End-of-Central-Directory (EOCD) signature 0x06054b50 from the tail (up to 65 KiB comment)
  const minEocd = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw refusal('CONTAINER_DAMAGED', 'zip: missing end-of-central-directory record');

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > eocdOffset) throw refusal('CONTAINER_DAMAGED', 'zip: central directory exceeds archive bounds');

  const dec = new TextDecoder('utf-8', { fatal: true });
  const out = new Map<string, Uint8Array>();
  let at = cdOffset;
  let totalUncomp = 0;
  for (let k = 0; k < entryCount; k++) {
    if (at + 46 > cdOffset + cdSize) throw refusal('CONTAINER_DAMAGED', 'zip: truncated central directory entry');
    if (view.getUint32(at, true) !== 0x02014b50) throw refusal('CONTAINER_DAMAGED', 'zip: invalid central directory signature');
    const method = view.getUint16(at + 10, true);
    const expectedCrc = view.getUint32(at + 16, true);
    const compSize = view.getUint32(at + 20, true);
    const uncompSize = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    if (at + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw refusal('CONTAINER_DAMAGED', 'zip: central directory entry exceeds bounds');
    }
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;

    if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0') || name.split('/').some(seg => seg === '..')) {
      throw refusal('CONTAINER_DAMAGED', `zip: unsafe entry path "${name}"`);
    }
    if (out.has(name)) throw refusal('CONTAINER_DAMAGED', `zip: duplicate entry "${name}"`);
    if (uncompSize > MAX_ZIP_ENTRY_BYTES || totalUncomp + uncompSize > MAX_ZIP_TOTAL_BYTES) {
      throw refusal('CONTAINER_DAMAGED', `zip: entry "${name}" uncompressed size (${uncompSize} bytes) exceeds safety limit`);
    }

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw refusal('CONTAINER_DAMAGED', `zip: invalid local header for "${name}"`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) {
      throw refusal('CONTAINER_DAMAGED', `zip: entry "${name}" payload exceeds archive bounds`);
    }
    const rawPayload = bytes.subarray(dataStart, dataStart + compSize);
    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(rawPayload);
    } else if (method === 8) {
      data = await inflateRaw(rawPayload, Math.min(uncompSize, MAX_ZIP_ENTRY_BYTES));
    } else {
      throw refusal('CONTAINER_DAMAGED', `zip: unsupported compression method ${method} for "${name}"`);
    }
    if (data.byteLength !== uncompSize) {
      throw refusal('CONTAINER_DAMAGED', `zip: uncompressed length mismatch for "${name}"`);
    }
    if (crc32(data) !== expectedCrc) {
      throw refusal('CONTAINER_DAMAGED', `zip: CRC-32 mismatch for "${name}"`);
    }
    totalUncomp += data.byteLength;
    out.set(name, data);
  }
  return out;
}
