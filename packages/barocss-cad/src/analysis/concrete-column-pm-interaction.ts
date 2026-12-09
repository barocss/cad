/**
 * ACI 318 Reinforced Concrete Column P-M Interaction Diagram & Slenderness Solver
 *
 * Benchmarks commercial structural concrete CAE suites (CSI Column, spColumn,
 * ETABS, ACI 318-19 Chapter 10 & 22) for rectangular tied/spiral RC columns:
 *  - Exact strain-compatibility Whitney rectangular stress block integration across
 *    neutral axis depths c from pure compression to pure bending
 *  - ACI 318-19 strength reduction factor phi transition (0.65 tied / 0.75 spiral
 *    in compression-controlled zone up to 0.90 in tension-controlled zone)
 *  - Pure axial capacity phi*Pn_max (0.80 tied / 0.85 spiral), balanced point
 *    (phi*Pb, phi*Mb), and pure bending capacity (phi*M0)
 *  - Non-sway slenderness ratio k*lu/r and moment magnifier delta_ns (ACI 318 6.6.4.5)
 *  - Radial capacity ratio & pass/fail check for factored load pair (Pu, Mu)
 */

export type ColumnConfinementType = 'tied' | 'spiral';

export interface RcColumnPmInput {
  /** Column cross-section width b perpendicular to bending (mm) */
  widthMm: number;
  /** Column cross-section total depth h in plane of bending (mm) */
  depthMm: number;
  /** Clear cover + tie + half bar dia to extreme rebar layer centroid d' (mm; typically 60–70 mm) */
  rebarCentroidCoverMm: number;
  /** Total longitudinal reinforcement steel area A_st (mm^2; split symmetrically in 2 layers) */
  totalRebarAreaMm2: number;
  /** Concrete 28-day compressive strength f'_c (MPa) */
  concreteStrengthMpa: number;
  /** Reinforcing steel yield strength f_y (MPa; typically 420 MPa) */
  steelYieldMpa: number;
  /** Steel elastic modulus E_s (MPa; defaults to 200000 MPa) */
  steelModulusMpa?: number;
  /** Transverse reinforcement type ('tied' or 'spiral'; defaults to 'tied') */
  confinement?: ColumnConfinementType;
  /** Factored axial compression load P_u (kN) */
  appliedAxialPuKn: number;
  /** Factored bending moment M_u (kN*m) */
  appliedMomentMuKnM: number;
  /** Optional unsupported column length l_u (m) for slenderness moment magnification */
  unsupportedLengthM?: number;
  /** Effective length factor k (defaults to 1.0 for pinned non-sway) */
  effectiveLengthFactorK?: number;
  /** Sustained dead-load ratio beta_dns = P_u,sustained / P_u,total (defaults to 0.6) */
  sustainedLoadRatioBetaDns?: number;
}

export interface PmEnvelopePoint {
  neutralAxisMm: number;
  tensionSteelStrain: number;
  phiFactor: number;
  nominalPnKn: number;
  nominalMnKnM: number;
  designPhiPnKn: number;
  designPhiMnKnM: number;
}

export interface RcColumnPmResult {
  grossAreaMm2: number;
  reinforcementRatioRhoG: number;
  beta1: number;
  maxDesignAxialPhiPnMaxKn: number;
  balancedPoint: PmEnvelopePoint;
  pureBendingPhiM0KnM: number;
  envelopePoints: PmEnvelopePoint[];
  slendernessRatioKluOverR: number;
  isSlender: boolean;
  eulerCriticalLoadPcKn: number;
  momentMagnifierDeltaNs: number;
  magnifiedMomentMcKnM: number;
  /** Design flexural capacity phi*Mn interpolated at applied Pu (kN*m) */
  designMomentCapacityAtPuKnM: number;
  momentUtilizationAtPu: number;
  axialUtilization: number;
  passesRebarRatioLimits: boolean;
  passesCapacityCheck: boolean;
}

/**
 * ACI 318-19 Table 22.2.2.4.3 stress block depth factor beta_1.
 */
export function computeAciBeta1(fcMpa: number): number {
  if (fcMpa <= 28) return 0.85;
  return Math.max(0.65, 0.85 - (0.05 * (fcMpa - 28)) / 7);
}

/**
 * ACI 318-19 Table 21.2.2 strength reduction factor phi as a function of
 * net tensile strain epsilon_t in extreme tension steel.
 */
export function computeAciPhiFactor(
  epsilonT: number,
  fyMpa: number,
  esMpa: number,
  confinement: ColumnConfinementType,
): number {
  const phiComp = confinement === 'spiral' ? 0.75 : 0.65;
  const epsTy = fyMpa / esMpa;
  if (epsilonT <= epsTy) return phiComp;
  if (epsilonT >= epsTy + 0.003) return 0.9;
  return phiComp + ((0.9 - phiComp) * (epsilonT - epsTy)) / 0.003;
}

