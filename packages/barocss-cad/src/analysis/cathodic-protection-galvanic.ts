// #2417 Wave 27 Item 2: Galvanic Corrosion Risk (ASTM G82 / MIL-STD-889) & DNV-RP-B401 Sacrificial Anode CP

export type GalvanicAlloyId =
  | 'magnesium'
  | 'zinc'
  | 'al-6061'
  | 'carbon-steel'
  | 'cast-iron'
  | 'brass-c360'
  | 'copper'
  | 'bronze'
  | 'ss304-passive'
  | 'ss316-passive'
  | 'inconel-625'
  | 'titanium-gr5'
  | 'graphite-cfrp';

export type CorrosionEnvironment =
  | 'marine-seawater'
  | 'humid-industrial'
  | 'indoor-controlled';

export type GalvanicRiskLevel = 'compatible' | 'moderate-risk' | 'severe-risk';

/** Mid-range seawater galvanic potentials in Volts vs Ag/AgCl reference electrode (ASTM G82). */
const SEAWATER_POTENTIAL_V: Record<GalvanicAlloyId, number> = {
  magnesium: -1.55,
  zinc: -1.03,
  'al-6061': -0.79,
  'carbon-steel': -0.65,
  'cast-iron': -0.62,
  'brass-c360': -0.33,
  copper: -0.28,
  bronze: -0.26,
  'ss304-passive': -0.08,
  'ss316-passive': -0.05,
  'inconel-625': -0.02,
  'titanium-gr5': 0.0,
  'graphite-cfrp': 0.25,
};

const ENV_ALLOWABLE_DELTA_MV: Record<CorrosionEnvironment, number> = {
  'marine-seawater': 150,
  'humid-industrial': 250,
  'indoor-controlled': 500,
};

export interface GalvanicCoupleInput {
  readonly materialA: GalvanicAlloyId;
  readonly materialB: GalvanicAlloyId;
  /** Exposed wetted surface area of material A in cm^2 (default 100). */
  readonly areaACm2?: number;
  /** Exposed wetted surface area of material B in cm^2 (default 100). */
  readonly areaBCm2?: number;
  /** Service environment severity (default 'marine-seawater'). */
  readonly environment?: CorrosionEnvironment;
}

export interface GalvanicCoupleResult {
  readonly anodicMaterial: GalvanicAlloyId;
  readonly cathodicMaterial: GalvanicAlloyId;
  readonly potentialDifferenceMv: number;
  readonly allowableDeltaMv: number;
  readonly cathodeToAnodeAreaRatio: number;
  readonly areaRatioAccelerated: boolean;
  readonly riskLevel: GalvanicRiskLevel;
  readonly compatible: boolean;
}

export type SacrificialAnodeAlloy = 'al-zn-in' | 'zinc' | 'magnesium';

interface AnodeAlloyProps {
  readonly closedCircuitPotentialV: number; // vs Ag/AgCl
  readonly electrochemicalCapacityAhKg: number;
}

const ANODE_ALLOYS: Record<SacrificialAnodeAlloy, AnodeAlloyProps> = {
  'al-zn-in': { closedCircuitPotentialV: -1.05, electrochemicalCapacityAhKg: 2000 },
  zinc: { closedCircuitPotentialV: -1.03, electrochemicalCapacityAhKg: 780 },
  magnesium: { closedCircuitPotentialV: -1.5, electrochemicalCapacityAhKg: 1230 },
};

