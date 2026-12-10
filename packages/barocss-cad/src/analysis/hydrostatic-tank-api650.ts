/**
 * API 650 Aboveground Welded Cylindrical Atmospheric Storage Tank Analyzer.
 *
 * Benchmarks AMETank / Compress / API Standard 650 (13th Ed., Sections 5.6.3,
 * 5.9.6 & 5.11.2):
 *  - 1-Foot Method course-by-course design (td) & hydrostatic test (tt) plate thickness
 *  - API 650 Table 5.6.1.1 minimum nominal shell plate thickness by tank diameter
 *  - Top wind girder required section modulus Z (Section 5.9.6.1)
 *  - Unanchored wind overturning moment check & anchor-bolt screening
 */

export interface Api650TankInput {
  /** Nominal tank diameter D (m). */
  tankDiameterM: number;
  /** Total cylindrical shell height H (m). */
  shellHeightM: number;
  /** Maximum design liquid fill height H_L (m; default shellHeightM). */
  liquidHeightM?: number;
  /** Number of uniform-height shell plate courses (default 6). */
  courseCount?: number;
  /** Stored product specific gravity G (e.g., 0.85 crude oil, 1.0 water). */
  specificGravity: number;
  /** Allowable product design stress S_d (MPa, e.g., 160 ASTM A36, 173 A516 Gr 70). */
  designStressMPa: number;
  /** Allowable hydrostatic test stress S_t (MPa, e.g., 171 ASTM A36, 208 A516 Gr 70). */
  hydroTestStressMPa: number;
  /** Shell corrosion allowance CA (mm, default 3.0). */
  corrosionAllowanceMm?: number;
  /** 3-second gust design wind speed V_wind (km/h, API 650 baseline 190 km/h). */
  designWindSpeedKmh?: number;
  /** Cone/dome roof dead weight acting on shell perimeter (kN, optional estimate if omitted). */
  roofWeightKN?: number;
}

export interface Api650ShellCourseResult {
  /** Course index (1 = bottom course, courseCount = top course). */
  courseNumber: number;
  /** Liquid head from course bottom to maximum liquid level (m). */
  liquidHeadM: number;
  /** Product design required thickness td (mm). */
  designThicknessMm: number;
  /** Hydrostatic test required thickness tt (mm). */
  hydroTestThicknessMm: number;
  /** Governing required shell plate thickness max(td, tt, t_min) (mm). */
  governingThicknessMm: number;
}

export interface Api650TankResult {
  /** Gross cylindrical storage volume (m^3). */
  nominalCapacityM3: number;
  /** Gross cylindrical storage volume (oil barrels, bbl). */
  nominalCapacityBarrels: number;
  /** API 650 Table 5.6.1.1 minimum nominal plate thickness for tank diameter (mm). */
  minNominalPlateThicknessMm: number;
  /** Course-by-course thickness schedule from bottom (1) to top (N). */
  courses: Api650ShellCourseResult[];
  /** Maximum governing shell plate thickness at bottom course 1 (mm). */
  bottomCourseThicknessMm: number;
  /** Estimated bare cylindrical shell steel mass (metric tonnes). */
  shellSteelMassTonnes: number;
  /** API 650 Section 5.9.6.1 top wind girder required section modulus Z (cm^3). */
  windGirderSectionModulusCm3: number;
  /** Wind overturning moment about tank base edge M_w (kN*m). */
  windOverturningMomentKNm: number;
  /** Empty-tank dead-load resisting moment M_DL (kN*m). */
  resistingDeadMomentKNm: number;
  /** Unanchored wind overturning safety factor M_DL / M_w (API 650 requires >= 1.5). */
  windOverturningSafetyFactor: number;
  /** True when unanchored empty tank requires mechanical anchor bolts (FS < 1.5). */
  anchorBoltsRequired: boolean;
}

const STEEL_DENSITY_KG_M3 = 7850;
const GRAVITY_M_PER_S2 = 9.80665;
const M3_TO_BARRELS = 6.28981077;

function api650MinimumPlateThicknessMm(diameterM: number): number {
  if (diameterM < 15) return 5.0;
  if (diameterM < 36) return 6.0;
  if (diameterM <= 60) return 8.0;
  return 10.0;
}

/**
 * Computes API 650 Section 5.6.3.2 1-Foot Method design & hydrostatic test
 * shell thicknesses (mm) for a single shell course.
 */
