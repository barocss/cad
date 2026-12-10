/**
 * Hydropower Penstock Surge Tank Thoma Stability & Mass Oscillation Solver
 *
 * Benchmarks Bentley HAMMER, AFT Impulse & Chaudhry Applied Hydraulic Transients:
 * - Thoma (1910) critical stability area A_Thoma and safety factor check
 * - Frictionless natural mass-oscillation period T_s and undamped surge amplitude Z_*
 * - Calame-Gaden friction-damped peak upsurge approximation
 * - Exact RK4 nonlinear ODE integration of instantaneous full load rejection mass oscillation
 *   (with optional surge tank throttling orifice) for peak upsurge & downsurge elevations
 */

export interface HydraulicSurgeTankInput {
  /** Headrace pressure tunnel length L from reservoir to surge tank (m) */
  tunnelLengthM: number;
  /** Headrace tunnel cross-sectional area A_t (m^2) */
  tunnelAreaM2: number;
  /** Surge tank horizontal cross-sectional area A_s (m^2) */
  surgeTankAreaM2: number;
  /** Gross static reservoir head above turbine H_0 (m) */
  grossHeadM: number;
  /** Initial steady full-load turbine discharge Q_0 (m^3/s) */
  steadyFlowRateM3PerS: number;
  /** Steady-state headrace tunnel friction head loss h_f0 at Q_0 (m) */
  steadyTunnelFrictionLossM: number;
  /** Optional throttling orifice head loss at Q_0 entering surge tank (m, default 0) */
  orificeHeadLossAtQ0M?: number;
  /** Recommended Thoma stability safety factor (default 1.5) */
  thomaSafetyFactor?: number;
}

