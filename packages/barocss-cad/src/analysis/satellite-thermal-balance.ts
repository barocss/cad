/**
 * Spacecraft Orbital Radiative Thermal Balance & Radiator Sizing Analyzer.
 *
 * Benchmarks Thermal Desktop / ESATAN-TMS / Gilmore (Spacecraft Thermal Control
 * Handbook) & Wertz SMAD:
 *  - Circular-orbit planetary angular radius, spherical view factor Fe & eclipse fraction
 *  - Hot-case (solar + planetary albedo + Earth IR + peak dissipation) equilibrium temperature
 *  - Cold-case (umbra eclipse + Earth IR + survival dissipation) equilibrium temperature
 *  - Dedicated optical-solar-reflector (OSR) radiator sizing & cold survival heater power
 */

export interface SatelliteThermalInput {
  /** Circular orbit altitude h above planet surface (km, e.g., 550 for LEO, 35786 for GEO). */
  orbitAltitudeKm: number;
  /** Orbit beta angle between orbit plane and solar vector (deg, 0-90, default 0 worst-case eclipse). */
  betaAngleDeg?: number;
  /** Planet mean radius (km, default 6371 Earth). */
  planetRadiusKm?: number;
  /** Total external spacecraft radiating surface area A_total (m^2). */
  totalSurfaceAreaM2: number;
  /** Effective projected area normal to solar vector A_proj (m^2; default A_total / 4 for sphere/cube). */
  projectedSolarAreaM2?: number;
  /** Effective solar absorptance alpha_s of spacecraft exterior (0-1). */
  solarAbsorptance: number;
  /** Effective IR hemispherical emittance epsilon_IR of spacecraft exterior (0-1). */
  irEmittance: number;
  /** Peak internal electronics heat dissipation in hot case Q_int_hot (W). */
  internalPowerHotW: number;
  /** Minimum internal survival dissipation in cold eclipse case Q_int_cold (W). */
  internalPowerColdW: number;
  /** Hot-case solar flux (W/m^2, default 1414 Earth perihelion). */
  solarFluxHotWPerM2?: number;
  /** Planetary albedo factor a (default 0.30 Earth nominal, up to 0.35 hot). */
  planetaryAlbedo?: number;
  /** Planetary outgoing longwave IR flux q_IR (W/m^2, default 237 Earth). */
  planetaryIrFluxWPerM2?: number;
  /** Maximum allowable hot electronics radiator temperature T_max (deg C, default 45). */
  maxAllowableTempC?: number;
  /** Minimum allowable cold survival temperature T_min (deg C, default -10). */
  minAllowableTempC?: number;
  /** Dedicated radiator coating solar absorptance (default 0.12 OSR / white paint). */
  radiatorSolarAbsorptance?: number;
  /** Dedicated radiator coating IR emittance (default 0.85). */
  radiatorIrEmittance?: number;
}

export interface OrbitGeometryThermal {
  /** Planetary horizon half-angle rho_e (deg). */
  planetHalfAngleDeg: number;
  /** Spherical spacecraft-to-planet radiative view factor Fe. */
  planetViewFactor: number;
  /** Orbit fraction spent in planetary umbra eclipse (0-0.5). */
  eclipseFraction: number;
  /** Orbital period (minutes, for Earth standard gravitational parameter). */
  orbitalPeriodMin: number;
  /** Maximum eclipse duration per orbit (minutes). */
  eclipseDurationMin: number;
}

export interface SatelliteThermalResult {
  orbit: OrbitGeometryThermal;
  /** Absorbed direct solar heat in hot case (W). */
  absorbedSolarHotW: number;
  /** Absorbed planetary albedo heat in hot case (W). */
  absorbedAlbedoHotW: number;
  /** Absorbed planetary IR heat (W). */
  absorbedPlanetaryIrW: number;
  /** Steady-state hot-case equilibrium temperature (K). */
  hotEquilibriumTempK: number;
  /** Steady-state hot-case equilibrium temperature (deg C). */
  hotEquilibriumTempC: number;
  /** Steady-state cold-case (eclipse) equilibrium temperature (K). */
  coldEquilibriumTempK: number;
  /** Steady-state cold-case (eclipse) equilibrium temperature (deg C). */
  coldEquilibriumTempC: number;
  /** Required dedicated radiator area to reject internalPowerHotW at maxAllowableTempC (m^2). */
  requiredRadiatorAreaM2: number;
  /** Required survival heater power to keep spacecraft >= minAllowableTempC in eclipse (W). */
  requiredSurvivalHeaterW: number;
  /** True when passive hot & cold equilibrium temperatures stay within [minAllowableTempC, maxAllowableTempC]. */
  passiveThermalMarginsMet: boolean;
}

const STEFAN_BOLTZMANN = 5.670374419e-8; // W / (m^2 * K^4)
const EARTH_MU_KM3_PER_S2 = 398600.4418;

/**
 * Computes circular-orbit planetary angular radius, spherical view factor Fe,
 * orbital period, and cylindrical umbra eclipse fraction.
 */