/**
 * Evaluates a single strain-compatibility point on the ACI 318 P-M interaction curve
 * for neutral axis depth c (mm) measured from the extreme compression fiber.
 */
export function evaluateColumnSectionAtNeutralAxis(
  cMm: number,
  bMm: number,
  hMm: number,
  dPrimeMm: number,
  astMm2: number,
  fcMpa: number,
  fyMpa: number,
  esMpa: number,
  confinement: ColumnConfinementType,
): PmEnvelopePoint {
  const d = hMm - dPrimeMm;
  const beta1 = computeAciBeta1(fcMpa);
  const a = Math.min(hMm, beta1 * cMm);
  const epsCu = 0.003;

  // Concrete compression force (N)
  const cc = 0.85 * fcMpa * a * bMm;

  // Symmetric 2-layer rebar: As_comp = As_tens = Ast / 2
  const asHalf = 0.5 * astMm2;

  // Compression steel strain & stress (positive = compression)
  const epsSPrime = epsCu * ((cMm - dPrimeMm) / Math.max(1e-6, cMm));
  const fsPrime = Math.max(-fyMpa, Math.min(fyMpa, epsSPrime * esMpa));
  // Deduct displaced concrete if compression steel falls within stress block a
  const displacedConcrete = dPrimeMm <= a ? 0.85 * fcMpa : 0;
  const cs = asHalf * (fsPrime - displacedConcrete);

  // Tension steel strain & stress (positive = tension)
  const epsT = epsCu * ((d - cMm) / Math.max(1e-6, cMm));
  const fsTens = Math.max(-fyMpa, Math.min(fyMpa, epsT * esMpa));
  const ts = asHalf * fsTens;

  const pnN = cc + cs - ts;
  // Moment about geometric plastic centroid h/2 (N*mm)
  const mnNmm =
    cc * (hMm / 2 - a / 2) +
    cs * (hMm / 2 - dPrimeMm) +
    ts * (d - hMm / 2);

  const phi = computeAciPhiFactor(epsT, fyMpa, esMpa, confinement);
  const pnKn = pnN / 1000;
  const mnKnM = Math.max(0, mnNmm / 1e6);

  return {
    neutralAxisMm: cMm,
    tensionSteelStrain: epsT,
    phiFactor: phi,
    nominalPnKn: pnKn,
    nominalMnKnM: mnKnM,
    designPhiPnKn: phi * pnKn,
    designPhiMnKnM: phi * mnKnM,
  };
}

/**
 * Generates the ACI 318 P-M interaction envelope, non-sway slenderness moment
 * magnifier delta_ns, and evaluates factored (Pu, Mu) capacity of an RC column.
 */
