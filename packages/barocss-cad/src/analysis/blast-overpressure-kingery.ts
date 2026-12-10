/**
 * Kingery-Bulmash / Kinney-Graham Explosive Airblast Overpressure & Impulse Analyzer.
 *
 * Benchmarks ConWep / UFC 3-340-02 / Kinney & Graham (Explosive Shocks in Air):
 *  - Hopkinson-Cranz cube-root scaled distance Z = R / W^(1/3)
 *  - Hemispherical surface-burst (1.8x reflection) & free-air spherical incident P_so
 *  - Exact Rankine-Hugoniot normal reflected overpressure P_r & shock front Mach/velocity
 *  - Positive-phase duration t_d, incident & reflected specific impulses & damage class
 */

export type BlastBurstType = 'hemispherical-surface' | 'spherical-free-air';
export type BlastDamageClass =
  | 'severe-structural'
  | 'heavy-masonry-damage'
  | 'moderate-facade-damage'
  | 'glass-breakage'
  | 'safe-threshold';

export interface BlastAirblastInput {
  /** Equivalent TNT explosive charge mass W (kg). */
  tntMassKg: number;
  /** Standoff distance from charge center to target R (m). */
  standoffDistanceM: number;
  /** Burst geometry (default 'hemispherical-surface' per UFC 3-340-02). */
  burstType?: BlastBurstType;
  /** Ambient atmospheric pressure P0 (kPa, default 101.325). */
  ambientPressureKPa?: number;
  /** Ambient speed of sound c0 (m/s, default 340.3). */
  speedOfSoundMPerS?: number;
}

export interface BlastAirblastResult {
  burstType: BlastBurstType;
  /** Effective TNT yield accounting for hemispherical ground reflection (kg). */
  effectiveTntMassKg: number;
  /** Raw Hopkinson-Cranz scaled distance Z = R / W^(1/3) (m / kg^(1/3)). */
  scaledDistanceMPerKg13: number;
  /** Effective scaled distance Z_eff = R / W_eff^(1/3) (m / kg^(1/3)). */
  effectiveScaledDistanceMPerKg13: number;
  /** Peak incident (side-on) overpressure P_so (kPa). */
  incidentOverpressureKPa: number;
  /** Rankine-Hugoniot normal reflected overpressure P_r (kPa). */
  reflectedOverpressureKPa: number;
  /** Normal reflection coefficient C_r = P_r / P_so (2 to 8 for ideal air). */
  reflectionFactor: number;
  /** Shock front Mach number M_s. */
  shockMachNumber: number;
  /** Shock front propagation velocity U_s (m/s). */
  shockVelocityMPerS: number;
  /** Positive-phase blast duration t_d (ms). */
  positiveDurationMs: number;
  /** Incident (side-on) specific impulse i_s (kPa*ms). */
  incidentImpulseKPaMs: number;
  /** Normal reflected specific impulse i_r (kPa*ms). */
  reflectedImpulseKPaMs: number;
  /** Qualitative structural blast damage classification based on P_so. */
  damageClass: BlastDamageClass;
}

/**
 * Computes Kinney & Graham (1985) free-air chemical-explosion peak incident
 * overpressure P_so (kPa) as a function of scaled distance Z_eff (m / kg^(1/3)).
 */
export function computeBlastScaledOverpressureKPa(
  effectiveScaledDistance: number,
  ambientPressureKPa = 101.325,
): number {
  if (effectiveScaledDistance <= 0.05 || ambientPressureKPa <= 0) {
    throw new Error('effectiveScaledDistance must exceed 0.05 m/kg^(1/3) and ambientPressureKPa must be positive.');
  }
  const z = effectiveScaledDistance;
  const num = 808 * (1 + (z / 4.5) ** 2);
  const den =
    Math.sqrt(1 + (z / 0.048) ** 2) *
    Math.sqrt(1 + (z / 0.32) ** 2) *
    Math.sqrt(1 + (z / 1.35) ** 2);
  return (num / den) * ambientPressureKPa;
}

