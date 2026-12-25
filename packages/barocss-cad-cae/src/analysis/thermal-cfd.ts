// #1572: 3D Steady-State & Transient Thermal Conduction + 2D D2Q9 Lattice Boltzmann (LBM) Fluid CFD Solver
// Includes engineering thermal materials DB, Dirichlet/Convective/Heat-Source 3D conduction,
// D2Q9 BGK incompressible flow with Zou-He inlet, bounce-back obstacles, momentum-exchange drag/lift,
// and WebGPU WGSL LBM compute kernel generation.

import {
  assertFinite,
  assertFiniteRange,
  assertIntegerRange,
  assertOwnKey,
  assertPositive,
} from '../internal/validation.js';

const MAX_THERMAL_AXIS_CELLS = 256;
const MAX_THERMAL_TOTAL_CELLS = 500_000;
const MAX_THERMAL_STEADY_ITERS = 100_000;
const MAX_THERMAL_TRANSIENT_STEPS = 200_000;
const MAX_LBM_AXIS_CELLS = 1_024;
const MAX_LBM_TOTAL_CELLS = 250_000;
const MAX_LBM_STEPS = 50_000;

export type ThermalVec3 = readonly [number, number, number];

export type ThermalMaterialId =
  | 'copper'
  | 'aluminum-6061'
  | 'steel-a36'
  | 'stainless-304'
  | 'abs'
  | 'fr4';

export interface ThermalMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Thermal conductivity k in W/(m*K). */
  readonly conductivityWPerMK: number;
  /** Mass density in kg/m^3. */
  readonly densityKgPerM3: number;
  /** Specific heat capacity cp in J/(kg*K). */
  readonly specificHeatJPerKgK: number;
}

export const THERMAL_MATERIALS: Readonly<Record<ThermalMaterialId, ThermalMaterialSpec>> = {
  copper: {
    id: 'copper',
    name: 'Copper C110',
    conductivityWPerMK: 398,
    densityKgPerM3: 8960,
    specificHeatJPerKgK: 385,
  },
  'aluminum-6061': {
    id: 'aluminum-6061',
    name: 'Aluminum 6061-T6',
    conductivityWPerMK: 167,
    densityKgPerM3: 2700,
    specificHeatJPerKgK: 896,
  },
  'steel-a36': {
    id: 'steel-a36',
    name: 'Structural Steel A36',
    conductivityWPerMK: 50,
    densityKgPerM3: 7850,
    specificHeatJPerKgK: 486,
  },
  'stainless-304': {
    id: 'stainless-304',
    name: 'Stainless Steel 304',
    conductivityWPerMK: 16.2,
    densityKgPerM3: 8000,
    specificHeatJPerKgK: 500,
  },
  abs: {
    id: 'abs',
    name: 'ABS Thermoplastic',
    conductivityWPerMK: 0.20,
    densityKgPerM3: 1040,
    specificHeatJPerKgK: 1400,
  },
  fr4: {
    id: 'fr4',
    name: 'FR-4 PCB Substrate',
    conductivityWPerMK: 0.30,
    densityKgPerM3: 1850,
    specificHeatJPerKgK: 1100,
  },
};

export type ThermalBoundaryFace = 'minX' | 'maxX' | 'minY' | 'maxY' | 'minZ' | 'maxZ';

export type ThermalFaceBoundaryCondition =
  | { readonly kind: 'fixed-temp'; readonly tempC: number }
  | { readonly kind: 'convection'; readonly hWPerM2K: number; readonly ambientTempC: number }
  | { readonly kind: 'heat-flux'; readonly fluxWPerM2: number }
  | { readonly kind: 'insulated' };

export interface ThermalHeatSourceBox {
  /** Sub-box region [min, max] in mm inside domain bounds. */
  readonly boundsMM: readonly [ThermalVec3, ThermalVec3];
  /** Total thermal power deposited inside this region in Watts (W). */
  readonly powerW: number;
}

export interface ThermalConductionInput {
  readonly boundsMM: readonly [ThermalVec3, ThermalVec3];
  /** Grid cell counts [nx, ny, nz] (minimum 2 per axis). */
  readonly resolution: readonly [number, number, number];
  readonly material: ThermalMaterialId | ThermalMaterialSpec;
  readonly boundaries: Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>>;
  /** Optional uniform volumetric heat generation in W/m^3. */
  readonly volumetricHeatWPerM3?: number;
  /** Optional localized heat-source boxes (e.g. IC packages, heaters). */
  readonly heatSources?: readonly ThermalHeatSourceBox[];
  /** Solve mode: 'steady' (Matrix-Free Jacobi-PCG) or 'transient' (explicit stability-guarded time marching). */
  readonly mode?: 'steady' | 'transient';
  /** Initial uniform temperature in °C (default: 25°C). */
  readonly initialTempC?: number;
  /** Simulation duration in seconds for transient mode (default: 1.0 s). */
  readonly durationSec?: number;
  /** Steady-state convergence tolerance in °C (default: 1e-5°C). */
  readonly toleranceC?: number;
  /** Maximum steady-state iterations (default: 5000). */
  readonly maxIterations?: number;
}

export interface ThermalConductionResult {
  readonly mode: 'steady' | 'transient';
  readonly resolution: readonly [number, number, number];
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxResidualC: number;
  readonly simulatedTimeSec: number;
  readonly temperaturesC: Float64Array;
  readonly heatFluxMagWPerM2: Float64Array;
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly meanTempC: number;
  readonly maxHeatFluxWPerM2: number;
  readonly totalHeatGenerationW: number;
}

