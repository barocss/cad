// Point cloud parsers and spatial preparation for PLY (ASCII & binary LE/BE), XYZ/CSV, PTS, and ASTM E57.
import {
  buildPointCloudOctree,
  computePointCloudBounds,
  type PointCloudBounds,
  type PointCloudOctree,
  type PointCloudScalarChannel,
} from '@barocss/cad';
import { KernelError, compactPointPositions } from '@barocss/cad/plugin';

export type PointCloudFormat = 'ply' | 'xyz' | 'pts' | 'e57';
export type PointCloudUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

export type PointCloudImportErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_FORMAT'
  | 'INVALID_HEADER'
  | 'TRUNCATED_DATA'
  | 'MISSING_COORDINATES'
  | 'E57_UNSUPPORTED_VARIANT';

export class PointCloudImportError extends KernelError {
  readonly code: PointCloudImportErrorCode;
  readonly format?: PointCloudFormat;

  constructor(code: PointCloudImportErrorCode, message: string, format?: PointCloudFormat) {
    super(message, { code });
    this.name = 'PointCloudImportError';
    this.code = code;
    this.format = format;
  }
}

export interface PointCloudParsed {
  readonly format: PointCloudFormat;
  readonly pointCount: number;
  readonly unit: PointCloudUnit;
  /** XYZ coordinates scaled into millimetres, flat [x0, y0, z0, ...]. Retains Float64Array whenever Float32 would lose precision. */
  readonly positions: Float32Array | Float64Array;
  /** Optional sRGB byte colors [r0, g0, b0, ...] in 0..255. */
  readonly colors?: Uint8Array;
  /** Optional unit normals [nx0, ny0, nz0, ...]. */
  readonly normals?: Float32Array;
  /** Optional scalar intensity per point. */
  readonly intensity?: Float32Array;
  /** All scalar per-point channels parsed from PLY/XYZ/PTS/E57, keyed by property name. */
  readonly scalars: Readonly<Record<string, PointCloudScalarChannel>>;
  readonly bounds: PointCloudBounds;
  readonly warnings: readonly string[];
}

export interface ParsePointCloudOptions {
  readonly filename?: string;
  readonly format?: PointCloudFormat;
  readonly unit?: PointCloudUnit;
}

const UNIT_SCALE_TO_MM: Readonly<Record<PointCloudUnit, number>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf8Encoder = new TextEncoder();

export function unitScaleToMM(unit: PointCloudUnit | undefined): number {
  if (!unit || !Object.prototype.hasOwnProperty.call(UNIT_SCALE_TO_MM, unit)) return 1;
  return UNIT_SCALE_TO_MM[unit];
}

function toUint8Array(input: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof input === 'string') return utf8Encoder.encode(input);
  if (input instanceof Uint8Array) return input;
  return new Uint8Array(input);
}

function toText(input: string | ArrayBuffer | Uint8Array): string {
  if (typeof input === 'string') return input;
  if (input instanceof Uint8Array) return utf8Decoder.decode(input);
  return utf8Decoder.decode(new Uint8Array(input));
}

function finalizePointCloud(
  format: PointCloudFormat,
  unit: PointCloudUnit,
  positions: Float64Array,
  colors: Uint8Array | undefined,
  normals: Float32Array | undefined,
  rawScalars: ReadonlyMap<string, Float32Array>,
  warnings: string[],
): PointCloudParsed {
  const pointCount = Math.floor(positions.length / 3);
  if (pointCount === 0) {
    throw new PointCloudImportError('EMPTY_INPUT', `${format.toUpperCase()}: file contains zero points.`, format);
  }
  const scale = unitScaleToMM(unit);
  if (scale !== 1) {
    for (let i = 0; i < positions.length; i++) {
      const scaled = positions[i] * scale;
      if (!Number.isFinite(scaled)) {
        throw new PointCloudImportError('INVALID_FORMAT', `${format.toUpperCase()}: scaled vertex coordinate overflowed to non-finite value.`, format);
      }
      positions[i] = scaled;
    }
  }
  if (normals) {
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
      if (len > 1e-12) {
        normals[i] /= len;
        normals[i + 1] /= len;
        normals[i + 2] /= len;
      }
    }
  }
  const scalars: Record<string, PointCloudScalarChannel> = {};
  for (const [name, values] of rawScalars) {
    if (values.length !== pointCount) continue;
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < pointCount; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    scalars[name] = {
      name,
      values,
      min: Number.isFinite(min) ? min : 0,
      max: Number.isFinite(max) ? max : 0,
    };
  }
  const intensity = scalars.intensity ? rawScalars.get('intensity') : undefined;
  const bounds = computePointCloudBounds(positions, pointCount);
  return {
    format,
    pointCount,
    unit,
    positions: compactPointPositions(positions),
    ...(colors ? { colors } : {}),
    ...(normals ? { normals } : {}),
    ...(intensity ? { intensity } : {}),
    scalars,
    bounds,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// PLY (ASCII, binary_little_endian, binary_big_endian)
// ---------------------------------------------------------------------------

type PlyScalarKind = 'char' | 'uchar' | 'short' | 'ushort' | 'int' | 'uint' | 'float' | 'double';

const PLY_TYPE_SIZE: Readonly<Record<PlyScalarKind, { bytes: number; isFloat: boolean }>> = {
  char: { bytes: 1, isFloat: false },
  uchar: { bytes: 1, isFloat: false },
  short: { bytes: 2, isFloat: false },
  ushort: { bytes: 2, isFloat: false },
  int: { bytes: 4, isFloat: false },
  uint: { bytes: 4, isFloat: false },
  float: { bytes: 4, isFloat: true },
  double: { bytes: 8, isFloat: true },
};

const PLY_TYPE_ALIAS: Readonly<Record<string, PlyScalarKind>> = {
  char: 'char', int8: 'char',
  uchar: 'uchar', uint8: 'uchar',
  short: 'short', int16: 'short',
  ushort: 'ushort', uint16: 'ushort',
  int: 'int', int32: 'int',
  uint: 'uint', uint32: 'uint',
  float: 'float', float32: 'float',
  double: 'double', float64: 'double',
};

interface PlyProperty {
  readonly name: string;
  readonly isList: boolean;
  readonly countKind?: PlyScalarKind;
  readonly kind: PlyScalarKind;
}

interface PlyElement {
  readonly name: string;
  readonly count: number;
  readonly properties: PlyProperty[];
}

function normalizePlyKind(raw: string): PlyScalarKind {
  const key = raw.toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(PLY_TYPE_ALIAS, key)) {
    throw new PointCloudImportError('INVALID_HEADER', `PLY: unsupported property type "${raw}".`, 'ply');
  }
  return PLY_TYPE_ALIAS[key];
}

function readPlyBinaryScalar(view: DataView, offset: number, kind: PlyScalarKind, le: boolean): number {
  switch (kind) {
    case 'char': return view.getInt8(offset);
    case 'uchar': return view.getUint8(offset);
    case 'short': return view.getInt16(offset, le);
    case 'ushort': return view.getUint16(offset, le);
    case 'int': return view.getInt32(offset, le);
    case 'uint': return view.getUint32(offset, le);
    case 'float': return view.getFloat32(offset, le);
    case 'double': return view.getFloat64(offset, le);
  }
}

const PLY_END_HEADER_BYTES = new Uint8Array([
  0x65, 0x6e, 0x64, 0x5f, 0x68, 0x65, 0x61, 0x64, 0x65, 0x72, // "end_header"
]);

function findPlyEndHeaderByteOffset(bytes: Uint8Array): { headerEndByte: number; headerText: string } {
  // Scan raw Uint8Array bytes directly so non-UTF8 bytes (e.g. Latin-1 comments) never shift the binary payload offset (#3809)
  const probeLimit = Math.min(bytes.byteLength, 256 * 1024);
  let lineStart = 0;
  while (lineStart < probeLimit) {
    let lineEnd = lineStart;
    while (lineEnd < probeLimit && bytes[lineEnd] !== 0x0a && bytes[lineEnd] !== 0x0d) {
      lineEnd++;
    }
    let nextLineStart = lineEnd;
    let hasLineEnding = false;
    if (lineEnd < probeLimit) {
      if (bytes[lineEnd] === 0x0d) {
        hasLineEnding = true;
        nextLineStart = lineEnd + 1 < probeLimit && bytes[lineEnd + 1] === 0x0a ? lineEnd + 2 : lineEnd + 1;
      } else if (bytes[lineEnd] === 0x0a) {
        hasLineEnding = true;
        nextLineStart = lineEnd + 1;
      }
    } else if (lineEnd === bytes.byteLength) {
      hasLineEnding = true;
    }

    if (hasLineEnding && lineEnd - lineStart === PLY_END_HEADER_BYTES.length) {
      let matched = true;
      for (let i = 0; i < PLY_END_HEADER_BYTES.length; i++) {
        if (bytes[lineStart + i] !== PLY_END_HEADER_BYTES[i]) {
          matched = false;
          break;
        }
      }
      if (matched) {
        return {
          headerEndByte: nextLineStart,
          headerText: utf8Decoder.decode(bytes.subarray(0, nextLineStart)),
        };
      }
    }
    if (nextLineStart <= lineStart) break;
    lineStart = nextLineStart;
  }
  throw new PointCloudImportError('INVALID_HEADER', 'PLY: missing end_header marker.', 'ply');
}

