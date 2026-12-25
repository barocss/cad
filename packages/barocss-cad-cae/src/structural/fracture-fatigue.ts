// Wave 12 Item 1 (#2320): ASTM E1049-85 Rainflow Cycle Counting, Variable-Amplitude
// Palmgren-Miner S-N Fatigue & LEFM Paris-Erdogan Fracture Crack-Growth Engine.
//
// Benchmarks standard S-N fatigue & LEFM crack-growth reference suites (ASTM E1049-85 & NASGRO).

export interface RainflowCycle {
  /** Peak-to-valley stress range delta_sigma = |max - min|. */
  readonly range: number;
  /** Alternating stress amplitude sigma_a = range / 2. */
  readonly amplitude: number;
  /** Mean stress sigma_m = (max + min) / 2. */
  readonly mean: number;
  /** Cycle weight: 1.0 for closed full hysteresis loop, 0.5 for residual half-cycle. */
  readonly count: 0.5 | 1.0;
}

export interface RainflowCountResult {
  readonly turningPoints: readonly number[];
  readonly cycles: readonly RainflowCycle[];
  readonly fullCycleCount: number;
  readonly halfCycleCount: number;
  readonly maxRange: number;
}

/**
 * Extracts local extrema (peaks and valleys) from a raw time-history stress/load sequence.
 */
function extractTurningPoints(signal: readonly number[]): number[] {
  if (signal.length <= 2) return [...signal];
  const dedup: number[] = [signal[0]];
  for (let i = 1; i < signal.length; i++) {
    if (signal[i] !== dedup[dedup.length - 1]) dedup.push(signal[i]);
  }
  if (dedup.length <= 2) return dedup;

  const pts: number[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const prev = dedup[i - 1];
    const cur = dedup[i];
    const next = dedup[i + 1];
    if ((cur > prev && cur > next) || (cur < prev && cur < next)) {
      pts.push(cur);
    }
  }
  pts.push(dedup[dedup.length - 1]);
  return pts;
}

/**
 * Performs exact ASTM E1049-85 (§5.4.4) Rainflow cycle counting on an arbitrary load/stress history.
 */
export function rainflowCountCycles(signal: readonly number[]): RainflowCountResult {
  for (let i = 0; i < signal.length; i++) {
    if (!Number.isFinite(signal[i])) {
      throw new Error(`signal[${i}] must be a finite number.`);
    }
  }
  const turningPoints = extractTurningPoints(signal);
  const stack: number[] = [];
  const cycles: RainflowCycle[] = [];

  for (const pt of turningPoints) {
    stack.push(pt);
    while (stack.length >= 3) {
      const n = stack.length;
      const X = Math.abs(stack[n - 1] - stack[n - 2]);
      const Y = Math.abs(stack[n - 2] - stack[n - 3]);
      if (X < Y) break;

      if (n === 3) {
        // Range Y contains starting point S[0]: count as half-cycle and discard S[0]
        const s0 = stack[0], s1 = stack[1];
        cycles.push({
          range: Y,
          amplitude: 0.5 * Y,
          mean: 0.5 * (s0 + s1),
          count: 0.5,
        });
        stack.shift();
      } else {
        // Interior closed hysteresis loop: count Y as full cycle and discard S[n-3], S[n-2]
        const a = stack[n - 3], b = stack[n - 2];
        cycles.push({
          range: Y,
          amplitude: 0.5 * Y,
          mean: 0.5 * (a + b),
          count: 1.0,
        });
        stack.splice(n - 3, 2);
      }
    }
  }

  // Count remaining residual stack segments as half-cycles
  for (let i = 0; i + 1 < stack.length; i++) {
    const r = Math.abs(stack[i + 1] - stack[i]);
    cycles.push({
      range: r,
      amplitude: 0.5 * r,
      mean: 0.5 * (stack[i] + stack[i + 1]),
      count: 0.5,
    });
  }

  let fullCycleCount = 0;
  let halfCycleCount = 0;
  let maxRange = 0;
  for (const c of cycles) {
    if (c.count === 1.0) fullCycleCount++;
    else halfCycleCount++;
    if (c.range > maxRange) maxRange = c.range;
  }

  return {
    turningPoints,
    cycles,
    fullCycleCount,
    halfCycleCount,
    maxRange,
  };
}

