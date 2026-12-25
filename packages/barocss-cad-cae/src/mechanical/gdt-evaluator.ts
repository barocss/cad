// Wave 10 Item 3 (#2304): ASME Y14.5-2018 / ISO 1101 GD&T Virtual Condition, MMC/LMC Bonus
// Tolerance, True-Position Pattern & Composite FRTZF (2D Kabsch + Minimax) Evaluator.

import { assertAllFiniteFields } from '../internal/validation.js';

export type GdtFeatureKind = 'internal' | 'external';

export type GdtMaterialModifier = 'MMC' | 'LMC' | 'RFS';

export interface GdtFeatureSizeSpec {
  readonly featureKind: GdtFeatureKind;
  /** Nominal diameter / width in mm. */
  readonly nominalSizeMM: number;
  /** Upper size deviation (mm, e.g. +0.20). */
  readonly upperDevMM: number;
  /** Lower size deviation (mm, e.g. -0.10). */
  readonly lowerDevMM: number;
  /** Stated geometric tolerance diameter t_geo at MMC/LMC/RFS (mm). */
  readonly geometricToleranceMM: number;
  readonly modifier: GdtMaterialModifier;
}

export interface GdtVirtualConditionResult {
  readonly featureKind: GdtFeatureKind;
  readonly modifier: GdtMaterialModifier;
  readonly minSizeMM: number;
  readonly maxSizeMM: number;
  readonly sizeToleranceBandMM: number;
  readonly mmcSizeMM: number;
  readonly lmcSizeMM: number;
  /** Virtual Condition (VC) boundary diameter in mm (worst-case mating/functional envelope). */
  readonly virtualConditionMM: number;
  /** Resultant Condition (RC) opposite worst-case boundary diameter in mm. */
  readonly resultantConditionMM: number;
  /** Guaranteed inner worst-case boundary diameter (mm). */
  readonly innerBoundaryMM: number;
  /** Guaranteed outer worst-case boundary diameter (mm). */
  readonly outerBoundaryMM: number;
  /** Maximum available bonus tolerance when feature is manufactured at opposite size limit (mm). */
  readonly maxBonusToleranceMM: number;
}

/**
 * Computes exact ASME Y14.5-2018 MMC, LMC, Virtual Condition (VC), Resultant Condition (RC),
 * and Inner/Outer worst-case boundaries for an internal (hole) or external (pin/shaft) Feature of Size.
 */
export function computeFeatureVirtualCondition(
  spec: GdtFeatureSizeSpec,
): GdtVirtualConditionResult {
  assertAllFiniteFields(spec, 'computeFeatureVirtualCondition');
  const minSizeMM = spec.nominalSizeMM + spec.lowerDevMM;
  const maxSizeMM = spec.nominalSizeMM + spec.upperDevMM;
  if (!(minSizeMM > 0) || maxSizeMM < minSizeMM - 1e-12) {
    throw new Error('GdtFeatureSizeSpec requires 0 < minSizeMM <= maxSizeMM.');
  }
  const tGeo = Math.max(0, spec.geometricToleranceMM);
  const band = maxSizeMM - minSizeMM;

  const isInternal = spec.featureKind === 'internal';
  const mmcSizeMM = isInternal ? minSizeMM : maxSizeMM;
  const lmcSizeMM = isInternal ? maxSizeMM : minSizeMM;

  let virtualConditionMM: number;
  let resultantConditionMM: number;
  let innerBoundaryMM: number;
  let outerBoundaryMM: number;
  let maxBonusToleranceMM: number;

  if (spec.modifier === 'MMC') {
    maxBonusToleranceMM = band;
    if (isInternal) {
      virtualConditionMM = mmcSizeMM - tGeo;
      resultantConditionMM = lmcSizeMM + tGeo + band;
      innerBoundaryMM = virtualConditionMM;
      outerBoundaryMM = resultantConditionMM;
    } else {
      virtualConditionMM = mmcSizeMM + tGeo;
      resultantConditionMM = lmcSizeMM - tGeo - band;
      innerBoundaryMM = resultantConditionMM;
      outerBoundaryMM = virtualConditionMM;
    }
  } else if (spec.modifier === 'LMC') {
    maxBonusToleranceMM = band;
    if (isInternal) {
      virtualConditionMM = lmcSizeMM + tGeo;
      resultantConditionMM = mmcSizeMM - tGeo - band;
      innerBoundaryMM = resultantConditionMM;
      outerBoundaryMM = virtualConditionMM;
    } else {
      virtualConditionMM = lmcSizeMM - tGeo;
      resultantConditionMM = mmcSizeMM + tGeo + band;
      innerBoundaryMM = virtualConditionMM;
      outerBoundaryMM = resultantConditionMM;
    }
  } else {
    // RFS (Regardless of Feature Size)
    maxBonusToleranceMM = 0;
    innerBoundaryMM = minSizeMM - tGeo;
    outerBoundaryMM = maxSizeMM + tGeo;
    virtualConditionMM = isInternal ? innerBoundaryMM : outerBoundaryMM;
    resultantConditionMM = isInternal ? outerBoundaryMM : innerBoundaryMM;
  }

  return {
    featureKind: spec.featureKind,
    modifier: spec.modifier,
    minSizeMM,
    maxSizeMM,
    sizeToleranceBandMM: band,
    mmcSizeMM,
    lmcSizeMM,
    virtualConditionMM,
    resultantConditionMM,
    innerBoundaryMM,
    outerBoundaryMM,
    maxBonusToleranceMM,
  };
}

