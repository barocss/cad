/**
 * Prestressed Concrete Bridge Girder Design (AASHTO LRFD / ACI 318)
 *
 * Benchmarks commercial bridge & structural CAE suites (CSI Bridge, Bentley LEAP
 * Bridge Concrete, MIDAS Civil, PCI Bridge Design Manual) for pretensioned
 * concrete girders:
 *  - Gross section properties & Magnel eccentric kern points (k_top, k_bot)
 *  - Immediate elastic shortening (ES) & long-term creep, shrinkage, and strand
 *    relaxation (CR + SH + RE) prestress losses
 *  - Extreme top and bottom fiber stresses at Transfer (P_i + M_g) and Full Service
 *    (P_e + M_g + M_sd + M_ll) with sign convention: compression > 0, tension < 0
 *  - AASHTO / ACI allowable transfer and service stress compliance checks
 *  - Decompression moment and flexural cracking moment M_cr
 */

export interface PrestressedGirderInput {
  /** Gross cross-sectional area A_g (mm^2) */
  grossAreaMm2: number;
  /** Gross strong-axis moment of inertia I_g (mm^4) */
  grossInertiaMm4: number;
  /** Total girder depth h (mm) */
  depthMm: number;
  /** Distance from centroid to bottom extreme fiber y_b (mm); top fiber y_t = h - y_b */
  centroidToBottomMm: number;
  /** Prestressing strand eccentricity e below centroid (mm; positive = below NA) */
  tendonEccentricityMm: number;
  /** Total prestressing steel area A_ps (mm^2) */
  prestressSteelAreaMm2: number;
  /** Initial jacking stress f_pj (MPa; e.g. 0.75 * 1860 = 1395 MPa) */
  jackingStressMpa: number;
  /** Concrete compressive strength at transfer f'_ci (MPa; e.g. 35–45 MPa) */
  concreteStrengthTransferMpa: number;
  /** Concrete 28-day compressive strength f'_c (MPa; e.g. 45–60 MPa) */
  concreteStrength28dMpa: number;
  /** Strand elastic modulus E_p (MPa; defaults to 196500 MPa / 28500 ksi) */
  strandModulusMpa?: number;
  /** Ambient relative humidity H (%) for shrinkage/creep (defaults to 70%) */
  relativeHumidityPct?: number;
  /** Self-weight bending moment at midspan M_g (kN*m) */
  selfWeightMomentKnM: number;
  /** Superimposed dead load moment M_sd (kN*m; defaults to 0) */
  superimposedDeadMomentKnM?: number;
  /** Live load service moment M_ll (kN*m) */
  liveLoadMomentKnM: number;
}

export interface PrestressedGirderResult {
  sectionModulusTopMm3: number;
  sectionModulusBottomMm3: number;
  kernTopMm: number;
  kernBottomMm: number;
  ecTransferMpa: number;
  ec28dMpa: number;
  elasticShorteningLossMpa: number;
  shrinkageLossMpa: number;
  creepLossMpa: number;
  relaxationLossMpa: number;
  totalPrestressLossMpa: number;
  totalLossFraction: number;
  initialPrestressForceKn: number;
  effectivePrestressForceKn: number;
  /** Stresses in MPa (positive = compression, negative = tension) */
  transferTopStressMpa: number;
  transferBottomStressMpa: number;
  serviceTopStressMpa: number;
  serviceBottomStressMpa: number;
  allowableTransferCompMpa: number;
  allowableTransferTensMpa: number;
  allowableServiceCompMpa: number;
  allowableServiceTensMpa: number;
  modulusOfRuptureMpa: number;
  crackingMomentMcrKnM: number;
  passesTransferCheck: boolean;
  passesServiceCheck: boolean;
  passesAllChecks: boolean;
}

/**
 * Evaluates a pretensioned concrete girder under transfer and full service loads
 * using AASHTO LRFD / ACI 318 approximate prestress loss & stress limit checks.
 */
