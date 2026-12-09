/**
 * NEC Chapter 9 Conduit Fill, Multi-Bend Cable Pulling Mechanics & AC Voltage Drop
 *
 * Benchmarks commercial electrical/MEP CAD packages (ETAP, Revit MEP, AutoCAD Electrical,
 * Southwire Pull-Calc) with deterministic analytical models:
 *  - NEC Chapter 9 Table 1 conduit fill limits (53% / 31% / 40%) and trade size lookup
 *  - 3-conductor equal-OD jam ratio J = 1.05 * D / d (caution window 2.8 <= J <= 3.2)
 *  - Weight correction factor wc for triangular vs. cradled cable configurations
 *  - Sequential straight (incline/decline) & capstan bend pulling tension and SWBP
 *  - Forward vs. reverse pull direction comparison for optimal pull endpoint selection
 *  - NEC Chapter 9 Table 9 temperature-adjusted AC/DC circuit voltage drop & I^2R loss
 */

export type ConduitSchedule = 'EMT' | 'RMC' | 'PVC40';
export type CableConfiguration = 'single' | 'triangular' | 'cradled' | 'complex';
export type ConductorMaterial = 'copper' | 'aluminum';
export type CircuitPhase = 'dc' | 'single-phase' | 'three-phase';

export interface ConduitTradeSizeEntry {
  readonly tradeSizeInch: string;
  readonly metricDesignatorMM: number;
  readonly internalDiameterMM: number;
  readonly internalAreaMM2: number;
}

export interface ConduitCableSpec {
  readonly label?: string;
  readonly outerDiameterMM: number;
  readonly count: number;
  readonly weightKgPerM?: number;
  readonly conductorAreaMM2?: number;
}

export interface ConduitFillInput {
  readonly conduitInternalDiameterMM: number;
  readonly cables: readonly ConduitCableSpec[];
  readonly configuration?: CableConfiguration;
}

export interface ConduitFillResult {
  readonly totalCableCount: number;
  readonly conduitInternalAreaMM2: number;
  readonly totalCableAreaMM2: number;
  readonly fillFraction: number;
  readonly fillPercent: number;
  readonly maxAllowedFillPercent: number;
  readonly necCompliant: boolean;
  readonly clearanceMM: number;
  readonly jamRatio: number | null;
  readonly jamRisk: 'none' | 'caution' | 'high-jam-zone';
  readonly weightCorrectionFactor: number;
  readonly totalWeightKgPerM: number;
}

export interface PullSegmentSpec {
  readonly kind: 'straight' | 'bend';
  /** Straight segment length in meters (used when kind === 'straight'). */
  readonly lengthM?: number;
  /** Incline angle in degrees (+ uphill, - downhill; 0 = horizontal). */
  readonly inclineDeg?: number;
  /** Bend sweep angle in degrees (used when kind === 'bend'). */
  readonly bendAngleDeg?: number;
  /** Centerline bend radius in meters (used when kind === 'bend'). */
  readonly bendRadiusM?: number;
  /** Optional local friction coefficient override for this segment. */
  readonly frictionCoeff?: number;
}

export interface CablePullingInput {
  readonly segments: readonly PullSegmentSpec[];
  readonly totalCableWeightKgPerM: number;
  readonly frictionCoeff: number;
  readonly weightCorrectionFactor?: number;
  readonly incomingTensionN?: number;
  readonly maxAllowedTensionN?: number;
  readonly maxAllowedSwbpNPerM?: number;
  readonly gravityMPerS2?: number;
}

export interface PullSegmentResult {
  readonly index: number;
  readonly kind: 'straight' | 'bend';
  readonly tensionInN: number;
  readonly tensionOutN: number;
  readonly sidewallBearingPressureNPerM: number;
}

export interface CablePullingResult {
  readonly segments: readonly PullSegmentResult[];
  readonly finalTensionN: number;
  readonly peakTensionN: number;
  readonly peakSwbpNPerM: number;
  readonly reverseFinalTensionN: number;
  readonly recommendedDirection: 'forward' | 'reverse' | 'either';
  readonly withinTensionLimit: boolean;
  readonly withinSwbpLimit: boolean;
  readonly feasible: boolean;
}

