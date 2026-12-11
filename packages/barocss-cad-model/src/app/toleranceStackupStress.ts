import {
  extrudeProfileWithHoles,
  transformBrep,
  type Brep,
  type ProfileSegmentInput,
} from '@barocss/cad';
import {
  analyzeToleranceStackUp1D,
  analyzeToleranceStackUp3D,
  optimizeToleranceAllocation,
  renderToleranceHistogramSvg,
  type ToleranceAllocationItem,
  type ToleranceAllocationResult,
  type ToleranceSpecLimits,
  type ToleranceStackUpResult,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type ToleranceScenarioId = 'baseline-stack' | 'cost-optimal-cpk167';

export interface ToleranceScenarioSpec {
  readonly id: ToleranceScenarioId;
  readonly label: string;
}

export const TOLERANCE_SCENARIOS: readonly ToleranceScenarioSpec[] = [
  { id: 'baseline-stack', label: 'Baseline Stack (Raw Tols)' },
  { id: 'cost-optimal-cpk167', label: 'Cost-Optimal Cpk 1.67' },
];

export const SHAFT_BEARING_SPEC: ToleranceSpecLimits = {
  lsl: 0.05,
  usl: 0.45,
  target: 0.25,
};

export const BASELINE_SHAFT_BEARING_STACK: readonly ToleranceAllocationItem[] = [
  {
    id: 'housing_bore_len',
    name: 'Housing Cavity',
    nominal: 60.0,
    plusTol: 0.09,
    minusTol: 0.09,
    sensitivity: +1,
    costWeight: 1.8,
    gdtKind: 'linear',
  },
  {
    id: 'bearing_l',
    name: '6204 Bearing L',
    nominal: 14.0,
    plusTol: 0.025,
    minusTol: 0.025,
    sensitivity: -1,
    costWeight: 3.5,
    gdtKind: 'parallelism',
  },
  {
    id: 'bearing_r',
    name: '6204 Bearing R',
    nominal: 14.0,
    plusTol: 0.025,
    minusTol: 0.025,
    sensitivity: -1,
    costWeight: 3.5,
    gdtKind: 'parallelism',
  },
  {
    id: 'shaft_spacer',
    name: 'Shaft Shoulder',
    nominal: 30.0,
    plusTol: 0.075,
    minusTol: 0.075,
    sensitivity: -1,
    costWeight: 1.0,
    gdtKind: 'linear',
  },
  {
    id: 'snap_ring',
    name: 'Retaining Ring',
    nominal: 1.75,
    plusTol: 0.035,
    minusTol: 0.035,
    sensitivity: -1,
    costWeight: 0.6,
    gdtKind: 'flatness',
  },
];

export interface ToleranceStackUpLiveSummary {
  readonly scenario: ToleranceScenarioSpec;
  readonly stackResult: ToleranceStackUpResult;
  readonly monteCarloMs: number;
  readonly allocation: ToleranceAllocationResult;
  readonly histogramSvg: string;
  readonly rssErrorPct: number;
}

export function evaluateToleranceScenarioLive(
  scenario: ToleranceScenarioSpec = TOLERANCE_SCENARIOS[1],
): ToleranceStackUpLiveSummary {
  const allocation = optimizeToleranceAllocation(BASELINE_SHAFT_BEARING_STACK, SHAFT_BEARING_SPEC, 1.67);
  const activeContributors =
    scenario.id === 'cost-optimal-cpk167'
      ? allocation.allocatedContributors
      : BASELINE_SHAFT_BEARING_STACK;

  const t0 = performance.now();
  const stackResult = analyzeToleranceStackUp1D(activeContributors, {
    spec: SHAFT_BEARING_SPEC,
    samples: 100_000,
    seed: 1571,
    histogramBins: 22,
  });
  const monteCarloMs = +(performance.now() - t0).toFixed(1);

  const mcSigma = stackResult.monteCarlo?.stdDev ?? stackResult.rss.sigma;
  const rssErrorPct = +((Math.abs(mcSigma - stackResult.rss.sigma) / Math.max(1e-9, stackResult.rss.sigma)) * 100).toFixed(3);

  const histogramSvg = renderToleranceHistogramSvg(
    stackResult,
    SHAFT_BEARING_SPEC,
    scenario.id === 'cost-optimal-cpk167' ? 'OPTIMAL ALLOCATION (Cpk 1.67)' : 'SHAFT-BEARING-HOUSING STACK',
  );

  return {
    scenario,
    stackResult,
    monteCarloMs,
    allocation,
    histogramSvg,
    rssErrorPct,
  };
}

function circleSegs(r: number, cw: boolean): ProfileSegmentInput[] {
  const dir = cw ? 'cw' : 'ccw';
  return [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: dir },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: dir },
  ];
}

function makeTubeXMM(id: string, outerR: number, innerR: number, x0: number, length: number): Brep {
  const zTube = extrudeProfileWithHoles({
    id,
    outer: circleSegs(outerR, false),
    holes: innerR > 0 ? [circleSegs(innerR, true)] : [],
    from: x0,
    height: length,
  });
  // Rotate +90° around Y so Z -> +X (horizontal shaft axis)
  return transformBrep(zTube, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, 0],
  });
}

