/**
 * Offshore Airy Linear Wave Dispersion & Morison Monopile Force Solver
 *
 * Benchmarks OrcaFlex, Bentley SACS & DNV-RP-C205 offshore hydrodynamic analysis:
 * - Newton-Raphson Airy linear gravity wave dispersion (omega^2 = g * k * tanh(k * d))
 * - Wavelength L, phase/group celerity (c, cg), shoaling coefficient Ks & Miche breaking check
 * - Surface orbital kinematics & Keulegan-Carpenter (KC) number
 * - Exact analytical depth-integrated Morison drag & inertia peak horizontal forces and
 *   mudline overturning moments on a vertical cylindrical pile/monopile
 */

export type WaveDepthRegime = 'shallow' | 'intermediate' | 'deep';

export interface AiryWaveDispersionResult {
  angularFrequencyRadPerS: number;
  deepWaterWavelengthM: number;
  waveNumberRadPerM: number;
  wavelengthM: number;
  phaseCelerityMPerS: number;
  groupVelocityFactorN: number;
  groupCelerityMPerS: number;
  shoalingCoefficientKs: number;
  relativeDepthDoverL: number;
  depthRegime: WaveDepthRegime;
}

export interface OceanWaveMorisonInput {
  /** Wave height H from trough to crest (m) */
  waveHeightM: number;
  /** Wave period T (s) */
  wavePeriodS: number;
  /** Mean water depth d (m) */
  waterDepthM: number;
  /** Vertical cylindrical pile/monopile outer diameter D (m) */
  pileDiameterM: number;
  /** Morison drag coefficient C_D (default 1.05 per API RP 2A marine growth) */
  dragCoefficientCd?: number;
  /** Morison inertia coefficient C_M (default 2.0) */
  inertiaCoefficientCm?: number;
  /** Seawater density rho (kg/m^3, default 1025) */
  seawaterDensityKgPerM3?: number;
}

export interface OceanWaveMorisonResult {
  dispersion: AiryWaveDispersionResult;
  /** Miche wave-breaking maximum height limit H_max = 0.142 * L * tanh(k*d) (m) */
  micheBreakingWaveHeightM: number;
  /** True when wave height exceeds Miche breaking limit */
  exceedsBreakingLimit: boolean;
  /** Horizontal particle velocity amplitude at mean water level u_surf (m/s) */
  surfaceHorizontalVelocityMPerS: number;
  /** Horizontal particle acceleration amplitude at mean water level a_surf (m/s^2) */
  surfaceHorizontalAccelMPerS2: number;
  /** Surface Keulegan-Carpenter number KC = u_surf * T / D */
  keuleganCarpenterNumber: number;
  /** Integrated peak Morison drag force F_D,max (kN, occurs at wave crest) */
  peakDragForceKn: number;
  /** Integrated peak Morison inertia force F_I,max (kN, occurs at zero-crossing) */
  peakInertiaForceKn: number;
  /** Exact combined peak total Morison horizontal force F_max (kN) */
  peakTotalHorizontalForceKn: number;
  /** Wave phase angle theta* (deg) where peak total force occurs (0=crest, 90=zero-crossing) */
  peakForcePhaseDeg: number;
  /** Peak drag overturning moment at mudline M_D,max (kN*m) */
  peakDragMomentKnM: number;
  /** Peak inertia overturning moment at mudline M_I,max (kN*m) */
  peakInertiaMomentKnM: number;
  /** Exact combined peak mudline overturning moment M_max (kN*m) */
  peakTotalMudlineMomentKnM: number;
  /** Effective lever arm of peak total force above mudline M_max / F_max (m) */
  effectiveLeverArmAboveMudlineM: number;
}

const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Solves the Airy linear water wave dispersion equation omega^2 = g * k * tanh(k * d)
 * to machine precision using Newton-Raphson from the Fenton-McKee initial approximation.
 */
