import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

/**
 * Wave 29 Item 1 (#2431): Heat Pipe Transport Limits & Thermal Network Solver.
 *
 * Implements Chi (1976) / Faghri (1995) / Peterson (1994) heat-pipe design equations:
 *   - Temperature-interpolated working fluid properties (water, ammonia, methanol, acetone)
 *   - Sintered-powder & wrapped-screen wick permeability, pore radius & effective conductivity
 *   - Five fundamental heat-transport limits:
 *       1. Capillary limit (with gravity tilt angle psi)
 *       2. Sonic limit (Busse 1973)
 *       3. Entrainment limit (Weber number criterion)
 *       4. Viscous limit (Busse 1973)
 *       5. Boiling limit (evaporator radial heat flux / nucleation)
 *   - 1D radial evaporator-to-condenser thermal resistance network & temperature drop
 */

export type HeatPipeFluid = 'water' | 'ammonia' | 'methanol' | 'acetone';
export type HeatPipeWickType = 'sintered-powder' | 'wrapped-screen';
export type HeatPipeLimitName = 'capillary' | 'sonic' | 'entrainment' | 'viscous' | 'boiling';

export interface HeatPipeFluidProperties {
  readonly fluid: HeatPipeFluid;
  readonly temperatureC: number;
  readonly temperatureK: number;
  readonly vaporPressurePa: number;
  readonly latentHeatJPerKg: number;
  readonly liquidDensityKgM3: number;
  readonly vaporDensityKgM3: number;
  readonly liquidViscosityPaS: number;
  readonly vaporViscosityPaS: number;
  readonly surfaceTensionNPerM: number;
  readonly liquidConductivityWPerMK: number;
  readonly vaporGamma: number;
  readonly vaporGasConstantJPerKgK: number;
  readonly liquidMeritNumberWPerM2: number;
}

export interface HeatPipeInput {
  readonly fluid: HeatPipeFluid;
  readonly operatingTempC: number;
  /** Applied thermal load (W). */
  readonly appliedHeatLoadW: number;
  /** Outer pipe diameter (mm). */
  readonly outerDiameterMM: number;
  /** Pipe wall thickness (mm). */
  readonly wallThicknessMM: number;
  /** Pipe wall thermal conductivity (W/(m·K), e.g. copper = 390, Al 6061 = 167). */
  readonly wallConductivityWPerMK: number;
  /** Evaporator length (mm). */
  readonly evaporatorLengthMM: number;
  /** Adiabatic section length (mm). */
  readonly adiabaticLengthMM: number;
  /** Condenser length (mm). */
  readonly condenserLengthMM: number;
  /** Wick thickness (mm). */
  readonly wickThicknessMM: number;
  readonly wickType: HeatPipeWickType;
  /** Wick porosity (0 < eps < 1). */
  readonly wickPorosity: number;
  /** Powder particle diameter or screen wire diameter (mm). */
  readonly wickParticleOrWireDiameterMM: number;
  /** Solid wick material thermal conductivity (W/(m·K), e.g. copper = 390, SS304 = 16). */
  readonly wickSolidConductivityWPerMK: number;
  /** Optional explicit effective capillary pore radius (mm). */
  readonly capillaryPoreRadiusMM?: number;
  /** Optional explicit wick permeability (m^2). */
  readonly permeabilityM2?: number;
  /** Wetting contact angle (deg, default 0). */
  readonly contactAngleDeg?: number;
  /**
   * Tilt angle from horizontal (deg, default 0).
   * Positive = evaporator above condenser (against gravity); negative = gravity-assisted.
   */
  readonly tiltAngleDeg?: number;
  /** Nucleation cavity radius for boiling limit (m, default 2.54e-7 m). */
  readonly nucleationRadiusM?: number;
}

export interface HeatPipeAnalysisResult {
  readonly fluidProperties: HeatPipeFluidProperties;
  readonly effectiveLengthMM: number;
  readonly totalLengthMM: number;
  readonly vaporCoreRadiusMM: number;
  readonly capillaryPoreRadiusMM: number;
  readonly permeabilityM2: number;
  readonly effectiveWickConductivityWPerMK: number;
  readonly maxCapillaryPressurePa: number;
  readonly gravityPressureDropPa: number;
  readonly capillaryLimitW: number;
  readonly sonicLimitW: number;
  readonly entrainmentLimitW: number;
  readonly viscousLimitW: number;
  readonly boilingLimitW: number;
  readonly maxHeatTransportW: number;
  readonly governingLimit: HeatPipeLimitName;
  readonly safetyFactor: number;
  readonly withinTransportLimits: boolean;
  readonly thermalResistanceKPerW: number;
  readonly effectiveAxialConductivityWPerMK: number;
  readonly temperatureDropC: number;
}

