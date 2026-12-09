/**
 * Wave 31 Item 4 (#2442): Raimondi-Boyd Finite-Length Hydrodynamic Journal Bearing Solver.
 *
 * Implements Raimondi & Boyd (1958) / Shigley Ch. 12 Table 12-1 finite-length 360-deg journal bearing:
 *   - Bearing characteristic (Sommerfeld) number S = (r/c)^2 * (mu * N / P)
 *   - 2D interpolation across L/D in [0.25, 0.5, 1.0, inf] and exact Sommerfeld inversion for eccentricity eps
 *   - Minimum film thickness h_0, attitude angle phi, friction variable f*(r/c), torque & power loss
 *   - Total oil flow Q, side-leakage fraction Q_s/Q, peak film pressure p_max & temperature rise deltaT
 *   - Composite roughness film parameter Lambda = h_0 / R_q
 */

export interface JournalBearingInput {
  /** Journal diameter d (mm). */
  readonly journalDiameterMM: number;
  /** Axial bearing length l (mm). */
  readonly bearingLengthMM: number;
  /** Radial clearance c = R_bearing - R_journal (mm). */
  readonly radialClearanceMM: number;
  /** Radial load W (N). */
  readonly radialLoadN: number;
  /** Journal rotational speed (rpm). */
  readonly speedRpm: number;
  /** Lubricant dynamic viscosity mu at mean film temperature (Pa·s). */
  readonly viscosityPaS: number;
  /** Oil density rho (kg/m^3, default 860). */
  readonly oilDensityKgM3?: number;
  /** Oil specific heat c_p (J/(kg·K), default 2000). */
  readonly oilSpecificHeatJPerKgK?: number;
  /** Oil supply inlet temperature (C, default 40). */
  readonly inletTempC?: number;
  /** Optional composite RMS surface roughness R_q (um) for film-thickness Lambda check. */
  readonly compositeRoughnessUm?: number;
}

export interface JournalBearingResult {
  readonly lengthToDiameterRatio: number;
  readonly projectedPressureMPa: number;
  readonly sommerfeldNumber: number;
  readonly eccentricityRatio: number;
  readonly minFilmThicknessUm: number;
  readonly attitudeAngleDeg: number;
  readonly frictionVariable: number;
  readonly frictionCoefficient: number;
  readonly frictionTorqueNm: number;
  readonly powerLossW: number;
  readonly totalOilFlowLPerMin: number;
  readonly sideLeakageRatio: number;
  readonly sideLeakageFlowLPerMin: number;
  readonly maxFilmPressureMPa: number;
  readonly oilTempRiseC: number;
  readonly meanFilmTempC: number;
  readonly filmThicknessLambda: number | null;
  readonly hydrodynamicRegime: boolean;
}

interface RbPoint {
  readonly eps: number;
  readonly S: number;
  readonly fRC: number;
  readonly qVar: number;
  readonly qsOverQ: number;
  readonly pOverPmax: number;
  readonly phiDeg: number;
}

interface RbSeries {
  /** Inverse aspect ratio D/L (0 for L/D = infinity, 1 for L/D = 1, 2 for L/D = 0.5, 4 for L/D = 0.25). */
  readonly dOverL: number;
  readonly rows: readonly RbPoint[];
}

