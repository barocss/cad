import {
  generateCornerRelief,
  recommendedCornerReliefSize,
  simulateBendSequence,
  type BendSequenceFlange,
  type BendSequenceSimulationResult,
  type CornerReliefGeometry,
  type CornerReliefStyle,
  type PressBrakeToolingSpec,
  type XY2D,
} from './sheet-nesting-relief.js';

export type ThreeBendCornerReliefKind = 'circular' | 'obround' | 'square' | 'laser-tear';

const RELIEF_KIND_TO_STYLE: Readonly<Record<ThreeBendCornerReliefKind, CornerReliefStyle>> = {
  circular: 'round',
  obround: 'obround',
  square: 'square',
  'laser-tear': 'tear',
};

export interface ThreeBendCornerReliefSpec {
  readonly kind: ThreeBendCornerReliefKind;
  /** Flat-pattern intersection vertex of the 3-bend corner (mm). */
  readonly corner: XY2D;
  /** Incoming edge unit direction pointing into the corner. */
  readonly dirIn: XY2D;
  /** Outgoing edge unit direction pointing away from the corner. */
  readonly dirOut: XY2D;
  /** Sheet thickness in mm. */
  readonly thicknessMM: number;
  /** Inside bend radius in mm. */
  readonly bendRadiusMM: number;
  /** Optional explicit relief size (radius or half-width in mm). */
  readonly sizeMM?: number;
  /** Optional relief depth extension along the corner bisector (mm). */
  readonly depthMM?: number;
  /** Arc tessellation segments for circular/obround cutouts (default: 12). */
  readonly arcSegments?: number;
}

export interface ThreeBendCornerReliefResult {
  readonly kind: ThreeBendCornerReliefKind;
  readonly style: CornerReliefStyle;
  readonly recommendedMinSizeMM: number;
  readonly geometry: CornerReliefGeometry;
  readonly dxfLayer: string;
  readonly dxfPolyline: string;
}

export type SheetBendDiagnosticCode =
  | 'SHEET_BEND_COLLISION'
  | 'SHEET_BEND_ORDER_IMPOSSIBLE';

export interface SheetBendDiagnostic {
  readonly code: SheetBendDiagnosticCode;
  readonly severity: 'error';
  readonly message: string;
  readonly stepIndex: number;
  readonly flangeId: string;
  readonly clearanceMM: number;
}

export interface PressBrakeVerificationResult {
  readonly ok: boolean;
  readonly simulation: BendSequenceSimulationResult;
  readonly diagnostics: readonly SheetBendDiagnostic[];
}

function fmtCoord(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : '0.0000';
}

/**
 * Formats a corner relief contour as a minimal DXF LWPOLYLINE entity on the given layer.
 */
export function exportCornerReliefDxf(
  points: readonly XY2D[],
  layer = 'RELIEF',
): string {
  if (points.length < 2) {
    throw new RangeError('corner relief DXF export requires at least 2 points');
  }
  const safeLayer = layer.trim() || 'RELIEF';
  const lines: string[] = [
    '0',
    'LWPOLYLINE',
    '8',
    safeLayer,
    '90',
    String(points.length),
    '70',
    '0',
  ];
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('corner relief point coordinates must be finite');
    }
    lines.push('10', fmtCoord(x), '20', fmtCoord(y));
  }
  return lines.join('\n');
}

/**
 * Builds a 3-bend sheet-metal corner relief cutout consistent across 3D bend-corner sizing
 * and 2D flat-pattern DXF output.
 */
export function buildThreeBendCornerRelief(
  spec: ThreeBendCornerReliefSpec,
): ThreeBendCornerReliefResult {
  const style = RELIEF_KIND_TO_STYLE[spec.kind];
  if (!style) {
    throw new RangeError(`unsupported corner relief kind "${String(spec.kind)}"`);
  }
  if (!Number.isFinite(spec.thicknessMM) || !(spec.thicknessMM > 0)) {
    throw new RangeError('thicknessMM must be finite and positive');
  }
  if (!Number.isFinite(spec.bendRadiusMM) || !(spec.bendRadiusMM >= 0)) {
    throw new RangeError('bendRadiusMM must be finite and non-negative');
  }
  if (spec.sizeMM !== undefined && (!Number.isFinite(spec.sizeMM) || !(spec.sizeMM > 0))) {
    throw new RangeError('sizeMM must be finite and positive when provided');
  }
  if (spec.depthMM !== undefined && (!Number.isFinite(spec.depthMM) || !(spec.depthMM > 0))) {
    throw new RangeError('depthMM must be finite and positive when provided');
  }

  const recommendedMinSizeMM = recommendedCornerReliefSize(spec.thicknessMM, spec.bendRadiusMM);
  const geometry = generateCornerRelief({
    style,
    corner: spec.corner,
    dirIn: spec.dirIn,
    dirOut: spec.dirOut,
    thicknessMM: spec.thicknessMM,
    bendRadiusMM: spec.bendRadiusMM,
    sizeMM: spec.sizeMM,
    depthMM: spec.depthMM,
    arcSegments: spec.arcSegments,
  });
  const dxfLayer = 'RELIEF';
  const dxfPolyline = exportCornerReliefDxf(geometry.points, dxfLayer);

  return {
    kind: spec.kind,
    style,
    recommendedMinSizeMM,
    geometry,
    dxfLayer,
    dxfPolyline,
  };
}

/**
 * Verifies a press-brake bend sequence and emits structured diagnostics when a step collides
 * or when no collision-free bend order is found.
 */
export function verifyPressBrakeBendSequence(
  enclosure: {
    readonly baseWidthMM: number;
    readonly baseDepthMM: number;
    readonly flanges: readonly BendSequenceFlange[];
  },
  order: readonly string[],
  tooling: PressBrakeToolingSpec,
): PressBrakeVerificationResult {
  const simulation = simulateBendSequence(enclosure, order, tooling);
  if (simulation.collisionFree) {
    return { ok: true, simulation, diagnostics: [] };
  }

  const diagnostics: SheetBendDiagnostic[] = [];
  for (const step of simulation.steps) {
    if (step.collision) {
      diagnostics.push({
        code: 'SHEET_BEND_COLLISION',
        severity: 'error',
        message: `Bend step ${step.stepIndex + 1} (${step.flangeId}, ${step.side}) collides: ${step.reason} (clearance ${step.clearanceMM.toFixed(2)} mm)`,
        stepIndex: step.stepIndex,
        flangeId: step.flangeId,
        clearanceMM: step.clearanceMM,
      });
    }
  }

  const recommendedSim =
    simulation.recommendedOrder.length === order.length
      ? simulateBendSequence(enclosure, simulation.recommendedOrder, tooling)
      : simulation;
  if (!recommendedSim.collisionFree) {
    const first = diagnostics[0];
    diagnostics.push({
      code: 'SHEET_BEND_ORDER_IMPOSSIBLE',
      severity: 'error',
      message: 'No collision-free press-brake bend order exists for the specified enclosure and tooling.',
      stepIndex: first ? first.stepIndex : 0,
      flangeId: first ? first.flangeId : (order[0] ?? ''),
      clearanceMM: simulation.minClearanceMM,
    });
  }

  return {
    ok: false,
    simulation,
    diagnostics,
  };
}
