/**
 * Wave 34 Item 1 (#2462): Composite Sandwich Panel Mechanics & Failure Modes.
 *
 * Implements Hexcel HexWeb / Plantema / Zenkert symmetric sandwich beam/panel mechanics:
 *   - Flexural rigidity D and core transverse shear rigidity U
 *   - Coupled bending + core-shear deflection for simply-supported & cantilever load cases
 *   - Facesheet normal stress sigma_f and core transverse shear stress tau_c
 *   - Five failure modes: facesheet strength, core shear, Hoff/Plantema facesheet wrinkling,
 *     intracellular honeycomb dimpling, and core shear crimping
 */

export type SandwichLoadCase =
  | 'simply-supported-center'
  | 'simply-supported-udl'
  | 'cantilever-tip';

export type SandwichFailureMode =
  | 'facesheet-strength'
  | 'core-shear'
  | 'facesheet-wrinkling'
  | 'intracellular-dimpling'
  | 'shear-crimping';

export interface SandwichPanelInput {
  readonly loadCase: SandwichLoadCase;
  /** Panel span L (mm). */
  readonly spanMM: number;
  /** Panel width b (mm). */
  readonly widthMM: number;
  /** Single facesheet thickness t_f (mm). */
  readonly facesheetThicknessMM: number;
  /** Core thickness t_c (mm). */
  readonly coreThicknessMM: number;
  /** Total applied transverse load P (N; for UDL, total load q*L). */
  readonly totalLoadN: number;
  /** Facesheet Young's modulus E_f (MPa). */
  readonly facesheetModulusMPa: number;
  /** Facesheet Poisson's ratio nu_f (default 0.30). */
  readonly facesheetPoisson?: number;
  /** Facesheet ultimate / yield strength sigma_f_ult (MPa). */
  readonly facesheetStrengthMPa: number;
  /** Core transverse shear modulus G_c (MPa). */
  readonly coreShearModulusMPa: number;
  /** Core out-of-plane compressive modulus E_cz (MPa, used for wrinkling). */
  readonly coreFlatwiseModulusMPa: number;
  /** Core ultimate transverse shear strength tau_c_ult (MPa). */
  readonly coreShearStrengthMPa: number;
  /** Optional honeycomb cell size s (mm) for intracellular dimpling check. */
  readonly honeycombCellSizeMM?: number;
}

export interface SandwichPanelResult {
  readonly totalThicknessMM: number;
  readonly centroidDistanceMM: number;
  readonly flexuralRigidityNmm2: number;
  readonly shearRigidityN: number;
  readonly maxBendingMomentNmm: number;
  readonly maxShearForceN: number;
  readonly bendingDeflectionMM: number;
  readonly shearDeflectionMM: number;
  readonly totalDeflectionMM: number;
  readonly shearDeflectionFraction: number;
  readonly facesheetStressMPa: number;
  readonly coreShearStressMPa: number;
  readonly wrinklingStressMPa: number;
  readonly dimplingStressMPa: number | null;
  readonly crimpingStressMPa: number;
  readonly safetyFactors: Readonly<Record<SandwichFailureMode, number>>;
  readonly governingFailureMode: SandwichFailureMode;
  readonly minSafetyFactor: number;
  readonly passesAllModes: boolean;
}

