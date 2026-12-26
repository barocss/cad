// Wave 11 Item 2 (#2313): BASF / Bayer / Bonenberger Polymer Cantilever & Annular Snap-Fit
// Mechanics Calculator (tapered beam exact integration, wall-flexibility Q-factor, base fillet
// stress concentration, mating insertion & pull-out retention forces).

import {
  assertAllFiniteFields,
  assertFiniteRange,
  assertNonNegative,
  assertOwnKey,
} from '../internal/validation.js';

export type PolymerSnapMaterialId =
  | 'abs'
  | 'pc'
  | 'pa66-dry'
  | 'pa66-conditioned'
  | 'pom-acetal'
  | 'pp'
  | 'pbt'
  | 'peek'
  | 'pa66-gf30';

export interface PolymerSnapMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Secant / flexural elastic modulus E in MPa. */
  readonly flexuralModulusMPa: number;
  /** Poisson's ratio nu. */
  readonly poissonsRatio: number;
  /** Allowable short-term reusable snap-fit design strain (fraction, e.g. 0.025 = 2.5%). */
  readonly allowableStrain: number;
  /** Material yield strain (fraction, e.g. 0.05 = 5%). */
  readonly yieldStrain: number;
  /** Typical polymer-on-polymer kinetic friction coefficient mu. */
  readonly frictionMu: number;
}

/**
 * Calibrated BASF / Bayer / DuPont thermoplastic snap-fit material design table.
 */
export const POLYMER_SNAP_MATERIALS: Readonly<Record<PolymerSnapMaterialId, PolymerSnapMaterialSpec>> = {
  abs: {
    id: 'abs',
    name: 'ABS (Injection Grade)',
    flexuralModulusMPa: 2_300,
    poissonsRatio: 0.35,
    allowableStrain: 0.025,
    yieldStrain: 0.045,
    frictionMu: 0.35,
  },
  pc: {
    id: 'pc',
    name: 'Polycarbonate (PC)',
    flexuralModulusMPa: 2_400,
    poissonsRatio: 0.37,
    allowableStrain: 0.035,
    yieldStrain: 0.060,
    frictionMu: 0.38,
  },
  'pa66-dry': {
    id: 'pa66-dry',
    name: 'Nylon PA66 (Dry-as-Molded)',
    flexuralModulusMPa: 2_800,
    poissonsRatio: 0.39,
    allowableStrain: 0.035,
    yieldStrain: 0.055,
    frictionMu: 0.28,
  },
  'pa66-conditioned': {
    id: 'pa66-conditioned',
    name: 'Nylon PA66 (50% RH Conditioned)',
    flexuralModulusMPa: 1_400,
    poissonsRatio: 0.40,
    allowableStrain: 0.050,
    yieldStrain: 0.080,
    frictionMu: 0.25,
  },
  'pom-acetal': {
    id: 'pom-acetal',
    name: 'Acetal Copolymer / Homopolymer (POM)',
    flexuralModulusMPa: 2_700,
    poissonsRatio: 0.35,
    allowableStrain: 0.040,
    yieldStrain: 0.070,
    frictionMu: 0.20,
  },
  pp: {
    id: 'pp',
    name: 'Polypropylene Homopolymer (PP)',
    flexuralModulusMPa: 1_500,
    poissonsRatio: 0.42,
    allowableStrain: 0.045,
    yieldStrain: 0.085,
    frictionMu: 0.30,
  },
  pbt: {
    id: 'pbt',
    name: 'Polybutylene Terephthalate (PBT Unfilled)',
    flexuralModulusMPa: 2_600,
    poissonsRatio: 0.38,
    allowableStrain: 0.030,
    yieldStrain: 0.050,
    frictionMu: 0.25,
  },
  peek: {
    id: 'peek',
    name: 'PEEK (Unfilled)',
    flexuralModulusMPa: 3_800,
    poissonsRatio: 0.38,
    allowableStrain: 0.030,
    yieldStrain: 0.050,
    frictionMu: 0.30,
  },
  'pa66-gf30': {
    id: 'pa66-gf30',
    name: 'Nylon PA66 + 30% Glass Fiber',
    flexuralModulusMPa: 8_500,
    poissonsRatio: 0.35,
    allowableStrain: 0.012,
    yieldStrain: 0.025,
    frictionMu: 0.25,
  },
};

