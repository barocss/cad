/**
 * Transportation Engineering Webster (1958) & HCM Signalized Intersection Timing & Delay Solver
 *
 * Benchmarks Synchro, PTV VISSIM & Highway Capacity Manual (HCM Ch. 19):
 * - Critical phase flow ratios y_i = v_i / s_i and sum Y = sum(y_i)
 * - Webster optimal cycle length C_0 = (1.5*L + 5) / (1 - Y) with practical bounds
 * - Proportional effective green splits g_i, phase capacities c_i & degree of saturation X_i
 * - HCM uniform + incremental control delay (d_1 + d_2) & Level of Service (LOS A .. F)
 */

export type IntersectionLosGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface SignalPhaseInput {
  /** Phase identifier (e.g. 'NB/SB Through', 'EB/WB Left') */
  name: string;
  /** Critical lane-group arrival volume v_i (veh/h) */
  criticalVolumeVph: number;
  /** Saturation flow rate s_i (veh/h of green, default 1800) */
  saturationFlowVph?: number;
  /** Start-up + clearance lost time per phase l_i (s, default 4.0) */
  lostTimeS?: number;
}

export interface TrafficSignalWebsterInput {
  /** Ordered list of exclusive signal phases (at least 2) */
  phases: readonly SignalPhaseInput[];
  /** Optional fixed cycle length C (s); omit to compute Webster optimal cycle length C_0 */
  fixedCycleLengthS?: number;
  /** Minimum & maximum allowable cycle length bounds (defaults 45 s and 180 s) */
  minCycleLengthS?: number;
  maxCycleLengthS?: number;
  /** Peak analysis period duration T (hours, default 0.25 h = 15 min per HCM) */
  analysisPeriodHours?: number;
}

export interface SignalPhaseResult {
  name: string;
  flowRatioY: number;
  effectiveGreenS: number;
  greenRatio: number;
  capacityVph: number;
  degreeOfSaturationX: number;
  uniformDelayS: number;
  incrementalDelayS: number;
  controlDelayS: number;
  levelOfService: IntersectionLosGrade;
}

export interface TrafficSignalWebsterResult {
  /** Total intersection lost time per cycle L (s) */
  totalLostTimeS: number;
  /** Sum of critical flow ratios Y = sum(y_i) */
  totalCriticalFlowRatioY: number;
  /** Unclamped Webster optimal cycle length C_0 (s, null if Y >= 0.98 oversaturated) */
  websterOptimalCycleS: number | null;
  /** Applied cycle length C (s) */
  appliedCycleLengthS: number;
  /** Total effective green time per cycle C - L (s) */
  totalEffectiveGreenS: number;
  /** True when Y < 0.95 and every phase has X_i < 1.0 */
  isUndersaturated: boolean;
  /** Volume-weighted average intersection control delay (s/veh) and overall HCM LOS */
  intersectionAverageDelayS: number;
  intersectionLos: IntersectionLosGrade;
  /** Detailed per-phase timing and delay breakdown */
  phases: SignalPhaseResult[];
}

/**
 * Maps HCM signalized intersection average control delay (s/veh) to Level of Service (A..F).
 */
export function classifyHcmSignalLos(delaySecondsPerVeh: number): IntersectionLosGrade {
  if (delaySecondsPerVeh <= 10) return 'A';
  if (delaySecondsPerVeh <= 20) return 'B';
  if (delaySecondsPerVeh <= 35) return 'C';
  if (delaySecondsPerVeh <= 55) return 'D';
  if (delaySecondsPerVeh <= 80) return 'E';
  return 'F';
}

/**
 * Optimizes signalized intersection cycle length and green splits via Webster (1958)
 * and computes HCM uniform + incremental control delay and Level of Service (LOS A-F).
 */