export function solveAiryWaveDispersion(
  wavePeriodS: number,
  waterDepthM: number
): AiryWaveDispersionResult {
  if (wavePeriodS <= 0 || waterDepthM <= 0) {
    throw new Error('Wave period T and water depth d must be strictly positive');
  }
  const omega = (2 * Math.PI) / wavePeriodS;
  const k0 = (omega * omega) / GRAVITY_M_PER_S2;
  const deepWaterWavelengthM = (2 * Math.PI) / k0;

  // Fenton & McKee (1990) explicit initial guess
  const xInit = Math.pow(omega * Math.sqrt(waterDepthM / GRAVITY_M_PER_S2), 1.5);
  let k = k0 * Math.pow(Math.tanh(xInit), -2 / 3);

  for (let i = 0; i < 20; i++) {
    const kd = k * waterDepthM;
    const th = Math.tanh(kd);
    const sech2 = 1 - th * th;
    const f = GRAVITY_M_PER_S2 * k * th - omega * omega;
    const df = GRAVITY_M_PER_S2 * (th + kd * sech2);
    const step = f / df;
    k -= step;
    if (Math.abs(step) < 1e-13 * k) break;
  }

  const kd = k * waterDepthM;
  const wavelengthM = (2 * Math.PI) / k;
  const phaseCelerityMPerS = wavelengthM / wavePeriodS;
  const twoKd = 2 * kd;
  const groupVelocityFactorN =
    twoKd > 50 ? 0.5 : 0.5 * (1 + twoKd / Math.sinh(twoKd));
  const groupCelerityMPerS = groupVelocityFactorN * phaseCelerityMPerS;
  const deepCelerity = (GRAVITY_M_PER_S2 * wavePeriodS) / (2 * Math.PI);
  const shoalingCoefficientKs = Math.sqrt(deepCelerity / (2 * groupCelerityMPerS));
  const relativeDepthDoverL = waterDepthM / wavelengthM;
  const depthRegime: WaveDepthRegime =
    relativeDepthDoverL >= 0.5 ? 'deep' : relativeDepthDoverL <= 0.05 ? 'shallow' : 'intermediate';

  return {
    angularFrequencyRadPerS: omega,
    deepWaterWavelengthM,
    waveNumberRadPerM: k,
    wavelengthM,
    phaseCelerityMPerS,
    groupVelocityFactorN,
    groupCelerityMPerS,
    shoalingCoefficientKs,
    relativeDepthDoverL,
    depthRegime,
  };
}

function combineDragAndInertiaPeak(fDrag: number, fInertia: number): {
  peakTotal: number;
  phaseDeg: number;
} {
  if (fDrag <= 1e-15 || fInertia >= 2 * fDrag) {
    return { peakTotal: fInertia, phaseDeg: 90 };
  }
  const sinTheta = fInertia / (2 * fDrag);
  const peakTotal = fDrag + (fInertia * fInertia) / (4 * fDrag);
  const phaseDeg = (Math.asin(sinTheta) * 180) / Math.PI;
  return { peakTotal, phaseDeg };
}

/**
 * Evaluates Airy linear wave kinematics and exact depth-integrated Morison wave forces
 * and mudline overturning moments on a vertical cylindrical pile/monopile.
 */