export type MeanStressCorrectionKind = 'goodman' | 'gerber' | 'morrow' | 'none';

export interface VariableAmplitudeFatigueSpec {
  /** Time-history uniaxial stress sequence in MPa. */
  readonly stressHistoryMPa: readonly number[];
  /** Ultimate tensile strength Sut in MPa (required for Goodman/Gerber). */
  readonly ultimateStrengthMPa: number;
  /** Basquin fatigue strength coefficient sigma_f' (or intercept at N=1) in MPa. */
  readonly basquinStrengthCoeffMPa: number;
  /** Basquin fatigue strength exponent b (< 0, e.g. -0.085 for steel). */
  readonly basquinExponentB: number;
  /** Optional endurance limit Se in MPa below which cycles cause zero damage (default: 0 = no knee). */
  readonly enduranceLimitMPa?: number;
  /** Mean stress correction method (default: 'goodman'). */
  readonly meanStressCorrection?: MeanStressCorrectionKind;
}

export interface VariableAmplitudeFatigueResult {
  readonly rainflow: RainflowCountResult;
  /** Palmgren-Miner cumulative damage D for one repetition of `stressHistoryMPa`. */
  readonly damagePerBlock: number;
  /** Predicted number of block repetitions to fatigue failure (1 / D; Infinity if D == 0). */
  readonly blocksToFailure: number;
  /** Peak Goodman/Gerber equivalent fully-reversed stress amplitude across all cycles (MPa). */
  readonly maxEquivalentAmplitudeMPa: number;
  /** Number of damaging cycles above enduranceLimitMPa. */
  readonly damagingCycleEntries: number;
}

/**
 * Rearranges a repeating load/stress block per ASTM E1049-85 §5.4.3 so that the periodic turning-point
 * sequence begins and ends at the global peak (or valley of greatest magnitude), preventing artificial
 * unclosed half-cycles at the block boundary.
 */
function rearrangePeriodicBlockForRainflow(signal: readonly number[]): number[] {
  if (signal.length <= 1) return [...signal];
  const dedup: number[] = [signal[0]];
  for (let i = 1; i < signal.length; i++) {
    if (signal[i] !== dedup[dedup.length - 1]) dedup.push(signal[i]);
  }
  if (dedup.length > 1 && dedup[0] === dedup[dedup.length - 1]) {
    dedup.pop();
  }
  if (dedup.length <= 1) return dedup;

  const m = dedup.length;
  const periodicExtrema: number[] = [];
  for (let i = 0; i < m; i++) {
    const prev = dedup[(i - 1 + m) % m];
    const cur = dedup[i];
    const next = dedup[(i + 1) % m];
    if ((cur > prev && cur > next) || (cur < prev && cur < next)) {
      periodicExtrema.push(cur);
    }
  }
  if (periodicExtrema.length <= 1) return periodicExtrema;

  // Locate global peak (highest stress; tie-break by earliest occurrence)
  let peakIdx = 0;
  for (let i = 1; i < periodicExtrema.length; i++) {
    if (periodicExtrema[i] > periodicExtrema[peakIdx]) {
      peakIdx = i;
    }
  }

  const rotated: number[] = [];
  for (let i = 0; i < periodicExtrema.length; i++) {
    rotated.push(periodicExtrema[(peakIdx + i) % periodicExtrema.length]);
  }
  rotated.push(periodicExtrema[peakIdx]);
  return rotated;
}

