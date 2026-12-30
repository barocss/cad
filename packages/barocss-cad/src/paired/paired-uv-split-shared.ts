/**
 * Shared internal helpers for `paired/` UV split-face proof modules (Layer 1).
 */

import type { Curve, Point } from '../types.js';

export type PairedUVSplitEdgeRole = 'bottom' | 'rightLow' | 'rightHigh' | 'top' | 'leftLow' | 'leftHigh' | 'sharedCut';
export type PairedUVSplitVertexRole = 'bottomLeft' | 'bottomRight' | 'topRight' | 'topLeft' | 'cutLeft' | 'cutRight';

export interface PairedUVSplitErrorContext {
  phase: 'input' | 'parent' | 'iso' | 'interval' | 'side' | 'uv' | 'adoption' | 'proof' | 'observation' | 'file' | 'owned';
  edgeIndex: number | null;
  observationIndex: number | null;
  directCounts: {
    parentValidationCount: number;
    isoCurveExtractionCount: number;
    sourceIntervalExtractionCount: number;
    sideWorldValidationCount: number;
    newUVValidationCount: number;
    worldModelAdoptionCount: number;
    observationCount: number;
    curveD0Count: number;
    curveD1AttemptCount: number;
    surfaceD0Count: number;
    surfaceD1AttemptCount: number;
    rationalFloatConversionCount: number;
  };
}

export function createPairedUVSplitContext(): PairedUVSplitErrorContext {
  return {
    phase: 'input',
    edgeIndex: null,
    observationIndex: null,
    directCounts: {
      parentValidationCount: 0,
      isoCurveExtractionCount: 0,
      sourceIntervalExtractionCount: 0,
      sideWorldValidationCount: 0,
      newUVValidationCount: 0,
      worldModelAdoptionCount: 0,
      observationCount: 0,
      curveD0Count: 0,
      curveD1AttemptCount: 0,
      surfaceD0Count: 0,
      surfaceD1AttemptCount: 0,
      rationalFloatConversionCount: 0,
    },
  };
}

export function pairedUVSplitLimits() {
  return {
    maximumIsoCurves: 2 as const,
    maximumIntervals: 2 as const,
    maximumSideLines: 4 as const,
    maximumVertices: 6 as const,
    maximumEdges: 7 as const,
    maximumFaces: 2 as const,
    maximumUses: 8 as const,
    maximumWorldObjects: 8 as const,
    maximumUDegree: 2 as const,
    vDegree: 1 as const,
    maximumCutDegree: 4 as const,
    maximumProofDegree: 4 as const,
    maximumObservations: 35 as const,
    maximumNativeObservationAttempts: 210 as const,
    sourceCharacters: 262144 as const,
    sourceUTF8Bytes: 262144 as const,
    maximumOriginalModelObjects: 16 as const,
    requestBytes: 4194304 as const,
    resultBytes: 16777216 as const,
    ownValues: 4194304 as const,
    ownDepth: 64 as const,
    arrayElements: 8192 as const,
    recordFields: 64 as const,
    keyCharacters: 128 as const,
    stringCharacters: 262144 as const,
    prefixCharacters: 12 as const,
    identityCharacters: 48 as const,
    rationalOperations: 200000 as const,
    gcdSteps: 200000 as const,
    rationalIntegerBits: 8192 as const,
    fractionIntegerCharacters: 5000 as const,
    maximumRationalFloatConversions: 0 as const,
    maximumSettlePasses: 8 as const,
  };
}

export function makePairedLineCurve(curveId: string, points: [Point, Point], domain: [number, number] = [0, 1]): Curve {
  return {
    kind: 'curve',
    id: curveId,
    degree: 1,
    knots: [domain[0], domain[0], domain[1], domain[1]],
    controlPoints: points.map(point => point.slice() as Point),
    weights: [1, 1],
  };
}