/**
 * Solves 3D steady-state (Matrix-Free Jacobi-PCG) or transient heat conduction on a Cartesian finite-volume grid
 * with Dirichlet fixed-temperature, Robin convective cooling, Neumann heat-flux, and volumetric heat sources.
 */
export function solveThermalConduction3D(input: ThermalConductionInput): ThermalConductionResult {
  const mat =
    typeof input.material === 'string'
      ? assertOwnKey(THERMAL_MATERIALS, input.material, 'material')
      : input.material;
  assertPositive(mat.conductivityWPerMK, 'material.conductivityWPerMK');
  assertPositive(mat.densityKgPerM3, 'material.densityKgPerM3');
  assertPositive(mat.specificHeatJPerKgK, 'material.specificHeatJPerKgK');
  const [bMin, bMax] = input.boundsMM;
  assertIntegerRange(input.resolution[0], 'resolution[0]', 2, MAX_THERMAL_AXIS_CELLS);
  assertIntegerRange(input.resolution[1], 'resolution[1]', 2, MAX_THERMAL_AXIS_CELLS);
  assertIntegerRange(input.resolution[2], 'resolution[2]', 2, MAX_THERMAL_AXIS_CELLS);
  const nx = input.resolution[0];
  const ny = input.resolution[1];
  const nz = input.resolution[2];
  const nTotal = nx * ny * nz;
  if (nTotal > MAX_THERMAL_TOTAL_CELLS) {
    throw new RangeError(`Thermal grid exceeds maximum cell count (${nTotal} > ${MAX_THERMAL_TOTAL_CELLS})`);
  }
  if (input.volumetricHeatWPerM3 !== undefined) assertFinite(input.volumetricHeatWPerM3, 'volumetricHeatWPerM3');
  if (input.initialTempC !== undefined) assertFinite(input.initialTempC, 'initialTempC');
  if (input.toleranceC !== undefined) assertPositive(input.toleranceC, 'toleranceC');
  if (input.maxIterations !== undefined) assertIntegerRange(input.maxIterations, 'maxIterations', 1, MAX_THERMAL_STEADY_ITERS);
  if (input.durationSec !== undefined) assertPositive(input.durationSec, 'durationSec');

  const width = bMax.map((v, i) => v - bMin[i]);
  if (!width.every(v => Number.isFinite(v) && v > 0)) {
    throw new RangeError('Thermal domain bounds need three positive finite extents');
  }
  const [lx, ly, lz] = width.map(v => v * 1e-3);
  const dx = lx / nx;
  const dy = ly / ny;
  const dz = lz / nz;
  const cellVol = dx * dy * dz;

  const k = Math.max(1e-6, mat.conductivityWPerMK);
  const alpha = k / (mat.densityKgPerM3 * mat.specificHeatJPerKgK);
  const mode = input.mode ?? 'steady';
  const initT = input.initialTempC ?? 25;

  const idx = (ix: number, iy: number, iz: number) => (iz * ny + iy) * nx + ix;

  // Build volumetric heat generation field qDot (W/m^3)
  const qDot = new Float64Array(nTotal);
  if (input.volumetricHeatWPerM3) qDot.fill(input.volumetricHeatWPerM3);
  for (const [sourceIndex, src] of (input.heatSources ?? []).entries()) {
    const [sMin, sMax] = src.boundsMM;
    if (!Number.isFinite(src.powerW) || !sMin.every((v, axis) => (
      Number.isFinite(v) && Number.isFinite(sMax[axis])
      && v >= bMin[axis] && sMax[axis] <= bMax[axis] && sMax[axis] > v
    ))) {
      throw new RangeError(`Thermal heatSources[${sourceIndex}] needs finite power and positive bounds entirely inside the domain`);
    }
    const axes = [nx, ny, nz].map((count, axis) => {
      const stride = width[axis] / count;
      const first = Math.max(0, Math.floor((sMin[axis] - bMin[axis]) / stride));
      const last = Math.min(count - 1, Math.ceil((sMax[axis] - bMin[axis]) / stride) - 1);
      const overlaps: { cell: number; fraction: number }[] = [];
      let total = 0;
      for (let cell = first; cell <= last; cell++) {
        const lo = bMin[axis] + cell * stride;
        const hi = cell + 1 === count ? bMax[axis] : bMin[axis] + (cell + 1) * stride;
        const overlap = Math.min(sMax[axis], hi) - Math.max(sMin[axis], lo);
        if (overlap > 0) { overlaps.push({ cell, fraction: overlap }); total += overlap; }
      }
      if (!(total > 0)) throw new RangeError(`Thermal heatSources[${sourceIndex}] could not be mapped to mesh cells`);
      return overlaps.map(({ cell, fraction }) => ({ cell, fraction: fraction / total }));
    });
    for (const z of axes[2]) for (const y of axes[1]) for (const x of axes[0]) {
      const share = x.fraction * y.fraction * z.fraction;
      qDot[idx(x.cell, y.cell, z.cell)] += src.powerW * share / cellVol;
    }
  }

  let totalHeatGenerationW = 0;
  for (let i = 0; i < nTotal; i++) totalHeatGenerationW += qDot[i] * cellVol;

  const T = new Float64Array(nTotal).fill(initT);
  const bcMinX = input.boundaries.minX ?? { kind: 'insulated' };
  const bcMaxX = input.boundaries.maxX ?? { kind: 'insulated' };
  const bcMinY = input.boundaries.minY ?? { kind: 'insulated' };
  const bcMaxY = input.boundaries.maxY ?? { kind: 'insulated' };
  const bcMinZ = input.boundaries.minZ ?? { kind: 'insulated' };
  const bcMaxZ = input.boundaries.maxZ ?? { kind: 'insulated' };
  for (const [faceLabel, bc] of [
    ['minX', bcMinX], ['maxX', bcMaxX], ['minY', bcMinY], ['maxY', bcMaxY], ['minZ', bcMinZ], ['maxZ', bcMaxZ],
  ] as const) {
    if (bc.kind === 'fixed-temp' && !Number.isFinite(bc.tempC)) {
      throw new RangeError(`Thermal boundary ${faceLabel}: tempC must be finite (got ${String(bc.tempC)})`);
    }
    if (bc.kind === 'heat-flux' && !Number.isFinite(bc.fluxWPerM2)) {
      throw new RangeError(`Thermal boundary ${faceLabel}: fluxWPerM2 must be finite (got ${String(bc.fluxWPerM2)})`);
    }
    if (bc.kind === 'convection' && (!Number.isFinite(bc.hWPerM2K) || bc.hWPerM2K < 0 || !Number.isFinite(bc.ambientTempC))) {
      throw new RangeError(`Thermal boundary ${faceLabel}: convection requires finite hWPerM2K >= 0 and finite ambientTempC`);
    }
  }

  // Face conductances per unit volume: G_face = k / (d^2) for interior, 2k / d^2 for Dirichlet wall half-cell
  const gx = k / (dx * dx);
  const gy = k / (dy * dy);
  const gz = k / (dz * dz);

  const faceTerm = (
    bc: ThermalFaceBoundaryCondition,
    d: number,
    gInt: number,
  ): { coeff: number; rhs: number } => {
    switch (bc.kind) {
      case 'fixed-temp':
        // Half-cell conduction resistance d/2 -> effective conductance 2*k/d^2
        return { coeff: 2 * gInt, rhs: 2 * gInt * bc.tempC };
      case 'convection': {
        // Series resistance: half-cell conduction (d/(2k)) + convection (1/h)
        const hEff = 1 / (d / (2 * k) + 1 / Math.max(1e-6, bc.hWPerM2K));
        const gConv = hEff / d;
        return { coeff: gConv, rhs: gConv * bc.ambientTempC };
      }
      case 'heat-flux':
        return { coeff: 0, rhs: bc.fluxWPerM2 / d };
      case 'insulated':
      default:
        return { coeff: 0, rhs: 0 };
    }
  };

  let converged = false;
  let iterations = 0;
  let maxResidualC = 0;
  let simulatedTimeSec = 0;

  if (mode === 'steady') {
    const boundaries = [bcMinX, bcMaxX, bcMinY, bcMaxY, bcMinZ, bcMaxZ];
    if (!boundaries.some(bc => (bc.kind === 'fixed-temp' && Number.isFinite(bc.tempC))
      || (bc.kind === 'convection' && Number.isFinite(bc.hWPerM2K) && bc.hWPerM2K > 0 && Number.isFinite(bc.ambientTempC)))) {
      throw new RangeError('Thermal steady solve requires a temperature reference (fixed temperature or positive convection)');
    }
    const tol = Math.max(1e-10, input.toleranceC ?? 1e-5);
    const maxIter = Math.max(10, Math.floor(input.maxIterations ?? 5000));

    // Matrix-free SPD Jacobi-Preconditioned Conjugate Gradient (PCG) for A * T = b.
    // Converges rapidly even for low-Biot convective heat sinks (Bi << 1) where SOR stalls.
    const diag = new Float64Array(nTotal);
    const bVec = new Float64Array(nTotal);
    for (let iz = 0; iz < nz; iz++) {
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          const c = idx(ix, iy, iz);
          let aP = 0;
          let rhs = qDot[c];
          if (ix > 0) aP += gx; else { const f = faceTerm(bcMinX, dx, gx); aP += f.coeff; rhs += f.rhs; }
          if (ix < nx - 1) aP += gx; else { const f = faceTerm(bcMaxX, dx, gx); aP += f.coeff; rhs += f.rhs; }
          if (iy > 0) aP += gy; else { const f = faceTerm(bcMinY, dy, gy); aP += f.coeff; rhs += f.rhs; }
          if (iy < ny - 1) aP += gy; else { const f = faceTerm(bcMaxY, dy, gy); aP += f.coeff; rhs += f.rhs; }
          if (iz > 0) aP += gz; else { const f = faceTerm(bcMinZ, dz, gz); aP += f.coeff; rhs += f.rhs; }
          if (iz < nz - 1) aP += gz; else { const f = faceTerm(bcMaxZ, dz, gz); aP += f.coeff; rhs += f.rhs; }
          diag[c] = aP;
          bVec[c] = rhs;
        }
      }
    }

    const applyA = (x: Float64Array, y: Float64Array): void => {
      for (let iz = 0; iz < nz; iz++) {
        for (let iy = 0; iy < ny; iy++) {
          for (let ix = 0; ix < nx; ix++) {
            const c = idx(ix, iy, iz);
            let s = diag[c] * x[c];
            if (ix > 0) s -= gx * x[c - 1];
            if (ix < nx - 1) s -= gx * x[c + 1];
            if (iy > 0) s -= gy * x[c - nx];
            if (iy < ny - 1) s -= gy * x[c + nx];
            if (iz > 0) s -= gz * x[c - nx * ny];
            if (iz < nz - 1) s -= gz * x[c + nx * ny];
            y[c] = s;
          }
        }
      }
    };

    const r = new Float64Array(nTotal);
    const z = new Float64Array(nTotal);
    const p = new Float64Array(nTotal);
    const Ap = new Float64Array(nTotal);
    applyA(T, Ap);
    let rz = 0;
    let maxRes = 0;
    for (let i = 0; i < nTotal; i++) {
      r[i] = bVec[i] - Ap[i];
      const invD = diag[i] > 1e-18 ? 1 / diag[i] : 0;
      z[i] = r[i] * invD;
      p[i] = z[i];
      rz += r[i] * z[i];
      const errEst = Math.abs(z[i]);
      if (errEst > maxRes) maxRes = errEst;
    }
    maxResidualC = maxRes;
    if (maxRes <= tol) {
      converged = true;
    } else {
      for (let it = 1; it <= maxIter; it++) {
        iterations = it;
        applyA(p, Ap);
        let pAp = 0;
        for (let i = 0; i < nTotal; i++) pAp += p[i] * Ap[i];
        if (!(pAp > 1e-30)) break;
        const alpha = rz / pAp;
        let rzNext = 0;
        let maxStepC = 0;
        for (let i = 0; i < nTotal; i++) {
          const stepT = alpha * p[i];
          T[i] += stepT;
          r[i] -= alpha * Ap[i];
          const invD = diag[i] > 1e-18 ? 1 / diag[i] : 0;
          z[i] = r[i] * invD;
          rzNext += r[i] * z[i];
          const errC = Math.max(Math.abs(stepT), Math.abs(z[i]));
          if (errC > maxStepC) maxStepC = errC;
        }
        maxResidualC = maxStepC;
        if (maxStepC <= tol) {
          converged = true;
          break;
        }
        const beta = rz > 1e-30 ? rzNext / rz : 0;
        for (let i = 0; i < nTotal; i++) p[i] = z[i] + beta * p[i];
        rz = rzNext;
      }
    }
  } else {
    // Transient explicit finite-volume time stepping with automatic Fourier-number stability step
    const duration = Math.max(1e-6, input.durationSec ?? 1.0);
    const rhoCp = mat.densityKgPerM3 * mat.specificHeatJPerKgK;
    // Maximum diagonal conductance (worst-case Dirichlet half-cell 2*g)
    const maxDiagG = 2 * (gx + gy + gz) * 1.1;
    const dtStable = 0.85 * (rhoCp / maxDiagG);
    const steps = Math.max(1, Math.ceil(duration / dtStable));
    if (steps > MAX_THERMAL_TRANSIENT_STEPS) {
      throw new RangeError(`Thermal transient step count (${steps}) exceeds safe limit (${MAX_THERMAL_TRANSIENT_STEPS})`);
    }
    const dt = duration / steps;
    const Tnext = new Float64Array(nTotal);

    for (let s = 1; s <= steps; s++) {
      iterations = s;
      let maxDiff = 0;
      for (let iz = 0; iz < nz; iz++) {
        for (let iy = 0; iy < ny; iy++) {
          for (let ix = 0; ix < nx; ix++) {
            const c = idx(ix, iy, iz);
            const tc = T[c];
            let netFluxVol = qDot[c];

            if (ix > 0) netFluxVol += gx * (T[c - 1] - tc);
            else { const f = faceTerm(bcMinX, dx, gx); netFluxVol += f.rhs - f.coeff * tc; }

            if (ix < nx - 1) netFluxVol += gx * (T[c + 1] - tc);
            else { const f = faceTerm(bcMaxX, dx, gx); netFluxVol += f.rhs - f.coeff * tc; }

            if (iy > 0) netFluxVol += gy * (T[c - nx] - tc);
            else { const f = faceTerm(bcMinY, dy, gy); netFluxVol += f.rhs - f.coeff * tc; }

            if (iy < ny - 1) netFluxVol += gy * (T[c + nx] - tc);
            else { const f = faceTerm(bcMaxY, dy, gy); netFluxVol += f.rhs - f.coeff * tc; }

            if (iz > 0) netFluxVol += gz * (T[c - nx * ny] - tc);
            else { const f = faceTerm(bcMinZ, dz, gz); netFluxVol += f.rhs - f.coeff * tc; }

            if (iz < nz - 1) netFluxVol += gz * (T[c + nx * ny] - tc);
            else { const f = faceTerm(bcMaxZ, dz, gz); netFluxVol += f.rhs - f.coeff * tc; }

            const deltaT = (dt / rhoCp) * netFluxVol;
            Tnext[c] = tc + deltaT;
            if (Math.abs(deltaT) > maxDiff) maxDiff = Math.abs(deltaT);
          }
        }
      }
      T.set(Tnext);
      maxResidualC = maxDiff;
    }
    simulatedTimeSec = duration;
    converged = Number.isFinite(maxResidualC) && alpha > 0;
  }

  // Compute heat flux magnitude |q| including boundary half-cell wall fluxes (Dirichlet/convection/heat-flux) (#5299)
  const fMinX = faceTerm(bcMinX, dx, gx);
  const fMaxX = faceTerm(bcMaxX, dx, gx);
  const fMinY = faceTerm(bcMinY, dy, gy);
  const fMaxY = faceTerm(bcMaxY, dy, gy);
  const fMinZ = faceTerm(bcMinZ, dz, gz);
  const fMaxZ = faceTerm(bcMaxZ, dz, gz);

  const heatFluxMagWPerM2 = new Float64Array(nTotal);
  let minTempC = Infinity, maxTempC = -Infinity, sumT = 0, maxHeatFluxWPerM2 = 0;

  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const c = idx(ix, iy, iz);
        const tc = T[c];
        if (tc < minTempC) minTempC = tc;
        if (tc > maxTempC) maxTempC = tc;
        sumT += tc;

        const qxInt = nx <= 1
          ? 0
          : ix > 0 && ix < nx - 1
            ? (k * (T[c + 1] - T[c - 1])) / (2 * dx)
            : ix === 0 ? (k * (T[c + 1] - tc)) / dx : (k * (tc - T[c - 1])) / dx;
        const qyInt = ny <= 1
          ? 0
          : iy > 0 && iy < ny - 1
            ? (k * (T[c + nx] - T[c - nx])) / (2 * dy)
            : iy === 0 ? (k * (T[c + nx] - tc)) / dy : (k * (tc - T[c - nx])) / dy;
        const qzInt = nz <= 1
          ? 0
          : iz > 0 && iz < nz - 1
            ? (k * (T[c + nx * ny] - T[c - nx * ny])) / (2 * dz)
            : iz === 0 ? (k * (T[c + nx * ny] - tc)) / dz : (k * (tc - T[c - nx * ny])) / dz;

        let qx = Math.abs(qxInt);
        if (ix === 0) qx = Math.max(qx, Math.abs((fMinX.rhs - fMinX.coeff * tc) * dx));
        if (ix === nx - 1) qx = Math.max(qx, Math.abs((fMaxX.rhs - fMaxX.coeff * tc) * dx));

        let qy = Math.abs(qyInt);
        if (iy === 0) qy = Math.max(qy, Math.abs((fMinY.rhs - fMinY.coeff * tc) * dy));
        if (iy === ny - 1) qy = Math.max(qy, Math.abs((fMaxY.rhs - fMaxY.coeff * tc) * dy));

        let qz = Math.abs(qzInt);
        if (iz === 0) qz = Math.max(qz, Math.abs((fMinZ.rhs - fMinZ.coeff * tc) * dz));
        if (iz === nz - 1) qz = Math.max(qz, Math.abs((fMaxZ.rhs - fMaxZ.coeff * tc) * dz));

        const qMag = Math.hypot(qx, qy, qz);
        heatFluxMagWPerM2[c] = qMag;
        if (qMag > maxHeatFluxWPerM2) maxHeatFluxWPerM2 = qMag;
      }
    }
  }

  return {
    mode,
    resolution: [nx, ny, nz],
    converged,
    iterations,
    maxResidualC,
    simulatedTimeSec,
    temperaturesC: T,
    heatFluxMagWPerM2,
    minTempC,
    maxTempC,
    meanTempC: sumT / nTotal,
    maxHeatFluxWPerM2,
    totalHeatGenerationW,
  };
}

