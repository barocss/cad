/**
 * API 521 Elevated Flare Stack Sizing & Thermal Radiation Safety Analysis
 *
 * Benchmarks commercial refinery & petrochemical safety CAE suites (Aspen Flare
 * System Analyzer, Flaresim, API Std 521 / ISO 23251 Section 5.7):
 *  - Flare gas sonic velocity, tip exit velocity, Mach number, and flare tip diameter
 *  - Heat release Q_rel (MW), API 521 flame length L_f, and Brzustowski/API wind-tilt
 *    flame center displacement (DeltaX_c, DeltaY_c)
 *  - API 521 point-source radiant heat flux at grade q(r) = tau * F * Q / (4*pi*D^2)
 *    with atmospheric transmissivity tau
 *  - Maximum ground-level radiation flux and sterile exclusion radius for
 *    API 521 allowable exposure thresholds (e.g. 1.58, 4.73, 6.31 kW/m^2)
 */

export interface FlareRadiationInput {
  /** Relief gas mass flow rate m_dot (kg/s) */
  gasMassFlowKgPerS: number;
  /** Relief gas molecular weight M (kg/kmol; e.g. 16 methane, 44 propane) */
  gasMolecularWeight: number;
  /** Gas lower heating value LHV (MJ/kg; e.g. 46–50 MJ/kg hydrocarbons) */
  lowerHeatingValueMjPerKg: number;
  /** Relief gas temperature at flare tip T (C; defaults to 40 C) */
  gasTempC?: number;
  /** Gas heat capacity ratio gamma = Cp/Cv (defaults to 1.25) */
  gasGamma?: number;
  /** Flare stack elevation height H_stack (m) */
  stackHeightM: number;
  /** Flare tip exit diameter d_tip (m; sized from targetMach if omitted) */
  flareTipDiameterM?: number;
  /** Target exit Mach number when sizing tip diameter (API 521 <= 0.5 emergency, <= 0.2 continuous; defaults to 0.45) */
  targetExitMach?: number;
  /** Ambient crosswind speed U_w (m/s; defaults to 9.0 m/s) */
  windSpeedMPerS?: number;
  /** Radiant heat fraction F (typically 0.15–0.30; 0.20 methane, 0.25–0.30 heavier HC; defaults to 0.25) */
  radiantFractionF?: number;
  /** Atmospheric transmissivity tau (0.7–1.0; defaults to 0.90) */
  atmosphericTransmissivity?: number;
  /** Allowable ground-level design radiation limit K_allow (kW/m^2; API 521 4.73 kW/m^2 emergency personnel) */
  allowableRadiationKwPerM2?: number;
  /** Optional downwind receptor horizontal distance from stack base x_rec (m) */
  receptorDistanceM?: number;
}

export interface FlareRadiationResult {
  heatReleaseMw: number;
  sonicVelocityMPerS: number;
  flareTipDiameterM: number;
  exitVelocityMPerS: number;
  exitMachNumber: number;
  flameLengthM: number;
  flameTiltAngleFromVerticalDeg: number;
  flameCenterDownwindM: number;
  flameCenterElevationM: number;
  /** Maximum radiant heat flux anywhere at grade level (kW/m^2) directly under flame center */
  maxGroundRadiationKwPerM2: number;
  /** Radiant heat flux at receptorDistanceM downwind from stack base (kW/m^2) */
  receptorRadiationKwPerM2: number;
  /** Horizontal exclusion radius from stack base beyond which ground flux <= allowableRadiationKwPerM2 (m) */
  sterileExclusionRadiusM: number;
  passesMachLimit: boolean;
  passesGroundRadiationAtStackBase: boolean;
}

const R_UNIV = 8314.4626; // J/(kmol*K)
const P_ATM = 101325; // Pa

/**
 * Evaluates an elevated refinery/process flare stack per API Std 521:
 * exit Mach velocity, flame geometry & wind tilt, radiant heat flux at grade,
 * and sterile exclusion radius.
 */
