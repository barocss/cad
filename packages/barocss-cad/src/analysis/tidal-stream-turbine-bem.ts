/**
 * Marine Hydrokinetic Tidal Stream Turbine & Channel Blockage Analyzer.
 *
 * Benchmarks Tidal Bladed / OpenFAST / Garrett & Cummins (2007, J. Fluid Mech.):
 *  - Exact Garrett-Cummins rigid-lid blocked-channel actuator-disk momentum solver
 *  - Channel blockage ratio B = A_rotor / A_channel exceeding free-stream Betz limit 16/27
 *  - Rotor power coefficient Cp, thrust coefficient Ct, mechanical power & axial thrust
 *  - Tip-speed ratio & blade-tip top-dead-center cavitation inception margin
 */

export interface TidalTurbineInput {
  /** Rotor diameter D (m). */
  rotorDiameterM: number;
  /** Undisturbed upstream tidal current velocity U0 (m/s). */
  currentSpeedMPerS: number;
  /** Channel cross-sectional area A_channel (m^2; omit or Infinity for unconfined free stream). */
  channelAreaM2?: number;
  /** Far-wake velocity ratio alpha4 = u_wake / U0 in (0.05, 0.95) (default 1/3 optimal Betz/GC). */
  wakeVelocityRatio?: number;
  /** Drivetrain + generator conversion efficiency eta_dt (default 0.88). */
  drivetrainEfficiency?: number;
  /** Rotor tip-speed ratio lambda = Omega * R / U0 (default 4.5). */
  tipSpeedRatio?: number;
  /** Hub center submergence depth below mean sea surface h_hub (m, default rotorDiameterM). */
  hubDepthM?: number;
  /** Blade tip minimum pressure coefficient magnitude (-Cp_min, default 0.65). */
  bladeTipMinCpMagnitude?: number;
  /** Seawater density rho (kg/m^3, default 1025). */
  seawaterDensityKgM3?: number;
  /** Seawater vapor pressure Pv (Pa, default 1700 at 15 C). */
  vaporPressurePa?: number;
}

export interface TidalTurbineResult {
  /** Rotor swept area A_r (m^2). */
  rotorAreaM2: number;
  /** Channel blockage ratio B = A_r / A_c in [0, 0.7). */
  blockageRatio: number;
  /** Garrett-Cummins theoretical maximum Cp limit = (16/27) / (1 - B)^2. */
  garrettCumminsMaxCp: number;
  /** Far-downstream bypass velocity ratio beta4 = u_bypass / U0. */
  bypassVelocityRatio: number;
  /** Normalized axial flow velocity through rotor disk u_t / U0. */
  diskVelocityRatio: number;
  /** Actuator-disk hydrodynamic power coefficient Cp. */
  powerCoefficientCp: number;
  /** Actuator-disk thrust coefficient Ct. */
  thrustCoefficientCt: number;
  /** Hydrodynamic shaft power (kW). */
  hydrodynamicPowerKW: number;
  /** Net electrical output power (kW). */
  electricalPowerKW: number;
  /** Axial hydrodynamic thrust on support tower (kN). */
  axialThrustKN: number;
  /** Rotor rotational speed (rpm). */
  rotorSpeedRpm: number;
  /** Blade-tip relative resultant velocity (m/s). */
  tipRelativeSpeedMPerS: number;
  /** Blade-tip cavitation number sigma at top-dead-center (minimum hydrostatic head). */
  tipCavitationNumber: number;
  /** True if tipCavitationNumber > bladeTipMinCpMagnitude (cavitation-free). */
  cavitationFree: boolean;
}

const GRAVITY_M_PER_S2 = 9.80665;
const ATM_PRESSURE_PA = 101325;

/**
 * Computes exact Garrett & Cummins (2007) blocked-channel actuator-disk
 * hydrodynamics for blockage ratio B and far-wake velocity ratio alpha4.
 */