export interface CircuitVoltageDropInput {
  readonly phase: CircuitPhase;
  readonly conductorMaterial: ConductorMaterial;
  readonly conductorAreaMM2: number;
  readonly oneWayLengthM: number;
  readonly loadCurrentA: number;
  readonly systemVoltageV: number;
  readonly powerFactor?: number;
  /** Inductive reactance per km in Ohm/km (defaults to 0.14 Ohm/km in steel conduit, 0 for DC). */
  readonly reactanceOhmPerKm?: number;
  /** Operating conductor temperature in C (defaults to 75 C). */
  readonly operatingTempC?: number;
  /** Parallel conductors per phase (defaults to 1). */
  readonly parallelSets?: number;
  /** Maximum allowed voltage drop % (defaults to 3% branch circuit per NEC 210.19). */
  readonly maxAllowedDropPercent?: number;
}

export interface CircuitVoltageDropResult {
  readonly dcResistanceOhmPerKm: number;
  readonly effectiveImpedanceOhmPerKm: number;
  readonly voltageDropV: number;
  readonly voltageDropPercent: number;
  readonly receivingEndVoltageV: number;
  readonly powerLossW: number;
  readonly compliant: boolean;
}

/** Standard NEC Chapter 9 Table 4 internal diameters (mm) by schedule. */
export const NEC_CONDUIT_SIZES: Record<ConduitSchedule, readonly ConduitTradeSizeEntry[]> = {
  EMT: [
    { tradeSizeInch: '1/2', metricDesignatorMM: 16, internalDiameterMM: 15.8, internalAreaMM2: 196 },
    { tradeSizeInch: '3/4', metricDesignatorMM: 21, internalDiameterMM: 20.9, internalAreaMM2: 343 },
    { tradeSizeInch: '1', metricDesignatorMM: 27, internalDiameterMM: 26.6, internalAreaMM2: 556 },
    { tradeSizeInch: '1-1/4', metricDesignatorMM: 35, internalDiameterMM: 35.1, internalAreaMM2: 968 },
    { tradeSizeInch: '1-1/2', metricDesignatorMM: 41, internalDiameterMM: 40.9, internalAreaMM2: 1314 },
    { tradeSizeInch: '2', metricDesignatorMM: 53, internalDiameterMM: 52.5, internalAreaMM2: 2165 },
    { tradeSizeInch: '2-1/2', metricDesignatorMM: 63, internalDiameterMM: 69.4, internalAreaMM2: 3783 },
    { tradeSizeInch: '3', metricDesignatorMM: 78, internalDiameterMM: 85.2, internalAreaMM2: 5701 },
    { tradeSizeInch: '4', metricDesignatorMM: 103, internalDiameterMM: 110.1, internalAreaMM2: 9521 },
  ],
  RMC: [
    { tradeSizeInch: '1/2', metricDesignatorMM: 16, internalDiameterMM: 16.1, internalAreaMM2: 204 },
    { tradeSizeInch: '3/4', metricDesignatorMM: 21, internalDiameterMM: 21.2, internalAreaMM2: 353 },
    { tradeSizeInch: '1', metricDesignatorMM: 27, internalDiameterMM: 27.0, internalAreaMM2: 573 },
    { tradeSizeInch: '1-1/4', metricDesignatorMM: 35, internalDiameterMM: 35.4, internalAreaMM2: 984 },
    { tradeSizeInch: '1-1/2', metricDesignatorMM: 41, internalDiameterMM: 41.2, internalAreaMM2: 1333 },
    { tradeSizeInch: '2', metricDesignatorMM: 53, internalDiameterMM: 52.9, internalAreaMM2: 2198 },
    { tradeSizeInch: '2-1/2', metricDesignatorMM: 63, internalDiameterMM: 63.2, internalAreaMM2: 3137 },
    { tradeSizeInch: '3', metricDesignatorMM: 78, internalDiameterMM: 78.5, internalAreaMM2: 4840 },
    { tradeSizeInch: '4', metricDesignatorMM: 103, internalDiameterMM: 102.9, internalAreaMM2: 8316 },
  ],
  PVC40: [
    { tradeSizeInch: '1/2', metricDesignatorMM: 16, internalDiameterMM: 15.3, internalAreaMM2: 184 },
    { tradeSizeInch: '3/4', metricDesignatorMM: 21, internalDiameterMM: 20.4, internalAreaMM2: 327 },
    { tradeSizeInch: '1', metricDesignatorMM: 27, internalDiameterMM: 26.1, internalAreaMM2: 535 },
    { tradeSizeInch: '1-1/4', metricDesignatorMM: 35, internalDiameterMM: 34.5, internalAreaMM2: 935 },
    { tradeSizeInch: '1-1/2', metricDesignatorMM: 41, internalDiameterMM: 40.4, internalAreaMM2: 1282 },
    { tradeSizeInch: '2', metricDesignatorMM: 53, internalDiameterMM: 52.0, internalAreaMM2: 2124 },
    { tradeSizeInch: '2-1/2', metricDesignatorMM: 63, internalDiameterMM: 62.1, internalAreaMM2: 3029 },
    { tradeSizeInch: '3', metricDesignatorMM: 78, internalDiameterMM: 77.3, internalAreaMM2: 4693 },
    { tradeSizeInch: '4', metricDesignatorMM: 103, internalDiameterMM: 101.6, internalAreaMM2: 8107 },
  ],
};

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * Computes NEC Chapter 9 maximum allowable conduit fill percentage by conductor count.
 */
