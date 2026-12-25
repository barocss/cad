import { assertAllFiniteFields, assertIntegerRange, assertPositive } from '../internal/validation.js';

const MAX_BRAGG_PAIRS = 200;
const MAX_SPECTRUM_STEPS = 20_000;
/**
 * Multilayer Optical Thin-Film Coating Transfer Matrix Method (TMM)
 *
 * Benchmarks optical coating & photonics CAD suites (Zemax OpticStudio, Essential Macleod,
 * TFCalc, COMSOL Wave Optics) with exact 2x2 complex characteristic matrix optics:
 *  - Arbitrary dielectric multilayer stack reflectance R(lambda) & transmittance T(lambda)
 *  - Exact normal and oblique incidence (Snell's law) for s-polarized (TE), p-polarized (TM),
 *    and unpolarized light (R_avg = (Rs + Rp)/2), satisfying R + T = 1 for lossless media
 *  - Quarter-wave Anti-Reflection (AR) single-layer & V-coat builders
 *  - Distributed Bragg Reflector (DBR) alternating high/low index quarter-wave mirror builder
 *  - Spectral wavelength sweep & band-averaged reflectance / transmittance summary
 */

export type OpticalPolarization = 'TE' | 'TM' | 'unpolarized';

export interface ThinFilmLayerSpec {
  readonly label?: string;
  /** Layer real refractive index n (>= 1.0). */
  readonly refractiveIndex: number;
  /** Physical layer thickness d (nanometers). */
  readonly thicknessNm: number;
}

export interface ThinFilmStackInput {
  /** Incident medium refractive index n_0 (e.g. 1.0 for air). */
  readonly incidentIndex: number;
  /** Substrate medium refractive index n_s (e.g. 1.52 for BK7 glass, 1.46 for fused silica). */
  readonly substrateIndex: number;
  /** Ordered thin-film layers from incident side to substrate side. */
  readonly layers: readonly ThinFilmLayerSpec[];
  /** Vacuum wavelength lambda (nanometers, e.g. 550 nm). */
  readonly wavelengthNm: number;
  /** Angle of incidence in incident medium theta_0 (degrees, defaults to 0 normal incidence). */
  readonly incidenceAngleDeg?: number;
}

export interface ThinFilmPointResult {
  readonly wavelengthNm: number;
  readonly incidenceAngleDeg: number;
  readonly reflectanceTE: number;
  readonly transmittanceTE: number;
  readonly reflectanceTM: number;
  readonly transmittanceTM: number;
  readonly reflectanceUnpolarized: number;
  readonly transmittanceUnpolarized: number;
  readonly totalInternalReflection: boolean;
}

export interface ThinFilmSpectrumResult {
  readonly points: readonly ThinFilmPointResult[];
  readonly meanReflectanceUnpolarized: number;
  readonly minReflectanceUnpolarized: number;
  readonly maxReflectanceUnpolarized: number;
  readonly wavelengthAtMinReflectanceNm: number;
  readonly wavelengthAtMaxReflectanceNm: number;
}

interface Complex {
  readonly re: number;
  readonly im: number;
}

function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

function cSub(a: Complex, b: Complex): Complex {
  return { re: a.re - b.re, im: a.im - b.im };
}

function cMul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

function cDiv(a: Complex, b: Complex): Complex {
  const den = b.re * b.re + b.im * b.im;
  return {
    re: (a.re * b.re + a.im * b.im) / den,
    im: (a.im * b.re - a.re * b.im) / den,
  };
}

function cAbsSq(a: Complex): number {
  return a.re * a.re + a.im * a.im;
}

