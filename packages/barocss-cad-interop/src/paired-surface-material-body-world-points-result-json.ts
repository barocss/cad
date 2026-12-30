import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const PAIRED_SURFACE_MATERIAL_BODY_WORLD_POINTS_LIMITS = Object.freeze({ utf8Bytes:16777216, utf16Units:16777216, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode = typeof BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode[keyof typeof BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode];
export interface PairedSurfaceMaterialBodyWorldPointsJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface PairedSurfaceMaterialBodyWorldPointsOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface PairedSurfaceMaterialBodyWorldPointsJsonDecoded { value:unknown; metrics:PairedSurfaceMaterialBodyWorldPointsJsonMetrics }
export interface PairedSurfaceMaterialBodyWorldPointsOwnDataCopy { value:unknown; metrics:PairedSurfaceMaterialBodyWorldPointsOwnCopyMetrics }
export class BaroCadPairedSurfaceMaterialBodyWorldPointsReadError extends Error {
  readonly code:BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode;
  constructor(code:BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadPairedSurfaceMaterialBodyWorldPointsReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadPairedSurfaceMaterialBodyWorldPointsDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadPairedSurfaceMaterialBodyWorldPointsReadError(c, m, cause), code);
}

export function parsePairedSurfaceMaterialBodyWorldPointsJson(text: string): PairedSurfaceMaterialBodyWorldPointsJsonDecoded {
  return parseStrictJsonDocument(
    text,
    PAIRED_SURFACE_MATERIAL_BODY_WORLD_POINTS_LIMITS,
    (c, m, cause) => new BaroCadPairedSurfaceMaterialBodyWorldPointsReadError(c, m, cause),
    'Qualified Body JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyPairedSurfaceMaterialBodyWorldPointsOwnData(input: unknown): PairedSurfaceMaterialBodyWorldPointsOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    PAIRED_SURFACE_MATERIAL_BODY_WORLD_POINTS_LIMITS,
    (cause) => cause instanceof BaroCadPairedSurfaceMaterialBodyWorldPointsReadError,
    (c, m, cause) => new BaroCadPairedSurfaceMaterialBodyWorldPointsReadError(c, m, cause),
  );
}
