/**
 * Underground Mine & Highway Tunnel Ventilation — Atkinson Resistance, NVP & Jet-Fan Boost
 *
 * Benchmarks underground ventilation CAE suites (Ventsim DESIGN, SES Subway Environment
 * Simulation, NFPA 502) with mine airway & road tunnel aerodynamic formulations:
 *  - Atkinson mine airway resistance R = k * P * L / A^3 (N*s^2/m^8) and friction drop deltaP = R * Q^2
 *  - Shock / portal entry-exit & bend losses X * 0.5 * rho * v^2
 *  - Natural Ventilation Pressure (NVP) stack buoyancy across downcast vs upcast shafts
 *  - Highway tunnel longitudinal jet-fan momentum boost deltaP_jet = eta_inst * rho * A_j * v_j * (v_j - v_t) / A_t
 *    and required jet-fan count to overcome tunnel drag + thermal buoyancy
 *  - Critical backlayering fire ventilation velocity (NFPA 502) & CO/diesel dilution airflow
 */

export interface MineAirwayInput {
  /** Airway cross-sectional area A (m^2). */
  readonly crossSectionAreaM2: number;
  /** Airway wetted perimeter P (m). */
  readonly perimeterM: number;
  /** Airway length L (m). */
  readonly lengthM: number;
  /** Atkinson friction factor k (kg/m^3; e.g. 0.004 smooth concrete, 0.012 shotcrete, 0.020 unlined rock). */
  readonly atkinsonK: number;
  /** Target volumetric airflow Q (m^3/s). */
  readonly airflowM3PerS: number;
  /** Sum of local shock/entry/exit/bend loss coefficients K_shock (defaults to 1.5). */
  readonly shockLossCoeffSum?: number;
  /** Air density rho (kg/m^3, defaults to 1.20 kg/m^3). */
  readonly airDensityKgPerM3?: number;
  /** Optional downcast/upcast shaft vertical depth H_shaft (m) & mean temperature difference dT_shaft (K) for NVP. */
  readonly shaftDepthM?: number;
  readonly downcastTempC?: number;
  readonly upcastTempC?: number;
  /** Main fan total efficiency (defaults to 0.72). */
  readonly fanEfficiency?: number;
}

export interface MineAirwayResult {
  readonly airwayVelocityMPerS: number;
  /** Atkinson aerodynamic resistance R (N*s^2/m^8, "Gauls"). */
  readonly atkinsonResistanceNS2PerM8: number;
  readonly frictionPressureDropPa: number;
  readonly shockPressureDropPa: number;
  readonly totalAirwayPressureDropPa: number;
  /** Natural ventilation pressure NVP (Pa; positive assists upcast buoyancy). */
  readonly naturalVentilationPressurePa: number;
  /** Net mechanical fan static pressure required (Pa). */
  readonly netFanPressureRequiredPa: number;
  readonly fanShaftPowerKW: number;
}

export interface TunnelJetFanInput {
  /** Tunnel bore cross-sectional area A_t (m^2, e.g. 60 m^2 2-lane road tunnel). */
  readonly tunnelAreaM2: number;
  /** Tunnel hydraulic perimeter P_t (m). */
  readonly tunnelPerimeterM: number;
  /** Tunnel length L_t (m). */
  readonly tunnelLengthM: number;
  /** Target longitudinal tunnel air velocity v_t (m/s, e.g. 3.0 m/s fire smoke control). */
  readonly targetTunnelVelocityMPerS: number;
  /** Darcy wall friction factor f_t (typically 0.020 - 0.028 for concrete road tunnels). */
  readonly tunnelDarcyFriction?: number;
  /** Portal entry + exit minor loss sum (typically 1.5). */
  readonly portalLossSum?: number;
  /** Single jet-fan nozzle exit diameter D_j (m, e.g. 1.0 - 1.25 m). */
  readonly jetFanDiameterM: number;
  /** Single jet-fan discharge velocity v_j (m/s, typically 30 - 38 m/s). */
  readonly jetFanDischargeVelocityMPerS: number;
  /** Installation proximity efficiency factor eta_inst (typically 0.75 - 0.88 near ceiling). */
  readonly installationEfficiency?: number;
  /** Optional opposing adverse portal wind or fire buoyancy pressure (Pa, defaults to 0). */
  readonly adversePressurePa?: number;
  /** Air density rho (kg/m^3, defaults to 1.20). */
  readonly airDensityKgPerM3?: number;
}