export interface MeasuredPatternFeature {
  readonly id: string;
  /** Basic nominal [x, y] position in datum frame (mm). */
  readonly nominalXY: readonly [number, number];
  /** Measured actual [x, y] feature axis position in datum frame (mm). */
  readonly measuredXY: readonly [number, number];
  /** Measured actual mating envelope diameter (mm). */
  readonly measuredDiameterMM: number;
}

export interface TruePositionPatternSpec {
  readonly featureKind: GdtFeatureKind;
  readonly nominalSizeMM: number;
  readonly upperDevMM: number;
  readonly lowerDevMM: number;
  /** Upper segment (PLTZF) stated diametral positional tolerance in mm. */
  readonly upperToleranceMM: number;
  readonly upperModifier: GdtMaterialModifier;
  /** Optional lower composite segment (FRTZF) tighter diametral positional tolerance in mm. */
  readonly lowerCompositeToleranceMM?: number;
  readonly lowerCompositeModifier?: GdtMaterialModifier;
  /**
   * For composite lower segment (FRTZF): true if only primary planar datum A is referenced
   * (pattern can translate AND rotate); false if secondary datum B is also referenced (translation only).
   * Default: true.
   */
  readonly frtzfAllowRotation?: boolean;
  readonly features: readonly MeasuredPatternFeature[];
}

export interface TruePositionFeatureResult {
  readonly id: string;
  readonly measuredDiameterMM: number;
  readonly sizeInSpec: boolean;
  /** Upper-segment (PLTZF) dynamic bonus tolerance from actual size departure (mm). */
  readonly upperBonusMM: number;
  readonly upperAllowedToleranceMM: number;
  /** Actual diametral true-position error = 2 * sqrt(dx^2 + dy^2) (mm). */
  readonly upperActualPositionErrorMM: number;
  readonly upperMarginMM: number;
  readonly upperPasses: boolean;
  /** Lower-segment (FRTZF) evaluation (populated when lowerCompositeToleranceMM is provided). */
  readonly lowerBonusMM?: number;
  readonly lowerAllowedToleranceMM?: number;
  readonly lowerActualPositionErrorMM?: number;
  readonly lowerMarginMM?: number;
  readonly lowerPasses?: boolean;
}

export interface TruePositionPatternResult {
  readonly upperVirtualCondition: GdtVirtualConditionResult;
  readonly lowerVirtualCondition?: GdtVirtualConditionResult;
  readonly features: readonly TruePositionFeatureResult[];
  readonly allSizesInSpec: boolean;
  readonly upperPltzfPasses: boolean;
  readonly lowerFrtzfPasses?: boolean;
  /** Optimal 2D rigid alignment [txMM, tyMM, rotationDeg] of the FRTZF frame onto measured centers. */
  readonly frtzfAlignment?: {
    readonly translateXMM: number;
    readonly translateYMM: number;
    readonly rotationDeg: number;
  };
  readonly worstUpperMarginMM: number;
  readonly worstLowerMarginMM?: number;
  readonly overallPasses: boolean;
}