export interface CantileverSnapFitSpec {
  /** Beam length L from root wall to undercut engagement tip (mm). */
  readonly lengthMM: number;
  /** Beam thickness at the root h0 (mm). */
  readonly baseThicknessMM: number;
  /** Optional beam thickness at the tip h1 (mm; defaults to baseThicknessMM = straight beam). */
  readonly tipThicknessMM?: number;
  /** Beam width at the root b0 (mm). */
  readonly baseWidthMM: number;
  /** Optional beam width at the tip b1 (mm; defaults to baseWidthMM = uniform width). */
  readonly tipWidthMM?: number;
  /** Required undercut deflection y during assembly (mm). */
  readonly undercutMM: number;
  /** Lead-in engagement ramp angle alpha in degrees (typical: 25..40 deg). */
  readonly leadInAngleDeg: number;
  /** Return / retention hook angle beta in degrees (typical: 45..70 separable, 90 permanent; default: 90). */
  readonly returnAngleDeg?: number;
  /** Root fillet radius r at beam-to-wall junction in mm (recommended >= 0.5 * h0; default: 0.5 * h0). */
  readonly rootFilletRadiusMM?: number;
  readonly material: PolymerSnapMaterialId | PolymerSnapMaterialSpec;
  /** Optional override for sliding friction coefficient mu. */
  readonly frictionMu?: number;
  /** Include BASF wall-flexibility deflection magnification factor Q (default: true). */
  readonly includeWallFlexibilityQ?: boolean;
}

export interface CantileverSnapFitResult {
  readonly materialId: string;
  readonly aspectRatioLOverH: number;
  readonly thicknessTaperRatio: number;
  readonly widthTaperRatio: number;
  /** Exact deflection magnification factor K vs a uniform rectangular cantilever (>= 1 for tapered beams). */
  readonly taperDeflectionFactorK: number;
  /** BASF supporting-wall flexibility magnification factor Q (>= 1). */
  readonly wallFlexibilityFactorQ: number;
  /** Root fillet bending stress-concentration factor Kt (>= 1). */
  readonly rootStressConcentrationKt: number;
  /** Lateral beam deflection force P at full undercut y (N). */
  readonly lateralDeflectionForceN: number;
  /** Peak nominal outer-fiber bending strain along beam (fraction, e.g. 0.02 = 2%). */
  readonly peakNominalStrain: number;
  /** Peak local strain including root fillet concentration Kt (fraction). */
  readonly peakLocalStrain: number;
  /** Peak nominal outer-fiber bending stress (MPa). */
  readonly peakBendingStressMPa: number;
  /** Material allowable design strain (fraction). */
  readonly allowableStrain: number;
  /** Maximum allowable undercut deflection y_max at allowableStrain (mm). */
  readonly maxAllowableUndercutMM: number;
  /** Strain safety factor = allowableStrain / peakNominalStrain (and local SF with Kt). */
  readonly strainSafetyFactor: number;
  readonly localStrainSafetyFactor: number;
  /** Axial mating insertion force W_insert (N). */
  readonly matingInsertionForceN: number;
  /** Axial pull-out disengagement force W_pull (N; Infinity if permanently self-locking). */
  readonly retentionPullOutForceN: number;
  /** True if return angle locks permanently (mu * tan(beta) >= 1 or beta >= 90 deg). */
  readonly isPermanentLock: boolean;
  readonly passesStrainCheck: boolean;
}

function resolvePolymer(m: PolymerSnapMaterialId | PolymerSnapMaterialSpec): PolymerSnapMaterialSpec {
  return typeof m === 'string' ? assertOwnKey(POLYMER_SNAP_MATERIALS, m, 'material') : m;
}

