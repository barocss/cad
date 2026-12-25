// Pure-TS LDraw (.ldr / .mpd) assembly importer and exporter (#3755).
// Format-level conversion only (no bundled part geometry; catalog matching uses caller-supplied resolver).

export const LDRAW_LDU_TO_MM = 0.4 as const;
export const LDRAW_MM_TO_LDU = 1 / LDRAW_LDU_TO_MM;

/** Row-major 4x4 homogeneous affine transform matrix (16 numbers). */
export type LDrawMat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export type LDrawVec3 = readonly [number, number, number];

export type LDrawMissingPartPolicy = 'placeholder' | 'skip' | 'error';

export interface LDrawCatalogMatch {
  readonly catalogEntryId: string;
  readonly label?: string;
  readonly placeholderSizeMm?: LDrawVec3;
}

export interface LDrawPartCatalog {
  resolvePart(partId: string): LDrawCatalogMatch | undefined;
}

export interface LDrawMetadata {
  readonly name?: string;
  readonly author?: string;
  readonly license?: string;
}

export interface LDrawPartInstance {
  readonly instanceId: string;
  readonly partId: string;
  readonly colorCode: number;
  readonly step: number;
  readonly sourceModel: string;
  /** Row-major 4x4 transform with translation converted to millimeters. */
  readonly transformMm: LDrawMat4;
  readonly positionMm: LDrawVec3;
  readonly resolution: 'catalog' | 'placeholder';
  readonly catalogEntryId?: string;
  readonly placeholderSizeMm?: LDrawVec3;
}

export interface LDrawMissingPartReport {
  readonly partId: string;
  readonly count: number;
  readonly policyApplied: LDrawMissingPartPolicy;
}

export interface LDrawImportOptions {
  readonly rootModelName?: string;
  readonly catalog?: LDrawPartCatalog;
  readonly missingPartPolicy?: LDrawMissingPartPolicy;
  readonly defaultPlaceholderSizeMm?: LDrawVec3;
  readonly maxRecursionDepth?: number;
  readonly maxInstances?: number;
}

export interface LDrawImportResult {
  readonly rootModelName: string;
  readonly isMultiPart: boolean;
  readonly submodelNames: readonly string[];
  readonly stepCount: number;
  readonly instances: readonly LDrawPartInstance[];
  readonly missingParts: readonly LDrawMissingPartReport[];
  readonly warnings: readonly string[];
  readonly metadata: LDrawMetadata;
}

export interface LDrawExportInstance {
  readonly partId: string;
  readonly colorCode?: number;
  readonly step?: number;
  /** Row-major 4x4 transform with translation in millimeters. */
  readonly transformMm?: LDrawMat4;
  /** Shortcut translation in millimeters when transformMm is omitted. */
  readonly positionMm?: LDrawVec3;
}

export interface LDrawExportOptions {
  readonly modelName?: string;
  readonly author?: string;
  readonly license?: string;
  readonly wrapInMpd?: boolean;
  readonly emitStepMarkers?: boolean;
  readonly precision?: number;
}

export interface LDrawRoundTripError {
  readonly instanceCountMatches: boolean;
  readonly stepsMatch: boolean;
  readonly partIdsMatch: boolean;
  readonly colorCodesMatch: boolean;
  readonly maxPositionErrorMm: number;
  readonly maxMatrixElementError: number;
}

export class LDrawFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LDrawFormatError';
  }
}

export function lduToMm(valueLdu: number): number {
  return valueLdu * LDRAW_LDU_TO_MM;
}

export function mmToLdu(valueMm: number): number {
  return valueMm * LDRAW_MM_TO_LDU;
}

export function normalizeLDrawPartId(rawId: string): string {
  return rawId.trim().replace(/\\/g, '/').toLowerCase();
}

export function identityMat4(): LDrawMat4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

export function multiplyMat4(a: LDrawMat4, b: LDrawMat4): LDrawMat4 {
  const out = new Array<number>(16).fill(0);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) {
        sum += a[row * 4 + k] * b[k * 4 + col];
      }
      out[row * 4 + col] = sum;
    }
  }
  return out as unknown as LDrawMat4;
}

