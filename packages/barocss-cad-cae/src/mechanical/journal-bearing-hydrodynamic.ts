// Wave 17 Item 1 (#2356): Hydrodynamic Journal Bearing Lubrication & Sommerfeld Analyzer
// (ASTM D341 Walther Viscosity-Temperature Curve + Raimondi-Boyd Full-Bearing Charts).
//
// Benchmarks SolidWorks / CATIA / Shigley Ch. 12 / Raimondi & Boyd (1958) / ISO VG lubricants.

import { assertAllFiniteFields, assertFinite, assertOwnKey } from '../internal/validation.js';

export type IsoVgOilGrade = 'ISO-VG-10' | 'ISO-VG-22' | 'ISO-VG-32' | 'ISO-VG-46' | 'ISO-VG-68' | 'ISO-VG-100';

export interface LubricantOilSpec {
  readonly grade: IsoVgOilGrade | string;
  readonly name: string;
  /** Kinematic viscosity at 40 C in cSt (mm^2/s). */
  readonly kinematicViscosity40CSt: number;
  /** Kinematic viscosity at 100 C in cSt (mm^2/s). */
  readonly kinematicViscosity100CSt: number;
  /** Mass density at 15 C in kg/m^3. */
  readonly densityKgPerM3: number;
  /** Specific heat capacity cp in J/(kg*K). */
  readonly specificHeatJPerKgK: number;
}

export const ISO_VG_LUBRICANT_OILS: Readonly<Record<IsoVgOilGrade, LubricantOilSpec>> = {
  'ISO-VG-10': {
    grade: 'ISO-VG-10',
    name: 'ISO VG 10 Spindle Oil (VI 100)',
    kinematicViscosity40CSt: 10.0,
    kinematicViscosity100CSt: 2.7,
    densityKgPerM3: 845,
    specificHeatJPerKgK: 1950,
  },
  'ISO-VG-22': {
    grade: 'ISO-VG-22',
    name: 'ISO VG 22 Light Turbine Oil (VI 100)',
    kinematicViscosity40CSt: 22.0,
    kinematicViscosity100CSt: 4.3,
    densityKgPerM3: 860,
    specificHeatJPerKgK: 1920,
  },
  'ISO-VG-32': {
    grade: 'ISO-VG-32',
    name: 'ISO VG 32 Turbine / Hydraulic Oil (VI 100)',
    kinematicViscosity40CSt: 32.0,
    kinematicViscosity100CSt: 5.4,
    densityKgPerM3: 868,
    specificHeatJPerKgK: 1900,
  },
  'ISO-VG-46': {
    grade: 'ISO-VG-46',
    name: 'ISO VG 46 General Machinery Oil (VI 100)',
    kinematicViscosity40CSt: 46.0,
    kinematicViscosity100CSt: 6.8,
    densityKgPerM3: 874,
    specificHeatJPerKgK: 1890,
  },
  'ISO-VG-68': {
    grade: 'ISO-VG-68',
    name: 'ISO VG 68 Heavy Bearing Oil (VI 100)',
    kinematicViscosity40CSt: 68.0,
    kinematicViscosity100CSt: 8.7,
    densityKgPerM3: 880,
    specificHeatJPerKgK: 1880,
  },
  'ISO-VG-100': {
    grade: 'ISO-VG-100',
    name: 'ISO VG 100 Industrial Gear / Bearing Oil (VI 100)',
    kinematicViscosity40CSt: 100.0,
    kinematicViscosity100CSt: 11.4,
    densityKgPerM3: 886,
    specificHeatJPerKgK: 1870,
  },
};

