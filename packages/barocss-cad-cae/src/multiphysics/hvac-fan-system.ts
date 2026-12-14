// Wave 16 Item 4 (#2349): ASHRAE HVAC Duct Pressure Drop (Huebscher Equivalent Diameter),
// Fan-System Operating Point Solver, and AMCA 210 Fan Affinity Laws.
//
// Benchmarks ASHRAE Fundamentals Ch. 21 Duct Design & AMCA 210 fan laws.

import { assertAllFiniteFields } from '../internal/validation.js';

export type DuctSectionSpec =
  | { readonly kind: 'round'; readonly diameterMM: number }
  | { readonly kind: 'rectangular'; readonly widthMM: number; readonly heightMM: number };

export interface DuctBranchPressureSpec {
  readonly section: DuctSectionSpec;
  /** Volumetric airflow rate in m^3/s (provide airflowM3PerSec OR airflowCfm). */
  readonly airflowM3PerSec?: number;
  readonly airflowCfm?: number;
  /** Straight duct run length in meters. */
  readonly lengthM: number;
  /** Sum of local fitting minor loss coefficients (elbows, transitions, dampers; default: 0). */
  readonly sumLocalLossK?: number;
  /** Duct inner wall absolute roughness epsilon in mm (default: 0.09 mm galvanized steel). */
  readonly roughnessMM?: number;
  /** Air density in kg/m^3 (default: 1.204 kg/m^3 at 20 C sea level). */
  readonly airDensityKgPerM3?: number;
  /** Air dynamic viscosity in Pa*s (default: 1.825e-5 Pa*s at 20 C). */
  readonly airViscosityPaSec?: number;
  /** Quiet-duct acoustic velocity threshold in m/s (default: 10 m/s main duct). */
  readonly maxQuietVelocityMPerSec?: number;
}

export interface DuctBranchPressureResult {
  readonly crossSectionAreaM2: number;
  readonly hydraulicDiameterMM: number;
  /** ASHRAE Huebscher equivalent circular diameter De in mm (equals diameter for round duct). */
  readonly huebscherEquivalentDiameterMM: number;
  readonly airflowM3PerSec: number;
  readonly airflowCfm: number;
  readonly airVelocityMPerSec: number;
  readonly reynoldsNumber: number;
  readonly darcyFrictionFactor: number;
  /** Dynamic velocity pressure Pv = 0.5 * rho * V^2 in Pa. */
  readonly velocityPressurePa: number;
  readonly frictionLossPa: number;
  readonly frictionLossPaPerM: number;
  readonly minorFittingLossPa: number;
  readonly totalPressureLossPa: number;
  /** Quadratic duct system resistance coefficient K_sys = dP_total / Q^2 in Pa*s^2/m^6. */
  readonly systemResistanceCoeffPaSec2PerM6: number;
  readonly passesQuietVelocityLimit: boolean;
}

const CFM_PER_M3_PER_SEC = 2118.880003;

/**
 * Evaluates ASHRAE HVAC duct branch pressure drop using Huebscher equivalent diameter,
 * Haaland/Colebrook Darcy friction factor, and minor fitting K-losses.
 */
export function analyzeDuctBranchPressureLoss(
  spec: DuctBranchPressureSpec,
): DuctBranchPressureResult {
  assertAllFiniteFields(spec, 'analyzeDuctBranchPressureLoss');
  const Q = spec.airflowM3PerSec !== undefined
    ? spec.airflowM3PerSec
    : spec.airflowCfm !== undefined
      ? spec.airflowCfm / CFM_PER_M3_PER_SEC
      : -1;
  if (!(Q > 0) || !(spec.lengthM >= 0)) {
    throw new Error('DuctBranchPressureSpec requires positive airflow and lengthM >= 0.');
  }

  let areaM2: number;
  let dhMM: number;
  let deMM: number;

  if (spec.section.kind === 'round') {
    const d = spec.section.diameterMM;
    if (!(d > 0)) throw new Error('Round duct requires positive diameterMM.');
    areaM2 = 0.25 * Math.PI * (d / 1000) * (d / 1000);
    dhMM = d;
    deMM = d;
  } else {
    const a = spec.section.widthMM;
    const b = spec.section.heightMM;
    if (!(a > 0) || !(b > 0)) throw new Error('Rectangular duct requires positive widthMM and heightMM.');
    areaM2 = (a / 1000) * (b / 1000);
    dhMM = (2 * a * b) / (a + b);
    // Exact ASHRAE Huebscher equivalent circular diameter for equal friction & flowrate
    deMM = (1.30 * Math.pow(a * b, 0.625)) / Math.pow(a + b, 0.25);
  }

  const rho = spec.airDensityKgPerM3 ?? 1.204;
  const mu = spec.airViscosityPaSec ?? 1.825e-5;
  const epsMM = spec.roughnessMM ?? 0.09;
  const sumK = spec.sumLocalLossK ?? 0;
  const maxQuietV = spec.maxQuietVelocityMPerSec ?? 10.0;
  if (!(rho > 0) || !(mu > 0) || epsMM < 0 || sumK < 0) {
    throw new Error('DuctBranchPressureSpec has invalid fluid density, viscosity, roughness, or K-factor.');
  }

  const V = Q / areaM2;
  const dhM = dhMM / 1000;
  const Re = (rho * V * dhM) / mu;

  let f: number;
  if (Re < 2300) {
    f = 64 / Math.max(1, Re);
  } else {
    // Haaland explicit approximation to Colebrook-White (accurate within ~1.5%)
    const relRough = epsMM / dhMM;
    const invSqrtF = -1.8 * Math.log10(Math.pow(relRough / 3.7, 1.11) + 6.9 / Re);
    f = 1 / (invSqrtF * invSqrtF);
  }

  const pv = 0.5 * rho * V * V;
  const frictionLossPa = f * (spec.lengthM / dhM) * pv;
  const frictionLossPaPerM = spec.lengthM > 1e-12 ? frictionLossPa / spec.lengthM : (f / dhM) * pv;
  const minorFittingLossPa = sumK * pv;
  const totalPressureLossPa = frictionLossPa + minorFittingLossPa;
  const kSys = totalPressureLossPa / (Q * Q);

  return {
    crossSectionAreaM2: areaM2,
    hydraulicDiameterMM: dhMM,
    huebscherEquivalentDiameterMM: deMM,
    airflowM3PerSec: Q,
    airflowCfm: Q * CFM_PER_M3_PER_SEC,
    airVelocityMPerSec: V,
    reynoldsNumber: Re,
    darcyFrictionFactor: f,
    velocityPressurePa: pv,
    frictionLossPa,
    frictionLossPaPerM,
    minorFittingLossPa,
    totalPressureLossPa,
    systemResistanceCoeffPaSec2PerM6: kSys,
    passesQuietVelocityLimit: V <= maxQuietV + 1e-9,
  };
}

