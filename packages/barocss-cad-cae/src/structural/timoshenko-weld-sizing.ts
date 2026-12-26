export type WeldDesignCode = 'AISC_360_22' | 'EUROCODE_3' | 'AWS_D1_1';

export interface TimoshenkoBeamProperties {
  /** Member length L (mm). */
  readonly length: number;
  /** Young's modulus E (MPa). */
  readonly modulusE: number;
  /** Shear modulus G (MPa). */
  readonly shearModulusG: number;
  /** Cross-sectional area A (mm^2). */
  readonly area: number;
  /** Second moment of area about local y-axis Iy (mm^4). */
  readonly inertiaY: number;
  /** Second moment of area about local z-axis Iz (mm^4). */
  readonly inertiaZ: number;
  /** Torsional constant J (mm^4). */
  readonly torsionJ: number;
  /** Timoshenko shear correction factor kappa (default 5/6 for rectangle). */
  readonly shearFactor?: number;
}

export interface MemberUtilizationInput {
  readonly axialForceN: number;
  readonly axialCapacityN: number;
  readonly bendingMomentNmm: number;
  readonly bendingCapacityNmm: number;
  readonly torsionNmm?: number;
  readonly torsionCapacityNmm?: number;
}

export interface MemberUtilizationResult {
  /** Combined linear interaction utilization ratio. */
  readonly ratio: number;
  /** Clamped utilization ratio in [0, 1] for color mapping. */
  readonly clamped: number;
  /** RGB inspection color in [0, 1] (blue -> green -> yellow -> red). */
  readonly colorRgb: readonly [number, number, number];
}

export interface FilletWeldSizingInput {
  readonly code: WeldDesignCode;
  /** Resultant shear/tension force on the weld group (N). */
  readonly forceN: number;
  /** Total effective weld length (mm). */
  readonly weldLengthMm: number;
  /** Electrode tensile strength F_EXX (MPa), used by AISC 360-22 and AWS D1.1 (default 490 MPa / E70). */
  readonly electrodeStrengthMpa?: number;
  /** Base metal ultimate tensile strength f_u (MPa), used by Eurocode 3 (default 430 MPa / S275). */
  readonly baseMetalFuMpa?: number;
  /** Eurocode 3 correlation factor beta_w (default 0.85 for S275). */
  readonly betaW?: number;
  /** Eurocode 3 partial safety factor gamma_M2 (default 1.25). */
  readonly gammaM2?: number;
}

