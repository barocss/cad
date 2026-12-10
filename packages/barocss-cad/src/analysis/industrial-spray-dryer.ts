/**
 * Cocurrent Industrial Spray Dryer Psychrometric Sizing & Rotary Atomization Analyzer.
 *
 * Benchmarks GEA Niro / Masters (Spray Drying Handbook) / Perry's Chemical Engineers' Handbook:
 *  - Feed-to-powder solids & water evaporation mass balance
 *  - Hot-air cocurrent thermal energy balance, dry-air rate & exhaust relative humidity check
 *  - Friedman-Gluckert-Marshall rotary wheel atomizer Sauter mean droplet diameter d32
 *  - Ranz-Marshall constant-rate droplet evaporation time & spray chamber diameter/height sizing
 */

export interface RotaryAtomizerInput {
  /** Slurry feed mass flow rate (kg/h). */
  feedMassFlowKgPerH: number;
  /** Rotary atomizer wheel diameter Dw (mm). */
  wheelDiameterMm: number;
  /** Wheel rotational speed N (rpm). */
  wheelSpeedRpm: number;
  /** Feed slurry density rho_L (kg/m^3, default 1100). */
  feedDensityKgM3?: number;
  /** Feed dynamic viscosity mu_L (Pa*s, default 0.015). */
  feedViscosityPaS?: number;
  /** Feed surface tension sigma (N/m, default 0.055). */
  feedSurfaceTensionNPerM?: number;
}

export interface SprayDryerInput {
  /** Slurry feed mass flow rate (kg/h). */
  feedMassFlowKgPerH: number;
  /** Feed solids mass fraction (0-1, e.g., 0.35 for 35% solids). */
  feedSolidsFraction: number;
  /** Target product residual moisture mass fraction (0-0.5, e.g., 0.04). */
  productMoistureFraction: number;
  /** Slurry feed temperature T_feed (deg C, default 25). */
  feedTempC?: number;
  /** Hot drying air inlet temperature T_in (deg C, e.g., 200). */
  inletAirTempC: number;
  /** Exhaust drying air outlet temperature T_out (deg C, e.g., 90). */
  outletAirTempC: number;
  /** Ambient air temperature T_amb (deg C, default 20). */
  ambientAirTempC?: number;
  /** Inlet air absolute humidity Y_in (kg water / kg dry air, default 0.010). */
  inletHumidityKgPerKg?: number;
  /** Chamber jacket heat-loss fraction (default 0.05 = 5%). */
  heatLossFraction?: number;
  /** Rotary atomizer wheel diameter Dw (mm, default 150). */
  wheelDiameterMm?: number;
  /** Rotary atomizer speed N (rpm, default 15000). */
  wheelSpeedRpm?: number;
  /** Feed slurry density (kg/m^3, default 1100). */
  feedDensityKgM3?: number;
  /** Feed dynamic viscosity (Pa*s, default 0.015). */
  feedViscosityPaS?: number;
  /** Feed surface tension (N/m, default 0.055). */
  feedSurfaceTensionNPerM?: number;
  /** Target gas mean residence time in spray chamber (s, default 25). */
  gasResidenceTimeS?: number;
  /** Cylindrical height-to-diameter aspect ratio H/D (default 1.0 for rotary atomizer wide-body). */
  chamberHeightToDiameter?: number;
}

export interface SprayDryerResult {
  /** Dry solids throughput (kg/h). */
  drySolidsRateKgPerH: number;
  /** Dried powder product mass rate (kg/h). */
  productRateKgPerH: number;
  /** Water evaporation rate (kg/h). */
  waterEvaporationRateKgPerH: number;
  /** Required hot dry-air mass flow rate (kg/h). */
  dryAirMassFlowKgPerH: number;
  /** Exhaust air absolute humidity Y_out (kg water / kg dry air). */
  outletHumidityKgPerKg: number;
  /** Exhaust air relative humidity RH_out (%). */
  outletRelativeHumidityPct: number;
  /** True when RH_out <= 60% (safe margin against sticky wall buildup). */
  safeWallStickingMargin: boolean;
  /** Evaporative + sensible heating load (kW). */
  evaporativeDutyKW: number;
  /** Total air heater thermal input from ambient to T_in (kW). */
  heaterDutyKW: number;
  /** Masters overall thermal efficiency (T_in - T_out) / (T_in - T_amb). */
  thermalEfficiency: number;
  /** Specific thermal energy consumption (kJ per kg water evaporated). */
  specificEnergyKJPerKgEvap: number;
  /** Atomizer wheel peripheral tip speed (m/s). */
  wheelTipSpeedMPerS: number;
  /** Friedman-Gluckert-Marshall Sauter mean droplet diameter d32 (um). */
  sauterMeanDiameterUm: number;
  /** Estimated constant-rate droplet drying time for d32 (s). */
  dropletEvaporationTimeS: number;
  /** Sized cylindrical spray chamber diameter (m). */
  chamberDiameterM: number;
  /** Sized cylindrical section height (m). */
  chamberCylinderHeightM: number;
}

