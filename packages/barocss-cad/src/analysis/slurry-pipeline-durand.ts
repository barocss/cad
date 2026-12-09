/**
 * Heterogeneous Solid-Liquid Slurry Pipeline Transport (Durand-Condolios)
 *
 * Benchmarks commercial mining, dredging & mineral-processing slurry CAE suites
 * (Weir Minerals, GIW Slurry Hydraulics, PIPE-FLO Slurry, Wasp Solid-Liquid Flow):
 *  - Mixture density, slurry specific gravity S_m, and volumetric vs mass concentration
 *  - Durand-Condolios critical limit deposition velocity V_L = F_L * sqrt(2*g*D*(S_s - 1))
 *  - Settling velocity w_t & particle drag coefficient C_D (Schiller-Naumann / Stokes)
 *  - Durand two-phase heterogeneous slurry friction head loss:
 *      i_m = i_w * (1 + K * C_v * (g * D * (S_s - 1) / (V^2 * sqrt(C_D)))^1.5)
 *  - Slurry pump total dynamic head (TDH), hydraulic & shaft power, and settling safety margin
 */

export interface SlurryPipelineInput {
  /** Pipe internal diameter D (m; e.g. 0.25 m = 10") */
  pipeDiameterM: number;
  /** Pipeline total length L (m) */
  pipeLengthM: number;
  /** Static elevation rise from pump to discharge DeltaZ (m; defaults to 0) */
  elevationChangeM?: number;
  /** Slurry volumetric flow rate Q_m (m^3/s) */
  slurryFlowRateM3PerS: number;
  /** Volumetric concentration of solids C_v (0.01..0.50; e.g. 0.20 = 20% by volume) */
  solidsVolFractionCv: number;
  /** Solids specific gravity S_s = rho_s / rho_w (e.g. 2.65 quartz/sand, 4.5 iron ore) */
  solidsSpecificGravity: number;
  /** Representative d_50 median particle diameter (mm; e.g. 0.15–2.0 mm) */
  particleDiameterD50Mm: number;
  /** Carrier liquid density rho_w (kg/m^3; defaults to 1000 kg/m^3 water) */
  liquidDensityKgPerM3?: number;
  /** Carrier liquid dynamic viscosity mu_w (Pa*s; defaults to 0.001 Pa*s) */
  liquidViscosityPaS?: number;
  /** Pipe absolute roughness epsilon (mm; defaults to 0.045 mm commercial steel) */
  pipeRoughnessMm?: number;
  /** Slurry pump hydraulic efficiency eta_p (defaults to 0.72) */
  pumpEfficiency?: number;
}

export interface SlurryPipelineResult {
  slurryVelocityMPerS: number;
  solidsMassFractionCw: number;
  mixtureSpecificGravitySm: number;
  mixtureDensityKgPerM3: number;
  drySolidsThroughputTph: number;
  particleDragCoeffCD: number;
  durandFroudeFactorFL: number;
  /** Durand-Condolios critical deposition velocity V_L (m/s) */
  criticalDepositionVelocityMPerS: number;
  velocitySafetyRatio: number;
  clearWaterHeadGradientMPerM: number;
  slurryHeadGradientMPerM: number;
  frictionHeadLossM: number;
  totalDynamicHeadM: number;
  totalPressureDropKpa: number;
  pumpShaftPowerKw: number;
  passesNonSettlingCheck: boolean;
}

const G0 = 9.80665;

/**
 * Computes terminal settling velocity & particle drag coefficient C_D for a
 * sphere of diameter d_p in carrier fluid via Schiller-Naumann iteration.
 */
export function computeParticleDragCoeff(
  particleDiameterMm: number,
  solidsSpecificGravity: number,
  liquidDensityKgPerM3 = 1000,
  liquidViscosityPaS = 0.001,
): number {
  const dp = particleDiameterMm * 1e-3;
  const sMinus1 = Math.max(0.05, solidsSpecificGravity - 1);
  // Archimedes number Ar = d^3 * g * (S - 1) * rho^2 / mu^2
  const ar =
    (Math.pow(dp, 3) * G0 * sMinus1 * liquidDensityKgPerM3 * liquidDensityKgPerM3) /
    (liquidViscosityPaS * liquidViscosityPaS);
  // Schiller-Naumann / Haider-Levenspiel explicit Re_p estimate
  const reP = Math.pow(Math.sqrt(2.33 * Math.pow(ar, 0.018) - 1.53 * Math.pow(ar, -0.016)) + 1e-6, 13.3);
  // Cleaner robust iteration for Re_p: C_D * Re_p^2 = (4/3) * Ar
  let re = Math.max(0.01, Math.min(1e5, ar / 18));
  if (Number.isFinite(reP) && reP > 0 && reP < 1e6) {
    re = reP;
  }
  for (let i = 0; i < 15; i++) {
    const cd =
      re < 1000
        ? (24 / re) * (1 + 0.15 * Math.pow(re, 0.687))
        : 0.44;
    const nextRe = Math.sqrt(((4 / 3) * ar) / cd);
    re = 0.5 * (re + nextRe);
  }
  return re < 1000 ? (24 / re) * (1 + 0.15 * Math.pow(re, 0.687)) : 0.44;
}

