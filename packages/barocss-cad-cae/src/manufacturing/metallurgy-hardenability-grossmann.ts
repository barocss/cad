import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * ASTM A255 Grossmann Ferrous Steel Hardenability & Weldability Carbon Equivalent Solver
 *
 * Benchmarks JMatPro, Thermo-Calc & ASTM A255 / IIW / Ito-Bessyo Standards:
 * - Grossmann ideal critical diameter D_I from carbon + ASTM grain size base factor and
 *   Mn, Si, Ni, Cr, Mo alloy multiplying factors
 * - Quench severity H-value conversion to actual 50%-martensite critical bar diameter D_c
 * - Through-hardening adequacy check for target round bar diameter
 * - IIW Carbon Equivalent (CE_IIW) & Ito-Bessyo (P_cm) cold-cracking weldability & preheat check
 */

export interface SteelHardenabilityGrossmannInput {
  /** Alloy chemical composition in weight percent (wt%) */
  carbonPct: number;
  manganesePct: number;
  siliconPct?: number;
  nickelPct?: number;
  chromiumPct?: number;
  molybdenumPct?: number;
  vanadiumPct?: number;
  copperPct?: number;
  /** ASTM prior-austenite grain size number G (typically 5 .. 9, default 7) */
  astmGrainSize?: number;
  /** Grossmann quench severity H (in^-1, e.g. 0.35 still oil, 0.50 agitated oil, 1.0 water, 2.0 agitated water) */
  quenchSeverityHPerIn?: number;
  /** Target round bar outer diameter to harden (mm, default 50) */
  barDiameterMm?: number;
}

export interface SteelHardenabilityGrossmannResult {
  /** Base carbon + grain-size ideal diameter D_I,base (in) */
  baseCarbonDiameterIn: number;
  /** Individual ASTM A255 alloy multiplying factors */
  multiplyingFactors: {
    mn: number;
    si: number;
    ni: number;
    cr: number;
    mo: number;
  };
  /** Ideal critical diameter D_I (infinite quench H -> inf) in inches & mm */
  idealCriticalDiameterIn: number;
  idealCriticalDiameterMm: number;
  /** Actual 50%-martensite critical bar diameter D_c at specified quench severity H (in & mm) */
  actualCriticalDiameterIn: number;
  actualCriticalDiameterMm: number;
  /** True when barDiameterMm <= actualCriticalDiameterMm (through-hardens to >= 50% martensite at center) */
  achievesThroughHardening: boolean;
  /** IIW Carbon Equivalent CE_IIW (%) & Ito-Bessyo weld crack parameter P_cm (%) */
  carbonEquivalentIiw: number;
  itoBessyoPcm: number;
  /** Weldability classification ('good', 'preheat_recommended', 'high_preheat_and_pwht') */
  weldabilityClass: 'good' | 'preheat_recommended' | 'high_preheat_and_pwht';
}

const MM_PER_IN = 25.4;

function computeBaseCarbonDiameterIn(carbonPct: number, grainSize: number): number {
  let d7: number;
  if (carbonPct <= 0.39) {
    d7 = 0.54 * carbonPct;
  } else if (carbonPct <= 0.55) {
    d7 = 0.171 + 0.001 * carbonPct + 0.265 * carbonPct * carbonPct;
  } else {
    d7 = 0.115 + 0.268 * carbonPct - 0.038 * carbonPct * carbonPct;
  }
  // Coarser austenite grain (smaller ASTM G) increases hardenability ~8.3% per ASTM number
  return d7 * Math.pow(1.083, 7 - grainSize);
}

/**
 * Evaluates ASTM A255 Grossmann ideal & actual quenched steel hardenability diameters
 * along with IIW and Ito-Bessyo weldability carbon equivalents.
 */
export function analyzeSteelHardenabilityGrossmann(
  input: SteelHardenabilityGrossmannInput
): SteelHardenabilityGrossmannResult {
  assertAllFiniteFields(input, 'analyzeSteelHardenabilityGrossmann');
  const {
    carbonPct: C,
    manganesePct: Mn,
    siliconPct: Si = 0.2,
    nickelPct: Ni = 0,
    chromiumPct: Cr = 0,
    molybdenumPct: Mo = 0,
    vanadiumPct: V = 0,
    copperPct: Cu = 0,
    astmGrainSize: G = 7,
    quenchSeverityHPerIn: H = 0.45,
    barDiameterMm = 50,
  } = input;

  if (
    C <= 0 ||
    C > 1.2 ||
    Mn < 0 ||
    Si < 0 ||
    Ni < 0 ||
    Cr < 0 ||
    Mo < 0 ||
    V < 0 ||
    Cu < 0 ||
    G < 1 ||
    G > 12 ||
    H <= 0 ||
    barDiameterMm <= 0
  ) {
    throw new Error('Alloy wt%, ASTM grain size, quench severity H, and bar diameter must be valid');
  }

  const baseCarbonDiameterIn = computeBaseCarbonDiameterIn(C, G);

  // ASTM A255 alloy multiplying factors
  const fMn = Mn <= 1.2 ? 1 + 3.3333 * Mn : 5.1 * Mn - 1.12;
  const fSi = 1 + 0.7 * Si;
  const fNi = 1 + 0.363 * Ni;
  const fCr = 1 + 2.16 * Cr;
  const fMo = 1 + 3.0 * Mo;

  const idealCriticalDiameterIn = baseCarbonDiameterIn * fMn * fSi * fNi * fCr * fMo;
  const idealCriticalDiameterMm = idealCriticalDiameterIn * MM_PER_IN;

  // Grossmann finite quench severity conversion H -> actual 50%-martensite critical diameter D_c
  const actualCriticalDiameterIn = idealCriticalDiameterIn / (1 + 1.1 / (H * idealCriticalDiameterIn));
  const actualCriticalDiameterMm = actualCriticalDiameterIn * MM_PER_IN;
  const achievesThroughHardening = barDiameterMm <= actualCriticalDiameterMm + 1e-9;

  // IIW Carbon Equivalent & Ito-Bessyo P_cm
  const carbonEquivalentIiw = C + Mn / 6 + (Cr + Mo + V) / 5 + (Ni + Cu) / 15;
  const itoBessyoPcm = C + Si / 30 + (Mn + Cu + Cr) / 20 + Ni / 60 + Mo / 15 + V / 10;

  let weldabilityClass: 'good' | 'preheat_recommended' | 'high_preheat_and_pwht';
  if (carbonEquivalentIiw <= 0.4) {
    weldabilityClass = 'good';
  } else if (carbonEquivalentIiw <= 0.55) {
    weldabilityClass = 'preheat_recommended';
  } else {
    weldabilityClass = 'high_preheat_and_pwht';
  }

  return {
    baseCarbonDiameterIn,
    multiplyingFactors: {
      mn: fMn,
      si: fSi,
      ni: fNi,
      cr: fCr,
      mo: fMo,
    },
    idealCriticalDiameterIn,
    idealCriticalDiameterMm,
    actualCriticalDiameterIn,
    actualCriticalDiameterMm,
    achievesThroughHardening,
    carbonEquivalentIiw,
    itoBessyoPcm,
    weldabilityClass,
  };
}