interface FluidRow {
  readonly tempC: number;
  readonly pvPa: number;
  readonly hfg: number;
  readonly rhoL: number;
  readonly rhoV: number;
  readonly muL: number;
  readonly muV: number;
  readonly sigma: number;
  readonly kL: number;
}

interface FluidTable {
  readonly gammaV: number;
  readonly rV: number;
  readonly rows: readonly FluidRow[];
}

const FLUID_TABLES: Readonly<Record<HeatPipeFluid, FluidTable>> = {
  water: {
    gammaV: 1.33,
    rV: 461.5,
    rows: [
      { tempC: 20, pvPa: 2339, hfg: 2454e3, rhoL: 998.2, rhoV: 0.0173, muL: 1.002e-3, muV: 9.73e-6, sigma: 0.0728, kL: 0.598 },
      { tempC: 40, pvPa: 7384, hfg: 2407e3, rhoL: 992.2, rhoV: 0.0512, muL: 6.53e-4, muV: 1.03e-5, sigma: 0.0696, kL: 0.631 },
      { tempC: 60, pvPa: 19940, hfg: 2358e3, rhoL: 983.2, rhoV: 0.1303, muL: 4.67e-4, muV: 1.09e-5, sigma: 0.0662, kL: 0.654 },
      { tempC: 80, pvPa: 47390, hfg: 2309e3, rhoL: 971.8, rhoV: 0.2935, muL: 3.55e-4, muV: 1.16e-5, sigma: 0.0626, kL: 0.670 },
      { tempC: 100, pvPa: 101325, hfg: 2257e3, rhoL: 958.4, rhoV: 0.5977, muL: 2.82e-4, muV: 1.23e-5, sigma: 0.0589, kL: 0.679 },
      { tempC: 120, pvPa: 198540, hfg: 2203e3, rhoL: 943.1, rhoV: 1.121, muL: 2.32e-4, muV: 1.30e-5, sigma: 0.0550, kL: 0.683 },
      { tempC: 150, pvPa: 475970, hfg: 2114e3, rhoL: 917.0, rhoV: 2.547, muL: 1.83e-4, muV: 1.40e-5, sigma: 0.0487, kL: 0.682 },
    ],
  },
  ammonia: {
    gammaV: 1.31,
    rV: 488.2,
    rows: [
      { tempC: -40, pvPa: 71700, hfg: 1389e3, rhoL: 690.2, rhoV: 0.643, muL: 2.85e-4, muV: 7.9e-6, sigma: 0.0356, kL: 0.625 },
      { tempC: -20, pvPa: 190200, hfg: 1329e3, rhoL: 665.1, rhoV: 1.602, muL: 2.15e-4, muV: 8.6e-6, sigma: 0.0306, kL: 0.585 },
      { tempC: 0, pvPa: 429400, hfg: 1262e3, rhoL: 638.6, rhoV: 3.458, muL: 1.71e-4, muV: 9.3e-6, sigma: 0.0261, kL: 0.540 },
      { tempC: 20, pvPa: 857500, hfg: 1187e3, rhoL: 610.3, rhoV: 6.694, muL: 1.39e-4, muV: 1.00e-5, sigma: 0.0214, kL: 0.494 },
      { tempC: 40, pvPa: 1555000, hfg: 1101e3, rhoL: 579.5, rhoV: 12.01, muL: 1.15e-4, muV: 1.08e-5, sigma: 0.0169, kL: 0.447 },
      { tempC: 60, pvPa: 2614000, hfg: 1001e3, rhoL: 545.2, rhoV: 20.51, muL: 9.60e-5, muV: 1.17e-5, sigma: 0.0124, kL: 0.398 },
    ],
  },
  methanol: {
    gammaV: 1.24,
    rV: 259.5,
    rows: [
      { tempC: 10, pvPa: 7400, hfg: 1192e3, rhoL: 800.5, rhoV: 0.101, muL: 6.86e-4, muV: 9.3e-6, sigma: 0.0235, kL: 0.205 },
      { tempC: 30, pvPa: 21800, hfg: 1164e3, rhoL: 781.8, rhoV: 0.281, muL: 5.10e-4, muV: 1.00e-5, sigma: 0.0218, kL: 0.200 },
      { tempC: 50, pvPa: 55600, hfg: 1130e3, rhoL: 762.8, rhoV: 0.684, muL: 3.92e-4, muV: 1.07e-5, sigma: 0.0201, kL: 0.195 },
      { tempC: 70, pvPa: 125500, hfg: 1089e3, rhoL: 742.5, rhoV: 1.488, muL: 3.09e-4, muV: 1.14e-5, sigma: 0.0183, kL: 0.190 },
      { tempC: 90, pvPa: 255000, hfg: 1042e3, rhoL: 720.8, rhoV: 2.950, muL: 2.48e-4, muV: 1.22e-5, sigma: 0.0165, kL: 0.184 },
      { tempC: 110, pvPa: 478000, hfg: 985e3, rhoL: 696.9, rhoV: 5.420, muL: 2.02e-4, muV: 1.30e-5, sigma: 0.0146, kL: 0.178 },
    ],
  },
  acetone: {
    gammaV: 1.15,
    rV: 143.1,
    rows: [
      { tempC: 0, pvPa: 9300, hfg: 564e3, rhoL: 812.0, rhoV: 0.242, muL: 3.95e-4, muV: 7.1e-6, sigma: 0.0262, kL: 0.171 },
      { tempC: 20, pvPa: 24700, hfg: 547e3, rhoL: 790.0, rhoV: 0.605, muL: 3.22e-4, muV: 7.6e-6, sigma: 0.0237, kL: 0.161 },
      { tempC: 40, pvPa: 56600, hfg: 529e3, rhoL: 767.0, rhoV: 1.318, muL: 2.69e-4, muV: 8.2e-6, sigma: 0.0212, kL: 0.153 },
      { tempC: 60, pvPa: 115400, hfg: 509e3, rhoL: 743.0, rhoV: 2.570, muL: 2.26e-4, muV: 8.8e-6, sigma: 0.0186, kL: 0.145 },
      { tempC: 80, pvPa: 215000, hfg: 487e3, rhoL: 718.0, rhoV: 4.650, muL: 1.92e-4, muV: 9.4e-6, sigma: 0.0161, kL: 0.138 },
      { tempC: 100, pvPa: 372000, hfg: 462e3, rhoL: 691.0, rhoV: 7.920, muL: 1.65e-4, muV: 1.00e-5, sigma: 0.0136, kL: 0.130 },
    ],
  },
};

