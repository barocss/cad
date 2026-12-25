import type { Brep } from '../brep/brep-core.js';
import type { CadAbortSignal } from '../core/cancel.js';
import { importStep } from './step.js';
import { clamp } from '../core/vec3.js';

/** Structural `ReadableStream<Uint8Array>` reader interface (avoids requiring DOM lib in headless TS consumers). */
export interface StepByteStreamReaderLike {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
  releaseLock(): void;
}

/** Structural `ReadableStream<Uint8Array>` interface (compatible with Web/Node ReadableStream without DOM lib). */
export interface StepByteReadableStreamLike {
  getReader(): StepByteStreamReaderLike;
}

export interface StepByteIndexEntry {
  readonly id: number;
  readonly type: string;
  readonly byteStart: number;
  readonly byteLength: number;
  readonly refs: readonly number[];
}

export interface StepPart21ByteIndexSummary {
  readonly totalBytes: number;
  readonly chunkCount: number;
  readonly entityCount: number;
  readonly solidRootIds: readonly number[];
  readonly headerByteStart: number;
  readonly headerByteEnd: number;
  readonly dataByteStart: number;
  readonly dataByteEnd: number;
  readonly indexMs: number;
}

export interface StepPart21ByteIndex {
  readonly summary: StepPart21ByteIndexSummary;
  readonly headerText: string;
  readonly entityIds: Uint32Array;
  readonly byteStarts: Float64Array;
  readonly byteLengths: Uint32Array;
  readonly typeIndices: Uint16Array;
  readonly typeTable: readonly string[];
  readonly solidRootIds: readonly number[];
  readonly idToSlot: ReadonlyMap<number, number>;
  readonly refsById: ReadonlyMap<number, readonly number[]>;
  readonly contextEntityIds: readonly number[];
}

export interface StepSolidPartition {
  readonly partitionIndex: number;
  readonly workerBucket: number;
  readonly rootEntityId: number;
  readonly rootType: string;
  readonly entityIds: readonly number[];
  readonly entityCount: number;
  readonly estimatedBytes: number;
}

export interface StepSolidSlicePayload {
  readonly partition: StepSolidPartition;
  readonly stepText: string;
  readonly byteLength: number;
}

export interface StepParallelImportProgress {
  readonly phase: 'indexing' | 'partitioning' | 'importing' | 'done';
  readonly bytesProcessed: number;
  readonly totalBytes: number;
  readonly completedSolids: number;
  readonly totalSolids: number;
}

export interface StepImportedSolidEntry {
  readonly partitionIndex: number;
  readonly workerBucket: number;
  readonly rootEntityId: number;
  readonly brep: Brep;
  readonly entityCount: number;
  readonly sliceBytes: number;
  readonly importMs: number;
}

export interface StepParallelImportOptions {
  /** Number of concurrent worker buckets (default: 4). */
  readonly concurrency?: number;
  /** Optional custom worker executor (e.g. WorkerComputePool / SharedGeometryArena bridge). */
  readonly workerExecutor?: (slice: StepSolidSlicePayload) => Promise<readonly Brep[]>;
  /** Optional progress callback. */
  readonly onProgress?: (progress: StepParallelImportProgress) => void;
  /** Optional cooperative abort signal. */
  readonly signal?: CadAbortSignal;
}

export interface StepParallelImportResult {
  readonly index: StepPart21ByteIndexSummary;
  readonly partitions: readonly StepSolidPartition[];
  readonly solids: readonly StepImportedSolidEntry[];
  readonly totalImportMs: number;
  readonly peakSliceBytes: number;
}

const SOLID_ROOT_TYPES = new Set<string>([
  'MANIFOLD_SOLID_BREP',
  'BREP_WITH_VOIDS',
  'SHELL_BASED_SURFACE_MODEL',
]);

const CONTEXT_ENTITY_TYPES = new Set<string>([
  'GEOMETRIC_REPRESENTATION_CONTEXT',
  'GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT',
  'GLOBAL_UNIT_ASSIGNED_CONTEXT',
  'REPRESENTATION_CONTEXT',
  'LENGTH_UNIT',
  'PLANE_ANGLE_UNIT',
  'SOLID_ANGLE_UNIT',
  'SI_UNIT',
  'CONVERSION_BASED_UNIT',
  'DIMENSIONAL_EXPONENTS',
  'LENGTH_MEASURE_WITH_UNIT',
  'UNCERTAINTY_MEASURE_WITH_UNIT',
  'APPLICATION_CONTEXT',
  'APPLICATION_PROTOCOL_DEFINITION',
  'PRODUCT_DEFINITION_CONTEXT',
  'PRODUCT_CONTEXT',
]);

