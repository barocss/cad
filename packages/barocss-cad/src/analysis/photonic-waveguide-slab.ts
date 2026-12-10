/**
 * Dielectric Photonic Planar/Slab Optical Waveguide TE/TM Mode Dispersion Solver.
 *
 * Benchmarks Ansys Lumerical MODE / Synopsys RSoft / Yariv & Yeh (Photonics):
 *  - Normalized waveguide frequency V-number & asymmetry parameter a
 *  - Single-mode TE1 cutoff core thickness d_SM
 *  - Exact transcendental eigenvalue root-finding for all guided TE & TM modes
 *  - Effective refractive index n_eff, propagation constant beta & core confinement Gamma
 */

export type WaveguidePolarization = 'TE' | 'TM';

export interface PhotonicSlabWaveguideInput {
  /** Core refractive index n1 (> n2 >= n3). */
  coreIndex: number;
  /** Lower substrate refractive index n2. */
  substrateIndex: number;
  /** Upper cladding/cover refractive index n3 (default equal to substrateIndex for symmetric slab). */
  claddingIndex?: number;
  /** Core layer thickness d (um). */
  coreThicknessUm: number;
  /** Free-space optical wavelength lambda0 (um, e.g., 1.55 for telecom C-band). */
  wavelengthUm: number;
}

export interface GuidedSlabMode {
  polarization: WaveguidePolarization;
  modeOrder: number;
  normalizedPropagationB: number;
  effectiveIndex: number;
  propagationConstantPerUm: number;
  /** Fractional optical power confined inside the high-index core layer (0-1). */
  coreConfinementFactor: number;
}

export interface PhotonicSlabWaveguideResult {
  /** Normalized frequency V = (2*pi*d/lambda0) * sqrt(n1^2 - n2^2). */
  vNumber: number;
  /** TE waveguide asymmetry parameter a_TE = (n2^2 - n3^2) / (n1^2 - n2^2). */
  asymmetryTe: number;
  /** Maximum core thickness supporting single-mode TE0 operation (um). */
  singleModeMaxThicknessUm: number;
  /** Fundamental TE0 cutoff thickness (um; 0 for symmetric waveguide). */
  fundamentalTe0CutoffThicknessUm: number;
  /** True when exactly one guided TE mode (TE0) exists. */
  isSingleModeTe: boolean;
  /** All guided TE modes sorted from fundamental (m=0) upward. */
  teModes: GuidedSlabMode[];
  /** All guided TM modes sorted from fundamental (m=0) upward. */
  tmModes: GuidedSlabMode[];
}

/**
 * Solves all guided TE or TM slab waveguide modes using bisection on the exact
 * normalized dispersion relation in b in (0, 1).
 */
