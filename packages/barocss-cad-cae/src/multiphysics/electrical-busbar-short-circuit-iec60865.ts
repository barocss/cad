import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

/**
 * IEC 60865-1 High-Voltage Rigid Busbar Short-Circuit Mechanical & Thermal Solver
 *
 * Benchmarks ETAP, DIgSILENT PowerFactory & IEC 60865-1:2011:
 * - Three-phase peak electromagnetic short-circuit force F_m between main conductors
 * - Busbar mechanical natural frequency f_c & dynamic resonance factors V_sigma / V_F
 * - Main conductor bending stress sigma_m vs plastic factor q * Rp0.2
 * - Support insulator cantilever reaction F_d vs rated mechanical failing load
 * - Adiabatic short-time thermal withstand temperature rise check
 */

export type BusbarMaterial = 'copper' | 'aluminum';
export type BusbarSectionType = 'rectangular' | 'tubular';
export type BusbarSupportType =
  | 'single_span_pinned'
  | 'single_span_fixed'
  | 'multi_span_continuous';

export interface BusbarShortCircuitIecInput {
  /** Initial symmetrical 3-phase short-circuit current I''_k3 (kA rms) */
  initialSymmetricalFaultKa: number;
  /** Peak short-circuit factor kappa (1.02 .. 2.0, default 1.8) */
  peakFactorKappa?: number;
  /** Short-circuit fault clearing duration t_k (s, default 1.0) */
  faultDurationS?: number;
  /** System power frequency f (Hz, default 50) */
  systemFrequencyHz?: number;
  /** Center-to-center phase spacing a (m, e.g. 0.30) */
  phaseSpacingM: number;
  /** Busbar span length between support insulators l (m, e.g. 1.8) */
  supportSpanM: number;
  /** Conductor material ('copper' or 'aluminum') */
  material: BusbarMaterial;
  /** Section geometry ('rectangular' or 'tubular') */
  sectionType: BusbarSectionType;
  /** For rectangular: thickness b (mm, normal to force) & height h (mm, parallel to force) */
  rectThicknessMm?: number;
  rectHeightMm?: number;
  /** For tubular: outer diameter D (mm) & wall thickness t (mm) */
  tubeOuterDiameterMm?: number;
  tubeWallThicknessMm?: number;
  /** Mechanical support boundary condition (default 'multi_span_continuous') */
  supportType?: BusbarSupportType;
  /** Rated cantilever mechanical strength of support insulator F_rated (kN, default 10) */
  insulatorRatedStrengthKn?: number;
  /** Pre-fault continuous operating conductor temperature (deg C, default 65) */
  initialOperatingTempC?: number;
}

export interface BusbarShortCircuitIecResult {
  /** Peak asymmetric short-circuit current i_p (kA) */
  peakShortCircuitCurrentKa: number;
  /** Cross-sectional area A (mm^2), moment of inertia I (mm^4), elastic modulus Z (mm^3) */
  sectionAreaMm2: number;
  sectionInertiaMm4: number;
  sectionModulusMm3: number;
  /** Peak 3-phase electromagnetic force per span F_m (kN) */
  peakElectromagneticForceKn: number;
  /** Fundamental busbar mechanical natural frequency f_c (Hz) */
  mechanicalNaturalFreqHz: number;
  /** Dynamic stress & support force factors (V_sigma, V_F) */
  dynamicStressFactorVsigma: number;
  dynamicSupportFactorVf: number;
  /** Peak main conductor bending stress sigma_m (MPa) & allowable q*Rp0.2 (MPa) */
  conductorBendingStressMpa: number;
  allowableConductorStressMpa: number;
  conductorStressUtilization: number;
  /** Peak support insulator cantilever force F_d (kN) & utilization */
  insulatorCantileverForceKn: number;
  insulatorUtilization: number;
  /** Adiabatic short-circuit final conductor temperature (deg C) & thermal limit (deg C) */
  finalShortCircuitTempC: number;
  maxAllowableTempC: number;
  /** True when mechanical stress, insulator force, and thermal withstand all pass */
  allIec60865ChecksPass: boolean;
}