const DEFAULT_STEP_HEADER =
  "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('BaroCSS Streaming Partition'),'2;1');\n" +
  "FILE_NAME('partition.stp','2026-01-01T00:00:00',(''),(''),'BaroCSS','BaroCSS','');\n" +
  "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));\nENDSEC;\n";

function failInvalid(detail: string): never {
  throw new Error(`[INVALID_INPUT] ${detail}`);
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function isAsciiDigit(b: number): boolean {
  return b >= 48 && b <= 57;
}

function isAsciiIdentChar(b: number): boolean {
  return (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b === 95;
}

function isAsciiWs(b: number): boolean {
  return b === 32 || b === 9 || b === 10 || b === 13;
}

function decodeAsciiRange(buf: Uint8Array, start: number, end: number): string {
  return new TextDecoder('utf-8').decode(buf.subarray(start, end));
}

interface ParsedStatementHeader {
  readonly id: number;
  readonly type: string;
  readonly refs: number[];
}

function parseEntityStatementBytes(stmt: Uint8Array): ParsedStatementHeader | null {
  const n = stmt.length;
  let i = 0;
  while (i < n && isAsciiWs(stmt[i])) i++;
  if (i >= n || stmt[i] !== 35) return null;
  i++;

  let id = 0;
  let hasDigits = false;
  while (i < n && isAsciiDigit(stmt[i])) {
    id = id * 10 + (stmt[i] - 48);
    hasDigits = true;
    i++;
  }
  if (!hasDigits) return null;

  while (i < n && isAsciiWs(stmt[i])) i++;
  if (i >= n || stmt[i] !== 61) return null;
  i++;
  while (i < n && isAsciiWs(stmt[i])) i++;

  let typeStart = i;
  if (i < n && stmt[i] === 40) {
    i++;
    while (i < n && isAsciiWs(stmt[i])) i++;
    typeStart = i;
  }
  let typeEnd = typeStart;
  while (typeEnd < n && isAsciiIdentChar(stmt[typeEnd])) typeEnd++;
  if (typeEnd === typeStart) return null;

  const type = decodeAsciiRange(stmt, typeStart, typeEnd).toUpperCase();

  const refs: number[] = [];
  let inString = false;
  let k = typeEnd;
  while (k < n) {
    const b = stmt[k];
    if (inString) {
      if (b === 39) {
        if (k + 1 < n && stmt[k + 1] === 39) {
          k += 2;
          continue;
        }
        inString = false;
      }
      k++;
      continue;
    }
    if (b === 39) {
      inString = true;
      k++;
      continue;
    }
    if (b === 35) {
      k++;
      let refId = 0;
      let refDigits = false;
      while (k < n && isAsciiDigit(stmt[k])) {
        refId = refId * 10 + (stmt[k] - 48);
        refDigits = true;
        k++;
      }
      if (refDigits) refs.push(refId);
      continue;
    }
    k++;
  }

  return { id, type, refs };
}

class StreamingPart21Scanner {
  totalBytes = 0;
  chunkCount = 0;
  headerByteStart = -1;
  headerByteEnd = -1;
  dataByteStart = -1;
  dataByteEnd = -1;
  inData = false;
  inHeader = false;
  inString = false;
  inComment = false;
  prevByte = 0;
  stmtStartOffset = 0;
  stmtBytes: number[] = [];
  headerChunks: Uint8Array[] = [];

  entityIds: number[] = [];
  byteStarts: number[] = [];
  byteLengths: number[] = [];
  typeIndices: number[] = [];
  typeTable: string[] = [];
  typeToIdx = new Map<string, number>();
  solidRootIds: number[] = [];
  contextEntityIds: number[] = [];
  idToSlot = new Map<number, number>();
  refsById = new Map<number, readonly number[]>();

  internType(t: string): number {
    const existing = this.typeToIdx.get(t);
    if (existing !== undefined) return existing;
    const idx = this.typeTable.length;
    this.typeTable.push(t);
    this.typeToIdx.set(t, idx);
    return idx;
  }

  finalizeStatement(stmtEndOffset: number): void {
    const raw = Uint8Array.from(this.stmtBytes);
    const startOff = this.stmtStartOffset;
    this.stmtBytes.length = 0;
    this.stmtStartOffset = stmtEndOffset;

    if (raw.length === 0) return;

    let s = 0;
    while (s < raw.length && isAsciiWs(raw[s])) s++;
    if (s >= raw.length) return;

    const firstByte = raw[s];
    if (!this.inData) {
      const upper = decodeAsciiRange(raw, s, Math.min(raw.length, s + 24)).trim().toUpperCase();
      if (upper.startsWith('HEADER')) {
        this.inHeader = true;
        this.headerByteStart = startOff + s;
        this.headerChunks.push(raw.subarray(s));
        return;
      }
      if (this.inHeader) {
        this.headerChunks.push(raw.subarray(s));
        if (upper.startsWith('ENDSEC')) {
          this.inHeader = false;
          this.headerByteEnd = stmtEndOffset;
        }
        return;
      }
      if (upper.startsWith('DATA')) {
        this.inData = true;
        this.dataByteStart = stmtEndOffset;
        return;
      }
      return;
    }

    if (firstByte !== 35) {
      const upper = decodeAsciiRange(raw, s, Math.min(raw.length, s + 16)).trim().toUpperCase();
      if (upper.startsWith('ENDSEC')) {
        this.inData = false;
        this.dataByteEnd = startOff + s;
      }
      return;
    }

    const parsed = parseEntityStatementBytes(raw.subarray(s));
    if (!parsed) return;

    const slot = this.entityIds.length;
    const trimmedStart = startOff + s;
    const trimmedLen = stmtEndOffset - trimmedStart;
    this.entityIds.push(parsed.id);
    this.byteStarts.push(trimmedStart);
    this.byteLengths.push(trimmedLen);
    this.typeIndices.push(this.internType(parsed.type));
    this.idToSlot.set(parsed.id, slot);
    this.refsById.set(parsed.id, parsed.refs);

    if (SOLID_ROOT_TYPES.has(parsed.type)) {
      this.solidRootIds.push(parsed.id);
    } else if (CONTEXT_ENTITY_TYPES.has(parsed.type)) {
      this.contextEntityIds.push(parsed.id);
    }
  }

  pushChunk(chunk: Uint8Array): void {
    this.chunkCount++;
    const baseOffset = this.totalBytes;
    const n = chunk.length;

    for (let i = 0; i < n; i++) {
      const b = chunk[i];
      const absOff = baseOffset + i;

      if (this.inComment) {
        if (this.prevByte === 42 && b === 47) {
          this.inComment = false;
          this.prevByte = 0;
        } else {
          this.prevByte = b;
        }
        continue;
      }

      if (!this.inString && this.prevByte === 47 && b === 42) {
        if (this.stmtBytes.length > 0) this.stmtBytes.pop();
        this.inComment = true;
        this.prevByte = 0;
        continue;
      }

      if (b === 39) {
        this.inString = !this.inString;
      }

      if (this.stmtBytes.length === 0) {
        if (isAsciiWs(b)) {
          this.prevByte = b;
          continue;
        }
        this.stmtStartOffset = absOff;
      }

      this.stmtBytes.push(b);

      if (!this.inString && b === 59) {
        this.finalizeStatement(absOff + 1);
        this.prevByte = 0;
        continue;
      }
      this.prevByte = b;
    }

    this.totalBytes += n;
  }

  buildIndex(startMs: number): StepPart21ByteIndex {
    const indexMs = Math.max(0, nowMs() - startMs);
    let headerText = DEFAULT_STEP_HEADER;
    if (this.headerChunks.length > 0) {
      let totalHdr = 0;
      for (const c of this.headerChunks) totalHdr += c.length + 1;
      const merged = new Uint8Array(totalHdr);
      let pos = 0;
      for (const c of this.headerChunks) {
        merged.set(c, pos);
        pos += c.length;
        merged[pos++] = 10;
      }
      headerText = 'ISO-10303-21;\n' + new TextDecoder('utf-8').decode(merged);
    }

    return {
      summary: {
        totalBytes: this.totalBytes,
        chunkCount: this.chunkCount,
        entityCount: this.entityIds.length,
        solidRootIds: this.solidRootIds.slice(),
        headerByteStart: this.headerByteStart,
        headerByteEnd: this.headerByteEnd,
        dataByteStart: this.dataByteStart,
        dataByteEnd: this.dataByteEnd,
        indexMs,
      },
      headerText,
      entityIds: Uint32Array.from(this.entityIds),
      byteStarts: Float64Array.from(this.byteStarts),
      byteLengths: Uint32Array.from(this.byteLengths),
      typeIndices: Uint16Array.from(this.typeIndices),
      typeTable: this.typeTable.slice(),
      solidRootIds: this.solidRootIds.slice(),
      idToSlot: this.idToSlot,
      refsById: this.refsById,
      contextEntityIds: this.contextEntityIds.slice(),
    };
  }
}

/**
 * Indexes a Part-21 STEP `Uint8Array` buffer into compact typed-array byte offsets
 * without decoding the entire file into a single UTF-8 JavaScript string.
 */
export function indexStepPart21Bytes(
  bytes: Uint8Array,
  chunkSizeBytes = 65536,
): StepPart21ByteIndex {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    failInvalid('indexStepPart21Bytes requires a non-empty Uint8Array');
  }
  if (!Number.isInteger(chunkSizeBytes) || chunkSizeBytes < 16) {
    failInvalid('chunkSizeBytes must be an integer >= 16');
  }
  const t0 = nowMs();
  const scanner = new StreamingPart21Scanner();
  for (let off = 0; off < bytes.byteLength; off += chunkSizeBytes) {
    const end = Math.min(bytes.byteLength, off + chunkSizeBytes);
    scanner.pushChunk(bytes.subarray(off, end));
  }
  return scanner.buildIndex(t0);
}

function isReadableStream(input: unknown): input is StepByteReadableStreamLike {
  return (
    typeof input === 'object' &&
    input !== null &&
    typeof (input as StepByteReadableStreamLike).getReader === 'function'
  );
}

/**
 * Streams a `ReadableStream<Uint8Array>` or `AsyncIterable<Uint8Array>` Part-21 STEP file
 * through the chunked byte-offset indexer.
 */
export async function indexStepPart21Stream(
  stream: StepByteReadableStreamLike | AsyncIterable<Uint8Array>,
  onChunk?: (bytesProcessed: number, chunkIndex: number) => void,
): Promise<{ readonly index: StepPart21ByteIndex; readonly bytes: Uint8Array }> {
  if (!stream) {
    failInvalid('indexStepPart21Stream requires a ReadableStream<Uint8Array> or AsyncIterable<Uint8Array>');
  }
  const t0 = nowMs();
  const scanner = new StreamingPart21Scanner();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  if (isReadableStream(stream)) {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const copy = new Uint8Array(value);
          chunks.push(copy);
          totalLen += copy.byteLength;
          scanner.pushChunk(copy);
          if (onChunk) onChunk(totalLen, scanner.chunkCount);
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else if (typeof (stream as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
    for await (const value of stream as AsyncIterable<Uint8Array>) {
      if (value && value.byteLength > 0) {
        const copy = new Uint8Array(value);
        chunks.push(copy);
        totalLen += copy.byteLength;
        scanner.pushChunk(copy);
        if (onChunk) onChunk(totalLen, scanner.chunkCount);
      }
    }
  } else {
    failInvalid('Unsupported stream type for indexStepPart21Stream');
  }

  if (totalLen === 0) {
    failInvalid('STEP stream was empty');
  }

  const bytes = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    bytes.set(c, pos);
    pos += c.byteLength;
  }
  return { index: scanner.buildIndex(t0), bytes };
}

/**
 * Partitions independent `MANIFOLD_SOLID_BREP` / `BREP_WITH_VOIDS` / `SHELL_BASED_SURFACE_MODEL`
 * entity sub-graphs into balanced worker buckets for multi-worker parallel import.
 */
export function partitionStepSolidSubgraphs(
  index: StepPart21ByteIndex,
  workerCount = 4,
): readonly StepSolidPartition[] {
  if (!index || !index.summary) {
    failInvalid('partitionStepSolidSubgraphs requires a valid StepPart21ByteIndex');
  }
  const workers = clamp(Math.round(workerCount), 1, 64);
  const rawPartitions: {
    rootEntityId: number;
    rootType: string;
    entityIds: number[];
    estimatedBytes: number;
  }[] = [];

  const sharedClosure = new Set<number>();
  const ctxQueue = index.contextEntityIds.slice();
  for (const cid of ctxQueue) sharedClosure.add(cid);
  for (let qi = 0; qi < ctxQueue.length; qi++) {
    const curr = ctxQueue[qi];
    const refs = index.refsById.get(curr);
    if (!refs) continue;
    for (const r of refs) {
      if (!sharedClosure.has(r) && index.idToSlot.has(r)) {
        sharedClosure.add(r);
        ctxQueue.push(r);
      }
    }
  }

  for (const rootId of index.solidRootIds) {
    const rootSlot = index.idToSlot.get(rootId);
    if (rootSlot === undefined) continue;
    const rootType = index.typeTable[index.typeIndices[rootSlot]];

    const visited = new Set<number>(sharedClosure);
    const queue: number[] = [rootId];
    visited.add(rootId);

    for (let qi = 0; qi < queue.length; qi++) {
      const curr = queue[qi];
      const refs = index.refsById.get(curr);
      if (!refs) continue;
      for (const r of refs) {
        if (!visited.has(r) && index.idToSlot.has(r)) {
          visited.add(r);
          queue.push(r);
        }
      }
    }

    const entityIds = Array.from(visited).sort((a, b) => a - b);
    let estimatedBytes = index.headerText.length + 64;
    for (const eid of entityIds) {
      const sl = index.idToSlot.get(eid);
      if (sl !== undefined) estimatedBytes += index.byteLengths[sl] + 1;
    }

    rawPartitions.push({
      rootEntityId: rootId,
      rootType,
      entityIds,
      estimatedBytes,
    });
  }

  const sortedIndices = rawPartitions
    .map((_, i) => i)
    .sort((a, b) => rawPartitions[b].estimatedBytes - rawPartitions[a].estimatedBytes);
  const bucketLoads = new Float64Array(workers);
  const bucketAssignment = new Int32Array(rawPartitions.length);

  for (const idx of sortedIndices) {
    let bestBucket = 0;
    let minLoad = bucketLoads[0];
    for (let b = 1; b < workers; b++) {
      if (bucketLoads[b] < minLoad) {
        minLoad = bucketLoads[b];
        bestBucket = b;
      }
    }
    bucketAssignment[idx] = bestBucket;
    bucketLoads[bestBucket] += rawPartitions[idx].estimatedBytes;
  }

  return rawPartitions.map((rp, i) => ({
    partitionIndex: i,
    workerBucket: bucketAssignment[i],
    rootEntityId: rp.rootEntityId,
    rootType: rp.rootType,
    entityIds: rp.entityIds,
    entityCount: rp.entityIds.length,
    estimatedBytes: rp.estimatedBytes,
  }));
}

/**
 * Extracts a self-contained, independently parseable Part-21 STEP document slice for a
 * single solid partition using only its indexed byte ranges.
 */
export function extractSolidStepSlice(
  bytes: Uint8Array,
  index: StepPart21ByteIndex,
  partition: StepSolidPartition,
): StepSolidSlicePayload {
  const decoder = new TextDecoder('utf-8');
  const lines: string[] = [index.headerText.trimEnd(), 'DATA;'];
  for (const eid of partition.entityIds) {
    const slot = index.idToSlot.get(eid);
    if (slot === undefined) continue;
    const start = index.byteStarts[slot];
    const len = index.byteLengths[slot];
    lines.push(decoder.decode(bytes.subarray(start, start + len)));
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  const stepText = lines.join('\n') + '\n';
  return {
    partition,
    stepText,
    byteLength: stepText.length,
  };
}

interface ParallelWorkerLoopContext {
  readonly bytes: Uint8Array;
  readonly index: StepPart21ByteIndex;
  readonly partitions: readonly StepSolidPartition[];
  readonly options: StepParallelImportOptions;
  readonly solids: StepImportedSolidEntry[];
  cursor: number;
  completedSolids: number;
  peakSliceBytes: number;
}

async function runParallelImportWorkerSlot(ctx: ParallelWorkerLoopContext): Promise<void> {
  while (ctx.cursor < ctx.partitions.length) {
    if (ctx.options.signal?.aborted) {
      failInvalid('STEP parallel import aborted');
    }
    const pIdx = ctx.cursor++;
    const part = ctx.partitions[pIdx];
    const slice = extractSolidStepSlice(ctx.bytes, ctx.index, part);
    if (slice.byteLength > ctx.peakSliceBytes) ctx.peakSliceBytes = slice.byteLength;

    const t0 = nowMs();
    const breps: readonly Brep[] = ctx.options.workerExecutor
      ? await ctx.options.workerExecutor(slice)
      : [importStep(slice.stepText)];
    const importMs = Math.max(0, nowMs() - t0);

    for (const brep of breps) {
      ctx.solids.push({
        partitionIndex: part.partitionIndex,
        workerBucket: part.workerBucket,
        rootEntityId: part.rootEntityId,
        brep,
        entityCount: part.entityCount,
        sliceBytes: slice.byteLength,
        importMs,
      });
    }

    ctx.completedSolids++;
    if (ctx.options.onProgress) {
      ctx.options.onProgress({
        phase: 'importing',
        bytesProcessed: ctx.bytes.byteLength,
        totalBytes: ctx.bytes.byteLength,
        completedSolids: ctx.completedSolids,
        totalSolids: ctx.partitions.length,
      });
    }
  }
}

/**
 * Imports a Part-21 STEP byte buffer or stream by indexing entity byte offsets,
 * partitioning independent `MANIFOLD_SOLID_BREP` sub-graphs across worker buckets,
 * and running parallel solid imports with bounded concurrency.
 */
export async function importStepStreamParallel(
  input: Uint8Array | StepByteReadableStreamLike | AsyncIterable<Uint8Array>,
  options: StepParallelImportOptions = {},
): Promise<StepParallelImportResult> {
  if (!input) {
    failInvalid('importStepStreamParallel requires a Uint8Array, ReadableStream, or AsyncIterable');
  }
  const concurrency = clamp(Math.round(options.concurrency ?? 4), 1, 32);
  const totalStart = nowMs();

  let bytes: Uint8Array;
  let index: StepPart21ByteIndex;
  if (input instanceof Uint8Array) {
    bytes = input;
    index = indexStepPart21Bytes(bytes);
  } else {
    const res = await indexStepPart21Stream(input, (bytesProcessed) => {
      if (options.onProgress) {
        options.onProgress({
          phase: 'indexing',
          bytesProcessed,
          totalBytes: bytesProcessed,
          completedSolids: 0,
          totalSolids: 0,
        });
      }
    });
    bytes = res.bytes;
    index = res.index;
  }

  if (options.signal?.aborted) {
    failInvalid('STEP parallel import aborted');
  }

  const partitions = partitionStepSolidSubgraphs(index, concurrency);
  if (options.onProgress) {
    options.onProgress({
      phase: 'partitioning',
      bytesProcessed: bytes.byteLength,
      totalBytes: bytes.byteLength,
      completedSolids: 0,
      totalSolids: partitions.length,
    });
  }

  const ctx: ParallelWorkerLoopContext = {
    bytes,
    index,
    partitions,
    options,
    solids: [],
    cursor: 0,
    completedSolids: 0,
    peakSliceBytes: 0,
  };

  const workersToSpawn = Math.min(concurrency, Math.max(1, partitions.length));
  await Promise.all(Array.from({ length: workersToSpawn }, () => runParallelImportWorkerSlot(ctx)));

  ctx.solids.sort((a, b) => a.partitionIndex - b.partitionIndex);

  if (options.onProgress) {
    options.onProgress({
      phase: 'done',
      bytesProcessed: bytes.byteLength,
      totalBytes: bytes.byteLength,
      completedSolids: partitions.length,
      totalSolids: partitions.length,
    });
  }

  return {
    index: index.summary,
    partitions,
    solids: ctx.solids,
    totalImportMs: Math.max(0, nowMs() - totalStart),
    peakSliceBytes: ctx.peakSliceBytes,
  };
}
