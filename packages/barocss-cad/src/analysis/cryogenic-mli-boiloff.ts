// #2417 Wave 27 Item 4: Cryogenic Tank Multilayer Insulation (MLI) Lockheed Heat Leak & Boil-Off Rate

const PA_PER_TORR = 133.322368;

export type CryogenPreset = 'ln2' | 'lh2' | 'lox' | 'lhe' | 'lng';

interface CryogenProps {
  readonly normalBoilingPointK: number;
  readonly liquidDensityKgM3: number;
  readonly latentHeatVaporizationJKg: number;
}

const CRYOGEN_PRESETS: Record<CryogenPreset, CryogenProps> = {
  ln2: { normalBoilingPointK: 77.36, liquidDensityKgM3: 806.1, latentHeatVaporizationJKg: 199_200 },
  lh2: { normalBoilingPointK: 20.28, liquidDensityKgM3: 70.85, latentHeatVaporizationJKg: 445_600 },
  lox: { normalBoilingPointK: 90.19, liquidDensityKgM3: 1141.0, latentHeatVaporizationJKg: 213_100 },
  lhe: { normalBoilingPointK: 4.22, liquidDensityKgM3: 124.96, latentHeatVaporizationJKg: 20_750 },
  lng: { normalBoilingPointK: 111.66, liquidDensityKgM3: 422.6, latentHeatVaporizationJKg: 510_400 },
};

export interface CryogenicMliTankInput {
  /** Stored cryogen fluid preset. */
  readonly cryogen: CryogenPreset;
  /** Stored liquid cryogen volume in liters. */
  readonly liquidVolumeLiters: number;
  /** Insulated inner-tank wetted MLI surface area in m^2. */
  readonly mliSurfaceAreaM2: number;
  /** Number of reflective MLI foil layers N (e.g. 30..80). */
  readonly mliLayerCount: number;
  /** MLI packing density in layers/cm (typical optimal 15..25 layers/cm; default 20). */
  readonly layerDensityPerCm?: number;
  /** Warm outer vacuum jacket temperature T_h in Kelvin (default 295 K). */
  readonly warmBoundaryTempK?: number;
  /** Cold inner vessel temperature T_c in Kelvin (default cryogen normal boiling point). */
  readonly coldBoundaryTempK?: number;
  /** Annular vacuum residual gas pressure in Pa (default 1.33e-3 Pa = 1e-5 Torr). */
  readonly vacuumPressurePa?: number;
  /** Foil surface room-temperature emissivity epsilon (default 0.031 double-aluminized Mylar). */
  readonly foilEmissivity?: number;
  /** Real-tank MLI seam/penetration degradation multiplier (default 1.5; 1.0 ideal flat-plate). */
  readonly installationDegradationFactor?: number;
  /** Parasitic conduction heat leak through fill/vent neck & structural struts in Watts (default 0). */
  readonly structuralSupportHeatLeakW?: number;
}

export interface CryogenicMliTankResult {
  readonly cryogenMassKg: number;
  readonly coldBoundaryTempK: number;
  readonly solidConductionFluxWm2: number;
  readonly radiationFluxWm2: number;
  readonly residualGasFluxWm2: number;
  readonly idealMliHeatFluxWm2: number;
  readonly installedMliHeatFluxWm2: number;
  readonly mliHeatLeakW: number;
  readonly totalHeatLeakW: number;
  readonly boilOffMassRateKgPerDay: number;
  readonly dailyBoilOffPercent: number;
  readonly fullEvaporationHoldDays: number;
}

/**
 * Evaluates cryogenic tank thermal performance using the NASA/Lockheed empirical MLI
 * heat-flux model (solid spacer conduction + radiation + residual gas conduction)
 * combined with structural support heat leak to predict daily Boil-Off Rate (BOR %/day).
 */
export function analyzeCryogenicMliTank(
  input: CryogenicMliTankInput,
): CryogenicMliTankResult {
  if (
    input.liquidVolumeLiters <= 0 ||
    input.mliSurfaceAreaM2 <= 0 ||
    input.mliLayerCount < 1
  ) {
    throw new Error('liquidVolumeLiters, mliSurfaceAreaM2, and mliLayerCount must be positive.');
  }

  const preset = CRYOGEN_PRESETS[input.cryogen];
  const nLayers = Math.round(input.mliLayerCount);
  const nBar = input.layerDensityPerCm ?? 20;
  const tH = input.warmBoundaryTempK ?? 295;
  const tC = input.coldBoundaryTempK ?? preset.normalBoilingPointK;
  const pVacPa = input.vacuumPressurePa ?? 1.333e-3; // 1e-5 Torr
  const eps = input.foilEmissivity ?? 0.031;
  const deg = input.installationDegradationFactor ?? 1.5;
  const qSupport = input.structuralSupportHeatLeakW ?? 0;

  if (nBar <= 0 || tH <= tC || tC <= 0 || pVacPa < 0 || eps <= 0 || eps > 1 || deg < 1 || qSupport < 0) {
    throw new Error('Invalid MLI temperatures, layer density, vacuum pressure, emissivity, or heat leak.');
  }

  // Modified Lockheed empirical MLI equations (NASA TM-2004-213175, SI W/m^2, N_bar in layers/cm, P in Torr):
  const tMean = 0.5 * (tH + tC);
  const solidConductionFluxWm2 =
    (8.95e-8 * Math.pow(nBar, 2.63) * tMean * (tH - tC)) / (nLayers + 1);
  const radiationFluxWm2 =
    (5.39e-10 * eps * (Math.pow(tH, 4.67) - Math.pow(tC, 4.67))) / nLayers;
  const pTorr = pVacPa / PA_PER_TORR;
  const residualGasFluxWm2 =
    (1.46e4 * pTorr * (Math.pow(tH, 0.52) - Math.pow(tC, 0.52))) / nLayers;

  const idealMliHeatFluxWm2 = solidConductionFluxWm2 + radiationFluxWm2 + residualGasFluxWm2;
  const installedMliHeatFluxWm2 = deg * idealMliHeatFluxWm2;
  const mliHeatLeakW = installedMliHeatFluxWm2 * input.mliSurfaceAreaM2;
  const totalHeatLeakW = mliHeatLeakW + qSupport;

  const cryogenMassKg = (input.liquidVolumeLiters * 1e-3) * preset.liquidDensityKgM3;
  const boilOffKgS = totalHeatLeakW / preset.latentHeatVaporizationJKg;
  const boilOffMassRateKgPerDay = boilOffKgS * 86_400;
  const dailyBoilOffPercent = (boilOffMassRateKgPerDay / cryogenMassKg) * 100;
  const fullEvaporationHoldDays = boilOffMassRateKgPerDay > 0 ? cryogenMassKg / boilOffMassRateKgPerDay : Infinity;

  return {
    cryogenMassKg,
    coldBoundaryTempK: tC,
    solidConductionFluxWm2,
    radiationFluxWm2,
    residualGasFluxWm2,
    idealMliHeatFluxWm2,
    installedMliHeatFluxWm2,
    mliHeatLeakW,
    totalHeatLeakW,
    boilOffMassRateKgPerDay,
    dailyBoilOffPercent,
    fullEvaporationHoldDays,
  };
}