/** Evaluates dynamic viscosity mu(T) in Pa*s via exact ASTM D341 Walther log-log equation. */
export function evaluateOilDynamicViscosityPaSec(
  oil: IsoVgOilGrade | LubricantOilSpec,
  temperatureC: number,
): number {
  assertFinite(temperatureC, 'temperatureC');
  const spec =
    typeof oil === 'string'
      ? assertOwnKey(ISO_VG_LUBRICANT_OILS, oil, 'oil')
      : oil;
  assertAllFiniteFields(spec, 'evaluateOilDynamicViscosityPaSec.oil');
  if (!(temperatureC > -40 && temperatureC < 250)) {
    throw new Error('Oil temperatureC must lie in (-40, 250) C.');
  }
  const t1 = 40 + 273.15;
  const t2 = 100 + 273.15;
  const t = temperatureC + 273.15;
  const w1 = Math.log10(Math.log10(spec.kinematicViscosity40CSt + 0.7));
  const w2 = Math.log10(Math.log10(spec.kinematicViscosity100CSt + 0.7));
  const slope = (w1 - w2) / (Math.log10(t2) - Math.log10(t1));
  const w = w1 - slope * (Math.log10(t) - Math.log10(t1));
  const nuCSt = Math.max(0.5, Math.pow(10, Math.pow(10, w)) - 0.7);
  // Temperature-adjusted density (~0.65 kg/m^3 per deg C thermal expansion)
  const rho = Math.max(650, spec.densityKgPerM3 - 0.65 * (temperatureC - 15));
  return rho * nuCSt * 1e-6;
}

// Raimondi-Boyd (1958) Full 360-degree Journal Bearing Table (Shigley Table 12-1)
// Columns: [S, h0/c, (r/c)*f, Q/(r*c*Ns*l), Qs/Q, P/pmax, phiDeg]
type RbRow = readonly [number, number, number, number, number, number, number];

const RB_LD_1_0: readonly RbRow[] = [
  [0.00474, 0.03, 0.514, 4.82, 0.973, 0.092, 15.47],
  [0.0188, 0.10, 1.05, 4.74, 0.919, 0.191, 26.45],
  [0.0446, 0.20, 1.70, 4.62, 0.842, 0.313, 36.24],
  [0.121, 0.40, 3.22, 4.33, 0.680, 0.483, 50.58],
  [0.264, 0.60, 5.79, 3.99, 0.497, 0.523, 63.10],
  [0.631, 0.80, 12.8, 3.59, 0.280, 0.474, 74.02],
  [1.33, 0.90, 26.4, 3.37, 0.150, 0.441, 79.50],
  [5.0, 0.97, 98.7, 3.20, 0.050, 0.420, 86.0],
];

const RB_LD_0_5: readonly RbRow[] = [
  [0.00609, 0.03, 0.609, 5.68, 0.985, 0.088, 13.75],
  [0.0313, 0.10, 1.42, 5.51, 0.947, 0.185, 23.75],
  [0.0923, 0.20, 2.63, 5.26, 0.894, 0.303, 33.30],
  [0.319, 0.40, 6.10, 4.75, 0.767, 0.461, 48.14],
  [0.779, 0.60, 14.2, 4.20, 0.585, 0.492, 61.45],
  [2.03, 0.80, 40.9, 3.67, 0.343, 0.436, 74.94],
  [4.31, 0.90, 85.6, 3.41, 0.185, 0.395, 81.62],
  [12.0, 0.97, 236.9, 3.22, 0.060, 0.370, 86.5],
];

const RB_LD_0_25: readonly RbRow[] = [
  [0.0101, 0.03, 0.811, 6.08, 0.991, 0.084, 12.98],
  [0.0744, 0.10, 2.37, 5.87, 0.967, 0.175, 21.85],
  [0.261, 0.20, 5.20, 5.55, 0.922, 0.284, 31.14],
  [1.07, 0.40, 16.2, 4.92, 0.812, 0.427, 46.72],
  [2.83, 0.60, 46.7, 4.30, 0.634, 0.453, 60.68],
  [7.57, 0.80, 150.0, 3.71, 0.374, 0.399, 74.70],
  [16.2, 0.90, 320.0, 3.43, 0.203, 0.358, 81.90],
  [40.0, 0.97, 789.6, 3.22, 0.065, 0.335, 86.8],
];

