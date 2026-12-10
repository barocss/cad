/**
 * Dam & Sheet-Pile Apron Seepage, Khosla Exit Gradient & Piping Safety Solver
 *
 * Benchmarks GeoStudio SEEP/W, Khosla (1936) & Lane (1935) Weighted Creep Theory:
 * - Khosla analytical exit hydraulic gradient G_E for flat concrete apron with downstream cutoff pile
 * - Terzaghi critical hydraulic gradient i_c = (G_s - 1) / (1 + e) & piping safety factor FS_piping
 * - Khosla residual uplift head fractions (phi_D, phi_E) & required concrete apron floor thickness
 * - Lane (1935) weighted creep ratio C_w = (L_h / 3 + L_v) / H vs soil-type safety threshold
 */

export interface SeepagePipingKhoslaInput {
  /** Impervious horizontal concrete apron length b (m) */
  apronLengthM: number;
  /** Downstream vertical sheet-pile cutoff embedment depth d (m) */
  downstreamCutoffDepthM: number;
  /** Optional upstream cutoff embedment depth d_u (m, default 0) for Lane creep length */
  upstreamCutoffDepthM?: number;
  /** Total net differential hydraulic head H across structure (m) */
  totalHydraulicHeadM: number;
  /** Foundation soil specific gravity of solids G_s (default 2.65) */
  soilSpecificGravityGs?: number;
  /** Foundation soil void ratio e (default 0.65) */
  soilVoidRatio?: number;
  /** Concrete specific gravity for uplift floor thickness sizing (default 2.40) */
  concreteSpecificGravity?: number;
  /** Minimum required piping safety factor (default 5.0 for fine sand / 4.0 coarse sand) */
  requiredPipingSafetyFactor?: number;
  /** Minimum required Lane weighted creep ratio C_w,min (default 6.0 for fine-to-medium sand) */
  requiredLaneCreepRatio?: number;
}

export interface SeepagePipingKhoslaResult {
  /** Khosla geometry parameters alpha = b / d and lambda = (1 + sqrt(1 + alpha^2)) / 2 */
  khoslaAlpha: number;
  khoslaLambda: number;
  /** Khosla exit hydraulic gradient G_E at downstream toe */
  exitHydraulicGradientGe: number;
  /** Terzaghi critical hydraulic gradient i_c = (G_s - 1) / (1 + e) */
  criticalHydraulicGradientIc: number;
  /** Factor of safety against piping / boiling FS_piping = i_c / G_E */
  pipingSafetyFactor: number;
  /** Residual uplift head fractions at downstream cutoff tip (phi_D) & inner apron junction (phi_E) */
  upliftFractionPileTipPhiD: number;
  upliftFractionApronInnerPhiE: number;
  /** Residual uplift pressure at inner apron junction (kPa) & required concrete thickness (m) */
  innerJunctionUpliftPressureKpa: number;
  requiredApronThicknessAtJunctionM: number;
  /** Lane weighted creep length L_w (m) and weighted creep ratio C_w = L_w / H */
  laneWeightedCreepLengthM: number;
  laneWeightedCreepRatio: number;
  /** True when both Khosla piping FS and Lane weighted creep ratio meet thresholds */
  isSeepageSafe: boolean;
}

const WATER_UNIT_WEIGHT_KN_PER_M3 = 9.81;

/**
 * Evaluates foundation seepage piping safety, Khosla exit gradient, residual apron uplift
 * pressures, and Lane weighted creep ratio for a weir/cofferdam with downstream cutoff.
 */
export function analyzeSeepagePipingKhosla(
  input: SeepagePipingKhoslaInput
): SeepagePipingKhoslaResult {
  const {
    apronLengthM: b,
    downstreamCutoffDepthM: d,
    upstreamCutoffDepthM: du = 0,
    totalHydraulicHeadM: H,
    soilSpecificGravityGs: gs = 2.65,
    soilVoidRatio: e = 0.65,
    concreteSpecificGravity: gc = 2.4,
    requiredPipingSafetyFactor: fsMin = 5.0,
    requiredLaneCreepRatio: cwMin = 6.0,
  } = input;

  if (
    b <= 0 ||
    d <= 0 ||
    du < 0 ||
    H <= 0 ||
    gs <= 1.0 ||
    e <= 0 ||
    gc <= 1.1 ||
    fsMin <= 0 ||
    cwMin <= 0
  ) {
    throw new Error('Apron geometry, cutoff depths, head, soil/concrete properties, and thresholds must be valid');
  }

  const khoslaAlpha = b / d;
  const khoslaLambda = 0.5 * (1 + Math.sqrt(1 + khoslaAlpha * khoslaAlpha));

  // Khosla exact exit hydraulic gradient G_E = (H / d) * (1 / (pi * sqrt(lambda)))
  const exitHydraulicGradientGe = (H / d) / (Math.PI * Math.sqrt(khoslaLambda));
  const criticalHydraulicGradientIc = (gs - 1) / (1 + e);
  const pipingSafetyFactor = criticalHydraulicGradientIc / exitHydraulicGradientGe;

  // Khosla exact residual uplift head fractions at downstream sheet-pile key points
  const upliftFractionPileTipPhiD =
    Math.acos((khoslaLambda - 1) / khoslaLambda) / Math.PI;
  const upliftFractionApronInnerPhiE =
    Math.acos((khoslaLambda - 2) / khoslaLambda) / Math.PI;

  const residualHeadInnerM = H * upliftFractionApronInnerPhiE;
  const innerJunctionUpliftPressureKpa = residualHeadInnerM * WATER_UNIT_WEIGHT_KN_PER_M3;
  // Static buoyancy equilibrium with 1.33 safety margin (Khosla standard)
  const requiredApronThicknessAtJunctionM = (1.33 * residualHeadInnerM) / (gc - 1);

  // Lane (1935) weighted creep path: L_w = L_h / 3 + L_v
  const laneWeightedCreepLengthM = b / 3 + 2 * (d + du);
  const laneWeightedCreepRatio = laneWeightedCreepLengthM / H;

  const isSeepageSafe =
    pipingSafetyFactor + 1e-9 >= fsMin && laneWeightedCreepRatio + 1e-9 >= cwMin;

  return {
    khoslaAlpha,
    khoslaLambda,
    exitHydraulicGradientGe,
    criticalHydraulicGradientIc,
    pipingSafetyFactor,
    upliftFractionPileTipPhiD,
    upliftFractionApronInnerPhiE,
    innerJunctionUpliftPressureKpa,
    requiredApronThicknessAtJunctionM,
    laneWeightedCreepLengthM,
    laneWeightedCreepRatio,
    isSeepageSafe,
  };
}
