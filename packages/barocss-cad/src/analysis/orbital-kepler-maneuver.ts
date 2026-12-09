/**
 * Wave 34 Item 3 (#2462): Spacecraft Orbital Mechanics & Transfer Delta-V Planner.
 *
 * Implements Bate-Mueller-White / Curtis Orbital Mechanics:
 *   - Central body constants (Earth, Moon, Mars, Sun)
 *   - Circular orbit velocity, period, escape speed, and geometric eclipse fraction/duration
 *   - Coplanar & combined-plane-change Hohmann transfer delta-v and transfer duration
 *   - Bi-elliptic transfer comparison (beating Hohmann for r2 / r1 > 11.94)
 *   - Tsiolkovsky rocket equation propellant mass fraction & wet mass sizing
 */

const G0_KM_S2 = 9.80665e-3;
const DEG2RAD = Math.PI / 180;

export type CelestialBody = 'earth' | 'moon' | 'mars' | 'sun';

export interface BodyConstants {
  readonly muKm3PerS2: number;
  readonly radiusKm: number;
}

export const CELESTIAL_BODIES: Readonly<Record<CelestialBody, BodyConstants>> = {
  earth: { muKm3PerS2: 398600.4418, radiusKm: 6378.137 },
  moon: { muKm3PerS2: 4902.8001, radiusKm: 1737.4 },
  mars: { muKm3PerS2: 42828.3752, radiusKm: 3396.2 },
  sun: { muKm3PerS2: 132712440018, radiusKm: 695700 },
};

export interface CircularOrbitInput {
  readonly body: CelestialBody;
  /** Orbit altitude above equatorial surface radius (km, > 0). */
  readonly altitudeKm: number;
}

export interface CircularOrbitResult {
  readonly orbitalRadiusKm: number;
  readonly circularVelocityKmPerS: number;
  readonly escapeVelocityKmPerS: number;
  readonly orbitalPeriodMin: number;
  readonly maxEclipseFraction: number;
  readonly maxEclipseDurationMin: number;
}

export interface OrbitalTransferInput {
  readonly body: CelestialBody;
  /** Initial circular orbit altitude (km, > 0). */
  readonly initialAltitudeKm: number;
  /** Target circular orbit altitude (km, > 0). */
  readonly targetAltitudeKm: number;
  /** Optional orbital inclination plane change performed at apogee (deg, 0..180, default 0). */
  readonly planeChangeDeg?: number;
  /** Optional intermediate apoapsis altitude for bi-elliptic transfer comparison (km). */
  readonly biEllipticApoapsisAltitudeKm?: number;
  /** Optional propulsion specific impulse I_sp (s) for Tsiolkovsky propellant sizing. */
  readonly specificImpulseSec?: number;
  /** Optional spacecraft dry mass (kg) for wet/propellant mass sizing. */
  readonly dryMassKg?: number;
}

export interface OrbitalTransferResult {
  readonly r1Km: number;
  readonly r2Km: number;
  readonly radiusRatio: number;
  readonly transferSemiMajorAxisKm: number;
  readonly transferEccentricity: number;
  readonly deltaV1KmPerS: number;
  readonly deltaV2KmPerS: number;
  readonly totalHohmannDeltaVKmPerS: number;
  readonly hohmannTransferTimeHours: number;
  readonly biEllipticDeltaVKmPerS: number | null;
  readonly biEllipticBetterThanHohmann: boolean | null;
  readonly propellantMassFraction: number | null;
  readonly propellantMassKg: number | null;
  readonly initialWetMassKg: number | null;
}

export function evaluateCircularOrbit(input: CircularOrbitInput): CircularOrbitResult {
  const body = CELESTIAL_BODIES[input.body];
  if (!body) throw new Error(`Unsupported celestial body: ${String(input.body)}`);
  if (input.altitudeKm <= 0) throw new Error('altitudeKm must be positive');

  const r = body.radiusKm + input.altitudeKm;
  const circularVelocityKmPerS = Math.sqrt(body.muKm3PerS2 / r);
  const escapeVelocityKmPerS = Math.sqrt((2 * body.muKm3PerS2) / r);
  const periodSec = 2 * Math.PI * Math.sqrt((r * r * r) / body.muKm3PerS2);
  const orbitalPeriodMin = periodSec / 60;

  // Cylindrical shadow eclipse half-angle theta_e = arcsin(R_body / r)
  const thetaE = Math.asin(Math.min(1, body.radiusKm / r));
  const maxEclipseFraction = thetaE / Math.PI;
  const maxEclipseDurationMin = maxEclipseFraction * orbitalPeriodMin;

  return {
    orbitalRadiusKm: r,
    circularVelocityKmPerS,
    escapeVelocityKmPerS,
    orbitalPeriodMin,
    maxEclipseFraction,
    maxEclipseDurationMin,
  };
}

