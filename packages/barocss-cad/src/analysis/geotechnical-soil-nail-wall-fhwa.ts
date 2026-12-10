/**
 * FHWA GEC-7 Soil Nail Excavation Support Wall Solver (FHWA-NHI-14-007)
 *
 * Benchmarks SNAILZ, GEO5 Nail & FHWA Geotechnical Engineering Circular No. 7:
 * - Active planar slip wedge geometry & behind-wedge pullout bond length L_p per nail row
 * - Nail grout-soil pullout capacity R_PO, steel tendon tensile yield R_T & shotcrete punching R_FP
 * - Global planar wedge limit-equilibrium Factor of Safety FS_global (soil + multi-row nails)
 * - Facing bearing plate check & FHWA allowable safety factor verification
 */

export interface SoilNailWallInput {
  /** Total excavation wall height H (m) */
  wallHeightM: number;
  /** Retained soil moist unit weight gamma (kN/m^3, e.g. 19) */
  soilUnitWeightKnPerM3: number;
  /** Soil effective internal friction angle phi (degrees, e.g. 32) */
  soilFrictionAngleDeg: number;
  /** Soil effective cohesion c (kPa, default 5) */
  soilCohesionKpa?: number;
  /** Uniform surface surcharge load q_s (kPa, default 10) */
  surchargeLoadKpa?: number;
  /** Vertical spacing between soil nail rows S_V (m, e.g. 1.5) */
  nailVerticalSpacingM: number;
  /** Horizontal spacing between soil nails S_H (m, e.g. 1.5) */
  nailHorizontalSpacingM: number;
  /** Total installed soil nail length L (m) */
  nailLengthM: number;
  /** Nail downward inclination angle below horizontal i (degrees, default 15) */
  nailInclinationDeg?: number;
  /** Grouted drillhole diameter D_DH (mm, e.g. 150) */
  drillholeDiameterMm: number;
  /** Ultimate grout-to-ground bond shear strength q_u (kPa, e.g. 100) */
  ultimateBondStrengthKpa: number;
  /** Steel tendon bar diameter d_b (mm, e.g. 28) */
  barDiameterMm: number;
  /** Steel bar yield strength f_y (MPa, default 420) */
  barYieldStrengthMpa?: number;
  /** Shotcrete facing thickness h_f (mm, default 150) */
  facingThicknessMm?: number;
  /** Bearing plate width b_p at nail head (mm, default 225) */
  bearingPlateWidthMm?: number;
  /** Shotcrete facing compressive strength f'_c (MPa, default 28) */
  facingConcreteFcMpa?: number;
}

export interface SoilNailRowResult {
  rowIndex: number;
  depthFromTopM: number;
  activeZoneLengthM: number;
  effectiveBondLengthM: number;
  nominalPulloutCapacityKn: number;
  governingNominalNailCapacityKn: number;
}

export interface SoilNailWallResult {
  /** Rankine active earth pressure coefficient K_a */
  activeEarthPressureCoeffKa: number;
  /** Critical planar slip surface inclination angle psi = 45 + phi/2 (deg) */
  slipPlaneAngleDeg: number;
  /** Number of installed nail rows */
  numberOfNailRows: number;
  /** Nominal steel bar tensile yield capacity R_T (kN) */
  nominalBarTensileCapacityKn: number;
  /** Nominal shotcrete facing punching shear capacity R_FP (kN) */
  nominalFacingPunchingCapacityKn: number;
  /** Per-row nail geometry and pullout/tensile capacities */
  rows: SoilNailRowResult[];
  /** Maximum tributary nail service tensile demand T_max (kN) */
  maxNailServiceDemandKn: number;
  /** Nail head facing service tensile load T_0 (kN) */
  nailHeadServiceLoadKn: number;
  /** Minimum row pullout safety factor R_PO / T_max */
  minPulloutSafetyFactor: number;
  /** Steel tendon tensile safety factor R_T / T_max */
  barTensileSafetyFactor: number;
  /** Facing punching shear safety factor R_FP / T_0 */
  facingPunchingSafetyFactor: number;
  /** Global planar wedge limit-equilibrium Factor of Safety FS_global */
  globalStabilitySafetyFactor: number;
  /** True when FS_global >= 1.35, FS_pullout >= 2.0, FS_tensile >= 1.8, FS_facing >= 1.5 */
  allFhwaChecksPass: boolean;
}

/**
 * Evaluates an excavated soil nail retaining wall per FHWA GEC-7 (FHWA-NHI-14-007)
 * including per-row bond length, pullout, tendon yield, facing punching, and global wedge stability.
 */
