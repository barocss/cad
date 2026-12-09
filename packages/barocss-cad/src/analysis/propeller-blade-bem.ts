/**
 * Wave 31 Item 1 (#2442): Blade Element Momentum (BEM) Propeller & Wind-Turbine Rotor Solver.
 *
 * Implements Glauert (1935) / Hansen / Burton radial-station BEM aerodynamics:
 *   - Supports both 'wind-turbine' (energy extraction) and 'propeller' (thrust generation) modes
 *   - Prandtl combined tip & hub loss correction F = F_tip * F_hub
 *   - Axial (a) and tangential (a') induction iteration with Buhl high-induction thrust regularization
 *   - Integrated thrust T, torque Q, power P, power coefficient C_P vs Betz limit (16/27),
 *     thrust coefficient C_T, advance ratio J & propulsive efficiency eta_p
 */

export type BemRotorMode = 'wind-turbine' | 'propeller';

export interface BemBladeStationInput {
  /** Non-dimensional radial position r / R (strictly inside (hubRadius/R, 1)). */
  readonly radiusFraction: number;
  /** Local blade chord length c (m). */
  readonly chordM: number;
  /** Local blade pitch / twist angle theta from plane of rotation (deg). */
  readonly twistDeg: number;
  /** Zero-alpha lift coefficient C_l0 (default 0.25). */
  readonly cl0?: number;
  /** Lift-curve slope dC_l/dalpha (1/rad, default 2*pi * 0.9 = 5.655). */
  readonly clAlphaPerRad?: number;
  /** Maximum pre-stall lift coefficient (default 1.35). */
  readonly maxCl?: number;
  /** Zero-lift profile drag coefficient C_d0 (default 0.012). */
  readonly cd0?: number;
  /** Quadratic induced/profile drag factor k in C_d = C_d0 + k * C_l^2 (default 0.015). */
  readonly cd2?: number;
}

export interface BemRotorInput {
  readonly mode: BemRotorMode;
  /** Number of blades B (>= 1). */
  readonly bladeCount: number;
  /** Rotor tip radius R (m). */
  readonly rotorRadiusM: number;
  /** Rotor hub / root radius R_hub (m, < R). */
  readonly hubRadiusM: number;
  /** Freestream axial wind / flight velocity V_inf (m/s, > 0). */
  readonly freestreamVelocityMPerS: number;
  /** Rotor rotational speed (rpm, > 0). */
  readonly rotationalSpeedRpm: number;
  /** Fluid density rho (kg/m^3, default 1.225 air). */
  readonly fluidDensityKgM3?: number;
  /** Ordered radial blade stations along the span (>= 2 stations). */
  readonly stations: readonly BemBladeStationInput[];
}

export interface BemStationResult {
  readonly radiusM: number;
  readonly radiusFraction: number;
  readonly inflowAngleDeg: number;
  readonly angleOfAttackDeg: number;
  readonly cl: number;
  readonly cd: number;
  readonly axialInduction: number;
  readonly tangentialInduction: number;
  readonly prandtlLossFactor: number;
  readonly relativeVelocityMPerS: number;
  readonly dThrustPerM_NPerM: number;
  readonly dTorquePerM_NmPerM: number;
}

