import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type ColdFormedSteelGrade = 'grade33' | 'grade50' | 'grade55' | 'custom';

export interface ColdFormedCSectionInput {
  /** Total out-to-out web depth D (mm) */
  depthMm: number;
  /** Out-to-out flange width B (mm) */
  flangeWidthMm: number;
  /** Out-to-out stiffening lip length d (mm), 0 for unstiffened track/channel */
  lipLengthMm: number;
  /** Design bare steel thickness t (mm) */
  thicknessMm: number;
  /** Inside bend radius r (mm); defaults to 1.5 * t */
  insideBendRadiusMm?: number;
  /** Yield stress Fy (MPa) */
  yieldStressMpa?: number;
  /** Steel grade preset */
  grade?: ColdFormedSteelGrade;
  /** Young's modulus E (MPa); defaults to 203000 MPa (AISI S100 29500 ksi) */
  elasticModulusMpa?: number;
  /** Factored applied bending moment Mu (kN*m) */
  appliedMomentKnM?: number;
  /** Factored applied axial compression Pu (kN) */
  appliedAxialKn?: number;
  /** LRFD flexural resistance factor phi_b; defaults to 0.90 */
  phiBending?: number;
  /** LRFD compression resistance factor phi_c; defaults to 0.85 */
  phiCompression?: number;
}

export interface WinterEffectiveWidthResult {
  flatWidthMm: number;
  bucklingCoeffK: number;
  slendernessLambda: number;
  reductionFactorRho: number;
  effectiveWidthMm: number;
  isFullyEffective: boolean;
}

export interface ColdFormedCSectionResult {
  grade: ColdFormedSteelGrade;
  yieldStressMpa: number;
  elasticModulusMpa: number;
  flatWebWidthMm: number;
  flatFlangeWidthMm: number;
  flatLipWidthMm: number;
  grossAreaMm2: number;
  grossInertiaIxMm4: number;
  grossSectionModulusSxMm3: number;
  flangeEffective: WinterEffectiveWidthResult;
  lipEffective: WinterEffectiveWidthResult;
  webEffective: WinterEffectiveWidthResult;
  effectiveAreaMm2: number;
  effectiveInertiaIxEffMm4: number;
  effectiveSectionModulusSeMm3: number;
  effectiveNeutralAxisFromCompMm: number;
  nominalMomentMnKnM: number;
  designMomentPhiMnKnM: number;
  stubColumnNominalPnKn: number;
  stubColumnDesignPhiPnKn: number;
  flexuralUtilization: number;
  axialUtilization: number;
  combinedUtilization: number;
  passesDesign: boolean;
}

const GRADE_FY_MPA: Record<Exclude<ColdFormedSteelGrade, 'custom'>, number> = {
  grade33: 227.5, // 33 ksi
  grade50: 344.7, // 50 ksi
  grade55: 379.2, // 55 ksi
};

/**
 * AISI S100 Section 1.1 / B2.1 Winter Effective Width Method:
 *   Fcr = k * pi^2 * E / (12 * (1 - nu^2) * (w / t)^2)
 *   lambda = sqrt(f / Fcr) = (1.052 / sqrt(k)) * (w / t) * sqrt(f / E)
 *   if lambda <= 0.673: rho = 1.0
 *   else: rho = (1 - 0.22 / lambda) / lambda
 *   b_eff = rho * w
 */
export function computeWinterEffectiveWidth(
  flatWidthMm: number,
  thicknessMm: number,
  stressMpa: number,
  bucklingCoeffK: number,
  elasticModulusMpa = 203000,
  poissonRatio = 0.3,
): WinterEffectiveWidthResult {
  if (flatWidthMm <= 0 || thicknessMm <= 0 || bucklingCoeffK <= 0) {
    return {
      flatWidthMm: Math.max(0, flatWidthMm),
      bucklingCoeffK,
      slendernessLambda: 0,
      reductionFactorRho: 1,
      effectiveWidthMm: Math.max(0, flatWidthMm),
      isFullyEffective: true,
    };
  }
  const f = Math.max(1e-6, stressMpa);
  const wOverT = flatWidthMm / thicknessMm;
  const fcr =
    (bucklingCoeffK * Math.PI * Math.PI * elasticModulusMpa) /
    (12 * (1 - poissonRatio * poissonRatio) * wOverT * wOverT);
  const lambda = Math.sqrt(f / fcr);
  let rho = 1.0;
  if (lambda > 0.673) {
    rho = Math.min(1.0, (1 - 0.22 / lambda) / lambda);
  }
  return {
    flatWidthMm,
    bucklingCoeffK,
    slendernessLambda: lambda,
    reductionFactorRho: rho,
    effectiveWidthMm: rho * flatWidthMm,
    isFullyEffective: lambda <= 0.673,
  };
}