function plyColorByte(v: number, isFloat: boolean): number {
  if (!Number.isFinite(v)) return 0;
  const scaled = isFloat && v >= 0 && v <= 1 ? v * 255 : v;
  return Math.max(0, Math.min(255, Math.round(scaled)));
}

function resolvePlyChannels(props: readonly PlyProperty[]) {
  const byName = new Map<string, number>();
  for (let i = 0; i < props.length; i++) byName.set(props[i].name.toLowerCase(), i);
  const ix = byName.get('x') ?? -1;
  const iy = byName.get('y') ?? -1;
  const iz = byName.get('z') ?? -1;
  if (ix < 0 || iy < 0 || iz < 0) {
    throw new PointCloudImportError('MISSING_COORDINATES', 'PLY: vertex element must define x, y, and z properties.', 'ply');
  }
  const rIdx = byName.get('red') ?? byName.get('diffuse_red') ?? byName.get('r') ?? -1;
  const gIdx = byName.get('green') ?? byName.get('diffuse_green') ?? byName.get('g') ?? -1;
  const bIdx = byName.get('blue') ?? byName.get('diffuse_blue') ?? byName.get('b') ?? -1;
  const hasColors = rIdx >= 0 && gIdx >= 0 && bIdx >= 0;

  const nxIdx = byName.get('nx') ?? -1;
  const nyIdx = byName.get('ny') ?? -1;
  const nzIdx = byName.get('nz') ?? -1;
  const hasNormals = nxIdx >= 0 && nyIdx >= 0 && nzIdx >= 0;

  const reserved = new Set([ix, iy, iz, ...(hasColors ? [rIdx, gIdx, bIdx] : []), ...(hasNormals ? [nxIdx, nyIdx, nzIdx] : [])]);
  const aIdx = byName.get('alpha') ?? byName.get('a');
  if (aIdx !== undefined) reserved.add(aIdx);

  const scalarCols: { index: number; key: string }[] = [];
  for (let i = 0; i < props.length; i++) {
    if (reserved.has(i) || props[i].isList) continue;
    const rawName = props[i].name;
    const canonical = rawName.toLowerCase() === 'scalar_intensity' || rawName.toLowerCase() === 'i' ? 'intensity' : rawName;
    scalarCols.push({ index: i, key: canonical });
  }
  return { ix, iy, iz, hasColors, rIdx, gIdx, bIdx, hasNormals, nxIdx, nyIdx, nzIdx, scalarCols };
}

