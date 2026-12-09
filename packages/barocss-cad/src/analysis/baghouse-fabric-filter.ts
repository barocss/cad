/**
 * Industrial Pulse-Jet Baghouse Fabric Dust Collector Sizing
 *
 * Benchmarks commercial industrial air-pollution control CAE suites (EPA APC
 * Cost Manual Ch. 1, Donaldson Torit, Perry's Chemical Engineers' Handbook):
 *  - Gross and net (N-1 offline compartment cleaning) Air-to-Cloth ratio (A/C)
 *  - Cylindrical filter bag count, cloth surface area, and modular compartment sizing
 *  - Darcy-Kozeny clean-fabric + linear dust-cake pressure drop model:
 *      DeltaP(t) = K_1 * V_f + K_2 * C_i * V_f^2 * t
 *  - Pulse-jet cleaning cycle interval t_clean for a target maximum DeltaP_max
 *  - Induced-draft (ID) fan shaft & electrical power and collection efficiency
 */

export interface BaghouseFilterInput {
  /** Volumetric dirty gas flow rate Q (m^3/s at operating temperature) */
  gasFlowRateM3PerS: number;
  /** Design net Air-to-Cloth ratio (m/min; typical 1.0–1.8 m/min for pulse-jet) */
  designAirToClothMPerMin: number;
  /** Filter bag outer diameter d_bag (mm; typical 120–160 mm; defaults to 150 mm) */
  bagDiameterMm?: number;
  /** Active filter bag length L_bag (m; typical 3.0–6.0 m; defaults to 4.5 m) */
  bagLengthM?: number;
  /** Total number of isolated compartments (N >= 2 allows 1 offline for maintenance/cleaning; defaults to 4) */
  numCompartments?: number;
  /** Number of compartments offline during cleaning/maintenance (defaults to 1) */
  offlineCompartments?: number;
  /** Inlet dust loading concentration C_i (g/m^3; e.g. 5–30 g/m^3) */
  inletDustLoadingGPerM3: number;
  /** Residual clean/conditioned fabric drag coefficient K_1 (Pa / (m/min); defaults to 250) */
  fabricResistanceK1PaPerMMin?: number;
  /** Specific dust cake resistance K_2 (Pa*s*m / g = Pa / ((g/m^2)*(m/min)); defaults to 2.2) */
  cakeResistanceK2?: number;
  /** Maximum allowable flange-to-flange operating pressure drop DeltaP_max (Pa; defaults to 1500 Pa) */
  maxPressureDropPa?: number;
  /** Structural housing / ductwork static pressure loss (Pa; defaults to 250 Pa) */
  housingStaticLossPa?: number;
  /** Induced-draft fan total efficiency eta_fan (defaults to 0.72) */
  fanEfficiency?: number;
  /** Collection efficiency fraction (typically 0.998–0.9999; defaults to 0.999) */
  collectionEfficiency?: number;
}

export interface BaghouseFilterResult {
  requiredNetClothAreaM2: number;
  singleBagAreaM2: number;
  bagsPerCompartment: number;
  totalBags: number;
  totalGrossClothAreaM2: number;
  actualNetClothAreaM2: number;
  grossAirToClothMPerMin: number;
  netAirToClothMPerMin: number;
  cleanFabricPressureDropPa: number;
  maxCakePressureDropPa: number;
  /** Time between pulse-jet cleaning cycles (min) before reaching maxPressureDropPa */
  cleaningCycleIntervalMin: number;
  averageOperatingPressureDropPa: number;
  totalSystemPressureDropPa: number;
  fanPowerKw: number;
  outletDustConcentrationMgPerM3: number;
  dustCollectedKgPerHr: number;
  passesPressureDropLimit: boolean;
}

/**
 * Sizes an industrial pulse-jet baghouse fabric dust collector: cloth area,
 * bag & compartment count, Darcy-Kozeny dust-cake pressure drop, pulse-jet
 * cleaning cycle interval, outlet emissions, and ID fan power.
 */
