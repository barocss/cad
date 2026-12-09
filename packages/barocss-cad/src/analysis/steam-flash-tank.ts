// #2423 Wave 28 Item 3: Saturated Steam Properties (IAPWS-IF97), Flash-Steam Tank Recovery & Pipe Sizing

interface SatSteamRow {
  readonly pBar: number;
  readonly tSatC: number;
  readonly hfKjKg: number;
  readonly hfgKjKg: number;
  readonly vgM3Kg: number;
}

/** Exact IAPWS-IF97 saturated water/steam table anchors (0.1 to 100 bar absolute). */
const SAT_STEAM_TABLE: readonly SatSteamRow[] = [
  { pBar: 0.1, tSatC: 45.81, hfKjKg: 191.81, hfgKjKg: 2392.1, vgM3Kg: 14.67 },
  { pBar: 0.25, tSatC: 64.96, hfKjKg: 271.96, hfgKjKg: 2345.5, vgM3Kg: 6.2034 },
  { pBar: 0.5, tSatC: 81.32, hfKjKg: 340.54, hfgKjKg: 2304.7, vgM3Kg: 3.2402 },
  { pBar: 1.01325, tSatC: 99.97, hfKjKg: 419.06, hfgKjKg: 2256.5, vgM3Kg: 1.6734 },
  { pBar: 2.0, tSatC: 120.21, hfKjKg: 504.71, hfgKjKg: 2201.6, vgM3Kg: 0.8857 },
  { pBar: 4.0, tSatC: 143.61, hfKjKg: 604.66, hfgKjKg: 2133.4, vgM3Kg: 0.4624 },
  { pBar: 6.0, tSatC: 158.83, hfKjKg: 670.38, hfgKjKg: 2085.8, vgM3Kg: 0.3156 },
  { pBar: 8.0, tSatC: 170.41, hfKjKg: 720.87, hfgKjKg: 2047.5, vgM3Kg: 0.2403 },
  { pBar: 10.0, tSatC: 179.88, hfKjKg: 762.51, hfgKjKg: 2014.6, vgM3Kg: 0.1944 },
  { pBar: 15.0, tSatC: 198.29, hfKjKg: 844.55, hfgKjKg: 1946.4, vgM3Kg: 0.1317 },
  { pBar: 20.0, tSatC: 212.38, hfKjKg: 908.47, hfgKjKg: 1889.8, vgM3Kg: 0.09959 },
  { pBar: 30.0, tSatC: 233.85, hfKjKg: 1008.3, hfgKjKg: 1794.9, vgM3Kg: 0.06667 },
  { pBar: 40.0, tSatC: 250.35, hfKjKg: 1087.4, hfgKjKg: 1713.5, vgM3Kg: 0.04978 },
  { pBar: 60.0, tSatC: 275.59, hfKjKg: 1213.7, hfgKjKg: 1570.9, vgM3Kg: 0.03245 },
  { pBar: 80.0, tSatC: 295.01, hfKjKg: 1317.1, hfgKjKg: 1440.5, vgM3Kg: 0.02353 },
  { pBar: 100.0, tSatC: 311.0, hfKjKg: 1408.1, hfgKjKg: 1317.4, vgM3Kg: 0.01803 },
];

export interface SaturatedSteamState {
  readonly pressureBarAbs: number;
  readonly saturationTempC: number;
  readonly liquidEnthalpyHfKjKg: number;
  readonly latentHeatHfgKjKg: number;
  readonly vaporEnthalpyHgKjKg: number;
  readonly vaporSpecificVolumeM3Kg: number;
  readonly vaporDensityKgM3: number;
}

export interface FlashSteamRecoveryInput {
  /** Upstream high-pressure saturated condensate absolute pressure P1 in bar (0.1..100). */
  readonly upstreamPressureBarAbs: number;
  /** Downstream flash vessel absolute pressure P2 in bar (< P1). */
  readonly flashPressureBarAbs: number;
  /** Entering saturated condensate mass flow rate in kg/h. */
  readonly condensateMassFlowKgH: number;
  /** Max upward vapor disengagement velocity inside flash vessel in m/s (default 3.0 m/s Spirax Sarco). */
  readonly maxVesselVaporVelocityMs?: number;
  /** Target flash-steam outlet header pipe velocity in m/s (default 25 m/s). */
  readonly targetSteamPipeVelocityMs?: number;
}

export interface FlashSteamRecoveryResult {
  readonly upstreamState: SaturatedSteamState;
  readonly flashState: SaturatedSteamState;
  readonly flashSteamFraction: number;
  readonly flashSteamPercent: number;
  readonly flashSteamMassFlowKgH: number;
  readonly residualCondensateMassFlowKgH: number;
  readonly flashSteamVolumetricFlowM3s: number;
  readonly recoveredThermalPowerKw: number;
  readonly minFlashVesselDiameterMm: number;
  readonly recommendedFlashVesselHeightMm: number;
  readonly minSteamOutletPipeIdMm: number;
}