/** Parse ASCII or binary (little/big-endian) PLY point cloud files. */
export function parsePlyPointCloud(input: string | ArrayBuffer | Uint8Array, options: Pick<ParsePointCloudOptions, 'unit'> = {}): PointCloudParsed {
  const bytes = toUint8Array(input);
  if (bytes.byteLength === 0) {
    throw new PointCloudImportError('EMPTY_INPUT', 'PLY: input is empty.', 'ply');
  }
  const { headerEndByte, headerText } = findPlyEndHeaderByteOffset(bytes);
  const lines = headerText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines[0]?.toLowerCase() !== 'ply') {
    throw new PointCloudImportError('INVALID_HEADER', 'PLY: file must start with "ply".', 'ply');
  }

  let format: 'ascii' | 'binary_little_endian' | 'binary_big_endian' | null = null;
  const elements: PlyElement[] = [];
  const warnings: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const tokens = lines[i].split(/\s+/);
    const head = tokens[0]?.toLowerCase();
    if (head === 'end_header') break;
    if (head === 'comment' || head === 'obj_info') continue;
    if (head === 'format') {
      const f = tokens[1]?.toLowerCase();
      if (f === 'ascii' || f === 'binary_little_endian' || f === 'binary_big_endian') format = f;
      else throw new PointCloudImportError('INVALID_HEADER', `PLY: unsupported format "${tokens[1] ?? ''}".`, 'ply');
    } else if (head === 'element') {
      const name = tokens[1] ?? '';
      const count = Number(tokens[2]);
      if (!name || !Number.isSafeInteger(count) || count < 0) {
        throw new PointCloudImportError('INVALID_HEADER', `PLY: invalid element declaration "${lines[i]}".`, 'ply');
      }
      elements.push({ name: name.toLowerCase(), count, properties: [] });
    } else if (head === 'property') {
      const current = elements.at(-1);
      if (!current) throw new PointCloudImportError('INVALID_HEADER', 'PLY: property outside any element.', 'ply');
      if (tokens[1]?.toLowerCase() === 'list') {
        const countKind = normalizePlyKind(tokens[2] ?? '');
        if (PLY_TYPE_SIZE[countKind].isFloat) {
          throw new PointCloudImportError(
            'INVALID_HEADER',
            `PLY: list count type "${tokens[2] ?? ''}" must be an integer type.`,
            'ply',
          );
        }
        const kind = normalizePlyKind(tokens[3] ?? '');
        current.properties.push({ name: tokens[4] ?? '', isList: true, countKind, kind });
      } else {
        const kind = normalizePlyKind(tokens[1] ?? '');
        current.properties.push({ name: tokens[2] ?? '', isList: false, kind });
      }
    }
  }

  if (!format) throw new PointCloudImportError('INVALID_HEADER', 'PLY: missing format line.', 'ply');
  const vertexIdx = elements.findIndex(e => e.name === 'vertex');
  if (vertexIdx < 0) throw new PointCloudImportError('INVALID_HEADER', 'PLY: no vertex element found.', 'ply');
  const vertexEl = elements[vertexIdx];
  const n = vertexEl.count;
  const ch = resolvePlyChannels(vertexEl.properties);

  const allocateVertexBuffers = () => {
    const positions = new Float64Array(n * 3);
    const colors = ch.hasColors ? new Uint8Array(n * 3) : undefined;
    const normals = ch.hasNormals ? new Float32Array(n * 3) : undefined;
    const rawScalars = new Map<string, Float32Array>();
    for (const col of ch.scalarCols) {
      if (!rawScalars.has(col.key)) rawScalars.set(col.key, new Float32Array(n));
    }
    return { positions, colors, normals, rawScalars };
  };

  let positions: Float64Array;
  let colors: Uint8Array | undefined;
  let normals: Float32Array | undefined;
  let rawScalars: Map<string, Float32Array>;

  if (format === 'ascii') {
    const remainingBytes = bytes.byteLength - headerEndByte;
    let priorRows = 0;
    for (let e = 0; e < vertexIdx; e++) {
      priorRows += elements[e].count;
      if (!Number.isSafeInteger(priorRows) || priorRows > remainingBytes) {
        throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: ASCII payload is shorter than header element counts.', 'ply');
      }
    }
    const propCount = vertexEl.properties.length;
    const minVertexBytes = n === 0 ? 0 : (n - 1) * (propCount * 2) + (propCount * 2 - 1);
    if (!Number.isSafeInteger(n * 3) || !Number.isFinite(minVertexBytes) || minVertexBytes > remainingBytes) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: ASCII vertex payload is shorter than header vertex count.', 'ply');
    }

    const bodyText = utf8Decoder.decode(bytes.subarray(headerEndByte));
    const bodyLines = bodyText.split(/\r?\n/);
    const nonEmptyLines: string[] = [];
    for (let i = 0; i < bodyLines.length; i++) {
      const trimmed = bodyLines[i].trim();
      if (trimmed) nonEmptyLines.push(trimmed);
    }
    if (nonEmptyLines.length < priorRows + n) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: unexpected end of ASCII payload.', 'ply');
    }

    ({ positions, colors, normals, rawScalars } = allocateVertexBuffers());
    for (let v = 0; v < n; v++) {
      const toks = nonEmptyLines[priorRows + v].split(/\s+/);
      if (toks.length < vertexEl.properties.length) {
        throw new PointCloudImportError('TRUNCATED_DATA', `PLY: truncated vertex row ${v}.`, 'ply');
      }
      const x = Number(toks[ch.ix]), y = Number(toks[ch.iy]), z = Number(toks[ch.iz]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new PointCloudImportError('INVALID_FORMAT', `PLY: non-finite vertex coordinates at row ${v}.`, 'ply');
      }
      positions[3 * v] = x;
      positions[3 * v + 1] = y;
      positions[3 * v + 2] = z;
      if (colors) {
        colors[3 * v] = plyColorByte(Number(toks[ch.rIdx]), PLY_TYPE_SIZE[vertexEl.properties[ch.rIdx].kind].isFloat);
        colors[3 * v + 1] = plyColorByte(Number(toks[ch.gIdx]), PLY_TYPE_SIZE[vertexEl.properties[ch.gIdx].kind].isFloat);
        colors[3 * v + 2] = plyColorByte(Number(toks[ch.bIdx]), PLY_TYPE_SIZE[vertexEl.properties[ch.bIdx].kind].isFloat);
      }
      if (normals) {
        const nx = Number(toks[ch.nxIdx]);
        const ny = Number(toks[ch.nyIdx]);
        const nz = Number(toks[ch.nzIdx]);
        normals[3 * v] = Number.isFinite(nx) ? nx : 0;
        normals[3 * v + 1] = Number.isFinite(ny) ? ny : 0;
        normals[3 * v + 2] = Number.isFinite(nz) ? nz : 0;
      }
      for (const col of ch.scalarCols) {
        const val = Number(toks[col.index]);
        rawScalars.get(col.key)![v] = Number.isFinite(val) ? val : 0;
      }
    }
  } else {
    const le = format === 'binary_little_endian';
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = headerEndByte;

    const skipElement = (el: PlyElement) => {
      if (el.count === 0 || el.properties.length === 0) return;
      let minRowBytes = 0;
      let hasList = false;
      for (const prop of el.properties) {
        if (prop.isList) {
          hasList = true;
          minRowBytes += PLY_TYPE_SIZE[prop.countKind!].bytes;
        } else {
          minRowBytes += PLY_TYPE_SIZE[prop.kind].bytes;
        }
      }
      const minTotalBytes = el.count * minRowBytes;
      if (!Number.isSafeInteger(minTotalBytes) || offset + minTotalBytes > bytes.byteLength) {
        throw new PointCloudImportError('TRUNCATED_DATA', `PLY: truncated binary element "${el.name}".`, 'ply');
      }
      if (!hasList) {
        offset += minTotalBytes;
        return;
      }
      for (let r = 0; r < el.count; r++) {
        for (const prop of el.properties) {
          if (prop.isList) {
            const countSize = PLY_TYPE_SIZE[prop.countKind!].bytes;
            if (!Number.isSafeInteger(offset) || offset < 0 || offset + countSize > bytes.byteLength) {
              throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: truncated binary list header.', 'ply');
            }
            const listCount = readPlyBinaryScalar(view, offset, prop.countKind!, le);
            if (!Number.isInteger(listCount) || listCount < 0) {
              throw new PointCloudImportError(
                'INVALID_FORMAT',
                `PLY: invalid binary list count (${listCount}) in element "${el.name}".`,
                'ply',
              );
            }
            const itemBytes = listCount * PLY_TYPE_SIZE[prop.kind].bytes;
            if (!Number.isSafeInteger(itemBytes) || offset + countSize + itemBytes > bytes.byteLength) {
              throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: truncated binary element.', 'ply');
            }
            offset += countSize + itemBytes;
          } else {
            const propBytes = PLY_TYPE_SIZE[prop.kind].bytes;
            if (!Number.isSafeInteger(offset) || offset + propBytes > bytes.byteLength) {
              throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: truncated binary element.', 'ply');
            }
            offset += propBytes;
          }
        }
      }
    };
    for (let e = 0; e < vertexIdx; e++) skipElement(elements[e]);

    const propOffsets: number[] = [];
    const propKinds: PlyScalarKind[] = [];
    let stride = 0;
    let hasListOnVertex = false;
    for (const p of vertexEl.properties) {
      if (p.isList) hasListOnVertex = true;
      propOffsets.push(stride);
      propKinds.push(p.kind);
      stride += PLY_TYPE_SIZE[p.kind].bytes;
    }
    if (hasListOnVertex) {
      throw new PointCloudImportError('INVALID_HEADER', 'PLY: list properties on vertex element are not supported for point clouds.', 'ply');
    }
    const vertexPayloadBytes = n * stride;
    if (
      !Number.isSafeInteger(n * 3)
      || !Number.isSafeInteger(vertexPayloadBytes)
      || !Number.isSafeInteger(offset)
      || offset + vertexPayloadBytes > bytes.byteLength
    ) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'PLY: binary vertex payload is shorter than header vertex count.', 'ply');
    }

    ({ positions, colors, normals, rawScalars } = allocateVertexBuffers());
    const rFloat = ch.hasColors && PLY_TYPE_SIZE[propKinds[ch.rIdx]].isFloat;
    const gFloat = ch.hasColors && PLY_TYPE_SIZE[propKinds[ch.gIdx]].isFloat;
    const bFloat = ch.hasColors && PLY_TYPE_SIZE[propKinds[ch.bIdx]].isFloat;

    for (let v = 0; v < n; v++) {
      const base = offset + v * stride;
      const x = readPlyBinaryScalar(view, base + propOffsets[ch.ix], propKinds[ch.ix], le);
      const y = readPlyBinaryScalar(view, base + propOffsets[ch.iy], propKinds[ch.iy], le);
      const z = readPlyBinaryScalar(view, base + propOffsets[ch.iz], propKinds[ch.iz], le);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new PointCloudImportError('INVALID_FORMAT', `PLY: non-finite binary vertex coordinate at index ${v}.`, 'ply');
      }
      positions[3 * v] = x;
      positions[3 * v + 1] = y;
      positions[3 * v + 2] = z;
      if (colors) {
        colors[3 * v] = plyColorByte(readPlyBinaryScalar(view, base + propOffsets[ch.rIdx], propKinds[ch.rIdx], le), rFloat);
        colors[3 * v + 1] = plyColorByte(readPlyBinaryScalar(view, base + propOffsets[ch.gIdx], propKinds[ch.gIdx], le), gFloat);
        colors[3 * v + 2] = plyColorByte(readPlyBinaryScalar(view, base + propOffsets[ch.bIdx], propKinds[ch.bIdx], le), bFloat);
      }
      if (normals) {
        const nx = readPlyBinaryScalar(view, base + propOffsets[ch.nxIdx], propKinds[ch.nxIdx], le);
        const ny = readPlyBinaryScalar(view, base + propOffsets[ch.nyIdx], propKinds[ch.nyIdx], le);
        const nz = readPlyBinaryScalar(view, base + propOffsets[ch.nzIdx], propKinds[ch.nzIdx], le);
        normals[3 * v] = Number.isFinite(nx) ? nx : 0;
        normals[3 * v + 1] = Number.isFinite(ny) ? ny : 0;
        normals[3 * v + 2] = Number.isFinite(nz) ? nz : 0;
      }
      for (const col of ch.scalarCols) {
        const val = readPlyBinaryScalar(view, base + propOffsets[col.index], propKinds[col.index], le);
        rawScalars.get(col.key)![v] = Number.isFinite(val) ? val : 0;
      }
    }
  }

  return finalizePointCloud('ply', options.unit ?? 'mm', positions, colors, normals, rawScalars, warnings);
}

// ---------------------------------------------------------------------------
// XYZ / CSV / ASC
// ---------------------------------------------------------------------------

function splitDataRow(line: string): string[] {
  return line.trim().split(/[\s,;|\t]+/).filter(Boolean);
}

function finalizeRgbNormalization(rawRgb: number[], count: number): Uint8Array {
  let maxVal = 0;
  for (let i = 0; i < rawRgb.length; i++) if (rawRgb[i] > maxVal) maxVal = rawRgb[i];
  const float01 = maxVal <= 1.00001;
  const out = new Uint8Array(count * 3);
  for (let i = 0; i < count * 3; i++) {
    const v = float01 ? rawRgb[i] * 255 : rawRgb[i];
    out[i] = Math.max(0, Math.min(255, Math.round(v)));
  }
  return out;
}

