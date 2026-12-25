/**
 * Pure-TS WebAssembly binary verifier, static inspector & fuel/stack/memory instrumenter (#3873).
 *
 * Zero external runtime dependencies — safe in Node, browsers, and Web Workers.
 * Operates strictly on raw `.wasm` bytes BEFORE `WebAssembly.compile`:
 * - Rejects `start` sections (zero auto-execution on module instantiation).
 * - Rejects forbidden host imports (no WASI, no sockets, no ambient `env`, no spoofed meter imports).
 * - Enforces linear memory page caps statically AND dynamically around every `memory.grow`.
 * - Instruments every function prologue, loop, block, branch, and return/end with deterministic
 *   fuel (`__barocss_meter.tick`) and call-stack depth (`enter`/`exit`) metering so infinite loops,
 *   deep recursion, or memory bombs terminate immediately with structured typed errors.
 */

export const WASM_PAGE_BYTES = 65_536;
export const MAX_WASM_TABLE_ELEMENTS = 4096;
/** Proportional bulk-memory/table fuel rate: 1 fuel unit per 64 bytes/elements (ceil(len / 64)). */
export const WASM_BULK_FUEL_BYTES_PER_UNIT = 64;
const INJECTED_METER_IMPORT_COUNT = 5;

export const ALLOWED_HOST_IMPORT_MODULE = 'barocss_host';
export const INTERNAL_METER_IMPORT_MODULE = '__barocss_meter';

export const ALLOWED_HOST_IMPORT_FUNCTIONS: ReadonlySet<string> = new Set([
  'commands_run',
  'read_input',
  'write_output',
  'log',
]);

export type WasmPluginErrorCode =
  | 'invalid_archive'
  | 'invalid_manifest'
  | 'forbidden_permission'
  | 'missing_permission'
  | 'approval_required'
  | 'hash_mismatch'
  | 'budget_exceeded'
  | 'fuel_exceeded'
  | 'memory_exceeded'
  | 'stack_exceeded'
  | 'command_limit_exceeded'
  | 'invalid_wasm'
  | 'forbidden_import'
  | 'wasm_trap'
  | 'transaction_poisoned'
  | 'evaluation_failed'
  | 'path_denied'
  | 'input_invalid';

export class WasmPluginError extends Error {
  readonly code: WasmPluginErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: WasmPluginErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'WasmPluginError';
    this.code = code;
    if (details !== undefined) {
      this.details = Object.freeze({ ...details });
    }
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export interface WasmImportSummary {
  readonly module: string;
  readonly name: string;
  readonly kind: 'func' | 'table' | 'memory' | 'global';
  readonly typeIndex?: number;
}

export interface WasmExportSummary {
  readonly name: string;
  readonly kind: 'func' | 'table' | 'memory' | 'global';
  readonly index: number;
}

export interface WasmStaticSummary {
  readonly byteLength: number;
  readonly imports: readonly WasmImportSummary[];
  readonly exports: readonly WasmExportSummary[];
  readonly definedFunctionCount: number;
  readonly memoryCount: number;
  readonly initialMemoryPages: number;
  readonly declaredMaxMemoryPages: number | null;
  readonly hasStartSection: boolean;
}

export interface WasmStaticInspectionOptions {
  readonly maxMemoryPages: number;
  readonly maxModuleBytes?: number;
  readonly maxTableElements?: number;
}

// ── Binary Reader & LEB128 Helpers ──

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_ENCODER = new TextEncoder();

class WasmReader {
  pos = 0;
  readonly bytes: Uint8Array;
  readonly end: number;

  constructor(bytes: Uint8Array, start = 0, end = bytes.byteLength) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  remaining(): number {
    return this.end - this.pos;
  }

  readByte(): number {
    if (this.pos >= this.end) {
      throw new WasmPluginError('invalid_wasm', 'Unexpected end of WebAssembly binary');
    }
    return this.bytes[this.pos++];
  }

  readBytes(len: number): Uint8Array {
    if (len < 0 || this.pos + len > this.end) {
      throw new WasmPluginError('invalid_wasm', 'WebAssembly section or payload truncated');
    }
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readU32(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      const byte = this.readByte();
      if (i === 4 && (byte & 0xf0) !== 0) {
        throw new WasmPluginError('invalid_wasm', 'Invalid u32 LEB128 encoding');
      }
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result >>> 0;
      }
      shift += 7;
    }
    throw new WasmPluginError('invalid_wasm', 'Overlong u32 LEB128 encoding');
  }

  readI32(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      const byte = this.readByte();
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) {
          result |= (~0) << shift;
        }
        return result | 0;
      }
    }
    throw new WasmPluginError('invalid_wasm', 'Overlong i32 LEB128 encoding');
  }

  skipI64(): void {
    for (let i = 0; i < 10; i++) {
      const byte = this.readByte();
      if ((byte & 0x80) === 0) return;
    }
    throw new WasmPluginError('invalid_wasm', 'Overlong i64 LEB128 encoding');
  }

  skipS33(): void {
    for (let i = 0; i < 5; i++) {
      const byte = this.readByte();
      if ((byte & 0x80) === 0) return;
    }
    throw new WasmPluginError('invalid_wasm', 'Overlong s33 blocktype encoding');
  }

  readName(): string {
    const len = this.readU32();
    const raw = this.readBytes(len);
    try {
      return UTF8_DECODER.decode(raw);
    } catch {
      throw new WasmPluginError('invalid_wasm', 'Invalid UTF-8 string in WebAssembly binary');
    }
  }
}