/**
 * AISI S100 Section B4.2 Flange plate buckling coefficient k for a flange
 * supported by a simple edge stiffener (lip).
 * When lipLength = 0 (unstiffened flange), k = 0.43.
 * For lipped flange, interpolates between 0.43 and 4.0 based on required lip
 * moment of inertia Ia relative to actual lip inertia Is.
 */
export function computeEdgeStiffenedFlangeK(
  flatFlangeWidthMm: number,
  flatLipWidthMm: number,
  thicknessMm: number,
  stressMpa: number,
  elasticModulusMpa = 203000,
): number {
  if (flatLipWidthMm <= 0) {
    return 0.43; // Unstiffened compression element
  }
  const wOverT = flatFlangeWidthMm / thicknessMm;
  const s = 1.28 * Math.sqrt(elasticModulusMpa / Math.max(1e-6, stressMpa));
  if (wOverT <= 0.328 * s) {
    return 4.0;
  }
  // Required edge stiffener inertia Ia (AISI S100 Eq. B4.2-6)
  const ia = Math.min(
    399 * Math.pow(thicknessMm, 4) * Math.pow(wOverT / s - 0.328, 3),
    Math.pow(thicknessMm, 4) * (115 * (wOverT / s) + 5),
  );
  // Actual lip inertia Is = d^3 * t / 12
  const isLip = (Math.pow(flatLipWidthMm, 3) * thicknessMm) / 12;
  const ri = Math.min(1.0, isLip / Math.max(1e-9, ia));
  const dOverW = flatLipWidthMm / Math.max(1e-6, flatFlangeWidthMm);
  const n = Math.max(1 / 3, 0.582 - wOverT / (4 * s));
  let k: number;
  if (dOverW <= 0.25) {
    k = Math.min(4.0, 3.57 * Math.pow(ri, n) + 0.43);
  } else if (dOverW <= 0.8) {
    k = Math.min(4.0, (4.82 - 5 * dOverW) * Math.pow(ri, n) + 0.43);
  } else {
    k = Math.min(4.0, 0.82 * Math.pow(ri, n) + 0.43);
  }
  return Math.max(0.43, k);
}

/**
 * Evaluates an AISI S100 Cold-Formed Steel Lipped C-Stud (or unlipped track)
 * using the Winter Effective Width Method for local buckling of compression
 * flange, stiffening lip, and web under bending and stub-column compression.
 */