/**
 * Durand-Condolios F_L factor as a function of d_50 (mm) and volumetric solids C_v.
 * Typically 0.85–1.35 for sand/mineral slurries (peaks around d_50 ~ 0.5–1.0 mm, C_v ~ 0.15–0.25).
 */
export function computeDurandFactorFL(d50Mm: number, cv: number): number {
  const d = Math.max(0.05, Math.min(5.0, d50Mm));
  const c = Math.max(0.02, Math.min(0.45, cv));
  // Smooth fit to Durand (1953) chart: rises from ~0.85 at fine 0.1 mm to ~1.34 at 1.0+ mm
  const sizeFactor = 1.34 * (1 - 0.42 * Math.exp(-3.2 * d));
  const concFactor = Math.min(1.05, 0.72 + 1.8 * c - 2.4 * c * c);
  return Math.max(0.65, Math.min(1.4, sizeFactor * concFactor));
}

/**
 * Evaluates a heterogeneous solid-liquid slurry pipeline using Durand-Condolios
 * critical deposition velocity, Durand two-phase friction gradient, and pump power.
 */
export function analyzeSlurryPipelineDurand(
  input: SlurryPipelineInput,
): SlurryPipelineResult {
  const {
    pipeDiameterM: D,
    pipeLengthM: L,
    elevationChangeM: dZ = 0,
    slurryFlowRateM3PerS: Q,
    solidsVolFractionCv: cv,
    solidsSpecificGravity: ss,
    particleDiameterD50Mm: d50Mm,
    liquidDensityKgPerM3: rhoW = 1000,
    liquidViscosityPaS: muW = 0.001,
    pipeRoughnessMm: epsMm = 0.045,
    pumpEfficiency: etaP = 0.72,
  } = input;

  if (D <= 0 || L <= 0 || Q <= 0 || cv <= 0 || cv >= 0.6 || ss <= 1.0 || d50Mm <= 0) {
    throw new Error('Slurry pipe dimensions, flow, Cv in (0, 0.6), Ss > 1, and d50 > 0 required');
  }

  const area = (Math.PI * D * D) / 4;
  const v = Q / area;

  const sm = 1 + cv * (ss - 1);
  const rhoM = sm * rhoW;
  const cw = (cv * ss) / sm;
  const drySolidsTph = (Q * cv * ss * rhoW * 3.6); // kg/s * 3.6 = t/h

  const cd = computeParticleDragCoeff(d50Mm, ss, rhoW, muW);
  const fl = computeDurandFactorFL(d50Mm, cv);
  const vLimit = fl * Math.sqrt(2 * G0 * D * (ss - 1));

  // Clear-water Darcy-Weisbach friction gradient i_w (m water / m pipe) via Swamee-Jain
  const reW = (rhoW * v * D) / muW;
  const relRough = (epsMm / 1000) / D;
  const fW =
    reW < 2300
      ? 64 / Math.max(1, reW)
      : 0.25 / Math.pow(Math.log10(relRough / 3.7 + 5.74 / Math.pow(reW, 0.9)), 2);
  const iw = (fW * v * v) / (2 * G0 * D);

  // Durand heterogeneous slurry correlation (K = 81):
  //   psi = (g * D * (S_s - 1)) / (V^2 * sqrt(C_D))
  //   i_m = i_w * (1 + 81 * C_v * psi^1.5)  (in m of clear water per m of pipe)
  const psi = (G0 * D * (ss - 1)) / (v * v * Math.sqrt(cd));
  const imWaterHead = iw * (1 + 81 * cv * Math.pow(psi, 1.5));

  // Express head losses in meters of slurry for pump TDH
  const imSlurryHead = imWaterHead / sm;
  const frictionHeadSlurryM = imSlurryHead * L;
  const tdhSlurryM = frictionHeadSlurryM + dZ;
  const totalDpKpa = (rhoM * G0 * tdhSlurryM) / 1000;

  // Pump shaft power (kW) = rho_m * g * Q * TDH_slurry / (1000 * eta_p)
  const shaftPowerKw = (rhoM * G0 * Q * Math.max(0, tdhSlurryM)) / (1000 * Math.max(0.2, etaP));

  return {
    slurryVelocityMPerS: v,
    solidsMassFractionCw: cw,
    mixtureSpecificGravitySm: sm,
    mixtureDensityKgPerM3: rhoM,
    drySolidsThroughputTph: drySolidsTph,
    particleDragCoeffCD: cd,
    durandFroudeFactorFL: fl,
    criticalDepositionVelocityMPerS: vLimit,
    velocitySafetyRatio: v / vLimit,
    clearWaterHeadGradientMPerM: iw,
    slurryHeadGradientMPerM: imWaterHead,
    frictionHeadLossM: frictionHeadSlurryM,
    totalDynamicHeadM: tdhSlurryM,
    totalPressureDropKpa: totalDpKpa,
    pumpShaftPowerKw: shaftPowerKw,
    passesNonSettlingCheck: v >= 1.1 * vLimit,
  };
}
