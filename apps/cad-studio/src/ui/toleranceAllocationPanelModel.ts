import {
  analyzeToleranceStackUp1D,
  optimizeToleranceAllocation,
  renderToleranceHistogramSvg,
  type ToleranceAllocationItem,
  type ToleranceAllocationResult,
  type ToleranceSpecLimits,
  type ToleranceStackUpResult,
} from '@barocss/cad-cae/tolerance';

export type ToleranceAllocPresetId =
  | 'gearbox-axial-clearance'
  | 'ev-busbar-gap'
  | 'optical-lens-stack';

export interface ToleranceAllocPresetSpec {
  readonly id: ToleranceAllocPresetId;
  readonly label: string;
  readonly spec: ToleranceSpecLimits;
  readonly items: readonly ToleranceAllocationItem[];
}

export const TOLERANCE_ALLOC_PRESETS: readonly ToleranceAllocPresetSpec[] = [
  {
    id: 'gearbox-axial-clearance',
    label: 'Gearbox Axial Endplay (0.20 ± 0.15 mm)',
    spec: { lsl: 0.05, usl: 0.35 },
    items: [
      {
        id: 'housing-bore',
        name: 'Housing Bore Depth',
        nominal: 50.2,
        plusTol: 0.06,
        minusTol: 0.06,
        sensitivity: 1,
        processCp: 1.33,
        costWeight: 2.5,
        minHalfTolMM: 0.015,
        maxHalfTolMM: 0.12,
      },
      {
        id: 'bearing-ring',
        name: 'Bearing Inner Width',
        nominal: 18.0,
        plusTol: 0.04,
        minusTol: 0.04,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 4.0,
        minHalfTolMM: 0.012,
        maxHalfTolMM: 0.08,
      },
      {
        id: 'spacer-shim',
        name: 'Ground Spacer Shim',
        nominal: 12.0,
        plusTol: 0.05,
        minusTol: 0.05,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 0.4,
        minHalfTolMM: 0.008,
        maxHalfTolMM: 0.1,
      },
      {
        id: 'gear-hub',
        name: 'Helical Gear Hub',
        nominal: 20.0,
        plusTol: 0.05,
        minusTol: 0.05,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 1.8,
        minHalfTolMM: 0.015,
        maxHalfTolMM: 0.12,
      },
    ],
  },
  {
    id: 'ev-busbar-gap',
    label: 'EV Busbar Clearance (1.50 ± 0.35 mm)',
    spec: { lsl: 1.15, usl: 1.85 },
    items: [
      {
        id: 'tray-frame',
        name: 'Extruded Tray Datum',
        nominal: 120.5,
        plusTol: 0.15,
        minusTol: 0.15,
        sensitivity: 1,
        processCp: 1.33,
        costWeight: 3.0,
        minHalfTolMM: 0.04,
        maxHalfTolMM: 0.25,
      },
      {
        id: 'cell-module',
        name: 'Prismatic Cell Stack',
        nominal: 112.0,
        plusTol: 0.14,
        minusTol: 0.14,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 2.2,
        minHalfTolMM: 0.04,
        maxHalfTolMM: 0.22,
      },
      {
        id: 'insulator-pad',
        name: 'Mica Insulator Pad',
        nominal: 3.0,
        plusTol: 0.12,
        minusTol: 0.12,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 0.5,
        minHalfTolMM: 0.02,
        maxHalfTolMM: 0.2,
      },
      {
        id: 'busbar-bend',
        name: 'Copper Busbar Bend',
        nominal: 4.0,
        plusTol: 0.12,
        minusTol: 0.12,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 0.8,
        minHalfTolMM: 0.025,
        maxHalfTolMM: 0.2,
      },
    ],
  },
  {
    id: 'optical-lens-stack',
    label: 'Optical Lens Air Gap (0.50 ± 0.10 mm)',
    spec: { lsl: 0.4, usl: 0.6 },
    items: [
      {
        id: 'barrel-seat',
        name: 'Turned Barrel Seat',
        nominal: 24.5,
        plusTol: 0.04,
        minusTol: 0.04,
        sensitivity: 1,
        processCp: 1.33,
        costWeight: 2.8,
        minHalfTolMM: 0.01,
        maxHalfTolMM: 0.08,
      },
      {
        id: 'flint-element',
        name: 'Flint Element Thickness',
        nominal: 10.0,
        plusTol: 0.035,
        minusTol: 0.035,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 3.5,
        minHalfTolMM: 0.01,
        maxHalfTolMM: 0.07,
      },
      {
        id: 'brass-spacer',
        name: 'Lapped Brass Ring',
        nominal: 14.0,
        plusTol: 0.035,
        minusTol: 0.035,
        sensitivity: -1,
        processCp: 1.33,
        costWeight: 0.35,
        minHalfTolMM: 0.005,
        maxHalfTolMM: 0.08,
      },
    ],
  },
];

export interface ToleranceAllocInput {
  readonly presetId: ToleranceAllocPresetId;
  readonly targetCpk: number;
  readonly samples: number;
  readonly view: 'optimized' | 'baseline';
}

export const TOLERANCE_ALLOC_DEFAULTS: ToleranceAllocInput = {
  presetId: 'gearbox-axial-clearance',
  targetCpk: 1.67,
  samples: 3000,
  view: 'optimized',
};

export interface ToleranceAllocEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly baseline: ToleranceStackUpResult | null;
  readonly optimized: ToleranceStackUpResult | null;
  readonly allocation: ToleranceAllocationResult | null;
  readonly histogramSvg: string;
}

export function evaluateToleranceAllocationPanel(
  input: ToleranceAllocInput,
): ToleranceAllocEvalResult {
  const preset =
    TOLERANCE_ALLOC_PRESETS.find((p) => p.id === input.presetId) ??
    TOLERANCE_ALLOC_PRESETS[0];
  const targetCpk = Math.max(0.8, Math.min(3.0, input.targetCpk));
  const samples = Math.max(500, Math.min(10_000, Math.round(input.samples)));

  try {
    const baseline = analyzeToleranceStackUp1D(preset.items, {
      spec: preset.spec,
      samples,
      seed: 42,
    });
    const allocation = optimizeToleranceAllocation(
      preset.items,
      preset.spec,
      targetCpk,
    );
    const optimized = analyzeToleranceStackUp1D(
      allocation.allocatedContributors,
      {
        spec: preset.spec,
        samples,
        seed: 42,
      },
    );
    const activeResult = input.view === 'baseline' ? baseline : optimized;
    const label =
      input.view === 'baseline' ? 'BASELINE STACK-UP' : 'OPTIMIZED ALLOCATION';
    const histogramSvg = renderToleranceHistogramSvg(
      activeResult,
      preset.spec,
      label,
    );

    return {
      valid: true,
      error: null,
      baseline,
      optimized,
      allocation,
      histogramSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      baseline: null,
      optimized: null,
      allocation: null,
      histogramSvg: '',
    };
  }
}