/** Parse ASCII XYZ / CSV point clouds with flexible columns and optional column header row. */
export function parseXyzPointCloud(input: string | ArrayBuffer | Uint8Array, options: Pick<ParsePointCloudOptions, 'unit'> = {}): PointCloudParsed {
  const text = toText(input);
  const lines = text.split(/\r?\n/);
  const rows: number[][] = [];
  let headerNames: string[] | null = null;
  let colCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const tokens = splitDataRow(trimmed);
    const nums = tokens.map(Number);
    if (nums.some(v => !Number.isFinite(v))) {
      if (rows.length === 0 && !headerNames && tokens.length >= 3) {
        headerNames = tokens.map(t => t.replace(/^\uFEFF/, '').toLowerCase());
        continue;
      }
      throw new PointCloudImportError('INVALID_FORMAT', `XYZ: invalid numeric values at line ${i + 1}.`, 'xyz');
    }
    if (nums.length < 3) {
      throw new PointCloudImportError('INVALID_FORMAT', `XYZ: expected at least 3 numeric columns at line ${i + 1}.`, 'xyz');
    }
    if (!colCount) colCount = nums.length;
    rows.push(nums);
  }

  const n = rows.length;
  if (n === 0) throw new PointCloudImportError('EMPTY_INPUT', 'XYZ: file contains no point rows.', 'xyz');

  const names = headerNames ?? [];
  const findCol = (...candidates: string[]) => names.findIndex(name => candidates.includes(name));
  // Only fall back to positional 0/1/2 when a column header is absent (-1); preserve 0/1 indices when reordered (#3808)
  const rawX = findCol('x');
  const rawY = findCol('y');
  const rawZ = findCol('z');
  const ix = rawX >= 0 ? rawX : 0;
  const iy = rawY >= 0 ? rawY : 1;
  const iz = rawZ >= 0 ? rawZ : 2;

  let rCol = findCol('r', 'red', 'diffuse_red');
  let gCol = findCol('g', 'green', 'diffuse_green');
  let bCol = findCol('b', 'blue', 'diffuse_blue');
  let iCol = findCol('intensity', 'i', 'scalar_intensity');
  let nxCol = findCol('nx', 'normal_x');
  let nyCol = findCol('ny', 'normal_y');
  let nzCol = findCol('nz', 'normal_z');

  if (!headerNames) {
    if (colCount === 4) iCol = 3;
    else if (colCount === 6) { rCol = 3; gCol = 4; bCol = 5; }
    else if (colCount === 7) { iCol = 3; rCol = 4; gCol = 5; bCol = 6; }
    else if (colCount === 9) { rCol = 3; gCol = 4; bCol = 5; nxCol = 6; nyCol = 7; nzCol = 8; }
    else if (colCount >= 10) { iCol = 3; rCol = 4; gCol = 5; bCol = 6; nxCol = 7; nyCol = 8; nzCol = 9; }
  }

  const hasRgb = rCol >= 0 && gCol >= 0 && bCol >= 0;
  const hasNormals = nxCol >= 0 && nyCol >= 0 && nzCol >= 0;
  const positions = new Float64Array(n * 3);
  const normals = hasNormals ? new Float32Array(n * 3) : undefined;
  const rawRgb: number[] | undefined = hasRgb ? new Array<number>(n * 3) : undefined;
  const rawScalars = new Map<string, Float32Array>();

  const used = new Set<number>([ix, iy, iz]);
  if (hasRgb) { used.add(rCol); used.add(gCol); used.add(bCol); }
  if (hasNormals) { used.add(nxCol); used.add(nyCol); used.add(nzCol); }
  const scalarCols: { col: number; key: string }[] = [];
  if (iCol >= 0) {
    used.add(iCol);
    scalarCols.push({ col: iCol, key: 'intensity' });
  }
  for (let c = 0; c < colCount; c++) {
    if (used.has(c)) continue;
    const key = names[c] || `scalar_${c}`;
    scalarCols.push({ col: c, key });
  }
  for (const s of scalarCols) rawScalars.set(s.key, new Float32Array(n));

  for (let k = 0; k < n; k++) {
    const row = rows[k];
    positions[3 * k] = row[ix] ?? 0;
    positions[3 * k + 1] = row[iy] ?? 0;
    positions[3 * k + 2] = row[iz] ?? 0;
    if (rawRgb) {
      rawRgb[3 * k] = row[rCol] ?? 0;
      rawRgb[3 * k + 1] = row[gCol] ?? 0;
      rawRgb[3 * k + 2] = row[bCol] ?? 0;
    }
    if (normals) {
      normals[3 * k] = row[nxCol] ?? 0;
      normals[3 * k + 1] = row[nyCol] ?? 0;
      normals[3 * k + 2] = row[nzCol] ?? 0;
    }
    for (const s of scalarCols) {
      rawScalars.get(s.key)![k] = row[s.col] ?? 0;
    }
  }

  const colors = rawRgb ? finalizeRgbNormalization(rawRgb, n) : undefined;
  return finalizePointCloud('xyz', options.unit ?? 'mm', positions, colors, normals, rawScalars, []);
}

// ---------------------------------------------------------------------------
// PTS (Leica / Cyclone ASCII point cloud)
// ---------------------------------------------------------------------------

/** Parse Leica PTS point cloud files (`pointCount` header followed by `X Y Z [I] [R G B] [Nx Ny Nz]`). */
export function parsePtsPointCloud(input: string | ArrayBuffer | Uint8Array, options: Pick<ParsePointCloudOptions, 'unit'> = {}): PointCloudParsed {
  const text = toText(input);
  const lines = text.split(/\r?\n/);
  const rows: number[][] = [];
  const warnings: string[] = [];
  let declaredTotal = 0;
  let blockRemaining: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const tokens = splitDataRow(trimmed);
    if (tokens.length === 1 && /^\d+$/.test(tokens[0])) {
      const blockCount = Number(tokens[0]);
      declaredTotal += blockCount;
      blockRemaining = blockCount;
      continue;
    }
    const nums = tokens.map(Number);
    if (nums.length < 3 || nums.some(v => !Number.isFinite(v))) {
      throw new PointCloudImportError('INVALID_FORMAT', `PTS: malformed point row at line ${i + 1}.`, 'pts');
    }
    rows.push(nums);
    if (blockRemaining !== null && blockRemaining > 0) blockRemaining--;
  }

  const n = rows.length;
  if (n === 0) throw new PointCloudImportError('EMPTY_INPUT', 'PTS: file contains no points.', 'pts');
  if (declaredTotal > 0 && declaredTotal !== n) {
    warnings.push(`PTS header declared ${declaredTotal} points; parsed ${n}.`);
  }

  const colCount = rows[0].length;
  const hasIntensity = colCount === 4 || colCount === 7 || colCount >= 10;
  const hasRgb = colCount === 6 || colCount === 7 || colCount >= 9;
  const hasNormals = colCount === 9 || colCount >= 10;

  const rgbOffset = colCount === 6 || colCount === 9 ? 3 : 4;
  const normOffset = colCount === 9 ? 6 : 7;

  const positions = new Float64Array(n * 3);
  const normals = hasNormals ? new Float32Array(n * 3) : undefined;
  const rawRgb = hasRgb ? new Array<number>(n * 3) : undefined;
  const rawScalars = new Map<string, Float32Array>();
  const intensity = hasIntensity ? new Float32Array(n) : undefined;
  if (intensity) rawScalars.set('intensity', intensity);

  for (let k = 0; k < n; k++) {
    const row = rows[k];
    positions[3 * k] = row[0] ?? 0;
    positions[3 * k + 1] = row[1] ?? 0;
    positions[3 * k + 2] = row[2] ?? 0;
    if (intensity) intensity[k] = row[3] ?? 0;
    if (rawRgb) {
      rawRgb[3 * k] = row[rgbOffset] ?? 0;
      rawRgb[3 * k + 1] = row[rgbOffset + 1] ?? 0;
      rawRgb[3 * k + 2] = row[rgbOffset + 2] ?? 0;
    }
    if (normals) {
      normals[3 * k] = row[normOffset] ?? 0;
      normals[3 * k + 1] = row[normOffset + 1] ?? 0;
      normals[3 * k + 2] = row[normOffset + 2] ?? 0;
    }
  }

  const colors = rawRgb ? finalizeRgbNormalization(rawRgb, n) : undefined;
  return finalizePointCloud('pts', options.unit ?? 'mm', positions, colors, normals, rawScalars, warnings);
}

// ---------------------------------------------------------------------------
// E57 (ASTM E2807 header, CRC page framing, XML prototype, bit-packed DataPackets)
// ---------------------------------------------------------------------------

const E57_MAGIC = [0x41, 0x53, 0x54, 0x4d, 0x2d, 0x45, 0x35, 0x37] as const;

let crc32cTable: Uint32Array | null = null;
function getCrc32cTable(): Uint32Array {
  if (crc32cTable) return crc32cTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? 0x82f63b78 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  crc32cTable = table;
  return table;
}

function crc32c(bytes: Uint8Array): number {
  const table = getCrc32cTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function e57PhysicalToLogicalOffset(physicalOffset: number, pageSize: number): number {
  const payload = pageSize - 4;
  const pageIndex = Math.floor(physicalOffset / pageSize);
  const inPage = physicalOffset % pageSize;
  return pageIndex * payload + Math.min(inPage, payload);
}

function e57ReadLogicalBytes(bytes: Uint8Array, physicalStart: number, logicalLength: number, pageSize: number): Uint8Array {
  const payloadSize = pageSize - 4;
  if (payloadSize <= 0) throw new PointCloudImportError('INVALID_HEADER', 'E57: invalid page size.', 'e57');
  if (
    !Number.isSafeInteger(physicalStart) || physicalStart < 0
    || !Number.isSafeInteger(logicalLength) || logicalLength < 0
    || logicalLength > bytes.byteLength
  ) {
    throw new PointCloudImportError('TRUNCATED_DATA', 'E57: logical stream bounds exceed file length.', 'e57');
  }
  const out = new Uint8Array(logicalLength);
  let written = 0;
  let phys = physicalStart;
  while (written < logicalLength) {
    const inPage = phys % pageSize;
    if (inPage >= payloadSize) {
      phys += pageSize - inPage;
      continue;
    }
    if (phys >= bytes.byteLength) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'E57: physical offset exceeded file length.', 'e57');
    }
    const avail = Math.min(payloadSize - inPage, bytes.byteLength - phys, logicalLength - written);
    out.set(bytes.subarray(phys, phys + avail), written);
    written += avail;
    phys += avail;
  }
  return out;
}

