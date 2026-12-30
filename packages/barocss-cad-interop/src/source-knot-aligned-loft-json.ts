import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const SOURCE_KNOT_ALIGNED_LOFT_LIMITS = Object.freeze({ utf8Bytes:16777216, utf16Units:16777216, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadSourceKnotAlignedLoftDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadSourceKnotAlignedLoftDiagnosticCode = typeof BaroCadSourceKnotAlignedLoftDiagnosticCode[keyof typeof BaroCadSourceKnotAlignedLoftDiagnosticCode];
export interface SourceKnotAlignedLoftJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface SourceKnotAlignedLoftOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface SourceKnotAlignedLoftJsonDecoded { value:unknown; metrics:SourceKnotAlignedLoftJsonMetrics }
export interface SourceKnotAlignedLoftOwnDataCopy { value:unknown; metrics:SourceKnotAlignedLoftOwnCopyMetrics }
export class BaroCadSourceKnotAlignedLoftReadError extends Error {
  readonly code:BaroCadSourceKnotAlignedLoftDiagnosticCode;
  constructor(code:BaroCadSourceKnotAlignedLoftDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadSourceKnotAlignedLoftReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function sourceKnotAlignedLoftUtf8Bytes(text: string, code: BaroCadSourceKnotAlignedLoftDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadSourceKnotAlignedLoftReadError(c, m, cause), code);
}

export function parseSourceKnotAlignedLoftJson(text: string): SourceKnotAlignedLoftJsonDecoded {
  return parseStrictJsonDocument(
    text,
    SOURCE_KNOT_ALIGNED_LOFT_LIMITS,
    (c, m, cause) => new BaroCadSourceKnotAlignedLoftReadError(c, m, cause),
    'Source knot-aligned Loft JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copySourceKnotAlignedLoftOwnData(input: unknown): SourceKnotAlignedLoftOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    SOURCE_KNOT_ALIGNED_LOFT_LIMITS,
    (cause) => cause instanceof BaroCadSourceKnotAlignedLoftReadError,
    (c, m, cause) => new BaroCadSourceKnotAlignedLoftReadError(c, m, cause),
  );
}