function interpTableLogS(table: readonly RbRow[], S: number): RbRow {
  const n = table.length;
  if (S <= table[0][0]) return table[0];
  if (S >= table[n - 1][0]) {
    // Petroff asymptotic continuation for very light load / high Sommerfeld number
    const last = table[n - 1];
    return [S, Math.min(0.995, 1 - (1 - last[1]) * (last[0] / S)), 2 * Math.PI * Math.PI * S, Math.PI, last[4] * (last[0] / S), last[5], Math.min(89.5, last[6])];
  }
  const lnS = Math.log(S);
  for (let i = 0; i + 1 < n; i++) {
    if (S >= table[i][0] && S <= table[i + 1][0]) {
      const u = (lnS - Math.log(table[i][0])) / (Math.log(table[i + 1][0]) - Math.log(table[i][0]));
      return [
        S,
        table[i][1] + u * (table[i + 1][1] - table[i][1]),
        table[i][2] + u * (table[i + 1][2] - table[i][2]),
        table[i][3] + u * (table[i + 1][3] - table[i][3]),
        table[i][4] + u * (table[i + 1][4] - table[i][4]),
        table[i][5] + u * (table[i + 1][5] - table[i][5]),
        table[i][6] + u * (table[i + 1][6] - table[i][6]),
      ];
    }
  }
  return table[n - 1];
}

export interface JournalBearingHydrodynamicSpec {
  readonly oil: IsoVgOilGrade | LubricantOilSpec;
  /** Journal diameter d in mm. */
  readonly journalDiameterMM: number;
  /** Bearing axial length l in mm. */
  readonly bearingLengthMM: number;
  /** Radial clearance c = (D_bearing - d_journal) / 2 in mm (> 0). */
  readonly radialClearanceMM: number;
  /** Steady radial load W in Newtons. */
  readonly radialLoadN: number;
  /** Shaft rotational speed N in RPM. */
  readonly shaftSpeedRPM: number;
  /** Mean oil film operating temperature in Celsius (default: 60 C). */
  readonly meanFilmTempC?: number;
  /** Composite shaft + bushing surface roughness Ra in micrometers (default: 0.8 um). */
  readonly compositeRoughnessRaUM?: number;
}

export interface JournalBearingHydrodynamicResult {
  readonly oilName: string;
  readonly lengthToDiameterRatio: number;
  readonly dynamicViscosityPaSec: number;
  /** Projected bearing unit pressure P = W / (l * d) in MPa. */
  readonly unitBearingPressureMPa: number;
  /** Dimensionless Sommerfeld bearing characteristic number S. */
  readonly sommerfeldNumber: number;
  /** Dimensionless minimum film thickness ratio h0/c and eccentricity ratio epsilon = 1 - h0/c. */
  readonly filmThicknessRatioH0OverC: number;
  readonly eccentricityRatio: number;
  /** Minimum oil film thickness h0 in micrometers (um). */
  readonly minFilmThicknessUM: number;
  /** Tallian specific film parameter Lambda = h0 / (1.25 * Ra). */
  readonly tallianFilmParameterLambda: number;
  readonly lubricationRegime: 'full-hydrodynamic' | 'mixed-lubrication' | 'boundary-risk';
  /** Coefficient of friction f, frictional torque (N*m), and friction power loss (W). */
  readonly frictionCoeff: number;
  readonly frictionTorqueNm: number;
  readonly frictionPowerLossW: number;
  /** Total oil supply flow Q and axial side-leakage flow Qs in L/min. */
  readonly totalOilFlowLpm: number;
  readonly sideLeakageFlowLpm: number;
  /** Predicted oil temperature rise deltaT across the bearing in Celsius. */
  readonly oilTemperatureRiseC: number;
  /** Peak hydrodynamic oil film pressure p_max in MPa and attitude angle phi in degrees. */
  readonly peakFilmPressureMPa: number;
  readonly attitudeAngleDeg: number;
}

/**
 * Evaluates a full 360-degree hydrodynamic journal bearing via the Sommerfeld number,
 * ASTM D341 Walther viscosity law, and Raimondi-Boyd charts (Shigley Ch. 12).
 */