export interface SacrificialAnodeCpInput {
  /** Submerged steel surface area to protect A_c in m^2. */
  readonly protectedAreaM2: number;
  /** Design service life t_f in years (e.g. 20 years). */
  readonly designLifeYears: number;
  /** Sacrificial anode material (default 'al-zn-in'). */
  readonly anodeAlloy?: SacrificialAnodeAlloy;
  /** Mean coating breakdown factor f_cm in (0, 1] (default 0.15; 1.0 for bare steel). */
  readonly meanCoatingBreakdown?: number;
  /** Final coating breakdown factor f_cf in (0, 1] (default 0.30; 1.0 for bare steel). */
  readonly finalCoatingBreakdown?: number;
  /** Mean protective current density i_cm in A/m^2 (default 0.070 A/m^2 temperate seawater). */
  readonly meanCurrentDensityAm2?: number;
  /** Final protective current density i_cf in A/m^2 (default 0.090 A/m^2). */
  readonly finalCurrentDensityAm2?: number;
  /** Seawater electrical resistivity rho in Ohm*m (default 0.25 Ohm*m). */
  readonly electrolyteResistivityOhmM?: number;
  /** Individual anode net alloy mass m_a in kg. */
  readonly singleAnodeMassKg: number;
  /** Individual slender stand-off anode length L_a in meters. */
  readonly singleAnodeLengthM: number;
  /** Individual anode equivalent radius r_a in meters (e.g. C/(2*pi) for trapezoidal section). */
  readonly singleAnodeRadiusM: number;
  /** Anode utilization factor u (default 0.90 slender stand-off, 0.85 flush). */
  readonly utilizationFactor?: number;
  /** Protected steel target potential vs Ag/AgCl in Volts (default -0.80 V). */
  readonly protectedPotentialV?: number;
}

export interface SacrificialAnodeCpResult {
  readonly meanCurrentDemandA: number;
  readonly finalCurrentDemandA: number;
  readonly totalNetAnodeMassRequiredKg: number;
  readonly singleAnodeResistanceOhm: number;
  readonly singleAnodeCurrentOutputA: number;
  readonly anodeCountByMass: number;
  readonly anodeCountByFinalCurrent: number;
  readonly recommendedAnodeCount: number;
  readonly installedTotalAnodeMassKg: number;
  readonly achievedServiceLifeYears: number;
  readonly governedBy: 'mass' | 'final-current';
}

/**
 * Evaluates galvanic corrosion compatibility of two dissimilar conductive materials per
 * ASTM G82 seawater galvanic series and MIL-STD-889 potential/area-ratio rules.
 */
export function analyzeGalvanicCoupleRisk(
  input: GalvanicCoupleInput,
): GalvanicCoupleResult {
  const eA = SEAWATER_POTENTIAL_V[input.materialA];
  const eB = SEAWATER_POTENTIAL_V[input.materialB];
  const areaA = input.areaACm2 ?? 100;
  const areaB = input.areaBCm2 ?? 100;
  if (areaA <= 0 || areaB <= 0) throw new Error('Wetted areas must be positive.');

  const env = input.environment ?? 'marine-seawater';
  const allowableDeltaMv = ENV_ALLOWABLE_DELTA_MV[env];

  const aIsAnode = eA <= eB;
  const anodicMaterial = aIsAnode ? input.materialA : input.materialB;
  const cathodicMaterial = aIsAnode ? input.materialB : input.materialA;
  const anodeArea = aIsAnode ? areaA : areaB;
  const cathodeArea = aIsAnode ? areaB : areaA;

  const potentialDifferenceMv = Math.abs(eB - eA) * 1000;
  const cathodeToAnodeAreaRatio = cathodeArea / anodeArea;
  const areaRatioAccelerated = potentialDifferenceMv > 50 && cathodeToAnodeAreaRatio >= 10;

  let riskLevel: GalvanicRiskLevel;
  if (potentialDifferenceMv <= allowableDeltaMv && !areaRatioAccelerated) {
    riskLevel = 'compatible';
  } else if (potentialDifferenceMv <= allowableDeltaMv * 2 && !areaRatioAccelerated) {
    riskLevel = 'moderate-risk';
  } else {
    riskLevel = 'severe-risk';
  }

  return {
    anodicMaterial,
    cathodicMaterial,
    potentialDifferenceMv,
    allowableDeltaMv,
    cathodeToAnodeAreaRatio,
    areaRatioAccelerated,
    riskLevel,
    compatible: riskLevel === 'compatible',
  };
}