export function evaluateOrbitalTransfer(input: OrbitalTransferInput): OrbitalTransferResult {
  const body = CELESTIAL_BODIES[input.body];
  if (!body) throw new Error(`Unsupported celestial body: ${String(input.body)}`);
  if (input.initialAltitudeKm <= 0 || input.targetAltitudeKm <= 0) {
    throw new Error('initialAltitudeKm and targetAltitudeKm must be positive');
  }
  const diDeg = input.planeChangeDeg ?? 0;
  if (diDeg < 0 || diDeg > 180) throw new Error('planeChangeDeg must be in [0, 180]');

  const mu = body.muKm3PerS2;
  const r1 = body.radiusKm + input.initialAltitudeKm;
  const r2 = body.radiusKm + input.targetAltitudeKm;
  const at = 0.5 * (r1 + r2);
  const et = Math.abs(r2 - r1) / (r1 + r2);

  const vc1 = Math.sqrt(mu / r1);
  const vc2 = Math.sqrt(mu / r2);
  const vt1 = Math.sqrt(mu * (2 / r1 - 1 / at));
  const vt2 = Math.sqrt(mu * (2 / r2 - 1 / at));

  // Perform combined plane change at whichever apsis is higher (lower speed -> lower delta-v)
  const diRad = diDeg * DEG2RAD;
  let dv1: number;
  let dv2: number;
  if (r2 >= r1) {
    dv1 = Math.abs(vt1 - vc1);
    dv2 = Math.sqrt(vt2 * vt2 + vc2 * vc2 - 2 * vt2 * vc2 * Math.cos(diRad));
  } else {
    dv1 = Math.sqrt(vt1 * vt1 + vc1 * vc1 - 2 * vt1 * vc1 * Math.cos(diRad));
    dv2 = Math.abs(vc2 - vt2);
  }

  const totalHohmannDeltaVKmPerS = dv1 + dv2;
  const hohmannTransferTimeHours = (Math.PI * Math.sqrt((at * at * at) / mu)) / 3600;

  let biEllipticDeltaVKmPerS: number | null = null;
  let biEllipticBetterThanHohmann: boolean | null = null;
  if (input.biEllipticApoapsisAltitudeKm !== undefined) {
    const rb = body.radiusKm + input.biEllipticApoapsisAltitudeKm;
    if (rb <= Math.max(r1, r2)) {
      throw new Error('biEllipticApoapsisAltitudeKm must exceed both initial and target altitudes');
    }
    const a1 = 0.5 * (r1 + rb);
    const a2 = 0.5 * (rb + r2);
    const v1t1 = Math.sqrt(mu * (2 / r1 - 1 / a1));
    const vbt1 = Math.sqrt(mu * (2 / rb - 1 / a1));
    const vbt2 = Math.sqrt(mu * (2 / rb - 1 / a2));
    const v2t2 = Math.sqrt(mu * (2 / r2 - 1 / a2));

    const bDv1 = Math.abs(v1t1 - vc1);
    // Plane change at high apoapsis r_b is cheapest
    const bDv2 = Math.sqrt(vbt1 * vbt1 + vbt2 * vbt2 - 2 * vbt1 * vbt2 * Math.cos(diRad));
    const bDv3 = Math.abs(vc2 - v2t2);
    biEllipticDeltaVKmPerS = bDv1 + bDv2 + bDv3;
    biEllipticBetterThanHohmann = biEllipticDeltaVKmPerS < totalHohmannDeltaVKmPerS;
  }

  let propellantMassFraction: number | null = null;
  let propellantMassKg: number | null = null;
  let initialWetMassKg: number | null = null;

  if (input.specificImpulseSec !== undefined) {
    if (input.specificImpulseSec <= 0) throw new Error('specificImpulseSec must be positive');
    const veKmPerS = input.specificImpulseSec * G0_KM_S2;
    const massRatio = Math.exp(totalHohmannDeltaVKmPerS / veKmPerS);
    propellantMassFraction = 1 - 1 / massRatio;
    if (input.dryMassKg !== undefined) {
      if (input.dryMassKg <= 0) throw new Error('dryMassKg must be positive');
      initialWetMassKg = input.dryMassKg * massRatio;
      propellantMassKg = initialWetMassKg - input.dryMassKg;
    }
  }

  return {
    r1Km: r1,
    r2Km: r2,
    radiusRatio: r2 / r1,
    transferSemiMajorAxisKm: at,
    transferEccentricity: et,
    deltaV1KmPerS: dv1,
    deltaV2KmPerS: dv2,
    totalHohmannDeltaVKmPerS,
    hohmannTransferTimeHours,
    biEllipticDeltaVKmPerS,
    biEllipticBetterThanHohmann,
    propellantMassFraction,
    propellantMassKg,
    initialWetMassKg,
  };
}
