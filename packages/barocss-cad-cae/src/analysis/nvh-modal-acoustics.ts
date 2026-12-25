// #1586: NVH Modal Analysis & Acoustic Sound Radiation Solver

import { assertFinite, assertPositive } from '../internal/validation.js';

export interface ModalModeResult {
  readonly modeIndex: number;
  readonly frequencyHz: number;
  readonly omegaRadPerS: number;
  readonly modeShape: readonly number[];
  readonly acousticPowerW: number;
  readonly soundPowerLevelDb: number;
}

export interface ModalAnalysisResult {
  readonly modes: readonly ModalModeResult[];
  readonly fundamentalHz: number;
}

/**
 * Solves the symmetric generalized structural eigenproblem `K * phi = omega^2 * M * phi`
 * for a lumped-mass stiffness system via Cholesky/diagonal mass normalization + Jacobi eigensolver,
 * then estimates acoustic radiation power for each vibration mode.
 */
export function solveStructuralModalNvh(
  stiffnessK: readonly (readonly number[])[],
  massDiagKg: readonly number[],
  options: { readonly radiatingAreaM2?: number; readonly radiationEfficiency?: number; readonly refVelocityMPerS?: number } = {},
): ModalAnalysisResult {
  const n = massDiagKg.length;
  if (n === 0 || stiffnessK.length !== n) {
    throw new RangeError('Invalid stiffness/mass matrix dimensions');
  }
  for (let i = 0; i < n; i++) {
    assertPositive(massDiagKg[i], `massDiagKg[${i}]`);
    const row = stiffnessK[i];
    if (!Array.isArray(row) || row.length !== n) {
      throw new RangeError(`stiffnessK row ${i} must have length ${n} (got ${Array.isArray(row) ? row.length : typeof row})`);
    }
    for (let j = 0; j < n; j++) {
      assertFinite(row[j], `stiffnessK[${i}][${j}]`);
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const kij = stiffnessK[i][j];
      const kji = stiffnessK[j][i];
      const tol = 1e-6 * Math.max(1, Math.abs(kij), Math.abs(kji));
      if (Math.abs(kij - kji) > tol) {
        throw new RangeError(
          `stiffnessK must be symmetric: K[${i}][${j}]=${kij} !== K[${j}][${i}]=${kji}`,
        );
      }
    }
  }

  const area = options.radiatingAreaM2 ?? 0.05;
  const sigmaRad = options.radiationEfficiency ?? 0.5;
  const vRef = options.refVelocityMPerS ?? 0.01;
  assertPositive(area, 'options.radiatingAreaM2');
  assertPositive(sigmaRad, 'options.radiationEfficiency');
  assertPositive(vRef, 'options.refVelocityMPerS');

  // Form mass-normalized symmetric matrix A = M^{-1/2} K M^{-1/2}
  const invSqrtM = massDiagKg.map(m => 1 / Math.sqrt(m));
  const A = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => 0.5 * (stiffnessK[i][j] + stiffnessK[j][i]) * invSqrtM[i] * invSqrtM[j]),
  );
  const V: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j): number => (i === j ? 1 : 0)),
  );

  // Cyclic Jacobi eigensolver
  for (let sweep = 0; sweep < 40; sweep++) {
    let maxOff = 0;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = A[p][q];
        if (Math.abs(apq) <= 1e-12) continue;
        if (Math.abs(apq) > maxOff) maxOff = Math.abs(apq);
        const phi = 0.5 * Math.atan2(2 * apq, A[q][q] - A[p][p]);
        const c = Math.cos(phi), s = Math.sin(phi);
        const app = c * c * A[p][p] - 2 * s * c * apq + s * s * A[q][q];
        const aqq = s * s * A[p][p] + 2 * s * c * apq + c * c * A[q][q];
        A[p][p] = app; A[q][q] = aqq; A[p][q] = 0; A[q][p] = 0;
        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue;
          const arp = c * A[r][p] - s * A[r][q];
          const arq = s * A[r][p] + c * A[r][q];
          A[r][p] = arp; A[p][r] = arp;
          A[r][q] = arq; A[q][r] = arq;
        }
        for (let r = 0; r < n; r++) {
          const vrp = c * V[r][p] - s * V[r][q];
          const vrq = s * V[r][p] + c * V[r][q];
          V[r][p] = vrp; V[r][q] = vrq;
        }
      }
    }
    if (maxOff < 1e-11) break;
  }

  const rhoAir = 1.225;
  const cAir = 343;

  const rawModes = Array.from({ length: n }, (_, k) => {
    const lambda = Math.max(0, A[k][k]);
    const omega = Math.sqrt(lambda);
    const freqHz = omega / (2 * Math.PI);
    const shape = Array.from({ length: n }, (_, i) => V[i][k] * invSqrtM[i]);
    const maxAmp = Math.max(1e-12, ...shape.map(Math.abs));
    const normShape = shape.map(v => Math.round((v / maxAmp) * 1e4) / 1e4);
    const meanSqVel = (vRef * vRef) * (normShape.reduce((s, v) => s + v * v, 0) / n);
    const acousticPowerW = rhoAir * cAir * area * sigmaRad * meanSqVel;
    const swlDb = acousticPowerW > 1e-15 ? 10 * Math.log10(acousticPowerW / 1e-12) : 0;
    return {
      omegaRadPerS: Math.round(omega * 1e3) / 1e3,
      frequencyHz: Math.round(freqHz * 1e3) / 1e3,
      modeShape: normShape,
      acousticPowerW,
      soundPowerLevelDb: Math.round(swlDb * 1e2) / 1e2,
    };
  }).sort((a, b) => a.frequencyHz - b.frequencyHz);

  const modes: ModalModeResult[] = rawModes.map((m, idx) => ({ modeIndex: idx + 1, ...m }));
  return { modes, fundamentalHz: modes[0]?.frequencyHz ?? 0 };
}
