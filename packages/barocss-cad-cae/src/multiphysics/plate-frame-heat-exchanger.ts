import { assertAllFiniteFields, assertNonNegative, assertOwnKey, assertPositive } from '../internal/validation.js';
/**
 * Gasketed Chevron Plate-and-Frame Heat Exchanger (PHE) Thermal & Hydraulic Sizing
 *
 * Benchmarks commercial heat-exchanger CAE tools (Alfa Laval CAS, HTRI Xphe, Aspen EDR)
 * with Kumar / Muley-Manglik chevron-corrugated plate correlations:
 *  - Chevron corrugation angle beta (30° soft / 45° mixed / 60° hard thermal plate),
 *    surface area enlargement factor phi, and hydraulic diameter D_h = 2 * b / phi
 *  - Channel Reynolds number, Prandtl number, Kumar/Muley-Manglik Nusselt heat-transfer
 *    coefficient h_h / h_c, plate wall conduction, fouling resistances, and overall U
 *  - Counter-flow LMTD, required effective heat-transfer area, plate count, and thermal margin
 *  - Channel friction factor pressure drop + 1.4-velocity-head port manifold pressure drop
 */

export type ChevronAngleDeg = 30 | 45 | 60;

export interface PheFluidStreamSpec {
  /** Mass flow rate m_dot (kg/s). */
  readonly massFlowKgPerS: number;
  /** Inlet temperature T_in (C). */
  readonly inletTempC: number;
  /** Outlet temperature T_out (C; optional for cold side if computed from energy balance). */
  readonly outletTempC?: number;
  /** Fluid density rho (kg/m^3). */
  readonly densityKgPerM3: number;
  /** Specific heat capacity Cp (J/(kg*K)). */
  readonly specificHeatJPerKgK: number;
  /** Dynamic viscosity mu (Pa*s). */
  readonly viscosityPaS: number;
  /** Thermal conductivity k (W/(m*K)). */
  readonly thermalConductivityWPerMK: number;
  /** Fouling thermal resistance R_f (m^2*K/W, defaults to 0.00005). */
  readonly foulingResistanceM2KPerW?: number;
}

export interface PlateHeatExchangerInput {
  /** Plate active flow width W_p (m, e.g. 0.30 - 0.80 m). */
  readonly plateWidthM: number;
  /** Port-to-port vertical effective length L_p (m, e.g. 0.60 - 1.80 m). */
  readonly plateLengthM: number;
  /** Corrugation channel spacing / pressing depth b (mm, typically 2.0 - 5.0 mm). */
  readonly channelSpacingMM: number;
  /** Plate metal thickness t_p (mm, typically 0.5 - 0.8 mm stainless/titanium). */
  readonly plateThicknessMM: number;
  /** Plate thermal conductivity k_p (W/(m*K); e.g. 16.0 for 316L SS, 21.9 for titanium). */
  readonly plateThermalConductivityWPerMK: number;
  /** Chevron corrugation angle beta measured from flow axis (30, 45, or 60 deg). */
  readonly chevronAngleDeg: ChevronAngleDeg;
  /** Surface area enlargement factor phi (typically 1.15 - 1.25; defaults to 1.17). */
  readonly areaEnlargementPhi?: number;
  /** Total number of active thermal plates N_e (total plates N_t = N_e + 2 end plates). */
  readonly activePlateCount: number;
  /** Number of passes (symmetric N_pass = 1, 2, or 3; defaults to 1 single-pass counterflow). */
  readonly passesPerSide?: number;
  /** Port manifold inner diameter D_port (mm, defaults to 0.25 * plateWidthM * 1000). */
  readonly portDiameterMM?: number;
  readonly hotStream: PheFluidStreamSpec;
  readonly coldStream: PheFluidStreamSpec;
}

export interface PheSideHydraulics {
  readonly outletTempC: number;
  readonly channelsPerPass: number;
  readonly channelVelocityMPerS: number;
  readonly reynoldsNumber: number;
  readonly prandtlNumber: number;
  readonly nusseltNumber: number;
  readonly heatTransferCoeffWPerM2K: number;
  readonly frictionFactorFanning: number;
  readonly channelPressureDropKPa: number;
  readonly portPressureDropKPa: number;
  readonly totalPressureDropKPa: number;
}