export function analyzeRcColumnPmInteraction(
  input: RcColumnPmInput,
): RcColumnPmResult {
  const {
    widthMm: b,
    depthMm: h,
    rebarCentroidCoverMm: dPrime,
    totalRebarAreaMm2: ast,
    concreteStrengthMpa: fc,
    steelYieldMpa: fy,
    steelModulusMpa: es = 200000,
    confinement = 'tied',
    appliedAxialPuKn: pu,
    appliedMomentMuKnM: mu,
    unsupportedLengthM: luM = 0,
    effectiveLengthFactorK: kFactor = 1.0,
    sustainedLoadRatioBetaDns: betaDns = 0.6,
  } = input;

  if (b <= 0 || h <= 0 || dPrime <= 0 || dPrime >= h / 2 || ast <= 0 || fc <= 0 || fy <= 0) {
    throw new Error('Column geometry, rebar area, and material strengths must be valid');
  }

  const ag = b * h;
  const rhoG = ast / ag;
  const beta1 = computeAciBeta1(fc);
  const d = h - dPrime;
  const epsTy = fy / es;

  // ACI 318-19 Table 22.4.2.1 pure axial cap phi*Pn_max
  const alphaMax = confinement === 'spiral' ? 0.85 : 0.8;
  const phiComp = confinement === 'spiral' ? 0.75 : 0.65;
  const p0Kn = (0.85 * fc * (ag - ast) + fy * ast) / 1000;
  const phiPnMaxKn = phiComp * alphaMax * p0Kn;

  // Balanced neutral axis depth c_b where epsilon_t = epsilon_ty
  const cBal = (0.003 / (0.003 + epsTy)) * d;
  const balancedPoint = evaluateColumnSectionAtNeutralAxis(
    cBal,
    b,
    h,
    dPrime,
    ast,
    fc,
    fy,
    es,
    confinement,
  );

  // Sweep neutral axis c from high compression down to tension-controlled pure flexure
  const cRatios = [
    1.5, 1.2, 1.0, 0.85, 0.72, cBal / d, 0.5, 0.42, 0.35, 0.28, 0.22, 0.16, 0.12, 0.08, 0.05,
  ];
  const uniqueC = Array.from(new Set(cRatios.map((r) => r * d))).sort((x, y) => y - x);
  const envelopePoints = uniqueC.map((c) => {
    const pt = evaluateColumnSectionAtNeutralAxis(c, b, h, dPrime, ast, fc, fy, es, confinement);
    return {
      ...pt,
      designPhiPnKn: Math.min(phiPnMaxKn, pt.designPhiPnKn),
    };
  });

  // Interpolate pure bending phi*M0 (where designPhiPnKn = 0)
  const interpolateMomentAtP = (targetP: number): number => {
    if (targetP > phiPnMaxKn) return 0;
    for (let i = 0; i < envelopePoints.length - 1; i++) {
      const p1 = envelopePoints[i]!;
      const p2 = envelopePoints[i + 1]!;
      if (
        (targetP <= p1.designPhiPnKn && targetP >= p2.designPhiPnKn) ||
        (targetP >= p1.designPhiPnKn && targetP <= p2.designPhiPnKn)
      ) {
        const span = p1.designPhiPnKn - p2.designPhiPnKn;
        if (Math.abs(span) < 1e-9) return Math.max(p1.designPhiMnKnM, p2.designPhiMnKnM);
        const t = (p1.designPhiPnKn - targetP) / span;
        return p1.designPhiMnKnM + t * (p2.designPhiMnKnM - p1.designPhiMnKnM);
      }
    }
    return envelopePoints[envelopePoints.length - 1]!.designPhiMnKnM;
  };

  const pureBendingPhiM0 = interpolateMomentAtP(0);

  // Non-sway slenderness check & ACI 318 6.6.4.5 moment magnifier delta_ns
  const rGyrationMm = 0.3 * h; // ACI 318 6.2.5.1 rectangular column r = 0.3*h
  const slenderness = luM > 0 ? (kFactor * luM * 1000) / rGyrationMm : 0;
  const isSlender = slenderness > 34; // single-curvature non-sway conservative threshold

  const ecMpa = 4700 * Math.sqrt(fc);
  const igMm4 = (b * Math.pow(h, 3)) / 12;
  const eiEffNmm2 = (0.4 * ecMpa * igMm4) / (1 + betaDns);
  const pcKn =
    luM > 0
      ? ((Math.PI * Math.PI * eiEffNmm2) / Math.pow(kFactor * luM * 1000, 2)) / 1000
      : Number.POSITIVE_INFINITY;

  let deltaNs = 1.0;
  if (isSlender && pu > 0) {
    const denom = 1 - pu / (0.75 * pcKn);
    deltaNs = denom > 0.05 ? Math.max(1.0, 1 / denom) : 20.0;
  }

  // ACI 318 minimum eccentricity moment M_min = Pu * (15 + 0.03*h) mm
  const mMinKnM = (Math.max(0, pu) * (15 + 0.03 * h)) / 1000;
  const magnifiedMc = deltaNs * Math.max(Math.abs(mu), mMinKnM);

  const designCapAtPu = interpolateMomentAtP(pu);
  const axialUtil = pu > 0 ? pu / phiPnMaxKn : 0;
  const momentUtil =
    designCapAtPu > 1e-6 ? magnifiedMc / designCapAtPu : Number.POSITIVE_INFINITY;

  const passesRebar = rhoG >= 0.01 && rhoG <= 0.08;
  const passesCap = pu <= phiPnMaxKn && magnifiedMc <= designCapAtPu && pu < 0.75 * pcKn;

  return {
    grossAreaMm2: ag,
    reinforcementRatioRhoG: rhoG,
    beta1,
    maxDesignAxialPhiPnMaxKn: phiPnMaxKn,
    balancedPoint,
    pureBendingPhiM0KnM: pureBendingPhiM0,
    envelopePoints,
    slendernessRatioKluOverR: slenderness,
    isSlender,
    eulerCriticalLoadPcKn: pcKn,
    momentMagnifierDeltaNs: deltaNs,
    magnifiedMomentMcKnM: magnifiedMc,
    designMomentCapacityAtPuKnM: designCapAtPu,
    momentUtilizationAtPu: momentUtil,
    axialUtilization: axialUtil,
    passesRebarRatioLimits: passesRebar,
    passesCapacityCheck: passesCap,
  };
}