export function solveSlabWaveguideModes(
  input: PhotonicSlabWaveguideInput,
  polarization: WaveguidePolarization,
): GuidedSlabMode[] {
  const n1 = input.coreIndex;
  const n2 = input.substrateIndex;
  const n3 = input.claddingIndex ?? n2;
  const d = input.coreThicknessUm;
  const lambda0 = input.wavelengthUm;

  if (n1 <= n2 || n2 < n3 || n3 < 1 || d <= 0 || lambda0 <= 0) {
    throw new Error('Require coreIndex > substrateIndex >= claddingIndex >= 1 and positive thickness/wavelength.');
  }

  const dn2 = n1 * n1 - n2 * n2;
  const v = ((2 * Math.PI * d) / lambda0) * Math.sqrt(dn2);
  const aTe = (n2 * n2 - n3 * n3) / dn2;
  const k0 = (2 * Math.PI) / lambda0;

  const rSub = polarization === 'TM' ? (n1 * n1) / (n2 * n2) : 1;
  const rClad = polarization === 'TM' ? (n1 * n1) / (n3 * n3) : 1;

  // Dispersion residual f(b) = V*sqrt(1-b) - atan(rSub*sqrt(b/(1-b))) - atan(rClad*sqrt((b+a)/(1-b))) - m*pi
  // Strictly monotonically decreasing from f(0+) = V - atan(rClad*sqrt(a)) - m*pi down to f(1-) = -pi - m*pi
  const evalDisp = (b: number, m: number): number => {
    const oneMinusB = Math.max(1e-15, 1 - b);
    const phiS = Math.atan(rSub * Math.sqrt(b / oneMinusB));
    const phiC = Math.atan(rClad * Math.sqrt((b + aTe) / oneMinusB));
    return v * Math.sqrt(oneMinusB) - phiS - phiC - m * Math.PI;
  };

  const modes: GuidedSlabMode[] = [];
  const fAtZeroBase = v - Math.atan(rClad * Math.sqrt(aTe));
  if (fAtZeroBase <= 0) {
    return modes;
  }

  const maxOrder = Math.floor(fAtZeroBase / Math.PI);
  for (let m = 0; m <= maxOrder; m++) {
    let lo = 1e-12;
    let hi = 1 - 1e-12;
    if (evalDisp(lo, m) <= 0) break;

    for (let iter = 0; iter < 80; iter++) {
      const mid = 0.5 * (lo + hi);
      if (evalDisp(mid, m) > 0) lo = mid;
      else hi = mid;
    }

    const b = 0.5 * (lo + hi);
    const nEff = Math.sqrt(n2 * n2 + b * dn2);
    const beta = k0 * nEff;

    // Exact modal core confinement factor Gamma
    const kappa = k0 * Math.sqrt(Math.max(1e-15, n1 * n1 - nEff * nEff));
    const gammaS = k0 * Math.sqrt(Math.max(1e-15, nEff * nEff - n2 * n2));
    const gammaC = k0 * Math.sqrt(Math.max(1e-15, nEff * nEff - n3 * n3));

    const qS =
      polarization === 'TM'
        ? (nEff / n1) ** 2 + (nEff / n2) ** 2 - 1
        : 1;
    const qC =
      polarization === 'TM'
        ? (nEff / n1) ** 2 + (nEff / n3) ** 2 - 1
        : 1;

    const penS = 1 / (gammaS * qS);
    const penC = 1 / (gammaC * qC);
    const dEff = d + penS + penC;
    const coreTerm =
      d +
      penS / (1 + (gammaS / kappa) ** 2) +
      penC / (1 + (gammaC / kappa) ** 2);
    const coreConfinementFactor = Math.min(1, Math.max(0, coreTerm / dEff));

    modes.push({
      polarization,
      modeOrder: m,
      normalizedPropagationB: b,
      effectiveIndex: nEff,
      propagationConstantPerUm: beta,
      coreConfinementFactor,
    });
  }

  return modes;
}

/**
 * Analyzes a dielectric planar/slab optical waveguide for V-number, single-mode
 * cutoff thickness, and exact guided TE & TM modal dispersion properties.
 */
export function analyzePhotonicSlabWaveguide(
  input: PhotonicSlabWaveguideInput,
): PhotonicSlabWaveguideResult {
  const n1 = input.coreIndex;
  const n2 = input.substrateIndex;
  const n3 = input.claddingIndex ?? n2;

  const teModes = solveSlabWaveguideModes(input, 'TE');
  const tmModes = solveSlabWaveguideModes(input, 'TM');

  const dn2 = n1 * n1 - n2 * n2;
  const na = Math.sqrt(dn2);
  const vNumber = ((2 * Math.PI * input.coreThicknessUm) / input.wavelengthUm) * na;
  const asymmetryTe = (n2 * n2 - n3 * n3) / dn2;

  const vCutoffTe0 = Math.atan(Math.sqrt(asymmetryTe));
  const vCutoffTe1 = Math.PI + vCutoffTe0;

  const fundamentalTe0CutoffThicknessUm =
    (vCutoffTe0 * input.wavelengthUm) / (2 * Math.PI * na);
  const singleModeMaxThicknessUm =
    (vCutoffTe1 * input.wavelengthUm) / (2 * Math.PI * na);

  return {
    vNumber,
    asymmetryTe,
    singleModeMaxThicknessUm,
    fundamentalTe0CutoffThicknessUm,
    isSingleModeTe: teModes.length === 1,
    teModes,
    tmModes,
  };
}