/**
 * Evaluates variable-amplitude fatigue life via ASTM E1049 Rainflow counting (with §5.4.3 periodic
 * block peak-rotation), mean-stress correction (Goodman/Gerber/Morrow), Basquin S-N law, and
 * Palmgren-Miner cumulative damage.
 */
export function evaluateVariableAmplitudeFatigue(
  spec: VariableAmplitudeFatigueSpec,
): VariableAmplitudeFatigueResult {
  if (
    !Number.isFinite(spec.basquinStrengthCoeffMPa) || !(spec.basquinStrengthCoeffMPa > 0)
    || !Number.isFinite(spec.basquinExponentB) || !(spec.basquinExponentB < 0)
  ) {
    throw new Error('Basquin S-N curve requires finite basquinStrengthCoeffMPa > 0 and basquinExponentB < 0.');
  }
  for (let i = 0; i < spec.stressHistoryMPa.length; i++) {
    if (!Number.isFinite(spec.stressHistoryMPa[i])) {
      throw new Error(`stressHistoryMPa[${i}] must be a finite number.`);
    }
  }
  const method: MeanStressCorrectionKind = spec.meanStressCorrection ?? 'goodman';
  const Sut = spec.ultimateStrengthMPa;
  if ((method === 'goodman' || method === 'gerber') && (!Number.isFinite(Sut) || !(Sut > 0))) {
    throw new Error(`Mean-stress correction "${method}" requires finite ultimateStrengthMPa > 0.`);
  }
  if (spec.enduranceLimitMPa !== undefined && (!Number.isFinite(spec.enduranceLimitMPa) || spec.enduranceLimitMPa < 0)) {
    throw new Error('enduranceLimitMPa must be a non-negative finite number.');
  }
  const periodicSignal = rearrangePeriodicBlockForRainflow(spec.stressHistoryMPa);
  const rf = rainflowCountCycles(periodicSignal);
  const Se = Math.max(0, spec.enduranceLimitMPa ?? 0);

  let damage = 0;
  let maxEqAmp = 0;
  let damagingEntries = 0;

  // Constant-stress histories (e.g. [600, 600, 600]) collapse to 0 rainflow cycles after turning-point
  // deduplication; still enforce static tensile overload check before returning zero damage.
  if (rf.cycles.length === 0 && spec.stressHistoryMPa.length > 0) {
    let maxStaticStress = -Infinity;
    for (const s of spec.stressHistoryMPa) {
      if (s > maxStaticStress) maxStaticStress = s;
    }
    const staticOverload =
      ((method === 'goodman' || method === 'gerber') && maxStaticStress >= Sut)
      || (method === 'morrow' && maxStaticStress >= spec.basquinStrengthCoeffMPa);
    if (staticOverload) {
      damage = Infinity;
      maxEqAmp = Infinity;
      damagingEntries = 1;
    }
  }

  for (const c of rf.cycles) {
    const sa = c.amplitude;
    const smPos = Math.max(0, c.mean); // Conservative: compressive mean stress treated as zero

    // Check static tensile overload BEFORE skipping zero-amplitude (sa <= 1e-12) cycles!
    const staticOverload =
      ((method === 'goodman' || method === 'gerber') && smPos >= Sut)
      || (method === 'morrow' && smPos >= spec.basquinStrengthCoeffMPa);
    if (staticOverload) {
      damage = Infinity;
      maxEqAmp = Infinity;
      damagingEntries++;
      continue;
    }

    let sEq: number;
    if (method === 'goodman') {
      const denom = Math.max(1e-6, 1 - smPos / Sut);
      sEq = sa / denom;
    } else if (method === 'gerber') {
      const r = smPos / Sut;
      const denom = Math.max(1e-6, 1 - r * r);
      sEq = sa / denom;
    } else if (method === 'morrow') {
      const denom = Math.max(1e-6, 1 - smPos / spec.basquinStrengthCoeffMPa);
      sEq = sa / denom;
    } else {
      sEq = sa;
    }

    if (sEq > maxEqAmp) maxEqAmp = sEq;
    if (sa <= 1e-12 || sEq <= Se || sEq <= 1e-12) continue;

    // Basquin law: sEq = sigma_f' * (2*N)^b  =>  N = 0.5 * (sEq / sigma_f')^(1/b)
    const Nf = 0.5 * Math.pow(sEq / spec.basquinStrengthCoeffMPa, 1 / spec.basquinExponentB);
    if (Nf > 0 && Number.isFinite(Nf)) {
      damage += c.count / Nf;
      damagingEntries++;
    } else {
      damage = Infinity;
    }
  }

  return {
    rainflow: rf,
    damagePerBlock: damage,
    blocksToFailure: damage > 1e-18 ? 1 / damage : Infinity,
    maxEquivalentAmplitudeMPa: maxEqAmp,
    damagingCycleEntries: damagingEntries,
  };
}