interface MaterialProps {
  modulusMpa: number;
  densityKgPerM3: number;
  rp02Mpa: number;
  kThermal: number; // IEC 60865 / 60949 adiabatic constant (A*s^0.5 / mm^2)
  maxTempC: number;
  rho20OhmMm2PerM: number;
  specificHeatJPerKgK: number;
  alphaTempPerK: number;
}

const MATERIAL_PROPS: Record<BusbarMaterial, MaterialProps> = {
  copper: {
    modulusMpa: 115000,
    densityKgPerM3: 8900,
    rp02Mpa: 200,
    kThermal: 176,
    maxTempC: 300,
    rho20OhmMm2PerM: 0.0178,
    specificHeatJPerKgK: 390,
    alphaTempPerK: 0.00393,
  },
  aluminum: {
    modulusMpa: 70000,
    densityKgPerM3: 2700,
    rp02Mpa: 160,
    kThermal: 116,
    maxTempC: 200,
    rho20OhmMm2PerM: 0.029,
    specificHeatJPerKgK: 900,
    alphaTempPerK: 0.00403,
  },
};

function computeDynamicFactor(fcHz: number, fSysHz: number): number {
  const ratio = fcHz / fSysHz;
  // IEC 60865-1 simplified envelope: resonance peak near 1*f and 2*f, settles to ~1.0 at high stiffness
  if (ratio < 0.6) return 0.9;
  if (ratio <= 1.25) return 1.5;
  if (ratio <= 2.35) return 1.8;
  if (ratio <= 3.5) return 1.3;
  return 1.05;
}

/**
 * Evaluates IEC 60865-1 rigid busbar electromagnetic short-circuit force, mechanical bending
 * stress, support insulator cantilever reaction, and adiabatic thermal withstand.
 */