export function analyzeBaghouseFabricFilter(
  input: BaghouseFilterInput,
): BaghouseFilterResult {
  const {
    gasFlowRateM3PerS: Q,
    designAirToClothMPerMin: acDesign,
    bagDiameterMm = 150,
    bagLengthM = 4.5,
    numCompartments = 4,
    offlineCompartments = 1,
    inletDustLoadingGPerM3: ci,
    fabricResistanceK1PaPerMMin: k1 = 250,
    cakeResistanceK2: k2 = 2.2,
    maxPressureDropPa = 1500,
    housingStaticLossPa = 250,
    fanEfficiency = 0.72,
    collectionEfficiency = 0.999,
  } = input;

  if (Q <= 0 || acDesign <= 0 || bagDiameterMm <= 0 || bagLengthM <= 0 || ci <= 0) {
    throw new Error('Baghouse gas flow, A/C ratio, bag dimensions, and dust loading must be > 0');
  }
  if (numCompartments < 1 || offlineCompartments < 0 || offlineCompartments >= numCompartments) {
    throw new Error('offlineCompartments must be >= 0 and < numCompartments');
  }

  const qM3PerMin = Q * 60;
  const reqNetAreaM2 = qM3PerMin / acDesign;

  const singleBagAreaM2 = Math.PI * (bagDiameterMm / 1000) * bagLengthM;
  const activeComps = numCompartments - offlineCompartments;
  const bagsPerComp = Math.ceil(reqNetAreaM2 / (activeComps * singleBagAreaM2));
  const totalBags = bagsPerComp * numCompartments;

  const grossAreaM2 = totalBags * singleBagAreaM2;
  const actualNetAreaM2 = activeComps * bagsPerComp * singleBagAreaM2;

  const grossAc = qM3PerMin / grossAreaM2;
  const netAc = qM3PerMin / actualNetAreaM2;

  // Residual conditioned fabric pressure drop: DeltaP_clean = K_1 * V_f (m/min)
  const dpCleanPa = k1 * netAc;
  const dpCakeMaxPa = Math.max(0, maxPressureDropPa - dpCleanPa);

  // Dust cake build-up rate: areal dust mass W(t_min) = C_i (g/m^3) * V_f (m/min) * t_min (g/m^2)
  // DeltaP_cake(t) = K_2 * W(t) * V_f = K_2 * C_i * V_f^2 * t_min
  const cakeRatePaPerMin = k2 * ci * netAc * netAc;
  const cleanIntervalMin =
    dpCakeMaxPa > 0 ? dpCakeMaxPa / Math.max(1e-9, cakeRatePaPerMin) : 0;

  // Time-averaged filter bag pressure drop over sawtooth cleaning cycle
  const avgFilterDpPa = dpCleanPa + 0.5 * dpCakeMaxPa;
  const totalSystemDpPa = avgFilterDpPa + housingStaticLossPa;

  // ID fan shaft power (kW) = Q (m^3/s) * DeltaP (Pa) / (1000 * eta_fan)
  const fanPowerKw = (Q * totalSystemDpPa) / (1000 * Math.max(0.2, fanEfficiency));

  const outletMgPerM3 = ci * 1000 * (1 - collectionEfficiency);
  const dustCollectedKgPerHr = (Q * 3600 * ci * collectionEfficiency) / 1000;

  return {
    requiredNetClothAreaM2: reqNetAreaM2,
    singleBagAreaM2,
    bagsPerCompartment: bagsPerComp,
    totalBags,
    totalGrossClothAreaM2: grossAreaM2,
    actualNetClothAreaM2: actualNetAreaM2,
    grossAirToClothMPerMin: grossAc,
    netAirToClothMPerMin: netAc,
    cleanFabricPressureDropPa: dpCleanPa,
    maxCakePressureDropPa: dpCakeMaxPa,
    cleaningCycleIntervalMin: cleanIntervalMin,
    averageOperatingPressureDropPa: avgFilterDpPa,
    totalSystemPressureDropPa: totalSystemDpPa,
    fanPowerKw,
    outletDustConcentrationMgPerM3: outletMgPerM3,
    dustCollectedKgPerHr,
    passesPressureDropLimit: dpCleanPa < maxPressureDropPa && cleanIntervalMin >= 5,
  };
}