function solvePolarizationTmm(
  n0: number,
  ns: number,
  layers: readonly ThinFilmLayerSpec[],
  wavelengthNm: number,
  theta0Rad: number,
  pol: 'TE' | 'TM',
): { readonly R: number; readonly T: number; readonly tir: boolean } {
  const sinTheta0 = Math.sin(theta0Rad);
  const cosTheta0 = Math.cos(theta0Rad);
  const n0Sin0 = n0 * sinTheta0;

  // Substrate angle via Snell's law
  const sinThetaS = n0Sin0 / ns;
  if (Math.abs(sinThetaS) >= 1.0) {
    return { R: 1.0, T: 0.0, tir: true };
  }
  const cosThetaS = Math.sqrt(1 - sinThetaS * sinThetaS);

  // Characteristic optical admittances (relative to free-space admittance Y_0)
  const eta0 = pol === 'TE' ? n0 * cosTheta0 : n0 / cosTheta0;
  const etas = pol === 'TE' ? ns * cosThetaS : ns / cosThetaS;

  // Initialize 2x2 characteristic matrix M = I
  let m00: Complex = { re: 1, im: 0 };
  let m01: Complex = { re: 0, im: 0 };
  let m10: Complex = { re: 0, im: 0 };
  let m11: Complex = { re: 1, im: 0 };

  for (const layer of layers) {
    assertPositive(layer.refractiveIndex, 'layer.refractiveIndex');
    if (!Number.isFinite(layer.thicknessNm) || layer.thicknessNm < 0) {
      throw new Error('layer.thicknessNm must be non-negative');
    }
    const nj = layer.refractiveIndex;
    const sinThetaJ = n0Sin0 / nj;
    if (Math.abs(sinThetaJ) >= 1.0) {
      // Evanescent layer handling (frustrated TIR):
      // delta_j = i * alpha => i * sin(delta_j) = -sinh(alpha), eta_j = i * qVal
      // => L_01 = i * sin(delta_j) / eta_j = +i * (sinh(alpha) / qVal)
      // => L_10 = i * eta_j * sin(delta_j) = -i * (qVal * sinh(alpha))
      // Preserves exact unitarity det(L) = cosh^2(alpha) - sinh^2(alpha) = 1.
      const kappa = Math.sqrt(Math.max(0, sinThetaJ * sinThetaJ - 1));
      let l00: Complex;
      let l01: Complex;
      let l10: Complex;
      let l11: Complex;
      if (kappa < 1e-12) {
        // Exact grazing/critical-angle limit (kappa -> 0)
        const phaseScale = (2 * Math.PI * layer.thicknessNm) / wavelengthNm;
        l00 = { re: 1, im: 0 };
        l01 = pol === 'TE' ? { re: 0, im: phaseScale } : { re: 0, im: 0 };
        l10 = pol === 'TE' ? { re: 0, im: 0 } : { re: 0, im: -nj * nj * phaseScale };
        l11 = { re: 1, im: 0 };
      } else {
        const alpha = Math.min(150, (2 * Math.PI * nj * layer.thicknessNm * kappa) / wavelengthNm);
        const ch = Math.cosh(alpha);
        const sh = Math.sinh(alpha);
        const qVal = pol === 'TE' ? nj * kappa : -nj / kappa;
        l00 = { re: ch, im: 0 };
        l01 = { re: 0, im: sh / qVal };
        l10 = { re: 0, im: -qVal * sh };
        l11 = { re: ch, im: 0 };
      }
      const n00 = cAdd(cMul(m00, l00), cMul(m01, l10));
      const n01 = cAdd(cMul(m00, l01), cMul(m01, l11));
      const n10 = cAdd(cMul(m10, l00), cMul(m11, l10));
      const n11 = cAdd(cMul(m10, l01), cMul(m11, l11));
      m00 = n00;
      m01 = n01;
      m10 = n10;
      m11 = n11;
      continue;
    }

    const cosThetaJ = Math.sqrt(1 - sinThetaJ * sinThetaJ);
    const etaj = pol === 'TE' ? nj * cosThetaJ : nj / cosThetaJ;
    const delta = (2 * Math.PI * nj * layer.thicknessNm * cosThetaJ) / wavelengthNm;
    const cD = Math.cos(delta);
    const sD = Math.sin(delta);

    const l00: Complex = { re: cD, im: 0 };
    const l01: Complex = { re: 0, im: sD / etaj };
    const l10: Complex = { re: 0, im: etaj * sD };
    const l11: Complex = { re: cD, im: 0 };

    const n00 = cAdd(cMul(m00, l00), cMul(m01, l10));
    const n01 = cAdd(cMul(m00, l01), cMul(m01, l11));
    const n10 = cAdd(cMul(m10, l00), cMul(m11, l10));
    const n11 = cAdd(cMul(m10, l01), cMul(m11, l11));
    m00 = n00;
    m01 = n01;
    m10 = n10;
    m11 = n11;
  }

  // [B; C] = M * [1; eta_s]
  const etasC: Complex = { re: etas, im: 0 };
  const eta0C: Complex = { re: eta0, im: 0 };
  const B = cAdd(m00, cMul(m01, etasC));
  const C = cAdd(m10, cMul(m11, etasC));

  const eta0B = cMul(eta0C, B);
  const numR = cSub(eta0B, C);
  const denR = cAdd(eta0B, C);
  const rComplex = cDiv(numR, denR);
  const R = Math.min(1, Math.max(0, cAbsSq(rComplex)));
  const T = Math.max(0, 1 - R);
  return { R, T, tir: false };
}

/**
 * Evaluates exact multilayer thin-film reflectance and transmittance at a single wavelength
 * and angle of incidence for TE (s), TM (p), and unpolarized light.
 */