export function analyzeTrafficSignalWebster(
  input: TrafficSignalWebsterInput
): TrafficSignalWebsterResult {
  const {
    phases,
    fixedCycleLengthS,
    minCycleLengthS = 45,
    maxCycleLengthS = 180,
    analysisPeriodHours: tHr = 0.25,
  } = input;

  if (phases.length < 2 || minCycleLengthS <= 0 || maxCycleLengthS < minCycleLengthS || tHr <= 0) {
    throw new Error('At least 2 signal phases, valid cycle bounds, and positive analysis period are required');
  }

  let totalLostTimeS = 0;
  let totalCriticalFlowRatioY = 0;
  const normalized = phases.map((p) => {
    const s = p.saturationFlowVph ?? 1800;
    const lost = p.lostTimeS ?? 4.0;
    if (p.criticalVolumeVph <= 0 || s <= 0 || lost < 0) {
      throw new Error(`Phase "${p.name}" must have positive volume, saturation flow, and non-negative lost time`);
    }
    const y = p.criticalVolumeVph / s;
    totalLostTimeS += lost;
    totalCriticalFlowRatioY += y;
    return { name: p.name, v: p.criticalVolumeVph, s, lost, y };
  });

  const websterOptimalCycleS =
    totalCriticalFlowRatioY < 0.98
      ? (1.5 * totalLostTimeS + 5) / (1 - totalCriticalFlowRatioY)
      : null;

  let appliedCycleLengthS: number;
  if (fixedCycleLengthS !== undefined) {
    if (fixedCycleLengthS <= totalLostTimeS + 1) {
      throw new Error('Fixed cycle length must exceed total lost time per cycle');
    }
    appliedCycleLengthS = fixedCycleLengthS;
  } else {
    const rawC = websterOptimalCycleS ?? maxCycleLengthS;
    appliedCycleLengthS = Math.max(
      Math.max(minCycleLengthS, totalLostTimeS + 10),
      Math.min(maxCycleLengthS, rawC)
    );
  }

  const totalEffectiveGreenS = appliedCycleLengthS - totalLostTimeS;
  let totalVolume = 0;
  let weightedDelaySum = 0;
  let allPhasesUndersaturated = totalCriticalFlowRatioY < 0.95;

  const phaseResults: SignalPhaseResult[] = normalized.map((p) => {
    const effectiveGreenS = totalEffectiveGreenS * (p.y / totalCriticalFlowRatioY);
    const greenRatio = effectiveGreenS / appliedCycleLengthS;
    const capacityVph = p.s * greenRatio;
    const degreeOfSaturationX = p.v / capacityVph;
    if (degreeOfSaturationX >= 1.0) {
      allPhasesUndersaturated = false;
    }

    // HCM Ch. 19 uniform delay d_1 + incremental overflow delay d_2 (k = 0.5 pretimed)
    const xCapped = Math.min(1.0, degreeOfSaturationX);
    const uniformDelayS =
      (0.5 * appliedCycleLengthS * Math.pow(1 - greenRatio, 2)) /
      Math.max(1e-6, 1 - xCapped * greenRatio);
    const xm1 = degreeOfSaturationX - 1;
    const incrementalDelayS =
      900 * tHr * (xm1 + Math.sqrt(xm1 * xm1 + (4 * degreeOfSaturationX) / (capacityVph * tHr)));

    const controlDelayS = uniformDelayS + incrementalDelayS;
    totalVolume += p.v;
    weightedDelaySum += p.v * controlDelayS;

    return {
      name: p.name,
      flowRatioY: p.y,
      effectiveGreenS,
      greenRatio,
      capacityVph,
      degreeOfSaturationX,
      uniformDelayS,
      incrementalDelayS,
      controlDelayS,
      levelOfService: classifyHcmSignalLos(controlDelayS),
    };
  });

  const intersectionAverageDelayS = weightedDelaySum / totalVolume;
  const intersectionLos = classifyHcmSignalLos(intersectionAverageDelayS);

  return {
    totalLostTimeS,
    totalCriticalFlowRatioY,
    websterOptimalCycleS,
    appliedCycleLengthS,
    totalEffectiveGreenS,
    isUndersaturated: allPhasesUndersaturated,
    intersectionAverageDelayS,
    intersectionLos,
    phases: phaseResults,
  };
}