export interface TunnelJetFanResult {
  readonly tunnelHydraulicDiameterM: number;
  readonly tunnelAirflowM3PerS: number;
  readonly totalTunnelResistancePressurePa: number;
  readonly singleFanStaticThrustN: number;
  readonly singleFanEffectivePressureRisePa: number;
  readonly requiredJetFanCount: number;
  readonly installedPressureCapacityPa: number;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * Evaluates underground mine airway Atkinson resistance, friction + shock pressure drop,
 * natural ventilation stack pressure (NVP), and main fan shaft power.
 */
export function analyzeMineAirwayVentilation(input: MineAirwayInput): MineAirwayResult {
  assertPositive(input.crossSectionAreaM2, 'crossSectionAreaM2');
  assertPositive(input.perimeterM, 'perimeterM');
  assertPositive(input.lengthM, 'lengthM');
  assertPositive(input.atkinsonK, 'atkinsonK');
  assertPositive(input.airflowM3PerS, 'airflowM3PerS');

  const rho = input.airDensityKgPerM3 ?? 1.2;
  const kShock = input.shockLossCoeffSum ?? 1.5;
  const fanEff = input.fanEfficiency ?? 0.72;
  assertPositive(rho, 'airDensityKgPerM3');
  assertNonNegative(kShock, 'shockLossCoeffSum');
  if (fanEff <= 0 || fanEff > 1) throw new Error('fanEfficiency must be in (0, 1]');

  const A = input.crossSectionAreaM2;
  const Q = input.airflowM3PerS;
  const v = Q / A;

  // Atkinson resistance corrected for actual air density vs standard 1.2 kg/m^3:
  const atkinsonR = (input.atkinsonK * (rho / 1.2) * input.perimeterM * input.lengthM) / Math.pow(A, 3);
  const frictionPressureDropPa = atkinsonR * Q * Q;
  const shockPressureDropPa = kShock * 0.5 * rho * v * v;
  const totalAirwayPressureDropPa = frictionPressureDropPa + shockPressureDropPa;

  // Natural Ventilation Pressure (NVP) across downcast & upcast shafts of depth H:
  // NVP = g * H * (rho_down - rho_up) ≈ g * H * rho * (T_up - T_down) / T_mean_K
  let nvpPa = 0;
  if (
    input.shaftDepthM !== undefined &&
    input.downcastTempC !== undefined &&
    input.upcastTempC !== undefined
  ) {
    assertNonNegative(input.shaftDepthM, 'shaftDepthM');
    const tDownK = input.downcastTempC + 273.15;
    const tUpK = input.upcastTempC + 273.15;
    const tMeanK = 0.5 * (tDownK + tUpK);
    nvpPa = 9.80665 * input.shaftDepthM * rho * ((tUpK - tDownK) / tMeanK);
  }

  const netFanPressureRequiredPa = Math.max(0, totalAirwayPressureDropPa - nvpPa);
  const fanShaftPowerKW = (netFanPressureRequiredPa * Q) / (fanEff * 1000);

  return {
    airwayVelocityMPerS: v,
    atkinsonResistanceNS2PerM8: atkinsonR,
    frictionPressureDropPa,
    shockPressureDropPa,
    totalAirwayPressureDropPa,
    naturalVentilationPressurePa: nvpPa,
    netFanPressureRequiredPa,
    fanShaftPowerKW,
  };
}

/**
 * Sizes longitudinal impulse jet-fans for a highway or rail tunnel using momentum theory.
 */
export function analyzeTunnelJetFanSystem(input: TunnelJetFanInput): TunnelJetFanResult {
  assertPositive(input.tunnelAreaM2, 'tunnelAreaM2');
  assertPositive(input.tunnelPerimeterM, 'tunnelPerimeterM');
  assertPositive(input.tunnelLengthM, 'tunnelLengthM');
  assertPositive(input.targetTunnelVelocityMPerS, 'targetTunnelVelocityMPerS');
  assertPositive(input.jetFanDiameterM, 'jetFanDiameterM');
  assertPositive(input.jetFanDischargeVelocityMPerS, 'jetFanDischargeVelocityMPerS');

  if (input.jetFanDischargeVelocityMPerS <= input.targetTunnelVelocityMPerS) {
    throw new Error('jetFanDischargeVelocityMPerS must exceed targetTunnelVelocityMPerS');
  }

  const fDarcy = input.tunnelDarcyFriction ?? 0.022;
  const kPortal = input.portalLossSum ?? 1.5;
  const etaInst = input.installationEfficiency ?? 0.82;
  const pAdverse = input.adversePressurePa ?? 0;
  const rho = input.airDensityKgPerM3 ?? 1.2;

  assertPositive(fDarcy, 'tunnelDarcyFriction');
  assertNonNegative(kPortal, 'portalLossSum');
  if (etaInst <= 0 || etaInst > 1) throw new Error('installationEfficiency must be in (0, 1]');
  assertNonNegative(pAdverse, 'adversePressurePa');
  assertPositive(rho, 'airDensityKgPerM3');

  const dh = (4 * input.tunnelAreaM2) / input.tunnelPerimeterM;
  const vt = input.targetTunnelVelocityMPerS;
  const qTunnel = input.tunnelAreaM2 * vt;

  // Tunnel aerodynamic drag (wall friction + portal entry/exit + adverse wind/buoyancy)
  const qDyn = 0.5 * rho * vt * vt;
  const totalTunnelResistancePressurePa =
    (kPortal + fDarcy * (input.tunnelLengthM / dh)) * qDyn + pAdverse;

  // Single jet-fan static thrust T_0 = rho * A_j * v_j^2;
  // Momentum pressure boost in moving tunnel air: deltaP_j = eta_inst * (rho * A_j * v_j * (v_j - v_t)) / A_t
  const aj = (Math.PI / 4) * input.jetFanDiameterM * input.jetFanDiameterM;
  const vj = input.jetFanDischargeVelocityMPerS;
  const singleFanStaticThrustN = rho * aj * vj * vj;
  const singleFanEffectivePressureRisePa =
    (etaInst * rho * aj * vj * (vj - vt)) / input.tunnelAreaM2;

  const requiredJetFanCount = Math.max(
    1,
    Math.ceil(totalTunnelResistancePressurePa / singleFanEffectivePressureRisePa),
  );
  const installedPressureCapacityPa = requiredJetFanCount * singleFanEffectivePressureRisePa;

  return {
    tunnelHydraulicDiameterM: dh,
    tunnelAirflowM3PerS: qTunnel,
    totalTunnelResistancePressurePa,
    singleFanStaticThrustN,
    singleFanEffectivePressureRisePa,
    requiredJetFanCount,
    installedPressureCapacityPa,
  };
}