/**
 * Computes saturation vapor pressure of water (kPa) via Buck's equation.
 */
function waterSaturationPressureKPa(tempC: number): number {
  return 0.61121 * Math.exp((18.678 - tempC / 234.5) * (tempC / (257.14 + tempC)));
}

/**
 * Computes Sauter mean droplet diameter d32 (micrometers) for a rotary wheel
 * atomizer using the Friedman-Gluckert-Marshall (1952) dimensionless correlation.
 */
export function computeRotaryAtomizerSauterDiameterUm(
  input: RotaryAtomizerInput,
): number {
  const rhoL = input.feedDensityKgM3 ?? 1100;
  const muL = input.feedViscosityPaS ?? 0.015;
  const sigma = input.feedSurfaceTensionNPerM ?? 0.055;

  if (
    input.feedMassFlowKgPerH <= 0 ||
    input.wheelDiameterMm <= 0 ||
    input.wheelSpeedRpm <= 0 ||
    rhoL <= 0 ||
    muL <= 0 ||
    sigma <= 0
  ) {
    throw new Error('All atomizer flow, speed, diameter, and fluid properties must be positive.');
  }

  const mDotKgPerS = input.feedMassFlowKgPerH / 3600;
  const diameterM = input.wheelDiameterMm * 1e-3;
  const radiusM = diameterM / 2;
  const nRps = input.wheelSpeedRpm / 60;
  const wettedPeripheryM = Math.PI * diameterM;
  const gamma = mDotKgPerS / wettedPeripheryM; // kg / (m * s)

  const termFlow = Math.pow(gamma / (rhoL * nRps * radiusM * radiusM), 0.6);
  const termVisc = Math.pow(muL / gamma, 0.2);
  const termSurf = Math.pow((sigma * rhoL * wettedPeripheryM) / (gamma * gamma), 0.1);

  const d32M = 0.4 * radiusM * termFlow * termVisc * termSurf;
  return d32M * 1e6;
}

/**
 * Analyzes a cocurrent industrial spray dryer for mass/energy balance, exhaust
 * humidity margin, rotary droplet atomization, and chamber dimensions.
 */
