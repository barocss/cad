// #1581: Composite Carbon-Fiber Ply Layup, Classical Laminate Theory (ABD) & Kinematic Draping Shear Wrinkle Analysis

export interface CompositePlySpec {
  readonly plyId: string;
  readonly angleDeg: number;
  readonly thicknessMM: number;
  /** Orthotropic lamina properties (MPa): E1, E2, G12, nu12 */
  readonly e1MPa?: number;
  readonly e2MPa?: number;
  readonly g12MPa?: number;
  readonly nu12?: number;
}

export interface LaminateStiffnessSummary {
  readonly plyCount: number;
  readonly totalThicknessMM: number;
  readonly effectiveExMPa: number;
  readonly effectiveEyMPa: number;
  readonly effectiveGxyMPa: number;
  readonly symmetric: boolean;
}

export interface DrapingWrinkleReport {
  readonly maxShearAngleDeg: number;
  readonly lockAngleDeg: number;
  readonly wrinkledCellCount: number;
  readonly drapingFeasible: boolean;
}

/**
 * Evaluates Classical Laminate Theory (CLT) in-plane membrane stiffness `[A]` matrix
 * and effective orthotropic laminate moduli `(Ex, Ey, Gxy)` for a composite ply stack.
 */
export function evaluateCompositeLaminateClt(plies: readonly CompositePlySpec[]): LaminateStiffnessSummary {
  if (!plies.length) throw new Error('Composite laminate requires at least one ply');
  let A11 = 0, A12 = 0, A22 = 0, A66 = 0;
  let totalT = 0;

  for (const ply of plies) {
    const E1 = ply.e1MPa ?? 135_000;
    const E2 = ply.e2MPa ?? 10_000;
    const G12 = ply.g12MPa ?? 5_000;
    const nu12 = ply.nu12 ?? 0.3;
    const nu21 = (nu12 * E2) / E1;
    const denom = 1 - nu12 * nu21;
    const Q11 = E1 / denom;
    const Q22 = E2 / denom;
    const Q12 = (nu12 * E2) / denom;
    const Q66 = G12;

    const th = (ply.angleDeg * Math.PI) / 180;
    const c = Math.cos(th), s = Math.sin(th);
    const c2 = c * c, s2 = s * s, c4 = c2 * c2, s4 = s2 * s2;

    const Qbar11 = Q11 * c4 + 2 * (Q12 + 2 * Q66) * s2 * c2 + Q22 * s4;
    const Qbar22 = Q11 * s4 + 2 * (Q12 + 2 * Q66) * s2 * c2 + Q22 * c4;
    const Qbar12 = (Q11 + Q22 - 4 * Q66) * s2 * c2 + Q12 * (c4 + s4);
    const Qbar66 = (Q11 + Q22 - 2 * Q12 - 2 * Q66) * s2 * c2 + Q66 * (c4 + s4);

    A11 += Qbar11 * ply.thicknessMM;
    A22 += Qbar22 * ply.thicknessMM;
    A12 += Qbar12 * ply.thicknessMM;
    A66 += Qbar66 * ply.thicknessMM;
    totalT += ply.thicknessMM;
  }

  let symmetric = true;
  for (let i = 0; i < Math.floor(plies.length / 2); i++) {
    const a = plies[i], b = plies[plies.length - 1 - i];
    if (Math.abs(a.angleDeg - b.angleDeg) > 1e-6 || Math.abs(a.thicknessMM - b.thicknessMM) > 1e-6) {
      symmetric = false;
      break;
    }
  }

  const det = Math.max(1e-9, A11 * A22 - A12 * A12);
  const effectiveExMPa = Math.round((det / (A22 * totalT)) * 10) / 10;
  const effectiveEyMPa = Math.round((det / (A11 * totalT)) * 10) / 10;
  const effectiveGxyMPa = Math.round((A66 / totalT) * 10) / 10;

  return {
    plyCount: plies.length,
    totalThicknessMM: Math.round(totalT * 1e3) / 1e3,
    effectiveExMPa,
    effectiveEyMPa,
    effectiveGxyMPa,
    symmetric,
  };
}

/**
 * Evaluates kinematic pin-jointed fiber draping shear angles over a doubly-curved patch
 * and flags cells exceeding the woven carbon-fiber locking angle (default 35 deg).
 */
export function analyzeKinematicDrapingShear(
  gaussianCurvatureSamples: readonly number[],
  patchPatchAreaMM2: number,
  lockAngleDeg = 35,
): DrapingWrinkleReport {
  let maxShear = 0;
  let wrinkled = 0;
  for (const K of gaussianCurvatureSamples) {
    // Gauss-Bonnet holonomy approximation for woven trellis shear angle
    const shearRad = Math.min(Math.PI * 0.49, Math.abs(K) * patchPatchAreaMM2);
    const shearDeg = (shearRad * 180) / Math.PI;
    if (shearDeg > maxShear) maxShear = shearDeg;
    if (shearDeg > lockAngleDeg) wrinkled++;
  }
  return {
    maxShearAngleDeg: Math.round(maxShear * 1e2) / 1e2,
    lockAngleDeg,
    wrinkledCellCount: wrinkled,
    drapingFeasible: wrinkled === 0,
  };
}
