/**
 * Multi-Stage Flash (MSF) Thermal Desalination Plant Sizing
 *
 * Benchmarks commercial thermal desalination CAE suites (Aspen Plus, IAEA DEEP,
 * El-Dessouky & Ettouney Fundamentals of Salt Water Desalination):
 *  - Brine-recirculation MSF plant mass, salinity, and thermal energy balance
 *  - Stage-by-stage flash temperature drop DeltaT_stage = (TBT - T_b,N) / N
 *  - Brine recirculation-to-distillate mass ratio M_r / M_d
 *  - Gain Output Ratio (GOR = M_d / M_steam) and Performance Ratio
 *  - Specific thermal energy consumption (kJ/kg distillate) and brine heater duty
 *  - Heat-recovery + heat-rejection condenser surface area (m^2)
 */

export interface MsfDesalinationInput {
  /** Fresh distillate water production capacity M_d (m^3/day; e.g. 20,000–50,000 m^3/day) */
  distillateCapacityM3PerDay: number;
  /** Number of total flashing stages N (typically 18–26; defaults to 22) */
  numTotalStages?: number;
  /** Number of heat-rejection stages N_j (typically 2–3; defaults to 3) */
  numRejectionStages?: number;
  /** Top Brine Temperature TBT leaving brine heater (C; typically 90–115 C; defaults to 110 C) */
  topBrineTempC?: number;
  /** Last-stage brine blowdown temperature T_b,N (C; typically 38–42 C; defaults to 40 C) */
  lastStageBrineTempC?: number;
  /** Intake seawater temperature T_cw (C; defaults to 28 C) */
  seawaterTempC?: number;
  /** Intake seawater salinity X_f (ppm TDS; defaults to 42000 ppm Gulf seawater) */
  feedSalinityPpm?: number;
  /** Maximum brine blowdown salinity limit X_b (ppm TDS; typically 65000–70000 ppm; defaults to 68000) */
  blowdownSalinityPpm?: number;
  /** Heating steam saturation temperature T_s in brine heater (C; must exceed TBT; defaults to TBT + 8 C) */
  heatingSteamTempC?: number;
  /** Boiling point elevation + non-equilibrium allowance per stage (K; defaults to 1.8 K) */
  stageTempLossK?: number;
  /** Condenser overall heat transfer coefficient U_c (kW/(m^2*K); defaults to 2.4) */
  condenserUValueKwPerM2K?: number;
  /** Brine heater overall heat transfer coefficient U_h (kW/(m^2*K); defaults to 2.2) */
  brineHeaterUValueKwPerM2K?: number;
}

export interface MsfDesalinationResult {
  distillateMassFlowKgPerS: number;
  numRecoveryStages: number;
  numRejectionStages: number;
  stageTempDropK: number;
  brineRecirculationRatio: number;
  brineRecirculationFlowKgPerS: number;
  makeupFeedFlowKgPerS: number;
  brineBlowdownFlowKgPerS: number;
  brineHeaterInletTempC: number;
  brineHeaterDutyMw: number;
  heatingSteamFlowKgPerS: number;
  /** Gain Output Ratio GOR = M_d / M_steam (typical 7–10 for modern MSF) */
  gainOutputRatio: number;
  /** Specific thermal energy consumption (kJ per kg distillate) */
  specificThermalEnergyKjPerKg: number;
  brineHeaterAreaM2: number;
  totalCondenserAreaM2: number;
  specificHeatTransferAreaM2PerKgS: number;
}

/**
 * Evaluates a brine-recirculation Multi-Stage Flash (MSF) thermal desalination plant
 * for Gain Output Ratio (GOR), recirculation ratio, brine heater steam duty, and
 * heat-transfer surface area.
 */