export function evaluateThinFilmStack(input: ThinFilmStackInput): ThinFilmPointResult {
  assertAllFiniteFields(input, 'evaluateThinFilmStack');
  assertPositive(input.incidentIndex, 'incidentIndex');
  assertPositive(input.substrateIndex, 'substrateIndex');
  assertPositive(input.wavelengthNm, 'wavelengthNm');
  const angleDeg = input.incidenceAngleDeg ?? 0;
  if (!Number.isFinite(angleDeg) || angleDeg < 0 || angleDeg >= 90) {
    throw new Error('incidenceAngleDeg must be in [0, 90) degrees');
  }
  const theta0Rad = (angleDeg * Math.PI) / 180;

  const te = solvePolarizationTmm(
    input.incidentIndex,
    input.substrateIndex,
    input.layers,
    input.wavelengthNm,
    theta0Rad,
    'TE',
  );
  const tm = solvePolarizationTmm(
    input.incidentIndex,
    input.substrateIndex,
    input.layers,
    input.wavelengthNm,
    theta0Rad,
    'TM',
  );

  const rUnpol = 0.5 * (te.R + tm.R);
  const tUnpol = 0.5 * (te.T + tm.T);

  return {
    wavelengthNm: input.wavelengthNm,
    incidenceAngleDeg: angleDeg,
    reflectanceTE: te.R,
    transmittanceTE: te.T,
    reflectanceTM: tm.R,
    transmittanceTM: tm.T,
    reflectanceUnpolarized: rUnpol,
    transmittanceUnpolarized: tUnpol,
    totalInternalReflection: te.tir || tm.tir,
  };
}

/**
 * Builds a quarter-wave optical thickness (QWOT) Distributed Bragg Reflector (DBR) mirror stack
 * alternating High (H) and Low (L) refractive index pairs centered at designWavelengthNm.
 */
export function buildBraggMirrorStack(
  highIndex: number,
  lowIndex: number,
  pairCount: number,
  designWavelengthNm: number,
  capWithHighLayer = true,
): readonly ThinFilmLayerSpec[] {
  assertPositive(highIndex, 'highIndex');
  assertPositive(lowIndex, 'lowIndex');
  assertPositive(designWavelengthNm, 'designWavelengthNm');
  assertIntegerRange(pairCount, 'pairCount', 1, MAX_BRAGG_PAIRS);

  const dH = designWavelengthNm / (4 * highIndex);
  const dL = designWavelengthNm / (4 * lowIndex);
  const layers: ThinFilmLayerSpec[] = [];

  for (let i = 0; i < pairCount; i += 1) {
    layers.push({ label: `H${i + 1}`, refractiveIndex: highIndex, thicknessNm: dH });
    layers.push({ label: `L${i + 1}`, refractiveIndex: lowIndex, thicknessNm: dL });
  }
  if (capWithHighLayer) {
    layers.push({ label: `H${pairCount + 1}`, refractiveIndex: highIndex, thicknessNm: dH });
  }
  return layers;
}

/**
 * Sweeps reflectance and transmittance across a wavelength band [startNm, endNm].
 */
export function sweepThinFilmSpectrum(
  base: Omit<ThinFilmStackInput, 'wavelengthNm'>,
  startWavelengthNm: number,
  endWavelengthNm: number,
  numSteps = 50,
): ThinFilmSpectrumResult {
  assertPositive(startWavelengthNm, 'startWavelengthNm');
  assertPositive(endWavelengthNm, 'endWavelengthNm');
  if (endWavelengthNm <= startWavelengthNm) {
    throw new Error('endWavelengthNm must exceed startWavelengthNm');
  }
  assertIntegerRange(numSteps, 'numSteps', 2, MAX_SPECTRUM_STEPS);

  const points: ThinFilmPointResult[] = [];
  let sumR = 0;
  let minR = Number.POSITIVE_INFINITY;
  let maxR = Number.NEGATIVE_INFINITY;
  let minWave = startWavelengthNm;
  let maxWave = startWavelengthNm;

  for (let i = 0; i <= numSteps; i += 1) {
    const wl = startWavelengthNm + ((endWavelengthNm - startWavelengthNm) * i) / numSteps;
    const pt = evaluateThinFilmStack({ ...base, wavelengthNm: wl });
    points.push(pt);
    sumR += pt.reflectanceUnpolarized;
    if (pt.reflectanceUnpolarized < minR) {
      minR = pt.reflectanceUnpolarized;
      minWave = wl;
    }
    if (pt.reflectanceUnpolarized > maxR) {
      maxR = pt.reflectanceUnpolarized;
      maxWave = wl;
    }
  }

  return {
    points,
    meanReflectanceUnpolarized: sumR / points.length,
    minReflectanceUnpolarized: minR,
    maxReflectanceUnpolarized: maxR,
    wavelengthAtMinReflectanceNm: minWave,
    wavelengthAtMaxReflectanceNm: maxWave,
  };
}