function computeBonusTolerance(
  kind: GdtFeatureKind,
  modifier: GdtMaterialModifier,
  mmcSize: number,
  lmcSize: number,
  measuredSize: number,
): number {
  if (modifier === 'RFS') return 0;
  // ASME Y14.5-2018 Section 2.8 / 7.3.3: bonus tolerance cannot exceed the size tolerance band |LMC - MMC|
  const maxBonus = Math.abs(lmcSize - mmcSize);
  if (modifier === 'MMC') {
    const dep = kind === 'internal' ? measuredSize - mmcSize : mmcSize - measuredSize;
    return Math.min(maxBonus, Math.max(0, dep));
  }
  // LMC
  const dep = kind === 'internal' ? lmcSize - measuredSize : measuredSize - lmcSize;
  return Math.min(maxBonus, Math.max(0, dep));
}

/**
 * Computes exact closed-form 2D Kabsch rigid alignment (tx, ty, theta) mapping nominal points
 * to measured points minimizing least-squares distance, then refines via Nelder-Mead minimax
 * optimization to minimize the worst-case (error_i - allowed_i) across all features!
 */
function alignFrtzf2D(
  nominals: ReadonlyArray<readonly [number, number]>,
  measured: ReadonlyArray<readonly [number, number]>,
  allowedDiameters: readonly number[],
  allowRotation: boolean,
): { readonly tx: number; readonly ty: number; readonly thetaRad: number } {
  const n = nominals.length;
  let nCx = 0, nCy = 0, mCx = 0, mCy = 0;
  for (let i = 0; i < n; i++) {
    nCx += nominals[i][0];
    nCy += nominals[i][1];
    mCx += measured[i][0];
    mCy += measured[i][1];
  }
  nCx /= n;
  nCy /= n;
  mCx /= n;
  mCy /= n;

  // Closed-form 2D Kabsch rotation angle theta
  let theta0 = 0;
  if (allowRotation && n >= 2) {
    let sNum = 0;
    let cDen = 0;
    for (let i = 0; i < n; i++) {
      const nx = nominals[i][0] - nCx;
      const ny = nominals[i][1] - nCy;
      const mx = measured[i][0] - mCx;
      const my = measured[i][1] - mCy;
      cDen += nx * mx + ny * my;
      sNum += nx * my - ny * mx;
    }
    theta0 = Math.atan2(sNum, cDen);
  }
  const cos0 = Math.cos(theta0);
  const sin0 = Math.sin(theta0);
  const tx0 = mCx - (cos0 * nCx - sin0 * nCy);
  const ty0 = mCy - (sin0 * nCx + cos0 * nCy);

  // Minimax objective: minimize max_i (2 * dist(T(nom_i), meas_i) - allowed_i)
  const evalWorstExcess = (tx: number, ty: number, theta: number): number => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    let worst = -Infinity;
    for (let i = 0; i < n; i++) {
      const rx = c * nominals[i][0] - s * nominals[i][1] + tx;
      const ry = s * nominals[i][0] + c * nominals[i][1] + ty;
      const errDiam = 2 * Math.hypot(measured[i][0] - rx, measured[i][1] - ry);
      const excess = errDiam - allowedDiameters[i];
      if (excess > worst) worst = excess;
    }
    return worst;
  };

  // Pattern-search minimax polish around Kabsch solution (converges to <1e-7 mm)
  let bestTx = tx0;
  let bestTy = ty0;
  let bestTh = theta0;
  let bestVal = evalWorstExcess(bestTx, bestTy, bestTh);

  let stepT = 0.25;
  let stepA = allowRotation ? 0.01 : 0;
  for (let iter = 0; iter < 60; iter++) {
    let improved = false;
    const dirs: Array<[number, number, number]> = [
      [stepT, 0, 0], [-stepT, 0, 0],
      [0, stepT, 0], [0, -stepT, 0],
    ];
    if (allowRotation && stepA > 0) {
      dirs.push([0, 0, stepA], [0, 0, -stepA]);
    }
    for (const [dtx, dty, dth] of dirs) {
      const v = evalWorstExcess(bestTx + dtx, bestTy + dty, bestTh + dth);
      if (v < bestVal - 1e-12) {
        bestVal = v;
        bestTx += dtx;
        bestTy += dty;
        bestTh += dth;
        improved = true;
      }
    }
    if (!improved) {
      stepT *= 0.5;
      stepA *= 0.5;
      if (stepT < 1e-7) break;
    }
  }

  return { tx: bestTx, ty: bestTy, thetaRad: bestTh };
}

/**
 * Evaluates a measured hole/pin pattern against an ASME Y14.5-2018 single or composite
 * True Position Feature Control Frame with MMC/LMC dynamic bonus tolerance and FRTZF alignment.
 */
