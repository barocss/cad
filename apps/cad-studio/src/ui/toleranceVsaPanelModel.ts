import {
  runParametricToleranceAnalysis,
  type ParametricToleranceReport,
  type ToleranceDistributionKind,
  type ToleranceInputSpec,
  type VsaMetricKind,
  type VsaSpecificationLimits,
} from '@barocss/cad-model/engine';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';

export type VsaStandardMetricKind = Exclude<VsaMetricKind, 'custom'>;

export interface VsaMetricOption {
  readonly kind: VsaStandardMetricKind;
  readonly label: string;
  readonly unit: string;
}

export interface VsaDistributionOption {
  readonly value: ToleranceDistributionKind;
  readonly label: string;
}

export interface VsaParameterTolRow {
  readonly parameter: string;
  readonly nominal: number;
  readonly enabled: boolean;
  readonly plusTol: number;
  readonly minusTol: number;
  readonly distribution: ToleranceDistributionKind;
  readonly processSigma: number;
}

export const VSA_METRIC_OPTIONS: readonly VsaMetricOption[] = [
  { kind: 'mass', label: 'Part Mass', unit: 'g' },
  { kind: 'volume', label: 'Volume', unit: 'mm³' },
  { kind: 'surfaceArea', label: 'Surface Area', unit: 'mm²' },
  { kind: 'bboxX', label: 'Length (X)', unit: 'mm' },
  { kind: 'bboxY', label: 'Width (Y)', unit: 'mm' },
  { kind: 'bboxZ', label: 'Height (Z)', unit: 'mm' },
  { kind: 'cgX', label: 'Center of Mass X', unit: 'mm' },
  { kind: 'cgY', label: 'Center of Mass Y', unit: 'mm' },
  { kind: 'cgZ', label: 'Center of Mass Z', unit: 'mm' },
] as const;

export const VSA_DISTRIBUTION_OPTIONS: readonly VsaDistributionOption[] = [
  { value: 'normal', label: 'Normal (±3σ)' },
  { value: 'uniform', label: 'Uniform' },
  { value: 'triangular', label: 'Triangular' },
] as const;

export const VSA_QMC_SAMPLE_OPTIONS: readonly number[] = [0, 16, 32, 64] as const;

const METRIC_UNIT_BY_KIND: Readonly<Record<VsaStandardMetricKind, string>> = {
  mass: 'g',
  volume: 'mm³',
  surfaceArea: 'mm²',
  bboxX: 'mm',
  bboxY: 'mm',
  bboxZ: 'mm',
  cgX: 'mm',
  cgY: 'mm',
  cgZ: 'mm',
};

const DEFAULT_PARAM_TOL_FRACTION = 0.01;
const MIN_DEFAULT_TOL = 0.05;
const MAX_DEFAULT_TOL = 0.5;
const DEFAULT_PROCESS_SIGMA = 3;

/** Lookup display unit for a standard VSA response metric. */
export function vsaMetricUnit(kind: VsaStandardMetricKind): string {
  return METRIC_UNIT_BY_KIND[kind];
}

/** Seed default ±tolerance input rows from the active document's named parameters. */
export function seedVsaToleranceRows(doc: StudioDoc): VsaParameterTolRow[] {
  return Object.entries(doc.parameters)
    .filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
    .map(([parameter, nominal]) => {
      const tol = Number(
        Math.min(MAX_DEFAULT_TOL, Math.max(MIN_DEFAULT_TOL, Math.abs(nominal) * DEFAULT_PARAM_TOL_FRACTION)).toFixed(3),
      );
      return {
        parameter,
        nominal,
        enabled: true,
        plusTol: tol,
        minusTol: tol,
        distribution: 'normal' as const,
        processSigma: DEFAULT_PROCESS_SIGMA,
      };
    });
}

/**
 * Build a ready-to-analyze parametric mounting plate StudioDoc when the active part has no named parameters yet.
 * Parameters: `L` (length), `W` (width), `T` (thickness), `R` (center bore radius).
 */
export function buildParametricVsaDemoDoc(): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      L: 80,
      W: 50,
      T: 10,
      R: 6,
    },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [{ parameter: 'L' }, { parameter: 'W' }],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'T' },
  });
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [40, 25],
    radius: { parameter: 'R' },
  });
  return doc;
}

/** Run live 3D Parametric B-rep Tolerance VSA over the active StudioDoc. */
export function executeParametricVsa(
  doc: StudioDoc,
  rows: readonly VsaParameterTolRow[],
  metricKind: VsaStandardMetricKind,
  options: {
    readonly lsl?: number;
    readonly usl?: number;
    readonly monteCarloSamples?: number;
  } = {},
): ParametricToleranceReport {
  const tolerances: ToleranceInputSpec[] = rows
    .filter((r) => r.enabled && (r.plusTol > 0 || r.minusTol > 0))
    .map((r) => ({
      parameter: r.parameter,
      plusTol: Math.max(0, r.plusTol),
      minusTol: Math.max(0, r.minusTol),
      distribution: r.distribution,
      processSigma: r.processSigma > 0 ? r.processSigma : DEFAULT_PROCESS_SIGMA,
    }));

  if (tolerances.length === 0) {
    throw new Error('Enable at least one parameter with a positive ±tolerance to run 3D VSA.');
  }

  const limits: VsaSpecificationLimits | undefined =
    options.lsl !== undefined || options.usl !== undefined
      ? {
          ...(options.lsl !== undefined ? { lsl: options.lsl } : {}),
          ...(options.usl !== undefined ? { usl: options.usl } : {}),
        }
      : undefined;

  return runParametricToleranceAnalysis(doc, {
    tolerances,
    response: { kind: metricKind },
    ...(limits ? { limits } : {}),
    monteCarloSamples: options.monteCarloSamples ?? 32,
    quality: 6,
  });
}

/** Suggest symmetric ±2% specification limits around a nominal VSA response. */
export function suggestSpecLimits(nominal: number, halfBand: number): { readonly lsl: number; readonly usl: number } {
  const margin = Math.max(halfBand * 1.15, Math.abs(nominal) * 0.015, 0.05);
  return {
    lsl: Number((nominal - margin).toFixed(3)),
    usl: Number((nominal + margin).toFixed(3)),
  };
}
