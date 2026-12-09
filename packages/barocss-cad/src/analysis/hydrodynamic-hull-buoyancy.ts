/**
 * Wave 30 Item 4 (#2435): Marine Hydrostatics, Metacentric Stability & Subsea Hull Collapse.
 *
 * Implements Rawson & Tupper (Basic Ship Theory) and Windenburg-Trilling (1934) / DNV-OS-C101:
 *   - Surface vessel hydrostatics: displacement, BM_T, BM_L, GM_T, GM_L
 *   - Wall-sided Scribanti righting arm GZ(phi), righting moment & natural roll period T_phi
 *   - External hydrostatic buckling collapse of cylindrical subsea pressure hulls:
 *       * Windenburg-Trilling (DTMB) lobar elastic buckling pressure
 *       * Long-tube Bresse/Timoshenko floor
 *       * Hoop yield pressure & Merchant-Rankine inelastic collapse interaction
 *       * Operating depth safety factor & collapse depth
 */

const G0 = 9.80665;
const DEG2RAD = Math.PI / 180;

export type StabilityClassification = 'stable' | 'neutral' | 'unstable';

export interface VesselHydrostaticInput {
  /** Submerged displaced volume nabla (m^3). */
  readonly displacedVolumeM3: number;
  /** Water density (kg/m^3, default 1025 seawater). */
  readonly waterDensityKgM3?: number;
  /** Transverse waterplane second moment of area I_T (m^4). */
  readonly waterplaneInertiaTransverseM4: number;
  /** Longitudinal waterplane second moment of area I_L (m^4). */
  readonly waterplaneInertiaLongitudinalM4: number;
  /** Height of center of buoyancy above keel KB (m). */
  readonly kbM: number;
  /** Height of center of gravity above keel KG (m). */
  readonly kgM: number;
  /** Vessel beam B (m, used for roll period gyradius k_xx = C_r * B). */
  readonly beamM: number;
  /** Heel angle phi for righting arm evaluation (deg, default 10). */
  readonly heelAngleDeg?: number;
  /** Roll radius of gyration coefficient C_r (default 0.39). */
  readonly rollGyrationCoeff?: number;
}

export interface VesselHydrostaticResult {
  readonly displacedMassKg: number;
  readonly buoyancyForceKN: number;
  readonly bmTransverseM: number;
  readonly bmLongitudinalM: number;
  readonly gmTransverseM: number;
  readonly gmLongitudinalM: number;
  readonly stability: StabilityClassification;
  readonly smallAngleRightingArmM: number;
  readonly wallSidedRightingArmM: number;
  readonly rightingMomentKNM: number;
  readonly naturalRollPeriodSec: number | null;
}

export interface SubseaHullCollapseInput {
  /** Cylindrical pressure hull outer diameter D_o (mm). */
  readonly outerDiameterMM: number;
  /** Hull shell wall thickness t (mm). */
  readonly wallThicknessMM: number;
  /** Unsupported cylindrical bay length L between ring stiffeners / bulkheads (mm). */
  readonly unsupportedLengthMM: number;
  /** Hull material Young's modulus E (MPa). */
  readonly youngsModulusMPa: number;
  /** Hull material Poisson's ratio nu (0 < nu < 0.5). */
  readonly poissonsRatio: number;
  /** Hull material yield strength sigma_y (MPa). */
  readonly yieldStrengthMPa: number;
  /** Target operating depth (m). */
  readonly operatingDepthM: number;
  /** Seawater density (kg/m^3, default 1025). */
  readonly waterDensityKgM3?: number;
}

export interface SubseaHullCollapseResult {
  readonly meanDiameterMM: number;
  readonly operatingPressureMPa: number;
  readonly elasticBucklingPressureMPa: number;
  readonly longTubeBucklingPressureMPa: number;
  readonly hoopYieldPressureMPa: number;
  readonly collapsePressureMPa: number;
  readonly collapseDepthM: number;
  readonly safetyFactor: number;
  readonly operatingHoopStressMPa: number;
  readonly governingMode: 'elastic-buckling' | 'hoop-yielding';
  readonly safeAtOperatingDepth: boolean;
}