// ---------------------------------------------------------------------------
// Fan-System Curve Intersection & Operating Point Solver
// ---------------------------------------------------------------------------

export interface FanCurvePoint {
  readonly flowM3PerSec: number;
  readonly staticPressurePa: number;
}

export interface FanSystemOperatingSpec {
  /** Monotone fan performance curve points sorted by increasing flowM3PerSec (at least 2 points). */
  readonly fanCurvePoints?: readonly FanCurvePoint[];
  /** Or quadratic fan curve coefficients [c0, c1, c2]: P_fan(Q) = c0 + c1*Q + c2*Q^2 (Pa). */
  readonly fanCurvePolyCoeffs?: readonly [number, number, number];
  /** Quadratic duct system resistance coefficient K_sys (Pa*s^2/m^6), P_sys(Q) = K_sys*Q^2 + P_fixed. */
  readonly systemResistanceCoeffPaSec2PerM6: number;
  /** Optional fixed static pressure offset (e.g. clean filter / damper bias) in Pa (default: 0). */
  readonly fixedStaticPressurePa?: number;
  /** Fan static/total efficiency in (0, 1] (default: 0.68). */
  readonly fanEfficiency?: number;
  /** Drive + motor electrical efficiency in (0, 1] (default: 0.90). */
  readonly motorEfficiency?: number;
}

export interface FanSystemOperatingResult {
  readonly operatingFlowM3PerSec: number;
  readonly operatingFlowCfm: number;
  readonly operatingStaticPressurePa: number;
  /** Ideal aerodynamic power Q * dP in Watts. */
  readonly airPowerW: number;
  /** Fan shaft brake power in Watts. */
  readonly shaftPowerW: number;
  /** Motor electrical input power in Watts. */
  readonly electricalInputPowerW: number;
}

/**
 * Intersects a fan static-pressure performance curve with a quadratic HVAC duct system
 * resistance curve to solve the exact steady-state operating point (Q*, P*) and fan power.
 */