export interface BemRotorResult {
  readonly mode: BemRotorMode;
  readonly sweptAreaM2: number;
  readonly tipSpeedMPerS: number;
  readonly tipSpeedRatio: number;
  readonly advanceRatioJ: number;
  readonly totalThrustN: number;
  readonly totalTorqueNm: number;
  readonly shaftPowerW: number;
  readonly thrustCoefficientCt: number;
  readonly powerCoefficientCp: number;
  readonly betzEfficiencyRatio: number;
  readonly propulsiveEfficiency: number | null;
  readonly stations: readonly BemStationResult[];
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const BETZ_LIMIT = 16 / 27;

function evalAirfoilPolar(
  alphaRad: number,
  st: BemBladeStationInput,
): { readonly cl: number; readonly cd: number } {
  const cl0 = st.cl0 ?? 0.25;
  const clAlpha = st.clAlphaPerRad ?? 5.655;
  const maxCl = st.maxCl ?? 1.35;
  const cd0 = st.cd0 ?? 0.012;
  const cd2 = st.cd2 ?? 0.015;

  const rawCl = cl0 + clAlpha * alphaRad;
  // Smooth stall clamp outside [-maxCl, maxCl]
  let cl: number;
  let stallDrag = 0;
  if (Math.abs(rawCl) <= maxCl) {
    cl = rawCl;
  } else {
    const excess = Math.abs(rawCl) - maxCl;
    cl = Math.sign(rawCl) * maxCl * Math.exp(-0.25 * excess);
    stallDrag = 0.4 * excess * excess;
  }
  const cd = cd0 + cd2 * cl * cl + stallDrag;
  return { cl, cd };
}

function prandtlLoss(B: number, r: number, R: number, rHub: number, sinPhi: number): number {
  const s = Math.max(Math.abs(sinPhi), 1e-4);
  const fTip = (B * (R - r)) / (2 * r * s);
  const fHub = (B * (r - rHub)) / (2 * r * s);
  const tip = (2 / Math.PI) * Math.acos(Math.min(1, Math.exp(-Math.max(0, fTip))));
  const hub = (2 / Math.PI) * Math.acos(Math.min(1, Math.exp(-Math.max(0, fHub))));
  return Math.max(0.05, tip * hub);
}

export function evaluateBemRotor(input: BemRotorInput): BemRotorResult {
  if (input.bladeCount < 1) throw new Error('bladeCount must be >= 1');
  if (input.rotorRadiusM <= 0 || input.hubRadiusM < 0 || input.hubRadiusM >= input.rotorRadiusM) {
    throw new Error('rotorRadiusM must be > hubRadiusM >= 0');
  }
  if (input.freestreamVelocityMPerS <= 0 || input.rotationalSpeedRpm <= 0) {
    throw new Error('freestreamVelocityMPerS and rotationalSpeedRpm must be positive');
  }
  if (input.stations.length < 2) {
    throw new Error('stations must contain at least 2 radial blade elements');
  }
  const rho = input.fluidDensityKgM3 ?? 1.225;
  if (rho <= 0) throw new Error('fluidDensityKgM3 must be positive');

  const B = input.bladeCount;
  const R = input.rotorRadiusM;
  const rHub = input.hubRadiusM;
  const vInf = input.freestreamVelocityMPerS;
  const omega = (2 * Math.PI * input.rotationalSpeedRpm) / 60;
  const nRevPerS = input.rotationalSpeedRpm / 60;

  const sorted = [...input.stations].sort((a, b) => a.radiusFraction - b.radiusFraction);
  const stationResults: BemStationResult[] = [];

  for (const st of sorted) {
    const r = st.radiusFraction * R;
    if (r <= rHub || r >= R) {
      throw new Error(
        `station radiusFraction ${st.radiusFraction} must lie strictly between hub (${rHub / R}) and 1`,
      );
    }
    if (st.chordM <= 0) throw new Error('station chordM must be positive');

    const sigma = (B * st.chordM) / (2 * Math.PI * r);
    const thetaRad = st.twistDeg * DEG2RAD;
    const isTurbine = input.mode === 'wind-turbine';

    let a = isTurbine ? 0.2 : 0.05;
    let aPrime = 0.01;
    let phi = 0.2;
    let alpha = 0;
    let cl = 0;
    let cd = 0;
    let F = 1;

    for (let iter = 0; iter < 80; iter++) {
      const vAx = isTurbine ? vInf * (1 - a) : vInf * (1 + a);
      const vTan = isTurbine ? omega * r * (1 + aPrime) : omega * r * (1 - aPrime);
      phi = Math.atan2(Math.max(vAx, 1e-4), Math.max(vTan, 1e-4));
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);

      F = prandtlLoss(B, r, R, rHub, sinPhi);
      alpha = isTurbine ? phi - thetaRad : thetaRad - phi;
      const polar = evalAirfoilPolar(alpha, st);
      cl = polar.cl;
      cd = polar.cd;

      let aNew: number;
      let aPrimeNew: number;
      if (isTurbine) {
        const cn = cl * cosPhi + cd * sinPhi;
        const ct = cl * sinPhi - cd * cosPhi;
        const k = (4 * F * sinPhi * sinPhi) / Math.max(sigma * cn, 1e-6);
        aNew = cn > 0 ? 1 / (k + 1) : 0;
        // Glauert high-induction regularization for heavily loaded rotors
        if (aNew > 0.4) {
          const ctLocal = (sigma * (1 - a) * (1 - a) * cn) / Math.max(sinPhi * sinPhi, 1e-5);
          const ac = 0.2;
          const K = 4 * F * (1 - ac) * (1 - ac);
          aNew = Math.min(0.85, 0.5 * (2 + K * (1 - 2 * ac) - Math.sqrt(Math.max(0, Math.pow(K * (1 - 2 * ac) + 2, 2) + 4 * (K * ac * ac - 1) + 4 * ctLocal))));
          if (!Number.isFinite(aNew)) aNew = 0.5;
        }
        aNew = Math.max(-0.2, Math.min(0.85, aNew));
        const kp = (4 * F * sinPhi * cosPhi) / Math.max(Math.abs(sigma * ct), 1e-6);
        aPrimeNew = ct > 0 ? 1 / Math.max(kp - 1, 0.5) : 0;
        aPrimeNew = Math.max(-0.2, Math.min(0.5, aPrimeNew));
      } else {
        const ctP = cl * cosPhi - cd * sinPhi;
        const cqP = cl * sinPhi + cd * cosPhi;
        const denA = 4 * F * sinPhi * sinPhi - sigma * ctP;
        aNew = denA > 1e-4 ? (sigma * ctP) / denA : 0.5;
        aNew = Math.max(-0.3, Math.min(2.0, aNew));
        const denAp = 4 * F * sinPhi * cosPhi + sigma * cqP;
        aPrimeNew = denAp > 1e-4 ? (sigma * cqP) / denAp : 0.0;
        aPrimeNew = Math.max(-0.2, Math.min(0.5, aPrimeNew));
      }

      const nextA = 0.65 * a + 0.35 * aNew;
      const nextAp = 0.65 * aPrime + 0.35 * aPrimeNew;
      if (Math.abs(nextA - a) < 1e-6 && Math.abs(nextAp - aPrime) < 1e-6) {
        a = nextA;
        aPrime = nextAp;
        break;
      }
      a = nextA;
      aPrime = nextAp;
    }

    const vAx = isTurbine ? vInf * (1 - a) : vInf * (1 + a);
    const vTan = isTurbine ? omega * r * (1 + aPrime) : omega * r * (1 - aPrime);
    const wRel = Math.hypot(vAx, vTan);
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    const cnForce = isTurbine ? cl * cosPhi + cd * sinPhi : cl * cosPhi - cd * sinPhi;
    const ctForce = isTurbine ? cl * sinPhi - cd * cosPhi : cl * sinPhi + cd * cosPhi;
    const qDyn = 0.5 * rho * wRel * wRel;
    const dThrustPerM = qDyn * B * st.chordM * cnForce;
    const dTorquePerM = qDyn * B * st.chordM * ctForce * r;

    stationResults.push({
      radiusM: r,
      radiusFraction: st.radiusFraction,
      inflowAngleDeg: phi * RAD2DEG,
      angleOfAttackDeg: alpha * RAD2DEG,
      cl,
      cd,
      axialInduction: a,
      tangentialInduction: aPrime,
      prandtlLossFactor: F,
      relativeVelocityMPerS: wRel,
      dThrustPerM_NPerM: dThrustPerM,
      dTorquePerM_NmPerM: dTorquePerM,
    });
  }