export function evaluateVesselHydrostaticStability(
  input: VesselHydrostaticInput,
): VesselHydrostaticResult {
  if (input.displacedVolumeM3 <= 0 || input.beamM <= 0) {
    throw new Error('displacedVolumeM3 and beamM must be positive');
  }
  if (input.waterplaneInertiaTransverseM4 <= 0 || input.waterplaneInertiaLongitudinalM4 <= 0) {
    throw new Error('waterplane second moments of area must be positive');
  }
  const rho = input.waterDensityKgM3 ?? 1025;
  const heelDeg = input.heelAngleDeg ?? 10;
  const cr = input.rollGyrationCoeff ?? 0.39;
  if (rho <= 0 || cr <= 0) throw new Error('waterDensityKgM3 and rollGyrationCoeff must be positive');
  if (heelDeg < 0 || heelDeg >= 85) throw new Error('heelAngleDeg must be in [0, 85)');

  const displacedMassKg = rho * input.displacedVolumeM3;
  const buoyancyForceKN = (displacedMassKg * G0) / 1000;
  const bmTransverseM = input.waterplaneInertiaTransverseM4 / input.displacedVolumeM3;
  const bmLongitudinalM = input.waterplaneInertiaLongitudinalM4 / input.displacedVolumeM3;
  const gmTransverseM = input.kbM + bmTransverseM - input.kgM;
  const gmLongitudinalM = input.kbM + bmLongitudinalM - input.kgM;

  let stability: StabilityClassification;
  if (gmTransverseM > 1e-6) stability = 'stable';
  else if (gmTransverseM < -1e-6) stability = 'unstable';
  else stability = 'neutral';

  const phi = heelDeg * DEG2RAD;
  const sinPhi = Math.sin(phi);
  const tanPhi = Math.tan(phi);
  const smallAngleRightingArmM = gmTransverseM * sinPhi;
  // Scribanti wall-sided formula: GZ = sin(phi) * (GM + 0.5 * BM * tan^2(phi))
  const wallSidedRightingArmM = sinPhi * (gmTransverseM + 0.5 * bmTransverseM * tanPhi * tanPhi);
  const rightingMomentKNM = buoyancyForceKN * wallSidedRightingArmM;

  const kxx = cr * input.beamM;
  const naturalRollPeriodSec =
    gmTransverseM > 1e-6 ? (2 * Math.PI * kxx) / Math.sqrt(G0 * gmTransverseM) : null;

  return {
    displacedMassKg,
    buoyancyForceKN,
    bmTransverseM,
    bmLongitudinalM,
    gmTransverseM,
    gmLongitudinalM,
    stability,
    smallAngleRightingArmM,
    wallSidedRightingArmM,
    rightingMomentKNM,
    naturalRollPeriodSec,
  };
}

export function evaluateSubseaHullCollapse(
  input: SubseaHullCollapseInput,
): SubseaHullCollapseResult {
  if (
    input.outerDiameterMM <= 0 ||
    input.wallThicknessMM <= 0 ||
    input.unsupportedLengthMM <= 0
  ) {
    throw new Error('outerDiameterMM, wallThicknessMM, and unsupportedLengthMM must be positive');
  }
  if (input.wallThicknessMM >= input.outerDiameterMM / 2) {
    throw new Error('wallThicknessMM must be less than outer radius');
  }
  if (input.youngsModulusMPa <= 0 || input.yieldStrengthMPa <= 0) {
    throw new Error('youngsModulusMPa and yieldStrengthMPa must be positive');
  }
  if (input.poissonsRatio <= 0 || input.poissonsRatio >= 0.5) {
    throw new Error('poissonsRatio must be strictly between 0 and 0.5');
  }
  if (input.operatingDepthM < 0) throw new Error('operatingDepthM must be >= 0');

  const rho = input.waterDensityKgM3 ?? 1025;
  if (rho <= 0) throw new Error('waterDensityKgM3 must be positive');

  const dm = input.outerDiameterMM - input.wallThicknessMM;
  const rm = dm / 2;
  const tOverD = input.wallThicknessMM / dm;
  const lOverD = input.unsupportedLengthMM / dm;
  const E = input.youngsModulusMPa;
  const nu = input.poissonsRatio;

  const operatingPressureMPa = (rho * G0 * input.operatingDepthM) / 1e6;

  // Long-tube Bresse/Timoshenko elastic buckling pressure
  const longTubeBucklingPressureMPa = ((2 * E) / (1 - nu * nu)) * Math.pow(tOverD, 3);

  // Windenburg-Trilling (1934) DTMB stiffened bay elastic lobar buckling pressure
  const denom = lOverD - 0.45 * Math.sqrt(tOverD);
  let elasticBucklingPressureMPa: number;
  if (denom > 1e-4) {
    const wt =
      (2.42 * E * Math.pow(tOverD, 2.5)) / (Math.pow(1 - nu * nu, 0.75) * denom);
    elasticBucklingPressureMPa = Math.max(wt, longTubeBucklingPressureMPa);
  } else {
    // Very short ring-stiffened bay: dominated by yielding; elastic buckling very large
    elasticBucklingPressureMPa = (2.42 * E * Math.pow(tOverD, 2.5)) / (Math.pow(1 - nu * nu, 0.75) * 1e-4);
  }

  // Hoop yield pressure
  const hoopYieldPressureMPa = (input.yieldStrengthMPa * input.wallThicknessMM) / rm;

  // Merchant-Rankine inelastic collapse interaction
  const collapsePressureMPa =
    (hoopYieldPressureMPa * elasticBucklingPressureMPa) /
    (hoopYieldPressureMPa + elasticBucklingPressureMPa);

  const collapseDepthM = (collapsePressureMPa * 1e6) / (rho * G0);
  const safetyFactor =
    operatingPressureMPa > 0 ? collapsePressureMPa / operatingPressureMPa : Infinity;
  const operatingHoopStressMPa = (operatingPressureMPa * rm) / input.wallThicknessMM;
  const governingMode =
    elasticBucklingPressureMPa < hoopYieldPressureMPa ? 'elastic-buckling' : 'hoop-yielding';

  return {
    meanDiameterMM: dm,
    operatingPressureMPa,
    elasticBucklingPressureMPa,
    longTubeBucklingPressureMPa,
    hoopYieldPressureMPa,
    collapsePressureMPa,
    collapseDepthM,
    safetyFactor,
    operatingHoopStressMPa,
    governingMode,
    safeAtOperatingDepth: safetyFactor >= 1.5,
  };
}