export interface FilletWeldSizingResult {
  readonly code: WeldDesignCode;
  /** Design weld shear capacity stress (MPa). */
  readonly designStrengthMpa: number;
  /** Required effective throat thickness a (mm). */
  readonly throatThicknessMm: number;
  /** Equivalent equal-leg fillet weld size w = a * sqrt(2) (mm). */
  readonly legSizeMm: number;
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes dimensionless Timoshenko shear deformation parameters (phiY, phiZ).
 * As phi -> 0 the formulation reduces smoothly to Euler-Bernoulli beam theory.
 */
export function computeTimoshenkoShearParameters(
  props: TimoshenkoBeamProperties,
): { readonly phiY: number; readonly phiZ: number } {
  assertPositiveFinite(props.length, 'length');
  assertPositiveFinite(props.modulusE, 'modulusE');
  assertPositiveFinite(props.shearModulusG, 'shearModulusG');
  assertPositiveFinite(props.area, 'area');
  assertPositiveFinite(props.inertiaY, 'inertiaY');
  assertPositiveFinite(props.inertiaZ, 'inertiaZ');
  const kappa = props.shearFactor ?? 5 / 6;
  assertPositiveFinite(kappa, 'shearFactor');

  const denom = kappa * props.shearModulusG * props.area * props.length * props.length;
  return {
    phiY: (12 * props.modulusE * props.inertiaZ) / denom,
    phiZ: (12 * props.modulusE * props.inertiaY) / denom,
  };
}

/**
 * Builds the symmetric 12x12 local stiffness matrix (flat Float64Array, row-major)
 * for a 2-node, 6-DOF-per-node 3D Timoshenko beam element:
 * DOF order: [u1, v1, w1, rx1, ry1, rz1, u2, v2, w2, rx2, ry2, rz2].
 */
export function buildTimoshenkoBeamStiffness12x12(
  props: TimoshenkoBeamProperties,
): Float64Array {
  assertPositiveFinite(props.torsionJ, 'torsionJ');
  const { phiY, phiZ } = computeTimoshenkoShearParameters(props);
  const L = props.length;
  const L2 = L * L;
  const L3 = L2 * L;
  const E = props.modulusE;
  const G = props.shearModulusG;
  const A = props.area;
  const Iy = props.inertiaY;
  const Iz = props.inertiaZ;
  const J = props.torsionJ;

  const k = new Float64Array(144);
  const setSym = (i: number, j: number, v: number) => {
    k[i * 12 + j] = v;
    k[j * 12 + i] = v;
  };

  // Axial (DOFs 0, 6)
  const kAxial = (E * A) / L;
  setSym(0, 0, kAxial);
  setSym(6, 6, kAxial);
  setSym(0, 6, -kAxial);

  // Torsion (DOFs 3, 9)
  const kTors = (G * J) / L;
  setSym(3, 3, kTors);
  setSym(9, 9, kTors);
  setSym(3, 9, -kTors);

  // Bending in local x-y plane about z (DOFs 1, 5, 7, 11)
  const cz = (E * Iz) / (L3 * (1 + phiY));
  setSym(1, 1, 12 * cz);
  setSym(7, 7, 12 * cz);
  setSym(1, 7, -12 * cz);
  setSym(1, 5, 6 * L * cz);
  setSym(1, 11, 6 * L * cz);
  setSym(7, 5, -6 * L * cz);
  setSym(7, 11, -6 * L * cz);
  setSym(5, 5, (4 + phiY) * L2 * cz);
  setSym(11, 11, (4 + phiY) * L2 * cz);
  setSym(5, 11, (2 - phiY) * L2 * cz);

  // Bending in local x-z plane about y (DOFs 2, 4, 8, 10)
  const cy = (E * Iy) / (L3 * (1 + phiZ));
  setSym(2, 2, 12 * cy);
  setSym(8, 8, 12 * cy);
  setSym(2, 8, -12 * cy);
  setSym(2, 4, -6 * L * cy);
  setSym(2, 10, -6 * L * cy);
  setSym(8, 4, 6 * L * cy);
  setSym(8, 10, 6 * L * cy);
  setSym(4, 4, (4 + phiZ) * L2 * cy);
  setSym(10, 10, (4 + phiZ) * L2 * cy);
  setSym(4, 10, (2 - phiZ) * L2 * cy);

  return k;
}

/**
 * Computes combined axial/bending/torsion utilization ratio and RGB heat-map color (0..1).
 */
export function computeMemberUtilization(
  input: MemberUtilizationInput,
): MemberUtilizationResult {
  assertPositiveFinite(input.axialCapacityN, 'axialCapacityN');
  assertPositiveFinite(input.bendingCapacityNmm, 'bendingCapacityNmm');
  if (!Number.isFinite(input.axialForceN) || !Number.isFinite(input.bendingMomentNmm)) {
    throw new Error('Member forces must be finite numbers');
  }
  let ratio =
    Math.abs(input.axialForceN) / input.axialCapacityN +
    Math.abs(input.bendingMomentNmm) / input.bendingCapacityNmm;
  if (input.torsionNmm !== undefined) {
    assertPositiveFinite(input.torsionCapacityNmm ?? 0, 'torsionCapacityNmm');
    if (!Number.isFinite(input.torsionNmm)) {
      throw new Error('torsionNmm must be finite');
    }
    ratio += Math.abs(input.torsionNmm) / input.torsionCapacityNmm!;
  }
  const clamped = Math.max(0, Math.min(1, ratio));
  // Smooth blue -> green -> yellow -> red ramp
  const r = Math.max(0, Math.min(1, clamped * 2));
  const g = Math.max(0, Math.min(1, 2 - Math.abs(clamped * 2 - 1) * 2));
  const b = Math.max(0, Math.min(1, (1 - clamped) * 2));
  return { ratio, clamped, colorRgb: [r, g, b] };
}

/**
 * Sizes required fillet-weld effective throat thickness and equal-leg size
 * per AISC 360-22 (LRFD), Eurocode 3 (EN 1993-1-8), or AWS D1.1 (ASD).
 */
export function sizeFilletWeld(input: FilletWeldSizingInput): FilletWeldSizingResult {
  if (!Number.isFinite(input.forceN) || input.forceN < 0) {
    throw new Error('forceN must be a non-negative finite number');
  }
  assertPositiveFinite(input.weldLengthMm, 'weldLengthMm');

  let designStrengthMpa: number;
  if (input.code === 'AISC_360_22') {
    const fExx = input.electrodeStrengthMpa ?? 490;
    assertPositiveFinite(fExx, 'electrodeStrengthMpa');
    designStrengthMpa = 0.75 * 0.6 * fExx;
  } else if (input.code === 'EUROCODE_3') {
    const fu = input.baseMetalFuMpa ?? 430;
    const betaW = input.betaW ?? 0.85;
    const gammaM2 = input.gammaM2 ?? 1.25;
    assertPositiveFinite(fu, 'baseMetalFuMpa');
    assertPositiveFinite(betaW, 'betaW');
    assertPositiveFinite(gammaM2, 'gammaM2');
    designStrengthMpa = fu / (betaW * gammaM2 * Math.sqrt(3));
  } else if (input.code === 'AWS_D1_1') {
    const fExx = input.electrodeStrengthMpa ?? 490;
    assertPositiveFinite(fExx, 'electrodeStrengthMpa');
    designStrengthMpa = 0.3 * fExx;
  } else {
    throw new RangeError(
      `Unsupported weld design code "${String(input.code)}"; expected one of AISC_360_22, EUROCODE_3, AWS_D1_1`,
    );
  }

  const throatThicknessMm = input.forceN / (designStrengthMpa * input.weldLengthMm);
  return {
    code: input.code,
    designStrengthMpa,
    throatThicknessMm,
    legSizeMm: throatThicknessMm * Math.SQRT2,
  };
}
