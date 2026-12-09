/**
 * NDS 2018 Structural Timber & Glulam Member Design (ASD)
 *
 * Benchmarks commercial timber structural CAD/CAE packages (Dlubal RFEM Timber,
 * Tekla Structural Designer, Enercalc, ForteWEB) with codified NDS 2018 equations:
 *  - Reference design values (Fb, Fv, Fc, Fc_perp, E, Emin) for sawn lumber & glulam
 *  - NDS adjustment factors: load duration (CD), wet service (CM), temperature (Ct),
 *    glulam volume factor (CV), repetitive member (Cr), beam lateral-torsional stability (CL),
 *    and Ylinen column stability (CP)
 *  - Flexural, horizontal shear, end bearing, axial compression, and combined bending + axial
 *    interaction checks (NDS Section 3.9.2)
 *  - Instantaneous live-load and creep-adjusted total-load deflection checks (Kcr = 1.5 dry / 2.0 wet)
 */

export type TimberProductKind = 'sawn-lumber' | 'glulam';
export type LoadDurationClass =
  | 'permanent'
  | 'ten-year'
  | 'two-month-snow'
  | 'seven-day-roof'
  | 'ten-minute-wind-seismic'
  | 'impact';

export interface TimberSpeciesGrade {
  readonly name?: string;
  readonly productKind: TimberProductKind;
  /** Reference bending stress F_b (MPa). */
  readonly fbMPa: number;
  /** Reference shear stress parallel to grain F_v (MPa). */
  readonly fvMPa: number;
  /** Reference compression parallel to grain F_c (MPa). */
  readonly fcMPa: number;
  /** Reference compression perpendicular to grain F_c_perp (MPa). */
  readonly fcPerpMPa: number;
  /** Reference modulus of elasticity E (MPa). */
  readonly eMPa: number;
  /** Reference stability modulus of elasticity E_min (MPa). */
  readonly eMinMPa: number;
  /** Glulam volume factor exponent denominator x (10 for Douglas Fir/SP, 20 for Southern Pine). */
  readonly glulamVolumeExponentX?: number;
}

export interface TimberMemberInput {
  readonly material: TimberSpeciesGrade;
  /** Cross-section breadth b (mm). */
  readonly widthBMM: number;
  /** Cross-section depth d (mm). */
  readonly depthDMM: number;
  /** Simply supported clear span L (m). */
  readonly spanM: number;
  /** Unbraced compression edge length l_u for lateral-torsional buckling (m, defaults to spanM). */
  readonly unbracedLengthM?: number;
  /** Effective column buckling length l_e (m, defaults to spanM; used when axialCompressionKN > 0). */
  readonly columnEffectiveLengthM?: number;
  /** Load duration class (determines NDS C_D). */
  readonly loadDuration: LoadDurationClass;
  /** Wet service condition (MC > 19% sawn or > 16% glulam). */
  readonly wetService?: boolean;
  /** Sustained operating temperature (C, defaults to 25 C). */
  readonly temperatureC?: number;
  /** Repetitive member factor applicable (3+ joists spaced <= 610 mm, sawn lumber only). */
  readonly repetitiveMember?: boolean;
  /** Uniformly distributed dead load w_D (kN/m). */
  readonly deadLoadKNPerM: number;
  /** Uniformly distributed live/snow load w_L (kN/m). */
  readonly liveLoadKNPerM: number;
  /** Optional concentric axial compression load P (kN, defaults to 0). */
  readonly axialCompressionKN?: number;
  /** Support bearing length l_b (mm, defaults to 90 mm). */
  readonly bearingLengthMM?: number;
  /** Required live-load deflection span ratio denominator (defaults to 360 for L/360). */
  readonly liveDeflectionLimitRatio?: number;
  /** Required total-load deflection span ratio denominator (defaults to 240 for L/240). */
  readonly totalDeflectionLimitRatio?: number;
}