function readU64Number(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

function writeU64Number(view: DataView, offset: number, value: number): void {
  const lo = value >>> 0;
  const hi = Math.floor(value / 0x100000000) >>> 0;
  view.setUint32(offset, lo, true);
  view.setUint32(offset + 4, hi, true);
}

interface E57PrototypeField {
  readonly name: string;
  readonly kind: 'Float' | 'ScaledInteger' | 'Integer';
  readonly precision: 'single' | 'double';
  readonly minimum: number;
  readonly maximum: number;
  readonly scale: number;
  readonly offset: number;
  readonly bitsPerRecord: number;
}

interface E57ScanPose {
  readonly q: [number, number, number, number]; // w, x, y, z
  readonly t: [number, number, number];
}

interface E57Data3dMeta {
  readonly fileOffset: number;
  readonly recordCount: number;
  readonly fields: E57PrototypeField[];
  readonly pose?: E57ScanPose;
  readonly coordinateUnit?: PointCloudUnit;
  readonly hasUnsupportedCodec: boolean;
}

function parseXmlAttr(attrs: string, key: string): string | undefined {
  const m = new RegExp(`\\b${key}=["']([^"']*)["']`).exec(attrs);
  return m?.[1];
}

function extractXmlInnerText(block: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return m ? m[1].trim() : undefined;
}

function extractXmlNumber(block: string, tag: string, fallback: number): number {
  const raw = extractXmlInnerText(block, tag);
  if (raw === undefined) return fallback;
  if (raw === '') return Number.NaN;
  const n = Number(raw);
  return Number.isFinite(n) ? n : Number.NaN;
}

function bitsRequiredForRange(min: number, max: number): number {
  if (!(max > min)) return 0;
  const span = BigInt(Math.round(max)) - BigInt(Math.round(min));
  return span <= 0n ? 0 : span.toString(2).length;
}

function parseE57XmlMetadata(xml: string): E57Data3dMeta[] {
  const data3dBlock = /<data3D\b[^>]*>([\s\S]*?)<\/data3D>/i.exec(xml)?.[1];
  if (!data3dBlock) return [];

  const scans: E57Data3dMeta[] = [];
  const childRegex = /<vectorChild\b[^>]*>([\s\S]*?)<\/vectorChild>/gi;
  let scanMatch: RegExpExecArray | null;
  const blocks: string[] = [];
  while ((scanMatch = childRegex.exec(data3dBlock)) !== null) blocks.push(scanMatch[1]);
  if (blocks.length === 0) blocks.push(data3dBlock);

  for (const scanXml of blocks) {
    const pointsOpen = /<points\b([^>]*)>([\s\S]*?)<\/points>/i.exec(scanXml);
    if (!pointsOpen) continue;
    const fileOffset = Number(parseXmlAttr(pointsOpen[1], 'fileOffset'));
    const recordCount = Number(parseXmlAttr(pointsOpen[1], 'recordCount'));
    if (!Number.isFinite(fileOffset) || !Number.isInteger(recordCount) || recordCount < 0) continue;

    const pointsBody = pointsOpen[2];
    const codecsBlock = /<codecs\b[^>]*>([\s\S]*?)<\/codecs>/i.exec(pointsBody)?.[1];
    const hasUnsupportedCodec = !!(codecsBlock && /<vectorChild\b|<inputs\b/i.test(codecsBlock));

    const protoBlock = /<prototype\b[^>]*>([\s\S]*?)<\/prototype>/i.exec(pointsBody)?.[1];
    if (!protoBlock) continue;

    const fields: E57PrototypeField[] = [];
    const fieldRegex = /<([A-Za-z_][A-Za-z0-9_.:-]*)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
    let fm: RegExpExecArray | null;
    while ((fm = fieldRegex.exec(protoBlock)) !== null) {
      const tagName = fm[1];
      const attrs = fm[2] ?? '';
      const type = parseXmlAttr(attrs, 'type');
      if (type !== 'Float' && type !== 'ScaledInteger' && type !== 'Integer') continue;
      const precision = parseXmlAttr(attrs, 'precision') === 'double' ? 'double' : 'single';
      const minAttr = Number(parseXmlAttr(attrs, 'minimum'));
      const maxAttr = Number(parseXmlAttr(attrs, 'maximum'));
      const scaleAttr = Number(parseXmlAttr(attrs, 'scale'));
      const offsetAttr = Number(parseXmlAttr(attrs, 'offset'));
      const defaultMax = type === 'Integer' || type === 'ScaledInteger' ? 65535 : 1;
      const minimum = Number.isFinite(minAttr) ? minAttr : 0;
      const maximum = Number.isFinite(maxAttr) ? maxAttr : defaultMax;
      const scale = Number.isFinite(scaleAttr) ? scaleAttr : 1;
      const offset = Number.isFinite(offsetAttr) ? offsetAttr : 0;
      const bitsPerRecord = type === 'Float'
        ? (precision === 'double' ? 64 : 32)
        : bitsRequiredForRange(minimum, maximum);
      fields.push({ name: tagName, kind: type, precision, minimum, maximum, scale, offset, bitsPerRecord });
    }

    let pose: E57ScanPose | undefined;
    const poseBlock = /<pose\b[^>]*>([\s\S]*?)<\/pose>/i.exec(scanXml)?.[1];
    if (poseBlock) {
      const rot = /<rotation\b[^>]*>([\s\S]*?)<\/rotation>/i.exec(poseBlock)?.[1] ?? '';
      const trans = /<translation\b[^>]*>([\s\S]*?)<\/translation>/i.exec(poseBlock)?.[1] ?? '';
      pose = {
        q: [
          extractXmlNumber(rot, 'w', 1),
          extractXmlNumber(rot, 'x', 0),
          extractXmlNumber(rot, 'y', 0),
          extractXmlNumber(rot, 'z', 0),
        ],
        t: [
          extractXmlNumber(trans, 'x', 0),
          extractXmlNumber(trans, 'y', 0),
          extractXmlNumber(trans, 'z', 0),
        ],
      };
    }

    const rawUnit = extractXmlInnerText(scanXml, 'coordinateUnit');
    const coordinateUnit: PointCloudUnit | undefined =
      rawUnit === 'mm' || rawUnit === 'cm' || rawUnit === 'm' || rawUnit === 'in' || rawUnit === 'ft'
        ? rawUnit
        : undefined;

    scans.push({ fileOffset, recordCount, fields, pose, coordinateUnit, hasUnsupportedCodec });
  }

  return scans;
}

function readBitPackedUnsigned(buf: Uint8Array, bitOffset: number, bitWidth: number): number {
  if (bitWidth === 0) return 0;
  let value = 0;
  for (let b = 0; b < bitWidth; b++) {
    const bitPos = bitOffset + b;
    const byteIdx = bitPos >>> 3;
    if (byteIdx >= buf.length) return value;
    if ((buf[byteIdx] >>> (bitPos & 7)) & 1) {
      value += 2 ** b;
    }
  }
  return value;
}

function normalizeScanPose(pose: E57ScanPose | undefined): E57ScanPose | undefined {
  if (!pose) return undefined;
  const [w, qx, qy, qz] = pose.q;
  const [tx, ty, tz] = pose.t;
  if (
    !Number.isFinite(w) || !Number.isFinite(qx) || !Number.isFinite(qy) || !Number.isFinite(qz)
    || !Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)
  ) {
    throw new PointCloudImportError('INVALID_HEADER', 'E57: scan <pose> contains non-finite quaternion or translation values.', 'e57');
  }
  const norm = Math.hypot(w, qx, qy, qz);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    throw new PointCloudImportError('INVALID_HEADER', 'E57: scan <pose> rotation quaternion has zero norm.', 'e57');
  }
  return {
    q: [w / norm, qx / norm, qy / norm, qz / norm],
    t: [tx, ty, tz],
  };
}

function applyPose(x: number, y: number, z: number, pose: E57ScanPose | undefined): [number, number, number] {
  if (!pose) return [x, y, z];
  const [rawW, rawQx, rawQy, rawQz] = pose.q;
  const [offX, offY, offZ] = pose.t;
  if (
    !Number.isFinite(rawW) || !Number.isFinite(rawQx) || !Number.isFinite(rawQy) || !Number.isFinite(rawQz)
    || !Number.isFinite(offX) || !Number.isFinite(offY) || !Number.isFinite(offZ)
  ) {
    throw new PointCloudImportError('INVALID_HEADER', 'E57: scan <pose> contains non-finite values.', 'e57');
  }
  const norm = Math.hypot(rawW, rawQx, rawQy, rawQz);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    throw new PointCloudImportError('INVALID_HEADER', 'E57: scan <pose> rotation quaternion has zero norm.', 'e57');
  }
  const w = rawW / norm;
  const qx = rawQx / norm;
  const qy = rawQy / norm;
  const qz = rawQz / norm;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + w * tx + (qy * tz - qz * ty) + offX,
    y + w * ty + (qz * tx - qx * tz) + offY,
    z + w * tz + (qx * ty - qy * tx) + offZ,
  ];
}