function ldrawLineToMat4Mm(
  x: number, y: number, z: number,
  a: number, b: number, c: number,
  d: number, e: number, f: number,
  g: number, h: number, i: number,
): LDrawMat4 {
  return [
    a, b, c, lduToMm(x),
    d, e, f, lduToMm(y),
    g, h, i, lduToMm(z),
    0, 0, 0, 1,
  ];
}

interface ParsedSubfileRef {
  readonly colorCode: number;
  readonly step: number;
  readonly partId: string;
  readonly rawPartId: string;
  readonly transformMm: LDrawMat4;
}

interface ParsedModelBlock {
  readonly name: string;
  readonly key: string;
  readonly refs: ParsedSubfileRef[];
  metadata: LDrawMetadata;
}

function parseModelBlocks(
  text: string,
  fallbackRootName: string,
  warnings: string[],
): { models: Map<string, ParsedModelBlock>; rootKey: string; isMultiPart: boolean } {
  const lines = text.split(/\r?\n/);
  const models = new Map<string, ParsedModelBlock>();
  let isMultiPart = false;
  let rootKey: string | undefined;
  let current: ParsedModelBlock | undefined;
  let currentStep = 1;

  const ensureCurrent = (name: string): ParsedModelBlock => {
    const key = normalizeLDrawPartId(name);
    let block = models.get(key);
    if (!block) {
      block = { name: name.trim(), key, refs: [], metadata: {} };
      models.set(key, block);
    }
    if (!rootKey) rootKey = key;
    return block;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const firstSpace = trimmed.indexOf(' ');
    const lineType = firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed;
    const rest = firstSpace >= 0 ? trimmed.slice(firstSpace + 1).trim() : '';

    if (lineType === '0') {
      const upper = rest.toUpperCase();
      if (upper.startsWith('FILE ')) {
        isMultiPart = true;
        const name = rest.slice(5).trim();
        if (!name) {
          warnings.push(`Line ${lineIdx + 1}: empty 0 FILE directive ignored.`);
          continue;
        }
        current = ensureCurrent(name);
        currentStep = 1;
      } else if (upper === 'NOFILE') {
        current = undefined;
      } else if (upper === 'STEP') {
        if (!current) {
          current = ensureCurrent(fallbackRootName);
        }
        currentStep += 1;
      } else if (upper.startsWith('NAME:')) {
        if (!current) current = ensureCurrent(fallbackRootName);
        current.metadata = { ...current.metadata, name: rest.slice(5).trim() };
      } else if (upper.startsWith('AUTHOR:')) {
        if (!current) current = ensureCurrent(fallbackRootName);
        current.metadata = { ...current.metadata, author: rest.slice(7).trim() };
      } else if (upper.startsWith('!LICENSE ')) {
        if (!current) current = ensureCurrent(fallbackRootName);
        current.metadata = { ...current.metadata, license: rest.slice(9).trim() };
      }
      continue;
    }

    if (lineType === '1') {
      if (!current) current = ensureCurrent(fallbackRootName);
      const tokens = rest.split(/\s+/);
      if (tokens.length < 14) {
        warnings.push(`Line ${lineIdx + 1}: malformed type-1 subfile reference (expected >= 14 tokens).`);
        continue;
      }
      const nums = tokens.slice(0, 13).map(Number);
      if (nums.some((n) => !Number.isFinite(n))) {
        warnings.push(`Line ${lineIdx + 1}: non-finite numeric token in type-1 subfile reference.`);
        continue;
      }
      const [colorCode, x, y, z, a, b, c, d, e, f, g, h, i] = nums;
      const rawPartId = tokens.slice(13).join(' ');
      const partId = normalizeLDrawPartId(rawPartId);
      current.refs.push({
        colorCode,
        step: currentStep,
        partId,
        rawPartId,
        transformMm: ldrawLineToMat4Mm(x, y, z, a, b, c, d, e, f, g, h, i),
      });
    }
  }

  if (!rootKey) {
    const empty = ensureCurrent(fallbackRootName);
    rootKey = empty.key;
  }

  return { models, rootKey, isMultiPart };
}

