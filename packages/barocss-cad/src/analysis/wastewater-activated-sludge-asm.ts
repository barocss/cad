/**
 * Wastewater Activated Sludge Bioreactor & Secondary Clarifier Sizing Solver
 *
 * Benchmarks BioWin, GPS-X & Metcalf & Eddy Wastewater Engineering (Lawrence-McCarty):
 * - Monod steady-state effluent substrate S, minimum washout SRT & process safety factor
 * - Aeration basin volume V, Hydraulic Retention Time (HRT), F/M ratio & volumetric loading
 * - Observed yield Y_obs, Waste Activated Sludge (WAS) mass, and Return Activated Sludge (RAS) ratio
 * - Carbonaceous BOD + nitrification theoretical oxygen demand & secondary clarifier area/SLR
 */

export interface ActivatedSludgeInput {
  /** Influent wastewater volumetric flow rate Q (m^3/day) */
  influentFlowM3PerDay: number;
  /** Influent biodegradable BOD5 concentration S_0 (mg/L) */
  influentBodMgPerL: number;
  /** Influent Total Kjeldahl Nitrogen TKN concentration N_0 (mg/L, default 35) */
  influentTknMgPerL?: number;
  /** Design Solids Retention Time (mean cell residence time) SRT / theta_c (days) */
  designSrtDays: number;
  /** Design Mixed Liquor Volatile Suspended Solids MLVSS X (mg/L, e.g. 2800) */
  mixedLiquorVssMgPerL: number;
  /** Ratio of MLVSS to MLSS (default 0.80) */
  vssToTssRatio?: number;
  /** Secondary clarifier underflow RAS suspended solids X_R (mg/L TSS, e.g. 9000) */
  returnSludgeTssMgPerL: number;
  /** True biomass yield coefficient Y (mg VSS / mg BOD5, default 0.50) */
  yieldCoeffY?: number;
  /** Endogenous biomass decay coefficient k_d (1/day, default 0.06) */
  decayCoeffKdPerDay?: number;
  /** Maximum specific bacterial growth rate mu_max (1/day, default 3.0) */
  maxGrowthRateMuMaxPerDay?: number;
  /** Monod half-velocity substrate constant K_s (mg/L, default 60) */
  halfVelocityKsMgPerL?: number;
  /** Include full nitrification oxygen demand (4.57 kg O2 / kg N oxidized, default true) */
  includeNitrification?: boolean;
  /** Secondary clarifier design Surface Overflow Rate SOR (m^3 / (m^2 * day), default 24) */
  clarifierOverflowRateMPerDay?: number;
}

export interface ActivatedSludgeResult {
  /** Minimum biomass washout SRT theta_c,min (days) */
  minWashoutSrtDays: number;
  /** Biological process safety factor SF = SRT / SRT_min */
  srtSafetyFactor: number;
  /** True when SRT > SRT_min (stable biomass retention without washout) */
  avoidsWashout: boolean;
  /** Steady-state effluent soluble BOD5 concentration S (mg/L) */
  effluentSolubleBodMgPerL: number;
  /** Soluble BOD5 removal efficiency (0..1) */
  bodRemovalEfficiency: number;
  /** Observed net biomass yield Y_obs (mg VSS / mg BOD5) */
  observedYieldYobs: number;
  /** Mixed Liquor Total Suspended Solids MLSS (mg/L) */
  mixedLiquorTssMgPerL: number;
  /** Required aeration tank volume V (m^3) */
  aerationBasinVolumeM3: number;
  /** Hydraulic Retention Time HRT (hours) */
  hydraulicRetentionTimeHours: number;
  /** Food-to-Microorganism ratio F/M (kg BOD5 / (kg MLVSS * day)) */
  foodToMicroorganismRatio: number;
  /** Volumetric organic BOD loading rate (kg BOD5 / (m^3 * day)) */
  volumetricBodLoadingKgPerM3Day: number;
  /** Daily Waste Activated Sludge volatile solids P_X,vss (kg VSS/day) */
  wasteSludgeVssKgPerDay: number;
  /** Daily Waste Activated Sludge total solids P_X,tss (kg TSS/day) */
  wasteSludgeTssKgPerDay: number;
  /** Return Activated Sludge recycle ratio R = Q_RAS / Q */
  rasRecycleRatio: number;
  /** Return Activated Sludge flow rate Q_RAS (m^3/day) */
  rasFlowM3PerDay: number;
  /** Carbonaceous theoretical oxygen demand (kg O2/day) */
  carbonaceousOxygenDemandKgPerDay: number;
  /** Nitrification theoretical oxygen demand (kg O2/day) */
  nitrificationOxygenDemandKgPerDay: number;
  /** Total theoretical oxygen demand (kg O2/day) */
  totalOxygenDemandKgPerDay: number;
  /** Required secondary clarifier surface area (m^2) */
  clarifierAreaM2: number;
  /** Secondary clarifier Solids Loading Rate SLR (kg TSS / (m^2 * day)) */
  clarifierSolidsLoadingKgPerM2Day: number;
}

/**
 * Sizes a continuous-flow completely-mixed activated sludge (CMAS) aeration basin
 * and secondary clarifier using Lawrence-McCarty / Monod kinetics.
 */