export function necMaxFillPercent(conductorCount: number): number {
  if (!Number.isInteger(conductorCount) || conductorCount < 1) {
    throw new Error('conductorCount must be a positive integer');
  }
  if (conductorCount === 1) return 53;
  if (conductorCount === 2) return 31;
  return 40;
}

/**
 * Evaluates NEC Chapter 9 conduit fill, clearance, 3-conductor jam ratio, and weight correction factor.
 */
export function analyzeConduitFill(input: ConduitFillInput): ConduitFillResult {
  assertPositive(input.conduitInternalDiameterMM, 'conduitInternalDiameterMM');
  if (!input.cables || input.cables.length === 0) {
    throw new Error('cables must contain at least one cable specification');
  }

  let totalCableCount = 0;
  let totalCableAreaMM2 = 0;
  let totalWeightKgPerM = 0;
  let maxCableDiaMM = 0;
  let uniformDiaMM: number | null = null;
  let isUniformDia = true;

  for (const cable of input.cables) {
    assertPositive(cable.outerDiameterMM, 'cable.outerDiameterMM');
    if (!Number.isInteger(cable.count) || cable.count < 1) {
      throw new Error('cable.count must be a positive integer');
    }
    const w = cable.weightKgPerM ?? 0;
    assertNonNegative(w, 'cable.weightKgPerM');

    totalCableCount += cable.count;
    totalCableAreaMM2 += cable.count * (Math.PI / 4) * cable.outerDiameterMM * cable.outerDiameterMM;
    totalWeightKgPerM += cable.count * w;
    if (cable.outerDiameterMM > maxCableDiaMM) {
      maxCableDiaMM = cable.outerDiameterMM;
    }
    if (uniformDiaMM === null) {
      uniformDiaMM = cable.outerDiameterMM;
    } else if (Math.abs(uniformDiaMM - cable.outerDiameterMM) > 1e-6) {
      isUniformDia = false;
    }
  }

  const D = input.conduitInternalDiameterMM;
  const conduitInternalAreaMM2 = (Math.PI / 4) * D * D;
  const fillFraction = totalCableAreaMM2 / conduitInternalAreaMM2;
  const fillPercent = fillFraction * 100;
  const maxAllowedFillPercent = necMaxFillPercent(totalCableCount);
  const necCompliant = fillPercent <= maxAllowedFillPercent + 1e-9;

  // Jam ratio applies specifically to 3 equal-diameter cables in a circular conduit
  // Include 1.05 ovality allowance for conduit bends (standard IEEE 1185 / AEIC convention)
  let jamRatio: number | null = null;
  let jamRisk: 'none' | 'caution' | 'high-jam-zone' = 'none';
  if (totalCableCount === 3 && isUniformDia && uniformDiaMM !== null) {
    jamRatio = (1.05 * D) / uniformDiaMM;
    if (jamRatio >= 2.8 && jamRatio <= 3.2) {
      jamRisk = 'high-jam-zone';
    } else if (jamRatio >= 2.6 && jamRatio < 2.8) {
      jamRisk = 'caution';
    }
  }

  // Weight correction factor wc (IEEE 1185) and approximate top clearance
  let config: CableConfiguration = input.configuration ?? 'complex';
  if (!input.configuration) {
    if (totalCableCount === 1) {
      config = 'single';
    } else if (totalCableCount === 3 && isUniformDia && uniformDiaMM !== null) {
      config = D / uniformDiaMM >= 2.5 ? 'cradled' : 'triangular';
    } else {
      config = 'complex';
    }
  }

  let weightCorrectionFactor = 1.0;
  let clearanceMM = Math.max(0, D - maxCableDiaMM);

  if (config === 'single') {
    weightCorrectionFactor = 1.0;
    clearanceMM = Math.max(0, D - maxCableDiaMM);
  } else if (isUniformDia && uniformDiaMM !== null && totalCableCount === 3) {
    const ratio = uniformDiaMM / (D - uniformDiaMM);
    if (config === 'triangular' && D > 2 * uniformDiaMM) {
      const denom = Math.sqrt(Math.max(1e-6, 1 - ratio * ratio));
      weightCorrectionFactor = 1 / denom;
      // Height of 3-cable triangular stack inside circular conduit
      const hTri =
        D / 2 -
        1.366 * uniformDiaMM +
        0.5 * Math.sqrt(Math.max(0, (D - uniformDiaMM) * (D - uniformDiaMM) - uniformDiaMM * uniformDiaMM));
      clearanceMM = Math.max(0, hTri);
    } else {
      // Cradled configuration
      weightCorrectionFactor = 1 + (4 / 3) * ratio * ratio;
      const hCradle =
        D / 2 -
        1.366 * uniformDiaMM +
        0.5 * Math.sqrt(Math.max(0, (D - uniformDiaMM) * (D - uniformDiaMM) - uniformDiaMM * uniformDiaMM));
      clearanceMM = Math.max(0, hCradle);
    }
  } else {
    // General multi-cable bundle conservative weight correction factor
    weightCorrectionFactor = totalCableCount >= 4 ? 1.4 : 1.25;
    clearanceMM = Math.max(0, D - Math.sqrt((4 * totalCableAreaMM2) / Math.PI));
  }

  return {
    totalCableCount,
    conduitInternalAreaMM2,
    totalCableAreaMM2,
    fillFraction,
    fillPercent,
    maxAllowedFillPercent,
    necCompliant,
    clearanceMM,
    jamRatio,
    jamRisk,
    weightCorrectionFactor,
    totalWeightKgPerM,
  };
}

