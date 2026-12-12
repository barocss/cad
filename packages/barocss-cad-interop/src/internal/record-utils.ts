import type { CoplanarFaceBooleanExtrusionMeshResult } from '@barocss/cad';

/** Internal plain-object record guard shared across `@barocss/cad-interop` adapters. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Shared internal face triangle range descriptor for boolean-extrusion mesh adapters. */
export type BooleanExtrusionFaceRange = CoplanarFaceBooleanExtrusionMeshResult['faceRanges'][number];

/** Shared internal polyline edge descriptor for boolean-extrusion mesh adapters. */
export type BooleanExtrusionEdgePath = CoplanarFaceBooleanExtrusionMeshResult['edgePaths'][number];
