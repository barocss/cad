/**
 * NGI Barton Q-System & RMR Tunnel Rock-Mass Support Analyzer.
 *
 * Benchmarks Rocscience UnWedge / RS2 and the NGI Q-System Handbook (Barton,
 * Lien & Lunde 1974; Grimstad & Barton 1993; NGI 2015) for underground tunnel
 * excavation support design:
 *  - Rock-mass quality Q = (RQD / Jn) * (Jr / Ja) * (Jw / SRF)
 *  - Empirical RMR / GSI correlations and Barton deformation modulus Em
 *  - Equivalent excavation dimension De = span / ESR and maximum unsupported span
 *  - Permanent roof support pressure P_roof, rockbolt length/spacing, and
 *    fiber-reinforced shotcrete thickness (Categories 1-9)
 */

export type TunnelSupportCategory =
  | 'cat-1-unsupported'
  | 'cat-2-spot-bolting'
  | 'cat-3-systematic-bolting-unreinforced-shotcrete'
  | 'cat-4-bolting-and-sfr-40-100'
  | 'cat-5-sfr-50-90-and-bolting'
  | 'cat-6-sfr-90-120-and-bolting'
  | 'cat-7-sfr-120-150-and-bolting'
  | 'cat-8-sfr-gt-150-rrs-and-bolting'
  | 'cat-9-cast-concrete-lining';

export interface TunnelQSystemInput {
  /** Rock Quality Designation RQD (%, 0-100; clamped to >= 10 per NGI convention). */
  rqdPct: number;
  /** Joint set number Jn (0.5 = massive to 20 = crushed rock). */
  jn: number;
  /** Joint roughness number Jr (0.5 = slickensided planar to 4 = discontinuous). */
  jr: number;
  /** Joint alteration number Ja (0.75 = tightly healed to 20 = thick clay). */
  ja: number;
  /** Joint water reduction factor Jw (0.05 = high inflow to 1.0 = dry). */
  jw: number;
  /** Stress Reduction Factor SRF (0.5 to 400). */
  srf: number;
  /** Tunnel excavation span or wall height B (m). */
  spanM: number;
  /** Excavation Support Ratio ESR (e.g., 1.0 highway/rail, 1.3 water tunnel, 1.6 permanent mine). */
  esr?: number;
  /** Intact rock uniaxial compressive strength sigma_ci (MPa, default 100). */
  intactUcsMPa?: number;
  /** Individual rockbolt working tensile capacity (kN, default 180 kN for 25 mm rebar). */
  boltCapacityKN?: number;
}

export interface TunnelQSystemResult {
  /** NGI rock-mass quality Q value (dimensionless). */
  qValue: number;
  /** Normalized rock-mass quality Qc = Q * (sigma_ci / 100). */
  qcValue: number;
  /** Barton empirical RMR = 15 * log10(Q) + 50 (clamped 0-100). */
  estimatedRmr: number;
  /** Estimated Geological Strength Index GSI = max(5, RMR - 5). */
  estimatedGsi: number;
  /** Rock-mass deformation modulus Em = 10 * Qc^(1/3) (GPa). */
  deformationModulusGPa: number;
  /** Equivalent excavation dimension De = span / ESR (m). */
  equivalentDimensionM: number;
  /** Maximum unsupported stand-up span 2 * ESR * Q^0.4 (m). */
  maxUnsupportedSpanM: number;
  /** Whether tunnel span exceeds maximum unsupported span (requires support). */
  requiresSupport: boolean;
  /** Barton permanent roof support pressure P_roof (kPa). */
  roofSupportPressureKPa: number;
  /** NGI Q-chart support category (1 to 9). */
  supportCategory: TunnelSupportCategory;
  /** Numeric support category index (1-9). */
  supportCategoryIndex: number;
  /** Recommended rockbolt length Lb = 2 + 0.15 * B / ESR (m). */
  boltLengthM: number;
  /** Recommended systematic rockbolt spacing Sb (m; 0 if unsupported). */
  boltSpacingM: number;
  /** Recommended fiber-reinforced shotcrete thickness (mm; 0 if none). */
  shotcreteThicknessMm: number;
  /** Bolt pattern safety factor against Barton roof support pressure (Infinity if unsupported). */
  boltSafetyFactor: number;
  /** Qualitative rock-mass class label per NGI. */
  rockClassLabel: string;
}

/**
 * Computes the NGI Barton Q-value: Q = (RQD / Jn) * (Jr / Ja) * (Jw / SRF).
 * Follows the NGI convention of setting RQD = 10 when measured RQD < 10.
 */
export function computeRockMassQValue(params: {
  rqdPct: number;
  jn: number;
  jr: number;
  ja: number;
  jw: number;
  srf: number;
}): number {
  const { rqdPct, jn, jr, ja, jw, srf } = params;
  if (jn <= 0 || jr <= 0 || ja <= 0 || jw <= 0 || srf <= 0) {
    throw new Error('Q-system parameters Jn, Jr, Ja, Jw, and SRF must all be positive.');
  }
  const rqdEffective = Math.max(10, Math.min(100, rqdPct));
  return (rqdEffective / jn) * (jr / ja) * (jw / srf);
}

function classifyRockMassQ(q: number): string {
  if (q >= 400) return 'Exceptionally good';
  if (q >= 100) return 'Extremely good';
  if (q >= 40) return 'Very good';
  if (q >= 10) return 'Good';
  if (q >= 4) return 'Fair';
  if (q >= 1) return 'Poor';
  if (q >= 0.1) return 'Very poor';
  if (q >= 0.01) return 'Extremely poor';
  return 'Exceptionally poor';
}

