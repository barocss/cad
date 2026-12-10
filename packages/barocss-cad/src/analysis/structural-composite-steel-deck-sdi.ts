/**
 * SDI C-2017 / AISC Composite Steel Metal Deck Floor Slab Solver
 *
 * Benchmarks RAM Structural System, Vulcraft & Steel Deck Institute (SDI C-2017):
 * - Stage 1 unshored wet-concrete construction deflection vs min(L/180, 19 mm) ponding cap
 * - Stage 2 composite slab positive flexural capacity phi*M_n (Whitney stress block)
 * - Stage 3 SDI/EC4 m-k longitudinal shear-bond capacity phi*V_n,bond
 * - Stage 4 cracked/uncracked transformed inertia I_avg, live deflection L/360 & floor frequency f_n
 */

export interface CompositeSteelDeckInput {
  /** Deck slab clear span L between supporting floor beams (m) */
  clearSpanM: number;
  /** Number of continuous spans for unshored construction deflection (1, 2, or 3; default 2) */
  numberOfSpans?: 1 | 2 | 3;
  /** Metal deck rib height h_r (mm, e.g. 51 mm = 2 in. or 76 mm = 3 in.) */
  deckRibHeightMm: number;
  /** Solid concrete topping thickness above top of deck flutes h_c (mm, e.g. 65) */
  concreteCoverAboveFluteMm: number;
  /** Bare steel deck cross-sectional area per meter width A_s (mm^2/m, e.g. 1150) */
  deckSteelAreaPerMMm2: number;
  /** Bare steel deck moment of inertia per meter width I_d (mm^4/m, e.g. 4.8e5) */
  deckBareInertiaPerMMm4: number;
  /** Bare deck centroid elevation above bottom flute y_sb (mm, defaults to h_r / 2) */
  deckCentroidFromBottomMm?: number;
  /** Metal deck yield strength F_y (MPa, default 275 for ASTM A653 Gr 40) */
  deckYieldStrengthMpa?: number;
  /** Concrete 28-day compressive strength f'_c (MPa, default 28) */
  concreteFcMpa?: number;
  /** Concrete unit density w_c (kg/m^3, default 2400 normalweight or 1840 lightweight) */
  concreteDensityKgPerM3?: number;
  /** Superimposed dead load (MEP, partitions, flooring) q_SD (kPa, default 1.5) */
  superimposedDeadLoadKpa?: number;
  /** Design office/floor occupancy live load q_L (kPa, default 3.8) */
  liveLoadKpa?: number;
  /** SDI/EC4 longitudinal shear-bond slope m (MPa, default 120) */
  shearBondSlopeMMpa?: number;
  /** SDI/EC4 longitudinal shear-bond intercept k (MPa, default 0.08) */
  shearBondInterceptKMpa?: number;
}

export interface CompositeSteelDeckResult {
  /** Overall composite slab depth h = h_r + h_c (mm) */
  totalSlabDepthMm: number;
  /** Slab self-weight (wet concrete + steel deck) (kPa) */
  slabSelfWeightKpa: number;
  /** Stage 1 unshored wet-concrete midspan deflection (mm) & SDI limit (mm) */
  unshoredWetDeflectionMm: number;
  unshoredDeflectionLimitMm: number;
  meetsUnshoredDeflection: boolean;
  /** Stage 2 factored positive moment demand M_u & capacity phi*M_n (kN*m/m) */
  factoredMomentDemandKnMPerM: number;
  factoredFlexuralCapacityKnMPerM: number;
  flexuralUtilization: number;
  /** Stage 3 factored support shear V_u & longitudinal shear-bond capacity phi*V_n,bond (kN/m) */
  factoredShearDemandKnPerM: number;
  factoredShearBondCapacityKnPerM: number;
  shearBondUtilization: number;
  /** Transformed cracked, uncracked & SDI average moments of inertia (10^6 mm^4/m, steel equiv) */
  crackedInertiaMm4PerM: number;
  uncrackedInertiaMm4PerM: number;
  averageDesignInertiaMm4PerM: number;
  /** Service superimposed live-load deflection (mm) & L/360 limit (mm) */
  liveLoadDeflectionMm: number;
  liveDeflectionLimitMm: number;
  meetsLiveDeflection: boolean;
  /** Fundamental bare-slab natural vertical vibration frequency f_n (Hz) */
  fundamentalFrequencyHz: number;
  /** True when unshored deflection, flexure, shear-bond, and live deflection all pass */
  allSdiChecksPass: boolean;
}