export function analyzeJournalBearingHydrodynamic(
  spec: JournalBearingHydrodynamicSpec,
): JournalBearingHydrodynamicResult {
  assertAllFiniteFields(spec, 'analyzeJournalBearingHydrodynamic');
  const oil =
    typeof spec.oil === 'string'
      ? assertOwnKey(ISO_VG_LUBRICANT_OILS, spec.oil, 'oil')
      : spec.oil;
  const d = spec.journalDiameterMM;
  const l = spec.bearingLengthMM;
  const c = spec.radialClearanceMM;
  const W = spec.radialLoadN;
  const N = spec.shaftSpeedRPM;
  const tf = spec.meanFilmTempC ?? 60;
  const raUM = spec.compositeRoughnessRaUM ?? 0.8;

  if (!(d > 0) || !(l > 0) || !(c > 0 && c < d * 0.1) || !(W > 0) || !(N > 0) || !(raUM > 0)) {
    throw new Error('JournalBearingHydrodynamicSpec requires positive dimensions, load, speed, and roughness (with c < 0.1*d).');
  }

  const r = 0.5 * d;
  const ld = l / d;
  const mu = evaluateOilDynamicViscosityPaSec(oil, tf);
  const pMPa = W / (l * d);
  const pPa = pMPa * 1e6;
  const Ns = N / 60;
  const S = Math.pow(r / c, 2) * ((mu * Ns) / pPa);

  // Interpolate across Raimondi-Boyd l/d = 0.25, 0.5, 1.0 tables
  const row100 = interpTableLogS(RB_LD_1_0, S);
  const row050 = interpTableLogS(RB_LD_0_5, S);
  const row025 = interpTableLogS(RB_LD_0_25, S);

  const blend = (idx: number): number => {
    const clampedLd = Math.max(0.25, Math.min(1.0, ld));
    if (clampedLd >= 0.5) {
      const u = (clampedLd - 0.5) / 0.5;
      return row050[idx] + u * (row100[idx] - row050[idx]);
    }
    const u = (clampedLd - 0.25) / 0.25;
    return row025[idx] + u * (row050[idx] - row025[idx]);
  };

  const h0OverC = blend(1);
  const rcF = blend(2);
  const qVar = blend(3);
  const qsRatio = blend(4);
  const pOverPmax = blend(5);
  const phiDeg = blend(6);

  const ecc = 1 - h0OverC;
  const minFilmThicknessUM = h0OverC * c * 1000;
  const rqUM = 1.25 * raUM;
  const lambda = minFilmThicknessUM / rqUM;
  const lubricationRegime: JournalBearingHydrodynamicResult['lubricationRegime'] =
    lambda >= 3.0 ? 'full-hydrodynamic' : lambda >= 1.5 ? 'mixed-lubrication' : 'boundary-risk';

  const frictionCoeff = rcF * (c / r);
  const frictionTorqueNm = frictionCoeff * W * (r / 1000);
  const omega = (2 * Math.PI * N) / 60;
  const frictionPowerLossW = frictionTorqueNm * omega;

  // Volumetric oil flow: Q (mm^3/s) = qVar * r * c * Ns * l
  const qMM3PerSec = qVar * r * c * Ns * l;
  const qM3PerSec = qMM3PerSec * 1e-9;
  const totalOilFlowLpm = (qMM3PerSec * 60) / 1e6;
  const sideLeakageFlowLpm = totalOilFlowLpm * qsRatio;

  const rho = Math.max(650, oil.densityKgPerM3 - 0.65 * (tf - 15));
  const oilTemperatureRiseC = frictionPowerLossW / (rho * oil.specificHeatJPerKgK * qM3PerSec * Math.max(0.2, 1 - 0.5 * qsRatio));
  const peakFilmPressureMPa = pMPa / Math.max(0.02, pOverPmax);

  return {
    oilName: oil.name,
    lengthToDiameterRatio: ld,
    dynamicViscosityPaSec: mu,
    unitBearingPressureMPa: pMPa,
    sommerfeldNumber: S,
    filmThicknessRatioH0OverC: h0OverC,
    eccentricityRatio: ecc,
    minFilmThicknessUM,
    tallianFilmParameterLambda: lambda,
    lubricationRegime,
    frictionCoeff,
    frictionTorqueNm,
    frictionPowerLossW,
    totalOilFlowLpm,
    sideLeakageFlowLpm,
    oilTemperatureRiseC,
    peakFilmPressureMPa,
    attitudeAngleDeg: phiDeg,
  };
}
