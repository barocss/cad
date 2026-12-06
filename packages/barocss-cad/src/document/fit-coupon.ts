// #1610: Physical Fit-Test Coupon Generator, B-Rep Sleeve Builder,
// Print-Context Staleness Tracking & Confirmation-Gated Source Feature Apply Proposal.
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { evaluateCadPart } from '../part/part-model.js';
import type { CadPartDocument } from '../part/part-types.js';

export interface FitCouponRequest {
  readonly parentFeatureId: string;
  readonly nominalDiameterMM: number;
  readonly depthMM: number;
  readonly clearanceStepsMM?: readonly number[];
  readonly wallMarginMM?: number;
}

export interface FitCouponVariant {
  readonly label: string;
  readonly clearanceOffsetMM: number;
  readonly actualDiameterMM: number;
  readonly centerXMM: number;
}

export interface FitCouponSpec {
  readonly parentFeatureId: string;
  readonly couponWidthMM: number;
  readonly couponDepthMM: number;
  readonly couponHeightMM: number;
  readonly estimatedVolumeMM3: number;
  readonly variants: readonly FitCouponVariant[];
}

/**
 * Legacy stepped-block coupon helper kept for backward compatibility.
 */
export function generateFitTestCoupon(req: FitCouponRequest): FitCouponSpec {
  const steps = req.clearanceStepsMM?.length ? req.clearanceStepsMM : [-0.1, 0, 0.1, 0.2];
  const margin = Math.max(2.5, req.wallMarginMM ?? 3.5);
  const maxDia = req.nominalDiameterMM + Math.max(...steps);
  const pitch = maxDia + margin;
  const variants: FitCouponVariant[] = steps.map((offset, idx) => {
    const actual = Math.round((req.nominalDiameterMM + offset) * 1e3) / 1e3;
    return {
      label: `${offset >= 0 ? '+' : ''}${offset.toFixed(2)}mm`,
      clearanceOffsetMM: offset,
      actualDiameterMM: actual,
      centerXMM: Math.round((margin + maxDia * 0.5 + idx * pitch) * 1e3) / 1e3,
    };
  });

  const couponWidthMM = Math.round((margin + variants.length * pitch) * 1e3) / 1e3;
  const couponDepthMM = Math.round((maxDia + 2 * margin) * 1e3) / 1e3;
  const couponHeightMM = Math.max(3, Math.min(12, req.depthMM));
  const blockVol = couponWidthMM * couponDepthMM * couponHeightMM;
  const holesVol = variants.reduce((s, v) => s + Math.PI * (v.actualDiameterMM * 0.5) ** 2 * couponHeightMM, 0);

  return {
    parentFeatureId: req.parentFeatureId,
    couponWidthMM,
    couponDepthMM,
    couponHeightMM,
    estimatedVolumeMM3: Math.round(Math.max(0, blockVol - holesVol) * 1e2) / 1e2,
    variants,
  };
}

// ---------------------------------------------------------------------------
// #1610 Sleeve Fit-Test Coupon Contract
// ---------------------------------------------------------------------------

export type FitCouponEntryGeometry =
  | { readonly kind: 'none' }
  | { readonly kind: 'chamfer'; readonly distanceMM: number; readonly angleDeg: number }
  | { readonly kind: 'fillet'; readonly radiusMM: number };

export interface FitCouponPrintContext {
  readonly printer: string;
  readonly profile: string;
  readonly material: string;
  readonly orientation: readonly [number, number, number];
}

export interface FitCouponSlicerEstimate {
  readonly source: 'identified-slicer-profile' | 'actual-print';
  readonly profileId: string;
  readonly couponMaterialGrams: number;
  readonly couponMinutes: number;
  readonly fullPartMaterialGrams: number;
  readonly fullPartMinutes: number;
}

export interface SleeveMatingFeature {
  readonly featureId: string;
  readonly measuredReferenceDiameterMM: number;
  readonly nominalBoreDiameterMM: number;
  readonly engagementDepthMM: number;
  readonly wallThicknessMM: number;
  readonly entryGeometry: FitCouponEntryGeometry;
  readonly insertionAxis: readonly [number, number, number];
  /** Set true when an adjacent shoulder or interfering step controls insertion and cannot be isolated. */
  readonly adjacentShoulderBlocksInsertion?: boolean;
  readonly shoulderReason?: string;
}