export function encodeU32(value: number): Uint8Array {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return new Uint8Array(out);
}

export function encodeI32(value: number): Uint8Array {
  const out: number[] = [];
  let v = value | 0;
  while (true) {
    const byte = v & 0x7f;
    v >>= 7;
    const done = (v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0);
    out.push(done ? byte : (byte | 0x80));
    if (done) break;
  }
  return new Uint8Array(out);
}

export function encodeName(text: string): Uint8Array {
  const utf8 = UTF8_ENCODER.encode(text);
  const len = encodeU32(utf8.byteLength);
  const out = new Uint8Array(len.byteLength + utf8.byteLength);
  out.set(len, 0);
  out.set(utf8, len.byteLength);
  return out;
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function encodeSection(sectionId: number, payload: Uint8Array): Uint8Array {
  const len = encodeU32(payload.byteLength);
  const out = new Uint8Array(1 + len.byteLength + payload.byteLength);
  out[0] = sectionId;
  out.set(len, 1);
  out.set(payload, 1 + len.byteLength);
  return out;
}

// ── Section Parsing ──

interface RawSection {
  readonly id: number;
  readonly payload: Uint8Array;
}

function parseRawSections(bytes: Uint8Array): RawSection[] {
  if (bytes.byteLength < 8) {
    throw new WasmPluginError('invalid_wasm', 'WebAssembly binary is shorter than 8-byte header');
  }
  if (
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x00 ||
    bytes[6] !== 0x00 ||
    bytes[7] !== 0x00
  ) {
    throw new WasmPluginError('invalid_wasm', 'Invalid WebAssembly magic header or unsupported version (expected v1)');
  }

  const r = new WasmReader(bytes, 8, bytes.byteLength);
  const sections: RawSection[] = [];
  let lastNonCustomId = 0;
  // Section order in WebAssembly spec: 1,2,3,4,5,6,7,8,9,12,10,11 (DataCount=12 precedes Code=10).
  const orderOf = (id: number): number => (id === 12 ? 9.5 : id);

  while (r.remaining() > 0) {
    const id = r.readByte();
    if (id > 12) {
      throw new WasmPluginError('invalid_wasm', `Unsupported WebAssembly section id ${id}`);
    }
    const size = r.readU32();
    const payload = r.readBytes(size);
    if (id !== 0) {
      const ord = orderOf(id);
      if (ord <= lastNonCustomId) {
        throw new WasmPluginError('invalid_wasm', `Out-of-order or duplicate WebAssembly section id ${id}`);
      }
      lastNonCustomId = ord;
    }
    sections.push({ id, payload });
  }
  return sections;
}

function readLimits(r: WasmReader): { flags: number; initial: number; max: number | null } {
  const flags = r.readByte();
  if (flags === 0x00) {
    return { flags, initial: r.readU32(), max: null };
  }
  if (flags === 0x01) {
    const initial = r.readU32();
    const max = r.readU32();
    if (max < initial) {
      throw new WasmPluginError('invalid_wasm', `Invalid limits: max (${max}) < initial (${initial})`);
    }
    return { flags, initial, max };
  }
  throw new WasmPluginError('invalid_wasm', `Unsupported or shared limits flags 0x${flags.toString(16)}`);
}

function readValType(r: WasmReader): number {
  const b = r.readByte();
  if (b !== 0x7f && b !== 0x7e && b !== 0x7d && b !== 0x7c && b !== 0x70 && b !== 0x6f) {
    throw new WasmPluginError('invalid_wasm', `Unsupported WebAssembly value type 0x${b.toString(16)}`);
  }
  return b;
}

function skipValType(r: WasmReader): void {
  readValType(r);
}

/** Encodes a non-negative type index as signed LEB128 (s33) for Wasm blocktype immediates. */
function encodeS33(value: number): Uint8Array {
  const out: number[] = [];
  let v = value;
  while (true) {
    const byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v === 0 && (byte & 0x40) === 0) {
      out.push(byte);
      break;
    }
    out.push(byte | 0x80);
  }
  return new Uint8Array(out);
}

function parseTypeSectionResults(payload: Uint8Array): Uint8Array[] {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const resultsByType: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const form = r.readByte();
    if (form !== 0x60) {
      throw new WasmPluginError('invalid_wasm', `Unsupported WebAssembly type form 0x${form.toString(16)}`);
    }
    const paramCount = r.readU32();
    for (let p = 0; p < paramCount; p++) skipValType(r);
    const resultCount = r.readU32();
    const results = new Uint8Array(resultCount);
    for (let k = 0; k < resultCount; k++) results[k] = readValType(r);
    resultsByType.push(results);
  }
  return resultsByType;
}

function parseFunctionSectionTypeIndices(payload: Uint8Array): number[] {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const typeIndices: number[] = [];
  for (let i = 0; i < count; i++) {
    typeIndices.push(r.readU32());
  }
  return typeIndices;
}