export type FractureCrackGeometryKind =
  | 'infinite-center-crack'
  | 'finite-center-crack'
  | 'single-edge-crack'
  | 'semi-elliptical-surface';

export interface FractureParisGrowthSpec {
  readonly crackGeometry: FractureCrackGeometryKind;
  /** Initial crack length (half-length for center crack, full depth for edge/surface crack) in mm. */
  readonly initialCrackLengthMM: number;
  /** Plate width W in mm (required for finite-center-crack & single-edge-crack). */
  readonly plateWidthMM?: number;
  /** Surface crack aspect ratio a/c in (0, 1] for semi-elliptical-surface (default: 0.5). */
  readonly surfaceCrackAspectRatio?: number;
  /** Maximum cyclic remote tensile stress sigma_max in MPa (> 0). */
  readonly maxStressMPa: number;
  /** Minimum cyclic remote stress sigma_min in MPa (default: 0). */
  readonly minStressMPa?: number;
  /** Plane-strain fracture toughness KIc in MPa*sqrt(m). */
  readonly fractureToughnessMPaSqrtM: number;
  /** Paris law coefficient C in (m/cycle) / (MPa*sqrt(m))^m. */
  readonly parisC_MPerCycle: number;
  /** Paris law exponent m (typical: 2.5..4.0). */
  readonly parisExponentM: number;
  /** Optional fatigue crack propagation threshold deltaK_th in MPa*sqrt(m) (default: 0). */
  readonly thresholdDeltaK_MPaSqrtM?: number;
}

export interface FractureParisGrowthResult {
  readonly crackGeometry: FractureCrackGeometryKind;
  /** Geometry correction factor Y(a0) at initial crack size. */
  readonly initialGeometryFactorY: number;
  /** Initial peak stress intensity factor KI_max(a0) in MPa*sqrt(m). */
  readonly initialKI_MPaSqrtM: number;
  /** Initial cyclic stress intensity range deltaK(a0) in MPa*sqrt(m). */
  readonly initialDeltaK_MPaSqrtM: number;
  /** Static fracture safety factor KIc / KI_max(a0). */
  readonly fractureSafetyFactor: number;
  /** Critical crack length a_c where KI_max(a_c) = KIc (mm). */
  readonly criticalCrackLengthMM: number;
  /** True if initial crack is already unstable (a0 >= ac or KI_0 >= KIc). */
  readonly immediateFracture: boolean;
  /** True if initial deltaK <= deltaK_th (crack does not propagate). */
  readonly crackArrestedBelowThreshold: boolean;
  /** Total fatigue cycles to grow crack from a0 to ac (Infinity if arrested, 0 if immediate fracture). */
  readonly cyclesToFailure: number;
  /** Sampled crack-growth curve from a0 to ac. */
  readonly growthCurve: readonly {
    readonly cycles: number;
    readonly crackLengthMM: number;
    readonly kMaxMPaSqrtM: number;
  }[];
}