/**
 * Selects the smallest standard NEC conduit trade size that satisfies NEC fill limits
 * (and optionally avoids the 3-cable jam zone 2.8 <= J <= 3.2).
 */
export function selectMinimumConduitTradeSize(
  schedule: ConduitSchedule,
  cables: readonly ConduitCableSpec[],
  options?: { readonly avoidJamZone?: boolean },
): { readonly tradeSize: ConduitTradeSizeEntry; readonly analysis: ConduitFillResult } | null {
  const table = NEC_CONDUIT_SIZES[schedule];
  const avoidJam = options?.avoidJamZone ?? false;

  for (const entry of table) {
    const analysis = analyzeConduitFill({
      conduitInternalDiameterMM: entry.internalDiameterMM,
      cables,
    });
    if (analysis.necCompliant && (!avoidJam || analysis.jamRisk !== 'high-jam-zone')) {
      return { tradeSize: entry, analysis };
    }
  }
  return null;
}

function simulatePullSequence(
  segments: readonly PullSegmentSpec[],
  wNPerM: number,
  muDefault: number,
  wc: number,
  incomingTensionN: number,
): {
  readonly results: readonly PullSegmentResult[];
  readonly finalTensionN: number;
  readonly peakTensionN: number;
  readonly peakSwbpNPerM: number;
} {
  let tension = incomingTensionN;
  let peakTension = incomingTensionN;
  let peakSwbp = 0;
  const results: PullSegmentResult[] = [];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const mu = seg.frictionCoeff ?? muDefault;
    assertNonNegative(mu, 'frictionCoeff');
    const tensionIn = tension;
    let tensionOut = tensionIn;
    let swbp = 0;

    if (seg.kind === 'straight') {
      const len = seg.lengthM ?? 0;
      assertPositive(len, `segments[${i}].lengthM`);
      const thetaRad = ((seg.inclineDeg ?? 0) * Math.PI) / 180;
      const deltaT = wNPerM * len * (Math.sin(thetaRad) + mu * wc * Math.cos(thetaRad));
      tensionOut = Math.max(0, tensionIn + deltaT);
    } else {
      const bendDeg = seg.bendAngleDeg ?? 0;
      const radiusM = seg.bendRadiusM ?? 0;
      assertPositive(bendDeg, `segments[${i}].bendAngleDeg`);
      assertPositive(radiusM, `segments[${i}].bendRadiusM`);
      const alphaRad = (bendDeg * Math.PI) / 180;
      // Capstan equation for conduit bend pulling
      tensionOut = tensionIn * Math.exp(mu * wc * alphaRad);
      // Sidewall bearing pressure (N/m) = wc * T_out / R
      swbp = (wc * tensionOut) / radiusM;
    }

    if (tensionOut > peakTension) peakTension = tensionOut;
    if (swbp > peakSwbp) peakSwbp = swbp;

    results.push({
      index: i,
      kind: seg.kind,
      tensionInN: tensionIn,
      tensionOutN: tensionOut,
      sidewallBearingPressureNPerM: swbp,
    });
    tension = tensionOut;
  }

  return {
    results,
    finalTensionN: tension,
    peakTensionN: peakTension,
    peakSwbpNPerM: peakSwbp,
  };
}