function decodeE57BytestreamValues(
  stream: Uint8Array,
  field: E57PrototypeField,
  recordsInPacket: number,
): Float64Array {
  const out = new Float64Array(recordsInPacket);
  if (field.kind === 'Float') {
    const step = field.precision === 'double' ? 8 : 4;
    if (recordsInPacket * step > stream.byteLength) {
      throw new PointCloudImportError(
        'TRUNCATED_DATA',
        `E57: truncated Float bytestream for "${field.name}" (${stream.byteLength} bytes < ${recordsInPacket * step} required).`,
        'e57',
      );
    }
    const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
    for (let r = 0; r < recordsInPacket; r++) {
      out[r] = field.precision === 'double' ? view.getFloat64(r * step, true) : view.getFloat32(r * step, true);
    }
    return out;
  }
  const bits = field.bitsPerRecord;
  const requiredBytes = Math.ceil((recordsInPacket * bits) / 8);
  if (requiredBytes > stream.byteLength) {
    throw new PointCloudImportError(
      'TRUNCATED_DATA',
      `E57: truncated bit-packed bytestream for "${field.name}" (${stream.byteLength} bytes < ${requiredBytes} required).`,
      'e57',
    );
  }
  for (let r = 0; r < recordsInPacket; r++) {
    const stored = readBitPackedUnsigned(stream, r * bits, bits);
    const rawInt = field.minimum + stored;
    out[r] = field.kind === 'ScaledInteger' ? rawInt * field.scale + field.offset : rawInt;
  }
  return out;
}

/**
 * Parse ASTM E2807 `.e57` files (binary header, paged logical streams, XML `<prototype>`, scan `<pose>`,
 * Cartesian & spherical points, RGB, intensity, and arbitrary scalar channels), refusing unsupported codecs
 * cleanly with `PointCloudImportError('E57_UNSUPPORTED_VARIANT', ...)`.
 */
export function parseE57PointCloud(
  input: ArrayBuffer | Uint8Array,
  options: Pick<ParsePointCloudOptions, 'unit'> = {},
): PointCloudParsed {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 48) {
    throw new PointCloudImportError('INVALID_HEADER', 'E57: file shorter than 48-byte ASTM-E57 header.', 'e57');
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== E57_MAGIC[i]) {
      throw new PointCloudImportError('INVALID_FORMAT', 'E57: missing ASTM-E57 magic header.', 'e57');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = view.getUint32(8, true);
  const minor = view.getUint32(12, true);
  if (major !== 1 || minor !== 0) {
    throw new PointCloudImportError('E57_UNSUPPORTED_VARIANT', `E57: unsupported format version ${major}.${minor}.`, 'e57');
  }
  const filePhysicalLength = readU64Number(view, 16);
  const xmlPhysicalOffset = readU64Number(view, 24);
  const xmlLogicalLength = readU64Number(view, 32);
  const pageSize = readU64Number(view, 40);
  if (
    !Number.isSafeInteger(pageSize) || pageSize < 64
    || !Number.isSafeInteger(filePhysicalLength) || filePhysicalLength > bytes.byteLength
    || !Number.isSafeInteger(xmlPhysicalOffset) || xmlPhysicalOffset >= bytes.byteLength
  ) {
    throw new PointCloudImportError('TRUNCATED_DATA', 'E57: header offsets exceed file length or invalid pageSize.', 'e57');
  }

  const xmlBytes = e57ReadLogicalBytes(bytes, xmlPhysicalOffset, xmlLogicalLength, pageSize);
  const xmlText = utf8Decoder.decode(xmlBytes);
  const scans = parseE57XmlMetadata(xmlText);
  if (scans.length === 0) {
    throw new PointCloudImportError('INVALID_HEADER', 'E57: XML metadata contains no <data3D> point scans.', 'e57');
  }

  const scan = scans[0];
  if (scan.hasUnsupportedCodec) {
    throw new PointCloudImportError('E57_UNSUPPORTED_VARIANT', 'E57: CompressedVector declares an unsupported compression codec.', 'e57');
  }

  const fieldIndex = new Map<string, number>();
  for (let i = 0; i < scan.fields.length; i++) fieldIndex.set(scan.fields[i].name, i);
  const hasCartesian = fieldIndex.has('cartesianX') && fieldIndex.has('cartesianY') && fieldIndex.has('cartesianZ');
  const hasSpherical = fieldIndex.has('sphericalRange') && fieldIndex.has('sphericalAzimuth') && fieldIndex.has('sphericalElevation');
  if (!hasCartesian && !hasSpherical) {
    throw new PointCloudImportError('MISSING_COORDINATES', 'E57: prototype must include Cartesian XYZ or spherical coordinates.', 'e57');
  }

  const secHdrBytes = e57ReadLogicalBytes(bytes, scan.fileOffset, 32, pageSize);
  const secHdrView = new DataView(secHdrBytes.buffer, secHdrBytes.byteOffset, secHdrBytes.byteLength);
  if (secHdrBytes[0] !== 1) {
    throw new PointCloudImportError('INVALID_HEADER', `E57: expected CompressedVectorSectionHeader (id=1), found id=${secHdrBytes[0]}.`, 'e57');
  }
  const sectionLogicalLength = readU64Number(secHdrView, 8);
  const dataPhysicalOffset = readU64Number(secHdrView, 16);

  const headerLogicalLen = 32;
  const headerLogicalStart = e57PhysicalToLogicalOffset(scan.fileOffset, pageSize);
  const dataLogicalStart = e57PhysicalToLogicalOffset(dataPhysicalOffset, pageSize);
  const consumedForHeader = Math.max(headerLogicalLen, dataLogicalStart - headerLogicalStart);
  const packetStreamLength = Math.max(0, sectionLogicalLength - consumedForHeader);
  const packetBytes = e57ReadLogicalBytes(bytes, dataPhysicalOffset, packetStreamLength, pageSize);
  const packetView = new DataView(packetBytes.buffer, packetBytes.byteOffset, packetBytes.byteLength);

  const normalizedPose = normalizeScanPose(scan.pose);

  const n = scan.recordCount;
  if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(n * 3)) {
    throw new PointCloudImportError('TRUNCATED_DATA', `E57: invalid recordCount ${n}.`, 'e57');
  }
  const minBitsPerRecord = scan.fields.reduce(
    (sum, f) => sum + (f.kind === 'Float' ? (f.precision === 'double' ? 64 : 32) : f.bitsPerRecord),
    0,
  );
  if (n > 0) {
    if (minBitsPerRecord > 0) {
      const minRequiredBytes = Math.ceil((n * minBitsPerRecord) / 8);
      if (!Number.isFinite(minRequiredBytes) || minRequiredBytes > packetBytes.length) {
        throw new PointCloudImportError(
          'TRUNCATED_DATA',
          `E57: declared recordCount (${n}) requires at least ${minRequiredBytes} bytes, exceeding packet stream length (${packetBytes.length}).`,
          'e57',
        );
      }
    } else if (packetBytes.length < 6 + scan.fields.length * 2 || n > 1_000_000) {
      throw new PointCloudImportError(
        'TRUNCATED_DATA',
        `E57: declared recordCount (${n}) cannot be backed by zero-bit prototype fields in ${packetBytes.length}-byte packet stream.`,
        'e57',
      );
    }
  }

  const positions = new Float64Array(n * 3);
  const rField = fieldIndex.get('colorRed');
  const gField = fieldIndex.get('colorGreen');
  const bField = fieldIndex.get('colorBlue');
  const hasColors = rField !== undefined && gField !== undefined && bField !== undefined;
  const colors = hasColors ? new Uint8Array(n * 3) : undefined;

  const coordNames = new Set(['cartesianX', 'cartesianY', 'cartesianZ', 'sphericalRange', 'sphericalAzimuth', 'sphericalElevation', 'colorRed', 'colorGreen', 'colorBlue']);
  const rawScalars = new Map<string, Float32Array>();
  for (const field of scan.fields) {
    if (!coordNames.has(field.name)) rawScalars.set(field.name, new Float32Array(n));
  }

  let cursor = 0;
  let written = 0;
  while (cursor + 4 <= packetBytes.length && written < n) {
    const packetType = packetBytes[cursor];
    const packetFlags = packetBytes[cursor + 1];
    const packetLogicalLength = packetView.getUint16(cursor + 2, true) + 1;
    if (cursor + packetLogicalLength > packetBytes.length || packetLogicalLength < 4) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'E57: truncated CompressedVector packet.', 'e57');
    }
    if (packetType === 2 || packetType === 0) {
      cursor += packetLogicalLength;
      continue;
    }
    if (packetType !== 1) {
      throw new PointCloudImportError('E57_UNSUPPORTED_VARIANT', `E57: unknown packet type ${packetType}.`, 'e57');
    }
    if (packetFlags !== 0) {
      throw new PointCloudImportError('E57_UNSUPPORTED_VARIANT', `E57: compressed packet flags (0x${packetFlags.toString(16)}) are not supported.`, 'e57');
    }
    if (packetLogicalLength < 6) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'E57: DataPacket shorter than 6-byte header.', 'e57');
    }
    const streamCount = packetView.getUint16(cursor + 4, true);
    if (streamCount !== scan.fields.length) {
      throw new PointCloudImportError('INVALID_FORMAT', `E57: packet stream count ${streamCount} != prototype fields ${scan.fields.length}.`, 'e57');
    }
    const tableOffset = cursor + 6;
    const lengths: number[] = [];
    let dataCursor = tableOffset + streamCount * 2;
    if (dataCursor > cursor + packetLogicalLength) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'E57: DataPacket bytestream length table exceeds packet bounds.', 'e57');
    }
    let totalStreamBytes = 0;
    for (let s = 0; s < streamCount; s++) {
      const sz = packetView.getUint16(tableOffset + s * 2, true);
      lengths.push(sz);
      totalStreamBytes += sz;
    }
    if (dataCursor + totalStreamBytes > cursor + packetLogicalLength) {
      throw new PointCloudImportError('TRUNCATED_DATA', 'E57: bytestream exceeds DataPacket bounds.', 'e57');
    }

    // Validate capacity across ALL coordinate & attribute streams (Float + bit-packed Integer/ScaledInteger) (#3809)
    const remaining = n - written;
    let recordsInPacket = remaining;
    let minFloatCap = Number.POSITIVE_INFINITY;
    let maxFloatCap = -1;
    for (let s = 0; s < streamCount; s++) {
      const f = scan.fields[s];
      if (f.kind === 'Float') {
        const step = f.precision === 'double' ? 8 : 4;
        const cap = Math.floor(lengths[s] / step);
        if (cap < minFloatCap) minFloatCap = cap;
        if (cap > maxFloatCap) maxFloatCap = cap;
        if (cap < recordsInPacket) recordsInPacket = cap;
      } else if (f.bitsPerRecord > 0) {
        const cap = Math.floor((lengths[s] * 8) / f.bitsPerRecord);
        if (cap < recordsInPacket) recordsInPacket = cap;
      }
    }
    if (maxFloatCap >= 0 && (minFloatCap < maxFloatCap || recordsInPacket < Math.min(remaining, maxFloatCap))) {
      throw new PointCloudImportError(
        'TRUNCATED_DATA',
        'E57: truncated coordinate or attribute bytestream within DataPacket.',
        'e57',
      );
    }
    if (recordsInPacket <= 0) break;

    const decodedFields: Float64Array[] = [];
    for (let s = 0; s < streamCount; s++) {
      const sz = lengths[s];
      if (dataCursor + sz > cursor + packetLogicalLength) {
        throw new PointCloudImportError('TRUNCATED_DATA', 'E57: bytestream exceeds DataPacket bounds.', 'e57');
      }
      decodedFields.push(decodeE57BytestreamValues(packetBytes.subarray(dataCursor, dataCursor + sz), scan.fields[s], recordsInPacket));
      dataCursor += sz;
    }

    for (let r = 0; r < recordsInPacket && written < n; r++) {
      let lx = 0, ly = 0, lz = 0;
      if (hasCartesian) {
        lx = decodedFields[fieldIndex.get('cartesianX')!][r];
        ly = decodedFields[fieldIndex.get('cartesianY')!][r];
        lz = decodedFields[fieldIndex.get('cartesianZ')!][r];
      } else {
        const rng = decodedFields[fieldIndex.get('sphericalRange')!][r];
        const az = decodedFields[fieldIndex.get('sphericalAzimuth')!][r];
        const el = decodedFields[fieldIndex.get('sphericalElevation')!][r];
        if (!Number.isFinite(rng) || !Number.isFinite(az) || !Number.isFinite(el)) {
          throw new PointCloudImportError('INVALID_FORMAT', `E57: non-finite spherical coordinate at record ${written}.`, 'e57');
        }
        const cEl = Math.cos(el);
        lx = rng * cEl * Math.cos(az);
        ly = rng * cEl * Math.sin(az);
        lz = rng * Math.sin(el);
      }
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lz)) {
        throw new PointCloudImportError('INVALID_FORMAT', `E57: non-finite point coordinate at record ${written}.`, 'e57');
      }
      const [wx, wy, wz] = applyPose(lx, ly, lz, normalizedPose);
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) {
        throw new PointCloudImportError('INVALID_FORMAT', `E57: non-finite transformed coordinate at record ${written}.`, 'e57');
      }
      positions[3 * written] = wx;
      positions[3 * written + 1] = wy;
      positions[3 * written + 2] = wz;

      if (colors) {
        const normByte = (idx: number) => {
          const f = scan.fields[idx];
          const val = decodedFields[idx][r];
          if (!Number.isFinite(val)) return 0;
          const den = f.maximum - f.minimum;
          if (den > 1e-12 && f.maximum !== 255) {
            return Math.max(0, Math.min(255, Math.round(((val - f.minimum) / den) * 255)));
          }
          return plyColorByte(val, f.kind === 'Float' && f.maximum <= 1);
        };
        colors[3 * written] = normByte(rField!);
        colors[3 * written + 1] = normByte(gField!);
        colors[3 * written + 2] = normByte(bField!);
      }

      for (const [name, arr] of rawScalars) {
        const sIdx = fieldIndex.get(name)!;
        const val = decodedFields[sIdx][r];
        arr[written] = Number.isFinite(val) ? val : 0;
      }

      written++;
    }
    cursor += packetLogicalLength;
  }

  if (written !== n) {
    throw new PointCloudImportError('TRUNCATED_DATA', `E57: expected ${n} records, decoded ${written}.`, 'e57');
  }

  const warnings = scans.length > 1 ? [`E57 contains ${scans.length} scans; imported scan 1 (${n} points).`] : [];
  return finalizePointCloud('e57', options.unit ?? scan.coordinateUnit ?? 'm', positions, colors, undefined, rawScalars, warnings);
}