/**
 * Estimates root fillet stress concentration factor Kt for a stepped cantilever plate
 * (BASF / Peterson r/h curve: r/h = 0.5 -> Kt ~= 1.35, r/h = 0.25 -> Kt ~= 1.65, r/h = 0.1 -> Kt ~= 2.15).
 */
function computeRootFilletKt(rOverH: number): number {
  const ratio = Math.max(0.05, Math.min(2.0, rOverH));
  if (ratio >= 0.6) return 1.0 + 0.18 / Math.pow(ratio, 0.7);
  return 1.0 + 0.25 * Math.pow(ratio, -0.68);
}

/**
 * Analyzes a straight or linearly tapered polymer cantilever snap-fit beam per BASF / Bayer / Bonenberger.
 */
export function analyzeCantileverSnapFit(spec: CantileverSnapFitSpec): CantileverSnapFitResult {
  assertAllFiniteFields(spec, 'analyzeCantileverSnapFit');
  const L = spec.lengthMM;
  const h0 = spec.baseThicknessMM;
  const h1 = spec.tipThicknessMM ?? h0;
  const b0 = spec.baseWidthMM;
  const b1 = spec.tipWidthMM ?? b0;
  const y = spec.undercutMM;
  if (!(L > 0) || !(h0 > 0) || !(h1 > 0) || !(b0 > 0) || !(b1 > 0) || !(y > 0)) {
    throw new Error('CantileverSnapFitSpec requires positive lengthMM, thicknesses, widths, and undercutMM.');
  }

  const mat = resolvePolymer(spec.material);
  const E = mat.flexuralModulusMPa;
  const mu = assertNonNegative(spec.frictionMu ?? mat.frictionMu, 'frictionMu');
  const leadInDeg = assertFiniteRange(spec.leadInAngleDeg, 'leadInAngleDeg', 0, 90, {
    minExclusive: true,
  });
  const betaDeg = assertFiniteRange(spec.returnAngleDeg ?? 90, 'returnAngleDeg', 0, 90, {
    minExclusive: true,
  });
  const rootFilletR = assertNonNegative(
    spec.rootFilletRadiusMM ?? 0.5 * h0,
    'rootFilletRadiusMM',
  );
  const aspectRatio = L / h0;

  // BASF supporting-wall flexibility magnification factor Q (accounts for elastic rotation at root wall)
  const Q =
    spec.includeWallFlexibilityQ !== false
      ? 1 + 2.2 / Math.pow(Math.max(1.5, aspectRatio), 1.25)
      : 1.0;

  // Exact numerical Euler-Bernoulli integration (40-subdivision Simpson) for arbitrary thickness & width taper:
  // tip deflection per unit lateral force = (1 / E) * integral_0^L ((L - x)^2 / I(x)) dx
  const steps = 40;
  const dx = L / steps;
  let flexIntegral = 0;
  for (let i = 0; i <= steps; i++) {
    const x = i * dx;
    const u = x / L;
    const hx = h0 + u * (h1 - h0);
    const bx = b0 + u * (b1 - b0);
    const Ix = (bx * hx * hx * hx) / 12;
    const integrand = ((L - x) * (L - x)) / Ix;
    const weight = i === 0 || i === steps ? 1 : i % 2 === 1 ? 4 : 2;
    flexIntegral += weight * integrand;
  }
  flexIntegral *= dx / 3;

  // Compare to uniform beam reference integral: L^3 / (3 * I0)
  const I0 = (b0 * h0 * h0 * h0) / 12;
  const uniformIntegral = (L * L * L) / (3 * I0);
  const taperDeflectionFactorK = flexIntegral / uniformIntegral;

  // Effective tip compliance including supporting wall flexibility Q
  const complianceMMPerN = (flexIntegral * Q) / E;
  const lateralForceN = y / complianceMMPerN;

  // Scan outer-fiber nominal bending strain along beam x in [0..L]
  let peakNominalStrain = 0;
  for (let i = 0; i <= steps; i++) {
    const x = i * dx;
    const u = x / L;
    const hx = h0 + u * (h1 - h0);
    const bx = b0 + u * (b1 - b0);
    const Ix = (bx * hx * hx * hx) / 12;
    const M = lateralForceN * (L - x);
    const strainX = (M * (hx * 0.5)) / (E * Ix);
    if (strainX > peakNominalStrain) peakNominalStrain = strainX;
  }

  const rootStressConcentrationKt = computeRootFilletKt(rootFilletR / h0);
  const rootStrain = (lateralForceN * L * (h0 * 0.5)) / (E * I0);
  const peakLocalStrain = Math.max(peakNominalStrain, rootStrain * rootStressConcentrationKt);
  const peakBendingStressMPa = peakNominalStrain * E;

  // Max allowable undercut at material allowable design strain (linear in y)
  const maxAllowableUndercutMM =
    peakNominalStrain > 1e-12 ? y * (mat.allowableStrain / peakNominalStrain) : Infinity;
  const strainSafetyFactor = peakNominalStrain > 1e-12 ? mat.allowableStrain / peakNominalStrain : Infinity;
  const localStrainSafetyFactor = peakLocalStrain > 1e-12 ? mat.yieldStrain / peakLocalStrain : Infinity;

  // Axial mating insertion force W = P * (mu + tan(alpha)) / (1 - mu * tan(alpha))
  // Self-locks (Infinity) when alpha >= 90 deg or 1 - mu * tan(alpha) <= 0
  let matingInsertionForceN = Infinity;
  if (leadInDeg < 90) {
    const alphaRad = (leadInDeg * Math.PI) / 180;
    const tanAlpha = Math.tan(alphaRad);
    const denomIns = 1 - mu * tanAlpha;
    if (denomIns > 1e-6) {
      matingInsertionForceN = lateralForceN * ((mu + tanAlpha) / denomIns);
    }
  }

  // Return / pull-out retention force
  let isPermanentLock = betaDeg >= 89.5;
  let retentionPullOutForceN = Infinity;
  if (!isPermanentLock) {
    const betaRad = (betaDeg * Math.PI) / 180;
    const tanBeta = Math.tan(betaRad);
    const denomPull = 1 - mu * tanBeta;
    if (denomPull <= 1e-6) {
      isPermanentLock = true;
      retentionPullOutForceN = Infinity;
    } else {
      retentionPullOutForceN = lateralForceN * ((mu + tanBeta) / denomPull);
    }
  }

  return {
    materialId: mat.id,
    aspectRatioLOverH: aspectRatio,
    thicknessTaperRatio: h1 / h0,
    widthTaperRatio: b1 / b0,
    taperDeflectionFactorK,
    wallFlexibilityFactorQ: Q,
    rootStressConcentrationKt,
    lateralDeflectionForceN: lateralForceN,
    peakNominalStrain,
    peakLocalStrain,
    peakBendingStressMPa,
    allowableStrain: mat.allowableStrain,
    maxAllowableUndercutMM,
    strainSafetyFactor,
    localStrainSafetyFactor,
    matingInsertionForceN,
    retentionPullOutForceN,
    isPermanentLock,
    passesStrainCheck: strainSafetyFactor >= 1.0 && localStrainSafetyFactor >= 1.0,
  };
}