// ---- 2D D2Q9 Lattice Boltzmann Method (LBM) Incompressible Fluid CFD ----

export interface LbmCfd2DInput {
  readonly nx: number;
  readonly ny: number;
  /** Inlet horizontal velocity in lattice units (keep <= 0.15 for low-Mach incompressibility, default: 0.08). */
  readonly inletVelocityLU?: number;
  /** Kinematic viscosity in lattice units (default: 0.02 -> tau = 0.56). */
  readonly viscosityLU?: number;
  /** Number of LBM collide-stream time steps (default: 400). */
  readonly steps?: number;
  /** Optional solid obstacle mask (length nx * ny, 1 = solid wall, 0 = fluid). Top/bottom walls are solid if channelWalls=true. */
  readonly solidMask?: Uint8Array;
  /** No-slip solid rows (default true); false uses periodic transverse boundaries. */
  readonly channelWalls?: boolean;
}

export interface LbmCfd2DResult {
  readonly nx: number;
  readonly ny: number;
  readonly steps: number;
  readonly relaxationTau: number;
  readonly reynoldsNumber: number;
  readonly density: Float64Array;
  readonly ux: Float64Array;
  readonly uy: Float64Array;
  readonly speed: Float64Array;
  readonly vorticity: Float64Array;
  readonly maxSpeedLU: number;
  readonly pressureDropLU: number;
  /** Momentum-exchange drag & lift forces on internal solid obstacles (lattice units). */
  readonly obstacleDragLU: number;
  readonly obstacleLiftLU: number;
}