function parseImportSection(payload: Uint8Array): WasmImportSummary[] {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const imports: WasmImportSummary[] = [];
  for (let i = 0; i < count; i++) {
    const module = r.readName();
    const name = r.readName();
    const kindByte = r.readByte();
    if (kindByte === 0x00) {
      const typeIndex = r.readU32();
      imports.push({ module, name, kind: 'func', typeIndex });
    } else if (kindByte === 0x01) {
      r.readByte(); // reftype
      readLimits(r);
      imports.push({ module, name, kind: 'table' });
    } else if (kindByte === 0x02) {
      readLimits(r);
      imports.push({ module, name, kind: 'memory' });
    } else if (kindByte === 0x03) {
      skipValType(r);
      r.readByte(); // mutability
      imports.push({ module, name, kind: 'global' });
    } else {
      throw new WasmPluginError('invalid_wasm', `Invalid import kind 0x${kindByte.toString(16)}`);
    }
  }
  if (r.remaining() !== 0) {
    throw new WasmPluginError('invalid_wasm', 'Trailing bytes in WebAssembly import section');
  }
  return imports;
}

function parseExportSection(payload: Uint8Array): WasmExportSummary[] {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const exports: WasmExportSummary[] = [];
  const kindNames = ['func', 'table', 'memory', 'global'] as const;
  for (let i = 0; i < count; i++) {
    const name = r.readName();
    const kindByte = r.readByte();
    if (kindByte > 3) {
      throw new WasmPluginError('invalid_wasm', `Invalid export kind 0x${kindByte.toString(16)}`);
    }
    const index = r.readU32();
    exports.push({ name, kind: kindNames[kindByte], index });
  }
  if (r.remaining() !== 0) {
    throw new WasmPluginError('invalid_wasm', 'Trailing bytes in WebAssembly export section');
  }
  return exports;
}

function parseMemorySection(payload: Uint8Array): Array<{ initial: number; max: number | null }> {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const memories: Array<{ initial: number; max: number | null }> = [];
  for (let i = 0; i < count; i++) {
    const lim = readLimits(r);
    memories.push({ initial: lim.initial, max: lim.max });
  }
  if (r.remaining() !== 0) {
    throw new WasmPluginError('invalid_wasm', 'Trailing bytes in WebAssembly memory section');
  }
  return memories;
}

function validateAndClampTableSection(
  payload: Uint8Array,
  maxTableElements: number,
): Uint8Array {
  const r = new WasmReader(payload);
  const count = r.readU32();
  if (count > 8) {
    throw new WasmPluginError('budget_exceeded', `WASM table count (${count}) exceeds safety cap (8)`);
  }
  const out: Uint8Array[] = [encodeU32(count)];
  for (let i = 0; i < count; i++) {
    const refType = r.readByte();
    if (refType !== 0x70 && refType !== 0x6f) {
      throw new WasmPluginError('invalid_wasm', `Unsupported WASM table reference type 0x${refType.toString(16)}`);
    }
    const lim = readLimits(r);
    if (lim.initial > maxTableElements) {
      throw new WasmPluginError(
        'memory_exceeded',
        `WASM table initial size (${lim.initial}) exceeds safety cap (${maxTableElements} elements)`,
        { tableIndex: i, initialElements: lim.initial, maxTableElements },
      );
    }
    const cappedMax = lim.max === null ? maxTableElements : Math.min(lim.max, maxTableElements);
    out.push(new Uint8Array([refType, 0x01]), encodeU32(lim.initial), encodeU32(cappedMax));
  }
  if (r.remaining() !== 0) {
    throw new WasmPluginError('invalid_wasm', 'Trailing bytes in WebAssembly table section');
  }
  return concatBytes(out);
}

/**
 * Statically inspect and policy-check a raw `.wasm` binary WITHOUT compiling or executing it.
 */
