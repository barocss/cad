import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const QUALIFIED_BODY_LIMITS = Object.freeze({ utf8Bytes:2097152, utf16Units:2097152, values:1048576, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadQualifiedBodyDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadQualifiedBodyDiagnosticCode = typeof BaroCadQualifiedBodyDiagnosticCode[keyof typeof BaroCadQualifiedBodyDiagnosticCode];
export interface QualifiedBodyJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface QualifiedBodyOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface QualifiedBodyJsonDecoded { value:unknown; metrics:QualifiedBodyJsonMetrics }
export interface QualifiedBodyOwnDataCopy { value:unknown; metrics:QualifiedBodyOwnCopyMetrics }
export class BaroCadQualifiedBodyReadError extends Error {
  readonly code:BaroCadQualifiedBodyDiagnosticCode;
  constructor(code:BaroCadQualifiedBodyDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadQualifiedBodyReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadQualifiedBodyDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadQualifiedBodyReadError(c, m, cause), code);
}

export function parseQualifiedBodyJson(text: string): QualifiedBodyJsonDecoded {
  return parseStrictJsonDocument(
    text,
    QUALIFIED_BODY_LIMITS,
    (c, m, cause) => new BaroCadQualifiedBodyReadError(c, m, cause),
    'Qualified Body JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyQualifiedBodyOwnData(input: unknown): QualifiedBodyOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    QUALIFIED_BODY_LIMITS,
    (cause) => cause instanceof BaroCadQualifiedBodyReadError,
    (c, m, cause) => new BaroCadQualifiedBodyReadError(c, m, cause),
  );
}
