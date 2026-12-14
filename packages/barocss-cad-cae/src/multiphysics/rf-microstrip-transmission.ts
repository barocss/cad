import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * Wave 36 Item 2 (#2475): PCB RF Microstrip & Stripline Controlled-Impedance Solver.
 *
 * Implements Hammerstad & Jensen (1980), Wheeler / Wadell, and Pozar Microwave Engineering:
 *   - Microstrip effective permittivity eps_eff & characteristic impedance Z_0 with copper thickness correction
 *   - Symmetric stripline characteristic impedance Z_0 between dual ground planes
 *   - Phase velocity v_p, propagation delay (ps/mm), guided wavelength lambda_g
 *   - Skin depth delta_s, conductor attenuation alpha_c, dielectric attenuation alpha_d & total loss (dB/m)
 */

const C0 = 299792458; // m/s
const MU0 = 4 * Math.PI * 1e-7; // H/m
const COPPER_SIGMA = 5.8e7; // S/m

export interface MicrostripLineInput {
  /** Signal trace width W (mm, > 0). */
  readonly traceWidthMM: number;
  /** Dielectric height above reference ground plane h (mm, > 0). */
  readonly substrateHeightMM: number;
  /** Copper foil thickness t (mm, default 0.035 mm = 1 oz Cu). */
  readonly copperThicknessMM?: number;
  /** Substrate relative permittivity eps_r (>= 1, e.g. 4.3 FR4, 3.48 Rogers 4350B). */
  readonly relativePermittivity: number;
  /** Substrate dielectric loss tangent tan(delta) (default 0.02 FR4). */
  readonly lossTangent?: number;
  /** Operating signal frequency f (GHz, > 0). */
  readonly frequencyGHz: number;
  /** Trace conductor conductivity sigma (S/m, default 5.8e7 copper). */
  readonly conductivitySPerM?: number;
}

export interface StriplineInput {
  /** Signal trace width W (mm, > 0). */
  readonly traceWidthMM: number;
  /** Total dielectric thickness between upper and lower ground planes b (mm, > copperThicknessMM). */
  readonly planeSeparationMM: number;
  /** Copper foil thickness t (mm, default 0.035 mm). */
  readonly copperThicknessMM?: number;
  /** Substrate relative permittivity eps_r (>= 1). */
  readonly relativePermittivity: number;
  /** Substrate dielectric loss tangent tan(delta) (default 0.02). */
  readonly lossTangent?: number;
  /** Operating signal frequency f (GHz, > 0). */
  readonly frequencyGHz: number;
  /** Trace conductor conductivity sigma (S/m, default 5.8e7 copper). */
  readonly conductivitySPerM?: number;
}

export interface TransmissionLineResult {
  readonly topology: 'microstrip' | 'stripline';
  readonly effectivePermittivity: number;
  readonly characteristicImpedanceOhm: number;
  readonly phaseVelocityMPerS: number;
  readonly propagationDelayPsPerMM: number;
  readonly guidedWavelengthMM: number;
  readonly skinDepthUm: number;
  readonly conductorLossDbPerM: number;
  readonly dielectricLossDbPerM: number;
  readonly totalLossDbPerM: number;
  readonly inductanceNhPerM: number;
  readonly capacitancePfPerM: number;
}

export function evaluateMicrostripLine(input: MicrostripLineInput): TransmissionLineResult {
  assertAllFiniteFields(input, 'evaluateMicrostripLine');
  const w = input.traceWidthMM;
  const h = input.substrateHeightMM;
  const t = input.copperThicknessMM ?? 0.035;
  const er = input.relativePermittivity;
  const tanD = input.lossTangent ?? 0.02;
  const fGHz = input.frequencyGHz;
  const sigma = input.conductivitySPerM ?? COPPER_SIGMA;

  if (w <= 0 || h <= 0 || t < 0) {
    throw new Error('traceWidthMM and substrateHeightMM must be positive; copperThicknessMM >= 0');
  }
  if (er < 1 || tanD < 0 || fGHz <= 0 || sigma <= 0) {
    throw new Error('relativePermittivity >= 1, lossTangent >= 0, frequencyGHz > 0, conductivity > 0 required');
  }

  const u = w / h;
  const th = t / h;

  // Hammerstad & Jensen (1980) finite strip thickness effective width correction
  let ur = u;
  if (th > 0) {
    const cothArg = Math.sqrt(6.517 * u);
    const cothVal = 1 / Math.tanh(cothArg);
    const du1 = (th / Math.PI) * Math.log(1 + (4 * Math.E) / (th * cothVal * cothVal));
    const duR = 0.5 * du1 * (1 + 1 / Math.cosh(Math.sqrt(Math.max(0, er - 1))));
    ur = u + duR;
  }

  // Hammerstad & Jensen effective dielectric constant eps_eff
  const ur4 = Math.pow(ur, 4);
  const aU =
    1 +
    (1 / 49) * Math.log((ur4 + Math.pow(ur / 52, 2)) / (ur4 + 0.432)) +
    (1 / 18.7) * Math.log(1 + Math.pow(ur / 18.1, 3));
  const bEr = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053);
  const epsEff = 0.5 * (er + 1) + 0.5 * (er - 1) * Math.pow(1 + 10 / ur, -aU * bEr);

  // Hammerstad & Jensen characteristic impedance Z_0
  const fU = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / ur, 0.7528));
  const z0 = (60 / Math.sqrt(epsEff)) * Math.log(fU / ur + Math.sqrt(1 + Math.pow(2 / ur, 2)));

  const fHz = fGHz * 1e9;
  const vp = C0 / Math.sqrt(epsEff);
  const propagationDelayPsPerMM = 1e9 / vp;
  const guidedWavelengthMM = (vp / fHz) * 1e3;
  const lambda0M = C0 / fHz;

  const skinDepthM = 1 / Math.sqrt(Math.PI * fHz * MU0 * sigma);
  const rs = 1 / (sigma * skinDepthM);
  const conductorLossDbPerM = (8.6858896 * rs) / (z0 * w * 1e-3);
  const dielectricLossDbPerM =
    er > 1
      ? (27.2875 * er * (epsEff - 1) * tanD) / (Math.sqrt(epsEff) * (er - 1) * lambda0M)
      : 0;

  const lPerM = z0 / vp; // H/m
  const cPerM = 1 / (z0 * vp); // F/m

  return {
    topology: 'microstrip',
    effectivePermittivity: epsEff,
    characteristicImpedanceOhm: z0,
    phaseVelocityMPerS: vp,
    propagationDelayPsPerMM,
    guidedWavelengthMM,
    skinDepthUm: skinDepthM * 1e6,
    conductorLossDbPerM,
    dielectricLossDbPerM,
    totalLossDbPerM: conductorLossDbPerM + dielectricLossDbPerM,
    inductanceNhPerM: lPerM * 1e9,
    capacitancePfPerM: cPerM * 1e12,
  };
}