export function inspectWasmModuleStatic(
  wasmBytes: Uint8Array,
  options: WasmStaticInspectionOptions,
): WasmStaticSummary {
  if (!(wasmBytes instanceof Uint8Array) || wasmBytes.byteLength === 0) {
    throw new WasmPluginError('invalid_wasm', 'WASM module bytes must be a non-empty Uint8Array');
  }
  if (options.maxModuleBytes !== undefined && wasmBytes.byteLength > options.maxModuleBytes) {
    throw new WasmPluginError(
      'budget_exceeded',
      `WASM module size (${wasmBytes.byteLength} bytes) exceeds hard ceiling (${options.maxModuleBytes} bytes)`,
      { byteLength: wasmBytes.byteLength, maxModuleBytes: options.maxModuleBytes },
    );
  }
  if (!Number.isInteger(options.maxMemoryPages) || options.maxMemoryPages < 1) {
    throw new WasmPluginError('budget_exceeded', `Invalid maxMemoryPages (${options.maxMemoryPages})`);
  }

  const sections = parseRawSections(wasmBytes);
  let imports: WasmImportSummary[] = [];
  let exports: WasmExportSummary[] = [];
  let definedFunctionCount = 0;
  let memories: Array<{ initial: number; max: number | null }> = [];
  let hasStartSection = false;

  const maxTableElements = options.maxTableElements ?? MAX_WASM_TABLE_ELEMENTS;
  for (const sec of sections) {
    if (sec.id === 2) {
      imports = parseImportSection(sec.payload);
    } else if (sec.id === 3) {
      const r = new WasmReader(sec.payload);
      definedFunctionCount = r.readU32();
    } else if (sec.id === 4) {
      validateAndClampTableSection(sec.payload, maxTableElements);
    } else if (sec.id === 5) {
      memories = parseMemorySection(sec.payload);
    } else if (sec.id === 7) {
      exports = parseExportSection(sec.payload);
    } else if (sec.id === 8) {
      hasStartSection = true;
    }
  }

  if (hasStartSection) {
    throw new WasmPluginError(
      'invalid_wasm',
      'WASM start section is forbidden in sandboxed plugins (modules must not execute code on instantiation)',
    );
  }

  for (const imp of imports) {
    if (imp.module === INTERNAL_METER_IMPORT_MODULE) {
      throw new WasmPluginError(
        'forbidden_import',
        `WASM module must not import reserved metering namespace "${INTERNAL_METER_IMPORT_MODULE}"`,
        { module: imp.module, name: imp.name },
      );
    }
    if (imp.module !== ALLOWED_HOST_IMPORT_MODULE) {
      throw new WasmPluginError(
        'forbidden_import',
        `Forbidden WASM import "${imp.module}.${imp.name}" (only sandboxed "${ALLOWED_HOST_IMPORT_MODULE}" imports are permitted; WASI/net/ambient imports are blocked)`,
        { module: imp.module, name: imp.name, kind: imp.kind },
      );
    }
    if (imp.kind !== 'func') {
      throw new WasmPluginError(
        'forbidden_import',
        `Non-function import "${imp.module}.${imp.name}" (${imp.kind}) is forbidden`,
        { module: imp.module, name: imp.name, kind: imp.kind },
      );
    }
    if (!ALLOWED_HOST_IMPORT_FUNCTIONS.has(imp.name)) {
      throw new WasmPluginError(
        'forbidden_import',
        `Unknown host import "${imp.module}.${imp.name}" is not in the sandboxed host contract`,
        { module: imp.module, name: imp.name },
      );
    }
  }

  if (memories.length > 1) {
    throw new WasmPluginError(
      'invalid_wasm',
      `Multi-memory WASM modules (${memories.length} memories) are not permitted in sandboxed plugins`,
    );
  }

  const initialMemoryPages = memories.length === 1 ? memories[0].initial : 0;
  const declaredMaxMemoryPages = memories.length === 1 ? memories[0].max : null;

  if (initialMemoryPages > options.maxMemoryPages) {
    throw new WasmPluginError(
      'memory_exceeded',
      `WASM initial memory (${initialMemoryPages} pages = ${((initialMemoryPages * WASM_PAGE_BYTES) / (1024 * 1024)).toFixed(2)} MiB) exceeds approved ceiling (${options.maxMemoryPages} pages)`,
      { initialMemoryPages, maxMemoryPages: options.maxMemoryPages },
    );
  }

  return Object.freeze({
    byteLength: wasmBytes.byteLength,
    imports: Object.freeze(imports),
    exports: Object.freeze(exports),
    definedFunctionCount,
    memoryCount: memories.length,
    initialMemoryPages,
    declaredMaxMemoryPages,
    hasStartSection,
  });
}

// ── Bytecode Instrumentation ──

function emitCall(funcIdx: number): Uint8Array {
  return concatBytes([new Uint8Array([0x10]), encodeU32(funcIdx)]);
}

function emitFuelCharge(tickFuncIdx: number, cost: number): Uint8Array {
  return concatBytes([new Uint8Array([0x41]), encodeI32(Math.max(1, cost | 0)), emitCall(tickFuncIdx)]);
}

function remapFuncIdx(idx: number, origImportedFuncs: number, injectedCount: number): number {
  return idx >= origImportedFuncs ? idx + injectedCount : idx;
}

/**
 * Rewrites a constant init expression (used in Global / Element / Data sections) to remap `ref.func`.
 */
function rewriteConstExpr(r: WasmReader, origImportedFuncs: number, injectedCount: number): Uint8Array {
  const out: Uint8Array[] = [];
  while (true) {
    const start = r.pos;
    const op = r.readByte();
    if (op === 0x0b) {
      out.push(new Uint8Array([0x0b]));
      break;
    }
    if (op === 0x41) {
      r.readI32();
      out.push(r.bytes.subarray(start, r.pos));
    } else if (op === 0x42) {
      r.skipI64();
      out.push(r.bytes.subarray(start, r.pos));
    } else if (op === 0x43) {
      r.readBytes(4);
      out.push(r.bytes.subarray(start, r.pos));
    } else if (op === 0x44) {
      r.readBytes(8);
      out.push(r.bytes.subarray(start, r.pos));
    } else if (op === 0x23) {
      r.readU32();
      out.push(r.bytes.subarray(start, r.pos));
    } else if (op === 0xd0) {
      r.readByte();
      out.push(r.bytes.subarray(start, r.pos));
    } else if (op === 0xd2) {
      const fIdx = r.readU32();
      out.push(new Uint8Array([0xd2]), encodeU32(remapFuncIdx(fIdx, origImportedFuncs, injectedCount)));
    } else {
      throw new WasmPluginError('invalid_wasm', `Unsupported constant expression opcode 0x${op.toString(16)}`);
    }
  }
  return concatBytes(out);
}

