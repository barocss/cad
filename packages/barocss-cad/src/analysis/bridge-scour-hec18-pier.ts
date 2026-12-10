/**
 * FHWA HEC-18 Bridge Pier Local Scour, Contraction Scour & Riprap Countermeasure Solver
 *
 * Benchmarks HEC-RAS Bridge Scour & FHWA HEC-18 (5th Ed.) / HEC-23:
 * - Neill critical bed-incipient-motion velocity V_c (live-bed vs clear-water regime)
 * - CSU local pier scour equation with K1 (nose shape), K2 (skew angle) & K3 (bed condition)
 * - Laursen live-bed and clear-water contraction scour depth
 * - HEC-23 Isbash bridge pier riprap median stone diameter D_50 sizing
 */

export type PierNoseShape = 'square' | 'round' | 'circular' | 'sharp';
export type ScourBedCondition =
  | 'clear_water'
  | 'plane_bed'
  | 'small_dune'
  | 'medium_dune'
  | 'large_dune';
export type ScourTransportRegime = 'clear_water' | 'live_bed';

export interface BridgeScourHec18Input {
  /** Pier width normal to pier axis a (m) */
  pierWidthM: number;
  /** Pier length along pier axis L (m) */
  pierLengthM: number;
  /** Pier nose geometry for K1 factor */
  pierNoseShape: PierNoseShape;
  /** Flow angle of attack relative to pier axis theta (degrees, 0..90, default 0) */
  flowAttackAngleDeg?: number;
  /** Riverbed dune/plane condition for K3 factor (default 'plane_bed') */
  bedCondition?: ScourBedCondition;
  /** Approach flow depth immediately upstream of pier y_1 (m) */
  approachFlowDepthY1M: number;
  /** Approach mean flow velocity upstream of pier V_1 (m/s) */
  approachVelocityV1MPerS: number;
  /** Median bed sediment grain size D_50 (mm) */
  bedMedianGrainSizeD50Mm: number;
  /** Optional upstream main-channel bottom width W_1 (m) for contraction scour */
  upstreamChannelWidthW1M?: number;
  /** Optional contracted bridge opening width W_2 (m, <= W_1) for contraction scour */
  contractedBridgeWidthW2M?: number;
  /** Fraction of upstream main-channel flow passing through contracted opening Q2/Q1 (default 1.0) */
  contractionDischargeRatio?: number;
  /** Riprap stone specific gravity S_g (default 2.65) */
  riprapSpecificGravity?: number;
}

export interface BridgeScourHec18Result {
  /** Upstream approach Froude number Fr_1 */
  approachFroudeNumber: number;
  /** Neill critical incipient-motion velocity V_c (m/s) */
  criticalVelocityVcMPerS: number;
  /** Bed sediment transport regime ('clear_water' or 'live_bed') */
  transportRegime: ScourTransportRegime;
  /** HEC-18 CSU correction factors K1, K2, K3 */
  k1NoseFactor: number;
  k2SkewFactor: number;
  k3BedFactor: number;
  /** Local bridge pier scour depth y_s,pier (m) */
  localPierScourDepthM: number;
  /** Contraction scour depth y_s,cont (m, 0 if channel widths not provided) */
  contractionScourDepthM: number;
  /** Combined total design scour depth y_s,total = y_s,pier + y_s,cont (m) */
  totalScourDepthM: number;
  /** Scour depth normalized to pier width y_s,pier / a */
  pierScourToWidthRatio: number;
  /** HEC-23 Isbash required median riprap rock diameter D_50,riprap (mm) */
  requiredRiprapD50Mm: number;
}

const GRAVITY_M_PER_S2 = 9.80665;

const K1_BY_NOSE: Record<PierNoseShape, number> = {
  square: 1.1,
  round: 1.0,
  circular: 1.0,
  sharp: 0.9,
};

const K3_BY_BED: Record<ScourBedCondition, number> = {
  clear_water: 1.1,
  plane_bed: 1.1,
  small_dune: 1.1,
  medium_dune: 1.2,
  large_dune: 1.3,
};

/**
 * Evaluates bridge pier local scour (CSU equation), contraction scour (Laursen),
 * and HEC-23 Isbash riprap protection stone sizing per FHWA HEC-18.
 */
