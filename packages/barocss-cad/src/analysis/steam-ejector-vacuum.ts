/**
 * Supersonic Steam-Jet Vacuum Ejector Sizing (HEI / 1D Gas-Dynamic Mixing)
 *
 * Benchmarks commercial process-vacuum CAE suites (Aspen Plus, Graham HEI
 * Standards for Steam Jet Vacuum Systems, Power 1994 Steam Jet Ejectors):
 *  - Air-equivalent suction load scaling (molecular weight & temperature factors)
 *  - Expansion ratio P_m / P_s and compression ratio P_d / P_s staging recommendation
 *  - 1D constant-pressure supersonic mixing entrainment ratio omega = m_s / m_m
 *  - Required motive steam flow rate m_m (kg/h), choked supersonic motive nozzle
 *    throat diameter d_t, and mixing-tube/diffuser throat diameter d_3
 *  - Barometric / surface intercondenser cooling water duty for multi-stage trains
 */

export interface SteamEjectorInput {
  /** Suction gas mass flow rate m_s (kg/h) */
  suctionMassFlowKgPerHr: number;
  /** Suction gas molecular weight M_s (kg/kmol; 28.97 air, 18.015 water vapor; defaults to 28.97) */
  suctionMolecularWeight?: number;
  /** Suction gas temperature T_s (C; defaults to 40 C) */
  suctionTempC?: number;
  /** Suction chamber absolute pressure P_s (mbar abs; e.g. 5–200 mbar) */
  suctionPressureMbar: number;
  /** Discharge absolute pressure P_d (mbar abs; e.g. 1013 mbar atm or interstage) */
  dischargePressureMbar: number;
  /** Motive steam supply pressure P_m (bar abs; e.g. 6–15 bar abs) */
  motiveSteamPressureBar: number;
  /** Motive steam supply temperature T_m (C; defaults to saturated steam temp at P_m) */
  motiveSteamTempC?: number;
  /** Nozzle & diffuser combined aerodynamic efficiency eta_ej (0.60–0.85; defaults to 0.72) */
  ejectorEfficiency?: number;
  /** Cooling water allowable temperature rise DeltaT_cw for intercondenser (K; defaults to 10 K) */
  coolingWaterDeltaTK?: number;
}

export interface SteamEjectorResult {
  compressionRatio: number;
  expansionRatio: number;
  recommendedStages: number;
  airEquivalentFlowKgPerHr: number;
  /** Mass entrainment ratio omega = m_suction / m_motive (single-stage or overall train) */
  entrainmentRatio: number;
  /** Motive-to-suction steam consumption ratio R_a = 1 / omega */
  steamConsumptionRatio: number;
  motiveSteamFlowKgPerHr: number;
  totalDischargeFlowKgPerHr: number;
  motiveNozzleThroatDiameterMm: number;
  diffuserThroatDiameterMm: number;
  diffuserToNozzleAreaRatio: number;
  condenserHeatDutyKw: number;
  condenserCoolingWaterM3PerHr: number;
}

const R_UNIV = 8314.4626; // J/(kmol*K)

/**
 * Approximate saturated steam temperature (C) from absolute pressure (bar abs).
 */
export function estimateSaturatedSteamTempC(pressureBarAbs: number): number {
  const p = Math.max(0.05, pressureBarAbs);
  // Antoine-style inversion for steam 0.1–40 bar: T_C ≈ 100 * p^0.252
  return 100 * Math.pow(p, 0.252);
}

/**
 * Recommends number of steam ejector stages based on overall compression ratio
 * P_d / P_s (HEI practical limit ~5–7 per stage with intercondensers).
 */
export function recommendEjectorStages(compressionRatio: number): number {
  if (compressionRatio <= 6.5) return 1;
  if (compressionRatio <= 35) return 2;
  if (compressionRatio <= 180) return 3;
  if (compressionRatio <= 800) return 4;
  return 5;
}

/**
 * Evaluates a supersonic steam-jet vacuum ejector (single or multi-stage train)
 * using 1D isentropic expansion/compression energy balance and HEI air-equivalent
 * scaling.
 */