function rewriteGlobalSection(payload: Uint8Array, origImportedFuncs: number, injectedCount: number): Uint8Array {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const out: Uint8Array[] = [encodeU32(count)];
  for (let i = 0; i < count; i++) {
    const typeAndMut = r.readBytes(2);
    out.push(typeAndMut);
    out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
  }
  return concatBytes(out);
}

function rewriteExportSection(payload: Uint8Array, origImportedFuncs: number, injectedCount: number): Uint8Array {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const out: Uint8Array[] = [encodeU32(count)];
  for (let i = 0; i < count; i++) {
    const name = r.readName();
    const kind = r.readByte();
    const idx = r.readU32();
    const mapped = kind === 0x00 ? remapFuncIdx(idx, origImportedFuncs, injectedCount) : idx;
    out.push(encodeName(name), new Uint8Array([kind]), encodeU32(mapped));
  }
  return concatBytes(out);
}

function rewriteElementSection(payload: Uint8Array, origImportedFuncs: number, injectedCount: number): Uint8Array {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const out: Uint8Array[] = [encodeU32(count)];
  for (let i = 0; i < count; i++) {
    const flags = r.readU32();
    out.push(encodeU32(flags));
    if (flags === 0) {
      out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      const vecLen = r.readU32();
      out.push(encodeU32(vecLen));
      for (let j = 0; j < vecLen; j++) {
        out.push(encodeU32(remapFuncIdx(r.readU32(), origImportedFuncs, injectedCount)));
      }
    } else if (flags === 1 || flags === 3) {
      out.push(new Uint8Array([r.readByte()])); // elemkind
      const vecLen = r.readU32();
      out.push(encodeU32(vecLen));
      for (let j = 0; j < vecLen; j++) {
        out.push(encodeU32(remapFuncIdx(r.readU32(), origImportedFuncs, injectedCount)));
      }
    } else if (flags === 2) {
      out.push(encodeU32(r.readU32())); // tableidx
      out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      out.push(new Uint8Array([r.readByte()])); // elemkind
      const vecLen = r.readU32();
      out.push(encodeU32(vecLen));
      for (let j = 0; j < vecLen; j++) {
        out.push(encodeU32(remapFuncIdx(r.readU32(), origImportedFuncs, injectedCount)));
      }
    } else if (flags === 4) {
      out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      const vecLen = r.readU32();
      out.push(encodeU32(vecLen));
      for (let j = 0; j < vecLen; j++) {
        out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      }
    } else if (flags === 5 || flags === 7) {
      out.push(new Uint8Array([r.readByte()])); // reftype
      const vecLen = r.readU32();
      out.push(encodeU32(vecLen));
      for (let j = 0; j < vecLen; j++) {
        out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      }
    } else if (flags === 6) {
      out.push(encodeU32(r.readU32())); // tableidx
      out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      out.push(new Uint8Array([r.readByte()])); // reftype
      const vecLen = r.readU32();
      out.push(encodeU32(vecLen));
      for (let j = 0; j < vecLen; j++) {
        out.push(rewriteConstExpr(r, origImportedFuncs, injectedCount));
      }
    } else {
      throw new WasmPluginError('invalid_wasm', `Unsupported element segment flags ${flags}`);
    }
  }
  return concatBytes(out);
}

function rewriteMemorySection(payload: Uint8Array, maxMemoryPages: number): Uint8Array {
  const r = new WasmReader(payload);
  const count = r.readU32();
  const out: Uint8Array[] = [encodeU32(count)];
  for (let i = 0; i < count; i++) {
    const lim = readLimits(r);
    if (lim.initial > maxMemoryPages) {
      throw new WasmPluginError(
        'memory_exceeded',
        `WASM initial memory (${lim.initial} pages) exceeds approved ceiling (${maxMemoryPages} pages)`,
        { initialMemoryPages: lim.initial, maxMemoryPages },
      );
    }
    const cappedMax = lim.max === null ? maxMemoryPages : Math.min(lim.max, maxMemoryPages);
    out.push(new Uint8Array([0x01]), encodeU32(lim.initial), encodeU32(cappedMax));
  }
  return concatBytes(out);
}

interface DecodedInstr {
  readonly op: number;
  readonly bytes: Uint8Array;
  readonly isBlockStart?: boolean;
  readonly isElse?: boolean;
  readonly isEnd?: boolean;
  readonly isReturn?: boolean;
  readonly isTailCall?: boolean;
  readonly isMemGrow?: boolean;
  readonly memIdx?: number;
  /** True for O(n) 0xfc bulk-memory/table ops whose top-of-stack operand is `len: i32`. */
  readonly isBulkOp?: boolean;
}