function classifyBlastDamage(psoKPa: number): BlastDamageClass {
  if (psoKPa >= 70) return 'severe-structural';
  if (psoKPa >= 35) return 'heavy-masonry-damage';
  if (psoKPa >= 14) return 'moderate-facade-damage';
  if (psoKPa >= 3.5) return 'glass-breakage';
  return 'safe-threshold';
}

/**
 * Analyzes explosive airblast wave parameters (incident/reflected overpressures,
 * shock speed, duration, and impulses) per UFC 3-340-02 and Kinney & Graham.
 */
export function analyzeBlastAirblastKingery(
  input: BlastAirblastInput,
): BlastAirblastResult {
  const burstType: BlastBurstType = input.burstType ?? 'hemispherical-surface';
  const p0 = input.ambientPressureKPa ?? 101.325;
  const c0 = input.speedOfSoundMPerS ?? 340.3;

  if (input.tntMassKg <= 0 || input.standoffDistanceM <= 0 || p0 <= 0 || c0 <= 0) {
    throw new Error('TNT mass, standoff distance, ambient pressure, and speed of sound must be positive.');
  }

  // UFC 3-340-02 ground reflection factor: 1.8 for hemispherical surface burst (10% cratering loss)
  const reflectionYieldFactor = burstType === 'hemispherical-surface' ? 1.8 : 1.0;
  const effectiveTntMassKg = input.tntMassKg * reflectionYieldFactor;

  const w13 = Math.cbrt(input.tntMassKg);
  const wEff13 = Math.cbrt(effectiveTntMassKg);
  const scaledDistanceMPerKg13 = input.standoffDistanceM / w13;
  const zEff = input.standoffDistanceM / wEff13;

  const incidentOverpressureKPa = computeBlastScaledOverpressureKPa(zEff, p0);

  // Exact Rankine-Hugoniot ideal-gas (gamma = 1.4) normal reflection overpressure
  const reflectedOverpressureKPa =
    2 *
    incidentOverpressureKPa *
    ((7 * p0 + 4 * incidentOverpressureKPa) / (7 * p0 + incidentOverpressureKPa));
  const reflectionFactor = reflectedOverpressureKPa / incidentOverpressureKPa;

  // Exact Rankine-Hugoniot shock Mach number & velocity
  const shockMachNumber = Math.sqrt(1 + (6 * incidentOverpressureKPa) / (7 * p0));
  const shockVelocityMPerS = shockMachNumber * c0;

  // Kinney & Graham positive-phase duration (ms)
  const tdScaled =
    (980 * (1 + Math.pow(zEff / 0.54, 10))) /
    ((1 + Math.pow(zEff / 0.02, 3)) *
      (1 + Math.pow(zEff / 0.74, 6)) *
      Math.sqrt(1 + (zEff / 6.9) ** 2));
  const positiveDurationMs = tdScaled * wEff13;

  // Kinney & Graham incident specific impulse (bar*ms -> *100 = kPa*ms)
  const isBarMsPerKg13 =
    (0.067 * Math.sqrt(1 + Math.pow(zEff / 0.23, 4))) /
    (zEff * zEff * Math.cbrt(1 + Math.pow(zEff / 1.55, 3)));
  const incidentImpulseKPaMs = isBarMsPerKg13 * 100 * wEff13;
  const reflectedImpulseKPaMs = incidentImpulseKPaMs * reflectionFactor;

  return {
    burstType,
    effectiveTntMassKg,
    scaledDistanceMPerKg13,
    effectiveScaledDistanceMPerKg13: zEff,
    incidentOverpressureKPa,
    reflectedOverpressureKPa,
    reflectionFactor,
    shockMachNumber,
    shockVelocityMPerS,
    positiveDurationMs,
    incidentImpulseKPaMs,
    reflectedImpulseKPaMs,
    damageClass: classifyBlastDamage(incidentOverpressureKPa),
  };
}