const G0 = 9.80665;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function logLerp(a: number, b: number, t: number): number {
  return Math.exp(lerp(Math.log(a), Math.log(b), t));
}

export function getHeatPipeFluidProperties(
  fluid: HeatPipeFluid,
  temperatureC: number,
): HeatPipeFluidProperties {
  const table = assertOwnKey(FLUID_TABLES, fluid, 'heat pipe fluid');
  const rows = table.rows;
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  if (!Number.isFinite(temperatureC) || temperatureC < first.tempC || temperatureC > last.tempC) {
    throw new Error(
      `Operating temperature ${temperatureC} C is out of tabulated range [${first.tempC}, ${last.tempC}] C for ${fluid}`,
    );
  }

  let lo = first;
  let hi = last;
  for (let i = 0; i < rows.length - 1; i++) {
    const r0 = rows[i]!;
    const r1 = rows[i + 1]!;
    if (temperatureC >= r0.tempC && temperatureC <= r1.tempC) {
      lo = r0;
      hi = r1;
      break;
    }
  }
  const t = hi.tempC === lo.tempC ? 0 : (temperatureC - lo.tempC) / (hi.tempC - lo.tempC);

  const vaporPressurePa = logLerp(lo.pvPa, hi.pvPa, t);
  const latentHeatJPerKg = lerp(lo.hfg, hi.hfg, t);
  const liquidDensityKgM3 = lerp(lo.rhoL, hi.rhoL, t);
  const vaporDensityKgM3 = logLerp(lo.rhoV, hi.rhoV, t);
  const liquidViscosityPaS = logLerp(lo.muL, hi.muL, t);
  const vaporViscosityPaS = lerp(lo.muV, hi.muV, t);
  const surfaceTensionNPerM = lerp(lo.sigma, hi.sigma, t);
  const liquidConductivityWPerMK = lerp(lo.kL, hi.kL, t);
  const liquidMeritNumberWPerM2 =
    (liquidDensityKgM3 * surfaceTensionNPerM * latentHeatJPerKg) / liquidViscosityPaS;

  return {
    fluid,
    temperatureC,
    temperatureK: temperatureC + 273.15,
    vaporPressurePa,
    latentHeatJPerKg,
    liquidDensityKgM3,
    vaporDensityKgM3,
    liquidViscosityPaS,
    vaporViscosityPaS,
    surfaceTensionNPerM,
    liquidConductivityWPerMK,
    vaporGamma: table.gammaV,
    vaporGasConstantJPerKgK: table.rV,
    liquidMeritNumberWPerM2,
  };
}