export interface PlateHeatExchangerResult {
  readonly hydraulicDiameterMM: number;
  readonly effectiveAreaPerPlateM2: number;
  readonly totalInstalledAreaM2: number;
  readonly heatDutyKW: number;
  readonly lmtdK: number;
  readonly overallCleanUWPerM2K: number;
  readonly overallFouledUWPerM2K: number;
  readonly requiredAreaM2: number;
  readonly overSurfaceRatio: number;
  readonly hotSide: PheSideHydraulics;
  readonly coldSide: PheSideHydraulics;
  readonly thermallyAdequate: boolean;
}

// Kumar (1984) turbulent chevron plate correlations: Nu = C_h * Re^m * Pr^(1/3), f = K_p / Re^n
const KUMAR_CHEVRON_COEFFS: Record<
  ChevronAngleDeg,
  { readonly ch: number; readonly m: number; readonly kp: number; readonly n: number }
> = {
  30: { ch: 0.348, m: 0.663, kp: 2.99, n: 0.183 },
  45: { ch: 0.299, m: 0.645, kp: 1.441, n: 0.206 },
  60: { ch: 0.212, m: 0.638, kp: 0.760, n: 0.215 },
};

function evaluatePheSide(
  stream: PheFluidStreamSpec,
  outletTempC: number,
  channelsPerPass: number,
  passes: number,
  plateWidthM: number,
  plateLengthM: number,
  channelSpacingM: number,
  dhM: number,
  portDiaM: number,
  chevron: ChevronAngleDeg,
): PheSideHydraulics {
  const coeff = assertOwnKey(KUMAR_CHEVRON_COEFFS, chevron, 'chevronAngleDeg');
  const channelCrossArea = plateWidthM * channelSpacingM;
  const massFluxChannel = stream.massFlowKgPerS / (channelsPerPass * channelCrossArea);
  const channelVelocityMPerS = massFluxChannel / stream.densityKgPerM3;
  const reynoldsNumber = (massFluxChannel * dhM) / stream.viscosityPaS;
  const prandtlNumber =
    (stream.specificHeatJPerKgK * stream.viscosityPaS) / stream.thermalConductivityWPerMK;

  const nusseltNumber =
    coeff.ch * Math.pow(Math.max(10, reynoldsNumber), coeff.m) * Math.pow(prandtlNumber, 1 / 3);
  const heatTransferCoeffWPerM2K = (nusseltNumber * stream.thermalConductivityWPerMK) / dhM;

  // Fanning friction factor for chevron channels
  const frictionFactorFanning = coeff.kp / Math.pow(Math.max(10, reynoldsNumber), coeff.n);
  const flowLengthM = plateLengthM * passes;
  // Channel frictional pressure drop: dP_ch = 4 * f * (L_eff / D_h) * (G^2 / (2 * rho))
  const dpChannelPa =
    4 *
    frictionFactorFanning *
    (flowLengthM / dhM) *
    ((massFluxChannel * massFluxChannel) / (2 * stream.densityKgPerM3));

  // Port manifold pressure drop: dP_port = 1.4 * N_pass * (G_port^2 / (2 * rho))
  const portAreaM2 = (Math.PI / 4) * portDiaM * portDiaM;
  const gPort = stream.massFlowKgPerS / portAreaM2;
  const dpPortPa = 1.4 * passes * ((gPort * gPort) / (2 * stream.densityKgPerM3));

  return {
    outletTempC,
    channelsPerPass,
    channelVelocityMPerS,
    reynoldsNumber,
    prandtlNumber,
    nusseltNumber,
    heatTransferCoeffWPerM2K,
    frictionFactorFanning,
    channelPressureDropKPa: dpChannelPa / 1000,
    portPressureDropKPa: dpPortPa / 1000,
    totalPressureDropKPa: (dpChannelPa + dpPortPa) / 1000,
  };
}