export function analyzeBridgeScourHec18(input: BridgeScourHec18Input): BridgeScourHec18Result {
  const {
    pierWidthM: a,
    pierLengthM: L,
    pierNoseShape,
    flowAttackAngleDeg = 0,
    bedCondition = 'plane_bed',
    approachFlowDepthY1M: y1,
    approachVelocityV1MPerS: v1,
    bedMedianGrainSizeD50Mm: d50Mm,
    upstreamChannelWidthW1M: w1,
    contractedBridgeWidthW2M: w2,
    contractionDischargeRatio = 1.0,
    riprapSpecificGravity: sg = 2.65,
  } = input;

  if (a <= 0 || L <= 0 || y1 <= 0 || v1 <= 0 || d50Mm <= 0 || sg <= 1.0) {
    throw new Error('Pier dimensions, flow depth, velocity, grain size, and rock Sg (> 1) must be positive');
  }
  if (flowAttackAngleDeg < 0 || flowAttackAngleDeg > 90) {
    throw new Error('Flow attack angle must lie in [0, 90] degrees');
  }

  const approachFroudeNumber = v1 / Math.sqrt(GRAVITY_M_PER_S2 * y1);
  const d50M = d50Mm / 1000;
  const criticalVelocityVcMPerS = 6.19 * Math.pow(y1, 1 / 6) * Math.pow(d50M, 1 / 3);
  const transportRegime: ScourTransportRegime =
    v1 >= criticalVelocityVcMPerS ? 'live_bed' : 'clear_water';

  // HEC-18 §7.2: when angle of attack > 5 deg, K1 defaults to 1.0 and K2 dominates
  const k1NoseFactor = flowAttackAngleDeg > 5 ? 1.0 : K1_BY_NOSE[pierNoseShape];
  const lOverACapped = Math.min(12, L / a);
  const thetaRad = (flowAttackAngleDeg * Math.PI) / 180;
  const k2SkewFactor = Math.pow(
    Math.cos(thetaRad) + lOverACapped * Math.sin(thetaRad),
    0.65
  );
  const k3BedFactor = K3_BY_BED[bedCondition];

  const rawPierScourM =
    y1 *
    2.0 *
    k1NoseFactor *
    k2SkewFactor *
    k3BedFactor *
    Math.pow(a / y1, 0.65) *
    Math.pow(approachFroudeNumber, 0.43);

  // HEC-18 §7.2 upper bound cap for round/circular aligned piers
  const maxCapM =
    pierNoseShape === 'round' || pierNoseShape === 'circular'
      ? (approachFroudeNumber <= 0.8 ? 2.4 : 3.0) * a * k2SkewFactor
      : Infinity;
  const localPierScourDepthM = Math.min(rawPierScourM, maxCapM);

  // Optional Laursen contraction scour
  let contractionScourDepthM = 0;
  if (w1 !== undefined && w2 !== undefined) {
    if (w1 <= 0 || w2 <= 0 || w2 > w1) {
      throw new Error('Channel widths must satisfy 0 < W2 <= W1');
    }
    if (w2 < w1) {
      if (transportRegime === 'live_bed') {
        const k1Exp = 0.64; // moderate suspended bed-material transport
        const y2 = y1 * Math.pow(contractionDischargeRatio, 6 / 7) * Math.pow(w1 / w2, k1Exp);
        contractionScourDepthM = Math.max(0, y2 - y1);
      } else {
        const q2 = contractionDischargeRatio * v1 * y1 * w1;
        const dmM = 1.25 * d50M;
        const y2 = Math.pow((0.025 * q2 * q2) / (Math.pow(dmM, 2 / 3) * w2 * w2), 3 / 7);
        contractionScourDepthM = Math.max(0, y2 - y1);
      }
    }
  }

  const totalScourDepthM = localPierScourDepthM + contractionScourDepthM;
  const pierScourToWidthRatio = localPierScourDepthM / a;

  // HEC-23 Isbash pier riprap median stone diameter D50
  const kpIsbash = pierNoseShape === 'square' ? 1.7 : 1.5;
  const requiredRiprapD50M =
    (0.692 * Math.pow(kpIsbash * v1, 2)) / ((sg - 1) * 2 * GRAVITY_M_PER_S2);
  const requiredRiprapD50Mm = requiredRiprapD50M * 1000;

  return {
    approachFroudeNumber,
    criticalVelocityVcMPerS,
    transportRegime,
    k1NoseFactor,
    k2SkewFactor,
    k3BedFactor,
    localPierScourDepthM,
    contractionScourDepthM,
    totalScourDepthM,
    pierScourToWidthRatio,
    requiredRiprapD50Mm,
  };
}