export function evaluateHeatPipeThermal(input: HeatPipeInput): HeatPipeAnalysisResult {
  assertAllFiniteFields(input, 'evaluateHeatPipeThermal');
  if (input.appliedHeatLoadW < 0) throw new Error('appliedHeatLoadW must be >= 0');
  if (input.outerDiameterMM <= 0 || input.wallThicknessMM <= 0 || input.wickThicknessMM <= 0) {
    throw new Error('outerDiameterMM, wallThicknessMM, and wickThicknessMM must be positive');
  }
  if (input.evaporatorLengthMM <= 0 || input.condenserLengthMM <= 0 || input.adiabaticLengthMM < 0) {
    throw new Error('evaporatorLengthMM and condenserLengthMM must be > 0, adiabaticLengthMM >= 0');
  }
  if (input.wickPorosity <= 0 || input.wickPorosity >= 1) {
    throw new Error('wickPorosity must be strictly between 0 and 1');
  }
  if (input.wickParticleOrWireDiameterMM <= 0) {
    throw new Error('wickParticleOrWireDiameterMM must be positive');
  }
  if (input.wallConductivityWPerMK <= 0 || input.wickSolidConductivityWPerMK <= 0) {
    throw new Error('wall and wick solid thermal conductivities must be positive');
  }

  const ro = (input.outerDiameterMM * 1e-3) / 2;
  const ri = ro - input.wallThicknessMM * 1e-3;
  const rv = ri - input.wickThicknessMM * 1e-3;
  if (ri <= 0 || rv <= 0) {
    throw new Error('Invalid pipe radial dimensions: vapor core radius must be > 0');
  }

  const fluidProps = getHeatPipeFluidProperties(input.fluid, input.operatingTempC);
  const Le = input.evaporatorLengthMM * 1e-3;
  const La = input.adiabaticLengthMM * 1e-3;
  const Lc = input.condenserLengthMM * 1e-3;
  const Ltotal = Le + La + Lc;
  const Leff = 0.5 * Le + La + 0.5 * Lc;

  const eps = input.wickPorosity;
  const dp = input.wickParticleOrWireDiameterMM * 1e-3;
  const ks = input.wickSolidConductivityWPerMK;
  const kl = fluidProps.liquidConductivityWPerMK;

  // Wick pore radius, permeability, and effective thermal conductivity (Chi 1976)
  let rc: number;
  let permeability: number;
  let keff: number;
  if (input.wickType === 'sintered-powder') {
    rc = input.capillaryPoreRadiusMM !== undefined ? input.capillaryPoreRadiusMM * 1e-3 : 0.21 * dp;
    permeability =
      input.permeabilityM2 !== undefined
        ? input.permeabilityM2
        : (dp * dp * eps * eps * eps) / (150 * (1 - eps) * (1 - eps));
    const ratio = kl / ks;
    keff = (ks * (2 + ratio - 2 * eps * (1 - ratio))) / (2 + ratio + eps * (1 - ratio));
  } else {
    // Wrapped screen mesh (Chi 1976)
    rc = input.capillaryPoreRadiusMM !== undefined ? input.capillaryPoreRadiusMM * 1e-3 : 0.5 * dp;
    permeability =
      input.permeabilityM2 !== undefined
        ? input.permeabilityM2
        : (dp * dp * eps * eps * eps) / (122 * (1 - eps) * (1 - eps));
    keff = (kl * (kl + ks - (1 - eps) * (kl - ks))) / (kl + ks + (1 - eps) * (kl - ks));
  }

  if (rc <= 0 || permeability <= 0) {
    throw new Error('capillaryPoreRadiusMM and permeabilityM2 must be positive');
  }

  const Av = Math.PI * rv * rv;
  const Aw = Math.PI * (ri * ri - rv * rv);

  const thetaRad = ((input.contactAngleDeg ?? 0) * Math.PI) / 180;
  const psiRad = ((input.tiltAngleDeg ?? 0) * Math.PI) / 180;

  // 1. Capillary limit (Chi 1976)
  const deltaPcMax = (2 * fluidProps.surfaceTensionNPerM * Math.cos(thetaRad)) / rc;
  const deltaPg = fluidProps.liquidDensityKgM3 * G0 * Ltotal * Math.sin(psiRad);
  const Fl =
    fluidProps.liquidViscosityPaS /
    (permeability * Aw * fluidProps.liquidDensityKgM3 * fluidProps.latentHeatJPerKg);
  const Fv =
    (8 * fluidProps.vaporViscosityPaS) /
    (Math.PI * Math.pow(rv, 4) * fluidProps.vaporDensityKgM3 * fluidProps.latentHeatJPerKg);
  const capillaryLimitW = Math.max(0, (deltaPcMax - deltaPg) / ((Fl + Fv) * Leff));

  // 2. Sonic limit (Busse 1973)
  const sonicLimitW =
    Av *
    fluidProps.vaporDensityKgM3 *
    fluidProps.latentHeatJPerKg *
    Math.sqrt(
      (fluidProps.vaporGamma * fluidProps.vaporGasConstantJPerKgK * fluidProps.temperatureK) /
        (2 * (fluidProps.vaporGamma + 1)),
    );

  // 3. Entrainment limit (Chi / Kemme)
  const entrainmentLimitW =
    Av *
    fluidProps.latentHeatJPerKg *
    Math.sqrt((fluidProps.surfaceTensionNPerM * fluidProps.vaporDensityKgM3) / (2 * rc));

  // 4. Viscous limit (Busse 1973)
  const viscousLimitW =
    ((rv * rv * fluidProps.latentHeatJPerKg * fluidProps.vaporDensityKgM3 * fluidProps.vaporPressurePa) /
      (16 * fluidProps.vaporViscosityPaS * Leff)) *
    Av;

  // 5. Boiling limit (Chi 1976)
  const rn = input.nucleationRadiusM ?? 2.54e-7;
  const pressureTerm = (2 * fluidProps.surfaceTensionNPerM) / rn - deltaPcMax;
  const boilingLimitW = Math.max(
    0,
    ((2 * Math.PI * Le * keff * fluidProps.temperatureK) /
      (fluidProps.latentHeatJPerKg * fluidProps.vaporDensityKgM3 * Math.log(ri / rv))) *
      pressureTerm,
  );

  const limits: readonly { readonly name: HeatPipeLimitName; readonly value: number }[] = [
    { name: 'capillary', value: capillaryLimitW },
    { name: 'sonic', value: sonicLimitW },
    { name: 'entrainment', value: entrainmentLimitW },
    { name: 'viscous', value: viscousLimitW },
    { name: 'boiling', value: boilingLimitW },
  ];
  let governing = limits[0]!;
  for (const item of limits) {
    if (item.value < governing.value) governing = item;
  }

  const maxHeatTransportW = governing.value;
  const safetyFactor =
    input.appliedHeatLoadW > 0 ? maxHeatTransportW / input.appliedHeatLoadW : Infinity;

  // 1D Radial Thermal Resistance Network (evaporator wall + wick + condenser wick + wall)
  const rWallEvap = Math.log(ro / ri) / (2 * Math.PI * input.wallConductivityWPerMK * Le);
  const rWickEvap = Math.log(ri / rv) / (2 * Math.PI * keff * Le);
  const rWickCond = Math.log(ri / rv) / (2 * Math.PI * keff * Lc);
  const rWallCond = Math.log(ro / ri) / (2 * Math.PI * input.wallConductivityWPerMK * Lc);
  const thermalResistanceKPerW = rWallEvap + rWickEvap + rWickCond + rWallCond;
  const temperatureDropC = input.appliedHeatLoadW * thermalResistanceKPerW;

  // Effective axial thermal conductivity of an equivalent solid rod of diameter D_o and length L_eff
  const outerArea = Math.PI * ro * ro;
  const effectiveAxialConductivityWPerMK = Leff / (thermalResistanceKPerW * outerArea);

  return {
    fluidProperties: fluidProps,
    effectiveLengthMM: Leff * 1e3,
    totalLengthMM: Ltotal * 1e3,
    vaporCoreRadiusMM: rv * 1e3,
    capillaryPoreRadiusMM: rc * 1e3,
    permeabilityM2: permeability,
    effectiveWickConductivityWPerMK: keff,
    maxCapillaryPressurePa: deltaPcMax,
    gravityPressureDropPa: deltaPg,
    capillaryLimitW,
    sonicLimitW,
    entrainmentLimitW,
    viscousLimitW,
    boilingLimitW,
    maxHeatTransportW,
    governingLimit: governing.name,
    safetyFactor,
    withinTransportLimits: input.appliedHeatLoadW <= maxHeatTransportW,
    thermalResistanceKPerW,
    effectiveAxialConductivityWPerMK,
    temperatureDropC,
  };
}