// Exact Raimondi & Boyd (1958) / Shigley Table 12-1 (full 360-deg journal bearing)
const RB_TABLE: readonly RbSeries[] = [
  {
    dOverL: 0, // L/D = infinity
    rows: [
      { eps: 0.1, S: 0.240, fRC: 4.80, qVar: 3.03, qsOverQ: 0.0, pOverPmax: 0.826, phiDeg: 79.5 },
      { eps: 0.2, S: 0.123, fRC: 2.57, qVar: 2.83, qsOverQ: 0.0, pOverPmax: 0.814, phiDeg: 74.02 },
      { eps: 0.4, S: 0.0626, fRC: 1.52, qVar: 2.26, qsOverQ: 0.0, pOverPmax: 0.764, phiDeg: 63.10 },
      { eps: 0.6, S: 0.0389, fRC: 1.20, qVar: 1.56, qsOverQ: 0.0, pOverPmax: 0.667, phiDeg: 50.58 },
      { eps: 0.8, S: 0.0210, fRC: 0.961, qVar: 0.760, qsOverQ: 0.0, pOverPmax: 0.495, phiDeg: 36.24 },
      { eps: 0.9, S: 0.0115, fRC: 0.756, qVar: 0.411, qsOverQ: 0.0, pOverPmax: 0.358, phiDeg: 26.45 },
      { eps: 0.97, S: 0.0040, fRC: 0.50, qVar: 0.15, qsOverQ: 0.0, pOverPmax: 0.21, phiDeg: 15.5 },
    ],
  },
  {
    dOverL: 1, // L/D = 1
    rows: [
      { eps: 0.1, S: 1.33, fRC: 26.4, qVar: 3.37, qsOverQ: 0.150, pOverPmax: 0.540, phiDeg: 79.5 },
      { eps: 0.2, S: 0.631, fRC: 12.8, qVar: 3.59, qsOverQ: 0.280, pOverPmax: 0.529, phiDeg: 74.02 },
      { eps: 0.4, S: 0.264, fRC: 5.79, qVar: 3.99, qsOverQ: 0.497, pOverPmax: 0.484, phiDeg: 63.10 },
      { eps: 0.6, S: 0.121, fRC: 3.22, qVar: 4.33, qsOverQ: 0.680, pOverPmax: 0.415, phiDeg: 50.58 },
      { eps: 0.8, S: 0.0446, fRC: 1.70, qVar: 4.62, qsOverQ: 0.842, pOverPmax: 0.313, phiDeg: 36.24 },
      { eps: 0.9, S: 0.0188, fRC: 1.05, qVar: 4.74, qsOverQ: 0.919, pOverPmax: 0.247, phiDeg: 26.45 },
      { eps: 0.97, S: 0.00474, fRC: 0.514, qVar: 4.82, qsOverQ: 0.973, pOverPmax: 0.152, phiDeg: 15.47 },
    ],
  },
  {
    dOverL: 2, // L/D = 0.5
    rows: [
      { eps: 0.1, S: 4.31, fRC: 85.6, qVar: 3.43, qsOverQ: 0.173, pOverPmax: 0.523, phiDeg: 81.62 },
      { eps: 0.2, S: 2.03, fRC: 40.9, qVar: 3.72, qsOverQ: 0.318, pOverPmax: 0.506, phiDeg: 74.94 },
      { eps: 0.4, S: 0.779, fRC: 17.0, qVar: 4.29, qsOverQ: 0.552, pOverPmax: 0.441, phiDeg: 61.45 },
      { eps: 0.6, S: 0.319, fRC: 8.10, qVar: 4.85, qsOverQ: 0.730, pOverPmax: 0.315, phiDeg: 48.14 },
      { eps: 0.8, S: 0.0923, fRC: 3.26, qVar: 5.41, qsOverQ: 0.874, pOverPmax: 0.252, phiDeg: 33.31 },
      { eps: 0.9, S: 0.0313, fRC: 1.60, qVar: 5.69, qsOverQ: 0.939, pOverPmax: 0.185, phiDeg: 23.66 },
      { eps: 0.97, S: 0.00609, fRC: 0.610, qVar: 5.88, qsOverQ: 0.980, pOverPmax: 0.108, phiDeg: 13.75 },
    ],
  },
  {
    dOverL: 4, // L/D = 0.25
    rows: [
      { eps: 0.1, S: 16.2, fRC: 322, qVar: 3.45, qsOverQ: 0.180, pOverPmax: 0.515, phiDeg: 82.31 },
      { eps: 0.2, S: 7.57, fRC: 153, qVar: 3.76, qsOverQ: 0.330, pOverPmax: 0.489, phiDeg: 75.18 },
      { eps: 0.4, S: 2.83, fRC: 61.1, qVar: 4.37, qsOverQ: 0.567, pOverPmax: 0.415, phiDeg: 60.86 },
      { eps: 0.6, S: 1.07, fRC: 26.7, qVar: 4.99, qsOverQ: 0.746, pOverPmax: 0.310, phiDeg: 46.72 },
      { eps: 0.8, S: 0.261, fRC: 8.80, qVar: 5.60, qsOverQ: 0.884, pOverPmax: 0.207, phiDeg: 31.04 },
      { eps: 0.9, S: 0.0736, fRC: 3.50, qVar: 5.91, qsOverQ: 0.945, pOverPmax: 0.143, phiDeg: 21.85 },
      { eps: 0.97, S: 0.0101, fRC: 0.922, qVar: 6.12, qsOverQ: 0.984, pOverPmax: 0.080, phiDeg: 12.22 },
    ],
  },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function logLerp(a: number, b: number, t: number): number {
  return Math.exp(lerp(Math.log(a), Math.log(b), t));
}

function interpolateSeriesAtRatio(dOverL: number): readonly RbPoint[] {
  const clamped = Math.max(0, Math.min(4, dOverL));
  let lo = RB_TABLE[0]!;
  let hi = RB_TABLE[RB_TABLE.length - 1]!;
  for (let i = 0; i < RB_TABLE.length - 1; i++) {
    const s0 = RB_TABLE[i]!;
    const s1 = RB_TABLE[i + 1]!;
    if (clamped >= s0.dOverL && clamped <= s1.dOverL) {
      lo = s0;
      hi = s1;
      break;
    }
  }
  const t = hi.dOverL === lo.dOverL ? 0 : (clamped - lo.dOverL) / (hi.dOverL - lo.dOverL);
  return lo.rows.map((r0, idx) => {
    const r1 = hi.rows[idx]!;
    return {
      eps: r0.eps,
      S: logLerp(r0.S, r1.S, t),
      fRC: logLerp(r0.fRC, r1.fRC, t),
      qVar: lerp(r0.qVar, r1.qVar, t),
      qsOverQ: lerp(r0.qsOverQ, r1.qsOverQ, t),
      pOverPmax: lerp(r0.pOverPmax, r1.pOverPmax, t),
      phiDeg: lerp(r0.phiDeg, r1.phiDeg, t),
    };
  });
}

function lookupAtSommerfeld(rows: readonly RbPoint[], S: number): RbPoint {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;

  // Lightly loaded (large S > S(eps=0.1)): Petroff asymptote f*(r/c) = 2*pi^2 * S
  if (S >= first.S) {
    const scale = first.S / S;
    const eps = Math.max(0.001, first.eps * scale);
    return {
      eps,
      S,
      fRC: 2 * Math.PI * Math.PI * S,
      qVar: lerp(Math.PI, first.qVar, eps / first.eps),
      qsOverQ: first.qsOverQ * (eps / first.eps),
      pOverPmax: first.pOverPmax,
      phiDeg: lerp(90, first.phiDeg, eps / first.eps),
    };
  }
  // Heavily loaded (small S < S(eps=0.97)): clamp smoothly toward eps -> 0.99
  if (S <= last.S) {
    const eps = Math.min(0.99, 1 - (1 - last.eps) * Math.sqrt(S / last.S));
    return {
      eps,
      S,
      fRC: last.fRC * Math.pow(S / last.S, 0.35),
      qVar: last.qVar,
      qsOverQ: Math.min(0.995, last.qsOverQ),
      pOverPmax: Math.max(0.04, last.pOverPmax * Math.pow(S / last.S, 0.3)),
      phiDeg: last.phiDeg * Math.pow(S / last.S, 0.35),
    };
  }

  for (let i = 0; i < rows.length - 1; i++) {
    const r0 = rows[i]!;
    const r1 = rows[i + 1]!;
    if (S <= r0.S && S >= r1.S) {
      const t = (Math.log(r0.S) - Math.log(S)) / (Math.log(r0.S) - Math.log(r1.S));
      return {
        eps: lerp(r0.eps, r1.eps, t),
        S,
        fRC: logLerp(r0.fRC, r1.fRC, t),
        qVar: lerp(r0.qVar, r1.qVar, t),
        qsOverQ: lerp(r0.qsOverQ, r1.qsOverQ, t),
        pOverPmax: lerp(r0.pOverPmax, r1.pOverPmax, t),
        phiDeg: lerp(r0.phiDeg, r1.phiDeg, t),
      };
    }
  }
  return last;
}

export function evaluateHydrodynamicJournalBearing(
  input: JournalBearingInput,
): JournalBearingResult {
  if (input.journalDiameterMM <= 0 || input.bearingLengthMM <= 0 || input.radialClearanceMM <= 0) {
    throw new Error('journalDiameterMM, bearingLengthMM, and radialClearanceMM must be positive');
  }
  if (input.radialLoadN <= 0 || input.speedRpm <= 0 || input.viscosityPaS <= 0) {
    throw new Error('radialLoadN, speedRpm, and viscosityPaS must be positive');
  }

  const rho = input.oilDensityKgM3 ?? 860;
  const cp = input.oilSpecificHeatJPerKgK ?? 2000;
  const tIn = input.inletTempC ?? 40;
  if (rho <= 0 || cp <= 0) throw new Error('oilDensityKgM3 and oilSpecificHeatJPerKgK must be positive');

  const d = input.journalDiameterMM * 1e-3;
  const r = d / 2;
  const l = input.bearingLengthMM * 1e-3;
  const c = input.radialClearanceMM * 1e-3;
  const rOverC = r / c;
  const lOverD = l / d;
  const dOverL = d / l;

  const nRevPerS = input.speedRpm / 60;
  const omega = 2 * Math.PI * nRevPerS;
  const projectedPressurePa = input.radialLoadN / (l * d);
  const sommerfeldNumber = rOverC * rOverC * ((input.viscosityPaS * nRevPerS) / projectedPressurePa);

  const series = interpolateSeriesAtRatio(dOverL);
  const pt = lookupAtSommerfeld(series, sommerfeldNumber);

  const minFilmThicknessM = c * (1 - pt.eps);
  const minFilmThicknessUm = minFilmThicknessM * 1e6;
  const frictionCoefficient = pt.fRC / rOverC;
  const frictionTorqueNm = frictionCoefficient * input.radialLoadN * r;
  const powerLossW = frictionTorqueNm * omega;

  const totalOilFlowM3PerS = pt.qVar * r * c * nRevPerS * l;
  const totalOilFlowLPerMin = totalOilFlowM3PerS * 60000;
  const sideLeakageFlowLPerMin = totalOilFlowLPerMin * pt.qsOverQ;

  const maxFilmPressureMPa = (projectedPressurePa / pt.pOverPmax) / 1e6;

  // Shigley Eq. 12-23 effective oil temperature rise accounting for half of side leakage
  const effectiveFlowM3PerS = totalOilFlowM3PerS * (1 - 0.5 * pt.qsOverQ);
  const oilTempRiseC = powerLossW / (rho * cp * effectiveFlowM3PerS);
  const meanFilmTempC = tIn + 0.5 * oilTempRiseC;

  const filmThicknessLambda =
    input.compositeRoughnessUm !== undefined && input.compositeRoughnessUm > 0
      ? minFilmThicknessUm / input.compositeRoughnessUm
      : null;
  const hydrodynamicRegime =
    filmThicknessLambda !== null ? filmThicknessLambda >= 3.0 : minFilmThicknessUm >= 5.0;

  return {
    lengthToDiameterRatio: lOverD,
    projectedPressureMPa: projectedPressurePa / 1e6,
    sommerfeldNumber,
    eccentricityRatio: pt.eps,
    minFilmThicknessUm,
    attitudeAngleDeg: pt.phiDeg,
    frictionVariable: pt.fRC,
    frictionCoefficient,
    frictionTorqueNm,
    powerLossW,
    totalOilFlowLPerMin,
    sideLeakageRatio: pt.qsOverQ,
    sideLeakageFlowLPerMin,
    maxFilmPressureMPa,
    oilTempRiseC,
    meanFilmTempC,
    filmThicknessLambda,
    hydrodynamicRegime,
  };
}