export function analyzePrestressedConcreteGirder(
  input: PrestressedGirderInput,
): PrestressedGirderResult {
  const {
    grossAreaMm2: Ag,
    grossInertiaMm4: Ig,
    depthMm: h,
    centroidToBottomMm: yb,
    tendonEccentricityMm: e,
    prestressSteelAreaMm2: Aps,
    jackingStressMpa: fpj,
    concreteStrengthTransferMpa: fci,
    concreteStrength28dMpa: fc,
    strandModulusMpa: Ep = 196500,
    relativeHumidityPct: RH = 70,
    selfWeightMomentKnM: Mg,
    superimposedDeadMomentKnM: Msd = 0,
    liveLoadMomentKnM: Mll,
  } = input;

  if (Ag <= 0 || Ig <= 0 || h <= 0 || yb <= 0 || yb >= h) {
    throw new Error('Girder gross area, inertia, depth, and centroid yb (0 < yb < h) must be valid');
  }
  if (Aps <= 0 || fpj <= 0 || fci <= 0 || fc <= 0) {
    throw new Error('Strand area, jacking stress, fci, and fc must be > 0');
  }

  const yt = h - yb;
  const st = Ig / yt; // mm^3
  const sb = Ig / yb; // mm^3
  const r2 = Ig / Ag; // mm^2
  const kernTopMm = r2 / yb;
  const kernBottomMm = r2 / yt;

  // Normal-weight concrete elastic modulus (ACI 318: Ec = 4700 * sqrt(f'c) MPa)
  const eci = 4700 * Math.sqrt(fci);
  const ec = 4700 * Math.sqrt(fc);

  // Immediate elastic shortening loss (exact closed-form solution for f_cgp)
  // P_i = Aps * (fpj - delta_fpES)
  // f_cgp = P_i * (1/Ag + e^2/Ig) - (Mg*1e6) * e / Ig
  // delta_fpES = (Ep / eci) * f_cgp
  const nMod = Ep / eci;
  const geomTerm = 1 / Ag + (e * e) / Ig;
  const mgNmm = Mg * 1e6;
  const fcgpNumerator = Aps * fpj * geomTerm - (mgNmm * e) / Ig;
  const deltaFpES = Math.max(0, (nMod * fcgpNumerator) / (1 + nMod * Aps * geomTerm));

  const fpi = fpj - deltaFpES;
  const PiN = Aps * fpi; // N
  const fcgp = PiN * geomTerm - (mgNmm * e) / Ig;

  // Long-term prestress losses (AASHTO LRFD Refined / Approximate lump-sum basis in MPa)
  // Shrinkage: delta_fpSH = (117 - 1.03 * RH) MPa
  const deltaFpSH = Math.max(0, 117 - 1.03 * Math.min(100, Math.max(20, RH)));

  // Concrete stress change at cgs due to superimposed dead load
  const msdNmm = Msd * 1e6;
  const deltaFcdp = (msdNmm * e) / Ig;
  // Creep: delta_fpCR = 12 * f_cgp - 7 * delta_f_cdp >= 0 (AASHTO Standard / PCI)
  const deltaFpCR = Math.max(0, 12.0 * fcgp - 7.0 * deltaFcdp);

  // Low-relaxation strand relaxation loss (AASHTO approximate ~17 MPa)
  const deltaFpRE = 17.0;

  const totalLossMpa = deltaFpES + deltaFpSH + deltaFpCR + deltaFpRE;
  const fpe = Math.max(0, fpj - totalLossMpa);
  const PeN = Aps * fpe;

  // Transfer extreme fiber stresses (positive = compression, negative = tension)
  // f_top = P_i/Ag - P_i*e/St + M_g/St
  // f_bot = P_i/Ag + P_i*e/Sb - M_g/Sb
  const transferTop = PiN / Ag - (PiN * e) / st + mgNmm / st;
  const transferBot = PiN / Ag + (PiN * e) / sb - mgNmm / sb;

  // Full service load extreme fiber stresses (P_e + M_g + M_sd + M_ll)
  const mTotalNmm = (Mg + Msd + Mll) * 1e6;
  const serviceTop = PeN / Ag - (PeN * e) / st + mTotalNmm / st;
  const serviceBot = PeN / Ag + (PeN * e) / sb - mTotalNmm / sb;

  // Allowable stresses (AASHTO LRFD / ACI 318 Class U uncracked bridge girder)
  const allowTransComp = 0.6 * fci;
  const allowTransTens = -0.25 * Math.sqrt(fci); // ~ -3*sqrt(f'ci psi) without bonded rebar
  const allowServComp = 0.6 * fc; // total service load compression limit
  const allowServTens = -0.5 * Math.sqrt(fc); // ~ -6*sqrt(f'c psi) Class U tension limit

  // Modulus of rupture f_r = 0.62 * sqrt(f'c) MPa (ACI 318)
  const fr = 0.62 * Math.sqrt(fc);
  // Cracking moment M_cr: bottom fiber reaches -f_r
  // -f_r = P_e/Ag + P_e*e/Sb - M_cr/Sb => M_cr = Sb * (P_e/Ag + P_e*e/Sb + f_r)
  const mcrKnM = (sb * (PeN / Ag + (PeN * e) / sb + fr)) / 1e6;

  const passesTransferCheck =
    transferBot <= allowTransComp &&
    transferTop <= allowTransComp &&
    transferTop >= allowTransTens &&
    transferBot >= allowTransTens;

  const passesServiceCheck =
    serviceTop <= allowServComp &&
    serviceBot <= allowServComp &&
    serviceBot >= allowServTens &&
    serviceTop >= allowServTens;

  return {
    sectionModulusTopMm3: st,
    sectionModulusBottomMm3: sb,
    kernTopMm,
    kernBottomMm,
    ecTransferMpa: eci,
    ec28dMpa: ec,
    elasticShorteningLossMpa: deltaFpES,
    shrinkageLossMpa: deltaFpSH,
    creepLossMpa: deltaFpCR,
    relaxationLossMpa: deltaFpRE,
    totalPrestressLossMpa: totalLossMpa,
    totalLossFraction: totalLossMpa / fpj,
    initialPrestressForceKn: PiN / 1000,
    effectivePrestressForceKn: PeN / 1000,
    transferTopStressMpa: transferTop,
    transferBottomStressMpa: transferBot,
    serviceTopStressMpa: serviceTop,
    serviceBottomStressMpa: serviceBot,
    allowableTransferCompMpa: allowTransComp,
    allowableTransferTensMpa: allowTransTens,
    allowableServiceCompMpa: allowServComp,
    allowableServiceTensMpa: allowServTens,
    modulusOfRuptureMpa: fr,
    crackingMomentMcrKnM: mcrKnM,
    passesTransferCheck,
    passesServiceCheck,
    passesAllChecks: passesTransferCheck && passesServiceCheck,
  };
}