export interface AnnularSnapFitSpec {
  /** Nominal mating diameter D at the annular snap ring (mm). */
  readonly matingDiameterMM: number;
  /** Radial undercut interference y per side (mm). */
  readonly radialUndercutMM: number;
  /** Outer expanding hub/cap outer diameter Do (mm, > matingDiameterMM). */
  readonly hubOuterDiameterMM: number;
  /** Axial engagement band length L (mm). */
  readonly engagementLengthMM: number;
  /** Lead-in chamfer angle alpha in degrees. */
  readonly leadInAngleDeg: number;
  /** Return release angle beta in degrees (default: 45). */
  readonly returnAngleDeg?: number;
  readonly material: PolymerSnapMaterialId | PolymerSnapMaterialSpec;
  /** Optional friction coefficient override. */
  readonly frictionMu?: number;
}

export interface AnnularSnapFitResult {
  readonly materialId: string;
  /** Circumferential hoop strain epsilon_theta = 2 * y / D (fraction). */
  readonly hoopStrain: number;
  readonly allowableStrain: number;
  readonly strainSafetyFactor: number;
  /** Bayer geometric stiffness factor X. */
  readonly geometryFactorX: number;
  /** Radial expansion pressure p (MPa) and total radial normal force P (N). */
  readonly radialPressureMPa: number;
  readonly radialExpansionForceN: number;
  /** Axial mating insertion force W_insert (N). */
  readonly matingInsertionForceN: number;
  /** Axial pull-off retention force W_pull (N; Infinity if permanently locked). */
  readonly retentionPullOffForceN: number;
  readonly passesStrainCheck: boolean;
}