export function evaluateStripline(input: StriplineInput): TransmissionLineResult {
  assertAllFiniteFields(input, 'evaluateStripline');
  const w = input.traceWidthMM;
  const b = input.planeSeparationMM;
  const t = input.copperThicknessMM ?? 0.035;
  const er = input.relativePermittivity;
  const tanD = input.lossTangent ?? 0.02;
  const fGHz = input.frequencyGHz;
  const sigma = input.conductivitySPerM ?? COPPER_SIGMA;

  if (w <= 0 || b <= 0 || t < 0 || t >= b * 0.5) {
    throw new Error('traceWidthMM > 0, planeSeparationMM > 0, and 0 <= copperThicknessMM < 0.5*b required');
  }
  if (er < 1 || tanD < 0 || fGHz <= 0 || sigma <= 0) {
    throw new Error('relativePermittivity >= 1, lossTangent >= 0, frequencyGHz > 0, conductivity > 0 required');
  }

  // Wadell / Wheeler wideband symmetric stripline with finite trace thickness correction
  const x = t / b;
  const m = 2 / (1 + (2 / 3) * (x / (1 - x)));
  let wPrime = w;
  if (t > 0) {
    const term1 = Math.pow(x / (2 - x), 2);
    const term2 = Math.pow((0.0796 * x) / (w / b + 1.1 * x), m);
    const dw = (t / Math.PI) * (1 - 0.5 * Math.log(term1 + term2));
    wPrime = w + Math.max(0, dw);
  }
  const ratio = (b - t) / wPrime;
  const k1 = (4 / Math.PI) * ratio;
  const k2 = (8 / Math.PI) * ratio;
  const z0 = (30 / Math.sqrt(er)) * Math.log(1 + k1 * (k2 + Math.sqrt(k2 * k2 + 6.27)));

  const fHz = fGHz * 1e9;
  const vp = C0 / Math.sqrt(er);
  const propagationDelayPsPerMM = 1e9 / vp;
  const guidedWavelengthMM = (vp / fHz) * 1e3;
  const lambda0M = C0 / fHz;

  const skinDepthM = 1 / Math.sqrt(Math.PI * fHz * MU0 * sigma);
  const rs = 1 / (sigma * skinDepthM);
  const conductorLossDbPerM = (8.6858896 * rs) / (z0 * w * 1e-3);
  const dielectricLossDbPerM = (27.2875 * Math.sqrt(er) * tanD) / lambda0M;

  const lPerM = z0 / vp;
  const cPerM = 1 / (z0 * vp);

  return {
    topology: 'stripline',
    effectivePermittivity: er,
    characteristicImpedanceOhm: z0,
    phaseVelocityMPerS: vp,
    propagationDelayPsPerMM,
    guidedWavelengthMM,
    skinDepthUm: skinDepthM * 1e6,
    conductorLossDbPerM,
    dielectricLossDbPerM,
    totalLossDbPerM: conductorLossDbPerM + dielectricLossDbPerM,
    inductanceNhPerM: lPerM * 1e9,
    capacitancePfPerM: cPerM * 1e12,
  };
}
