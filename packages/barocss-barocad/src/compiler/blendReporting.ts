import type { BarocadSkippedBlend } from '../types.js';
import type { SliceEvaluatorContext } from './types.js';

export interface RecordSkippedBlendInput {
  readonly line: number;
  readonly op: 'fillet' | 'chamfer';
  readonly bodyId: string;
  readonly requestedValue: number;
  readonly edgeFilter?: string;
  readonly status: 'skipped' | 'partial';
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly totalCount: number;
  readonly reason: string;
  readonly shellThickness?: number;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Records a skipped or partially applied `fillet`/`chamfer` operation in structured
 * compiler output (`skippedBlends`) and returns an optional thin-shell wall-limit
 * warning suffix (`max radius < t/2`, suggested safe radius) when applicable (#5841).
 */
export function recordSkippedBlend(
  ctx: SliceEvaluatorContext,
  input: RecordSkippedBlendInput,
): string {
  const codeMatch = input.reason.match(/\[([A-Z][A-Z0-9_]{2,})\]/);
  let code = codeMatch?.[1];
  if (!code) {
    if (/matched 0 edges|no edges found/i.test(input.reason)) code = 'ZERO_MATCHING_EDGES';
    else if (/only tangent seam edges/i.test(input.reason)) code = 'TANGENT_FACES';
    else if (/missing edge|ambiguous edge/i.test(input.reason)) code = 'UNRESOLVED_EDGE';
  }

  const maxMatch = input.reason.match(/\bmax\s+(?:radius|distance)\s+([0-9]+(?:\.[0-9]+)?)\s*mm\b/i);
  const kernelMax = maxMatch ? Number(maxMatch[1]) : undefined;
  const shellT =
    typeof input.shellThickness === 'number' && Number.isFinite(input.shellThickness) && input.shellThickness > 0
      ? input.shellThickness
      : undefined;
  const shellHalfT = shellT !== undefined ? Number((shellT * 0.5).toPrecision(6)) : undefined;
  const isEdgeSelectionOnlySkip =
    code === 'ZERO_MATCHING_EDGES' || code === 'TANGENT_FACES' || code === 'UNRESOLVED_EDGE';
  const shellWallLimited =
    !isEdgeSelectionOnlySkip
    && shellHalfT !== undefined
    && (code === 'RADIUS_EXCEEDS_FACE' || input.requestedValue >= shellHalfT - 1e-6);

  let maxSafeRadius: number | undefined;
  if (!isEdgeSelectionOnlySkip && kernelMax !== undefined && Number.isFinite(kernelMax) && kernelMax > 0) {
    maxSafeRadius = shellWallLimited && shellHalfT !== undefined
      ? Math.min(kernelMax, shellHalfT)
      : kernelMax;
  } else if (shellWallLimited && shellHalfT !== undefined) {
    maxSafeRadius = shellHalfT;
  }

  let suggestedRadius: number | undefined;
  if (maxSafeRadius !== undefined && maxSafeRadius > 0) {
    const raw = round3(maxSafeRadius * 0.9);
    suggestedRadius = raw > 0 && raw < maxSafeRadius
      ? raw
      : Number((maxSafeRadius * 0.9).toPrecision(2));
  }

  const entry: BarocadSkippedBlend = {
    line: input.line,
    op: input.op,
    bodyId: input.bodyId,
    requestedValue: input.requestedValue,
    ...(input.edgeFilter ? { edgeFilter: input.edgeFilter } : {}),
    status: input.status,
    appliedCount: input.appliedCount,
    skippedCount: input.skippedCount,
    totalCount: input.totalCount,
    reason: input.reason,
    ...(code ? { code } : {}),
    ...(shellT !== undefined ? { shellThickness: shellT } : {}),
    ...(maxSafeRadius !== undefined ? { maxSafeRadius } : {}),
    ...(suggestedRadius !== undefined ? { suggestedRadius } : {}),
  };
  ctx.skippedBlends?.push(entry);

  if (shellWallLimited && shellT !== undefined && maxSafeRadius !== undefined && suggestedRadius !== undefined) {
    const param = input.op === 'fillet' ? 'r' : 'd';
    const fmtT = shellT >= 0.01 ? round3(shellT) : Number(shellT.toPrecision(3));
    const fmtMax = maxSafeRadius >= 0.01 ? round3(maxSafeRadius) : Number(maxSafeRadius.toPrecision(3));
    return `; shell wall thickness t=${fmtT} mm limits max ${input.op === 'fillet' ? 'radius' : 'distance'} < ${fmtMax} mm (try ${param} <= ${suggestedRadius} mm)`;
  }
  return '';
}
