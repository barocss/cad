/**
 * Spacecraft Atmospheric Entry Aerothermal Heating & Ballistic Trajectory Solver
 *
 * Benchmarks NASA CBAERO, OTIS & POST2 atmospheric entry pre-design tools:
 * - Sutton-Graves (1971) stagnation-point convective heat flux (Earth, Mars, Venus, Titan)
 * - Stefan-Boltzmann radiative equilibrium TPS nose-cap wall temperature
 * - Allen-Eggers (1958) analytical ballistic entry peak deceleration, peak heating altitude,
 *   peak stagnation heat flux, and closed-form integrated stagnation convective heat load
 */

export type EntryPlanet = 'earth' | 'mars' | 'venus' | 'titan';

export interface EntryAtmospherePreset {
  /** Sutton-Graves constant k (kg^0.5 / m) for q_dot = k * sqrt(rho / Rn) * V^3 in W/m^2 */
  suttonGravesK: number;
  /** Reference sea-level / datum atmospheric density rho_0 (kg/m^3) */
  surfaceDensityKgPerM3: number;
  /** Exponential density scale height H (m) */
  scaleHeightM: number;
  /** Surface gravitational acceleration g (m/s^2) */
  gravityMPerS2: number;
}

export const ENTRY_ATMOSPHERE_PRESETS: Record<EntryPlanet, EntryAtmospherePreset> = {
  earth: {
    suttonGravesK: 1.7415e-4,
    surfaceDensityKgPerM3: 1.225,
    scaleHeightM: 7200,
    gravityMPerS2: 9.80665,
  },
  mars: {
    suttonGravesK: 1.9027e-4,
    surfaceDensityKgPerM3: 0.02,
    scaleHeightM: 11100,
    gravityMPerS2: 3.72076,
  },
  venus: {
    suttonGravesK: 1.896e-4,
    surfaceDensityKgPerM3: 65.0,
    scaleHeightM: 15900,
    gravityMPerS2: 8.87,
  },
  titan: {
    suttonGravesK: 1.7407e-4,
    surfaceDensityKgPerM3: 5.3,
    scaleHeightM: 21000,
    gravityMPerS2: 1.352,
  },
};

export interface ReentryAerothermalInput {
  planet: EntryPlanet;
  /** Atmospheric entry interface velocity V_e (m/s) */
  entryVelocityMPerS: number;
  /** Entry flight-path angle magnitude |gamma| below local horizontal (degrees, 0 < deg <= 90) */
  entryFlightPathAngleDeg: number;
  /** Vehicle ballistic coefficient beta = m / (Cd * A) (kg/m^2) */
  ballisticCoefficientKgPerM2: number;
  /** Effective spherical stagnation nose radius R_n (m) */
  noseRadiusM: number;
  /** Thermal Protection System (TPS) surface emissivity epsilon (0 < eps <= 1, default 0.85) */
  surfaceEmissivity?: number;
  /** Optional TPS maximum allowable wall temperature (K, default 2200 K for carbon-phenolic/RCC) */
  maxAllowableWallTempK?: number;
  /** Optional maximum allowable crew/structural deceleration (Earth g, default 10 g) */
  maxAllowableEarthG?: number;
}

export interface ReentryAerothermalResult {
  planet: EntryPlanet;
  /** Sutton-Graves constant k used (kg^0.5 / m) */
  suttonGravesK: number;
  /** Altitude of peak convective stagnation heating h_heat (km) */
  peakHeatingAltitudeKm: number;
  /** Atmospheric density at peak heating rho_heat (kg/m^3) */
  peakHeatingDensityKgPerM3: number;
  /** Vehicle velocity at peak heating V_heat = V_e * exp(-1/6) (m/s) */
  peakHeatingVelocityMPerS: number;
  /** Peak Sutton-Graves stagnation convective heat flux q_max (W/cm^2) */
  peakStagnationHeatFluxWPerCm2: number;
  /** Peak Sutton-Graves stagnation convective heat flux q_max (MW/m^2) */
  peakStagnationHeatFluxMwPerM2: number;
  /** Radiative-equilibrium TPS stagnation wall temperature T_w (K) */
  radiativeEquilibriumTempK: number;
  /** Closed-form Allen-Eggers integrated stagnation heat load Q_total (MJ/m^2) */
  integratedHeatLoadMjPerM2: number;
  /** Altitude of peak ballistic deceleration h_decel (km) */
  peakDecelAltitudeKm: number;
  /** Vehicle velocity at peak deceleration V_decel = V_e * exp(-1/2) (m/s) */
  peakDecelVelocityMPerS: number;
  /** Peak ballistic deceleration a_max (m/s^2) */
  peakDecelerationMPerS2: number;
  /** Peak ballistic deceleration normalized to standard Earth gravity (Earth g) */
  peakDecelerationEarthG: number;
  /** Dynamic pressure at peak deceleration q_bar (kPa) */
  peakDynamicPressureKpa: number;
  /** True if TPS wall temperature stays within allowable limit */
  withinThermalLimit: boolean;
  /** True if peak deceleration stays within allowable Earth-g limit */
  withinDecelLimit: boolean;
}

const STEFAN_BOLTZMANN_W_PER_M2_K4 = 5.670374419e-8;
const EARTH_G_M_PER_S2 = 9.80665;