export function evaluateTruePositionPattern(
  spec: TruePositionPatternSpec,
): TruePositionPatternResult {
  assertAllFiniteFields(spec, 'evaluateTruePositionPattern');
  if (spec.features.length === 0) {
    throw new Error('TruePositionPatternSpec requires at least one measured feature.');
  }

  const upperVC = computeFeatureVirtualCondition({
    featureKind: spec.featureKind,
    nominalSizeMM: spec.nominalSizeMM,
    upperDevMM: spec.upperDevMM,
    lowerDevMM: spec.lowerDevMM,
    geometricToleranceMM: spec.upperToleranceMM,
    modifier: spec.upperModifier,
  });

  const hasComposite = spec.lowerCompositeToleranceMM !== undefined;
  const lowerMod = spec.lowerCompositeModifier ?? spec.upperModifier;
  const lowerVC = hasComposite
    ? computeFeatureVirtualCondition({
        featureKind: spec.featureKind,
        nominalSizeMM: spec.nominalSizeMM,
        upperDevMM: spec.upperDevMM,
        lowerDevMM: spec.lowerDevMM,
        geometricToleranceMM: spec.lowerCompositeToleranceMM!,
        modifier: lowerMod,
      })
    : undefined;

  // Precompute lower-segment allowed diameters for minimax FRTZF best-fit alignment
  let frtzfTransform: { readonly tx: number; readonly ty: number; readonly thetaRad: number } | undefined;
  const lowerBonuses: number[] = [];
  const lowerAlloweds: number[] = [];

  if (hasComposite && lowerVC) {
    for (const f of spec.features) {
      const b = computeBonusTolerance(spec.featureKind, lowerMod, lowerVC.mmcSizeMM, lowerVC.lmcSizeMM, f.measuredDiameterMM);
      lowerBonuses.push(b);
      lowerAlloweds.push(spec.lowerCompositeToleranceMM! + b);
    }
    frtzfTransform = alignFrtzf2D(
      spec.features.map(f => f.nominalXY),
      spec.features.map(f => f.measuredXY),
      lowerAlloweds,
      spec.frtzfAllowRotation !== false,
    );
  }

  const results: TruePositionFeatureResult[] = [];
  let allSizesInSpec = true;
  let upperPltzfPasses = true;
  let lowerFrtzfPasses = true;
  let worstUpperMarginMM = Infinity;
  let worstLowerMarginMM = Infinity;

  const cosT = frtzfTransform ? Math.cos(frtzfTransform.thetaRad) : 1;
  const sinT = frtzfTransform ? Math.sin(frtzfTransform.thetaRad) : 0;

  for (let i = 0; i < spec.features.length; i++) {
    const f = spec.features[i];
    const sizeInSpec =
      f.measuredDiameterMM >= upperVC.minSizeMM - 1e-9 &&
      f.measuredDiameterMM <= upperVC.maxSizeMM + 1e-9;
    if (!sizeInSpec) allSizesInSpec = false;

    const upperBonusMM = computeBonusTolerance(
      spec.featureKind,
      spec.upperModifier,
      upperVC.mmcSizeMM,
      upperVC.lmcSizeMM,
      f.measuredDiameterMM,
    );
    const upperAllowedToleranceMM = spec.upperToleranceMM + upperBonusMM;
    const upperErr = 2 * Math.hypot(
      f.measuredXY[0] - f.nominalXY[0],
      f.measuredXY[1] - f.nominalXY[1],
    );
    const upperMarginMM = upperAllowedToleranceMM - upperErr;
    const upperPasses = sizeInSpec && upperMarginMM >= -1e-9;
    if (!upperPasses) upperPltzfPasses = false;
    if (upperMarginMM < worstUpperMarginMM) worstUpperMarginMM = upperMarginMM;

    if (hasComposite && frtzfTransform) {
      const rx = cosT * f.nominalXY[0] - sinT * f.nominalXY[1] + frtzfTransform.tx;
      const ry = sinT * f.nominalXY[0] + cosT * f.nominalXY[1] + frtzfTransform.ty;
      const lowerErr = 2 * Math.hypot(f.measuredXY[0] - rx, f.measuredXY[1] - ry);
      const lowerMarginMM = lowerAlloweds[i] - lowerErr;
      const lowerPasses = sizeInSpec && lowerMarginMM >= -1e-9;
      if (!lowerPasses) lowerFrtzfPasses = false;
      if (lowerMarginMM < worstLowerMarginMM) worstLowerMarginMM = lowerMarginMM;

      results.push({
        id: f.id,
        measuredDiameterMM: f.measuredDiameterMM,
        sizeInSpec,
        upperBonusMM,
        upperAllowedToleranceMM,
        upperActualPositionErrorMM: upperErr,
        upperMarginMM,
        upperPasses,
        lowerBonusMM: lowerBonuses[i],
        lowerAllowedToleranceMM: lowerAlloweds[i],
        lowerActualPositionErrorMM: lowerErr,
        lowerMarginMM,
        lowerPasses,
      });
    } else {
      results.push({
        id: f.id,
        measuredDiameterMM: f.measuredDiameterMM,
        sizeInSpec,
        upperBonusMM,
        upperAllowedToleranceMM,
        upperActualPositionErrorMM: upperErr,
        upperMarginMM,
        upperPasses,
      });
    }
  }

  return {
    upperVirtualCondition: upperVC,
    lowerVirtualCondition: lowerVC,
    features: results,
    allSizesInSpec,
    upperPltzfPasses,
    lowerFrtzfPasses: hasComposite ? lowerFrtzfPasses : undefined,
    frtzfAlignment: frtzfTransform
      ? {
          translateXMM: frtzfTransform.tx,
          translateYMM: frtzfTransform.ty,
          rotationDeg: (frtzfTransform.thetaRad * 180) / Math.PI,
        }
      : undefined,
    worstUpperMarginMM,
    worstLowerMarginMM: hasComposite ? worstLowerMarginMM : undefined,
    overallPasses: allSizesInSpec && upperPltzfPasses && (!hasComposite || lowerFrtzfPasses),
  };
}