export function importLDrawAssembly(
  content: string,
  options?: LDrawImportOptions,
): LDrawImportResult {
  if (typeof content !== 'string') {
    throw new LDrawFormatError('importLDrawAssembly: content must be a string.');
  }

  const fallbackRootName = options?.rootModelName ?? 'model.ldr';
  const missingPartPolicy: LDrawMissingPartPolicy = options?.missingPartPolicy ?? 'placeholder';
  const defaultPlaceholderSizeMm: LDrawVec3 = options?.defaultPlaceholderSizeMm ?? [8, 9.6, 8];
  const maxRecursionDepth = options?.maxRecursionDepth ?? 32;
  if (!Number.isFinite(maxRecursionDepth) || !Number.isInteger(maxRecursionDepth) || maxRecursionDepth < 0) {
    throw new LDrawFormatError(
      `importLDrawAssembly: maxRecursionDepth must be a non-negative integer (got ${String(maxRecursionDepth)}).`,
    );
  }
  const maxInstances = options?.maxInstances ?? 100_000;
  if (!Number.isFinite(maxInstances) || !Number.isInteger(maxInstances) || maxInstances < 1) {
    throw new LDrawFormatError(
      `importLDrawAssembly: maxInstances must be a positive integer (got ${String(maxInstances)}).`,
    );
  }
  const maxVisitedRefs = Math.max(maxInstances * 16, 10_000);
  const warnings: string[] = [];

  const { models, rootKey, isMultiPart } = parseModelBlocks(content, fallbackRootName, warnings);
  const rootModel = models.get(rootKey)!;

  // Lightweight O(V+E) memoized DAG subtree reference-count pre-pass: aborts exponential
  // MPD diamond DAG blowups (and cycles / excessive depth) in < 1 ms before any matrix math.
  const subtreeCounts = new Map<string, { refs: number; leaves: number }>();
  const prepassStack = new Set<string>([rootKey]);
  const countSubtree = (model: ParsedModelBlock, depth: number): { refs: number; leaves: number } => {
    if (depth > maxRecursionDepth) {
      throw new LDrawFormatError(
        `LDraw submodel recursion exceeded maxRecursionDepth (${maxRecursionDepth}) at "${model.name}".`,
      );
    }
    const cached = subtreeCounts.get(model.key);
    if (cached) return cached;

    let refs = 0;
    let leaves = 0;
    for (const ref of model.refs) {
      refs += 1;
      const submodel = models.get(ref.partId);
      if (submodel) {
        if (prepassStack.has(submodel.key)) {
          throw new LDrawFormatError(
            `Circular LDraw submodel reference detected: "${model.name}" -> "${submodel.name}".`,
          );
        }
        prepassStack.add(submodel.key);
        try {
          const child = countSubtree(submodel, depth + 1);
          refs = Math.min(maxVisitedRefs + 1, refs + child.refs);
          leaves = Math.min(maxInstances + 1, leaves + child.leaves);
        } finally {
          prepassStack.delete(submodel.key);
        }
      } else {
        leaves = Math.min(maxInstances + 1, leaves + 1);
      }
      if (refs > maxVisitedRefs) {
        throw new LDrawFormatError(
          `LDraw submodel expansion exceeded reference budget (${maxVisitedRefs}) at "${model.name}" (possible MPD DAG blowup).`,
        );
      }
      if (missingPartPolicy !== 'skip' && leaves > maxInstances) {
        throw new LDrawFormatError(
          `LDraw instance count exceeded maxInstances (${maxInstances}) at "${model.name}".`,
        );
      }
    }

    const result = { refs, leaves };
    subtreeCounts.set(model.key, result);
    return result;
  };
  countSubtree(rootModel, 0);

  const instances: LDrawPartInstance[] = [];
  const missingCounts = new Map<string, number>();

  let instanceSeq = 0;
  let visitedRefs = 0;
  let maxStepSeen = 1;

  const expandModel = (
    model: ParsedModelBlock,
    parentTransform: LDrawMat4,
    inheritedColor: number,
    parentStep: number,
    stack: Set<string>,
    depth: number,
  ): void => {
    if (depth > maxRecursionDepth) {
      throw new LDrawFormatError(
        `LDraw submodel recursion exceeded maxRecursionDepth (${maxRecursionDepth}) at "${model.name}".`,
      );
    }

    for (const ref of model.refs) {
      visitedRefs += 1;
      if (visitedRefs > maxVisitedRefs) {
        throw new LDrawFormatError(
          `LDraw submodel expansion exceeded reference budget (${maxVisitedRefs}) at "${model.name}" (possible MPD DAG blowup).`,
        );
      }
      const effectiveColor = ref.colorCode === 16 ? inheritedColor : ref.colorCode;
      const worldTransform = multiplyMat4(parentTransform, ref.transformMm);
      const effectiveStep = depth === 0 ? ref.step : parentStep;
      if (effectiveStep > maxStepSeen) {
        maxStepSeen = effectiveStep;
      }

      const submodel = models.get(ref.partId);
      if (submodel) {
        if (stack.has(submodel.key)) {
          throw new LDrawFormatError(
            `Circular LDraw submodel reference detected: "${model.name}" -> "${submodel.name}".`,
          );
        }
        stack.add(submodel.key);
        try {
          expandModel(submodel, worldTransform, effectiveColor, effectiveStep, stack, depth + 1);
        } finally {
          stack.delete(submodel.key);
        }
        continue;
      }

      const match = options?.catalog?.resolvePart(ref.partId);
      if (!match) {
        missingCounts.set(ref.partId, (missingCounts.get(ref.partId) ?? 0) + 1);
        if (missingPartPolicy === 'error') {
          throw new LDrawFormatError(`Missing LDraw part in catalog: "${ref.partId}".`);
        }
        if (missingPartPolicy === 'skip') {
          continue;
        }
      }

      if (instanceSeq >= maxInstances) {
        throw new LDrawFormatError(
          `LDraw instance count exceeded maxInstances (${maxInstances}) at "${model.name}".`,
        );
      }
      instanceSeq += 1;
      instances.push({
        instanceId: `ldraw-${instanceSeq}`,
        partId: ref.partId,
        colorCode: effectiveColor,
        step: effectiveStep,
        sourceModel: model.name,
        transformMm: worldTransform,
        positionMm: [worldTransform[3], worldTransform[7], worldTransform[11]],
        resolution: match ? 'catalog' : 'placeholder',
        ...(match ? { catalogEntryId: match.catalogEntryId } : {}),
        ...(match?.placeholderSizeMm
          ? { placeholderSizeMm: match.placeholderSizeMm }
          : !match
            ? { placeholderSizeMm: defaultPlaceholderSizeMm }
            : {}),
      });
    }
  };

  expandModel(rootModel, identityMat4(), 16, 1, new Set([rootKey]), 0);

  const missingParts: LDrawMissingPartReport[] = [...missingCounts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([partId, count]) => ({
      partId,
      count,
      policyApplied: missingPartPolicy,
    }));

  const submodelNames = [...models.values()].map((m) => m.name);

  return {
    rootModelName: rootModel.name,
    isMultiPart,
    submodelNames,
    stepCount: maxStepSeen,
    instances,
    missingParts,
    warnings,
    metadata: rootModel.metadata,
  };
}