const STEEL_MODULUS_MPA = 200000;
const PHI_FLEXURE_SDI = 0.85;
const PHI_SHEAR_BOND = 0.75;

/**
 * Evaluates a composite steel metal deck concrete floor slab across construction
 * unshored deflection, positive flexure, m-k shear-bond, live deflection, and vibration.
 */
export function analyzeCompositeSteelDeckSdi(
  input: CompositeSteelDeckInput
): CompositeSteelDeckResult {
  const {
    clearSpanM: L,
    numberOfSpans = 2,
    deckRibHeightMm: hr,
    concreteCoverAboveFluteMm: hc,
    deckSteelAreaPerMMm2: as,
    deckBareInertiaPerMMm4: id,
    deckCentroidFromBottomMm: ysb = 0.5 * input.deckRibHeightMm,
    deckYieldStrengthMpa: fy = 275,
    concreteFcMpa: fc = 28,
    concreteDensityKgPerM3: wc = 2400,
    superimposedDeadLoadKpa: qSd = 1.5,
    liveLoadKpa: qL = 3.8,
    shearBondSlopeMMpa: mBond = 120,
    shearBondInterceptKMpa: kBond = 0.08,
  } = input;

  if (L <= 0 || hr <= 0 || hc <= 0 || as <= 0 || id <= 0 || fy <= 0 || fc <= 0 || wc <= 0 || qSd < 0 || qL < 0) {
    throw new Error('Span, deck dimensions, inertia, strengths, and loads must be valid');
  }

  const b = 1000; // 1.0 m design strip (mm)
  const lMm = L * 1000;
  const totalSlabDepthMm = hr + hc;
  const hAvgMm = hc + 0.5 * hr;

  // Wet concrete + bare steel deck self-weight (kPa = kN/m^2)
  const wetConcreteKpa = (hAvgMm / 1000) * ((wc * 9.80665) / 1000);
  const deckSteelKpa = (as / 1e6) * 77.0;
  const slabSelfWeightKpa = wetConcreteKpa + deckSteelKpa;

  // Stage 1: Unshored wet concrete deflection (SDI C-2017)
  // Load in N/mm on 1000 mm strip = kPa numerically! (1 kPa * 1000 mm = 1 N/mm)
  const cDelta = numberOfSpans === 1 ? 5 / 384 : numberOfSpans === 2 ? 0.0054 : 0.0069;
  const unshoredWetDeflectionMm =
    (cDelta * slabSelfWeightKpa * Math.pow(lMm, 4)) / (STEEL_MODULUS_MPA * id);
  const unshoredDeflectionLimitMm = Math.min(lMm / 180, 19.0);
  const meetsUnshoredDeflection = unshoredWetDeflectionMm <= unshoredDeflectionLimitMm;

  // Stage 2: Composite positive flexure (Whitney stress block)
  const dp = totalSlabDepthMm - ysb;
  const aBlock = Math.min(hc, (as * fy) / (0.85 * fc * b));
  const tForceN = Math.min(as * fy, 0.85 * fc * b * hc);
  const mnKnMPerM = (tForceN * (dp - 0.5 * aBlock)) / 1e6;
  const factoredFlexuralCapacityKnMPerM = PHI_FLEXURE_SDI * mnKnMPerM;

  const qFactoredKpa = 1.2 * (slabSelfWeightKpa + qSd) + 1.6 * qL;
  const factoredMomentDemandKnMPerM = (qFactoredKpa * L * L) / 8;
  const flexuralUtilization = factoredMomentDemandKnMPerM / factoredFlexuralCapacityKnMPerM;

  // Stage 3: SDI / EC4 m-k longitudinal shear-bond capacity
  const shearSpanMm = lMm / 4;
  const vnBondKnPerM = (b * dp * ((mBond * as) / (b * shearSpanMm) + kBond)) / 1000;
  const factoredShearBondCapacityKnPerM = PHI_SHEAR_BOND * vnBondKnPerM;
  const factoredShearDemandKnPerM = (qFactoredKpa * L) / 2;
  const shearBondUtilization = factoredShearDemandKnPerM / factoredShearBondCapacityKnPerM;

  // Stage 4: Transformed steel-equivalent cracked & uncracked inertia + live deflection & vibration
  const ecMpa = 0.043 * Math.pow(wc, 1.5) * Math.sqrt(fc);
  const nMod = STEEL_MODULUS_MPA / ecMpa;
  const bTrans = b / nMod;
  const ycc = (-as + Math.sqrt(as * as + 2 * bTrans * as * dp)) / bTrans;
  const crackedInertiaMm4PerM = (bTrans * Math.pow(ycc, 3)) / 3 + as * Math.pow(dp - ycc, 2) + id;

  const aConcTrans = bTrans * hAvgMm;
  const yConcTop = 0.5 * hAvgMm;
  const yUncracked = (aConcTrans * yConcTop + as * dp) / (aConcTrans + as);
  const uncrackedInertiaMm4PerM =
    (bTrans * Math.pow(hAvgMm, 3)) / 12 +
    aConcTrans * Math.pow(yUncracked - yConcTop, 2) +
    as * Math.pow(dp - yUncracked, 2) +
    id;

  const averageDesignInertiaMm4PerM = 0.5 * (crackedInertiaMm4PerM + uncrackedInertiaMm4PerM);

  const liveLoadDeflectionMm =
    ((5 / 384) * qL * Math.pow(lMm, 4)) / (STEEL_MODULUS_MPA * averageDesignInertiaMm4PerM);
  const liveDeflectionLimitMm = lMm / 360;
  const meetsLiveDeflection = liveLoadDeflectionMm <= liveDeflectionLimitMm;

  // Fundamental slab frequency f_n = (pi / (2*L^2)) * sqrt(EI / m)
  const eiNm2PerM = (STEEL_MODULUS_MPA * 1e6) * (averageDesignInertiaMm4PerM * 1e-12);
  const massKgPerM2 = ((slabSelfWeightKpa + qSd) * 1000) / 9.80665;
  const fundamentalFrequencyHz = (Math.PI / (2 * L * L)) * Math.sqrt(eiNm2PerM / massKgPerM2);

  const allSdiChecksPass =
    meetsUnshoredDeflection &&
    flexuralUtilization <= 1.0 &&
    shearBondUtilization <= 1.0 &&
    meetsLiveDeflection;

  return {
    totalSlabDepthMm,
    slabSelfWeightKpa,
    unshoredWetDeflectionMm,
    unshoredDeflectionLimitMm,
    meetsUnshoredDeflection,
    factoredMomentDemandKnMPerM,
    factoredFlexuralCapacityKnMPerM,
    flexuralUtilization,
    factoredShearDemandKnPerM,
    factoredShearBondCapacityKnPerM,
    shearBondUtilization,
    crackedInertiaMm4PerM,
    uncrackedInertiaMm4PerM,
    averageDesignInertiaMm4PerM,
    liveLoadDeflectionMm,
    liveDeflectionLimitMm,
    meetsLiveDeflection,
    fundamentalFrequencyHz,
    allSdiChecksPass,
  };
}
