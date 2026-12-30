import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const TRANSLATED_STRIP_INTERVAL_BOOLEAN_LIMITS = Object.freeze({ utf8Bytes:12582912, utf16Units:12582912, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadTranslatedStripIntervalBooleanDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadTranslatedStripIntervalBooleanDiagnosticCode = typeof BaroCadTranslatedStripIntervalBooleanDiagnosticCode[keyof typeof BaroCadTranslatedStripIntervalBooleanDiagnosticCode];
export interface TranslatedStripIntervalBooleanJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface TranslatedStripIntervalBooleanOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface TranslatedStripIntervalBooleanJsonDecoded { value:unknown; metrics:TranslatedStripIntervalBooleanJsonMetrics }
export interface TranslatedStripIntervalBooleanOwnDataCopy { value:unknown; metrics:TranslatedStripIntervalBooleanOwnCopyMetrics }
export class BaroCadTranslatedStripIntervalBooleanReadError extends Error {
  readonly code:BaroCadTranslatedStripIntervalBooleanDiagnosticCode;
  constructor(code:BaroCadTranslatedStripIntervalBooleanDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadTranslatedStripIntervalBooleanReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadTranslatedStripIntervalBooleanDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadTranslatedStripIntervalBooleanReadError(c, m, cause), code);
}

export function parseTranslatedStripIntervalBooleanJson(text: string): TranslatedStripIntervalBooleanJsonDecoded {
  return parseStrictJsonDocument(
    text,
    TRANSLATED_STRIP_INTERVAL_BOOLEAN_LIMITS,
    (c, m, cause) => new BaroCadTranslatedStripIntervalBooleanReadError(c, m, cause),
    'Translated-strip interval Boolean JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyTranslatedStripIntervalBooleanOwnData(input: unknown): TranslatedStripIntervalBooleanOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    TRANSLATED_STRIP_INTERVAL_BOOLEAN_LIMITS,
    (cause) => cause instanceof BaroCadTranslatedStripIntervalBooleanReadError,
    (c, m, cause) => new BaroCadTranslatedStripIntervalBooleanReadError(c, m, cause),
  );
}
