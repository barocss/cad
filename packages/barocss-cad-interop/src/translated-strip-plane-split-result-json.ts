import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const TRANSLATED_STRIP_PLANE_SPLIT_LIMITS = Object.freeze({ utf8Bytes:12582912, utf16Units:12582912, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadTranslatedStripPlaneSplitDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadTranslatedStripPlaneSplitDiagnosticCode = typeof BaroCadTranslatedStripPlaneSplitDiagnosticCode[keyof typeof BaroCadTranslatedStripPlaneSplitDiagnosticCode];
export interface TranslatedStripPlaneSplitJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface TranslatedStripPlaneSplitOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface TranslatedStripPlaneSplitJsonDecoded { value:unknown; metrics:TranslatedStripPlaneSplitJsonMetrics }
export interface TranslatedStripPlaneSplitOwnDataCopy { value:unknown; metrics:TranslatedStripPlaneSplitOwnCopyMetrics }
export class BaroCadTranslatedStripPlaneSplitReadError extends Error {
  readonly code:BaroCadTranslatedStripPlaneSplitDiagnosticCode;
  constructor(code:BaroCadTranslatedStripPlaneSplitDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadTranslatedStripPlaneSplitReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function translatedStripPlaneSplitUtf8Bytes(text: string, code: BaroCadTranslatedStripPlaneSplitDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadTranslatedStripPlaneSplitReadError(c, m, cause), code);
}

export function parseTranslatedStripPlaneSplitJson(text: string): TranslatedStripPlaneSplitJsonDecoded {
  return parseStrictJsonDocument(
    text,
    TRANSLATED_STRIP_PLANE_SPLIT_LIMITS,
    (c, m, cause) => new BaroCadTranslatedStripPlaneSplitReadError(c, m, cause),
    'Translated strip Plane Split JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyTranslatedStripPlaneSplitOwnData(input: unknown): TranslatedStripPlaneSplitOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    TRANSLATED_STRIP_PLANE_SPLIT_LIMITS,
    (cause) => cause instanceof BaroCadTranslatedStripPlaneSplitReadError,
    (c, m, cause) => new BaroCadTranslatedStripPlaneSplitReadError(c, m, cause),
  );
}