export function analyzeActivatedSludgeProcess(
  input: ActivatedSludgeInput
): ActivatedSludgeResult {
  const {
    influentFlowM3PerDay: Q,
    influentBodMgPerL: s0,
    influentTknMgPerL: n0 = 35,
    designSrtDays: srt,
    mixedLiquorVssMgPerL: xVss,
    vssToTssRatio = 0.8,
    returnSludgeTssMgPerL: xR,
    yieldCoeffY: Y = 0.5,
    decayCoeffKdPerDay: kd = 0.06,
    maxGrowthRateMuMaxPerDay: muMax = 3.0,
    halfVelocityKsMgPerL: ks = 60,
    includeNitrification = true,
    clarifierOverflowRateMPerDay: sor = 24,
  } = input;

  if (
    Q <= 0 ||
    s0 <= 0 ||
    n0 < 0 ||
    srt <= 0 ||
    xVss <= 0 ||
    xR <= 0 ||
    Y <= 0 ||
    kd < 0 ||
    muMax <= kd ||
    ks <= 0 ||
    sor <= 0
  ) {
    throw new Error('Process flows, concentrations, kinetic constants, and SOR must be valid positive values');
  }
  if (vssToTssRatio <= 0 || vssToTssRatio > 1) {
    throw new Error('VSS/TSS ratio must lie in (0, 1]');
  }

  const mixedLiquorTssMgPerL = xVss / vssToTssRatio;
  if (xR <= mixedLiquorTssMgPerL) {
    throw new Error('Return sludge concentration X_R must exceed aeration tank MLSS');
  }

  const maxNetGrowthAtS0 = (muMax * s0) / (ks + s0) - kd;
  if (maxNetGrowthAtS0 <= 0) {
    throw new Error('Influent substrate S0 cannot sustain net biomass growth (mu < kd)');
  }
  const minWashoutSrtDays = 1 / maxNetGrowthAtS0;
  const srtSafetyFactor = srt / minWashoutSrtDays;
  const avoidsWashout = srt > minWashoutSrtDays;

  const denom = srt * (muMax - kd) - 1;
  const effluentSolubleBodMgPerL =
    avoidsWashout && denom > 0 ? Math.min(s0, (ks * (1 + kd * srt)) / denom) : s0;
  const bodRemovalEfficiency = (s0 - effluentSolubleBodMgPerL) / s0;

  const observedYieldYobs = Y / (1 + kd * srt);
  const bodRemovedKgPerDay = Q * (s0 - effluentSolubleBodMgPerL) * 1e-3;
  const wasteSludgeVssKgPerDay = observedYieldYobs * bodRemovedKgPerDay;
  const wasteSludgeTssKgPerDay = wasteSludgeVssKgPerDay / vssToTssRatio;

  const aerationBasinVolumeM3 = (wasteSludgeVssKgPerDay * 1000 * srt) / xVss;
  const hydraulicRetentionTimeHours = (aerationBasinVolumeM3 / Q) * 24;
  const foodToMicroorganismRatio =
    aerationBasinVolumeM3 > 1e-12 ? (Q * s0) / (aerationBasinVolumeM3 * xVss) : 0;
  const volumetricBodLoadingKgPerM3Day =
    aerationBasinVolumeM3 > 1e-12 ? (Q * s0 * 1e-3) / aerationBasinVolumeM3 : 0;

  const rasRecycleRatio = mixedLiquorTssMgPerL / (xR - mixedLiquorTssMgPerL);
  const rasFlowM3PerDay = rasRecycleRatio * Q;

  // Metcalf & Eddy Eq. 8-22: ultimate bCOD / BOD5 ~ 1 / 0.68, biomass COD = 1.42 kg O2 / kg VSS
  const carbonaceousOxygenDemandKgPerDay = Math.max(
    0,
    bodRemovedKgPerDay / 0.68 - 1.42 * wasteSludgeVssKgPerDay
  );
  const nitrogenAssimilatedKgPerDay = 0.12 * wasteSludgeVssKgPerDay;
  const nitrogenOxidizedKgPerDay = includeNitrification
    ? Math.max(0, Q * n0 * 1e-3 - nitrogenAssimilatedKgPerDay)
    : 0;
  const nitrificationOxygenDemandKgPerDay = 4.57 * nitrogenOxidizedKgPerDay;
  const totalOxygenDemandKgPerDay =
    carbonaceousOxygenDemandKgPerDay + nitrificationOxygenDemandKgPerDay;

  const clarifierAreaM2 = Q / sor;
  const clarifierSolidsLoadingKgPerM2Day =
    ((1 + rasRecycleRatio) * Q * mixedLiquorTssMgPerL * 1e-3) / clarifierAreaM2;

  return {
    minWashoutSrtDays,
    srtSafetyFactor,
    avoidsWashout,
    effluentSolubleBodMgPerL,
    bodRemovalEfficiency,
    observedYieldYobs,
    mixedLiquorTssMgPerL,
    aerationBasinVolumeM3,
    hydraulicRetentionTimeHours,
    foodToMicroorganismRatio,
    volumetricBodLoadingKgPerM3Day,
    wasteSludgeVssKgPerDay,
    wasteSludgeTssKgPerDay,
    rasRecycleRatio,
    rasFlowM3PerDay,
    carbonaceousOxygenDemandKgPerDay,
    nitrificationOxygenDemandKgPerDay,
    totalOxygenDemandKgPerDay,
    clarifierAreaM2,
    clarifierSolidsLoadingKgPerM2Day,
  };
}
