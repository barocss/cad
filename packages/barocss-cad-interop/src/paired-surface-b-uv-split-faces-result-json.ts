import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const PAIRED_SURFACE_B_UV_SPLIT_FACES_LIMITS = Object.freeze({ utf8Bytes:16777216, utf16Units:16777216, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode = typeof BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode[keyof typeof BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode];
export interface PairedSurfaceBUVSplitFacesJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface PairedSurfaceBUVSplitFacesOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface PairedSurfaceBUVSplitFacesJsonDecoded { value:unknown; metrics:PairedSurfaceBUVSplitFacesJsonMetrics }
export interface PairedSurfaceBUVSplitFacesOwnDataCopy { value:unknown; metrics:PairedSurfaceBUVSplitFacesOwnCopyMetrics }
export class BaroCadPairedSurfaceBUVSplitFacesReadError extends Error {
  readonly code:BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode;
  constructor(code:BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadPairedSurfaceBUVSplitFacesReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadPairedSurfaceBUVSplitFacesDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadPairedSurfaceBUVSplitFacesReadError(c, m, cause), code);
}

export function parsePairedSurfaceBUVSplitFacesJson(text: string): PairedSurfaceBUVSplitFacesJsonDecoded {
  return parseStrictJsonDocument(
    text,
    PAIRED_SURFACE_B_UV_SPLIT_FACES_LIMITS,
    (c, m, cause) => new BaroCadPairedSurfaceBUVSplitFacesReadError(c, m, cause),
    'Qualified Body JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyPairedSurfaceBUVSplitFacesOwnData(input: unknown): PairedSurfaceBUVSplitFacesOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    PAIRED_SURFACE_B_UV_SPLIT_FACES_LIMITS,
    (cause) => cause instanceof BaroCadPairedSurfaceBUVSplitFacesReadError,
    (c, m, cause) => new BaroCadPairedSurfaceBUVSplitFacesReadError(c, m, cause),
  );
}