/**
 * Evaluates multi-segment straight + bend cable pulling tension and sidewall bearing pressure
 * (SWBP), and compares forward vs. reverse pull direction to identify the lower-tension endpoint.
 */
export function analyzeCablePulling(input: CablePullingInput): CablePullingResult {
  if (!input.segments || input.segments.length === 0) {
    throw new Error('segments must contain at least one pull segment');
  }
  assertPositive(input.totalCableWeightKgPerM, 'totalCableWeightKgPerM');
  assertNonNegative(input.frictionCoeff, 'frictionCoeff');
  const wc = input.weightCorrectionFactor ?? 1.0;
  assertPositive(wc, 'weightCorrectionFactor');
  const incoming = input.incomingTensionN ?? 0;
  assertNonNegative(incoming, 'incomingTensionN');
  const g = input.gravityMPerS2 ?? 9.80665;
  assertPositive(g, 'gravityMPerS2');

  const wNPerM = input.totalCableWeightKgPerM * g;
  const forward = simulatePullSequence(input.segments, wNPerM, input.frictionCoeff, wc, incoming);

  // Reverse sequence: invert segment order and negate incline angles
  const reversedSegments: PullSegmentSpec[] = [...input.segments].reverse().map((s) =>
    s.kind === 'straight' ? { ...s, inclineDeg: -(s.inclineDeg ?? 0) } : { ...s },
  );
  const reverse = simulatePullSequence(reversedSegments, wNPerM, input.frictionCoeff, wc, incoming);

  let recommendedDirection: 'forward' | 'reverse' | 'either' = 'either';
  if (forward.finalTensionN < reverse.finalTensionN * 0.995) {
    recommendedDirection = 'forward';
  } else if (reverse.finalTensionN < forward.finalTensionN * 0.995) {
    recommendedDirection = 'reverse';
  }

  const maxTension = input.maxAllowedTensionN ?? Number.POSITIVE_INFINITY;
  const maxSwbp = input.maxAllowedSwbpNPerM ?? Number.POSITIVE_INFINITY;
  const withinTensionLimit = forward.peakTensionN <= maxTension;
  const withinSwbpLimit = forward.peakSwbpNPerM <= maxSwbp;

  return {
    segments: forward.results,
    finalTensionN: forward.finalTensionN,
    peakTensionN: forward.peakTensionN,
    peakSwbpNPerM: forward.peakSwbpNPerM,
    reverseFinalTensionN: reverse.finalTensionN,
    recommendedDirection,
    withinTensionLimit,
    withinSwbpLimit,
    feasible: withinTensionLimit && withinSwbpLimit,
  };
}

