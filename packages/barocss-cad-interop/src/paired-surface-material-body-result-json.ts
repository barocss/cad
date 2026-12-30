import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const PAIRED_SURFACE_MATERIAL_BODY_LIMITS = Object.freeze({ utf8Bytes:16777216, utf16Units:16777216, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadPairedSurfaceMaterialBodyDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadPairedSurfaceMaterialBodyDiagnosticCode = typeof BaroCadPairedSurfaceMaterialBodyDiagnosticCode[keyof typeof BaroCadPairedSurfaceMaterialBodyDiagnosticCode];
export interface PairedSurfaceMaterialBodyJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface PairedSurfaceMaterialBodyOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface PairedSurfaceMaterialBodyJsonDecoded { value:unknown; metrics:PairedSurfaceMaterialBodyJsonMetrics }
export interface PairedSurfaceMaterialBodyOwnDataCopy { value:unknown; metrics:PairedSurfaceMaterialBodyOwnCopyMetrics }
export class BaroCadPairedSurfaceMaterialBodyReadError extends Error {
  readonly code:BaroCadPairedSurfaceMaterialBodyDiagnosticCode;
  constructor(code:BaroCadPairedSurfaceMaterialBodyDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadPairedSurfaceMaterialBodyReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadPairedSurfaceMaterialBodyDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadPairedSurfaceMaterialBodyReadError(c, m, cause), code);
}

export function parsePairedSurfaceMaterialBodyJson(text: string): PairedSurfaceMaterialBodyJsonDecoded {
  return parseStrictJsonDocument(
    text,
    PAIRED_SURFACE_MATERIAL_BODY_LIMITS,
    (c, m, cause) => new BaroCadPairedSurfaceMaterialBodyReadError(c, m, cause),
    'Qualified Body JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyPairedSurfaceMaterialBodyOwnData(input: unknown): PairedSurfaceMaterialBodyOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    PAIRED_SURFACE_MATERIAL_BODY_LIMITS,
    (cause) => cause instanceof BaroCadPairedSurfaceMaterialBodyReadError,
    (c, m, cause) => new BaroCadPairedSurfaceMaterialBodyReadError(c, m, cause),
  );
}
