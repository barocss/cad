/**
 * IEC 62305 / NFPA 780 Lightning Protection — Rolling-Sphere Method, Side-Flash & Earth Rods
 *
 * Benchmarks commercial electrical & lightning-protection CAD suites (DEHNsupport,
 * AutoCAD MEP, ETAP Grounding/LPS) with codified IEC 62305-3 & IEEE 80 equations:
 *  - Lightning Protection Level (LPL I–IV) rolling-sphere radii R = 20 / 30 / 45 / 60 m
 *    and minimum peak interception currents (3 / 5 / 10 / 16 kA)
 *  - Single air-terminal Franklin mast protection zone radius r_p(h_obj) at object height
 *  - Double-mast / parallel-wire rolling-sphere sag penetration depth p_sag & clearance check
 *  - IEC 62305-3 Section 6.3 side-flash separation distance s = (k_i * k_c / k_m) * l
 *  - Dwight (1936) single vertical driven ground rod resistance R_g and parallel rod array
 *    grounding impedance with mutual interference factor
 */

export type LightningProtectionLevel = 'I' | 'II' | 'III' | 'IV';
export type SeparationMedium = 'air' | 'solid-concrete-brick';

export interface RollingSphereMastInput {
  readonly protectionLevel: LightningProtectionLevel;
  /** Air-terminal mast tip height above reference roof/ground plane h_1 (m). */
  readonly mastHeightM: number;
  /** Protected object / rooftop equipment height h_obj above same plane (m, < mastHeightM). */
  readonly objectHeightM: number;
  /** Optional second equal-height mast horizontal spacing d (m) for double-mast sag check. */
  readonly secondMastSpacingM?: number;
}

export interface RollingSphereMastResult {
  readonly protectionLevel: LightningProtectionLevel;
  readonly rollingSphereRadiusRM: number;
  readonly minInterceptionCurrentKA: number;
  /** Horizontal protective radius r_p at the protected object height h_obj (m). */
  readonly protectionRadiusAtObjectM: number;
  /** Horizontal protective radius r_p at ground/reference plane h = 0 (m). */
  readonly protectionRadiusAtBaseM: number;
  /** Rolling sphere sag penetration depth p_sag below mast tip midway between two masts (m). */
  readonly doubleMastSagDepthM: number | null;
  /** Protected clearance height h_prot = mastHeight - p_sag midway between two masts (m). */
  readonly doubleMastMidpointProtectedHeightM: number | null;
  /** Whether the protected object height fits safely under the double-mast sag arc. */
  readonly doubleMastObjectProtected: boolean | null;
}

export interface SeparationDistanceInput {
  readonly protectionLevel: LightningProtectionLevel;
  /** Length l along the down-conductor from proximity point to nearest equipotential bonding point (m). */
  readonly conductorLengthM: number;
  /** Number of down-conductors sharing lightning current (governs partitioning coefficient k_c). */
  readonly downConductorCount: number;
  /** Separating electrical insulation material ('air' -> k_m = 1.0, 'solid-concrete-brick' -> k_m = 0.5). */
  readonly medium: SeparationMedium;
}

export interface SeparationDistanceResult {
  readonly inductionCoeffKi: number;
  readonly currentShareCoeffKc: number;
  readonly materialCoeffKm: number;
  readonly requiredSeparationDistanceM: number;
}

export interface EarthRodGroundingInput {
  /** Soil electrical resistivity rho (Ohm*m; e.g. 30 clay, 100 loam, 500 dry sand). */
  readonly soilResistivityOhmM: number;
  /** Driven vertical ground rod length L (m, e.g. 2.4 - 3.0 m). */
  readonly rodLengthM: number;
  /** Ground rod outer diameter d (mm, e.g. 16 mm / 5/8-in copper-clad steel). */
  readonly rodDiameterMM: number;
  /** Number of identical vertical rods in parallel (defaults to 1). */
  readonly rodCount?: number;
  /** Center-to-center spacing between adjacent parallel rods (m, defaults to rodLengthM). */
  readonly rodSpacingM?: number;
  /** Target earth resistance threshold (Ohm, defaults to 10 Ohm per IEC 62305-3). */
  readonly targetResistanceOhm?: number;
}

export interface EarthRodGroundingResult {
  readonly singleRodResistanceOhm: number;
  readonly arrayParallelFactor: number;
  readonly totalEarthResistanceOhm: number;
  readonly meetsTargetResistance: boolean;
}

const LPL_PARAMS: Record<
  LightningProtectionLevel,
  { readonly sphereRadiusM: number; readonly minCurrentKA: number; readonly ki: number }