function decodeFunctionBodyInstructions(
  r: WasmReader,
  origImportedFuncs: number,
  injectedCount: number,
): DecodedInstr[] {
  const instrs: DecodedInstr[] = [];
  let blockDepth = 0;

  while (r.remaining() > 0) {
    const start = r.pos;
    const op = r.readByte();

    if (op === 0x00 || op === 0x01 || op === 0x1a || op === 0x1b || op === 0xd1) {
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x02 || op === 0x03 || op === 0x04) {
      r.skipS33();
      blockDepth++;
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), isBlockStart: true });
    } else if (op === 0x05) {
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), isElse: true });
    } else if (op === 0x0b) {
      const isFuncEnd = blockDepth === 0;
      if (!isFuncEnd) blockDepth--;
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), isEnd: true });
      if (isFuncEnd) break;
    } else if (op === 0x0c || op === 0x0d) {
      const label = r.readU32();
      if (label > blockDepth) {
        throw new WasmPluginError(
          'invalid_wasm',
          `WASM branch label ${label} exceeds current block depth ${blockDepth}`,
        );
      }
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x0e) {
      const n = r.readU32();
      for (let i = 0; i < n; i++) {
        const label = r.readU32();
        if (label > blockDepth) {
          throw new WasmPluginError(
            'invalid_wasm',
            `WASM br_table label ${label} exceeds current block depth ${blockDepth}`,
          );
        }
      }
      const defaultLabel = r.readU32();
      if (defaultLabel > blockDepth) {
        throw new WasmPluginError(
          'invalid_wasm',
          `WASM br_table default label ${defaultLabel} exceeds current block depth ${blockDepth}`,
        );
      }
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x0f) {
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), isReturn: true });
    } else if (op === 0x10 || op === 0x12) {
      const fIdx = r.readU32();
      const mapped = remapFuncIdx(fIdx, origImportedFuncs, injectedCount);
      instrs.push({ op, bytes: concatBytes([new Uint8Array([op]), encodeU32(mapped)]), isTailCall: op === 0x12 });
    } else if (op === 0x11 || op === 0x13) {
      r.readU32();
      r.readU32();
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), isTailCall: op === 0x13 });
    } else if (op === 0x1c) {
      const n = r.readU32();
      for (let i = 0; i < n; i++) skipValType(r);
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op >= 0x20 && op <= 0x26) {
      r.readU32();
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op >= 0x28 && op <= 0x3e) {
      r.readU32(); // align
      r.readU32(); // offset
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x3f) {
      r.readU32(); // memIdx
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x40) {
      const memIdx = r.readU32();
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), isMemGrow: true, memIdx });
    } else if (op === 0x41) {
      r.readI32();
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x42) {
      r.skipI64();
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x43) {
      r.readBytes(4);
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0x44) {
      r.readBytes(8);
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op >= 0x45 && op <= 0xc4) {
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0xd0) {
      r.readByte();
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos) });
    } else if (op === 0xd2) {
      const fIdx = r.readU32();
      const mapped = remapFuncIdx(fIdx, origImportedFuncs, injectedCount);
      instrs.push({ op, bytes: concatBytes([new Uint8Array([op]), encodeU32(mapped)]) });
    } else if (op === 0xfc) {
      const sub = r.readU32();
      let isBulkOp = false;
      if (sub <= 7) {
        // saturating truncations: no further immediates
      } else if (sub === 8 || sub === 10 || sub === 12 || sub === 14) {
        // 0x08 memory.init, 0x0a memory.copy, 0x0c table.init, 0x0e table.copy — top-of-stack is len: i32
        r.readU32();
        r.readU32();
        isBulkOp = true;
      } else if (sub === 11 || sub === 15 || sub === 17) {
        // 0x0b memory.fill, 0x0f table.grow, 0x11 table.fill — top-of-stack is len/delta: i32
        r.readU32();
        isBulkOp = true;
      } else if (sub === 9 || sub === 13 || sub === 16) {
        // 0x09 data.drop, 0x0d elem.drop, 0x10 table.size — O(1) ops
        r.readU32();
      } else {
        throw new WasmPluginError('invalid_wasm', `Unsupported 0xfc sub-opcode ${sub}`);
      }
      instrs.push({ op, bytes: r.bytes.subarray(start, r.pos), ...(isBulkOp ? { isBulkOp: true } : {}) });
    } else {
      throw new WasmPluginError(
        'invalid_wasm',
        `Unsupported WebAssembly opcode 0x${op.toString(16)} (threads/SIMD extensions are disallowed in sandboxed plugins)`,
      );
    }
  }

  if (blockDepth !== 0 || r.remaining() !== 0) {
    throw new WasmPluginError('invalid_wasm', 'Unbalanced block nesting or trailing bytes in WASM function body');
  }
  return instrs;
}

