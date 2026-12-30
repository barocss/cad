import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const EXACT_PAIRED_VLINEAR_SURFACE_INTERSECTION_LIMITS = Object.freeze({ utf8Bytes:4194304, utf16Units:4194304, values:1048576, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode = typeof BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode[keyof typeof BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode];
export interface ExactPairedVLinearSurfaceIntersectionJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface ExactPairedVLinearSurfaceIntersectionOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface ExactPairedVLinearSurfaceIntersectionJsonDecoded { value:unknown; metrics:ExactPairedVLinearSurfaceIntersectionJsonMetrics }
export interface ExactPairedVLinearSurfaceIntersectionOwnDataCopy { value:unknown; metrics:ExactPairedVLinearSurfaceIntersectionOwnCopyMetrics }
export class BaroCadExactPairedVLinearSurfaceIntersectionReadError extends Error {
  readonly code:BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode;
  constructor(code:BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadExactPairedVLinearSurfaceIntersectionReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadExactPairedVLinearSurfaceIntersectionDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadExactPairedVLinearSurfaceIntersectionReadError(c, m, cause), code);
}

export function parseExactPairedVLinearSurfaceIntersectionJson(text: string): ExactPairedVLinearSurfaceIntersectionJsonDecoded {
  return parseStrictJsonDocument(
    text,
    EXACT_PAIRED_VLINEAR_SURFACE_INTERSECTION_LIMITS,
    (c, m, cause) => new BaroCadExactPairedVLinearSurfaceIntersectionReadError(c, m, cause),
    'Exact paired V-linear Surface intersection JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyExactPairedVLinearSurfaceIntersectionOwnData(input: unknown): ExactPairedVLinearSurfaceIntersectionOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    EXACT_PAIRED_VLINEAR_SURFACE_INTERSECTION_LIMITS,
    (cause) => cause instanceof BaroCadExactPairedVLinearSurfaceIntersectionReadError,
    (c, m, cause) => new BaroCadExactPairedVLinearSurfaceIntersectionReadError(c, m, cause),
  );
}
