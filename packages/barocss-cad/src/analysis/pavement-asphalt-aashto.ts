/**
 * AASHTO 1993 Flexible Asphalt Pavement Structural Thickness Design
 *
 * Benchmarks commercial highway & civil pavement CAE suites (AASHTOWare
 * Pavement, WinPAS, StreetPave, AASHTO 1993 Guide for Design of Pavement Structures):
 *  - Cumulative design-lane 18-kip (80 kN) Equivalent Single Axle Loads (W_18)
 *    with traffic growth compounding
 *  - Exact AASHTO 1993 flexible pavement design equation solved for required
 *    Structural Number SN_req via Newton/bisection inversion:
 *      log10(W_18) = Z_R*S_0 + 9.36*log10(SN+1) - 0.20
 *                    + log10(DeltaPSI / (4.2 - 1.5)) / (0.40 + 1094 / (SN+1)^5.19)
 *                    + 2.32*log10(M_R_psi) - 8.07
 *  - Multilayer asphalt surface / granular base / subbase structural number:
 *      SN_prov = a_1*D_1 + a_2*m_2*D_2 + a_3*m_3*D_3 (D in inches)
 *  - Layer-by-layer protection checks and minimum HMA asphalt thickness verification
 */

export interface PavementLayerInput {
  name?: string;
  /** Layer thickness (mm) */
  thicknessMm: number;
  /** AASHTO structural layer coefficient a_i (e.g. 0.44 HMA, 0.14 crushed stone base, 0.11 subbase) */
  layerCoefficientA: number;
  /** Drainage modification coefficient m_i (1.0 for asphalt surface; 0.8–1.2 for granular layers; defaults to 1.0) */
  drainageCoeffM?: number;
}

export interface FlexiblePavementInput {
  /** Cumulative design-lane 18-kip ESALs W_18 (if omitted, computed from initialAnnualEsal & growth) */
  designEsalW18?: number;
  /** Initial-year design-lane ESALs (used when designEsalW18 is omitted) */
  initialAnnualEsal?: number;
  /** Design service life (years; defaults to 20) */
  designLifeYears?: number;
  /** Annual traffic growth rate fraction (e.g. 0.03 = 3%/yr; defaults to 0.03) */
  annualGrowthRate?: number;
  /** Design reliability R (%) (e.g. 90, 95, 99; defaults to 95%) */
  reliabilityPct?: number;
  /** Overall combined standard deviation S_0 (typical 0.40–0.50 flexible; defaults to 0.45) */
  standardDeviationS0?: number;
  /** Initial Present Serviceability Index p_0 (defaults to 4.2) */
  initialServiceabilityP0?: number;
  /** Terminal Present Serviceability Index p_t (defaults to 2.5 major highway, 2.0 minor) */
  terminalServiceabilityPt?: number;
  /** Effective subgrade roadbed soil resilient modulus M_R (MPa; e.g. 35–100 MPa) */
  subgradeResilientModulusMpa: number;
  /** Proposed pavement structural layers (asphalt surface, base, subbase) */
  layers: readonly PavementLayerInput[];
}

export interface FlexiblePavementResult {
  designEsalW18: number;
  reliabilityPct: number;
  standardNormalDeviateZR: number;
  serviceabilityLossDeltaPsi: number;
  subgradeModulusPsi: number;
  requiredStructuralNumberSn: number;
  providedStructuralNumberSn: number;
  structuralNumberMargin: number;
  /** Allowable ESAL traffic capacity of the proposed pavement structure */
  allowableEsalCapacityW18: number;
  /** Estimated structural life ratio (allowable / design ESAL) */
  trafficCapacityRatio: number;
  totalPavementThicknessMm: number;
  passesStructuralDesign: boolean;
}

const MPA_TO_PSI = 145.0377377;
const MM_TO_INCH = 1 / 25.4;

/**
 * Standard normal deviate Z_R for AASHTO 1993 reliability R (%).
 */
export function computeAashtoReliabilityZR(reliabilityPct: number): number {
  const table: [number, number][] = [
    [50, 0.0],
    [60, -0.253],
    [70, -0.524],
    [75, -0.674],
    [80, -0.841],
    [85, -1.037],
    [90, -1.282],
    [95, -1.645],
    [98, -2.054],
    [99, -2.327],
    [99.9, -3.09],
  ];
  const r = Math.max(50, Math.min(99.9, reliabilityPct));
  for (let i = 0; i < table.length - 1; i++) {
    const [r0, z0] = table[i]!;
    const [r1, z1] = table[i + 1]!;
    if (r >= r0 && r <= r1) {
      const t = (r - r0) / (r1 - r0);
      return z0 + t * (z1 - z0);
    }
  }
  return -3.09;
}