/**
 * Analyzes a cylindrical annular press-on polymer snap-fit per Bayer / BASF Annular Snap-Fit theory.
 */
export function analyzeAnnularSnapFit(spec: AnnularSnapFitSpec): AnnularSnapFitResult {
  assertAllFiniteFields(spec, 'analyzeAnnularSnapFit');
  const D = spec.matingDiameterMM;
  const Do = spec.hubOuterDiameterMM;
  const y = spec.radialUndercutMM;
  const L = spec.engagementLengthMM;
  if (!(D > 0) || !(Do > D) || !(y > 0) || !(L > 0)) {
    throw new Error('AnnularSnapFitSpec requires 0 < matingDiameterMM < hubOuterDiameterMM, radialUndercutMM > 0, and engagementLengthMM > 0.');
  }

  const mat = resolvePolymer(spec.material);
  const E = mat.flexuralModulusMPa;
  const nu = mat.poissonsRatio;
  const mu = assertNonNegative(spec.frictionMu ?? mat.frictionMu, 'frictionMu');
  const leadInDeg = assertFiniteRange(spec.leadInAngleDeg, 'leadInAngleDeg', 0, 90, {
    minExclusive: true,
  });
  const betaDeg = assertFiniteRange(spec.returnAngleDeg ?? 45, 'returnAngleDeg', 0, 90, {
    minExclusive: true,
  });

  // Circumferential hoop strain at inner mating diameter
  const hoopStrain = (2 * y) / D;
  const strainSafetyFactor = hoopStrain > 1e-12 ? mat.allowableStrain / hoopStrain : Infinity;

  // Bayer annular snap-fit geometric stiffness factor X for rigid shaft + flexible outer polymer hub:
  // X = 0.62 * (Do^2 - D^2) / ((Do^2 + D^2) + nu*(Do^2 - D^2))  (0.62 accounts for local axial edge bending)
  const kRatio = Do / D;
  const k2 = kRatio * kRatio;
  const geometryFactorX = (0.62 * (k2 - 1)) / ((k2 + 1) + nu * (k2 - 1));

  // Total radial expansion force P = pi * L * D * E * (y / D) * X  -> wait: p = E * epsilon * X
  const radialPressureMPa = E * hoopStrain * geometryFactorX;
  const radialExpansionForceN = Math.PI * D * L * radialPressureMPa;

  let matingInsertionForceN = Infinity;
  if (leadInDeg < 90) {
    const tanA = Math.tan((leadInDeg * Math.PI) / 180);
    const denomIns = 1 - mu * tanA;
    if (denomIns > 1e-6) {
      matingInsertionForceN = radialExpansionForceN * ((mu + tanA) / denomIns);
    }
  }

  let retentionPullOffForceN = Infinity;
  if (betaDeg < 89.5) {
    const tanB = Math.tan((betaDeg * Math.PI) / 180);
    const denomPull = 1 - mu * tanB;
    retentionPullOffForceN =
      denomPull > 1e-6 ? radialExpansionForceN * ((mu + tanB) / denomPull) : Infinity;
  }

  return {
    materialId: mat.id,
    hoopStrain,
    allowableStrain: mat.allowableStrain,
    strainSafetyFactor,
    geometryFactorX,
    radialPressureMPa,
    radialExpansionForceN,
    matingInsertionForceN,
    retentionPullOffForceN,
    passesStrainCheck: strainSafetyFactor >= 1.0,
  };
}