  // Trapezoidal spanwise integration across radial stations
  let totalThrustN = 0;
  let totalTorqueNm = 0;
  for (let i = 0; i < stationResults.length - 1; i++) {
    const s0 = stationResults[i]!;
    const s1 = stationResults[i + 1]!;
    const dr = s1.radiusM - s0.radiusM;
    totalThrustN += 0.5 * (s0.dThrustPerM_NPerM + s1.dThrustPerM_NPerM) * dr;
    totalTorqueNm += 0.5 * (s0.dTorquePerM_NmPerM + s1.dTorquePerM_NmPerM) * dr;
  }

  const sweptAreaM2 = Math.PI * R * R;
  const tipSpeedMPerS = omega * R;
  const tipSpeedRatio = tipSpeedMPerS / vInf;
  const advanceRatioJ = vInf / (nRevPerS * 2 * R);
  const shaftPowerW = omega * totalTorqueNm;
  const availableWindPowerW = 0.5 * rho * sweptAreaM2 * Math.pow(vInf, 3);
  const thrustCoefficientCt = totalThrustN / (0.5 * rho * sweptAreaM2 * vInf * vInf);
  const powerCoefficientCp = shaftPowerW / availableWindPowerW;
  const betzEfficiencyRatio =
    input.mode === 'wind-turbine' ? powerCoefficientCp / BETZ_LIMIT : 0;
  const propulsiveEfficiency =
    input.mode === 'propeller' && shaftPowerW > 0
      ? (totalThrustN * vInf) / shaftPowerW
      : null;

  return {
    mode: input.mode,
    sweptAreaM2,
    tipSpeedMPerS,
    tipSpeedRatio,
    advanceRatioJ,
    totalThrustN,
    totalTorqueNm,
    shaftPowerW,
    thrustCoefficientCt,
    powerCoefficientCp,
    betzEfficiencyRatio,
    propulsiveEfficiency,
    stations: stationResults,
  };
}