const E57_XML_TAG_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function sanitizeE57XmlFieldName(rawKey: string, usedNames: Set<string>): string {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new RangeError('encodeBinaryE57: scalar key must be a non-empty string.');
  }
  let sanitized = E57_XML_TAG_RE.test(trimmed)
    ? trimmed
    : trimmed.replace(/[^A-Za-z0-9_.-]+/g, '_');
  if (!/^[A-Za-z_]/.test(sanitized)) {
    sanitized = `_${sanitized}`;
  }
  let candidate = sanitized;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${sanitized}_${suffix++}`;
  }
  usedNames.add(candidate);
  return candidate;
}

/**
 * Encode points (in millimetres or source unit, converted cleanly to E57 metres by default) into an
 * ASTM E2807 binary paged `.e57` buffer with real CRC32C pages and XML `<prototype>`.
 */
export function encodeBinaryE57(input: {
  readonly positions: ArrayLike<number>;
  readonly colors?: ArrayLike<number>;
  readonly intensity?: ArrayLike<number>;
  readonly scalars?: Readonly<Record<string, ArrayLike<number>>>;
  readonly unit?: PointCloudUnit;
  readonly pageSize?: number;
}): Uint8Array {
  if (input.pageSize !== undefined && (!Number.isFinite(input.pageSize) || input.pageSize < 128)) {
    throw new RangeError(`encodeBinaryE57: pageSize must be a finite number >= 128 (received ${String(input.pageSize)}).`);
  }
  const n = Math.floor(input.positions.length / 3);
  const pageSize = Math.floor(input.pageSize ?? 1024);
  const payloadPerPage = pageSize - 4;
  const unit: PointCloudUnit = input.unit ?? 'm';
  const invScale = 1 / unitScaleToMM(unit);
  const useDouble = input.positions instanceof Float64Array;
  const coordPrecision = useDouble ? 'double' : 'single';
  const coordBytes = useDouble ? 8 : 4;

  const fieldDefs: { name: string; tagXml: string; bytesPerRecord: number; pack(dst: DataView, dstRec: number, srcRec: number): void }[] = [
    {
      name: 'cartesianX',
      tagXml: `<cartesianX type="Float" precision="${coordPrecision}"/>`,
      bytesPerRecord: coordBytes,
      pack: useDouble
        ? (d, r, s) => d.setFloat64(r * 8, input.positions[3 * s] * invScale, true)
        : (d, r, s) => d.setFloat32(r * 4, input.positions[3 * s] * invScale, true),
    },
    {
      name: 'cartesianY',
      tagXml: `<cartesianY type="Float" precision="${coordPrecision}"/>`,
      bytesPerRecord: coordBytes,
      pack: useDouble
        ? (d, r, s) => d.setFloat64(r * 8, input.positions[3 * s + 1] * invScale, true)
        : (d, r, s) => d.setFloat32(r * 4, input.positions[3 * s + 1] * invScale, true),
    },
    {
      name: 'cartesianZ',
      tagXml: `<cartesianZ type="Float" precision="${coordPrecision}"/>`,
      bytesPerRecord: coordBytes,
      pack: useDouble
        ? (d, r, s) => d.setFloat64(r * 8, input.positions[3 * s + 2] * invScale, true)
        : (d, r, s) => d.setFloat32(r * 4, input.positions[3 * s + 2] * invScale, true),
    },
  ];
  if (input.colors && input.colors.length >= n * 3) {
    fieldDefs.push(
      { name: 'colorRed', tagXml: '<colorRed type="Integer" minimum="0" maximum="255"/>', bytesPerRecord: 1, pack: (d, r, s) => d.setUint8(r, input.colors![3 * s]) },
      { name: 'colorGreen', tagXml: '<colorGreen type="Integer" minimum="0" maximum="255"/>', bytesPerRecord: 1, pack: (d, r, s) => d.setUint8(r, input.colors![3 * s + 1]) },
      { name: 'colorBlue', tagXml: '<colorBlue type="Integer" minimum="0" maximum="255"/>', bytesPerRecord: 1, pack: (d, r, s) => d.setUint8(r, input.colors![3 * s + 2]) },
    );
  }
  if (input.intensity && input.intensity.length >= n) {
    fieldDefs.push({ name: 'intensity', tagXml: '<intensity type="Float" precision="single"/>', bytesPerRecord: 4, pack: (d, r, s) => d.setFloat32(r * 4, input.intensity![s], true) });
  }
  if (input.scalars) {
    const usedFieldNames = new Set(fieldDefs.map(f => f.name));
    usedFieldNames.add('intensity');
    for (const [k, vals] of Object.entries(input.scalars)) {
      if (k === 'intensity' || vals.length < n) continue;
      const xmlName = sanitizeE57XmlFieldName(k, usedFieldNames);
      fieldDefs.push({ name: xmlName, tagXml: `<${xmlName} type="Float" precision="single"/>`, bytesPerRecord: 4, pack: (d, r, s) => d.setFloat32(r * 4, vals[s], true) });
    }
  }

  const streamCount = fieldDefs.length;
  const pktHdrLen = 6 + streamCount * 2;
  const maxBytesPerRec = fieldDefs.reduce((s, f) => s + f.bytesPerRecord, 0);
  const maxRecPerPacket = Math.max(1, Math.min(2048, Math.floor((65000 - pktHdrLen) / maxBytesPerRec)));

  const packetChunks: Uint8Array[] = [];
  for (let start = 0; start < n || (n === 0 && start === 0); start += maxRecPerPacket) {
    const count = Math.min(maxRecPerPacket, n - start);
    const bodyBytes = fieldDefs.reduce((s, f) => s + f.bytesPerRecord * count, 0);
    const pktLen = pktHdrLen + bodyBytes;
    const pkt = new Uint8Array(pktLen);
    const dv = new DataView(pkt.buffer);
    pkt[0] = 1;
    pkt[1] = 0;
    dv.setUint16(2, pktLen - 1, true);
    dv.setUint16(4, streamCount, true);
    let streamOff = pktHdrLen;
    for (let fIdx = 0; fIdx < streamCount; fIdx++) {
      const f = fieldDefs[fIdx];
      const len = f.bytesPerRecord * count;
      dv.setUint16(6 + fIdx * 2, len, true);
      const subView = new DataView(pkt.buffer, streamOff, len);
      for (let r = 0; r < count; r++) f.pack(subView, r, start + r);
      streamOff += len;
    }
    packetChunks.push(pkt);
    if (n === 0) break;
  }

  const logicalStreamStart = Math.ceil(48 / payloadPerPage) * payloadPerPage;
  const secHdrLen = 32;
  const packetsLen = packetChunks.reduce((s, p) => s + p.length, 0);
  const sectionLogicalLen = secHdrLen + packetsLen;
  const dataPhysicalOffset = (() => {
    const L = logicalStreamStart + secHdrLen;
    return Math.floor(L / payloadPerPage) * pageSize + (L % payloadPerPage);
  })();
  const sectionFileOffset = (() => {
    const L = logicalStreamStart;
    return Math.floor(L / payloadPerPage) * pageSize + (L % payloadPerPage);
  })();

  const xmlStartLogical = logicalStreamStart + sectionLogicalLen;
  const xmlPhysicalOffset = Math.floor(xmlStartLogical / payloadPerPage) * pageSize + (xmlStartLogical % payloadPerPage);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<e57Root type="Structure">\n  <formatName type="String">ASTM E57 3D Imaging Data File</formatName>\n  <versionMajor type="Integer">1</versionMajor>\n  <versionMinor type="Integer">0</versionMinor>\n  <data3D type="Vector">\n    <vectorChild type="Structure">\n      <coordinateUnit type="String">${unit}</coordinateUnit>\n      <points type="CompressedVector" fileOffset="${sectionFileOffset}" recordCount="${n}">\n        <prototype type="Structure">\n          ${fieldDefs.map(f => f.tagXml).join('\n          ')}\n        </prototype>\n      </points>\n    </vectorChild>\n  </data3D>\n</e57Root>\n`;
  const xmlBytes = utf8Encoder.encode(xml);
  const totalLogical = xmlStartLogical + xmlBytes.length;
  const totalPages = Math.ceil(totalLogical / payloadPerPage);
  const filePhysicalLength = totalPages * pageSize;

  const logicalAll = new Uint8Array(totalPages * payloadPerPage);
  const hdrView = new DataView(logicalAll.buffer, 0, 48);
  logicalAll.set(E57_MAGIC, 0);
  hdrView.setUint32(8, 1, true);
  hdrView.setUint32(12, 0, true);
  writeU64Number(hdrView, 16, filePhysicalLength);
  writeU64Number(hdrView, 24, xmlPhysicalOffset);
  writeU64Number(hdrView, 32, xmlBytes.length);
  writeU64Number(hdrView, 40, pageSize);

  const secView = new DataView(logicalAll.buffer, logicalStreamStart, 32);
  logicalAll[logicalStreamStart] = 1;
  writeU64Number(secView, 8, sectionLogicalLen);
  writeU64Number(secView, 16, dataPhysicalOffset);
  writeU64Number(secView, 24, 0);

  let writePtr = logicalStreamStart + secHdrLen;
  for (const chunk of packetChunks) {
    logicalAll.set(chunk, writePtr);
    writePtr += chunk.length;
  }
  logicalAll.set(xmlBytes, xmlStartLogical);

  const out = new Uint8Array(filePhysicalLength);
  for (let p = 0; p < totalPages; p++) {
    const src = logicalAll.subarray(p * payloadPerPage, (p + 1) * payloadPerPage);
    const dstStart = p * pageSize;
    out.set(src, dstStart);
    const sum = crc32c(out.subarray(dstStart, dstStart + payloadPerPage));
    new DataView(out.buffer, dstStart + payloadPerPage, 4).setUint32(0, sum, true);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Unified entrypoints
// ---------------------------------------------------------------------------

export function detectPointCloudFormat(input: string | ArrayBuffer | Uint8Array, filename?: string): PointCloudFormat | null {
  if (filename) {
    const ext = filename.trim().toLowerCase().split('.').pop();
    if (ext === 'ply') return 'ply';
    if (ext === 'xyz' || ext === 'csv' || ext === 'txt' || ext === 'asc') return 'xyz';
    if (ext === 'pts') return 'pts';
    if (ext === 'e57') return 'e57';
  }
  const bytes = toUint8Array(input);
  if (bytes.length >= 8 && E57_MAGIC.every((b, i) => bytes[i] === b)) return 'e57';
  const head = utf8Decoder.decode(bytes.subarray(0, Math.min(64, bytes.length))).trimStart().toLowerCase();
  if (head.startsWith('ply')) return 'ply';
  const lines = head.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length >= 2 && /^\d+$/.test(lines[0]) && splitDataRow(lines[1]).length >= 3) return 'pts';
  if (lines.length >= 1) return 'xyz';
  return null;
}

/** Auto-detect and parse PLY (ASCII/binary LE/BE), XYZ/CSV, PTS, or E57 point cloud data. */
export function readPointCloud(input: string | ArrayBuffer | Uint8Array, options: ParsePointCloudOptions = {}): PointCloudParsed {
  const format = options.format ?? detectPointCloudFormat(input, options.filename);
  if (!format) {
    throw new PointCloudImportError('INVALID_FORMAT', 'Unable to detect point cloud format (.ply, .xyz/.csv, .pts, .e57).');
  }
  switch (format) {
    case 'ply': return parsePlyPointCloud(input, options);
    case 'xyz': return parseXyzPointCloud(input, options);
    case 'pts': return parsePtsPointCloud(input, options);
    case 'e57': return parseE57PointCloud(toUint8Array(input), options);
  }
}

/** Build a spatial octree ready for scan-point picking and nearest-neighbor snapping. */
export function indexPointCloud(cloud: Pick<PointCloudParsed, 'positions' | 'bounds'>): PointCloudOctree {
  return buildPointCloudOctree(cloud.positions, { bounds: cloud.bounds });
}