function instrumentCodeSection(
  payload: Uint8Array,
  origImportedFuncs: number,
  funcWrapperBlockTypes: readonly Uint8Array[],
  meterTickIdx: number,
  meterEnterIdx: number,
  meterExitIdx: number,
  meterCheckGrowIdx: number,
  meterCheckBulkIdx: number,
): Uint8Array {
  const r = new WasmReader(payload);
  const funcCount = r.readU32();
  if (funcCount !== funcWrapperBlockTypes.length) {
    throw new WasmPluginError(
      'invalid_wasm',
      `WASM function/code section count mismatch (${funcWrapperBlockTypes.length} vs ${funcCount})`,
    );
  }
  const out: Uint8Array[] = [encodeU32(funcCount)];

  for (let f = 0; f < funcCount; f++) {
    const bodySize = r.readU32();
    const bodyBytes = r.readBytes(bodySize);
    const br = new WasmReader(bodyBytes);

    // Copy locals header verbatim.
    const localsStart = br.pos;
    const localDeclCount = br.readU32();
    for (let l = 0; l < localDeclCount; l++) {
      br.readU32(); // count
      skipValType(br);
    }
    const localsHeader = bodyBytes.subarray(localsStart, br.pos);

    const instrs = decodeFunctionBodyInstructions(br, origImportedFuncs, INJECTED_METER_IMPORT_COUNT);

    // Compute basic-block instruction counts for each block start so fuel cost scales with work.
    const blockCostAt = (startIdx: number): number => {
      let cost = 1;
      for (let k = startIdx; k < instrs.length; k++) {
        const ins = instrs[k];
        if (ins.isBlockStart || ins.isElse || ins.isEnd) break;
        cost++;
      }
      return cost;
    };

    // Wrap the function body in a synthetic outer `block <funcResultBlockType> ... end` so every
    // function-level `br`/`br_if`/`br_table` lands on the wrapper's `end` right before `call $meterExit`.
    const bodyChunks: Uint8Array[] = [
      localsHeader,
      emitCall(meterEnterIdx),
      new Uint8Array([0x02]),
      funcWrapperBlockTypes[f],
      emitFuelCharge(meterTickIdx, blockCostAt(0)),
    ];

    for (let i = 0; i < instrs.length; i++) {
      const ins = instrs[i];
      const isFinalEnd = ins.isEnd && i === instrs.length - 1;
      if (isFinalEnd) {
        // Close synthetic wrapper block, decrement callDepth via meterExit, then emit function's final end.
        bodyChunks.push(new Uint8Array([0x0b]), emitCall(meterExitIdx), ins.bytes);
      } else if (ins.isReturn || ins.isTailCall) {
        bodyChunks.push(emitCall(meterExitIdx), ins.bytes);
      } else if (ins.isMemGrow) {
        // Stack has [delta]; push memory.size -> call check_grow(delta, current) -> delta -> memory.grow
        const memIdxEnc = encodeU32(ins.memIdx ?? 0);
        bodyChunks.push(
          new Uint8Array([0x3f]),
          memIdxEnc,
          emitCall(meterCheckGrowIdx),
          ins.bytes,
        );
      } else if (ins.isBulkOp) {
        // Top of stack is `len: i32`; charge proportional fuel via check_bulk(len) -> len before executing bulk op.
        bodyChunks.push(emitCall(meterCheckBulkIdx), ins.bytes);
      } else if (ins.isBlockStart || ins.isElse) {
        bodyChunks.push(ins.bytes);
        bodyChunks.push(emitFuelCharge(meterTickIdx, blockCostAt(i + 1)));
      } else if (ins.isEnd) {
        bodyChunks.push(ins.bytes);
        if (i + 1 < instrs.length && !instrs[i + 1].isEnd && !instrs[i + 1].isElse) {
          bodyChunks.push(emitFuelCharge(meterTickIdx, blockCostAt(i + 1)));
        }
      } else {
        bodyChunks.push(ins.bytes);
      }
    }

    const newBody = concatBytes(bodyChunks);
    out.push(encodeU32(newBody.byteLength), newBody);
  }

  return concatBytes(out);
}

/**
 * Rewrites a statically validated `.wasm` binary to inject deterministic fuel metering,
 * call-stack depth metering, and hard linear-memory caps.
 */