export function analyzeElevatedFlareRadiation(
  input: FlareRadiationInput,
): FlareRadiationResult {
  const {
    gasMassFlowKgPerS: mDot,
    gasMolecularWeight: mw,
    lowerHeatingValueMjPerKg: lhv,
    gasTempC: tC = 40,
    gasGamma: gamma = 1.25,
    stackHeightM: hStack,
    targetExitMach = 0.45,
    windSpeedMPerS: uWind = 9.0,
    radiantFractionF: F = 0.25,
    atmosphericTransmissivity: tau = 0.9,
    allowableRadiationKwPerM2: kAllow = 4.73,
    receptorDistanceM = 50,
  } = input;

  if (mDot <= 0 || mw <= 0 || lhv <= 0 || hStack <= 0 || kAllow <= 0) {
    throw new Error('Flare flow, MW, LHV, stack height, and allowable radiation must be > 0');
  }

  const tK = tC + 273.15;
  const rSpec = R_UNIV / mw;
  const rhoGas = P_ATM / (rSpec * tK);
  const cSonic = Math.sqrt(gamma * rSpec * tK);

  // Volumetric exit flow rate (m^3/s)
  const qVol = mDot / rhoGas;

  let dTip: number;
  let uExit: number;
  if (input.flareTipDiameterM !== undefined && input.flareTipDiameterM > 0) {
    dTip = input.flareTipDiameterM;
    uExit = qVol / ((Math.PI * dTip * dTip) / 4);
  } else {
    uExit = targetExitMach * cSonic;
    const areaTip = qVol / uExit;
    dTip = Math.sqrt((4 * areaTip) / Math.PI);
  }
  const machExit = uExit / cSonic;

  // Heat release Q (MW = MJ/s)
  const qMw = mDot * lhv;
  const qKw = qMw * 1000;

  // API 521 empirical flame length correlation: L_f (m) = 0.0042 * (Q_W)^0.478 ≈ 2.2 * (Q_MW)^0.478
  // Check: Q = 100 MW = 1e8 W => 0.0042 * (1e8)^0.478 = 0.0042 * 6668 = 28.0 m (API 521 Fig. 9 = 27-30 m!)
  const flameLenM = 0.0042 * Math.pow(qMw * 1e6, 0.478);

  // Wind-tilt angle from vertical via momentum flux ratio R_u = U_wind / U_exit
  // API 521 / Brzustowski flame center at L_f/2 along tilted flame axis
  const tiltRad = Math.atan(Math.max(0, uWind) / Math.max(1e-3, uExit));
  const tiltDeg = (tiltRad * 180) / Math.PI;
  const dxCenter = 0.5 * flameLenM * Math.sin(tiltRad);
  const dyCenter = 0.5 * flameLenM * Math.cos(tiltRad);
  const hEff = hStack + dyCenter;

  // API 521 point-source radiation flux (kW/m^2) at horizontal downwind distance x from stack base:
  //   D^2 = (x - dxCenter)^2 + hEff^2
  //   q(x) = tau * F * Q_kW / (4 * pi * D^2)
  const radAtX = (xM: number): number => {
    const distSq = Math.pow(xM - dxCenter, 2) + hEff * hEff;
    return (tau * F * qKw) / (4 * Math.PI * distSq);
  };

  const maxGroundRad = radAtX(dxCenter);
  const receptorRad = radAtX(receptorDistanceM);

  // Required slant distance D_req = sqrt(tau * F * Q_kW / (4 * pi * K_allow))
  const dReqSq = (tau * F * qKw) / (4 * Math.PI * kAllow);
  const sterileRadiusM =
    dReqSq <= hEff * hEff ? 0 : dxCenter + Math.sqrt(dReqSq - hEff * hEff);

  return {
    heatReleaseMw: qMw,
    sonicVelocityMPerS: cSonic,
    flareTipDiameterM: dTip,
    exitVelocityMPerS: uExit,
    exitMachNumber: machExit,
    flameLengthM: flameLenM,
    flameTiltAngleFromVerticalDeg: tiltDeg,
    flameCenterDownwindM: dxCenter,
    flameCenterElevationM: hEff,
    maxGroundRadiationKwPerM2: maxGroundRad,
    receptorRadiationKwPerM2: receptorRad,
    sterileExclusionRadiusM: sterileRadiusM,
    passesMachLimit: machExit <= 0.55,
    passesGroundRadiationAtStackBase: radAtX(0) <= kAllow,
  };
}