export function analyzeIndustrialSprayDryer(
  input: SprayDryerInput,
): SprayDryerResult {
  const feedTempC = input.feedTempC ?? 25;
  const ambientAirTempC = input.ambientAirTempC ?? 20;
  const yIn = input.inletHumidityKgPerKg ?? 0.01;
  const heatLossFrac = input.heatLossFraction ?? 0.05;
  const wheelDiameterMm = input.wheelDiameterMm ?? 150;
  const wheelSpeedRpm = input.wheelSpeedRpm ?? 15000;
  const feedDensityKgM3 = input.feedDensityKgM3 ?? 1100;
  const feedViscosityPaS = input.feedViscosityPaS ?? 0.015;
  const feedSurfaceTensionNPerM = input.feedSurfaceTensionNPerM ?? 0.055;
  const gasResidenceTimeS = input.gasResidenceTimeS ?? 25;
  const heightToDiameter = input.chamberHeightToDiameter ?? 1.0;

  if (
    input.feedMassFlowKgPerH <= 0 ||
    input.feedSolidsFraction <= 0 ||
    input.feedSolidsFraction >= 1 ||
    input.productMoistureFraction < 0 ||
    input.productMoistureFraction >= 1 - input.feedSolidsFraction
  ) {
    throw new Error('Invalid feed flow, solids fraction, or product moisture fraction.');
  }
  if (
    input.inletAirTempC <= input.outletAirTempC ||
    input.outletAirTempC <= ambientAirTempC ||
    heatLossFrac < 0 ||
    heatLossFrac >= 0.5
  ) {
    throw new Error('Require inletAirTempC > outletAirTempC > ambientAirTempC and heatLossFraction in [0, 0.5).');
  }

  // Mass balance (kg/h)
  const drySolidsRateKgPerH = input.feedMassFlowKgPerH * input.feedSolidsFraction;
  const productRateKgPerH = drySolidsRateKgPerH / (1 - input.productMoistureFraction);
  const waterEvaporationRateKgPerH = input.feedMassFlowKgPerH - productRateKgPerH;

  // Thermal constants (kJ/(kg*K) and kJ/kg at 0 C reference)
  const cpAir = 1.005;
  const cpVapor = 1.88;
  const cpWater = 4.186;
  const cpSolids = 1.6;
  const lambda0 = 2501.0; // Latent heat of water at 0 C (kJ/kg)
  const productOutTempC = input.outletAirTempC - 15; // Typical powder exit ~15 C below exhaust air

  // Evaporative + product sensible duty (kJ/h -> kW)
  const qEvapKJPerH =
    waterEvaporationRateKgPerH *
      (lambda0 + cpVapor * input.outletAirTempC - cpWater * feedTempC) +
    drySolidsRateKgPerH * cpSolids * Math.max(0, productOutTempC - feedTempC) +
    (productRateKgPerH - drySolidsRateKgPerH) *
      cpWater *
      Math.max(0, productOutTempC - feedTempC);
  const evaporativeDutyKW = qEvapKJPerH / 3600;

  // Dry-air mass flow rate from chamber energy balance
  const humidHeatIn = cpAir + yIn * cpVapor;
  const deltaTAir = input.inletAirTempC - input.outletAirTempC;
  const dryAirMassFlowKgPerH =
    qEvapKJPerH / ((1 - heatLossFrac) * humidHeatIn * deltaTAir);

  // Air heater duty from ambient to inletAirTempC (kW)
  const heaterDutyKJPerH =
    dryAirMassFlowKgPerH * humidHeatIn * (input.inletAirTempC - ambientAirTempC);
  const heaterDutyKW = heaterDutyKJPerH / 3600;

  const outletHumidityKgPerKg = yIn + waterEvaporationRateKgPerH / dryAirMassFlowKgPerH;

  // Exhaust air relative humidity at atmospheric pressure 101.325 kPa
  const pAtmKPa = 101.325;
  const pVaporOutKPa =
    (outletHumidityKgPerKg * pAtmKPa) / (0.62198 + outletHumidityKgPerKg);
  const pSatOutKPa = waterSaturationPressureKPa(input.outletAirTempC);
  const outletRelativeHumidityPct = Math.min(100, (100 * pVaporOutKPa) / pSatOutKPa);
  const safeWallStickingMargin = outletRelativeHumidityPct <= 60;

  const thermalEfficiency =
    (input.inletAirTempC - input.outletAirTempC) /
    (input.inletAirTempC - ambientAirTempC);
  const specificEnergyKJPerKgEvap = heaterDutyKJPerH / waterEvaporationRateKgPerH;

  // Rotary wheel atomization
  const wheelTipSpeedMPerS =
    (Math.PI * (wheelDiameterMm * 1e-3) * wheelSpeedRpm) / 60;
  const sauterMeanDiameterUm = computeRotaryAtomizerSauterDiameterUm({
    feedMassFlowKgPerH: input.feedMassFlowKgPerH,
    wheelDiameterMm,
    wheelSpeedRpm,
    feedDensityKgM3,
    feedViscosityPaS,
    feedSurfaceTensionNPerM,
  });

  // Ranz-Marshall Nu=2 constant-rate evaporation time estimate for droplet of size d32
  // t_evap = rho_L * lambda * d^2 / (8 * k_gas * (T_avg - T_wb))
  const tAvgC = 0.5 * (input.inletAirTempC + input.outletAirTempC);
  const tWetBulbApproxC = Math.min(input.outletAirTempC - 10, 45);
  const kAirWPerMK = 0.032; // Air thermal conductivity around 130 C
  const d32M = sauterMeanDiameterUm * 1e-6;
  const dropletEvaporationTimeS =
    (feedDensityKgM3 * 2.35e6 * d32M * d32M) /
    (8 * kAirWPerMK * Math.max(10, tAvgC - tWetBulbApproxC));

  // Chamber sizing from exhaust humid gas volumetric flow & mean residence time
  // Ideal gas molar volume at outletAirTempC
  const outTempK = input.outletAirTempC + 273.15;
  const humidVolumeM3PerKgDa =
    (1 / 28.97 + outletHumidityKgPerKg / 18.015) * (8.31446 * outTempK / 101.325);
  const exhaustVolFlowM3PerS = (dryAirMassFlowKgPerH / 3600) * humidVolumeM3PerKgDa;
  const chamberVolumeM3 = exhaustVolFlowM3PerS * gasResidenceTimeS;

  // Cylinder + 60-degree bottom cone (V_cone = pi/12 * D^3 * tan(60)/2 ~ 0.2267 * D^3)
  // V_total = (pi/4 * H/D + 0.2267) * D^3
  const volumeCoeff = (Math.PI / 4) * heightToDiameter + 0.2267;
  const chamberDiameterM = Math.cbrt(chamberVolumeM3 / volumeCoeff);
  const chamberCylinderHeightM = chamberDiameterM * heightToDiameter;

  return {
    drySolidsRateKgPerH,
    productRateKgPerH,
    waterEvaporationRateKgPerH,
    dryAirMassFlowKgPerH,
    outletHumidityKgPerKg,
    outletRelativeHumidityPct,
    safeWallStickingMargin,
    evaporativeDutyKW,
    heaterDutyKW,
    thermalEfficiency,
    specificEnergyKJPerKgEvap,
    wheelTipSpeedMPerS,
    sauterMeanDiameterUm,
    dropletEvaporationTimeS,
    chamberDiameterM,
    chamberCylinderHeightM,
  };
}