export interface TimberMemberResult {
  readonly areaMM2: number;
  readonly sectionModulusSxMM3: number;
  readonly momentOfInertiaIxMM4: number;
  readonly loadDurationCD: number;
  readonly wetServiceCMFlexure: number;
  readonly temperatureFactorCt: number;
  readonly volumeFactorCV: number;
  readonly beamStabilityCL: number;
  readonly columnStabilityCP: number;
  readonly adjustedFbMPa: number;
  readonly adjustedFvMPa: number;
  readonly adjustedFcMPa: number;
  readonly adjustedFcPerpMPa: number;
  readonly adjustedEMPa: number;
  readonly maxMomentKNM: number;
  readonly maxShearKN: number;
  readonly actualBendingStressMPa: number;
  readonly actualShearStressMPa: number;
  readonly actualBearingStressMPa: number;
  readonly actualCompressionStressMPa: number;
  readonly bendingUtilization: number;
  readonly shearUtilization: number;
  readonly bearingUtilization: number;
  readonly combinedInteractionRatio: number;
  readonly liveDeflectionMM: number;
  readonly totalCreepDeflectionMM: number;
  readonly liveDeflectionRatio: number;
  readonly totalDeflectionRatio: number;
  readonly strengthCompliant: boolean;
  readonly deflectionCompliant: boolean;
  readonly overallCompliant: boolean;
}

const LOAD_DURATION_CD: Record<LoadDurationClass, number> = {
  permanent: 0.9,
  'ten-year': 1.0,
  'two-month-snow': 1.15,
  'seven-day-roof': 1.25,
  'ten-minute-wind-seismic': 1.6,
  impact: 2.0,
};

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
}

/**
 * NDS 2018 Table 2.3.2 Load Duration Factor C_D.
 */
export function ndsLoadDurationFactor(duration: LoadDurationClass): number {
  return LOAD_DURATION_CD[duration];
}

/**
 * NDS 2018 Section 3.3.3 Beam Lateral-Torsional Stability Factor C_L.
 */
export function computeNdsBeamStabilityCL(
  widthBMM: number,
  depthDMM: number,
  unbracedLengthM: number,
  fbStarMPa: number,
  eMinPrimeMPa: number,
): number {
  if (depthDMM <= widthBMM || unbracedLengthM <= 1e-6) {
    return 1.0;
  }
  const luMM = unbracedLengthM * 1000;
  // NDS Table 3.3.3 effective length l_e for uniformly loaded simply supported beam:
  const leMM = luMM / depthDMM < 7 ? 2.06 * luMM : 1.63 * luMM + 3 * depthDMM;
  // Slenderness ratio R_B = sqrt(l_e * d / b^2) <= 50
  const rb = Math.min(50, Math.sqrt((leMM * depthDMM) / (widthBMM * widthBMM)));
  const fbE = (1.2 * eMinPrimeMPa) / (rb * rb);
  const ratio = fbE / fbStarMPa;
  const term = (1 + ratio) / 1.9;
  const disc = Math.max(0, term * term - ratio / 0.95);
  return Math.min(1.0, term - Math.sqrt(disc));
}

/**
 * NDS 2018 Section 3.7.1 Ylinen Column Stability Factor C_P.
 */
export function computeNdsColumnStabilityCP(
  minDimensionMM: number,
  effectiveLengthM: number,
  fcStarMPa: number,
  eMinPrimeMPa: number,
  productKind: TimberProductKind,
): number {
  if (effectiveLengthM <= 1e-6) return 1.0;
  const leOverD = (effectiveLengthM * 1000) / minDimensionMM;
  const fcE = (0.822 * eMinPrimeMPa) / (leOverD * leOverD);
  const c = productKind === 'glulam' ? 0.9 : 0.8;
  const ratio = fcE / fcStarMPa;
  const term = (1 + ratio) / (2 * c);
  const disc = Math.max(0, term * term - ratio / c);
  return Math.min(1.0, term - Math.sqrt(disc));
}

/**
 * Performs NDS 2018 ASD structural timber / glulam beam and beam-column verification.
 */