export interface SleeveFitCouponVariant {
  readonly couponId: string;
  readonly parentFeatureId: string;
  readonly label: string;
  readonly measuredReferenceDiameterMM: number;
  readonly boreDiameterMM: number;
  /** Diametral clearance = boreDiameterMM - measuredReferenceDiameterMM. */
  readonly diametralClearanceMM: number;
  /** Radial clearance = diametralClearanceMM / 2 (per side). */
  readonly radialClearanceMM: number;
  readonly outerDiameterMM: number;
  readonly engagementDepthMM: number;
  readonly wallThicknessMM: number;
  readonly entryGeometry: FitCouponEntryGeometry;
  readonly insertionAxis: readonly [number, number, number];
  readonly expectedVolumeMM3: number;
  readonly matingGeometryFingerprint: string;
}

export type SleeveCouponExtractResult =
  | {
      readonly ok: true;
      readonly parentFeatureId: string;
      readonly measuredReferenceDiameterMM: number;
      readonly engagementDepthMM: number;
      readonly wallThicknessMM: number;
      readonly entryGeometry: FitCouponEntryGeometry;
      readonly insertionAxis: readonly [number, number, number];
      readonly matingGeometryFingerprint: string;
      readonly variants: readonly SleeveFitCouponVariant[];
      /** Digital extraction NEVER marks a coupon physically tested. */
      readonly physicallyTested: false;
    }
  | {
      readonly ok: false;
      readonly code: 'FIT_COUPON_UNSUPPORTED_SHOULDER' | 'FIT_COUPON_INVALID_MATING';
      readonly reason: string;
    };

export type PhysicalFitOutcome = 'tight' | 'fit' | 'loose';

export interface PhysicalFitTestRecord {
  readonly recordId: string;
  readonly couponId: string;
  readonly parentFeatureId: string;
  readonly variantLabel: string;
  readonly boreDiameterMM: number;
  readonly diametralClearanceMM: number;
  readonly radialClearanceMM: number;
  readonly outcome: PhysicalFitOutcome;
  readonly physicallyTested: true;
  readonly recordedAtIso: string;
  readonly printContext: FitCouponPrintContext;
  readonly measuredReferenceDiameterMM: number;
  readonly matingGeometryFingerprint: string;
}

export interface FitTestStalenessReport {
  readonly physicallyTested: boolean;
  readonly isStale: boolean;
  readonly staleReasons: readonly string[];
  readonly validForApply: boolean;
}

export interface ApplyFitDiameterProposal {
  readonly proposalId: string;
  readonly parentFeatureId: string;
  readonly currentDiameterMM: number;
  readonly proposedDiameterMM: number;
  readonly diametralClearanceMM: number;
  readonly radialClearanceMM: number;
  readonly basedOnRecordId: string;
  readonly outcome: PhysicalFitOutcome;
  readonly requiresExplicitConfirmation: true;
  readonly isStale: boolean;
  readonly staleReasons: readonly string[];
  readonly canApply: boolean;
}

export interface MeasuredSleeveCoupon {
  readonly validBrep: boolean;
  readonly boreDiameterMM: number;
  readonly outerDiameterMM: number;
  readonly wallThicknessMM: number;
  readonly engagementDepthMM: number;
  readonly entryChamferWidthMM: number;
  readonly entryChamferDepthMM: number;
  readonly insertionAxis: readonly [number, number, number];
  readonly volumeMM3: number;
}

export type CouponSavingsComparison =
  | {
      readonly available: true;
      readonly source: 'identified-slicer-profile' | 'actual-print';
      readonly profileId: string;
      readonly couponMaterialGrams: number;
      readonly fullPartMaterialGrams: number;
      readonly materialSavedGrams: number;
      readonly materialSavedPct: number;
      readonly couponMinutes: number;
      readonly fullPartMinutes: number;
      readonly timeSavedMinutes: number;
      readonly timeSavedPct: number;
    }
  | {
      readonly available: false;
      readonly reason: string;
    };

function normalizeAxis(axis: readonly [number, number, number]): [number, number, number] | null {
  if (!axis.every(Number.isFinite)) return null;
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len <= 1e-9) return null;
  return [axis[0] / len, axis[1] / len, axis[2] / len];
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