/**
 * Evaluates chevron Plate-and-Frame Heat Exchanger thermal transfer coefficient U,
 * counter-flow LMTD, installed vs required surface area, and channel + port pressure drops.
 */
export function analyzePlateHeatExchanger(
  input: PlateHeatExchangerInput,
): PlateHeatExchangerResult {
  assertAllFiniteFields(input, 'analyzePlateHeatExchanger');
  assertPositive(input.plateWidthM, 'plateWidthM');
  assertPositive(input.plateLengthM, 'plateLengthM');
  assertPositive(input.channelSpacingMM, 'channelSpacingMM');
  assertPositive(input.plateThicknessMM, 'plateThicknessMM');
  assertPositive(input.plateThermalConductivityWPerMK, 'plateThermalConductivityWPerMK');
  if (!Number.isInteger(input.activePlateCount) || input.activePlateCount < 2) {
    throw new Error('activePlateCount must be an integer >= 2');
  }

  const phi = input.areaEnlargementPhi ?? 1.17;
  const passes = input.passesPerSide ?? 1;
  if (phi < 1.0 || phi > 1.6) throw new Error('areaEnlargementPhi must be in [1.0, 1.6]');
  if (!Number.isInteger(passes) || passes < 1) throw new Error('passesPerSide must be >= 1');

  const hot = input.hotStream;
  const cold = input.coldStream;
  assertPositive(hot.massFlowKgPerS, 'hotStream.massFlowKgPerS');
  assertPositive(hot.densityKgPerM3, 'hotStream.densityKgPerM3');
  assertPositive(hot.specificHeatJPerKgK, 'hotStream.specificHeatJPerKgK');
  assertPositive(hot.viscosityPaS, 'hotStream.viscosityPaS');
  assertPositive(hot.thermalConductivityWPerMK, 'hotStream.thermalConductivityWPerMK');
  if (hot.foulingResistanceM2KPerW !== undefined) {
    assertNonNegative(hot.foulingResistanceM2KPerW, 'hotStream.foulingResistanceM2KPerW');
  }
  assertPositive(cold.massFlowKgPerS, 'coldStream.massFlowKgPerS');
  assertPositive(cold.densityKgPerM3, 'coldStream.densityKgPerM3');
  assertPositive(cold.specificHeatJPerKgK, 'coldStream.specificHeatJPerKgK');
  assertPositive(cold.viscosityPaS, 'coldStream.viscosityPaS');
  assertPositive(cold.thermalConductivityWPerMK, 'coldStream.thermalConductivityWPerMK');
  if (cold.foulingResistanceM2KPerW !== undefined) {
    assertNonNegative(cold.foulingResistanceM2KPerW, 'coldStream.foulingResistanceM2KPerW');
  }
  if (input.portDiameterMM !== undefined) {
    assertPositive(input.portDiameterMM, 'portDiameterMM');
  }

  let tHotOut: number;
  let tColdOut: number;
  if (hot.outletTempC !== undefined) {
    tHotOut = hot.outletTempC;
    const qW = hot.massFlowKgPerS * hot.specificHeatJPerKgK * (hot.inletTempC - tHotOut);
    if (qW <= 0) throw new Error('hotStream.outletTempC must be strictly below hotStream.inletTempC');
    tColdOut = cold.outletTempC ?? cold.inletTempC + qW / (cold.massFlowKgPerS * cold.specificHeatJPerKgK);
  } else if (cold.outletTempC !== undefined) {
    tColdOut = cold.outletTempC;
    const qW = cold.massFlowKgPerS * cold.specificHeatJPerKgK * (tColdOut - cold.inletTempC);
    if (qW <= 0) throw new Error('coldStream.outletTempC must exceed coldStream.inletTempC');
    tHotOut = hot.inletTempC - qW / (hot.massFlowKgPerS * hot.specificHeatJPerKgK);
  } else {
    throw new Error('Either hotStream.outletTempC or coldStream.outletTempC must be provided');
  }

  const heatDutyW = hot.massFlowKgPerS * hot.specificHeatJPerKgK * (hot.inletTempC - tHotOut);
  const dt1 = hot.inletTempC - tColdOut;
  const dt2 = tHotOut - cold.inletTempC;
  if (dt1 <= 0 || dt2 <= 0) {
    throw new Error('Temperature cross detected: counter-flow terminal ΔT1 and ΔT2 must be positive');
  }
  const lmtdK = Math.abs(dt1 - dt2) < 1e-6 ? 0.5 * (dt1 + dt2) : (dt1 - dt2) / Math.log(dt1 / dt2);

  const bM = input.channelSpacingMM * 1e-3;
  const tpM = input.plateThicknessMM * 1e-3;
  const dhM = (2 * bM) / phi;
  const portDiaM = (input.portDiameterMM ?? input.plateWidthM * 250) * 1e-3;

  // Total inter-plate channels N_ch = activePlateCount + 1.
  // Single-pass counterflow preserves exact asymmetric split when activePlateCount is even
  // (outer-bounded cold side = ceil(N_ch/2), inner hot side = floor(N_ch/2)).
  // Multi-pass configurations (passes > 1) require symmetric integer channels per pass.
  const totalChannels = input.activePlateCount + 1;
  let hotChannelsPerPass: number;
  let coldChannelsPerPass: number;
  if (passes === 1) {
    coldChannelsPerPass = Math.ceil(totalChannels / 2);
    hotChannelsPerPass = Math.floor(totalChannels / 2);
  } else {
    if (totalChannels % 2 !== 0) {
      throw new RangeError(
        `Multi-pass PHE (passesPerSide=${passes}) requires an odd activePlateCount so total channels (${totalChannels}) split symmetrically between sides`,
      );
    }
    const totalChannelsPerSide = totalChannels / 2;
    if (totalChannelsPerSide < passes || totalChannelsPerSide % passes !== 0) {
      throw new RangeError(
        `Multi-pass PHE requires channels per side (${totalChannelsPerSide}) to be an integer multiple of passesPerSide (${passes})`,
      );
    }
    hotChannelsPerPass = totalChannelsPerSide / passes;
    coldChannelsPerPass = totalChannelsPerSide / passes;
  }

  const hotSide = evaluatePheSide(
    hot,
    tHotOut,
    hotChannelsPerPass,
    passes,
    input.plateWidthM,
    input.plateLengthM,
    bM,
    dhM,
    portDiaM,
    input.chevronAngleDeg,
  );
  const coldSide = evaluatePheSide(
    cold,
    tColdOut,
    coldChannelsPerPass,
    passes,
    input.plateWidthM,
    input.plateLengthM,
    bM,
    dhM,
    portDiaM,
    input.chevronAngleDeg,
  );

  const rWall = tpM / input.plateThermalConductivityWPerMK;
  const rFoul = (hot.foulingResistanceM2KPerW ?? 0.00005) + (cold.foulingResistanceM2KPerW ?? 0.00005);
  const rClean = 1 / hotSide.heatTransferCoeffWPerM2K + rWall + 1 / coldSide.heatTransferCoeffWPerM2K;
  const overallCleanUWPerM2K = 1 / rClean;
  const overallFouledUWPerM2K = 1 / (rClean + rFoul);

  const effectiveAreaPerPlateM2 = input.plateWidthM * input.plateLengthM * phi;
  const totalInstalledAreaM2 = input.activePlateCount * effectiveAreaPerPlateM2;
  const requiredAreaM2 = heatDutyW / (overallFouledUWPerM2K * lmtdK);
  const overSurfaceRatio = totalInstalledAreaM2 / requiredAreaM2;

  return {
    hydraulicDiameterMM: dhM * 1e3,
    effectiveAreaPerPlateM2,
    totalInstalledAreaM2,
    heatDutyKW: heatDutyW / 1000,
    lmtdK,
    overallCleanUWPerM2K,
    overallFouledUWPerM2K,
    requiredAreaM2,
    overSurfaceRatio,
    hotSide,
    coldSide,
    thermallyAdequate: overSurfaceRatio >= 1.0 - 1e-9,
  };
}