export function analyzeMsfDesalination(
  input: MsfDesalinationInput,
): MsfDesalinationResult {
  const {
    distillateCapacityM3PerDay: capM3Day,
    numTotalStages: N = 22,
    numRejectionStages: Nj = 3,
    topBrineTempC: tbt = 110,
    lastStageBrineTempC: tbn = 40,
    seawaterTempC: tcw = 28,
    feedSalinityPpm: xf = 42000,
    blowdownSalinityPpm: xb = 68000,
    stageTempLossK: bpeNea = 1.8,
    condenserUValueKwPerM2K: uc = 2.4,
    brineHeaterUValueKwPerM2K: uh = 2.2,
  } = input;

  if (capM3Day <= 0 || N <= Nj || Nj < 1 || tbt <= tbn || tbn <= tcw || xb <= xf) {
    throw new Error('MSF capacity, stage counts (N > Nj), temperatures (TBT > T_bN > T_cw), and salinities (X_b > X_f) must be valid');
  }

  const ts = input.heatingSteamTempC ?? tbt + 8;
  if (ts <= tbt + 1) {
    throw new Error('Heating steam temperature must exceed TBT by at least 1 C');
  }

  const nRec = N - Nj;
  const mdKgS = (capM3Day * 1000) / 86400; // fresh distillate kg/s

  // Salt & mass balance: M_f * X_f = M_b * X_b, M_f = M_d + M_b
  const mbKgS = (mdKgS * xf) / (xb - xf);
  const mfKgS = mdKgS + mbKgS;

  // Brine specific heat ~ 4.02 kJ/(kg*K), average latent heat of vaporization ~ 2320 kJ/kg
  const cpBrine = 4.02;
  const hfgAvg = 2320;
  const hfgSteam = 2210; // latent heat of LP heating steam ~118 C

  const totalFlashRangeK = tbt - tbn;
  const dtStage = totalFlashRangeK / N;

  // Brine recirculation ratio M_r / M_d = h_fg,avg / (c_p * (TBT - T_b,N))
  // Exact flash cascade: M_d = M_r * (1 - (1 - cp*dtStage/hfg)^N)
  const stageFlashFrac = (cpBrine * dtStage) / hfgAvg;
  const overallFlashFrac = 1 - Math.pow(1 - stageFlashFrac, N);
  const recircRatio = 1 / overallFlashFrac;
  const mrKgS = mdKgS * recircRatio;

  // Temperature of recycled brine entering brine heater after N_rec heat-recovery stages:
  // Recirculating brine enters recovery section at T_b,N and warms by N_rec * dtStage (minus approach TTD)
  const recoveryRiseK = nRec * dtStage;
  const tBhIn = tbn + recoveryRiseK;
  // Wait: in MSF brine-recirculation, heat recovery warms M_r from T_bN to (T_bN + N_rec * dtStage - TTD_loss)
  // Actually the brine heater raises M_r across (N_j * dtStage + BPE/NEA_loss) = (TBT - T_bh_in)
  const tBhInActual = Math.min(tbt - 2.0, tBhIn - 0.5 * bpeNea);
  const dtBrineHeater = tbt - tBhInActual;

  const qBhKw = mrKgS * cpBrine * dtBrineHeater;
  const mSteamKgS = qBhKw / hfgSteam;
  const gor = mdKgS / mSteamKgS;
  const specThermalKjPerKg = qBhKw / mdKgS;

  // Brine heater LMTD and area
  const dt1H = ts - tBhInActual;
  const dt2H = ts - tbt;
  const lmtdH =
    Math.abs(dt1H - dt2H) < 1e-6 ? dt1H : (dt1H - dt2H) / Math.log(dt1H / dt2H);
  const areaBhM2 = qBhKw / (uh * lmtdH);

  // Condenser LMTD across recovery & rejection stages
  const ttdRec = Math.max(1.5, dtBrineHeater - Nj * dtStage);
  const dt1C = ttdRec + dtStage;
  const dt2C = ttdRec;
  const lmtdC =
    Math.abs(dt1C - dt2C) < 1e-6 ? dt1C : (dt1C - dt2C) / Math.log(dt1C / dt2C);
  const qCondTotalKw = mdKgS * hfgAvg;
  const areaCondM2 = qCondTotalKw / (uc * lmtdC);

  return {
    distillateMassFlowKgPerS: mdKgS,
    numRecoveryStages: nRec,
    numRejectionStages: Nj,
    stageTempDropK: dtStage,
    brineRecirculationRatio: recircRatio,
    brineRecirculationFlowKgPerS: mrKgS,
    makeupFeedFlowKgPerS: mfKgS,
    brineBlowdownFlowKgPerS: mbKgS,
    brineHeaterInletTempC: tBhInActual,
    brineHeaterDutyMw: qBhKw / 1000,
    heatingSteamFlowKgPerS: mSteamKgS,
    gainOutputRatio: gor,
    specificThermalEnergyKjPerKg: specThermalKjPerKg,
    brineHeaterAreaM2: areaBhM2,
    totalCondenserAreaM2: areaCondM2,
    specificHeatTransferAreaM2PerKgS: (areaBhM2 + areaCondM2) / mdKgS,
  };
}
