// Wave 13 Item 2 (#2327): Roark's / Timoshenko Flat Plate Bending & Elastic Buckling
// + Winkler-Bach Exact Curved-Beam (Crane Hook / C-Frame) Stress Solver.
//
// Benchmarks Roark's Formulas for Stress and Strain (Tables 9.1, 11.2, 11.4, 15.2) & Shigley Ch. 3.

export type PlateSupportKind = 'simply-supported' | 'clamped';

export interface CircularPlateSpec {
  readonly shape: 'circular';
  readonly support: PlateSupportKind;
  /** Plate outer radius a in mm. */
  readonly radiusMM: number;
  /** Uniform plate thickness t in mm. */
  readonly thicknessMM: number;
  /** Uniform transverse pressure q in MPa (N/mm^2; provide pressureMPa OR centralLoadN). */
  readonly pressureMPa?: number;
  /** Central point/patch load W in N (used if pressureMPa omitted). */
  readonly centralLoadN?: number;
  /** Radius r0 of central load patch in mm (required for accurate central-load stress; default: 0.1 * radiusMM). */
  readonly loadPatchRadiusMM?: number;
  readonly elasticModulusMPa: number;
  readonly poissonsRatio?: number;
  readonly yieldStrengthMPa?: number;
}

export interface RectangularPlateSpec {
  readonly shape: 'rectangular';
  readonly support: PlateSupportKind;
  /** Side lengths widthMM and lengthMM in mm (automatically orders short span b <= long span a). */
  readonly widthMM: number;
  readonly lengthMM: number;
  /** Uniform plate thickness t in mm. */
  readonly thicknessMM: number;
  /** Uniform transverse pressure q in MPa (N/mm^2). */
  readonly pressureMPa: number;
  /** Optional in-plane uniaxial compressive stress along lengthMM for buckling SF check (MPa). */
  readonly inPlaneCompressionMPa?: number;
  readonly elasticModulusMPa: number;
  readonly poissonsRatio?: number;
  readonly yieldStrengthMPa?: number;
}

export type FlatPlateSpec = CircularPlateSpec | RectangularPlateSpec;

export interface FlatPlateResult {
  readonly shape: 'circular' | 'rectangular';
  readonly support: PlateSupportKind;
  /** Plate flexural rigidity D = E * t^3 / (12 * (1 - nu^2)) in N*mm. */
  readonly flexuralRigidityNmm: number;
  /** Peak transverse deflection w_max in mm. */
  readonly maxDeflectionMM: number;
  /** Ratio w_max / t (small-deflection Kirchhoff theory valid for w_max / t < 0.5). */
  readonly deflectionToThicknessRatio: number;
  readonly validSmallDeflectionRegime: boolean;
  /** Peak bending stress sigma_max in MPa and its location ('center' or 'edge'). */
  readonly maxBendingStressMPa: number;
  readonly peakStressLocation: 'center' | 'edge';
  /** Yield safety factor Sy / sigma_max (Infinity if yieldStrengthMPa omitted). */
  readonly yieldSafetyFactor: number;
  /** Uniaxial elastic buckling critical stress sigma_cr (MPa) and buckling SF (rectangular plates). */
  readonly bucklingCriticalStressMPa?: number;
  readonly bucklingCoefficientK?: number;
  readonly bucklingSafetyFactor?: number;
}