export function computeApi650CourseThicknessMm(params: {
  tankDiameterM: number;
  liquidHeadM: number;
  specificGravity: number;
  designStressMPa: number;
  hydroTestStressMPa: number;
  corrosionAllowanceMm?: number;
}): {
  designThicknessMm: number;
  hydroTestThicknessMm: number;
  governingThicknessMm: number;
} {
  const {
    tankDiameterM: d,
    liquidHeadM: h,
    specificGravity: g,
    designStressMPa: sd,
    hydroTestStressMPa: st,
    corrosionAllowanceMm: ca = 3.0,
  } = params;

  if (d <= 0 || h < 0 || g <= 0 || sd <= 0 || st <= 0 || ca < 0) {
    throw new Error('Tank diameter, specific gravity, and allowable stresses must be positive.');
  }

  const effHead = Math.max(0, h - 0.3);
  const designThicknessMm = (4.9 * d * effHead * g) / sd + ca;
  const hydroTestThicknessMm = (4.9 * d * effHead) / st;
  const tMin = api650MinimumPlateThicknessMm(d);
  const governingThicknessMm = Math.max(designThicknessMm, hydroTestThicknessMm, tMin);

  return { designThicknessMm, hydroTestThicknessMm, governingThicknessMm };
}

/**
 * Designs and checks an API 650 aboveground welded cylindrical storage tank
 * using the 1-Foot Method, wind girder sizing, and wind overturning stability.
 */
export function analyzeApi650StorageTank(
  input: Api650TankInput,
): Api650TankResult {
  const liquidHeightM = input.liquidHeightM ?? input.shellHeightM;
  const courseCount = input.courseCount ?? 6;
  const ca = input.corrosionAllowanceMm ?? 3.0;
  const windKmh = input.designWindSpeedKmh ?? 190;

  if (
    input.tankDiameterM <= 0 ||
    input.shellHeightM <= 0 ||
    liquidHeightM <= 0 ||
    liquidHeightM > input.shellHeightM + 1e-9 ||
    !Number.isInteger(courseCount) ||
    courseCount < 1 ||
    windKmh <= 0
  ) {
    throw new Error('Invalid tank dimensions, liquid height, course count, or wind speed.');
  }

  const d = input.tankDiameterM;
  const h = input.shellHeightM;
  const courseHeightM = h / courseCount;
  const minNominalPlateThicknessMm = api650MinimumPlateThicknessMm(d);

  const courses: Api650ShellCourseResult[] = [];
  let shellSteelMassKg = 0;

  for (let k = 1; k <= courseCount; k++) {
    const courseBottomElev = (k - 1) * courseHeightM;
    const liquidHeadM = Math.max(0, liquidHeightM - courseBottomElev);
    const thick = computeApi650CourseThicknessMm({
      tankDiameterM: d,
      liquidHeadM,
      specificGravity: input.specificGravity,
      designStressMPa: input.designStressMPa,
      hydroTestStressMPa: input.hydroTestStressMPa,
      corrosionAllowanceMm: ca,
    });
    courses.push({
      courseNumber: k,
      liquidHeadM,
      designThicknessMm: thick.designThicknessMm,
      hydroTestThicknessMm: thick.hydroTestThicknessMm,
      governingThicknessMm: thick.governingThicknessMm,
    });
    shellSteelMassKg +=
      Math.PI * d * courseHeightM * (thick.governingThicknessMm * 1e-3) * STEEL_DENSITY_KG_M3;
  }

  const nominalCapacityM3 = 0.25 * Math.PI * d * d * liquidHeightM;
  const nominalCapacityBarrels = nominalCapacityM3 * M3_TO_BARRELS;
  const shellSteelMassTonnes = shellSteelMassKg / 1000;

  // API 650 Section 5.9.6.1 top wind girder section modulus (cm^3)
  const windRatioSq = (windKmh / 190) ** 2;
  const windGirderSectionModulusCm3 = 0.058 * d * d * h * windRatioSq;

  // API 650 Section 5.11.2.1 wind overturning stability of unanchored empty tank
  const shellWindPressureKPa = 0.86 * windRatioSq;
  const windOverturningMomentKNm = 0.5 * shellWindPressureKPa * d * h * h;

  const shellWeightKN = (shellSteelMassKg * GRAVITY_M_PER_S2) / 1000;
  // Default 5 mm steel cone roof mass estimate if not explicitly specified
  const defaultRoofWeightKN =
    (0.25 * Math.PI * d * d * 0.005 * STEEL_DENSITY_KG_M3 * GRAVITY_M_PER_S2) / 1000;
  const totalResistingWeightKN = shellWeightKN + (input.roofWeightKN ?? defaultRoofWeightKN);
  const resistingDeadMomentKNm = totalResistingWeightKN * (d / 2);

  const windOverturningSafetyFactor =
    resistingDeadMomentKNm / Math.max(windOverturningMomentKNm, 1e-9);
  const anchorBoltsRequired = windOverturningSafetyFactor < 1.5;

  return {
    nominalCapacityM3,
    nominalCapacityBarrels,
    minNominalPlateThicknessMm,
    courses,
    bottomCourseThicknessMm: courses[0].governingThicknessMm,
    shellSteelMassTonnes,
    windGirderSectionModulusCm3,
    windOverturningMomentKNm,
    resistingDeadMomentKNm,
    windOverturningSafetyFactor,
    anchorBoltsRequired,
  };
}
