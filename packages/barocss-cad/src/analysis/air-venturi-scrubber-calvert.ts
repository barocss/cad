/**
 * Venturi Wet Particulate Scrubber Solver (Calvert Impaction & Nukiyama-Tanasawa)
 *
 * Benchmarks EPA Air Pollution Control Cost Manual & Cooper-Alley Air Pollution Control:
 * - Venturi throat sizing, Nukiyama-Tanasawa (1939) Sauter mean droplet diameter d_32
 * - Calvert momentum-exchange pressure drop Delta_P & induced-draft fan electrical power
 * - Inertial impaction parameter K_p, Calvert fractional collection curve eta(d_p) & cut size d_50
 */

export interface VenturiScrubberInput {
  /** Actual flue gas volumetric flow rate Q_g (m^3/s) */
  gasVolumetricFlowM3PerS: number;
  /** Venturi throat gas velocity v_t (m/s, typical 45..130 m/s) */
  throatGasVelocityMPerS: number;
  /** Scrubbing liquid-to-gas ratio L/G (L / m^3, typical 0.5..2.5) */
  liquidToGasRatioLPerM3: number;
  /** Gas density rho_g (kg/m^3, default 1.0) */
  gasDensityKgPerM3?: number;
  /** Gas dynamic viscosity mu_g (Pa*s, default 2.1e-5) */
  gasViscosityPaS?: number;
  /** Scrubbing liquid density rho_L (kg/m^3, default 1000) */
  liquidDensityKgPerM3?: number;
  /** Scrubbing liquid surface tension sigma_L (N/m, default 0.072) */
  liquidSurfaceTensionNPerM?: number;
  /** Scrubbing liquid dynamic viscosity mu_L (Pa*s, default 1.0e-3) */
  liquidViscosityPaS?: number;
  /** Solid particulate density rho_p (kg/m^3, default 2500) */
  particleDensityKgPerM3?: number;
  /** Calvert empirical wettability factor f (0.25 hydrophobic .. 0.50 hydrophilic; default 0.40) */
  calvertEmpiricalF?: number;
  /** Induced-draft fan total efficiency eta_fan (default 0.70) */
  fanEfficiency?: number;
  /** Particle aerodynamic/physical diameters (microns) for fractional efficiency evaluation */
  particleSizesMicrons?: number[];
}

export interface VenturiFractionalPoint {
  diameterMicrons: number;
  impactionParameterKp: number;
  penetration: number;
  collectionEfficiency: number;
}

export interface VenturiScrubberResult {
  /** Venturi throat cross-sectional area A_t (m^2) & equivalent circular diameter D_t (m) */
  throatAreaM2: number;
  throatDiameterM: number;
  /** Scrubbing liquid volumetric injection rate Q_L (m^3/hr) */
  liquidFlowRateM3PerHr: number;
  /** Nukiyama-Tanasawa Sauter mean droplet diameter d_32 (microns) */
  sauterDropletDiameterMicrons: number;
  /** Calvert momentum-exchange pressure drop Delta_P (kPa & in. w.g.) */
  pressureDropKpa: number;
  pressureDropInchesWg: number;
  /** Required induced-draft blower shaft electrical power (kW) */
  fanPowerKw: number;
  /** Aerodynamic cut diameter d_50 where collection efficiency equals 50% (microns) */
  cutDiameterD50Microns: number;
  /** Fractional collection efficiency curve across particle sizes */
  fractionalEfficiencyCurve: VenturiFractionalPoint[];
}

const DEFAULT_PARTICLE_SIZES_MICRONS = [0.5, 1.0, 2.5, 5.0, 10.0];

/**
 * Evaluates Nukiyama-Tanasawa (1939) Sauter mean droplet diameter d_32 (microns)
 * for pneumatic liquid atomization inside a Venturi throat.
 */
export function computeNukiyamaTanasawaDropletMicrons(
  throatVelocityMPerS: number,
  liquidToGasRatioLPerM3: number,
  liquidSurfaceTensionNPerM = 0.072,
  liquidDensityKgPerM3 = 1000,
  liquidViscosityPaS = 1e-3
): number {
  if (
    throatVelocityMPerS <= 0 ||
    liquidToGasRatioLPerM3 <= 0 ||
    liquidSurfaceTensionNPerM <= 0 ||
    liquidDensityKgPerM3 <= 0 ||
    liquidViscosityPaS <= 0
  ) {
    throw new Error('Velocity, L/G, surface tension, density, and viscosity must be positive');
  }
  // Convert SI to original Nukiyama-Tanasawa CGS constants (dyn/cm, g/cm^3, poise)
  const sigmaDynCm = liquidSurfaceTensionNPerM * 1000;
  const rhoGCm3 = liquidDensityKgPerM3 / 1000;
  const muPoise = liquidViscosityPaS * 10;
  const term1 = (585 / throatVelocityMPerS) * Math.sqrt(sigmaDynCm / rhoGCm3);
  const term2 =
    597 *
    Math.pow(muPoise / Math.sqrt(sigmaDynCm * rhoGCm3), 0.45) *
    Math.pow(liquidToGasRatioLPerM3, 1.5);
  return term1 + term2;
}