export function computeSleeveMatingFingerprint(mating: SleeveMatingFeature): string {
  const ax = normalizeAxis(mating.insertionAxis) ?? [0, 0, 1];
  const entry = mating.entryGeometry.kind === 'chamfer'
    ? `chamfer:${round6(mating.entryGeometry.distanceMM)}x${round6(mating.entryGeometry.angleDeg)}`
    : mating.entryGeometry.kind === 'fillet'
      ? `fillet:${round6(mating.entryGeometry.radiusMM)}`
      : 'none';
  return [
    mating.featureId,
    `eng=${round6(mating.engagementDepthMM)}`,
    `wall=${round6(mating.wallThicknessMM)}`,
    `entry=${entry}`,
    `axis=${ax.map(round6).join(',')}`,
  ].join('|');
}

function analyticalSleeveVolume(
  innerR: number,
  outerR: number,
  depth: number,
  entry: FitCouponEntryGeometry,
): number {
  const fullCylinder = Math.PI * (outerR * outerR - innerR * innerR) * depth;
  if (entry.kind === 'chamfer' && entry.distanceMM > 0) {
    const cH = entry.distanceMM;
    const cR = entry.distanceMM / Math.tan((entry.angleDeg * Math.PI) / 180);
    // Removed frustum at inner bore rim: radius goes from innerR (at z = depth - cH) to innerR + cR (at z = depth).
    // Frustum volume = (pi * cH / 3) * (r0^2 + r0*r1 + r1^2) - pi * innerR^2 * cH
    const r0 = innerR;
    const r1 = innerR + cR;
    const frustum = (Math.PI * cH / 3) * (r0 * r0 + r0 * r1 + r1 * r1);
    const innerCyl = Math.PI * innerR * innerR * cH;
    return fullCylinder - (frustum - innerCyl);
  }
  return fullCylinder;
}

/**
 * Extracts local physical fit-test sleeve coupons preserving the exact functional engagement depth,
 * wall thickness, entry geometry, and insertion axis without shrinking or auto-fitting them.
 * Refuses explicitly when an adjacent shoulder controls insertion and cannot be isolated.
 */
export function extractSleeveFitCoupons(
  mating: SleeveMatingFeature,
  diametralClearancesMM: readonly number[] = [0.10, 0.20, 0.30],
): SleeveCouponExtractResult {
  if (mating.adjacentShoulderBlocksInsertion) {
    return {
      ok: false,
      code: 'FIT_COUPON_UNSUPPORTED_SHOULDER',
      reason: mating.shoulderReason
        ?? `Cannot isolate mating surface on "${mating.featureId}": an adjacent shoulder controls insertion.`,
    };
  }
  const axis = normalizeAxis(mating.insertionAxis);
  if (
    !mating.featureId
    || !axis
    || !Number.isFinite(mating.measuredReferenceDiameterMM) || mating.measuredReferenceDiameterMM <= 0
    || !Number.isFinite(mating.nominalBoreDiameterMM) || mating.nominalBoreDiameterMM <= 0
    || !Number.isFinite(mating.engagementDepthMM) || mating.engagementDepthMM <= 0
    || !Number.isFinite(mating.wallThicknessMM) || mating.wallThicknessMM <= 0
    || diametralClearancesMM.length === 0
    || !diametralClearancesMM.every(Number.isFinite)
  ) {
    return {
      ok: false,
      code: 'FIT_COUPON_INVALID_MATING',
      reason: 'Sleeve mating feature requires positive finite reference diameter, engagement depth, wall thickness, and unit insertion axis.',
    };
  }
  if (mating.entryGeometry.kind === 'chamfer') {
    const { distanceMM, angleDeg } = mating.entryGeometry;
    if (
      !Number.isFinite(distanceMM) || distanceMM <= 0
      || !Number.isFinite(angleDeg) || angleDeg <= 5 || angleDeg >= 85
      || distanceMM >= mating.engagementDepthMM
      || distanceMM / Math.tan((angleDeg * Math.PI) / 180) >= mating.wallThicknessMM
    ) {
      return {
        ok: false,
        code: 'FIT_COUPON_INVALID_MATING',
        reason: 'Entry chamfer exceeds engagement depth or wall thickness.',
      };
    }
  }

  const fingerprint = computeSleeveMatingFingerprint(mating);
  const variants: SleeveFitCouponVariant[] = diametralClearancesMM.map((diamClear, idx) => {
    const boreDia = round6(mating.measuredReferenceDiameterMM + diamClear);
    const radClear = round6(diamClear * 0.5);
    const innerR = boreDia * 0.5;
    const outerR = innerR + mating.wallThicknessMM;
    const outerDia = round6(outerR * 2);
    const expectedVol = analyticalSleeveVolume(innerR, outerR, mating.engagementDepthMM, mating.entryGeometry);
    const sign = diamClear >= 0 ? '+' : '';
    return {
      couponId: `${mating.featureId}-coupon-${idx + 1}`,
      parentFeatureId: mating.featureId,
      label: `Ø${boreDia.toFixed(2)} (${sign}${diamClear.toFixed(2)}Ø / ${sign}${radClear.toFixed(2)}R)`,
      measuredReferenceDiameterMM: mating.measuredReferenceDiameterMM,
      boreDiameterMM: boreDia,
      diametralClearanceMM: round6(diamClear),
      radialClearanceMM: radClear,
      outerDiameterMM: outerDia,
      engagementDepthMM: mating.engagementDepthMM,
      wallThicknessMM: mating.wallThicknessMM,
      entryGeometry: mating.entryGeometry,
      insertionAxis: axis,
      expectedVolumeMM3: expectedVol,
      matingGeometryFingerprint: fingerprint,
    };
  });

  return {
    ok: true,
    parentFeatureId: mating.featureId,
    measuredReferenceDiameterMM: mating.measuredReferenceDiameterMM,
    engagementDepthMM: mating.engagementDepthMM,
    wallThicknessMM: mating.wallThicknessMM,
    entryGeometry: mating.entryGeometry,
    insertionAxis: axis,
    matingGeometryFingerprint: fingerprint,
    variants,
    physicallyTested: false,
  };
}