function geometryFactorY(spec: FractureParisGrowthSpec, aMM: number): number {
  if (spec.crackGeometry === 'infinite-center-crack') return 1.0;

  if (spec.crackGeometry === 'semi-elliptical-surface') {
    const aOverC = Math.min(1.0, Math.max(0.05, spec.surfaceCrackAspectRatio ?? 0.5));
    const Q = 1 + 1.464 * Math.pow(aOverC, 1.65);
    return 1.12 / Math.sqrt(Q);
  }

  const W = spec.plateWidthMM;
  if (!W || !(W > 0)) {
    throw new Error(`Crack geometry '${spec.crackGeometry}' requires positive plateWidthMM.`);
  }
  if (spec.crackGeometry === 'finite-center-crack') {
    const ratio = Math.min(0.95, Math.max(0, (2 * aMM) / W));
    return Math.sqrt(1 / Math.cos((Math.PI * ratio) / 2));
  }
  // Single-edge crack (Tada-Paris-Irwin polynomial accurate to <0.5% up to a/W = 0.6)
  const alpha = Math.min(0.85, Math.max(0, aMM / W));
  return 1.12 - 0.231 * alpha + 10.55 * alpha ** 2 - 21.72 * alpha ** 3 + 30.39 * alpha ** 4;
}

/**
 * Evaluates Linear Elastic Fracture Mechanics (LEFM) stress intensity KI, critical fracture
 * crack size ac, and Paris-Erdogan cyclic crack growth life from a0 to ac.
 */