/**
 * Sizes a Venturi wet particulate scrubber using Nukiyama-Tanasawa atomization,
 * Calvert pressure drop, and Calvert inertial-impaction fractional collection efficiency.
 */
export function analyzeVenturiScrubberCalvert(
  input: VenturiScrubberInput
): VenturiScrubberResult {
  const {
    gasVolumetricFlowM3PerS: qg,
    throatGasVelocityMPerS: vt,
    liquidToGasRatioLPerM3: lg,
    gasViscosityPaS: muG = 2.1e-5,
    liquidDensityKgPerM3: rhoL = 1000,
    liquidSurfaceTensionNPerM: sigmaL = 0.072,
    liquidViscosityPaS: muL = 1e-3,
    particleDensityKgPerM3: rhoP = 2500,
    calvertEmpiricalF: fCal = 0.4,
    fanEfficiency = 0.7,
    particleSizesMicrons = DEFAULT_PARTICLE_SIZES_MICRONS,
  } = input;

  if (qg <= 0 || vt <= 0 || lg <= 0 || muG <= 0 || rhoL <= 0 || rhoP <= 0 || fCal <= 0 || fanEfficiency <= 0 || fanEfficiency > 1) {
    throw new Error('Gas flow, throat velocity, L/G, fluid properties, f, and fan efficiency must be valid');
  }

  const throatAreaM2 = qg / vt;
  const throatDiameterM = Math.sqrt((4 * throatAreaM2) / Math.PI);
  const qlOverQg = lg * 1e-3;
  const liquidFlowRateM3PerHr = qg * qlOverQg * 3600;

  const sauterDropletDiameterMicrons = computeNukiyamaTanasawaDropletMicrons(
    vt,
    lg,
    sigmaL,
    rhoL,
    muL
  );
  const d32M = sauterDropletDiameterMicrons * 1e-6;

  // Calvert momentum-exchange pressure drop (Pa -> kPa & inches water gauge)
  const pressureDropPa = rhoL * vt * vt * qlOverQg;
  const pressureDropKpa = pressureDropPa / 1000;
  const pressureDropInchesWg = pressureDropPa / 248.84;
  const fanPowerKw = (qg * pressureDropPa) / (fanEfficiency * 1000);

  const calvertPrefactor = (qlOverQg * vt * rhoL * d32M) / (55 * muG);

  const evalParticle = (dpMicrons: number): VenturiFractionalPoint => {
    const dpM = dpMicrons * 1e-6;
    const cunningham = 1 + 0.165 / Math.max(0.05, dpMicrons);
    const kp = (cunningham * rhoP * dpM * dpM * vt) / (9 * muG * d32M);
    const x = kp * fCal;
    const g = -0.7 - x + 1.4 * Math.log((x + 0.7) / 0.7) + 0.49 / (0.7 + x);
    // g(x) < 0 for all x > 0 -> exp(prefactor * g / kp) in (0, 1)
    const penetration = Math.exp(calvertPrefactor * (g / kp));
    const collectionEfficiency = Math.max(0, Math.min(1, 1 - penetration));
    return {
      diameterMicrons: dpMicrons,
      impactionParameterKp: kp,
      penetration,
      collectionEfficiency,
    };
  };

  const fractionalEfficiencyCurve = particleSizesMicrons.map((d) => evalParticle(d));

  // Bisection for cut diameter d_50 (eta = 0.50)
  let lo = 0.02;
  let hi = 50.0;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (evalParticle(mid).collectionEfficiency < 0.5) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const cutDiameterD50Microns = 0.5 * (lo + hi);

  return {
    throatAreaM2,
    throatDiameterM,
    liquidFlowRateM3PerHr,
    sauterDropletDiameterMicrons,
    pressureDropKpa,
    pressureDropInchesWg,
    fanPowerKw,
    cutDiameterD50Microns,
    fractionalEfficiencyCurve,
  };
}