export function analyzeSoilNailWallFhwa(input: SoilNailWallInput): SoilNailWallResult {
  const {
    wallHeightM: H,
    soilUnitWeightKnPerM3: gamma,
    soilFrictionAngleDeg: phiDeg,
    soilCohesionKpa: c = 5,
    surchargeLoadKpa: qs = 10,
    nailVerticalSpacingM: sv,
    nailHorizontalSpacingM: sh,
    nailLengthM: L,
    nailInclinationDeg: incDeg = 15,
    drillholeDiameterMm: ddhMm,
    ultimateBondStrengthKpa: qu,
    barDiameterMm: dbMm,
    barYieldStrengthMpa: fy = 420,
    facingThicknessMm: hfMm = 150,
    bearingPlateWidthMm: bpMm = 225,
    facingConcreteFcMpa: fc = 28,
  } = input;

  if (H <= 0 || gamma <= 0 || sv <= 0 || sh <= 0 || L <= 0 || ddhMm <= 0 || qu <= 0 || dbMm <= 0 || fy <= 0 || hfMm <= 0 || bpMm <= 0 || fc <= 0) {
    throw new Error('Wall geometry, soil unit weight, nail dimensions, and material strengths must be positive');
  }
  if (phiDeg <= 0 || phiDeg >= 55 || c < 0 || qs < 0 || incDeg < 0 || incDeg >= 45) {
    throw new Error('Friction angle must lie in (0, 55) deg, cohesion/surcharge >= 0, and nail inclination in [0, 45) deg');
  }

  const phi = (phiDeg * Math.PI) / 180;
  const inc = (incDeg * Math.PI) / 180;
  const psi = Math.PI / 4 + phi / 2;
  const slipPlaneAngleDeg = (psi * 180) / Math.PI;
  const activeEarthPressureCoeffKa = Math.pow(Math.tan(Math.PI / 4 - phi / 2), 2);

  const barAreaMm2 = (Math.PI / 4) * dbMm * dbMm;
  const nominalBarTensileCapacityKn = (barAreaMm2 * fy) / 1000;

  // FHWA GEC-7 Eq. 5.15 facing punching shear capacity (SI: 0.33 * sqrt(f'c) * pi * D'c * hc)
  const nominalFacingPunchingCapacityKn =
    (0.33 * Math.sqrt(fc) * Math.PI * (bpMm + hfMm) * hfMm) / 1000;

  const numberOfNailRows = Math.max(1, Math.floor(H / sv));
  const ddhM = ddhMm / 1000;
  const rows: SoilNailRowResult[] = [];

  let sumGoverningNominalNailsPerM = 0;
  let minNominalPulloutKn = Infinity;

  for (let j = 1; j <= numberOfNailRows; j++) {
    const z = (j - 0.5) * sv;
    // Distance along inclined nail from wall face to planar slip surface passing through toe (0, H)
    const activeZoneLengthM = Math.max(0, (H - z) / (Math.tan(psi) * Math.cos(inc) + Math.sin(inc)));
    const effectiveBondLengthM = Math.max(0, L - activeZoneLengthM);
    const nominalPulloutCapacityKn = Math.PI * ddhM * qu * effectiveBondLengthM;
    const governingNominalNailCapacityKn = Math.min(
      nominalPulloutCapacityKn,
      nominalBarTensileCapacityKn
    );
    sumGoverningNominalNailsPerM += governingNominalNailCapacityKn / sh;
    if (nominalPulloutCapacityKn < minNominalPulloutKn) {
      minNominalPulloutKn = nominalPulloutCapacityKn;
    }

    rows.push({
      rowIndex: j,
      depthFromTopM: z,
      activeZoneLengthM,
      effectiveBondLengthM,
      nominalPulloutCapacityKn,
      governingNominalNailCapacityKn,
    });
  }

  // FHWA GEC-7 apparent earth pressure tributary service demand
  const maxNailServiceDemandKn = 0.75 * activeEarthPressureCoeffKa * (gamma * H + qs) * sh * sv;
  const nailHeadServiceLoadKn = 0.6 * maxNailServiceDemandKn;

  const minPulloutSafetyFactor =
    maxNailServiceDemandKn > 1e-12 ? minNominalPulloutKn / maxNailServiceDemandKn : Infinity;
  const barTensileSafetyFactor =
    maxNailServiceDemandKn > 1e-12 ? nominalBarTensileCapacityKn / maxNailServiceDemandKn : Infinity;
  const facingPunchingSafetyFactor =
    nailHeadServiceLoadKn > 1e-12 ? nominalFacingPunchingCapacityKn / nailHeadServiceLoadKn : Infinity;

  // Global planar slip wedge limit-equilibrium FS
  const cotPsi = 1 / Math.tan(psi);
  const wedgeWeightKnPerM = 0.5 * gamma * H * H * cotPsi + qs * H * cotPsi;
  const slipLengthM = H / Math.sin(psi);
  const drivingForceKnPerM = wedgeWeightKnPerM * Math.sin(psi);
  const soilResistanceKnPerM =
    c * slipLengthM + wedgeWeightKnPerM * Math.cos(psi) * Math.tan(phi);
  // Nail inclination projects onto slip plane as cos(psi - i) tangential + sin(psi - i)*tan(phi) normal
  const nailResolution = Math.cos(psi - inc) + Math.sin(psi - inc) * Math.tan(phi);
  const nailResistanceKnPerM = sumGoverningNominalNailsPerM * nailResolution;
  const globalStabilitySafetyFactor = (soilResistanceKnPerM + nailResistanceKnPerM) / drivingForceKnPerM;

  const allFhwaChecksPass =
    globalStabilitySafetyFactor >= 1.35 &&
    minPulloutSafetyFactor >= 2.0 &&
    barTensileSafetyFactor >= 1.8 &&
    facingPunchingSafetyFactor >= 1.5;

  return {
    activeEarthPressureCoeffKa,
    slipPlaneAngleDeg,
    numberOfNailRows,
    nominalBarTensileCapacityKn,
    nominalFacingPunchingCapacityKn,
    rows,
    maxNailServiceDemandKn,
    nailHeadServiceLoadKn,
    minPulloutSafetyFactor,
    barTensileSafetyFactor,
    facingPunchingSafetyFactor,
    globalStabilitySafetyFactor,
    allFhwaChecksPass,
  };
}