function interpTable(table: ReadonlyArray<readonly [number, number]>, x: number): number {
  if (x <= table[0][0]) return table[0][1];
  if (x >= table[table.length - 1][0]) return table[table.length - 1][1];
  for (let i = 0; i + 1 < table.length; i++) {
    const [x0, y0] = table[i];
    const [x1, y1] = table[i + 1];
    if (x >= x0 && x <= x1) {
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return table[table.length - 1][1];
}

/**
 * Evaluates Roark's / Timoshenko flat circular & rectangular plate bending deflection,
 * peak stress, Kirchhoff small-deflection validity, and thin-plate elastic buckling.
 */
export function analyzeFlatPlateBending(spec: FlatPlateSpec): FlatPlateResult {
  const E = spec.elasticModulusMPa;
  const nu = spec.poissonsRatio ?? 0.30;
  const t = spec.thicknessMM;
  if (!(E > 0) || !(t > 0) || nu <= 0 || nu >= 0.5) {
    throw new Error('FlatPlateSpec requires positive elasticModulusMPa, thicknessMM, and 0 < poissonsRatio < 0.5.');
  }
  const D = (E * t * t * t) / (12 * (1 - nu * nu));
  const Sy = spec.yieldStrengthMPa;

  if (spec.shape === 'circular') {
    const a = spec.radiusMM;
    if (!(a > 0)) throw new Error('CircularPlateSpec requires positive radiusMM.');

    let wMax: number;
    let sigmaMax: number;
    let loc: 'center' | 'edge';

    if (spec.pressureMPa !== undefined) {
      const q = Math.abs(spec.pressureMPa);
      if (spec.support === 'clamped') {
        // Roark Table 11.2 Case 10b
        wMax = (q * Math.pow(a, 4)) / (64 * D);
        const sEdge = (0.75 * q * a * a) / (t * t);
        const sCenter = (0.375 * (1 + nu) * q * a * a) / (t * t);
        sigmaMax = Math.max(sEdge, sCenter);
        loc = sEdge >= sCenter ? 'edge' : 'center';
      } else {
        // Roark Table 11.2 Case 10a
        wMax = ((5 + nu) * q * Math.pow(a, 4)) / (64 * (1 + nu) * D);
        sigmaMax = (0.375 * (3 + nu) * q * a * a) / (t * t);
        loc = 'center';
      }
    } else if (spec.centralLoadN !== undefined) {
      if (!Number.isFinite(spec.centralLoadN)) {
        throw new Error('CircularPlateSpec centralLoadN must be finite.');
      }
      const W = Math.abs(spec.centralLoadN);
      const rawR0 = spec.loadPatchRadiusMM ?? 0.1 * a;
      if (!Number.isFinite(rawR0) || !(rawR0 > 0) || rawR0 > a + 1e-9) {
        throw new RangeError(`CircularPlateSpec loadPatchRadiusMM (${rawR0}) must be in (0, radiusMM (${a})].`);
      }
      const r0 = Math.min(a, Math.max(1e-3, rawR0));
      const rho = r0 / a;
      const rho2 = rho * rho;
      // Roark equivalent patch radius r0' for thick-patch stress correction when r0 < 0.5*t
      const r0Prime = Math.min(
        a,
        r0 < 0.5 * t ? Math.sqrt(1.6 * r0 * r0 + t * t) - 0.675 * t : r0,
      );
      const lnDefl = Math.log(Math.max(1.0, a / r0));
      const lnStress = Math.log(Math.max(1.0, a / r0Prime));
      if (spec.support === 'clamped') {
        // Exact Kirchhoff / Roark Table 11.2 Case 16b (reduces to Case 10b when r0 = a)
        wMax = ((W * a * a) / (16 * Math.PI * D)) * (1 - rho2 * (0.75 + lnDefl));
        const sCenter = ((3 * W) / (2 * Math.PI * t * t)) * (1 + nu) * (lnStress + 0.25 * rho2);
        const sEdge = ((3 * W) / (2 * Math.PI * t * t)) * (1 - 0.5 * rho2);
        sigmaMax = Math.max(sCenter, sEdge);
        loc = sCenter >= sEdge ? 'center' : 'edge';
      } else {
        // Exact Kirchhoff / Roark Table 11.2 Case 16a (reduces to Case 10a when r0 = a)
        wMax =
          ((W * a * a) / (16 * Math.PI * (1 + nu) * D)) *
          ((3 + nu) - rho2 * ((7 + 3 * nu) / 4 + (1 + nu) * lnDefl));
        sigmaMax =
          ((3 * W) / (2 * Math.PI * t * t)) *
          ((1 + nu) * lnStress + 1 - 0.25 * (1 - nu) * rho2);
        loc = 'center';
      }
    } else {
      throw new Error('CircularPlateSpec requires either pressureMPa or centralLoadN.');
    }

    const ratio = wMax / t;
    return {
      shape: 'circular',
      support: spec.support,
      flexuralRigidityNmm: D,
      maxDeflectionMM: wMax,
      deflectionToThicknessRatio: ratio,
      validSmallDeflectionRegime: ratio <= 0.5,
      maxBendingStressMPa: sigmaMax,
      peakStressLocation: loc,
      yieldSafetyFactor: Sy && sigmaMax > 1e-12 ? Sy / sigmaMax : Infinity,
    };
  }

  // Rectangular plate under uniform pressure (Roark Table 11.4 Cases 1a & 8a, nu = 0.3 reference).
  // Symmetric (b <= a) ordering applies strictly to transverse pressure bending ONLY.
  if (
    !Number.isFinite(spec.widthMM) || !(spec.widthMM > 0)
    || !Number.isFinite(spec.lengthMM) || !(spec.lengthMM > 0)
  ) {
    throw new Error('RectangularPlateSpec requires positive finite widthMM and lengthMM.');
  }
  const b = Math.min(spec.widthMM, spec.lengthMM);
  const a = Math.max(spec.widthMM, spec.lengthMM);
  const aspect = a / b;
  const q = Math.abs(spec.pressureMPa);
  const nuScale = (1 - nu * nu) / 0.91;

  // Roark Table 11.4 coefficients [a/b, alpha (w_max = alpha*q*b^4/(E*t^3)), beta (sigma_max = beta*q*b^2/t^2)]
  const ssAlpha: ReadonlyArray<readonly [number, number]> = [
    [1.0, 0.0444], [1.2, 0.0616], [1.4, 0.0770], [1.6, 0.0906],
    [1.8, 0.1017], [2.0, 0.1110], [3.0, 0.1335], [4.0, 0.1400], [5.0, 0.1417], [10.0, 0.1421],
  ];
  const ssBeta: ReadonlyArray<readonly [number, number]> = [
    [1.0, 0.2874], [1.2, 0.3762], [1.4, 0.4530], [1.6, 0.5172],
    [1.8, 0.5688], [2.0, 0.6102], [3.0, 0.7134], [4.0, 0.7410], [5.0, 0.7476], [10.0, 0.7500],
  ];
  const clAlpha: ReadonlyArray<readonly [number, number]> = [
    [1.0, 0.0138], [1.2, 0.0188], [1.4, 0.0226], [1.6, 0.0251],
    [1.8, 0.0267], [2.0, 0.0277], [3.0, 0.0284], [10.0, 0.0284],
  ];
  const clBeta: ReadonlyArray<readonly [number, number]> = [
    [1.0, 0.3078], [1.2, 0.3834], [1.4, 0.4356], [1.6, 0.4680],
    [1.8, 0.4872], [2.0, 0.4974], [3.0, 0.5000], [10.0, 0.5000],
  ];

  const alpha = interpTable(spec.support === 'clamped' ? clAlpha : ssAlpha, aspect) * nuScale;
  const beta = interpTable(spec.support === 'clamped' ? clBeta : ssBeta, aspect);
  const wMax = (alpha * q * Math.pow(b, 4)) / (E * t * t * t);
  const sigmaMax = (beta * q * b * b) / (t * t);

  // Exact Bryan / Timoshenko uniaxial plate elastic buckling coefficient k.
  // Uniaxial compression acts along lengthMM (aLoad) across loaded edge widthMM (bLoad):
  // NEVER swap (aLoad, bLoad) because sigma_cr ∝ k(aLoad / bLoad) * (t / bLoad)^2 is directional!
  const aLoad = spec.lengthMM;
  const bLoad = spec.widthMM;
  const buckleAspect = aLoad / bLoad;
  let kBuckle: number;
  if (spec.support === 'simply-supported') {
    // g(m) = m / r + r / m (r = aLoad / bLoad) is strictly convex on m > 0 with real minimum at m = r,
    // so the exact global integer minimizer m >= 1 is always floor(r) or ceil(r) (O(1) for any aspect ratio).
    const mLo = Math.max(1, Math.floor(buckleAspect));
    const mHi = Math.max(1, Math.ceil(buckleAspect));
    const kLo = Math.pow(mLo / buckleAspect + buckleAspect / mLo, 2);
    const kHi = Math.pow(mHi / buckleAspect + buckleAspect / mHi, 2);
    kBuckle = Math.min(kLo, kHi);
  } else {
    // Roark Table 15.2 all-edges-clamped uniaxial compression buckling (continuous into wide-strip limit aLoad/bLoad < 0.5)
    const clBuckleTbl: ReadonlyArray<readonly [number, number]> = [
      [0.5, 19.4], [0.75, 11.69], [1.0, 10.07], [1.5, 8.35], [2.0, 7.81], [3.0, 7.37], [5.0, 7.05], [10.0, 6.97],
    ];
    kBuckle = buckleAspect < 0.5
      ? 4 / (buckleAspect * buckleAspect) + 3.4
      : interpTable(clBuckleTbl, buckleAspect);
  }
  const sigmaCr = (kBuckle * Math.PI * Math.PI * E * (t / bLoad) * (t / bLoad)) / (12 * (1 - nu * nu));
  const compStress = spec.inPlaneCompressionMPa ?? 0;
  const bucklingSF = compStress > 1e-12 ? sigmaCr / compStress : Infinity;

  const ratio = wMax / t;
  return {
    shape: 'rectangular',
    support: spec.support,
    flexuralRigidityNmm: D,
    maxDeflectionMM: wMax,
    deflectionToThicknessRatio: ratio,
    validSmallDeflectionRegime: ratio <= 0.5,
    maxBendingStressMPa: sigmaMax,
    peakStressLocation: spec.support === 'clamped' ? 'edge' : 'center',
    yieldSafetyFactor: Sy && sigmaMax > 1e-12 ? Sy / sigmaMax : Infinity,
    bucklingCriticalStressMPa: sigmaCr,
    bucklingCoefficientK: kBuckle,
    bucklingSafetyFactor: bucklingSF,
  };
}

export type CurvedBeamSectionSpec =
  | { readonly kind: 'rectangular'; readonly widthMM: number; readonly heightMM: number }
  | { readonly kind: 'circular'; readonly diameterMM: number }
  | { readonly kind: 'trapezoidal'; readonly innerWidthMM: number; readonly outerWidthMM: number; readonly heightMM: number }
  | { readonly kind: 't-section'; readonly innerFlangeWidthMM: number; readonly innerFlangeThicknessMM: number; readonly webThicknessMM: number; readonly webHeightMM: number };

export interface CurvedBeamWinklerBachSpec {
  /** Inner concave radius of curvature ri in mm (> 0). */
  readonly innerRadiusMM: number;
  readonly section: CurvedBeamSectionSpec;
  /**
   * Applied bending moment M about the centroidal axis in N*mm
   * (positive M tends to open/straighten the curved beam -> tension on inner fiber ri!).
   */
  readonly bendingMomentNmm: number;
  /** Optional direct axial tensile force F in N (positive = tension). */
  readonly axialForceN?: number;
  readonly yieldStrengthMPa?: number;
}

export interface CurvedBeamWinklerBachResult {
  readonly areaMM2: number;
  readonly inertiaMM4: number;
  readonly innerRadiusMM: number;
  readonly outerRadiusMM: number;
  /** Centroidal radius rc and exact Winkler-Bach neutral-axis radius rn (mm). */
  readonly centroidalRadiusMM: number;
  readonly neutralAxisRadiusMM: number;
  /** Neutral-axis inward shift eccentricity e = rc - rn (> 0, mm). */
  readonly eccentricityMM: number;
  /** Curvature ratio rc / h (straight-beam error becomes significant when rc/h < 5). */
  readonly curvatureRatio: number;
  /** Exact Winkler-Bach inner & outer fiber combined stresses (bending + axial) in MPa. */
  readonly innerFiberStressMPa: number;
  readonly outerFiberStressMPa: number;
  /** Naive straight-beam inner fiber bending stress (for comparison) in MPa. */
  readonly straightBeamInnerBendingMPa: number;
  /** Curved-beam inner bending stress amplification factor Ki = sigma_bend_curved / sigma_bend_straight. */
  readonly innerStressFactorKi: number;
  readonly yieldSafetyFactor: number;
}

/**
 * Evaluates exact Winkler-Bach curved-beam stresses for rectangular, circular, trapezoidal,
 * and T-section curved members (crane hooks, C-clamps, press frames, chain links).
 */
export function analyzeCurvedBeamWinklerBach(
  spec: CurvedBeamWinklerBachSpec,
): CurvedBeamWinklerBachResult {
  const ri = spec.innerRadiusMM;
  if (!(ri > 0)) throw new Error('CurvedBeamWinklerBachSpec requires positive innerRadiusMM.');

  let A: number;
  let I: number;
  let h: number;
  let rc: number;
  let rn: number;

  const s = spec.section;
  if (s.kind === 'rectangular') {
    const b = s.widthMM;
    h = s.heightMM;
    if (!(b > 0) || !(h > 0)) throw new Error('Rectangular curved beam requires positive widthMM and heightMM.');
    A = b * h;
    I = (b * h * h * h) / 12;
    rc = ri + 0.5 * h;
    rn = h / Math.log1p(h / ri);
  } else if (s.kind === 'circular') {
    const d = s.diameterMM;
    if (!(d > 0)) throw new Error('Circular curved beam requires positive diameterMM.');
    const R = 0.5 * d;
    h = d;
    A = Math.PI * R * R;
    I = (Math.PI / 4) * Math.pow(R, 4);
    rc = ri + R;
    // Cancellation-free rationalized form of R^2 / (2 * (rc - sqrt(rc^2 - R^2)))
    rn = 0.5 * (rc + Math.sqrt(rc * rc - R * R));
  } else if (s.kind === 'trapezoidal') {
    const bi = s.innerWidthMM;
    const bo = s.outerWidthMM;
    h = s.heightMM;
    if (!(bi > 0) || !(bo > 0) || !(h > 0)) throw new Error('Trapezoidal curved beam requires positive widths and height.');
    A = 0.5 * (bi + bo) * h;
    const yBarFromInner = (h * (bi + 2 * bo)) / (3 * (bi + bo));
    rc = ri + yBarFromInner;
    I = (h * h * h * (bi * bi + 4 * bi * bo + bo * bo)) / (36 * (bi + bo));
    // Cancellation-free evaluation of ((bi*ro - bo*ri)/h)*ln(ro/ri) - (bi - bo)
    // = (bi - bo) * ((ln(1 + u) - u) / u) + bi * ln(1 + u), where u = h / ri.
    const u = h / ri;
    const log1pU = Math.log1p(u);
    const log1pMinusUOverU = u < 1e-3
      ? -u * (0.5 - u * (1 / 3 - u * (0.25 - u * (0.2 - u / 6))))
      : (log1pU - u) / u;
    const integral = (bi - bo) * log1pMinusUOverU + bi * log1pU;
    rn = A / integral;
  } else {
    const bf = s.innerFlangeWidthMM;
    const tf = s.innerFlangeThicknessMM;
    const tw = s.webThicknessMM;
    const hw = s.webHeightMM;
    if (!(bf > 0) || !(tf > 0) || !(tw > 0) || !(hw > 0)) {
      throw new Error('T-section curved beam requires positive flange and web dimensions.');
    }
    h = tf + hw;
    const rStep = ri + tf;
    const A1 = bf * tf;
    const A2 = tw * hw;
    A = A1 + A2;
    const rc1 = ri + 0.5 * tf;
    const rc2 = rStep + 0.5 * hw;
    rc = (A1 * rc1 + A2 * rc2) / A;
    I =
      (bf * Math.pow(tf, 3)) / 12 + A1 * Math.pow(rc1 - rc, 2) +
      (tw * Math.pow(hw, 3)) / 12 + A2 * Math.pow(rc2 - rc, 2);
    const integral = bf * Math.log1p(tf / ri) + tw * Math.log1p(hw / rStep);
    rn = A / integral;
  }

  const ro = ri + h;
  const eRaw = rc - rn;
  const ci = rn - ri;
  const co = ro - rn;
  const M = spec.bendingMomentNmm;
  const F = spec.axialForceN ?? 0;

  const straightBeamInnerBendingMPa = (M * (rc - ri)) / I;
  const straightBeamOuterBendingMPa = (-M * (ro - rc)) / I;
  // In the large-radius straight-beam limit (h / ri <= 1e-5 or e <= 1e-11 * rc), Winkler-Bach
  // smoothly converges to straight-beam bending M*y/I (leading eccentricity e ≈ I / (A * rc))
  // without catastrophic float64 cancellation or collapsing to 0 MPa.
  const useStraightFallback = (h / ri) <= 1e-5 || !Number.isFinite(eRaw) || eRaw <= 1e-11 * rc;
  const e = useStraightFallback ? I / (A * rc) : eRaw;
  const sigmaBendInner = useStraightFallback ? straightBeamInnerBendingMPa : (M * ci) / (A * e * ri);
  const sigmaBendOuter = useStraightFallback ? straightBeamOuterBendingMPa : (-M * co) / (A * e * ro);
  const sigmaDirect = F / A;

  const innerFiberStressMPa = sigmaBendInner + sigmaDirect;
  const outerFiberStressMPa = sigmaBendOuter + sigmaDirect;

  const innerStressFactorKi =
    Math.abs(straightBeamInnerBendingMPa) > 1e-12
      ? sigmaBendInner / straightBeamInnerBendingMPa
      : 1.0;

  const maxAbs = Math.max(Math.abs(innerFiberStressMPa), Math.abs(outerFiberStressMPa));
  const yieldSafetyFactor =
    spec.yieldStrengthMPa && maxAbs > 1e-12 ? spec.yieldStrengthMPa / maxAbs : Infinity;

  return {
    areaMM2: A,
    inertiaMM4: I,
    innerRadiusMM: ri,
    outerRadiusMM: ro,
    centroidalRadiusMM: rc,
    neutralAxisRadiusMM: rn,
    eccentricityMM: e,
    curvatureRatio: rc / h,
    innerFiberStressMPa,
    outerFiberStressMPa,
    straightBeamInnerBendingMPa,
    innerStressFactorKi,
    yieldSafetyFactor,
  };
}
