import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const PAIRED_SURFACE_UV_FACE_CLASSIFICATION_LIMITS = Object.freeze({ utf8Bytes:16777216, utf16Units:16777216, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode = typeof BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode[keyof typeof BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode];
export interface PairedSurfaceUVFaceClassificationJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface PairedSurfaceUVFaceClassificationOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface PairedSurfaceUVFaceClassificationJsonDecoded { value:unknown; metrics:PairedSurfaceUVFaceClassificationJsonMetrics }
export interface PairedSurfaceUVFaceClassificationOwnDataCopy { value:unknown; metrics:PairedSurfaceUVFaceClassificationOwnCopyMetrics }
export class BaroCadPairedSurfaceUVFaceClassificationReadError extends Error {
  readonly code:BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode;
  constructor(code:BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadPairedSurfaceUVFaceClassificationReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadPairedSurfaceUVFaceClassificationDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadPairedSurfaceUVFaceClassificationReadError(c, m, cause), code);
}

export function parsePairedSurfaceUVFaceClassificationJson(text: string): PairedSurfaceUVFaceClassificationJsonDecoded {
  return parseStrictJsonDocument(
    text,
    PAIRED_SURFACE_UV_FACE_CLASSIFICATION_LIMITS,
    (c, m, cause) => new BaroCadPairedSurfaceUVFaceClassificationReadError(c, m, cause),
    'Qualified Body JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyPairedSurfaceUVFaceClassificationOwnData(input: unknown): PairedSurfaceUVFaceClassificationOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    PAIRED_SURFACE_UV_FACE_CLASSIFICATION_LIMITS,
    (cause) => cause instanceof BaroCadPairedSurfaceUVFaceClassificationReadError,
    (c, m, cause) => new BaroCadPairedSurfaceUVFaceClassificationReadError(c, m, cause),
  );
}
