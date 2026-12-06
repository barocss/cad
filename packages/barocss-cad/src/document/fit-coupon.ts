// #1610: Physical Fit-Test Coupon Generator for Pre-Print Mating Clearance Verification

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
 * Generates a compact, traceable physical fit-test coupon containing a row of stepped-clearance
 * mating bores/slots so a user can validate printer tolerance in minutes before printing the full part.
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