/**
 * Evaluates Sutton-Graves (1971) stagnation-point convective heat flux in W/m^2
 * for a given planetary atmosphere, local density, nose radius, and flight velocity.
 */
export function computeSuttonGravesHeatFluxWPerM2(
  planet: EntryPlanet,
  densityKgPerM3: number,
  noseRadiusM: number,
  velocityMPerS: number
): number {
  if (densityKgPerM3 < 0 || noseRadiusM <= 0 || velocityMPerS < 0) {
    throw new Error('Density and velocity must be >= 0, and nose radius must be > 0');
  }
  const { suttonGravesK } = ENTRY_ATMOSPHERE_PRESETS[planet];
  return (
    suttonGravesK *
    Math.sqrt(densityKgPerM3 / noseRadiusM) *
    velocityMPerS *
    velocityMPerS *
    velocityMPerS
  );
}

/**
 * Computes analytical Allen-Eggers ballistic entry trajectory extrema and
 * Sutton-Graves stagnation-point convective heating and radiative wall temperature.
 */
export function analyzeReentryAerothermal(
  input: ReentryAerothermalInput
): ReentryAerothermalResult {
  const {
    planet,
    entryVelocityMPerS: Ve,
    entryFlightPathAngleDeg,
    ballisticCoefficientKgPerM2: beta,
    noseRadiusM: Rn,
    surfaceEmissivity = 0.85,
    maxAllowableWallTempK = 2200,
    maxAllowableEarthG = 10,
  } = input;

  if (Ve <= 0 || beta <= 0 || Rn <= 0) {
    throw new Error('Entry velocity, ballistic coefficient, and nose radius must be strictly positive');
  }
  if (entryFlightPathAngleDeg <= 0 || entryFlightPathAngleDeg > 90) {
    throw new Error('Entry flight-path angle magnitude must lie in (0, 90] degrees');
  }
  if (surfaceEmissivity <= 0 || surfaceEmissivity > 1) {
    throw new Error('TPS surface emissivity must lie in (0, 1]');
  }

  const atm = ENTRY_ATMOSPHERE_PRESETS[planet];
  const sinGamma = Math.sin((entryFlightPathAngleDeg * Math.PI) / 180);

  // Peak deceleration point: rho_dec = beta * sin(|gamma|) / H, V = Ve * exp(-1/2)
  const rhoDecel = (beta * sinGamma) / atm.scaleHeightM;
  const peakDecelAltitudeKm = (atm.scaleHeightM * Math.log(atm.surfaceDensityKgPerM3 / rhoDecel)) / 1000;
  const peakDecelVelocityMPerS = Ve * Math.exp(-0.5);
  const peakDecelerationMPerS2 = (Ve * Ve * sinGamma) / (2 * Math.E * atm.scaleHeightM);
  const peakDecelerationEarthG = peakDecelerationMPerS2 / EARTH_G_M_PER_S2;
  const peakDynamicPressureKpa = (0.5 * rhoDecel * peakDecelVelocityMPerS * peakDecelVelocityMPerS) / 1000;

  // Peak convective heating point: rho_heat = beta * sin(|gamma|) / (3 * H), V = Ve * exp(-1/6)
  const rhoHeat = rhoDecel / 3;
  const peakHeatingAltitudeKm = (atm.scaleHeightM * Math.log(atm.surfaceDensityKgPerM3 / rhoHeat)) / 1000;
  const peakHeatingVelocityMPerS = Ve * Math.exp(-1 / 6);
  const qMaxWPerM2 = computeSuttonGravesHeatFluxWPerM2(
    planet,
    rhoHeat,
    Rn,
    peakHeatingVelocityMPerS
  );
  const peakStagnationHeatFluxWPerCm2 = qMaxWPerM2 / 1e4;
  const peakStagnationHeatFluxMwPerM2 = qMaxWPerM2 / 1e6;

  // Radiative equilibrium wall temperature: q_max = eps * sigma * T_w^4
  const radiativeEquilibriumTempK = Math.pow(
    qMaxWPerM2 / (surfaceEmissivity * STEFAN_BOLTZMANN_W_PER_M2_K4),
    0.25
  );

  // Closed-form Allen-Eggers integrated stagnation heat load (J/m^2 -> MJ/m^2)
  const qTotalJPerM2 =
    atm.suttonGravesK *
    Ve *
    Ve *
    Math.sqrt((Math.PI * beta * atm.scaleHeightM) / (Rn * sinGamma));
  const integratedHeatLoadMjPerM2 = qTotalJPerM2 / 1e6;

  return {
    planet,
    suttonGravesK: atm.suttonGravesK,
    peakHeatingAltitudeKm,
    peakHeatingDensityKgPerM3: rhoHeat,
    peakHeatingVelocityMPerS,
    peakStagnationHeatFluxWPerCm2,
    peakStagnationHeatFluxMwPerM2,
    radiativeEquilibriumTempK,
    integratedHeatLoadMjPerM2,
    peakDecelAltitudeKm,
    peakDecelVelocityMPerS,
    peakDecelerationMPerS2,
    peakDecelerationEarthG,
    peakDynamicPressureKpa,
    withinThermalLimit: radiativeEquilibriumTempK <= maxAllowableWallTempK,
    withinDecelLimit: peakDecelerationEarthG <= maxAllowableEarthG,
  };
}