/**
 * Builds a real native 3D B-Rep solid for a single local sleeve fit-test coupon (revolved annular section
 * preserving exact bore diameter, wall thickness, engagement depth, and entry chamfer bevel).
 */
export function buildSleeveCouponBrep(variant: SleeveFitCouponVariant): { readonly brep: Brep; readonly valid: boolean; readonly volumeMM3: number } {
  const innerR = variant.boreDiameterMM * 0.5;
  const outerR = variant.outerDiameterMM * 0.5;
  const depth = variant.engagementDepthMM;

  // Profile in XZ plane (r = X, z = Y on XZ plane, revolved 360° around Z axis).
  const points: [number, number][] = [];
  if (variant.entryGeometry.kind === 'chamfer' && variant.entryGeometry.distanceMM > 0) {
    const cH = variant.entryGeometry.distanceMM;
    const cR = variant.entryGeometry.distanceMM / Math.tan((variant.entryGeometry.angleDeg * Math.PI) / 180);
    points.push(
      [innerR, 0],
      [outerR, 0],
      [outerR, depth],
      [innerR + cR, depth],
      [innerR, depth - cH],
    );
  } else {
    points.push(
      [innerR, 0],
      [outerR, 0],
      [outerR, depth],
      [innerR, depth],
    );
  }

  const partDoc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'profile',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        points,
      },
      {
        id: 'coupon',
        kind: 'revolve',
        sketch: 'profile',
        axis: { origin: [0, 0], direction: 'y' },
        angle: 360,
      },
    ],
  };

  const snapshot = evaluateCadPart(partDoc);
  const out = snapshot.outputs.find(o => o.id === 'coupon') ?? snapshot.outputs[snapshot.outputs.length - 1];
  if (!out) throw new Error(`Failed to build B-Rep for coupon ${variant.couponId}`);
  const report = checkBrep(out.brep, { strict: true });
  const mass = brepMassProperties(out.brep, 1);
  return { brep: out.brep, valid: report.valid, volumeMM3: mass.volume };
}

/**
 * Independently measures bore diameter, outer diameter, wall thickness, engagement depth,
 * entry chamfer, and axis directly from a coupon B-Rep (e.g., after STEP export/reopen).
 */
