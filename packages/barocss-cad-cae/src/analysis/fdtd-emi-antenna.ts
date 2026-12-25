// #1585: 1D/3D Yee-Grid FDTD Electromagnetic Shielding & 3D Antenna Radiation Pattern

import { assertAllFiniteFields, assertFiniteRange, assertIntegerRange, assertNonNegative, assertPositive } from '../internal/validation.js';

const MAX_FDTD_GRID_CELLS = 100_000;
const MAX_FDTD_STEPS = 100_000;

export interface FdtdShieldingSpec {
  readonly gridCells: number;
  readonly cellSizeMM: number;
  readonly steps: number;
  readonly shieldStartCell: number;
  readonly shieldEndCell: number;
  /** Electrical conductivity sigma in S/m (e.g. aluminum ~3.5e7, conductive ABS ~100). */
  readonly shieldConductivitySPerM: number;
  readonly sourceFrequencyGHz: number;
}

export interface FdtdShieldingResult {
  readonly peakIncidentFieldVPerM: number;
  readonly peakTransmittedFieldVPerM: number;
  readonly shieldingEffectivenessDb: number;
  readonly timeStepPs: number;
}

export interface DipoleAntennaPatternSample {
  readonly thetaDeg: number;
  readonly normalizedGain: number;
  readonly gainDbi: number;
}

/**
 * Runs a Courant-stable 1D Yee-grid FDTD Maxwell solver (`Ez`, `Hy`) through a lossy conductive
 * enclosure wall and computes electromagnetic shielding effectiveness in dB.
 */
export function simulateFdtdEmiShielding(spec: FdtdShieldingSpec): FdtdShieldingResult {
  assertAllFiniteFields(spec, 'simulateFdtdEmiShielding');
  assertIntegerRange(spec.gridCells, 'gridCells', 1, MAX_FDTD_GRID_CELLS);
  assertIntegerRange(spec.steps, 'steps', 1, MAX_FDTD_STEPS);
  assertPositive(spec.cellSizeMM, 'cellSizeMM');
  assertPositive(spec.sourceFrequencyGHz, 'sourceFrequencyGHz');
  assertNonNegative(spec.shieldConductivitySPerM, 'shieldConductivitySPerM');
  assertIntegerRange(spec.shieldStartCell, 'shieldStartCell', 0, Math.max(32, spec.gridCells) - 1);
  assertIntegerRange(spec.shieldEndCell, 'shieldEndCell', spec.shieldStartCell, Math.max(32, spec.gridCells) - 1);
  const c0 = 2.99792458e8;
  const eps0 = 8.854187817e-12;
  const mu0 = 4 * Math.PI * 1e-7;
  const dz = spec.cellSizeMM * 1e-3;
  const courantS = 0.5;
  const dt = (courantS * dz) / c0; // Courant factor S = 0.5
  const murCoeff = (courantS - 1) / (courantS + 1); // -1/3 for S = 0.5

  // Pad the internal FDTD domain so srcCell < shieldStart <= shieldEnd < probeOut < N - 1 always holds (#5180).
  const padLeft = Math.max(0, 6 - spec.shieldStartCell);
  const shieldStart = spec.shieldStartCell + padLeft;
  const shieldEnd = spec.shieldEndCell + padLeft;
  const N = Math.max(32, spec.gridCells + padLeft, shieldEnd + 8);
  const srcCell = Math.max(2, Math.floor(shieldStart * 0.4));
  const probeOut = shieldEnd + 4;
  const omega = 2 * Math.PI * spec.sourceFrequencyGHz * 1e9;

  const runGrid = (withShield: boolean): number => {
    const Ez = new Float64Array(N);
    const Hy = new Float64Array(N);
    const ca = new Float64Array(N).fill(1);
    const cb = new Float64Array(N).fill(dt / (eps0 * dz));
    const db = dt / (mu0 * dz);

    if (withShield) {
      for (let i = shieldStart; i <= shieldEnd && i < N; i++) {
        const loss = (spec.shieldConductivitySPerM * dt) / (2 * eps0);
        ca[i] = (1 - loss) / (1 + loss);
        cb[i] = (dt / (eps0 * dz)) / (1 + loss);
      }
    }

    let peakAtProbe = 0;
    for (let n = 0; n < spec.steps; n++) {
      // Update Hy
      for (let i = 0; i < N - 1; i++) {
        Hy[i] += db * (Ez[i + 1] - Ez[i]);
      }

      // Snapshot boundary fields before Ez update for true Mur 1st-order ABC
      const ez0Prev = Ez[0];
      const ez1Prev = Ez[1];
      const ezN2Prev = Ez[N - 2];
      const ezN1Prev = Ez[N - 1];

      // Update interior Ez
      for (let i = 1; i < N - 1; i++) {
        Ez[i] = ca[i] * Ez[i] + cb[i] * (Hy[i] - Hy[i - 1]);
      }
      // Soft sinusoidal + Gaussian envelope source
      const t = n * dt;
      const env = Math.min(1, n / 20);
      Ez[srcCell] += env * Math.sin(omega * t);

      // True Mur 1st-order absorbing boundary condition (S = c0 * dt / dz = 0.5)
      Ez[0] = ez1Prev + murCoeff * (Ez[1] - ez0Prev);
      Ez[N - 1] = ezN2Prev + murCoeff * (Ez[N - 2] - ezN1Prev);

      // Matched-probe sampling: both free-space reference and shielded runs sample probeOut
      const sample = Math.abs(Ez[probeOut]);
      if (sample > peakAtProbe) peakAtProbe = sample;
    }
    return peakAtProbe;
  };

  const peakIncident = Math.max(1e-12, runGrid(false));
  const peakTransmitted = Math.max(1e-12, runGrid(true));
  const seDb = Math.max(0, 20 * Math.log10(peakIncident / peakTransmitted));

  return {
    peakIncidentFieldVPerM: Math.round(peakIncident * 1e6) / 1e6,
    peakTransmittedFieldVPerM: Math.round(peakTransmitted * 1e6) / 1e6,
    shieldingEffectivenessDb: Math.round(seDb * 1e2) / 1e2,
    timeStepPs: Math.round(dt * 1e12 * 1e4) / 1e4,
  };
}

/**
 * Evaluates a half-wave dipole 3D far-field radiation pattern across elevation angle theta in [0, 180] deg.
 */
export function evaluateHalfWaveDipolePattern(stepDeg = 15): readonly DipoleAntennaPatternSample[] {
  assertFiniteRange(stepDeg, 'stepDeg', 0.1, 180);
  const out: DipoleAntennaPatternSample[] = [];
  const maxDirectivityLinear = 1.6409; // 2.15 dBi
  for (let deg = 0; deg <= 180; deg += stepDeg) {
    const th = (deg * Math.PI) / 180;
    const sinT = Math.sin(th);
    const f = sinT < 1e-6 ? 0 : Math.abs(Math.cos(0.5 * Math.PI * Math.cos(th)) / sinT);
    const gainLin = maxDirectivityLinear * f * f;
    const gainDbi = gainLin > 1e-9 ? 10 * Math.log10(gainLin) : -90;
    out.push({
      thetaDeg: deg,
      normalizedGain: Math.round(f * f * 1e4) / 1e4,
      gainDbi: Math.round(gainDbi * 1e2) / 1e2,
    });
  }
  return out;
}