export function solveFanSystemOperatingPoint(
  spec: FanSystemOperatingSpec,
): FanSystemOperatingResult {
  assertAllFiniteFields(spec, 'solveFanSystemOperatingPoint');
  const kSys = spec.systemResistanceCoeffPaSec2PerM6;
  const pFixed = spec.fixedStaticPressurePa ?? 0;
  const etaFan = spec.fanEfficiency ?? 0.68;
  const etaMotor = spec.motorEfficiency ?? 0.90;
  if (!(kSys > 0) || pFixed < 0 || !(etaFan > 0 && etaFan <= 1) || !(etaMotor > 0 && etaMotor <= 1)) {
    throw new Error('FanSystemOperatingSpec requires positive systemResistanceCoeff and valid efficiencies.');
  }

  let evalFan: (q: number) => number;
  let qLo = 0;
  let qHi: number;

  if (spec.fanCurvePoints && spec.fanCurvePoints.length >= 2) {
    const pts = [...spec.fanCurvePoints].sort((a, b) => a.flowM3PerSec - b.flowM3PerSec);
    qLo = Math.max(0, pts[0].flowM3PerSec);
    qHi = pts[pts.length - 1].flowM3PerSec;
    evalFan = (q: number) => {
      if (q <= pts[0].flowM3PerSec) return pts[0].staticPressurePa;
      if (q >= pts[pts.length - 1].flowM3PerSec) return pts[pts.length - 1].staticPressurePa;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        if (q >= a.flowM3PerSec && q <= b.flowM3PerSec) {
          const u = (q - a.flowM3PerSec) / Math.max(1e-12, b.flowM3PerSec - a.flowM3PerSec);
          return a.staticPressurePa + u * (b.staticPressurePa - a.staticPressurePa);
        }
      }
      return pts[pts.length - 1].staticPressurePa;
    };
  } else if (spec.fanCurvePolyCoeffs) {
    const [c0, c1, c2] = spec.fanCurvePolyCoeffs;
    evalFan = (q: number) => c0 + c1 * q + c2 * q * q;
    // Find upper bracket where fan curve drops below system curve
    qHi = 1.0;
    while (evalFan(qHi) - (kSys * qHi * qHi + pFixed) > 0 && qHi < 1e6) {
      qHi *= 2;
    }
  } else {
    throw new Error('FanSystemOperatingSpec requires either fanCurvePoints or fanCurvePolyCoeffs.');
  }

  const residual = (q: number) => evalFan(q) - (kSys * q * q + pFixed);
  const rLo = residual(qLo);
  const rHi = residual(qHi);
  if (rLo < 0) {
    throw new Error('Fan shutoff static pressure is lower than fixedStaticPressurePa: zero-flow stall.');
  }
  if (rHi > 0) {
    throw new Error('System resistance is too low: operating point exceeds provided fan curve maximum flow.');
  }

  let lo = qLo;
  let hi = qHi;
  for (let iter = 0; iter < 80; iter++) {
    const mid = 0.5 * (lo + hi);
    if (residual(mid) >= 0) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-12 * Math.max(1, hi)) break;
  }

  const qStar = 0.5 * (lo + hi);
  const pStar = kSys * qStar * qStar + pFixed;
  const airPowerW = qStar * pStar;
  const shaftPowerW = airPowerW / etaFan;
  const electricalInputPowerW = shaftPowerW / etaMotor;

  return {
    operatingFlowM3PerSec: qStar,
    operatingFlowCfm: qStar * CFM_PER_M3_PER_SEC,
    operatingStaticPressurePa: pStar,
    airPowerW,
    shaftPowerW,
    electricalInputPowerW,
  };
}

// ---------------------------------------------------------------------------
// AMCA 210 Fan Affinity Laws Scaling
// ---------------------------------------------------------------------------

export interface FanAffinitySpec {
  readonly baseFlowM3PerSec: number;
  readonly baseStaticPressurePa: number;
  readonly baseShaftPowerW: number;
  readonly baseSpeedRPM: number;
  readonly baseImpellerDiameterMM: number;
  readonly baseAirDensityKgPerM3?: number;
  readonly newSpeedRPM?: number;
  readonly newImpellerDiameterMM?: number;
  readonly newAirDensityKgPerM3?: number;
}

export interface FanAffinityResult {
  readonly speedRatio: number;
  readonly diameterRatio: number;
  readonly densityRatio: number;
  readonly scaledFlowM3PerSec: number;
  readonly scaledStaticPressurePa: number;
  readonly scaledShaftPowerW: number;
}

/**
 * Scales fan volumetric flow (N*D^3), static pressure (N^2*D^2*rho), and shaft brake power
 * (N^3*D^5*rho) via exact AMCA 210 / ASHRAE Fan Affinity Laws.
 */
export function applyFanAffinityLaws(spec: FanAffinitySpec): FanAffinityResult {
  assertAllFiniteFields(spec, 'applyFanAffinityLaws');
  const n1 = spec.baseSpeedRPM;
  const d1 = spec.baseImpellerDiameterMM;
  const rho1 = spec.baseAirDensityKgPerM3 ?? 1.204;
  const n2 = spec.newSpeedRPM ?? n1;
  const d2 = spec.newImpellerDiameterMM ?? d1;
  const rho2 = spec.newAirDensityKgPerM3 ?? rho1;
  if (!(n1 > 0) || !(n2 > 0) || !(d1 > 0) || !(d2 > 0) || !(rho1 > 0) || !(rho2 > 0)) {
    throw new Error('FanAffinitySpec requires strictly positive speeds, diameters, and air densities.');
  }

  const rN = n2 / n1;
  const rD = d2 / d1;
  const rRho = rho2 / rho1;

  return {
    speedRatio: rN,
    diameterRatio: rD,
    densityRatio: rRho,
    scaledFlowM3PerSec: spec.baseFlowM3PerSec * rN * Math.pow(rD, 3),
    scaledStaticPressurePa: spec.baseStaticPressurePa * rN * rN * rD * rD * rRho,
    scaledShaftPowerW: spec.baseShaftPowerW * Math.pow(rN, 3) * Math.pow(rD, 5) * rRho,
  };
}