export function measureSleeveCouponBrep(brep: Brep, insertionAxis: readonly [number, number, number] = [0, 0, 1]): MeasuredSleeveCoupon {
  const report = checkBrep(brep, { strict: true });
  const mass = brepMassProperties(brep, 1);
  const axis = normalizeAxis(insertionAxis) ?? [0, 0, 1];

  const radiiAtZ = new Map<number, number[]>();
  let zMin = Infinity;
  let zMax = -Infinity;
  let rMinAll = Infinity;
  let rMaxAll = 0;

  for (const v of brep.vertices) {
    const p = v.point;
    const z = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
    const px = p[0] - z * axis[0];
    const py = p[1] - z * axis[1];
    const pz = p[2] - z * axis[2];
    const r = Math.hypot(px, py, pz);
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
    if (r < rMinAll) rMinAll = r;
    if (r > rMaxAll) rMaxAll = r;
    const zKey = Math.round(z * 1e4) / 1e4;
    const list = radiiAtZ.get(zKey) ?? [];
    list.push(r);
    radiiAtZ.set(zKey, list);
  }

  // Detect entry chamfer from vertex rings near zMax (inner radius expands at z = zMax).
  const zTopKey = Math.round(zMax * 1e4) / 1e4;
  const topRadii = radiiAtZ.get(zTopKey) ?? [];
  const topInnerR = topRadii.length ? Math.min(...topRadii) : rMinAll;
  const entryChamferWidthMM = Math.max(0, topInnerR - rMinAll);
  const interiorZLevels = [...radiiAtZ.keys()].filter(z => z > zMin + 1e-3 && z < zMax - 1e-3).sort((a, b) => b - a);
  const entryChamferDepthMM = entryChamferWidthMM > 1e-5 && interiorZLevels.length > 0
    ? zMax - interiorZLevels[0]
    : 0;

  return {
    validBrep: report.valid,
    boreDiameterMM: round6(rMinAll * 2),
    outerDiameterMM: round6(rMaxAll * 2),
    wallThicknessMM: round6(rMaxAll - rMinAll),
    engagementDepthMM: round6(zMax - zMin),
    entryChamferWidthMM: round6(entryChamferWidthMM),
    entryChamferDepthMM: round6(entryChamferDepthMM),
    insertionAxis: axis,
    volumeMM3: mass.volume,
  };
}

/**
 * Records a user-observed physical fit outcome (`tight` | `fit` | `loose`) tied to the exact
 * print context (printer, profile, material, orientation), measured reference, and mating geometry.
 */
export function recordPhysicalFitTest(input: {
  readonly recordId: string;
  readonly variant: SleeveFitCouponVariant;
  readonly outcome: PhysicalFitOutcome;
  readonly printContext: FitCouponPrintContext;
  readonly recordedAtIso?: string;
}): PhysicalFitTestRecord {
  const axis = normalizeAxis(input.printContext.orientation) ?? [0, 0, 1];
  return {
    recordId: input.recordId,
    couponId: input.variant.couponId,
    parentFeatureId: input.variant.parentFeatureId,
    variantLabel: input.variant.label,
    boreDiameterMM: input.variant.boreDiameterMM,
    diametralClearanceMM: input.variant.diametralClearanceMM,
    radialClearanceMM: input.variant.radialClearanceMM,
    outcome: input.outcome,
    physicallyTested: true,
    recordedAtIso: input.recordedAtIso ?? new Date().toISOString(),
    printContext: {
      printer: input.printContext.printer,
      profile: input.printContext.profile,
      material: input.printContext.material,
      orientation: axis,
    },
    measuredReferenceDiameterMM: input.variant.measuredReferenceDiameterMM,
    matingGeometryFingerprint: input.variant.matingGeometryFingerprint,
  };
}

/**
 * Evaluates whether a physical fit-test result is still valid or stale.
 * A digital no-interference check (`record === null`) NEVER marks a feature physically tested.
 */