export function evaluateCompositeSandwichPanel(
  input: SandwichPanelInput,
): SandwichPanelResult {
  const L = input.spanMM;
  const b = input.widthMM;
  const tf = input.facesheetThicknessMM;
  const tc = input.coreThicknessMM;
  const P = input.totalLoadN;
  const Ef = input.facesheetModulusMPa;
  const nuF = input.facesheetPoisson ?? 0.3;
  const sigFult = input.facesheetStrengthMPa;
  const Gc = input.coreShearModulusMPa;
  const Ecz = input.coreFlatwiseModulusMPa;
  const tauCult = input.coreShearStrengthMPa;

  if (L <= 0 || b <= 0 || tf <= 0 || tc <= 0) {
    throw new Error('spanMM, widthMM, facesheetThicknessMM, and coreThicknessMM must be positive');
  }
  if (P <= 0) throw new Error('totalLoadN must be positive');
  if (Ef <= 0 || sigFult <= 0 || Gc <= 0 || Ecz <= 0 || tauCult <= 0) {
    throw new Error('material moduli and strengths must be positive');
  }
  if (nuF <= 0 || nuF >= 0.5) throw new Error('facesheetPoisson must be in (0, 0.5)');

  const d = tc + tf;
  const totalThicknessMM = tc + 2 * tf;

  // Flexural rigidity D (N·mm^2) & core transverse shear rigidity U (N)
  const D = (Ef * b * tf * d * d) / 2 + (Ef * b * tf * tf * tf) / 6;
  const U = (Gc * b * d * d) / tc;

  let maxM: number;
  let maxV: number;
  let deltaB: number;
  let deltaS: number;

  if (input.loadCase === 'simply-supported-center') {
    maxM = (P * L) / 4;
    maxV = P / 2;
    deltaB = (P * L * L * L) / (48 * D);
    deltaS = (P * L) / (4 * U);
  } else if (input.loadCase === 'simply-supported-udl') {
    maxM = (P * L) / 8;
    maxV = P / 2;
    deltaB = (5 * P * L * L * L) / (384 * D);
    deltaS = (P * L) / (8 * U);
  } else {
    // cantilever-tip
    maxM = P * L;
    maxV = P;
    deltaB = (P * L * L * L) / (3 * D);
    deltaS = (P * L) / U;
  }

  const totalDeflectionMM = deltaB + deltaS;
  const shearDeflectionFraction = totalDeflectionMM > 0 ? deltaS / totalDeflectionMM : 0;

  const facesheetStressMPa = maxM / (b * tf * d);
  const coreShearStressMPa = maxV / (b * d);

  // Failure mode critical stresses (MPa)
  // 1. Hoff / Plantema facesheet wrinkling
  const wrinklingStressMPa = 0.5 * Math.cbrt(Ef * Ecz * Gc);
  // 2. Intracellular dimpling (honeycomb core)
  let dimplingStressMPa: number | null = null;
  if (input.honeycombCellSizeMM !== undefined) {
    if (input.honeycombCellSizeMM <= 0) throw new Error('honeycombCellSizeMM must be positive');
    dimplingStressMPa =
      ((2 * Ef) / (1 - nuF * nuF)) * Math.pow(tf / input.honeycombCellSizeMM, 2);
  }
  // 3. Core shear crimping critical compressive facesheet stress
  const crimpingStressMPa = (tc * Gc) / (2 * tf);

  const safetyFactors: Record<SandwichFailureMode, number> = {
    'facesheet-strength': sigFult / facesheetStressMPa,
    'core-shear': tauCult / coreShearStressMPa,
    'facesheet-wrinkling': wrinklingStressMPa / facesheetStressMPa,
    'intracellular-dimpling':
      dimplingStressMPa !== null ? dimplingStressMPa / facesheetStressMPa : Infinity,
    'shear-crimping': crimpingStressMPa / facesheetStressMPa,
  };

  let governingFailureMode: SandwichFailureMode = 'facesheet-strength';
  let minSafetyFactor = Infinity;
  for (const mode of Object.keys(safetyFactors) as SandwichFailureMode[]) {
    const sf = safetyFactors[mode];
    if (sf < minSafetyFactor) {
      minSafetyFactor = sf;
      governingFailureMode = mode;
    }
  }

  return {
    totalThicknessMM,
    centroidDistanceMM: d,
    flexuralRigidityNmm2: D,
    shearRigidityN: U,
    maxBendingMomentNmm: maxM,
    maxShearForceN: maxV,
    bendingDeflectionMM: deltaB,
    shearDeflectionMM: deltaS,
    totalDeflectionMM,
    shearDeflectionFraction,
    facesheetStressMPa,
    coreShearStressMPa,
    wrinklingStressMPa,
    dimplingStressMPa,
    crimpingStressMPa,
    safetyFactors,
    governingFailureMode,
    minSafetyFactor,
    passesAllModes: minSafetyFactor >= 1.5,
  };
}