/**
 * Sizes a sacrificial-anode marine cathodic protection system per DNV-RP-B401:
 * mean/final current demand, required total anode mass, Dwight slender-anode resistance,
 * individual current output, governing anode count, and achieved design life.
 */
export function analyzeSacrificialAnodeCpDnv(
  input: SacrificialAnodeCpInput,
): SacrificialAnodeCpResult {
  if (
    input.protectedAreaM2 <= 0 ||
    input.designLifeYears <= 0 ||
    input.singleAnodeMassKg <= 0 ||
    input.singleAnodeLengthM <= 0 ||
    input.singleAnodeRadiusM <= 0
  ) {
    throw new Error('Protected area, design life, and anode dimensions/mass must be positive.');
  }

  const alloy = ANODE_ALLOYS[input.anodeAlloy ?? 'al-zn-in'];
  const fcm = input.meanCoatingBreakdown ?? 0.15;
  const fcf = input.finalCoatingBreakdown ?? 0.3;
  const icm = input.meanCurrentDensityAm2 ?? 0.07;
  const icf = input.finalCurrentDensityAm2 ?? 0.09;
  const rho = input.electrolyteResistivityOhmM ?? 0.25;
  const u = input.utilizationFactor ?? 0.9;
  const eProt = input.protectedPotentialV ?? -0.8;

  if (fcm <= 0 || fcf <= 0 || icm <= 0 || icf <= 0 || rho <= 0 || u <= 0 || u > 1) {
    throw new Error('Invalid coating breakdown, current density, resistivity, or utilization factor.');
  }
  const drivingVoltageV = eProt - alloy.closedCircuitPotentialV;
  if (drivingVoltageV <= 0) {
    throw new Error('Anode closed-circuit potential must be more negative than protectedPotentialV.');
  }

  const meanCurrentDemandA = input.protectedAreaM2 * fcm * icm;
  const finalCurrentDemandA = input.protectedAreaM2 * fcf * icf;

  // DNV-RP-B401 Eq. 7.4.1: M = I_cm * t_f * 8760 / (u * epsilon)
  const totalNetAnodeMassRequiredKg =
    (meanCurrentDemandA * input.designLifeYears * 8760) /
    (u * alloy.electrochemicalCapacityAhKg);

  // DNV Table 10-7 Dwight formula for slender stand-off anode (L >= 4*r)
  const lnTerm = Math.max(0.5, Math.log((4 * input.singleAnodeLengthM) / input.singleAnodeRadiusM) - 1);
  const singleAnodeResistanceOhm = (rho / (2 * Math.PI * input.singleAnodeLengthM)) * lnTerm;
  const singleAnodeCurrentOutputA = drivingVoltageV / singleAnodeResistanceOhm;

  const anodeCountByMass = Math.ceil(totalNetAnodeMassRequiredKg / input.singleAnodeMassKg);
  const anodeCountByFinalCurrent = Math.ceil(finalCurrentDemandA / singleAnodeCurrentOutputA);
  const recommendedAnodeCount = Math.max(anodeCountByMass, anodeCountByFinalCurrent);
  const governedBy: 'mass' | 'final-current' =
    anodeCountByFinalCurrent > anodeCountByMass ? 'final-current' : 'mass';

  const installedTotalAnodeMassKg = recommendedAnodeCount * input.singleAnodeMassKg;
  const achievedServiceLifeYears =
    (installedTotalAnodeMassKg * u * alloy.electrochemicalCapacityAhKg) /
    (meanCurrentDemandA * 8760);

  return {
    meanCurrentDemandA,
    finalCurrentDemandA,
    totalNetAnodeMassRequiredKg,
    singleAnodeResistanceOhm,
    singleAnodeCurrentOutputA,
    anodeCountByMass,
    anodeCountByFinalCurrent,
    recommendedAnodeCount,
    installedTotalAnodeMassKg,
    achievedServiceLifeYears,
    governedBy,
  };
}