// D2Q9 discrete velocities & weights
const D2Q9_EX = [0, 1, 0, -1, 0, 1, -1, -1, 1] as const;
const D2Q9_EY = [0, 0, 1, 0, -1, 1, 1, -1, -1] as const;
const D2Q9_W  = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36] as const;
const D2Q9_OPP = [0, 3, 4, 1, 2, 7, 8, 5, 6] as const;

/**
 * Runs a 2D D2Q9 BGK Lattice Boltzmann Method (LBM) incompressible fluid CFD simulation
 * with Zou-He velocity inlet, bounce-back solid obstacles, momentum-exchange drag/lift,
 * and vorticity/pressure-drop post-processing.
 */
export function solveLbmCfd2D(input: LbmCfd2DInput): LbmCfd2DResult {
  assertIntegerRange(input.nx, 'nx', 8, MAX_LBM_AXIS_CELLS);
  assertIntegerRange(input.ny, 'ny', 6, MAX_LBM_AXIS_CELLS);
  const nx = input.nx;
  const ny = input.ny;
  if (nx * ny > MAX_LBM_TOTAL_CELLS) {
    throw new RangeError(`LBM grid exceeds maximum cell count (${nx * ny} > ${MAX_LBM_TOTAL_CELLS})`);
  }
  if (input.inletVelocityLU !== undefined) assertFiniteRange(input.inletVelocityLU, 'inletVelocityLU', 1e-6, 0.25);
  if (input.viscosityLU !== undefined) assertPositive(input.viscosityLU, 'viscosityLU');
  const rawSteps = input.steps ?? 400;
  assertIntegerRange(rawSteps, 'steps', 1, MAX_LBM_STEPS);
  const uIn = Math.max(1e-4, Math.min(0.18, input.inletVelocityLU ?? 0.08));
  const nu = Math.max(0.004, input.viscosityLU ?? 0.02);
  const tau = 3 * nu + 0.5;
  // Two-Relaxation-Time (TRT) D2Q9 collision with magic parameter Lambda = 1/4:
  // preserves exact kinematic viscosity nu = (tau - 0.5)/3 while stabilizing low-viscosity
  // laminar flows (viscosityLU = 0.004..0.006, Re ~ 224..280) without BGK checkerboard blowup (#4574).
  const omegaPlus = 1 / tau;
  const tauMinus = 0.5 + 0.25 / (tau - 0.5);
  const omegaMinus = 1 / tauMinus;
  const steps = rawSteps;
  const channelWalls = input.channelWalls ?? true;

  const nCells = nx * ny;
  const solid = new Uint8Array(nCells);
  const isObstacle = new Uint8Array(nCells);
  if (input.solidMask) {
    for (let i = 0; i < Math.min(nCells, input.solidMask.length); i++) {
      if (input.solidMask[i]) {
        solid[i] = 1;
        isObstacle[i] = 1;
      }
    }
  }
  if (channelWalls) {
    for (let x = 0; x < nx; x++) {
      solid[x] = 1;
      solid[(ny - 1) * nx + x] = 1;
    }
  }

  // Verify at least one open fluid path connects inlet (x=0) to outlet (x=nx-1) (#5299).
  // Without an open path, Zou-He velocity inlet continuously injects mass into a sealed chamber.
  const visited = new Uint8Array(nCells);
  const queue = new Int32Array(nCells);
  let qHead = 0;
  let qTail = 0;
  for (let y = 0; y < ny; y++) {
    const startIdx = y * nx;
    if (!solid[startIdx]) {
      visited[startIdx] = 1;
      queue[qTail++] = startIdx;
    }
  }
  let outletReachable = false;
  while (qHead < qTail) {
    const cur = queue[qHead++];
    const cx = cur % nx;
    const cy = (cur - cx) / nx;
    if (cx === nx - 1) {
      outletReachable = true;
      break;
    }
    const pushNb = (nxPos: number, nyPos: number) => {
      if (nxPos < 0 || nxPos >= nx) return;
      const wy = channelWalls ? nyPos : (nyPos + ny) % ny;
      if (wy < 0 || wy >= ny) return;
      const nb = wy * nx + nxPos;
      if (!solid[nb] && !visited[nb]) {
        visited[nb] = 1;
        queue[qTail++] = nb;
      }
    };
    pushNb(cx + 1, cy);
    pushNb(cx - 1, cy);
    pushNb(cx, cy + 1);
    pushNb(cx, cy - 1);
  }
  if (!outletReachable) {
    throw new RangeError(
      'solveLbmCfd2D: channel is completely blocked between inlet (x=0) and outlet (x=nx-1); no open fluid path exists',
    );
  }

  let f = new Float64Array(nCells * 9);
  let fNext = new Float64Array(nCells * 9);
  const feqBuf = new Float64Array(9);

  // Initialize fluid cells to uniform equilibrium (rho = 1, ux = uIn, uy = 0)
  // to avoid launching a spurious start-up acoustic shockwave across the channel.
  for (let i = 0; i < nCells; i++) {
    const o = i * 9;
    const u0 = solid[i] ? 0 : uIn;
    const u0Sq = u0 * u0;
    for (let q = 0; q < 9; q++) {
      const eu = D2Q9_EX[q] * u0;
      f[o + q] = D2Q9_W[q] * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * u0Sq);
    }
  }

  const rhoArr = new Float64Array(nCells);
  const uxArr = new Float64Array(nCells);
  const uyArr = new Float64Array(nCells);
  let obstacleDragLU = 0;
  let obstacleLiftLU = 0;

  for (let step = 0; step < steps; step++) {
    // 1. Zou-He velocity inlet at x = 0 (fluid interior rows)
    for (let y = 0; y < ny; y++) {
      const i = y * nx;
      if (solid[i]) continue;
      const o = i * 9;
      const rhoIn = (f[o] + f[o + 2] + f[o + 4] + 2 * (f[o + 3] + f[o + 6] + f[o + 7])) / (1 - uIn);
      f[o + 1] = f[o + 3] + (2 / 3) * rhoIn * uIn;
      f[o + 5] = f[o + 7] - 0.5 * (f[o + 2] - f[o + 4]) + (1 / 6) * rhoIn * uIn;
      f[o + 8] = f[o + 6] + 0.5 * (f[o + 2] - f[o + 4]) + (1 / 6) * rhoIn * uIn;
    }

    // 2. TRT Collision & Streaming with half-way bounce-back on solid cells.
    // Boundary populations at an open X edge come from the inlet/outlet
    // conditions, not a second writer in the same streaming slot.
    fNext.fill(0);
    let dragStep = 0;
    let liftStep = 0;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x;
        if (solid[i]) continue;
        const o = i * 9;
        let rho = 0, mx = 0, my = 0;
        for (let q = 0; q < 9; q++) {
          const fq = f[o + q];
          rho += fq;
          mx += fq * D2Q9_EX[q];
          my += fq * D2Q9_EY[q];
        }
        if (
          !Number.isFinite(rho)
          || !(rho > 1e-6)
          || Math.abs(rho - 1) > 0.5
          || !Number.isFinite(mx)
          || !Number.isFinite(my)
        ) {
          throw new RangeError(
            `solveLbmCfd2D: numerical divergence or compressibility limit exceeded (rho=${rho.toFixed(4)}) at step ${step + 1}, cell (${x},${y})`,
          );
        }
        const invRho = 1 / rho;
        const ux = mx * invRho;
        const uy = my * invRho;
        const u2 = ux * ux + uy * uy;
        if (!Number.isFinite(u2) || u2 > 1.0) {
          throw new RangeError(`solveLbmCfd2D: supersonic/unstable velocity (|u|=${Math.sqrt(u2).toFixed(3)}) at step ${step + 1}, cell (${x},${y})`);
        }
        rhoArr[i] = rho;
        uxArr[i] = ux;
        uyArr[i] = uy;

        for (let q = 0; q < 9; q++) {
          const eu = D2Q9_EX[q] * ux + D2Q9_EY[q] * uy;
          feqBuf[q] = D2Q9_W[q] * rho * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * u2);
        }

        for (let q = 0; q < 9; q++) {
          const qb = D2Q9_OPP[q];
          const fPlus = 0.5 * (f[o + q] + f[o + qb]);
          const fMinus = 0.5 * (f[o + q] - f[o + qb]);
          const feqPlus = 0.5 * (feqBuf[q] + feqBuf[qb]);
          const feqMinus = 0.5 * (feqBuf[q] - feqBuf[qb]);
          const fPost = f[o + q] - omegaPlus * (fPlus - feqPlus) - omegaMinus * (fMinus - feqMinus);

          const nxPos = x + D2Q9_EX[q];
          const destY = y + D2Q9_EY[q];
          const nyPos = channelWalls ? destY : (destY + ny) % ny;
          if (nxPos >= 0 && nxPos < nx && nyPos >= 0 && nyPos < ny) {
            const nb = nyPos * nx + nxPos;
            if (solid[nb]) {
              // Bounce back into current cell with opposite velocity
              fNext[o + D2Q9_OPP[q]] = fPost;
              if (isObstacle[nb]) {
                dragStep += 2 * fPost * D2Q9_EX[q];
                liftStep += 2 * fPost * D2Q9_EY[q];
              }
            } else {
              fNext[nb * 9 + q] = fPost;
            }
          }
        }
      }
    }

    // 3. Non-reflecting characteristic Zou-He outflow at x = nx - 1:
    // preserves streamed outgoing populations (q = 0, 1, 2, 4, 5, 8) and reconstructs
    // only the 3 unknown incoming west-pointing populations (q = 3, 6, 7) using the
    // 1D acoustic Riemann invariant rhoOut - sqrt(3)*uOut = 1 - sqrt(3)*uIn to absorb
    // outgoing pressure waves while anchoring outlet density and conserving mass.
    const kChar = Math.SQRT2 * Math.sqrt(1.5); // sqrt(3) = 1 / c_s
    const bChar = -(1 - kChar * (1 + uIn));
    for (let y = 0; y < ny; y++) {
      const iOut = y * nx + (nx - 1);
      if (solid[iOut]) continue;
      const o = iOut * 9;
      const f0 = fNext[o];
      const f1 = fNext[o + 1];
      const f2 = fNext[o + 2];
      const f4 = fNext[o + 4];
      const f5 = fNext[o + 5];
      const f8 = fNext[o + 8];
      const sKnown = f0 + f2 + f4 + 2 * (f1 + f5 + f8);
      const rhoOut = 0.5 * (-bChar + Math.sqrt(bChar * bChar + 4 * kChar * sKnown));
      const uOut = sKnown / rhoOut - 1;
      fNext[o + 3] = f1 - (2 / 3) * rhoOut * uOut;
      fNext[o + 6] = f8 - 0.5 * (f2 - f4) - (1 / 6) * rhoOut * uOut;
      fNext[o + 7] = f5 + 0.5 * (f2 - f4) - (1 / 6) * rhoOut * uOut;
    }

    const tmp = f; f = fNext; fNext = tmp;
    obstacleDragLU = dragStep;
    obstacleLiftLU = liftStep;
  }

  // Final macroscopic fields & vorticity
  const speed = new Float64Array(nCells);
  const vorticity = new Float64Array(nCells);
  let maxSpeedLU = 0;
  let inletRhoSum = 0, inletCount = 0;
  let outletRhoSum = 0, outletCount = 0;

  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      if (solid[i]) {
        rhoArr[i] = 1; uxArr[i] = 0; uyArr[i] = 0; speed[i] = 0;
        continue;
      }
      const sp = Math.hypot(uxArr[i], uyArr[i]);
      if (!Number.isFinite(sp) || !Number.isFinite(rhoArr[i]) || Math.abs(rhoArr[i] - 1) > 0.3) {
        throw new RangeError(
          `solveLbmCfd2D: final flow field violates low-Mach incompressibility (rho=${rhoArr[i].toFixed(4)}) at cell (${x},${y})`,
        );
      }
      speed[i] = sp;
      if (sp > maxSpeedLU) maxSpeedLU = sp;
      if (x === 1) { inletRhoSum += rhoArr[i]; inletCount++; }
      if (x === nx - 2) { outletRhoSum += rhoArr[i]; outletCount++; }
    }
  }

  for (let y = 1; y < ny - 1; y++) {
    for (let x = 1; x < nx - 1; x++) {
      const i = y * nx + x;
      if (solid[i]) continue;
      const dvdx = 0.5 * (uyArr[i + 1] - uyArr[i - 1]);
      const dudy = 0.5 * (uxArr[i + nx] - uxArr[i - nx]);
      vorticity[i] = dvdx - dudy;
    }
  }

  // Pressure in D2Q9 is p = c_s^2 * rho = rho / 3
  const pIn = inletCount > 0 ? (inletRhoSum / inletCount) / 3 : 1 / 3;
  const pOut = outletCount > 0 ? (outletRhoSum / outletCount) / 3 : 1 / 3;
  const charLen = channelWalls ? Math.max(1, ny - 2) : ny;

  return {
    nx,
    ny,
    steps,
    relaxationTau: tau,
    reynoldsNumber: (uIn * charLen) / nu,
    density: rhoArr,
    ux: uxArr,
    uy: uyArr,
    speed,
    vorticity,
    maxSpeedLU,
    pressureDropLU: pIn - pOut,
    obstacleDragLU,
    obstacleLiftLU,
  };
}