export interface HydraulicSurgeTankResult {
  /** Steady-state headrace tunnel flow velocity V_0 (m/s) */
  steadyTunnelVelocityMPerS: number;
  /** Net turbine head H_n = H_0 - h_f0 (m) */
  netHeadM: number;
  /** Thoma critical stability cross-sectional area A_Thoma (m^2) */
  thomaCriticalAreaM2: number;
  /** Stability area ratio A_s / A_Thoma */
  thomaStabilityRatio: number;
  /** True when A_s > A_Thoma (linearly stable) */
  thomaStable: boolean;
  /** True when A_s >= thomaSafetyFactor * A_Thoma */
  meetsRecommendedSafetyFactor: boolean;
  /** Undamped natural mass-oscillation period T_s (s) */
  naturalOscillationPeriodS: number;
  /** Frictionless full-load-rejection surge amplitude Z_* (m) */
  frictionlessSurgeAmplitudeM: number;
  /** Calame-Gaden dimensionless friction parameter p_0 = h_f0 / Z_* */
  calameGadenFrictionP0: number;
  /** Calame-Gaden analytical damped peak upsurge above static reservoir (m) */
  calameGadenPeakUpsurgeM: number;
  /** RK4 nonlinear ODE peak upsurge above static reservoir on full rejection (m) */
  nonlinearPeakUpsurgeM: number;
  /** RK4 nonlinear ODE peak downsurge below static reservoir on full rejection (m, negative) */
  nonlinearPeakDownsurgeM: number;
  /** Time to peak upsurge after instantaneous full load rejection (s) */
  timeToPeakUpsurgeS: number;
  /** Peak orifice throttling pressure head immediately at closure (m) */
  peakOrificeHeadM: number;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Integrates the coupled nonlinear surge tank mass-oscillation ODEs via 4th-order Runge-Kutta
 * for an instantaneous full load rejection (Q_turbine: Q_0 -> 0 at t = 0).
 */
export function simulateSurgeTankRejection(
  tunnelLengthM: number,
  tunnelAreaM2: number,
  surgeTankAreaM2: number,
  steadyFlowRateM3PerS: number,
  steadyTunnelFrictionLossM: number,
  orificeHeadLossAtQ0M = 0,
  numPeriods = 1.5,
  stepsPerPeriod = 360
): {
  peakUpsurgeM: number;
  peakDownsurgeM: number;
  timeToPeakUpsurgeS: number;
} {
  const periodS = 2 * Math.PI * Math.sqrt((tunnelLengthM * surgeTankAreaM2) / (GRAVITY_M_PER_S2 * tunnelAreaM2));
  const totalTime = numPeriods * periodS;
  const totalSteps = Math.max(200, Math.round(numPeriods * stepsPerPeriod));
  const dt = totalTime / totalSteps;

  const kTunnel = steadyTunnelFrictionLossM / (steadyFlowRateM3PerS * steadyFlowRateM3PerS);
  const kOrifice = orificeHeadLossAtQ0M / (steadyFlowRateM3PerS * steadyFlowRateM3PerS);
  const gAtOverL = (GRAVITY_M_PER_S2 * tunnelAreaM2) / tunnelLengthM;

  // Initial steady condition before rejection: Z(0) = -h_f0, Q(0) = Q_0
  let z = -steadyTunnelFrictionLossM;
  let q = steadyFlowRateM3PerS;

  let peakUpsurgeM = z;
  let peakDownsurgeM = z;
  let timeToPeakUpsurgeS = 0;

  const deriv = (zVal: number, qVal: number): [number, number] => {
    const dz = qVal / surgeTankAreaM2;
    const hf = kTunnel * qVal * Math.abs(qVal);
    const ho = kOrifice * qVal * Math.abs(qVal);
    const dq = gAtOverL * (-zVal - hf - ho);
    return [dz, dq];
  };

  for (let i = 1; i <= totalSteps; i++) {
    const [dz1, dq1] = deriv(z, q);
    const [dz2, dq2] = deriv(z + 0.5 * dt * dz1, q + 0.5 * dt * dq1);
    const [dz3, dq3] = deriv(z + 0.5 * dt * dz2, q + 0.5 * dt * dq2);
    const [dz4, dq4] = deriv(z + dt * dz3, q + dt * dq3);

    z += (dt / 6) * (dz1 + 2 * dz2 + 2 * dz3 + dz4);
    q += (dt / 6) * (dq1 + 2 * dq2 + 2 * dq3 + dq4);

    if (z > peakUpsurgeM) {
      peakUpsurgeM = z;
      timeToPeakUpsurgeS = i * dt;
    }
    if (z < peakDownsurgeM) {
      peakDownsurgeM = z;
    }
  }

  return { peakUpsurgeM, peakDownsurgeM, timeToPeakUpsurgeS };
}

/**
 * Analyzes hydropower surge tank Thoma stability, Calame-Gaden damping, and
 * RK4 nonlinear mass oscillation extremes under instantaneous full load rejection.
 */
export function analyzeHydraulicSurgeTank(
  input: HydraulicSurgeTankInput
): HydraulicSurgeTankResult {
  const {
    tunnelLengthM: L,
    tunnelAreaM2: At,
    surgeTankAreaM2: As,
    grossHeadM: H0,
    steadyFlowRateM3PerS: Q0,
    steadyTunnelFrictionLossM: hf0,
    orificeHeadLossAtQ0M = 0,
    thomaSafetyFactor = 1.5,
  } = input;

  if (L <= 0 || At <= 0 || As <= 0 || H0 <= 0 || Q0 <= 0 || hf0 <= 0 || thomaSafetyFactor <= 0) {
    throw new Error('All tunnel, tank, head, discharge, and friction parameters must be strictly positive');
  }
  if (hf0 >= H0) {
    throw new Error('Steady tunnel friction head loss hf0 must be strictly less than gross head H0');
  }
  if (orificeHeadLossAtQ0M < 0) {
    throw new Error('Orifice head loss must be >= 0');
  }

  const steadyTunnelVelocityMPerS = Q0 / At;
  const netHeadM = H0 - hf0;

  // Thoma critical stability area
  const thomaCriticalAreaM2 =
    (L * At * steadyTunnelVelocityMPerS * steadyTunnelVelocityMPerS) /
    (2 * GRAVITY_M_PER_S2 * hf0 * netHeadM);
  const thomaStabilityRatio = As / thomaCriticalAreaM2;
  const thomaStable = As > thomaCriticalAreaM2;
  const meetsRecommendedSafetyFactor = thomaStabilityRatio >= thomaSafetyFactor;

  const naturalOscillationPeriodS = 2 * Math.PI * Math.sqrt((L * As) / (GRAVITY_M_PER_S2 * At));
  const frictionlessSurgeAmplitudeM = Q0 * Math.sqrt(L / (GRAVITY_M_PER_S2 * At * As));
  const calameGadenFrictionP0 = hf0 / frictionlessSurgeAmplitudeM;
  const calameGadenPeakUpsurgeM =
    frictionlessSurgeAmplitudeM *
    Math.max(0, 1 - (2 / 3) * calameGadenFrictionP0 + (1 / 9) * calameGadenFrictionP0 * calameGadenFrictionP0);

  const sim = simulateSurgeTankRejection(
    L,
    At,
    As,
    Q0,
    hf0,
    orificeHeadLossAtQ0M
  );

  return {
    steadyTunnelVelocityMPerS,
    netHeadM,
    thomaCriticalAreaM2,
    thomaStabilityRatio,
    thomaStable,
    meetsRecommendedSafetyFactor,
    naturalOscillationPeriodS,
    frictionlessSurgeAmplitudeM,
    calameGadenFrictionP0,
    calameGadenPeakUpsurgeM,
    nonlinearPeakUpsurgeM: sim.peakUpsurgeM,
    nonlinearPeakDownsurgeM: sim.peakDownsurgeM,
    timeToPeakUpsurgeS: sim.timeToPeakUpsurgeS,
    peakOrificeHeadM: orificeHeadLossAtQ0M,
  };
}