export function computeOrbitViewAndEclipse(params: {
  orbitAltitudeKm: number;
  betaAngleDeg?: number;
  planetRadiusKm?: number;
}): OrbitGeometryThermal {
  const h = params.orbitAltitudeKm;
  const betaDeg = Math.abs(params.betaAngleDeg ?? 0);
  const rPlanet = params.planetRadiusKm ?? 6371;

  if (h <= 0 || rPlanet <= 0 || betaDeg > 90) {
    throw new Error('orbitAltitudeKm and planetRadiusKm must be positive; betaAngleDeg in [-90, 90].');
  }

  const rOrbit = rPlanet + h;
  const sinRho = rPlanet / rOrbit;
  const rhoRad = Math.asin(sinRho);
  const cosRho = Math.cos(rhoRad);
  const planetHalfAngleDeg = (rhoRad * 180) / Math.PI;

  // Exact analytical view factor from sphere in orbit to planet disk
  const planetViewFactor = 0.5 * (1 - cosRho);

  const betaRad = (betaDeg * Math.PI) / 180;
  let eclipseFraction = 0;
  if (betaRad < rhoRad) {
    const arg = Math.sqrt(h * h + 2 * rPlanet * h) / (rOrbit * Math.cos(betaRad));
    if (arg < 1) {
      eclipseFraction = Math.acos(arg) / Math.PI;
    }
  }

  const orbitalPeriodS =
    2 * Math.PI * Math.sqrt((rOrbit * rOrbit * rOrbit) / EARTH_MU_KM3_PER_S2);
  const orbitalPeriodMin = orbitalPeriodS / 60;
  const eclipseDurationMin = orbitalPeriodMin * eclipseFraction;

  return {
    planetHalfAngleDeg,
    planetViewFactor,
    eclipseFraction,
    orbitalPeriodMin,
    eclipseDurationMin,
  };
}

/**
 * Analyzes spacecraft hot-case and cold-case orbital radiative thermal balance,
 * dedicated radiator sizing, and eclipse survival heater requirements.
 */
export function analyzeSatelliteThermalBalance(
  input: SatelliteThermalInput,
): SatelliteThermalResult {
  const projectedArea =
    input.projectedSolarAreaM2 ?? input.totalSurfaceAreaM2 / 4;
  const solarFluxHot = input.solarFluxHotWPerM2 ?? 1414;
  const albedo = input.planetaryAlbedo ?? 0.3;
  const irFlux = input.planetaryIrFluxWPerM2 ?? 237;
  const maxTempC = input.maxAllowableTempC ?? 45;
  const minTempC = input.minAllowableTempC ?? -10;
  const radAlpha = input.radiatorSolarAbsorptance ?? 0.12;
  const radEps = input.radiatorIrEmittance ?? 0.85;

  if (
    input.totalSurfaceAreaM2 <= 0 ||
    projectedArea <= 0 ||
    input.solarAbsorptance <= 0 ||
    input.solarAbsorptance > 1 ||
    input.irEmittance <= 0 ||
    input.irEmittance > 1 ||
    input.internalPowerHotW < 0 ||
    input.internalPowerColdW < 0 ||
    maxTempC <= minTempC
  ) {
    throw new Error('Invalid spacecraft area, optical properties, dissipation, or temperature bounds.');
  }

  const orbit = computeOrbitViewAndEclipse({
    orbitAltitudeKm: input.orbitAltitudeKm,
    betaAngleDeg: input.betaAngleDeg,
    planetRadiusKm: input.planetRadiusKm,
  });

  // External environmental heat loads in hot sunlit orbit (subsolar point)
  const absorbedSolarHotW =
    input.solarAbsorptance * projectedArea * solarFluxHot;
  const absorbedAlbedoHotW =
    input.solarAbsorptance *
    input.totalSurfaceAreaM2 *
    orbit.planetViewFactor *
    albedo *
    solarFluxHot;
  const absorbedPlanetaryIrW =
    input.irEmittance *
    input.totalSurfaceAreaM2 *
    orbit.planetViewFactor *
    irFlux;

  const qTotalHotW =
    absorbedSolarHotW +
    absorbedAlbedoHotW +
    absorbedPlanetaryIrW +
    input.internalPowerHotW;
  const qTotalColdW = absorbedPlanetaryIrW + input.internalPowerColdW;

  const radConductance = STEFAN_BOLTZMANN * input.irEmittance * input.totalSurfaceAreaM2;
  const hotEquilibriumTempK = Math.pow(qTotalHotW / radConductance, 0.25);
  const coldEquilibriumTempK = Math.pow(qTotalColdW / radConductance, 0.25);
  const hotEquilibriumTempC = hotEquilibriumTempK - 273.15;
  const coldEquilibriumTempC = coldEquilibriumTempK - 273.15;

  // Dedicated radiator area sizing (assuming deep-space facing + planetary IR/albedo exposure Fe)
  const tMaxK = maxTempC + 273.15;
  const tMinK = minTempC + 273.15;
  const radNetFluxWPerM2 =
    STEFAN_BOLTZMANN * radEps * Math.pow(tMaxK, 4) -
    radEps * orbit.planetViewFactor * irFlux -
    radAlpha * orbit.planetViewFactor * albedo * solarFluxHot;
  const requiredRadiatorAreaM2 =
    radNetFluxWPerM2 > 1 ? input.internalPowerHotW / radNetFluxWPerM2 : Infinity;

  // Survival heater power needed in cold eclipse to maintain T_min
  const qRadiatedAtTMinW = radConductance * Math.pow(tMinK, 4);
  const requiredSurvivalHeaterW = Math.max(0, qRadiatedAtTMinW - qTotalColdW);

  const passiveThermalMarginsMet =
    hotEquilibriumTempC <= maxTempC && coldEquilibriumTempC >= minTempC;

  return {
    orbit,
    absorbedSolarHotW,
    absorbedAlbedoHotW,
    absorbedPlanetaryIrW,
    hotEquilibriumTempK,
    hotEquilibriumTempC,
    coldEquilibriumTempK,
    coldEquilibriumTempC,
    requiredRadiatorAreaM2,
    requiredSurvivalHeaterW,
    passiveThermalMarginsMet,
  };
}