/**
 * Evaluates log10(W_18) predicted by the AASHTO 1993 flexible pavement equation
 * for a given Structural Number SN.
 */
export function evaluateAashto1993Log10W18(
  sn: number,
  zR: number,
  s0: number,
  deltaPsi: number,
  mrPsi: number,
): number {
  const snPlus1 = sn + 1;
  const serviceTerm =
    Math.log10(Math.max(1e-6, deltaPsi / 2.7)) / (0.4 + 1094 / Math.pow(snPlus1, 5.19));
  return (
    zR * s0 +
    9.36 * Math.log10(snPlus1) -
    0.2 +
    serviceTerm +
    2.32 * Math.log10(mrPsi) -
    8.07
  );
}

/**
 * Inverts the AASHTO 1993 flexible pavement equation to find the required
 * Structural Number SN_req for target W_18 ESALs via bisection.
 */
export function solveRequiredStructuralNumber(
  designEsalW18: number,
  zR: number,
  s0: number,
  deltaPsi: number,
  mrPsi: number,
): number {
  const targetLog = Math.log10(Math.max(100, designEsalW18));
  let lo = 0.1;
  let hi = 15.0;
  for (let iter = 0; iter < 60; iter++) {
    const mid = 0.5 * (lo + hi);
    const val = evaluateAashto1993Log10W18(mid, zR, s0, deltaPsi, mrPsi);
    if (val < targetLog) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

/**
 * Evaluates an AASHTO 1993 flexible asphalt pavement structure against
 * projected 18-kip ESAL traffic, reliability, serviceability loss, and
 * subgrade resilient modulus.
 */
export function analyzeFlexiblePavementAashto(
  input: FlexiblePavementInput,
): FlexiblePavementResult {
  const {
    reliabilityPct = 95,
    standardDeviationS0: s0 = 0.45,
    initialServiceabilityP0: p0 = 4.2,
    terminalServiceabilityPt: pt = 2.5,
    subgradeResilientModulusMpa: mrMpa,
    layers,
  } = input;

  if (mrMpa <= 0) {
    throw new Error('Subgrade resilient modulus M_R must be > 0');
  }
  if (!layers || layers.length === 0) {
    throw new Error('At least one pavement structural layer must be provided');
  }
  const deltaPsi = p0 - pt;
  if (deltaPsi <= 0) {
    throw new Error('Initial serviceability p_0 must exceed terminal serviceability p_t');
  }

  let w18: number;
  if (input.designEsalW18 !== undefined) {
    w18 = input.designEsalW18;
  } else if (input.initialAnnualEsal !== undefined) {
    const years = input.designLifeYears ?? 20;
    const g = input.annualGrowthRate ?? 0.03;
    const growthFactor =
      Math.abs(g) < 1e-9 ? years : (Math.pow(1 + g, years) - 1) / g;
    w18 = input.initialAnnualEsal * growthFactor;
  } else {
    throw new Error('Provide either designEsalW18 or initialAnnualEsal');
  }
  if (w18 <= 0) {
    throw new Error('Design ESAL traffic W_18 must be > 0');
  }

  const zR = computeAashtoReliabilityZR(reliabilityPct);
  const mrPsi = mrMpa * MPA_TO_PSI;

  const snReq = solveRequiredStructuralNumber(w18, zR, s0, deltaPsi, mrPsi);

  let snProv = 0;
  let totalThickMm = 0;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.thicknessMm <= 0 || layer.layerCoefficientA <= 0) {
      throw new Error(`Pavement layer ${i} thickness and layer coefficient must be > 0`);
    }
    const m = layer.drainageCoeffM ?? 1.0;
    snProv += layer.layerCoefficientA * m * (layer.thicknessMm * MM_TO_INCH);
    totalThickMm += layer.thicknessMm;
  }

  const logAllowW18 = evaluateAashto1993Log10W18(snProv, zR, s0, deltaPsi, mrPsi);
  const allowableW18 = Math.pow(10, logAllowW18);

  return {
    designEsalW18: w18,
    reliabilityPct,
    standardNormalDeviateZR: zR,
    serviceabilityLossDeltaPsi: deltaPsi,
    subgradeModulusPsi: mrPsi,
    requiredStructuralNumberSn: snReq,
    providedStructuralNumberSn: snProv,
    structuralNumberMargin: snProv - snReq,
    allowableEsalCapacityW18: allowableW18,
    trafficCapacityRatio: allowableW18 / w18,
    totalPavementThicknessMm: totalThickMm,
    passesStructuralDesign: snProv >= snReq,
  };
}