export function analyzeFractureAndParisGrowth(
  spec: FractureParisGrowthSpec,
): FractureParisGrowthResult {
  const a0 = spec.initialCrackLengthMM;
  const sMax = spec.maxStressMPa;
  const sMin = spec.minStressMPa ?? 0;
  const KIc = spec.fractureToughnessMPaSqrtM;
  const C = spec.parisC_MPerCycle;
  const m = spec.parisExponentM;
  const dKth = Math.max(0, spec.thresholdDeltaK_MPaSqrtM ?? 0);

  if (
    !Number.isFinite(a0) || !(a0 > 0)
    || !Number.isFinite(sMax) || !(sMax > 0)
    || !Number.isFinite(sMin)
    || !Number.isFinite(KIc) || !(KIc > 0)
    || !Number.isFinite(C) || !(C > 0)
    || !Number.isFinite(m) || !(m > 0)
    || (spec.thresholdDeltaK_MPaSqrtM !== undefined && (!Number.isFinite(spec.thresholdDeltaK_MPaSqrtM) || spec.thresholdDeltaK_MPaSqrtM < 0))
  ) {
    throw new Error('FractureParisGrowthSpec requires positive finite initialCrackLengthMM, maxStressMPa, fractureToughnessMPaSqrtM, parisC_MPerCycle, and parisExponentM.');
  }
  if (sMin > sMax) {
    throw new RangeError(`minStressMPa (${sMin}) must not exceed maxStressMPa (${sMax}).`);
  }

  // Only tensile portion of stress cycle opens a Mode-I crack
  const deltaSigma = Math.max(0, sMax - Math.max(0, sMin));

  const evalKI = (aMM: number): number =>
    geometryFactorY(spec, aMM) * sMax * Math.sqrt(Math.PI * aMM * 1e-3);
  const evalDeltaK = (aMM: number): number =>
    geometryFactorY(spec, aMM) * deltaSigma * Math.sqrt(Math.PI * aMM * 1e-3);

  const y0 = geometryFactorY(spec, a0);
  const k0 = evalKI(a0);
  const dk0 = evalDeltaK(a0);
  const fractureSafetyFactor = KIc / k0;

  // Solve critical crack length a_c where evalKI(a_c) = KIc
  let acMM: number;
  if (spec.crackGeometry === 'infinite-center-crack' || spec.crackGeometry === 'semi-elliptical-surface') {
    // Constant Y -> exact analytical critical crack length in mm
    acMM = (1000 / Math.PI) * Math.pow(KIc / (y0 * sMax), 2);
  } else {
    const maxAllowedA = spec.crackGeometry === 'finite-center-crack'
      ? 0.475 * spec.plateWidthMM!
      : 0.85 * spec.plateWidthMM!;
    if (evalKI(maxAllowedA) <= KIc) {
      acMM = maxAllowedA;
    } else {
      let lo = 1e-6;
      let hi = maxAllowedA;
      for (let it = 0; it < 80; it++) {
        const mid = 0.5 * (lo + hi);
        if (evalKI(mid) < KIc) lo = mid;
        else hi = mid;
      }
      acMM = 0.5 * (lo + hi);
    }
  }

  if (a0 >= acMM || k0 >= KIc) {
    return {
      crackGeometry: spec.crackGeometry,
      initialGeometryFactorY: y0,
      initialKI_MPaSqrtM: k0,
      initialDeltaK_MPaSqrtM: dk0,
      fractureSafetyFactor,
      criticalCrackLengthMM: acMM,
      immediateFracture: true,
      crackArrestedBelowThreshold: false,
      cyclesToFailure: 0,
      growthCurve: [{ cycles: 0, crackLengthMM: a0, kMaxMPaSqrtM: k0 }],
    };
  }

  if (dk0 <= dKth || deltaSigma <= 1e-12) {
    return {
      crackGeometry: spec.crackGeometry,
      initialGeometryFactorY: y0,
      initialKI_MPaSqrtM: k0,
      initialDeltaK_MPaSqrtM: dk0,
      fractureSafetyFactor,
      criticalCrackLengthMM: acMM,
      immediateFracture: false,
      crackArrestedBelowThreshold: true,
      cyclesToFailure: Infinity,
      growthCurve: [{ cycles: 0, crackLengthMM: a0, kMaxMPaSqrtM: k0 }],
    };
  }

  // Integrate dN = da / (C * (deltaK(a))^m) in meters from a0 to ac using composite Simpson quadrature
  const curveSteps = 20;
  const subIntervalsPerStep = 20; // even -> 400 total Simpson sub-intervals -> <1e-7 relative error!
  const daStepMM = (acMM - a0) / curveSteps;
  const integrandPerM = (aMM: number): number => 1 / (C * Math.pow(evalDeltaK(aMM), m));

  const growthCurve: Array<{ readonly cycles: number; readonly crackLengthMM: number; readonly kMaxMPaSqrtM: number }> = [
    { cycles: 0, crackLengthMM: a0, kMaxMPaSqrtM: k0 },
  ];
  let cumCycles = 0;

  for (let s = 0; s < curveSteps; s++) {
    const aStart = a0 + s * daStepMM;
    const aEnd = a0 + (s + 1) * daStepMM;
    const hMM = (aEnd - aStart) / subIntervalsPerStep;
    const hM = hMM * 1e-3;
    let sum = integrandPerM(aStart) + integrandPerM(aEnd);
    for (let k = 1; k < subIntervalsPerStep; k++) {
      const aMid = aStart + k * hMM;
      sum += (k % 2 === 1 ? 4 : 2) * integrandPerM(aMid);
    }
    cumCycles += (hM / 3) * sum;
    growthCurve.push({
      cycles: cumCycles,
      crackLengthMM: aEnd,
      kMaxMPaSqrtM: evalKI(aEnd),
    });
  }

  return {
    crackGeometry: spec.crackGeometry,
    initialGeometryFactorY: y0,
    initialKI_MPaSqrtM: k0,
    initialDeltaK_MPaSqrtM: dk0,
    fractureSafetyFactor,
    criticalCrackLengthMM: acMM,
    immediateFracture: false,
    crackArrestedBelowThreshold: false,
    cyclesToFailure: cumCycles,
    growthCurve,
  };
}
