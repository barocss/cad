import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const PAIRED_SURFACE_INTERSECTION_BRANCH_LIMITS = Object.freeze({ utf8Bytes:4194304, utf16Units:4194304, values:1048576, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadPairedSurfaceIntersectionBranchDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadPairedSurfaceIntersectionBranchDiagnosticCode = typeof BaroCadPairedSurfaceIntersectionBranchDiagnosticCode[keyof typeof BaroCadPairedSurfaceIntersectionBranchDiagnosticCode];
export interface PairedSurfaceIntersectionBranchJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface PairedSurfaceIntersectionBranchOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface PairedSurfaceIntersectionBranchJsonDecoded { value:unknown; metrics:PairedSurfaceIntersectionBranchJsonMetrics }
export interface PairedSurfaceIntersectionBranchOwnDataCopy { value:unknown; metrics:PairedSurfaceIntersectionBranchOwnCopyMetrics }
export class BaroCadPairedSurfaceIntersectionBranchReadError extends Error {
  readonly code:BaroCadPairedSurfaceIntersectionBranchDiagnosticCode;
  constructor(code:BaroCadPairedSurfaceIntersectionBranchDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadPairedSurfaceIntersectionBranchReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function pairedSurfaceIntersectionBranchUtf8Bytes(text: string, code: BaroCadPairedSurfaceIntersectionBranchDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadPairedSurfaceIntersectionBranchReadError(c, m, cause), code);
}

export function parsePairedSurfaceIntersectionBranchJson(text: string): PairedSurfaceIntersectionBranchJsonDecoded {
  return parseStrictJsonDocument(
    text,
    PAIRED_SURFACE_INTERSECTION_BRANCH_LIMITS,
    (c, m, cause) => new BaroCadPairedSurfaceIntersectionBranchReadError(c, m, cause),
    'Paired Surface intersection branch JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyPairedSurfaceIntersectionBranchOwnData(input: unknown): PairedSurfaceIntersectionBranchOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    PAIRED_SURFACE_INTERSECTION_BRANCH_LIMITS,
    (cause) => cause instanceof BaroCadPairedSurfaceIntersectionBranchReadError,
    (c, m, cause) => new BaroCadPairedSurfaceIntersectionBranchReadError(c, m, cause),
  );
}
