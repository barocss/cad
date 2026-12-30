import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const SOURCE_CURVE_DEGREE_ELEVATION_LIMITS = Object.freeze({ utf8Bytes:2097152, utf16Units:2097152, values:1048576, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadSourceCurveDegreeElevationDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadSourceCurveDegreeElevationDiagnosticCode = typeof BaroCadSourceCurveDegreeElevationDiagnosticCode[keyof typeof BaroCadSourceCurveDegreeElevationDiagnosticCode];
export interface SourceCurveDegreeElevationJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface SourceCurveDegreeElevationOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface SourceCurveDegreeElevationJsonDecoded { value:unknown; metrics:SourceCurveDegreeElevationJsonMetrics }
export interface SourceCurveDegreeElevationOwnDataCopy { value:unknown; metrics:SourceCurveDegreeElevationOwnCopyMetrics }
export class BaroCadSourceCurveDegreeElevationReadError extends Error {
  readonly code:BaroCadSourceCurveDegreeElevationDiagnosticCode;
  constructor(code:BaroCadSourceCurveDegreeElevationDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadSourceCurveDegreeElevationReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function sourceCurveDegreeElevationUtf8Bytes(text: string, code: BaroCadSourceCurveDegreeElevationDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadSourceCurveDegreeElevationReadError(c, m, cause), code);
}

export function parseSourceCurveDegreeElevationJson(text: string): SourceCurveDegreeElevationJsonDecoded {
  return parseStrictJsonDocument(
    text,
    SOURCE_CURVE_DEGREE_ELEVATION_LIMITS,
    (c, m, cause) => new BaroCadSourceCurveDegreeElevationReadError(c, m, cause),
    'Source Curve degree elevation JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copySourceCurveDegreeElevationOwnData(input: unknown): SourceCurveDegreeElevationOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    SOURCE_CURVE_DEGREE_ELEVATION_LIMITS,
    (cause) => cause instanceof BaroCadSourceCurveDegreeElevationReadError,
    (c, m, cause) => new BaroCadSourceCurveDegreeElevationReadError(c, m, cause),
  );
}