export function instrumentWasmModule(
  wasmBytes: Uint8Array,
  options: { readonly maxMemoryPages: number; readonly maxModuleBytes?: number; readonly maxTableElements?: number },
): Uint8Array {
  // Always enforce static policy first.
  const summary = inspectWasmModuleStatic(wasmBytes, options);
  const sections = parseRawSections(wasmBytes);
  const origImportedFuncs = summary.imports.filter(i => i.kind === 'func').length;

  const byId = new Map<number, Uint8Array>();
  for (const sec of sections) {
    if (sec.id !== 0) byId.set(sec.id, sec.payload);
  }

  // 1. Type section: append 4 metering signatures + any synthetic multi-value wrapper block types:
  //    typeTick:      (i32) -> ()
  //    typeVoid:      () -> ()
  //    typeCheckGrow: (i32, i32) -> (i32)
  //    typeCheckBulk: (i32) -> (i32)
  let origTypeCount = 0;
  let origTypeBody: Uint8Array = new Uint8Array(0);
  let origTypeResults: Uint8Array[] = [];
  const rawTypeSec = byId.get(1);
  if (rawTypeSec) {
    const tr = new WasmReader(rawTypeSec);
    origTypeCount = tr.readU32();
    origTypeBody = rawTypeSec.subarray(tr.pos);
    origTypeResults = parseTypeSectionResults(rawTypeSec);
  }
  const typeTickIdx = origTypeCount;
  const typeVoidIdx = origTypeCount + 1;
  const typeCheckGrowIdx = origTypeCount + 2;
  const typeCheckBulkIdx = origTypeCount + 3;

  const funcSec = byId.get(3);
  const funcTypeIndices = funcSec ? parseFunctionSectionTypeIndices(funcSec) : [];
  const extraWrapperTypes: Uint8Array[] = [];
  const multiResultTypeMap = new Map<string, number>();
  const funcWrapperBlockTypes: Uint8Array[] = funcTypeIndices.map((typeIdx) => {
    const results = origTypeResults[typeIdx];
    if (!results) {
      throw new WasmPluginError('invalid_wasm', `WASM function references out-of-range type index ${typeIdx}`);
    }
    if (results.length === 0) return new Uint8Array([0x40]);
    if (results.length === 1) return new Uint8Array([results[0]]);
    const key = Array.from(results).join(',');
    let wrapperTypeIdx = multiResultTypeMap.get(key);
    if (wrapperTypeIdx === undefined) {
      wrapperTypeIdx = origTypeCount + 4 + extraWrapperTypes.length;
      multiResultTypeMap.set(key, wrapperTypeIdx);
      extraWrapperTypes.push(concatBytes([new Uint8Array([0x60, 0x00]), encodeU32(results.length), results]));
    }
    return encodeS33(wrapperTypeIdx);
  });

  const newTypePayload = concatBytes([
    encodeU32(origTypeCount + 4 + extraWrapperTypes.length),
    origTypeBody,
    new Uint8Array([0x60, 0x01, 0x7f, 0x00]),             // (i32) -> ()
    new Uint8Array([0x60, 0x00, 0x00]),                   // () -> ()
    new Uint8Array([0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f]), // (i32, i32) -> (i32)
    new Uint8Array([0x60, 0x01, 0x7f, 0x01, 0x7f]),       // (i32) -> (i32)
    ...extraWrapperTypes,
  ]);

  // 2. Import section: preserve all validated `barocss_host` imports and append 5 internal meter imports.
  let origImportCount = 0;
  let origImportBody: Uint8Array = new Uint8Array(0);
  const rawImportSec = byId.get(2);
  if (rawImportSec) {
    const ir = new WasmReader(rawImportSec);
    origImportCount = ir.readU32();
    origImportBody = rawImportSec.subarray(ir.pos);
  }
  const meterTickIdx = origImportedFuncs;
  const meterEnterIdx = origImportedFuncs + 1;
  const meterExitIdx = origImportedFuncs + 2;
  const meterCheckGrowIdx = origImportedFuncs + 3;
  const meterCheckBulkIdx = origImportedFuncs + 4;

  const meterImports = concatBytes([
    encodeName(INTERNAL_METER_IMPORT_MODULE), encodeName('tick'), new Uint8Array([0x00]), encodeU32(typeTickIdx),
    encodeName(INTERNAL_METER_IMPORT_MODULE), encodeName('enter'), new Uint8Array([0x00]), encodeU32(typeVoidIdx),
    encodeName(INTERNAL_METER_IMPORT_MODULE), encodeName('exit'), new Uint8Array([0x00]), encodeU32(typeVoidIdx),
    encodeName(INTERNAL_METER_IMPORT_MODULE), encodeName('check_grow'), new Uint8Array([0x00]), encodeU32(typeCheckGrowIdx),
    encodeName(INTERNAL_METER_IMPORT_MODULE), encodeName('check_bulk'), new Uint8Array([0x00]), encodeU32(typeCheckBulkIdx),
  ]);
  const newImportPayload = concatBytes([
    encodeU32(origImportCount + INJECTED_METER_IMPORT_COUNT),
    origImportBody,
    meterImports,
  ]);

  // Reassemble sections in strict WebAssembly spec order: 1, 2, 3, 4, 5, 6, 7, 9, 12, 10, 11.
  const outSections: Uint8Array[] = [
    new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    encodeSection(1, newTypePayload),
    encodeSection(2, newImportPayload),
  ];

  if (funcSec) outSections.push(encodeSection(3, funcSec));

  const tableSec = byId.get(4);
  if (tableSec) {
    outSections.push(encodeSection(4, validateAndClampTableSection(tableSec, options.maxTableElements ?? MAX_WASM_TABLE_ELEMENTS)));
  }

  const memSec = byId.get(5);
  if (memSec) outSections.push(encodeSection(5, rewriteMemorySection(memSec, options.maxMemoryPages)));

  const globalSec = byId.get(6);
  if (globalSec) outSections.push(encodeSection(6, rewriteGlobalSection(globalSec, origImportedFuncs, INJECTED_METER_IMPORT_COUNT)));

  const exportSec = byId.get(7);
  if (exportSec) outSections.push(encodeSection(7, rewriteExportSection(exportSec, origImportedFuncs, INJECTED_METER_IMPORT_COUNT)));

  const elemSec = byId.get(9);
  if (elemSec) outSections.push(encodeSection(9, rewriteElementSection(elemSec, origImportedFuncs, INJECTED_METER_IMPORT_COUNT)));

  const dataCountSec = byId.get(12);
  if (dataCountSec) outSections.push(encodeSection(12, dataCountSec));

  const codeSec = byId.get(10);
  if (codeSec) {
    outSections.push(
      encodeSection(
        10,
        instrumentCodeSection(
          codeSec,
          origImportedFuncs,
          funcWrapperBlockTypes,
          meterTickIdx,
          meterEnterIdx,
          meterExitIdx,
          meterCheckGrowIdx,
          meterCheckBulkIdx,
        ),
      ),
    );
  }

  const dataSec = byId.get(11);
  if (dataSec) outSections.push(encodeSection(11, dataSec));

  return concatBytes(outSections);
}