function formatNum(value: number, precision: number): string {
  const fixed = value.toFixed(precision);
  const trimmed = fixed.replace(/\.?0+$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

export function exportLDrawAssembly(
  instances: readonly LDrawExportInstance[],
  options?: LDrawExportOptions,
): string {
  const modelName = options?.modelName ?? 'model.ldr';
  const emitStepMarkers = options?.emitStepMarkers ?? true;
  const precision = options?.precision ?? 4;
  const lines: string[] = [];

  if (options?.wrapInMpd) {
    lines.push(`0 FILE ${modelName}`);
  }
  lines.push(`0 Name: ${modelName}`);
  if (options?.author) {
    lines.push(`0 Author: ${options.author}`);
  }
  if (options?.license) {
    lines.push(`0 !LICENSE ${options.license}`);
  }

  const ordered = instances
    .map((inst, index) => ({
      inst,
      index,
      step: inst.step !== undefined && Number.isFinite(inst.step) && inst.step >= 1 ? Math.floor(inst.step) : 1,
    }))
    .sort((a, b) => a.step - b.step || a.index - b.index);

  let currentStep = 1;
  for (const entry of ordered) {
    if (emitStepMarkers && entry.step > currentStep) {
      while (currentStep < entry.step) {
        lines.push('0 STEP');
        currentStep += 1;
      }
    }

    const { inst } = entry;
    const partId = normalizeLDrawPartId(inst.partId);
    if (!partId) {
      throw new LDrawFormatError('exportLDrawAssembly: instance partId must be non-empty.');
    }
    const colorCode = inst.colorCode !== undefined && Number.isFinite(inst.colorCode)
      ? Math.floor(inst.colorCode)
      : 16;

    const mat: LDrawMat4 = inst.transformMm
      ? inst.transformMm
      : [
          1, 0, 0, inst.positionMm?.[0] ?? 0,
          0, 1, 0, inst.positionMm?.[1] ?? 0,
          0, 0, 1, inst.positionMm?.[2] ?? 0,
          0, 0, 0, 1,
        ];

    if (mat.some((v) => !Number.isFinite(v))) {
      throw new LDrawFormatError(`exportLDrawAssembly: non-finite transform value for part "${partId}".`);
    }

    const x = formatNum(mmToLdu(mat[3]), precision);
    const y = formatNum(mmToLdu(mat[7]), precision);
    const z = formatNum(mmToLdu(mat[11]), precision);
    const a = formatNum(mat[0], precision);
    const b = formatNum(mat[1], precision);
    const c = formatNum(mat[2], precision);
    const d = formatNum(mat[4], precision);
    const e = formatNum(mat[5], precision);
    const f = formatNum(mat[6], precision);
    const g = formatNum(mat[8], precision);
    const h = formatNum(mat[9], precision);
    const i = formatNum(mat[10], precision);

    lines.push(`1 ${colorCode} ${x} ${y} ${z} ${a} ${b} ${c} ${d} ${e} ${f} ${g} ${h} ${i} ${partId}`);
  }

  if (options?.wrapInMpd) {
    lines.push('0 NOFILE');
  }

  return `${lines.join('\n')}\n`;
}

export function measureLDrawRoundTripErrorMm(
  original: readonly LDrawExportInstance[],
  reimported: readonly LDrawPartInstance[],
): LDrawRoundTripError {
  if (original.length !== reimported.length) {
    return {
      instanceCountMatches: false,
      stepsMatch: false,
      partIdsMatch: false,
      colorCodesMatch: false,
      maxPositionErrorMm: Number.POSITIVE_INFINITY,
      maxMatrixElementError: Number.POSITIVE_INFINITY,
    };
  }

  // Order original using the exact same canonical stable step comparator as exportLDrawAssembly.
  const orderedOriginal = original
    .map((inst, index) => ({
      inst,
      index,
      step: inst.step !== undefined && Number.isFinite(inst.step) && inst.step >= 1 ? Math.floor(inst.step) : 1,
    }))
    .sort((a, b) => a.step - b.step || a.index - b.index);

  let stepsMatch = true;
  let partIdsMatch = true;
  let colorCodesMatch = true;
  let maxPositionErrorMm = 0;
  let maxMatrixElementError = 0;

  for (let idx = 0; idx < orderedOriginal.length; idx += 1) {
    const { inst: src, step: srcStep } = orderedOriginal[idx];
    const dst = reimported[idx];
    if (srcStep !== dst.step) stepsMatch = false;
    if (normalizeLDrawPartId(src.partId) !== dst.partId) partIdsMatch = false;
    const srcColor = src.colorCode !== undefined && Number.isFinite(src.colorCode)
      ? Math.floor(src.colorCode)
      : 16;
    if (srcColor !== dst.colorCode) colorCodesMatch = false;

    const srcMat: LDrawMat4 = src.transformMm
      ? src.transformMm
      : [
          1, 0, 0, src.positionMm?.[0] ?? 0,
          0, 1, 0, src.positionMm?.[1] ?? 0,
          0, 0, 1, src.positionMm?.[2] ?? 0,
          0, 0, 0, 1,
        ];
    const posErr = Math.hypot(
      srcMat[3] - dst.positionMm[0],
      srcMat[7] - dst.positionMm[1],
      srcMat[11] - dst.positionMm[2],
    );
    if (posErr > maxPositionErrorMm) maxPositionErrorMm = posErr;

    for (let k = 0; k < 16; k += 1) {
      const err = Math.abs(srcMat[k] - dst.transformMm[k]);
      if (err > maxMatrixElementError) maxMatrixElementError = err;
    }
  }

  return {
    instanceCountMatches: true,
    stepsMatch,
    partIdsMatch,
    colorCodesMatch,
    maxPositionErrorMm,
    maxMatrixElementError,
  };
}