/**
 * Builds a live 5-body 3D B-Rep Shaft–Bearing–Housing assembly (coaxial along +X with
 * exploded axial spacing so the Housing Sleeve, Left/Right 6204 Bearings, Stepped Shaft,
 * and Retaining Snap Ring forming the tolerance chain are clearly inspectable in 3D).
 */
export function buildShaftBearingStackStudioDoc(
  scenario: ToleranceScenarioSpec = TOLERANCE_SCENARIOS[1],
): StudioDoc {
  const gapOffset = scenario.id === 'cost-optimal-cpk167' ? 14 : 10;
  // 5 real watertight coaxial cylindrical B-Rep solids along +X:
  const housing = makeTubeXMM('housing_sleeve', 34, 24, -42, 60);
  const bearingL = makeTubeXMM('bearing_6204_l', 23.5, 10, -24, 14);
  const shaft = makeTubeXMM('stepped_shaft', 10, 0, -48, 128);
  const bearingR = makeTubeXMM('bearing_6204_r', 23.5, 10, 20 + gapOffset, 14);
  const snapRing = makeTubeXMM('retaining_ring', 26, 17, 42 + gapOffset * 1.4, 3);

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 5,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'base-feature', id: 'n0', name: 'Housing Bore (60 mm)', brep: housing, units: 'mm' },
      { kind: 'base-feature', id: 'n1', name: '6204 Bearing L (14 mm)', brep: bearingL, units: 'mm' },
      { kind: 'base-feature', id: 'n2', name: 'Stepped Shaft (Spacer 30 mm)', brep: shaft, units: 'mm' },
      { kind: 'base-feature', id: 'n3', name: '6204 Bearing R (14 mm)', brep: bearingR, units: 'mm' },
      { kind: 'base-feature', id: 'n4', name: 'Retaining Snap Ring', brep: snapRing, units: 'mm' },
    ],
    outputs: {
      housing: { node: 0, side: 'solid' },
      bearingL: { node: 1, side: 'solid' },
      shaft: { node: 2, side: 'solid' },
      bearingR: { node: 3, side: 'solid' },
      snapRing: { node: 4, side: 'solid' },
    },
  };
}

export interface ToleranceStackUpStressReport {
  readonly qualified: boolean;
  readonly sampleCount: number;
  readonly monteCarloMs: number;
  readonly rssErrorPct: number;
  readonly baselineCpk: number;
  readonly optimizedCpk: number;
  readonly costReductionPct: number;
  readonly yieldPct: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

export function runToleranceStackUpStressSuite(): ToleranceStackUpStressReport {
  const baseLive = evaluateToleranceScenarioLive(TOLERANCE_SCENARIOS[0]);
  const optLive = evaluateToleranceScenarioLive(TOLERANCE_SCENARIOS[1]);

  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Non-finite interior measurement rejected by 3D Monte Carlo engine
  try {
    analyzeToleranceStackUp3D(
      [{ id: 'x', nominal: 0, plusTol: 1, minusTol: 1, distribution: 'uniform' }],
      ({ x }) => (x > 0.2 && x < 0.6 ? NaN : x),
      { samples: 500, seed: 1571, spec: { lsl: -1, usl: 1 } },
    );
  } catch {
    negPassed += 1;
  }

  // Neg 2: Oversized/shifted tolerance fails Cpk < 1.0 gate
  const badStack = analyzeToleranceStackUp1D(
    [{ id: 'gap', nominal: 0.42, plusTol: 0.15, minusTol: 0.15 }],
    { spec: SHAFT_BEARING_SPEC, samples: 1000, seed: 1571 },
  );
  if (!badStack.rss.capability.passesSpec && (badStack.rss.capability.cpk ?? 99) < 1.0) {
    negPassed += 1;
  }

  const baselineCpk = +(baseLive.stackResult.rss.capability.cpk ?? 0).toFixed(2);
  const optimizedCpk = +(optLive.stackResult.rss.capability.cpk ?? 0).toFixed(2);
  const yieldPct = +((optLive.stackResult.monteCarlo?.empiricalYieldRate ?? 0) * 100).toFixed(3);
  const costReductionPct = +(-optLive.allocation.costChangePct).toFixed(1);

  const qualified =
    optLive.stackResult.monteCarlo !== null
    && optLive.stackResult.monteCarlo.sampleCount === 100_000
    && optLive.monteCarloMs < 200
    && optLive.rssErrorPct < 0.5
    && optimizedCpk >= 1.65
    && yieldPct >= 99.9
    && negPassed === negTotal;

  return {
    qualified,
    sampleCount: optLive.stackResult.monteCarlo?.sampleCount ?? 0,
    monteCarloMs: optLive.monteCarloMs,
    rssErrorPct: optLive.rssErrorPct,
    baselineCpk,
    optimizedCpk,
    costReductionPct,
    yieldPct,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `100k MC in ${optLive.monteCarloMs} ms (<200ms) · RSS err ${optLive.rssErrorPct}% (<0.5%) · Cpk ${baselineCpk} -> ${optimizedCpk} · Yield ${yieldPct}% · Cost ${optLive.allocation.costChangePct}% · ${negPassed}/${negTotal} refusals`,
  };
}