export function analyzeTimberMemberNds(input: TimberMemberInput): TimberMemberResult {
  const mat = input.material;
  assertPositive(mat.fbMPa, 'material.fbMPa');
  assertPositive(mat.fvMPa, 'material.fvMPa');
  assertPositive(mat.fcMPa, 'material.fcMPa');
  assertPositive(mat.fcPerpMPa, 'material.fcPerpMPa');
  assertPositive(mat.eMPa, 'material.eMPa');
  assertPositive(mat.eMinMPa, 'material.eMinMPa');
  assertPositive(input.widthBMM, 'widthBMM');
  assertPositive(input.depthDMM, 'depthDMM');
  assertPositive(input.spanM, 'spanM');
  assertNonNegative(input.deadLoadKNPerM, 'deadLoadKNPerM');
  assertNonNegative(input.liveLoadKNPerM, 'liveLoadKNPerM');

  const b = input.widthBMM;
  const d = input.depthDMM;
  const L = input.spanM;
  const lu = input.unbracedLengthM ?? L;
  const leCol = input.columnEffectiveLengthM ?? L;
  const wet = input.wetService ?? false;
  const tempC = input.temperatureC ?? 25;
  const axialP = input.axialCompressionKN ?? 0;
  const bearingLenMM = input.bearingLengthMM ?? 90;
  const liveLimitRatio = input.liveDeflectionLimitRatio ?? 360;
  const totalLimitRatio = input.totalDeflectionLimitRatio ?? 240;

  assertNonNegative(lu, 'unbracedLengthM');
  assertNonNegative(leCol, 'columnEffectiveLengthM');
  assertNonNegative(axialP, 'axialCompressionKN');
  assertPositive(bearingLenMM, 'bearingLengthMM');

  const areaMM2 = b * d;
  const sectionModulusSxMM3 = (b * d * d) / 6;
  const momentOfInertiaIxMM4 = (b * Math.pow(d, 3)) / 12;

  const cd = ndsLoadDurationFactor(input.loadDuration);

  // Wet service factors C_M (NDS Supplement Table 4A / Table 5A)
  const isGlulam = mat.productKind === 'glulam';
  const cmFb = wet ? (isGlulam ? 0.8 : 0.85) : 1.0;
  const cmFv = wet ? (isGlulam ? 0.875 : 0.97) : 1.0;
  const cmFc = wet ? (isGlulam ? 0.73 : 0.8) : 1.0;
  const cmFcPerp = wet ? (isGlulam ? 0.53 : 0.67) : 1.0;
  const cmE = wet ? (isGlulam ? 0.833 : 0.9) : 1.0;

  // Temperature factor C_t (NDS Table 2.3.3, dry/wet interpolation above 38 C / 100 F)
  let ct = 1.0;
  if (tempC > 52) {
    ct = wet ? 0.5 : 0.7;
  } else if (tempC > 38) {
    ct = wet ? 0.7 : 0.8;
  }

  const cr = !isGlulam && input.repetitiveMember ? 1.15 : 1.0;

  // Glulam Volume Factor C_V (NDS 5.3.6): (21ft/L)^(1/x) * (12in/d)^(1/x) * (5.125in/b)^(1/x) <= 1.0
  let cv = 1.0;
  if (isGlulam) {
    const x = mat.glulamVolumeExponentX ?? 10;
    const lFt = L * 3.28084;
    const dIn = d / 25.4;
    const bIn = b / 25.4;
    cv = Math.min(1.0, Math.pow((21 / lFt) * (12 / dIn) * (5.125 / bIn), 1 / x));
  }

  const ePrimeMPa = mat.eMPa * cmE * ct;
  const eMinPrimeMPa = mat.eMinMPa * cmE * ct;

  const fbStar = mat.fbMPa * cd * cmFb * ct * cr;
  const cl = computeNdsBeamStabilityCL(b, d, lu, fbStar, eMinPrimeMPa);

  // NDS 5.3.6: For glulam, use smaller of C_L and C_V (do not apply both simultaneously)
  const adjustedFbMPa = isGlulam ? fbStar * Math.min(cl, cv) : fbStar * cl;
  const adjustedFvMPa = mat.fvMPa * cd * cmFv * ct;
  const adjustedFcPerpMPa = mat.fcPerpMPa * cmFcPerp * ct;

  const fcStar = mat.fcMPa * cd * cmFc * ct;
  const cp = computeNdsColumnStabilityCP(Math.min(b, d), leCol, fcStar, eMinPrimeMPa, mat.productKind);
  const adjustedFcMPa = fcStar * cp;

  // Simply supported uniform load demands
  const wTotal = input.deadLoadKNPerM + input.liveLoadKNPerM;
  const maxMomentKNM = (wTotal * L * L) / 8;
  const maxShearKN = (wTotal * L) / 2;
  // NDS 3.4.3.1: critical shear at distance d from support face
  const criticalShearKN = Math.max(0, maxShearKN - wTotal * (d / 1000));

  const actualBendingStressMPa = (maxMomentKNM * 1e6) / sectionModulusSxMM3;
  // Rectangular section parabolic shear stress: f_v = 1.5 * V / (b * d)
  const actualShearStressMPa = (1.5 * criticalShearKN * 1000) / areaMM2;
  const actualBearingStressMPa = (maxShearKN * 1000) / (b * bearingLenMM);
  const actualCompressionStressMPa = (axialP * 1000) / areaMM2;

  const bendingUtilization = actualBendingStressMPa / adjustedFbMPa;
  const shearUtilization = actualShearStressMPa / adjustedFvMPa;
  const bearingUtilization = actualBearingStressMPa / adjustedFcPerpMPa;

  // NDS Section 3.9.2 Combined Bending and Axial Compression:
  // (f_c / F_c')^2 + f_b / (F_b' * (1 - f_c / F_cE1)) <= 1.0
  let combinedInteractionRatio = bendingUtilization;
  if (axialP > 0) {
    const fcE1 = (0.822 * eMinPrimeMPa) / Math.pow((leCol * 1000) / d, 2);
    const ampDenom = Math.max(1e-4, 1 - actualCompressionStressMPa / fcE1);
    const compRatio = actualCompressionStressMPa / adjustedFcMPa;
    combinedInteractionRatio = compRatio * compRatio + bendingUtilization / ampDenom;
  }

  // Simply supported uniform load deflections: delta = 5 * w * L^4 / (384 * E' * I)
  // w in kN/m = N/mm, L in mm
  const lMM = L * 1000;
  const deflDeadMM = (5 * input.deadLoadKNPerM * Math.pow(lMM, 4)) / (384 * ePrimeMPa * momentOfInertiaIxMM4);
  const liveDeflectionMM =
    (5 * input.liveLoadKNPerM * Math.pow(lMM, 4)) / (384 * ePrimeMPa * momentOfInertiaIxMM4);
  // NDS Section 3.5.2 creep factor K_cr = 1.5 (dry seasoned / glulam) or 2.0 (wet)
  const kCr = wet ? 2.0 : 1.5;
  const totalCreepDeflectionMM = kCr * deflDeadMM + liveDeflectionMM;

  const liveDeflectionRatio =
    liveDeflectionMM > 1e-9 ? lMM / liveDeflectionMM : Number.POSITIVE_INFINITY;
  const totalDeflectionRatio =
    totalCreepDeflectionMM > 1e-9 ? lMM / totalCreepDeflectionMM : Number.POSITIVE_INFINITY;

  const strengthCompliant =
    combinedInteractionRatio <= 1.0 + 1e-9 &&
    shearUtilization <= 1.0 + 1e-9 &&
    bearingUtilization <= 1.0 + 1e-9;
  const deflectionCompliant =
    liveDeflectionRatio >= liveLimitRatio - 1e-9 &&
    totalDeflectionRatio >= totalLimitRatio - 1e-9;

  return {
    areaMM2,
    sectionModulusSxMM3,
    momentOfInertiaIxMM4,
    loadDurationCD: cd,
    wetServiceCMFlexure: cmFb,
    temperatureFactorCt: ct,
    volumeFactorCV: cv,
    beamStabilityCL: cl,
    columnStabilityCP: cp,
    adjustedFbMPa,
    adjustedFvMPa,
    adjustedFcMPa,
    adjustedFcPerpMPa,
    adjustedEMPa: ePrimeMPa,
    maxMomentKNM,
    maxShearKN,
    actualBendingStressMPa,
    actualShearStressMPa,
    actualBearingStressMPa,
    actualCompressionStressMPa,
    bendingUtilization,
    shearUtilization,
    bearingUtilization,
    combinedInteractionRatio,
    liveDeflectionMM,
    totalCreepDeflectionMM,
    liveDeflectionRatio,
    totalDeflectionRatio,
    strengthCompliant,
    deflectionCompliant,
    overallCompliant: strengthCompliant && deflectionCompliant,
  };
}