/**
 * Generates a WebGPU WGSL compute shader for 2D D2Q9 BGK Lattice Boltzmann collide-and-stream.
 */
/** Single closed-domain BGK step with reflected exterior and obstacle links.
 * Not the CPU channel solver's open inlet/outlet boundary model.
 */
export function buildLbmCollideStreamWgsl(workgroupSizeX = 8, workgroupSizeY = 8): string {
  const wx = Math.max(1, Math.min(32, Math.floor(workgroupSizeX)));
  const wy = Math.max(1, Math.min(32, Math.floor(workgroupSizeY)));
  return `// #1572 D2Q9 Lattice Boltzmann BGK Collide-and-Stream Compute Kernel
struct LbmParams {
  nx: u32,
  ny: u32,
  omega: f32,
  _pad: f32,
};

@group(0) @binding(0) var<uniform> params: LbmParams;
@group(0) @binding(1) var<storage, read> solid: array<u32>;
@group(0) @binding(2) var<storage, read> fIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> fOut: array<f32>;

const EX = array<i32, 9>(0, 1, 0, -1, 0, 1, -1, -1, 1);
const EY = array<i32, 9>(0, 0, 1, 0, -1, 1, 1, -1, -1);
const W  = array<f32, 9>(4.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0);
const OPP = array<u32, 9>(0u, 3u, 4u, 1u, 2u, 7u, 8u, 5u, 6u);

@compute @workgroup_size(${wx}, ${wy})
fn lbm_d2q9_step(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x = gid.x;
  let y = gid.y;
  if (x >= params.nx || y >= params.ny) { return; }
  let idx = y * params.nx + x;
  if (solid[idx] != 0u) { return; }
  let base = idx * 9u;

  var rho: f32 = 0.0;
  var mx: f32 = 0.0;
  var my: f32 = 0.0;
  for (var q: u32 = 0u; q < 9u; q = q + 1u) {
    let fq = fIn[base + q];
    rho = rho + fq;
    mx = mx + fq * f32(EX[q]);
    my = my + fq * f32(EY[q]);
  }
  let invRho = select(1.0, 1.0 / rho, rho > 1e-6);
  let ux = mx * invRho;
  let uy = my * invRho;
  let u2 = ux * ux + uy * uy;

  for (var q: u32 = 0u; q < 9u; q = q + 1u) {
    let eu = f32(EX[q]) * ux + f32(EY[q]) * uy;
    let feq = W[q] * rho * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
    let fPost = fIn[base + q] + params.omega * (feq - fIn[base + q]);
    let nxPos = i32(x) + EX[q];
    let nyPos = i32(y) + EY[q];
    if (nxPos >= 0 && nxPos < i32(params.nx) && nyPos >= 0 && nyPos < i32(params.ny)) {
      let nb = u32(nyPos) * params.nx + u32(nxPos);
      if (solid[nb] != 0u) {
        fOut[base + OPP[q]] = fPost;
      } else {
        fOut[nb * 9u + q] = fPost;
      }
    } else {
      fOut[base + OPP[q]] = fPost;
    }
  }
}
`;
}