export function analyzeBusbarShortCircuitIec60865(
  input: BusbarShortCircuitIecInput
): BusbarShortCircuitIecResult {
  assertAllFiniteFields(input, 'analyzeBusbarShortCircuitIec60865');
  const {
    initialSymmetricalFaultKa: ik3Ka,
    peakFactorKappa: kappa = 1.8,
    faultDurationS: tk = 1.0,
    systemFrequencyHz: fSys = 50,
    phaseSpacingM: a,
    supportSpanM: l,
    material,
    sectionType,
    rectThicknessMm: bRect = 10,
    rectHeightMm: hRect = 80,
    tubeOuterDiameterMm: dTube = 100,
    tubeWallThicknessMm: tTube = 8,
    supportType = 'multi_span_continuous',
    insulatorRatedStrengthKn: fInsRatedKn = 10,
    initialOperatingTempC: tInit = 65,
  } = input;

  if (
    ik3Ka <= 0 ||
    kappa < 1.0 ||
    kappa > 2.05 ||
    tk <= 0 ||
    fSys <= 0 ||
    a <= 0 ||
    l <= 0 ||
    fInsRatedKn <= 0
  ) {
    throw new Error('Fault current, peak factor, duration, phase spacing, span, and insulator rating must be valid');
  }

  let sectionAreaMm2: number;
  let sectionInertiaMm4: number;
  let sectionModulusMm3: number;
  let plasticityFactorQ: number;

  if (sectionType === 'rectangular') {
    if (bRect <= 0 || hRect <= 0) {
      throw new Error('Rectangular busbar dimensions must be positive');
    }
    // Bending about weak axis (force perpendicular to flat face hRect, resisting width bRect)
    sectionAreaMm2 = bRect * hRect;
    sectionInertiaMm4 = (hRect * Math.pow(bRect, 3)) / 12;
    sectionModulusMm3 = (hRect * bRect * bRect) / 6;
    plasticityFactorQ = 1.5;
  } else {
    if (dTube <= 0 || tTube <= 0 || 2 * tTube >= dTube) {
      throw new Error('Tubular busbar outer diameter and wall thickness must be valid');
    }
    const dInner = dTube - 2 * tTube;
    sectionAreaMm2 = (Math.PI / 4) * (dTube * dTube - dInner * dInner);
    sectionInertiaMm4 = (Math.PI / 64) * (Math.pow(dTube, 4) - Math.pow(dInner, 4));
    sectionModulusMm3 = sectionInertiaMm4 / (dTube / 2);
    plasticityFactorQ = 1.27;
  }

  const mat = assertOwnKey(MATERIAL_PROPS, material, 'material');
  const peakShortCircuitCurrentKa = Math.SQRT2 * kappa * ik3Ka;

  // IEC 60865-1 peak 3-phase electromagnetic force between main conductors (N -> kN)
  const ipAmps = peakShortCircuitCurrentKa * 1000;
  const fmNewtons = 2e-7 * (Math.sqrt(3) / 2) * (l / a) * ipAmps * ipAmps;
  const peakElectromagneticForceKn = fmNewtons / 1000;

  // Fundamental mechanical natural frequency f_c = (gamma_f / l^2) * sqrt(E*I / m')
  const gammaFreq =
    supportType === 'single_span_pinned'
      ? 1.57
      : supportType === 'single_span_fixed'
        ? 3.56
        : 2.45;
  const ePa = mat.modulusMpa * 1e6;
  const iM4 = sectionInertiaMm4 * 1e-12;
  const massPerM = mat.densityKgPerM3 * (sectionAreaMm2 * 1e-6);
  const mechanicalNaturalFreqHz = (gammaFreq / (l * l)) * Math.sqrt((ePa * iM4) / massPerM);

  const dynamicStressFactorVsigma = computeDynamicFactor(mechanicalNaturalFreqHz, fSys);
  const dynamicSupportFactorVf = Math.min(1.6, dynamicStressFactorVsigma);

  // Support bending factor beta and support reaction factor alpha_s (IEC 60865-1 Table 2)
  const betaBend =
    supportType === 'single_span_pinned'
      ? 1.0
      : supportType === 'single_span_fixed'
        ? 0.5
        : 0.73;
  const alphaSupport =
    supportType === 'multi_span_continuous' ? 1.1 : 0.5;

  // Bending stress sigma_m = V_sigma * beta * F_m * l / (8 * Z) (N*mm / mm^3 = MPa)
  const conductorBendingStressMpa =
    (dynamicStressFactorVsigma * betaBend * fmNewtons * (l * 1000)) / (8 * sectionModulusMm3);
  const allowableConductorStressMpa = plasticityFactorQ * mat.rp02Mpa;
  const conductorStressUtilization = conductorBendingStressMpa / allowableConductorStressMpa;

  const insulatorCantileverForceKn = dynamicSupportFactorVf * alphaSupport * peakElectromagneticForceKn;
  const insulatorUtilization = insulatorCantileverForceKn / fInsRatedKn;

  // Adiabatic short-time thermal withstand temperature rise
  const jAmpsPerMm2 = (ik3Ka * 1000) / sectionAreaMm2;
  const rhoInit = mat.rho20OhmMm2PerM * (1 + mat.alphaTempPerK * (tInit - 20));
  const cVolJPerMm3K = mat.densityKgPerM3 * mat.specificHeatJPerKgK * 1e-9;
  const exponent = (mat.alphaTempPerK * rhoInit * jAmpsPerMm2 * jAmpsPerMm2 * tk) / (cVolJPerMm3K * 1000);
  const finalShortCircuitTempC =
    tInit + (Math.exp(Math.min(5, exponent)) - 1) / mat.alphaTempPerK;

  const allIec60865ChecksPass =
    conductorStressUtilization <= 1.0 &&
    insulatorUtilization <= 1.0 &&
    finalShortCircuitTempC <= mat.maxTempC;

  return {
    peakShortCircuitCurrentKa,
    sectionAreaMm2,
    sectionInertiaMm4,
    sectionModulusMm3,
    peakElectromagneticForceKn,
    mechanicalNaturalFreqHz,
    dynamicStressFactorVsigma,
    dynamicSupportFactorVf,
    conductorBendingStressMpa,
    allowableConductorStressMpa,
    conductorStressUtilization,
    insulatorCantileverForceKn,
    insulatorUtilization,
    finalShortCircuitTempC,
    maxAllowableTempC: mat.maxTempC,
    allIec60865ChecksPass,
  };
}