function determineQChartSupport(q: number, de: number): {
  category: TunnelSupportCategory;
  index: number;
  boltSpacingM: number;
  shotcreteMm: number;
} {
  // NGI 2015 Q-chart unsupported boundary: De <= 2 * Q^0.4
  if (de <= 2 * Math.pow(q, 0.4)) {
    return {
      category: 'cat-1-unsupported',
      index: 1,
      boltSpacingM: 0,
      shotcreteMm: 0,
    };
  }
  // Support demand index combining De and Q on log-log NGI chart
  // Reference lines follow De / Q^0.4 ratio bands calibrated to NGI 2015 chart
  const supportIndex = de / Math.pow(Math.max(q, 1e-4), 0.36);

  if (q >= 4 && supportIndex <= 4.0) {
    return {
      category: 'cat-2-spot-bolting',
      index: 2,
      boltSpacingM: 2.5,
      shotcreteMm: 0,
    };
  }
  if (q >= 1 && supportIndex <= 7.5) {
    return {
      category: 'cat-3-systematic-bolting-unreinforced-shotcrete',
      index: 3,
      boltSpacingM: 2.1,
      shotcreteMm: 50,
    };
  }
  if (q >= 0.4 && supportIndex <= 14.0) {
    return {
      category: 'cat-4-bolting-and-sfr-40-100',
      index: 4,
      boltSpacingM: 1.8,
      shotcreteMm: 60,
    };
  }
  if (q >= 0.1 && supportIndex <= 26.0) {
    return {
      category: 'cat-5-sfr-50-90-and-bolting',
      index: 5,
      boltSpacingM: 1.5,
      shotcreteMm: 90,
    };
  }
  if (q >= 0.04 && supportIndex <= 50.0) {
    return {
      category: 'cat-6-sfr-90-120-and-bolting',
      index: 6,
      boltSpacingM: 1.3,
      shotcreteMm: 120,
    };
  }
  if (q >= 0.01 && supportIndex <= 95.0) {
    return {
      category: 'cat-7-sfr-120-150-and-bolting',
      index: 7,
      boltSpacingM: 1.2,
      shotcreteMm: 150,
    };
  }
  if (q >= 0.004 && supportIndex <= 180.0) {
    return {
      category: 'cat-8-sfr-gt-150-rrs-and-bolting',
      index: 8,
      boltSpacingM: 1.0,
      shotcreteMm: 200,
    };
  }
  return {
    category: 'cat-9-cast-concrete-lining',
    index: 9,
    boltSpacingM: 1.0,
    shotcreteMm: 300,
  };
}

/**
 * Analyzes underground tunnel rock-mass stability and permanent support requirements
 * using the NGI Barton Q-System.
 */
export function analyzeTunnelSupportQSystem(
  input: TunnelQSystemInput,
): TunnelQSystemResult {
  const esr = input.esr ?? 1.0;
  const intactUcsMPa = input.intactUcsMPa ?? 100;
  const boltCapacityKN = input.boltCapacityKN ?? 180;

  if (input.spanM <= 0 || esr <= 0 || intactUcsMPa <= 0 || boltCapacityKN <= 0) {
    throw new Error('spanM, esr, intactUcsMPa, and boltCapacityKN must be positive.');
  }

  const qValue = computeRockMassQValue(input);
  const qcValue = qValue * (intactUcsMPa / 100);
  const estimatedRmr = Math.max(0, Math.min(100, 15 * Math.log10(qValue) + 50));
  const estimatedGsi = Math.max(5, estimatedRmr - 5);
  const deformationModulusGPa = 10 * Math.cbrt(qcValue);

  const equivalentDimensionM = input.spanM / esr;
  const maxUnsupportedSpanM = 2 * esr * Math.pow(qValue, 0.4);
  const requiresSupport = input.spanM > maxUnsupportedSpanM;

  // Barton (1974) permanent roof support pressure P_roof (kPa)
  const roofSupportPressureKPa =
    input.jn < 9
      ? ((200 * Math.sqrt(input.jn)) / (3 * input.jr)) * Math.pow(qValue, -1 / 3)
      : (200 / input.jr) * Math.pow(qValue, -1 / 3);

  const chart = determineQChartSupport(qValue, equivalentDimensionM);
  const boltLengthM = chart.index === 1 ? 0 : 2 + 0.15 * equivalentDimensionM;

  const boltLoadPerAreaKPa =
    chart.boltSpacingM > 0
      ? boltCapacityKN / (chart.boltSpacingM * chart.boltSpacingM)
      : Infinity;
  const boltSafetyFactor =
    chart.index === 1
      ? Infinity
      : boltLoadPerAreaKPa / Math.max(roofSupportPressureKPa, 1e-9);

  return {
    qValue,
    qcValue,
    estimatedRmr,
    estimatedGsi,
    deformationModulusGPa,
    equivalentDimensionM,
    maxUnsupportedSpanM,
    requiresSupport,
    roofSupportPressureKPa,
    supportCategory: chart.category,
    supportCategoryIndex: chart.index,
    boltLengthM,
    boltSpacingM: chart.boltSpacingM,
    shotcreteThicknessMm: chart.shotcreteMm,
    boltSafetyFactor,
    rockClassLabel: classifyRockMassQ(qValue),
  };
}