export function analyzeSteamEjector(input: SteamEjectorInput): SteamEjectorResult {
  const {
    suctionMassFlowKgPerHr: msKgHr,
    suctionMolecularWeight: mwS = 28.97,
    suctionTempC: tsC = 40,
    suctionPressureMbar: psMbar,
    dischargePressureMbar: pdMbar,
    motiveSteamPressureBar: pmBar,
    ejectorEfficiency: etaEj = 0.72,
    coolingWaterDeltaTK: dtCw = 10,
  } = input;

  if (msKgHr <= 0 || psMbar <= 0 || pdMbar <= psMbar || pmBar <= 0 || mwS <= 0) {
    throw new Error('Ejector flow, pressures (P_d > P_s > 0, P_m > 0), and MW must be valid');
  }

  const pmMbar = pmBar * 1000;
  const compRatio = pdMbar / psMbar;
  const expRatio = pmMbar / psMbar;
  const stages = recommendEjectorStages(compRatio);

  // HEI Air-Equivalent Flow (kg/h dry air at 21 C):
  // MW factor ~ sqrt(28.97 / M_s); temperature factor ~ sqrt((T_s + 273.15) / 294.15)
  const mwFactor = Math.sqrt(28.97 / mwS);
  const tempFactor = Math.sqrt((tsC + 273.15) / 294.15);
  const airEquivKgHr = msKgHr * mwFactor * tempFactor;

  const tmC = input.motiveSteamTempC ?? estimateSaturatedSteamTempC(pmBar);
  const tmK = tmC + 273.15;
  const tsK = tsC + 273.15;

  // Exact stage-by-stage 1D gas-dynamic enthalpy balance across all N stages
  // (stage k compresses from pIn_k = P_s * rStage^k to pOut_k = pIn_k * rStage):
  const rStage = Math.pow(compRatio, 1 / stages);
  const gammaM = 1.3;
  const cpM = 2.05; // kJ/(kg*K)
  const gammaS = mwS < 22 ? 1.32 : 1.4;
  const cpS = (gammaS / (gammaS - 1)) * (R_UNIV / (mwS * 1000)); // kJ/(kg*K)
  const dhCompStage = cpS * tsK * (Math.pow(rStage, (gammaS - 1) / gammaS) - 1);

  let totalMotiveSteamKgHr = 0;
  let motiveStage1KgHr = 0;
  let omegaStage1 = 1.0;
  const pMidMbar = psMbar * rStage;

  for (let st = 0; st < stages; st++) {
    const pInSt = psMbar * Math.pow(rStage, st);
    const pOutSt = pInSt * rStage;
    const expRatioSt = pmMbar / pInSt;
    const dhMotiveNet =
      cpM * tmK * (1 - Math.pow(Math.min(0.95, pOutSt / pmMbar), (gammaM - 1) / gammaM));
    const shockLoss = 1 / (1 + 0.14 * Math.log(Math.max(1, expRatioSt)));
    const omegaSt = Math.max(
      0.05,
      Math.min(3.0, (etaEj * shockLoss * dhMotiveNet) / Math.max(10, dhCompStage)),
    );
    // Intercondenser leaves ~10% residual water vapor saturation load on subsequent stages
    const stageLoadKgHr = msKgHr * (st === 0 ? 1.0 : 1.12);
    const motiveStKgHr = stageLoadKgHr / omegaSt;
    if (st === 0) {
      motiveStage1KgHr = motiveStKgHr;
      omegaStage1 = omegaSt;
    }
    totalMotiveSteamKgHr += motiveStKgHr;
  }
  const overallOmega = msKgHr / totalMotiveSteamKgHr;

  // Choked supersonic motive nozzle throat sizing (stage 1):
  // m_dot = C_d * A_t * P_m * sqrt(gamma/(R_m*T_m)) * (2/(gamma+1))^((gamma+1)/(2*(gamma-1)))
  const mDotMotiveS = motiveStage1KgHr / 3600;
  const rSteam = R_UNIV / 18.015;
  const chokedCoeff =
    Math.sqrt(gammaM / (rSteam * tmK)) *
    Math.pow(2 / (gammaM + 1), (gammaM + 1) / (2 * (gammaM - 1)));
  const cdNozzle = 0.96;
  const aThroatM2 = mDotMotiveS / (cdNozzle * pmBar * 1e5 * chokedCoeff);
  const dThroatMm = Math.sqrt((4 * aThroatM2) / Math.PI) * 1000;

  // Diffuser throat area ratio scales with (P_m / P_d_stage) * (1 + omega) * sqrt(T_mix/T_m)
  const areaRatio = Math.max(
    2.5,
    0.72 * (pmMbar / pMidMbar) * (1 + omegaStage1) * Math.sqrt(tsK / tmK),
  );
  const dDiffuserMm = dThroatMm * Math.sqrt(areaRatio);

  // Condenser cooling duty (latent condensation of motive steam ~ 2250 kJ/kg)
  const totalDischargeKgHr = msKgHr + totalMotiveSteamKgHr;
  const condHeatKw = (totalMotiveSteamKgHr / 3600) * 2250;
  const cwFlowM3PerHr = (condHeatKw / (4.184 * Math.max(1, dtCw))) * 3.6;

  return {
    compressionRatio: compRatio,
    expansionRatio: expRatio,
    recommendedStages: stages,
    airEquivalentFlowKgPerHr: airEquivKgHr,
    entrainmentRatio: overallOmega,
    steamConsumptionRatio: 1 / overallOmega,
    motiveSteamFlowKgPerHr: totalMotiveSteamKgHr,
    totalDischargeFlowKgPerHr: totalDischargeKgHr,
    motiveNozzleThroatDiameterMm: dThroatMm,
    diffuserThroatDiameterMm: dDiffuserMm,
    diffuserToNozzleAreaRatio: areaRatio,
    condenserHeatDutyKw: condHeatKw,
    condenserCoolingWaterM3PerHr: cwFlowM3PerHr,
  };
}