export function computeGarrettCumminsChannelLimit(
  blockageRatio: number,
  wakeVelocityRatio = 1 / 3,
): {
  garrettCumminsMaxCp: number;
  bypassVelocityRatio: number;
  diskVelocityRatio: number;
  powerCoefficientCp: number;
  thrustCoefficientCt: number;
} {
  if (blockageRatio < 0 || blockageRatio >= 0.7) {
    throw new Error('blockageRatio must be in [0, 0.7).');
  }
  if (wakeVelocityRatio <= 0.02 || wakeVelocityRatio >= 0.98) {
    throw new Error('wakeVelocityRatio must be in (0.02, 0.98).');
  }

  const garrettCumminsMaxCp = 16 / (27 * (1 - blockageRatio) ** 2);

  if (blockageRatio < 1e-9) {
    const diskVelocityRatio = 0.5 * (1 + wakeVelocityRatio);
    const thrustCoefficientCt = 1 - wakeVelocityRatio * wakeVelocityRatio;
    const powerCoefficientCp = diskVelocityRatio * thrustCoefficientCt;
    return {
      garrettCumminsMaxCp,
      bypassVelocityRatio: 1.0,
      diskVelocityRatio,
      powerCoefficientCp,
      thrustCoefficientCt,
    };
  }

  // Exact momentum + continuity quadratic for bypass velocity ratio beta4 > 1:
  // (1 - B) * beta4^2 - 2*(1 - alpha4) * beta4 + (1 - 2*alpha4 + B*alpha4^2) = 0
  const aQ = 1 - blockageRatio;
  const bQ = -2 * (1 - wakeVelocityRatio);
  const cQ =
    1 - 2 * wakeVelocityRatio + blockageRatio * wakeVelocityRatio * wakeVelocityRatio;
  const disc = Math.max(0, bQ * bQ - 4 * aQ * cQ);
  const bypassVelocityRatio = (-bQ + Math.sqrt(disc)) / (2 * aQ);

  const diskVelocityRatio =
    (wakeVelocityRatio * (bypassVelocityRatio - 1)) /
    (blockageRatio * (bypassVelocityRatio - wakeVelocityRatio));
  const thrustCoefficientCt =
    bypassVelocityRatio * bypassVelocityRatio - wakeVelocityRatio * wakeVelocityRatio;
  const powerCoefficientCp = diskVelocityRatio * thrustCoefficientCt;

  return {
    garrettCumminsMaxCp,
    bypassVelocityRatio,
    diskVelocityRatio,
    powerCoefficientCp,
    thrustCoefficientCt,
  };
}

/**
 * Analyzes a marine hydrokinetic tidal stream turbine including channel
 * blockage power augmentation, axial thrust, and blade-tip cavitation margin.
 */
export function analyzeTidalStreamTurbine(
  input: TidalTurbineInput,
): TidalTurbineResult {
  const wakeRatio = input.wakeVelocityRatio ?? 1 / 3;
  const etaDt = input.drivetrainEfficiency ?? 0.88;
  const tsr = input.tipSpeedRatio ?? 4.5;
  const hubDepthM = input.hubDepthM ?? input.rotorDiameterM;
  const minCpMag = input.bladeTipMinCpMagnitude ?? 0.65;
  const rho = input.seawaterDensityKgM3 ?? 1025;
  const pv = input.vaporPressurePa ?? 1700;

  if (
    input.rotorDiameterM <= 0 ||
    input.currentSpeedMPerS <= 0 ||
    tsr <= 0 ||
    etaDt <= 0 ||
    etaDt > 1 ||
    rho <= 0
  ) {
    throw new Error('Rotor diameter, current speed, TSR, density, and efficiency must be valid positive values.');
  }

  const radiusM = input.rotorDiameterM / 2;
  if (hubDepthM <= radiusM) {
    throw new Error('hubDepthM must exceed rotor radius so blade tips remain submerged.');
  }

  const rotorAreaM2 = Math.PI * radiusM * radiusM;
  const blockageRatio =
    input.channelAreaM2 && Number.isFinite(input.channelAreaM2)
      ? rotorAreaM2 / input.channelAreaM2
      : 0;
  if (blockageRatio >= 0.7) {
    throw new Error('Channel area must exceed rotor area / 0.7.');
  }

  const hydro = computeGarrettCumminsChannelLimit(blockageRatio, wakeRatio);
  const qDyn = 0.5 * rho * input.currentSpeedMPerS * input.currentSpeedMPerS;
  const hydrodynamicPowerKW =
    (qDyn * input.currentSpeedMPerS * rotorAreaM2 * hydro.powerCoefficientCp) / 1000;
  const electricalPowerKW = hydrodynamicPowerKW * etaDt;
  const axialThrustKN = (qDyn * rotorAreaM2 * hydro.thrustCoefficientCt) / 1000;

  const tipSpeedMPerS = tsr * input.currentSpeedMPerS;
  const rotorSpeedRpm = (tipSpeedMPerS / (2 * Math.PI * radiusM)) * 60;
  const axialDiskSpeedMPerS = hydro.diskVelocityRatio * input.currentSpeedMPerS;
  const tipRelativeSpeedMPerS = Math.hypot(tipSpeedMPerS, axialDiskSpeedMPerS);

  // Top-dead-center blade tip hydrostatic pressure & cavitation inception number
  const tipSubmergenceM = hubDepthM - radiusM;
  const pLocalTipPa = ATM_PRESSURE_PA + rho * GRAVITY_M_PER_S2 * tipSubmergenceM;
  const tipCavitationNumber =
    (pLocalTipPa - pv) / (0.5 * rho * tipRelativeSpeedMPerS * tipRelativeSpeedMPerS);
  const cavitationFree = tipCavitationNumber > minCpMag;

  return {
    rotorAreaM2,
    blockageRatio,
    garrettCumminsMaxCp: hydro.garrettCumminsMaxCp,
    bypassVelocityRatio: hydro.bypassVelocityRatio,
    diskVelocityRatio: hydro.diskVelocityRatio,
    powerCoefficientCp: hydro.powerCoefficientCp,
    thrustCoefficientCt: hydro.thrustCoefficientCt,
    hydrodynamicPowerKW,
    electricalPowerKW,
    axialThrustKN,
    rotorSpeedRpm,
    tipRelativeSpeedMPerS,
    tipCavitationNumber,
    cavitationFree,
  };
}