export function evaluatePhysicalFitStatus(
  record: PhysicalFitTestRecord | null,
  currentMating: SleeveMatingFeature,
  currentPrintContext: FitCouponPrintContext,
): FitTestStalenessReport {
  if (!record) {
    return {
      physicallyTested: false,
      isStale: false,
      staleReasons: ['No physical coupon outcome recorded (digital clearance check does not count as physically tested).'],
      validForApply: false,
    };
  }
  const staleReasons: string[] = [];
  if (record.printContext.printer !== currentPrintContext.printer) {
    staleReasons.push(`Printer changed (${record.printContext.printer} -> ${currentPrintContext.printer}).`);
  }
  if (record.printContext.profile !== currentPrintContext.profile) {
    staleReasons.push(`Slicer profile changed (${record.printContext.profile} -> ${currentPrintContext.profile}).`);
  }
  if (record.printContext.material !== currentPrintContext.material) {
    staleReasons.push(`Material changed (${record.printContext.material} -> ${currentPrintContext.material}).`);
  }
  const curOri = normalizeAxis(currentPrintContext.orientation) ?? [0, 0, 1];
  const recOri = normalizeAxis(record.printContext.orientation) ?? [0, 0, 1];
  const oriDot = curOri[0] * recOri[0] + curOri[1] * recOri[1] + curOri[2] * recOri[2];
  if (oriDot < 1 - 1e-6) {
    staleReasons.push(`Print orientation changed ([${recOri.map(round6).join(',')}] -> [${curOri.map(round6).join(',')}]).`);
  }
  if (Math.abs(record.measuredReferenceDiameterMM - currentMating.measuredReferenceDiameterMM) > 1e-6) {
    staleReasons.push(`Measured reference diameter changed (Ø${record.measuredReferenceDiameterMM.toFixed(2)} -> Ø${currentMating.measuredReferenceDiameterMM.toFixed(2)} mm).`);
  }
  const currentFp = computeSleeveMatingFingerprint(currentMating);
  if (record.matingGeometryFingerprint !== currentFp) {
    staleReasons.push('Tested mating geometry (engagement depth, wall thickness, entry geometry, or insertion axis) changed.');
  }

  const isStale = staleReasons.length > 0;
  return {
    physicallyTested: true,
    isStale,
    staleReasons,
    validForApply: !isStale && record.outcome === 'fit',
  };
}

/**
 * Generates a confirmation-gated proposal to apply a physically tested fit diameter back to the source feature.
 */
export function proposeApplyFitDiameter(
  record: PhysicalFitTestRecord,
  currentMating: SleeveMatingFeature,
  currentPrintContext: FitCouponPrintContext,
): ApplyFitDiameterProposal {
  const status = evaluatePhysicalFitStatus(record, currentMating, currentPrintContext);
  const reasons = [...status.staleReasons];
  if (record.outcome !== 'fit') {
    reasons.push(`Recorded physical outcome is "${record.outcome}" (only a "fit" coupon can be applied directly).`);
  }
  return {
    proposalId: `apply-${record.recordId}`,
    parentFeatureId: currentMating.featureId,
    currentDiameterMM: currentMating.nominalBoreDiameterMM,
    proposedDiameterMM: record.boreDiameterMM,
    diametralClearanceMM: record.diametralClearanceMM,
    radialClearanceMM: record.radialClearanceMM,
    basedOnRecordId: record.recordId,
    outcome: record.outcome,
    requiresExplicitConfirmation: true,
    isStale: status.isStale,
    staleReasons: reasons,
    canApply: status.validForApply,
  };
}

/**
 * Compares coupon material and print time against the full part ONLY when backed by an identified
 * slicer profile or actual print log (never emits fabricated universal savings claims).
 */
export function compareCouponWithFullPart(estimate: FitCouponSlicerEstimate | null): CouponSavingsComparison {
  if (
    !estimate
    || !estimate.profileId
    || !Number.isFinite(estimate.couponMaterialGrams) || estimate.couponMaterialGrams <= 0
    || !Number.isFinite(estimate.fullPartMaterialGrams) || estimate.fullPartMaterialGrams <= 0
    || !Number.isFinite(estimate.couponMinutes) || estimate.couponMinutes <= 0
    || !Number.isFinite(estimate.fullPartMinutes) || estimate.fullPartMinutes <= 0
  ) {
    return {
      available: false,
      reason: 'No identified slicer profile or actual print log provided; universal time and material savings are not claimed.',
    };
  }
  const materialSavedGrams = round6(Math.max(0, estimate.fullPartMaterialGrams - estimate.couponMaterialGrams));
  const timeSavedMinutes = round6(Math.max(0, estimate.fullPartMinutes - estimate.couponMinutes));
  return {
    available: true,
    source: estimate.source,
    profileId: estimate.profileId,
    couponMaterialGrams: estimate.couponMaterialGrams,
    fullPartMaterialGrams: estimate.fullPartMaterialGrams,
    materialSavedGrams,
    materialSavedPct: round6((materialSavedGrams / estimate.fullPartMaterialGrams) * 100),
    couponMinutes: estimate.couponMinutes,
    fullPartMinutes: estimate.fullPartMinutes,
    timeSavedMinutes,
    timeSavedPct: round6((timeSavedMinutes / estimate.fullPartMinutes) * 100),
  };
}
