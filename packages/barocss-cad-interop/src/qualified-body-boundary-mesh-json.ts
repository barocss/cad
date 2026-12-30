import {
  copyStrictOwnDataDocument,
  parseStrictJsonDocument,
  strictScalarUtf8Bytes,
} from './internal/strict-json-codec.js';

export const QUALIFIED_BODY_BOUNDARY_MESH_LIMITS = Object.freeze({ utf8Bytes:4194304, utf16Units:4194304, values:4194304, depth:64, recordFields:64, arrayElements:8192, stringUnits:262144, keyUnits:128 } as const);
export const BaroCadQualifiedBodyBoundaryMeshDiagnosticCode = Object.freeze({ INPUT:'INPUT', JSON:'JSON', OWNED:'OWNED', BUDGET:'BUDGET', SCHEMA:'SCHEMA', NATIVE:'NATIVE' } as const);
export type BaroCadQualifiedBodyBoundaryMeshDiagnosticCode = typeof BaroCadQualifiedBodyBoundaryMeshDiagnosticCode[keyof typeof BaroCadQualifiedBodyBoundaryMeshDiagnosticCode];
export interface QualifiedBodyBoundaryMeshJsonMetrics {
  pass:'strict-json-decode'; rawUtf8Bytes:number; rawUtf16Units:number; parsedValues:number;
  maxDepth:number; maxRecordFields:number; maxArrayElements:number; maxStringUnits:number;
  decodedKeys:number; numberTokens:number; negativeZeroNumbers:number;
}
export interface QualifiedBodyBoundaryMeshOwnCopyMetrics {
  pass:'descriptor-own-copy'; copiedOccurrences:number; maxDepth:number; maxRecordFields:number;
  maxArrayElements:number; maxStringUnits:number; propertyKeys:number; negativeZeroNumbers:number;
  aliasOccurrences:number; uniqueObjects:number; canonicalUtf8Bytes:number; canonicalUtf16Units:number;
}
export interface QualifiedBodyBoundaryMeshJsonDecoded { value:unknown; metrics:QualifiedBodyBoundaryMeshJsonMetrics }
export interface QualifiedBodyBoundaryMeshOwnDataCopy { value:unknown; metrics:QualifiedBodyBoundaryMeshOwnCopyMetrics }
export class BaroCadQualifiedBodyBoundaryMeshReadError extends Error {
  readonly code:BaroCadQualifiedBodyBoundaryMeshDiagnosticCode;
  constructor(code:BaroCadQualifiedBodyBoundaryMeshDiagnosticCode,message:string,cause?:unknown){super(message.slice(0,1024),cause===undefined?undefined:{cause});this.name='BaroCadQualifiedBodyBoundaryMeshReadError';this.code=code;}
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function scalarUtf8Bytes(text: string, code: BaroCadQualifiedBodyBoundaryMeshDiagnosticCode = 'JSON'): number {
  return strictScalarUtf8Bytes(text, (c, m, cause) => new BaroCadQualifiedBodyBoundaryMeshReadError(c, m, cause), code);
}

export function parseQualifiedBodyBoundaryMeshJson(text: string): QualifiedBodyBoundaryMeshJsonDecoded {
  return parseStrictJsonDocument(
    text,
    QUALIFIED_BODY_BOUNDARY_MESH_LIMITS,
    (c, m, cause) => new BaroCadQualifiedBodyBoundaryMeshReadError(c, m, cause),
    'Qualified Body Boundary Mesh JSON text must be a string',
  );
}

/** Descriptor-value per-occurrence copy. Mutable aliases are never retained. */
export function copyQualifiedBodyBoundaryMeshOwnData(input: unknown): QualifiedBodyBoundaryMeshOwnDataCopy {
  return copyStrictOwnDataDocument(
    input,
    QUALIFIED_BODY_BOUNDARY_MESH_LIMITS,
    (cause) => cause instanceof BaroCadQualifiedBodyBoundaryMeshReadError,
    (c, m, cause) => new BaroCadQualifiedBodyBoundaryMeshReadError(c, m, cause),
  );
}
