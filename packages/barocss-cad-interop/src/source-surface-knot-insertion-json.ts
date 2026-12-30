import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const SOURCE_SURFACE_KNOT_LIMITS = Object.freeze({ utf8Bytes:4194304, utf16Units:4194304, values:1048576, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadSourceSurfaceKnotInsertionDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadSourceSurfaceKnotInsertionDiagnosticCode = typeof BaroCadSourceSurfaceKnotInsertionDiagnosticCode[keyof typeof BaroCadSourceSurfaceKnotInsertionDiagnosticCode];
export interface SourceSurfaceKnotJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface SourceSurfaceKnotOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface SourceSurfaceKnotJsonDecoded { value:unknown; metrics:SourceSurfaceKnotJsonMetrics }
export interface SourceSurfaceKnotOwnDataCopy { value:unknown; metrics:SourceSurfaceKnotOwnCopyMetrics }
export class BaroCadSourceSurfaceKnotInsertionReadError extends Error {
  readonly code:BaroCadSourceSurfaceKnotInsertionDiagnosticCode;
  constructor(code:BaroCadSourceSurfaceKnotInsertionDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadSourceSurfaceKnotInsertionReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function sourceSurfaceKnotUtf8Bytes(text: string, code: BaroCadSourceSurfaceKnotInsertionDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadSourceSurfaceKnotInsertionReadError(c, m, cause), code);
}

export function parseSourceSurfaceKnotJson(text: string): SourceSurfaceKnotJsonDecoded {
  return parseStrictJsonDocument(
    text,
    SOURCE_SURFACE_KNOT_LIMITS,
    (c, m, cause) => new BaroCadSourceSurfaceKnotInsertionReadError(c, m, cause),
    'Source Surface knot insertion JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copySourceSurfaceKnotOwnData(input: unknown): SourceSurfaceKnotOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    SOURCE_SURFACE_KNOT_LIMITS,
    (cause) => cause instanceof BaroCadSourceSurfaceKnotInsertionReadError,
    (c, m, cause) => new BaroCadSourceSurfaceKnotInsertionReadError(c, m, cause),
  );
}