/**
 * Computes temperature-compensated DC/AC voltage drop and conductor I^2R power loss
 * following NEC Chapter 9 Table 9 effective impedance Z_eff = R*cos(phi) + X_L*sin(phi).
 */
export function computeCircuitVoltageDrop(input: CircuitVoltageDropInput): CircuitVoltageDropResult {
  assertPositive(input.conductorAreaMM2, 'conductorAreaMM2');
  assertPositive(input.oneWayLengthM, 'oneWayLengthM');
  assertNonNegative(input.loadCurrentA, 'loadCurrentA');
  assertPositive(input.systemVoltageV, 'systemVoltageV');

  const parallel = input.parallelSets ?? 1;
  if (!Number.isInteger(parallel) || parallel < 1) {
    throw new Error('parallelSets must be a positive integer');
  }

  const pf = input.phase === 'dc' ? 1.0 : (input.powerFactor ?? 0.85);
  if (!Number.isFinite(pf) || pf <= 0 || pf > 1) {
    throw new Error('powerFactor must be in (0, 1]');
  }

  const tempC = input.operatingTempC ?? 75;
  // Reference resistivity at 20 C (Ohm*mm^2/m) and temperature coefficient alpha_20 (1/C)
  const rho20 = input.conductorMaterial === 'copper' ? 0.017241 : 0.028264;
  const alpha20 = input.conductorMaterial === 'copper' ? 0.00393 : 0.00403;
  const rhoT = rho20 * (1 + alpha20 * (tempC - 20));
  // Resistance per km for one conductor: (rhoT [Ohm*mm^2/m] / A [mm^2]) * 1000 m/km
  const dcResistanceOhmPerKm = (rhoT / input.conductorAreaMM2) * 1000;

  const reactanceOhmPerKm = input.phase === 'dc' ? 0 : (input.reactanceOhmPerKm ?? 0.14);
  assertNonNegative(reactanceOhmPerKm, 'reactanceOhmPerKm');

  const sinPhi = Math.sqrt(Math.max(0, 1 - pf * pf));
  const effectiveImpedanceOhmPerKm = dcResistanceOhmPerKm * pf + reactanceOhmPerKm * sinPhi;

  const lengthKm = input.oneWayLengthM / 1000;
  const phaseFactor = input.phase === 'three-phase' ? Math.sqrt(3) : 2.0;
  const voltageDropV =
    (phaseFactor * input.loadCurrentA * effectiveImpedanceOhmPerKm * lengthKm) / parallel;
  const voltageDropPercent = (voltageDropV / input.systemVoltageV) * 100;
  const receivingEndVoltageV = Math.max(0, input.systemVoltageV - voltageDropV);

  // Total I^2*R ohmic loss across all current-carrying conductors
  const numCarryingConductors = input.phase === 'three-phase' ? 3 : 2;
  const currentPerConductor = input.loadCurrentA / parallel;
  const rSingleRunOhm = dcResistanceOhmPerKm * lengthKm;
  const powerLossW = numCarryingConductors * parallel * currentPerConductor * currentPerConductor * rSingleRunOhm;

  const maxAllowedDropPercent = input.maxAllowedDropPercent ?? 3.0;
  const compliant = voltageDropPercent <= maxAllowedDropPercent + 1e-9;

  return {
    dcResistanceOhmPerKm,
    effectiveImpedanceOhmPerKm,
    voltageDropV,
    voltageDropPercent,
    receivingEndVoltageV,
    powerLossW,
    compliant,
  };
}