export function analyzeColdFormedSteelCSection(
  input: ColdFormedCSectionInput,
): ColdFormedCSectionResult {
  assertAllFiniteFields(input, 'analyzeColdFormedSteelCSection');
  const {
    depthMm: D,
    flangeWidthMm: B,
    lipLengthMm: dLip,
    thicknessMm: t,
    elasticModulusMpa: E = 203000,
    appliedMomentKnM = 0,
    appliedAxialKn = 0,
    phiBending = 0.9,
    phiCompression = 0.85,
  } = input;

  if (D <= 0 || B <= 0 || t <= 0 || dLip < 0) {
    throw new Error('Cold-formed C-section dimensions D, B, t must be > 0 and lip >= 0');
  }
  const grade: ColdFormedSteelGrade = input.grade ?? (input.yieldStressMpa ? 'custom' : 'grade50');
  const fy =
    input.yieldStressMpa ?? (grade === 'custom' ? 344.7 : assertOwnKey(GRADE_FY_MPA, grade, 'grade'));
  if (fy <= 0) {
    throw new Error('Yield stress Fy must be > 0');
  }

  const rIn = input.insideBendRadiusMm ?? 1.5 * t;
  const rMid = rIn + 0.5 * t;
  const cornerArcLen = 0.5 * Math.PI * rMid;
  const bendDeduction = rIn + t;

  const flatWeb = Math.max(0, D - 2 * bendDeduction);
  const hasLip = dLip > bendDeduction;
  const flatFlange = hasLip
    ? Math.max(0, B - 2 * bendDeduction)
    : Math.max(0, B - bendDeduction);
  const flatLip = hasLip ? Math.max(0, dLip - bendDeduction) : 0;

  // Gross section properties (line-element centerline model)
  const numCorners = hasLip ? 4 : 2;
  const areaWeb = flatWeb * t;
  const areaFlange = flatFlange * t;
  const areaLip = flatLip * t;
  const areaCorner = cornerArcLen * t;
  const grossArea =
    areaWeb + 2 * areaFlange + 2 * areaLip + numCorners * areaCorner;

  // Symmetric about mid-depth y_c = D / 2
  const yFlange = D / 2 - t / 2;
  const yLipCenter = D / 2 - bendDeduction - flatLip / 2;
  const yCornerWebFlange = D / 2 - bendDeduction + (2 * rMid) / Math.PI;
  const yCornerFlangeLip = yCornerWebFlange;

  const iWebGross = (t * Math.pow(flatWeb, 3)) / 12;
  const iFlangeGross =
    2 * ((flatFlange * Math.pow(t, 3)) / 12 + areaFlange * yFlange * yFlange);
  const iLipGross = hasLip
    ? 2 * ((t * Math.pow(flatLip, 3)) / 12 + areaLip * yLipCenter * yLipCenter)
    : 0;
  const iCornersGross =
    2 * areaCorner * yCornerWebFlange * yCornerWebFlange +
    (hasLip ? 2 * areaCorner * yCornerFlangeLip * yCornerFlangeLip : 0);

  const grossIx = iWebGross + iFlangeGross + iLipGross + iCornersGross;
  const grossSx = grossIx / (D / 2);

  // Local buckling effective widths at yield stress Fy (major-axis bending)
  const kFlange = computeEdgeStiffenedFlangeK(flatFlange, flatLip, t, fy, E);
  const flangeEff = computeWinterEffectiveWidth(flatFlange, t, fy, kFlange, E);
  // Unstiffened lip under stress gradient / compression (k = 0.43)
  const lipStress = hasLip ? fy * ((D / 2 - bendDeduction) / (D / 2)) : 0;
  const lipEff = hasLip
    ? computeWinterEffectiveWidth(flatLip, t, lipStress, 0.43, E)
    : {
        flatWidthMm: 0,
        bucklingCoeffK: 0.43,
        slendernessLambda: 0,
        reductionFactorRho: 1,
        effectiveWidthMm: 0,
        isFullyEffective: true,
      };

  // Iterative neutral axis shift for effective section in bending (compressive top flange + web)
  let yNa = D / 2; // measured from extreme compression fiber (top)
  let webEff: WinterEffectiveWidthResult = {
    flatWidthMm: flatWeb,
    bucklingCoeffK: 23.9,
    slendernessLambda: 0,
    reductionFactorRho: 1,
    effectiveWidthMm: flatWeb,
    isFullyEffective: true,
  };
  let ixEff = grossIx;

  for (let iter = 0; iter < 8; iter++) {
    // Web stress ratio psi = f2 / f1 (f1 > 0 comp at top of flat web, f2 at bottom)
    const yWebTop = bendDeduction;
    const yWebBot = D - bendDeduction;
    const f1 = fy * ((yNa - yWebTop) / Math.max(yNa, D - yNa));
    const f2 = fy * ((yNa - yWebBot) / Math.max(yNa, D - yNa));
    const psi = f1 > 1e-6 ? f2 / f1 : -1;
    // AISI S100 Eq. B2.3-4 web plate buckling coefficient k
    const kWeb = 4 + 2 * Math.pow(1 - psi, 3) + 2 * (1 - psi);
    webEff = computeWinterEffectiveWidth(flatWeb, t, Math.max(1e-6, f1), kWeb, E);

    // Effective web sub-elements: b1 (near comp flange) and b2 (near NA)
    const compWebLen = Math.max(0, Math.min(flatWeb, yNa - yWebTop));
    const b1 = webEff.effectiveWidthMm / (3 - psi);
    const b2 =
      psi <= -0.236
        ? webEff.effectiveWidthMm / 2
        : webEff.effectiveWidthMm - b1;
    const ineffectiveWebLen = Math.max(0, compWebLen - (b1 + b2));

    // Build strip list (area, y_from_top, local_I)
    interface Strip {
      a: number;
      y: number;
      i0: number;
    }
    const strips: Strip[] = [];
    // Top compression flange (effective)
    strips.push({ a: flangeEff.effectiveWidthMm * t, y: t / 2, i0: (flangeEff.effectiveWidthMm * Math.pow(t, 3)) / 12 });
    // Bottom tension flange (fully effective)
    strips.push({ a: areaFlange, y: D - t / 2, i0: (flatFlange * Math.pow(t, 3)) / 12 });
    // Top compression lip (effective)
    if (hasLip) {
      const dEff = lipEff.effectiveWidthMm;
      strips.push({ a: dEff * t, y: bendDeduction + dEff / 2, i0: (t * Math.pow(dEff, 3)) / 12 });
      // Bottom tension lip (fully effective)
      strips.push({ a: areaLip, y: D - bendDeduction - flatLip / 2, i0: (t * Math.pow(flatLip, 3)) / 12 });
    }
    // Corners (fully effective)
    const yCornerTop = bendDeduction - (2 * rMid) / Math.PI;
    const yCornerBot = D - yCornerTop;
    const topCorners = hasLip ? 2 : 1;
    strips.push({ a: topCorners * areaCorner, y: yCornerTop, i0: 0 });
    strips.push({ a: topCorners * areaCorner, y: yCornerBot, i0: 0 });
    // Web: gross web minus ineffective compression strip
    strips.push({ a: areaWeb, y: D / 2, i0: iWebGross });
    if (ineffectiveWebLen > 1e-6) {
      const yIneff = yWebTop + b1 + ineffectiveWebLen / 2;
      strips.push({
        a: -ineffectiveWebLen * t,
        y: yIneff,
        i0: -(t * Math.pow(ineffectiveWebLen, 3)) / 12,
      });
    }

    let sumA = 0;
    let sumAy = 0;
    for (const st of strips) {
      sumA += st.a;
      sumAy += st.a * st.y;
    }
    const nextYNa = sumAy / Math.max(1e-9, sumA);
    let nextI = 0;
    for (const st of strips) {
      nextI += st.i0 + st.a * Math.pow(st.y - nextYNa, 2);
    }
    ixEff = Math.min(grossIx, Math.max(0, nextI));
    if (Math.abs(nextYNa - yNa) < 1e-4) {
      yNa = nextYNa;
      break;
    }
    yNa = nextYNa;
  }

  // Governing extreme fiber distance for bending
  const cMax = Math.max(yNa, D - yNa);
  const seEff = ixEff / cMax;

  // Nominal & design flexural strength (AISI S100 F3.1: Mn = Se * Fy)
  const mnKnM = (seEff * fy) / 1e6;
  const phiMnKnM = phiBending * mnKnM;

  // Stub-column effective area Ae under uniform compression (web k = 4.0)
  const webUniformComp = computeWinterEffectiveWidth(flatWeb, t, fy, 4.0, E);
  const lipUniformComp = hasLip
    ? computeWinterEffectiveWidth(flatLip, t, fy, 0.43, E)
    : lipEff;
  const aeMm2 =
    webUniformComp.effectiveWidthMm * t +
    2 * flangeEff.effectiveWidthMm * t +
    2 * lipUniformComp.effectiveWidthMm * t +
    numCorners * areaCorner;
  const pnKn = (aeMm2 * fy) / 1e3;
  const phiPnKn = phiCompression * pnKn;

  const flexuralUtil = appliedMomentKnM > 0 ? appliedMomentKnM / Math.max(1e-9, phiMnKnM) : 0;
  const axialUtil = appliedAxialKn > 0 ? appliedAxialKn / Math.max(1e-9, phiPnKn) : 0;
  const combinedUtil = flexuralUtil + axialUtil;

  return {
    grade,
    yieldStressMpa: fy,
    elasticModulusMpa: E,
    flatWebWidthMm: flatWeb,
    flatFlangeWidthMm: flatFlange,
    flatLipWidthMm: flatLip,
    grossAreaMm2: grossArea,
    grossInertiaIxMm4: grossIx,
    grossSectionModulusSxMm3: grossSx,
    flangeEffective: flangeEff,
    lipEffective: lipEff,
    webEffective: webEff,
    effectiveAreaMm2: aeMm2,
    effectiveInertiaIxEffMm4: ixEff,
    effectiveSectionModulusSeMm3: seEff,
    effectiveNeutralAxisFromCompMm: yNa,
    nominalMomentMnKnM: mnKnM,
    designMomentPhiMnKnM: phiMnKnM,
    stubColumnNominalPnKn: pnKn,
    stubColumnDesignPhiPnKn: phiPnKn,
    flexuralUtilization: flexuralUtil,
    axialUtilization: axialUtil,
    combinedUtilization: combinedUtil,
    passesDesign: combinedUtil <= 1.0,
  };
}
