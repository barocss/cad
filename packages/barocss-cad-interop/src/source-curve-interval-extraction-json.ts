import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const SOURCE_CURVE_INTERVAL_LIMITS = Object.freeze({ utf8Bytes:2097152, utf16Units:2097152, values:1048576, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadSourceCurveIntervalExtractionDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadSourceCurveIntervalExtractionDiagnosticCode = typeof BaroCadSourceCurveIntervalExtractionDiagnosticCode[keyof typeof BaroCadSourceCurveIntervalExtractionDiagnosticCode];
export interface SourceCurveIntervalJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface SourceCurveIntervalOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface SourceCurveIntervalJsonDecoded { value:unknown; metrics:SourceCurveIntervalJsonMetrics }
export interface SourceCurveIntervalOwnDataCopy { value:unknown; metrics:SourceCurveIntervalOwnCopyMetrics }
export class BaroCadSourceCurveIntervalExtractionReadError extends Error {
  readonly code:BaroCadSourceCurveIntervalExtractionDiagnosticCode;
  constructor(code:BaroCadSourceCurveIntervalExtractionDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadSourceCurveIntervalExtractionReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function sourceCurveIntervalUtf8Bytes(text: string, code: BaroCadSourceCurveIntervalExtractionDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadSourceCurveIntervalExtractionReadError(c, m, cause), code);
}

export function parseSourceCurveIntervalJson(text: string): SourceCurveIntervalJsonDecoded {
  return parseStrictJsonDocument(
    text,
    SOURCE_CURVE_INTERVAL_LIMITS,
    (c, m, cause) => new BaroCadSourceCurveIntervalExtractionReadError(c, m, cause),
    'Source Curve interval extraction JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copySourceCurveIntervalOwnData(input: unknown): SourceCurveIntervalOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    SOURCE_CURVE_INTERVAL_LIMITS,
    (cause) => cause instanceof BaroCadSourceCurveIntervalExtractionReadError,
    (c, m, cause) => new BaroCadSourceCurveIntervalExtractionReadError(c, m, cause),
  );
}