export interface FastenerToleranceAllocationSpec {
  readonly fastenerType: 'floating' | 'fixed';
  /** Clearance hole MMC diameter (smallest hole) in mm. */
  readonly clearanceHoleMmcMM: number;
  /** Fastener major diameter MMC (largest bolt/pin) in mm. */
  readonly fastenerMmcMM: number;
  /**
   * For fixed fasteners, fraction of total positional tolerance budget allocated to the
   * clearance hole (remainder goes to the tapped/threaded hole; default: 0.40 -> 40% clearance / 60% tapped).
   */
  readonly clearanceShareFraction?: number;
}

export interface FastenerToleranceAllocationResult {
  readonly fastenerType: 'floating' | 'fixed';
  /** Minimum diametral radial clearance H_MMC - F_MMC (mm). */
  readonly worstCaseClearanceMM: number;
  /** Maximum guaranteed-assembly positional tolerance at MMC for clearance hole (mm). */
  readonly clearanceHolePositionTolAtMmcMM: number;
  /** Maximum guaranteed-assembly positional tolerance at MMC for mating hole (mm). */
  readonly matingHolePositionTolAtMmcMM: number;
  readonly guaranteedNoInterference: boolean;
}

/**
 * Computes exact ASME Y14.5-2018 Floating & Fixed Fastener positional tolerance allocations
 * guaranteeing 100% worst-case assembly interchangeability at MMC.
 */
export function allocateFastenerPositionTolerance(
  spec: FastenerToleranceAllocationSpec,
): FastenerToleranceAllocationResult {
  assertAllFiniteFields(spec, 'allocateFastenerPositionTolerance');
  const clearance = spec.clearanceHoleMmcMM - spec.fastenerMmcMM;
  if (clearance <= 0) {
    return {
      fastenerType: spec.fastenerType,
      worstCaseClearanceMM: clearance,
      clearanceHolePositionTolAtMmcMM: 0,
      matingHolePositionTolAtMmcMM: 0,
      guaranteedNoInterference: false,
    };
  }
  if (spec.fastenerType === 'floating') {
    // Floating fastener: both clearance holes get T = H_MMC - F_MMC
    return {
      fastenerType: 'floating',
      worstCaseClearanceMM: clearance,
      clearanceHolePositionTolAtMmcMM: clearance,
      matingHolePositionTolAtMmcMM: clearance,
      guaranteedNoInterference: true,
    };
  }
  // Fixed fastener: T1 + T2 = H_MMC - F_MMC
  const share = Math.min(0.95, Math.max(0.05, spec.clearanceShareFraction ?? 0.40));
  return {
    fastenerType: 'fixed',
    worstCaseClearanceMM: clearance,
    clearanceHolePositionTolAtMmcMM: clearance * share,
    matingHolePositionTolAtMmcMM: clearance * (1 - share),
    guaranteedNoInterference: true,
  };
}