export function analyzeOceanWaveAiryMorison(
  input: OceanWaveMorisonInput
): OceanWaveMorisonResult {
  const {
    waveHeightM: H,
    wavePeriodS: T,
    waterDepthM: d,
    pileDiameterM: D,
    dragCoefficientCd: cd = 1.05,
    inertiaCoefficientCm: cm = 2.0,
    seawaterDensityKgPerM3: rho = 1025,
  } = input;

  if (H <= 0 || T <= 0 || d <= 0 || D <= 0 || cd < 0 || cm < 0 || rho <= 0) {
    throw new Error('Wave, depth, diameter, density, and hydrodynamic coefficients must be valid positive values');
  }

  const dispersion = solveAiryWaveDispersion(T, d);
  const k = dispersion.waveNumberRadPerM;
  const omega = dispersion.angularFrequencyRadPerS;
  const kd = k * d;
  const tanhKd = Math.tanh(kd);

  const micheBreakingWaveHeightM = 0.142 * dispersion.wavelengthM * tanhKd;
  const exceedsBreakingLimit = H >= micheBreakingWaveHeightM;

  const surfaceHorizontalVelocityMPerS = (H * omega) / (2 * tanhKd);
  const surfaceHorizontalAccelMPerS2 = omega * surfaceHorizontalVelocityMPerS;
  const keuleganCarpenterNumber = (surfaceHorizontalVelocityMPerS * T) / D;

  // Overflow-safe exact vertical integrals for arbitrary kd (including deep water kd > 20):
  // Let I_drag = \int_0^d [cosh(k*s)/sinh(k*d)]^2 ds
  //            = [2*kd/sinh^2(kd) + 2*coth(kd)] / (4*k)  -> approaches 1 / (2*k) in deep water!
  // Let J_drag = \int_0^d s * [cosh(k*s)/sinh(k*d)]^2 ds
  //            = [ (kd)^2 / sinh^2(kd) + 2*kd*coth(kd) - (cosh(2*kd) - 1)/(2*sinh^2(kd)) ] / (4*k^2)
  // Notice (cosh(2*kd) - 1) / (2*sinh^2(kd)) = 1 identically!
  // Check: cosh(2x) - 1 = 2*sinh^2(x), so ratio == 1!
  // Thus exact J_drag = [ (kd)^2 / sinh^2(kd) + 2*kd*coth(kd) - 1 ] / (4*k^2)!
  const cothKd = 1 / tanhKd;
  const invSinh2 = kd > 40 ? 0 : 1 / (Math.sinh(kd) * Math.sinh(kd));
  const invSinh = kd > 40 ? 0 : 1 / Math.sinh(kd);

  const iDrag = (2 * kd * invSinh2 + 2 * cothKd) / (4 * k);
  const jDrag = (kd * kd * invSinh2 + 2 * kd * cothKd - 1) / (4 * k * k);

  // Inertia integrals: \int_0^d [cosh(k*s)/sinh(k*d)] ds = 1 / k
  // \int_0^d s * [cosh(k*s)/sinh(k*d)] ds = [ kd - coth(kd) + 1/sinh(kd) ] / k^2
  const iInertia = 1 / k;
  const jInertia = (kd - cothKd + invSinh) / (k * k);

  const dragPrefactor = 0.5 * rho * cd * D * Math.pow((H * omega) / 2, 2);
  const inertiaPrefactor = rho * cm * ((Math.PI * D * D) / 4) * ((H * omega * omega) / 2);

  const peakDragForceKn = (dragPrefactor * iDrag) / 1000;
  const peakInertiaForceKn = (inertiaPrefactor * iInertia) / 1000;
  const forcePeak = combineDragAndInertiaPeak(peakDragForceKn, peakInertiaForceKn);

  const peakDragMomentKnM = (dragPrefactor * jDrag) / 1000;
  const peakInertiaMomentKnM = (inertiaPrefactor * jInertia) / 1000;
  const momentPeak = combineDragAndInertiaPeak(peakDragMomentKnM, peakInertiaMomentKnM);

  const effectiveLeverArmAboveMudlineM =
    forcePeak.peakTotal > 1e-12 ? momentPeak.peakTotal / forcePeak.peakTotal : 0;

  return {
    dispersion,
    micheBreakingWaveHeightM,
    exceedsBreakingLimit,
    surfaceHorizontalVelocityMPerS,
    surfaceHorizontalAccelMPerS2,
    keuleganCarpenterNumber,
    peakDragForceKn,
    peakInertiaForceKn,
    peakTotalHorizontalForceKn: forcePeak.peakTotal,
    peakForcePhaseDeg: forcePeak.phaseDeg,
    peakDragMomentKnM,
    peakInertiaMomentKnM,
    peakTotalMudlineMomentKnM: momentPeak.peakTotal,
    effectiveLeverArmAboveMudlineM,
  };
}