> = {
  I: { sphereRadiusM: 20, minCurrentKA: 3, ki: 0.08 },
  II: { sphereRadiusM: 30, minCurrentKA: 5, ki: 0.06 },
  III: { sphereRadiusM: 45, minCurrentKA: 10, ki: 0.04 },
  IV: { sphereRadiusM: 60, minCurrentKA: 16, ki: 0.04 },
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
 * Evaluates IEC 62305-3 rolling-sphere protection radius for a single Franklin mast
 * and midpoint sag penetration depth between two equal-height masts.
 */
export function analyzeRollingSphereProtection(
  input: RollingSphereMastInput,
): RollingSphereMastResult {
  assertPositive(input.mastHeightM, 'mastHeightM');
  assertNonNegative(input.objectHeightM, 'objectHeightM');
  if (input.objectHeightM > input.mastHeightM) {
    throw new Error('objectHeightM cannot exceed mastHeightM');
  }

  const lpl = LPL_PARAMS[input.protectionLevel];
  const R = lpl.sphereRadiusM;
  const hEff = Math.min(R, input.mastHeightM);
  const hObjEff = Math.min(R, input.objectHeightM);

  // Horizontal distance from sphere tangent at ground to mast tip: x(h) = sqrt(h * (2*R - h))
  // Protection radius at height h_obj is the difference r_p = x(h_mast) - x(h_obj)
  const xBase = Math.sqrt(hEff * (2 * R - hEff));
  const xObj = Math.sqrt(hObjEff * (2 * R - hObjEff));
  const protectionRadiusAtBaseM = xBase;
  const protectionRadiusAtObjectM = Math.max(0, xBase - xObj);

  let doubleMastSagDepthM: number | null = null;
  let doubleMastMidpointProtectedHeightM: number | null = null;
  let doubleMastObjectProtected: boolean | null = null;

  if (input.secondMastSpacingM !== undefined) {
    assertPositive(input.secondMastSpacingM, 'secondMastSpacingM');
    const halfD = 0.5 * input.secondMastSpacingM;
    if (halfD >= R) {
      // Rolling sphere drops completely to the ground between the masts
      doubleMastSagDepthM = input.mastHeightM;
      doubleMastMidpointProtectedHeightM = 0;
    } else {
      // Exact spherical cap sag penetration depth: p = R - sqrt(R^2 - (d/2)^2)
      doubleMastSagDepthM = R - Math.sqrt(R * R - halfD * halfD);
      doubleMastMidpointProtectedHeightM = Math.max(0, input.mastHeightM - doubleMastSagDepthM);
    }
    doubleMastObjectProtected = doubleMastMidpointProtectedHeightM >= input.objectHeightM - 1e-9;
  }

  return {
    protectionLevel: input.protectionLevel,
    rollingSphereRadiusRM: R,
    minInterceptionCurrentKA: lpl.minCurrentKA,
    protectionRadiusAtObjectM,
    protectionRadiusAtBaseM,
    doubleMastSagDepthM,
    doubleMastMidpointProtectedHeightM,
    doubleMastObjectProtected,
  };
}

/**
 * Computes IEC 62305-3 Section 6.3 side-flash separation distance s = (k_i * k_c / k_m) * l.
 */
export function computeLightningSeparationDistance(
  input: SeparationDistanceInput,
): SeparationDistanceResult {
  assertPositive(input.conductorLengthM, 'conductorLengthM');
  if (!Number.isInteger(input.downConductorCount) || input.downConductorCount < 1) {
    throw new Error('downConductorCount must be a positive integer');
  }

  const ki = LPL_PARAMS[input.protectionLevel].ki;
  // IEC 62305-3 Table 12 current partitioning factor k_c:
  // 1 down-conductor -> 1.0; 2 -> 0.66; 4+ -> 0.44 (smooth conservative interpolation)
  const kc =
    input.downConductorCount === 1
      ? 1.0
      : input.downConductorCount === 2
        ? 0.66
        : input.downConductorCount === 3
          ? 0.52
          : 0.44;
  const km = input.medium === 'air' ? 1.0 : 0.5;
  const requiredSeparationDistanceM = ((ki * kc) / km) * input.conductorLengthM;

  return {
    inductionCoeffKi: ki,
    currentShareCoeffKc: kc,
    materialCoeffKm: km,
    requiredSeparationDistanceM,
  };
}

/**
 * Computes Dwight (1936) single vertical earth-rod grounding resistance and parallel-array
 * resistance with mutual proximity coupling factor.
 */
export function analyzeEarthRodGrounding(
  input: EarthRodGroundingInput,
): EarthRodGroundingResult {
  assertPositive(input.soilResistivityOhmM, 'soilResistivityOhmM');
  assertPositive(input.rodLengthM, 'rodLengthM');
  assertPositive(input.rodDiameterMM, 'rodDiameterMM');

  const n = input.rodCount ?? 1;
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('rodCount must be a positive integer');
  }
  const spacing = input.rodSpacingM ?? input.rodLengthM;
  assertPositive(spacing, 'rodSpacingM');
  const targetOhm = input.targetResistanceOhm ?? 10.0;
  assertPositive(targetOhm, 'targetResistanceOhm');

  const aM = (input.rodDiameterMM * 1e-3) / 2;
  const L = input.rodLengthM;
  if (aM >= L * 0.25) {
    throw new Error('rodDiameterMM is too large relative to rodLengthM for slender-rod formula');
  }

  // Exact Dwight formula: R_1 = (rho / (2 * pi * L)) * (ln(4 * L / a) - 1)
  const singleRodResistanceOhm =
    (input.soilResistivityOhmM / (2 * Math.PI * L)) * (Math.log((4 * L) / aM) - 1);

  // Parallel array resistance with mutual interference (IEEE 80 / Schwarz linear/ring coupling):
  // R_N = (R_1 / N) * (1 + (rho / (2*pi*R_1*s)) * sum_{k=1}^{N-1} 2*(1 - k/N)/k)
  let couplingSum = 0;
  for (let k = 1; k < n; k += 1) {
    couplingSum += (2 * (n - k)) / (n * k);
  }
  const mutualFactor =
    n === 1 ? 1.0 : 1 + (input.soilResistivityOhmM / (2 * Math.PI * singleRodResistanceOhm * spacing)) * couplingSum;
  const totalEarthResistanceOhm = (singleRodResistanceOhm / n) * mutualFactor;
  const arrayParallelFactor = totalEarthResistanceOhm / singleRodResistanceOhm;

  return {
    singleRodResistanceOhm,
    arrayParallelFactor,
    totalEarthResistanceOhm,
    meetsTargetResistance: totalEarthResistanceOhm <= targetOhm + 1e-9,
  };
}