/**
 * Evaluates saturated water/steam thermodynamic properties at pressureBarAbs (0.1..100 bar abs)
 * using log-pressure interpolation over exact IAPWS-IF97 table anchors.
 */
export function evaluateSaturatedSteamAtPressure(
  pressureBarAbs: number,
): SaturatedSteamState {
  if (pressureBarAbs < 0.1 || pressureBarAbs > 100) {
    throw new Error('pressureBarAbs must lie within [0.1, 100] bar absolute.');
  }

  let idx = 0;
  for (let i = 0; i < SAT_STEAM_TABLE.length - 1; i++) {
    if (pressureBarAbs >= SAT_STEAM_TABLE[i].pBar && pressureBarAbs <= SAT_STEAM_TABLE[i + 1].pBar) {
      idx = i;
      break;
    }
  }
  const a = SAT_STEAM_TABLE[idx];
  const b = SAT_STEAM_TABLE[idx + 1];
  const t = Math.log(pressureBarAbs / a.pBar) / Math.log(b.pBar / a.pBar);

  const saturationTempC = a.tSatC + t * (b.tSatC - a.tSatC);
  const liquidEnthalpyHfKjKg = a.hfKjKg + t * (b.hfKjKg - a.hfKjKg);
  const latentHeatHfgKjKg = a.hfgKjKg + t * (b.hfgKjKg - a.hfgKjKg);
  const vaporEnthalpyHgKjKg = liquidEnthalpyHfKjKg + latentHeatHfgKjKg;
  const vaporSpecificVolumeM3Kg = Math.exp(
    Math.log(a.vgM3Kg) + t * (Math.log(b.vgM3Kg) - Math.log(a.vgM3Kg)),
  );

  return {
    pressureBarAbs,
    saturationTempC,
    liquidEnthalpyHfKjKg,
    latentHeatHfgKjKg,
    vaporEnthalpyHgKjKg,
    vaporSpecificVolumeM3Kg,
    vaporDensityKgM3: 1 / vaporSpecificVolumeM3Kg,
  };
}

/**
 * Sizes a flash-steam recovery vessel and LP steam header from high-pressure condensate:
 * isenthalpic flash fraction, flash steam flow, recovered thermal kW, droplet-disengagement
 * vessel diameter, and steam outlet pipe bore.
 */
export function analyzeFlashSteamRecovery(
  input: FlashSteamRecoveryInput,
): FlashSteamRecoveryResult {
  if (input.upstreamPressureBarAbs <= input.flashPressureBarAbs) {
    throw new Error('upstreamPressureBarAbs must exceed flashPressureBarAbs.');
  }
  if (input.condensateMassFlowKgH <= 0) {
    throw new Error('condensateMassFlowKgH must be positive.');
  }
  const vVesselMax = input.maxVesselVaporVelocityMs ?? 3.0;
  const vPipeTarget = input.targetSteamPipeVelocityMs ?? 25.0;
  if (vVesselMax <= 0 || vPipeTarget <= 0) {
    throw new Error('Vapor velocities must be positive.');
  }

  const upstreamState = evaluateSaturatedSteamAtPressure(input.upstreamPressureBarAbs);
  const flashState = evaluateSaturatedSteamAtPressure(input.flashPressureBarAbs);

  // Isenthalpic throttling flash fraction: x = (h_f1 - h_f2) / h_fg2
  const flashSteamFraction = Math.max(
    0,
    (upstreamState.liquidEnthalpyHfKjKg - flashState.liquidEnthalpyHfKjKg) /
      flashState.latentHeatHfgKjKg,
  );
  const flashSteamMassFlowKgH = flashSteamFraction * input.condensateMassFlowKgH;
  const residualCondensateMassFlowKgH = input.condensateMassFlowKgH - flashSteamMassFlowKgH;

  const flashMassKgS = flashSteamMassFlowKgH / 3600;
  const flashSteamVolumetricFlowM3s = flashMassKgS * flashState.vaporSpecificVolumeM3Kg;
  const recoveredThermalPowerKw = flashMassKgS * flashState.latentHeatHfgKjKg;

  const vesselDiameterM = Math.sqrt((4 * flashSteamVolumetricFlowM3s) / (Math.PI * vVesselMax));
  const pipeDiameterM = Math.sqrt((4 * flashSteamVolumetricFlowM3s) / (Math.PI * vPipeTarget));

  return {
    upstreamState,
    flashState,
    flashSteamFraction,
    flashSteamPercent: flashSteamFraction * 100,
    flashSteamMassFlowKgH,
    residualCondensateMassFlowKgH,
    flashSteamVolumetricFlowM3s,
    recoveredThermalPowerKw,
    minFlashVesselDiameterMm: vesselDiameterM * 1000,
    recommendedFlashVesselHeightMm: Math.max(900, vesselDiameterM * 3000),
    minSteamOutletPipeIdMm: pipeDiameterM * 1000,
  };
}
