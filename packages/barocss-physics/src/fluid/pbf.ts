import { confine, floorSamples, stopOutwardVelocity } from './boundary.js';
import {
  FLUID_GRAVITY_MPS2,
  FLUID_SMOOTHING_RADIUS_M,
  FLUID_SPACING_M,
  FLUID_STEP_SECONDS,
} from './constants.js';
import { densities, densityKernel, gradientScale } from './kernel.js';
import { NeighborGrid } from './neighbors.js';
import { confineStaticBox, stopIntoStaticBox } from './static-box.js';
import type { FluidStaticBox } from './static-box.js';
import { blendVisualViscosity } from './visual-viscosity.js';

const COINCIDENT_EPS_M = 1e-6;
const COINCIDENT_EPS_SQ = COINCIDENT_EPS_M * COINCIDENT_EPS_M;
const TENSILE_DELTA_Q_SQ = (0.2 * FLUID_SMOOTHING_RADIUS_M) ** 2;
const TENSILE_W_DQ = densityKernel(TENSILE_DELTA_Q_SQ);
const TENSILE_K = 0.001;

/** Deterministic, strictly antisymmetric separation vector for coincident particle pairs. */
function coincidentOffset(index: number, other: number): [number, number, number] {
  const a = index < other ? index : other;
  const b = index < other ? other : index;
  const sign = index < other ? 1 : -1;
  const hash = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ 0x9e3779b9) >>> 0;
  const theta = ((hash & 0xffff) / 65536) * Math.PI * 2;
  const z = (((hash >>> 16) / 65536) * 2 - 1) * 0.9;
  const xy = Math.sqrt(Math.max(0, 1 - z * z));
  return [
    sign * COINCIDENT_EPS_M * xy * Math.cos(theta),
    sign * COINCIDENT_EPS_M * xy * Math.sin(theta),
    sign * COINCIDENT_EPS_M * z,
  ];
}

export class PbfSolver {
  private readonly grid = new NeighborGrid();
  private readonly floor = floorSamples();
  private count = 0;
  private predicted = new Float64Array(0);
  private prevPredicted = new Float64Array(0);
  private combined = new Float64Array(0);
  private density = new Float64Array(0);
  private lambda = new Float64Array(0);
  private corrections = new Float64Array(0);
  private smoothedVelocities: Float64Array | null = null;
  private obstacleHits = 0;

  constructor(private readonly restDensity: number,
    private readonly visualViscosityCoefficient: number,
    private readonly staticBox: FluidStaticBox | null = null) {}

  private ensureCapacity(count: number): void {
    if (this.count === count && this.predicted.length === count * 3) return;
    this.count = count;
    this.predicted = new Float64Array(count * 3);
    this.prevPredicted = new Float64Array(count * 3);
    this.combined = new Float64Array(count * 3 + this.floor.length);
    this.combined.set(this.floor, count * 3);
    this.density = new Float64Array(count);
    this.lambda = new Float64Array(count);
    this.corrections = new Float64Array(count * 3);
    this.smoothedVelocities = this.visualViscosityCoefficient > 0
      ? new Float64Array(count * 3) : null;
  }

  private projectDensity(velocities: Float64Array, count: number): number {
    this.combined.set(this.predicted);
    densities(this.combined, this.grid, this.density);
    for (let index = 0; index < count; index++) {
      const compression = Math.max(0, this.density[index] / this.restDensity - 1);
      if (compression === 0) { this.lambda[index] = 0; continue; }
      let ownX = 0, ownY = 0, ownZ = 0, gradientSum = 0;
      this.grid.each(index, (other, rx, ry, rz, distanceSquared) => {
        if (other === index) return;
        let dx = rx, dy = ry, dz = rz, d2 = distanceSquared;
        if (d2 < 1e-24) {
          [dx, dy, dz] = coincidentOffset(index, other);
          d2 = COINCIDENT_EPS_SQ;
        }
        const scale = gradientScale(d2) / this.restDensity;
        const gx = scale * dx, gy = scale * dy, gz = scale * dz;
        ownX += gx; ownY += gy; ownZ += gz;
        gradientSum += gx * gx + gy * gy + gz * gz;
      });
      gradientSum += ownX * ownX + ownY * ownY + ownZ * ownZ;
      this.lambda[index] = -compression / (gradientSum + 0.01);
    }
    for (let index = 0; index < count; index++) {
      const offset = index * 3;
      let dx = 0, dy = 0, dz = 0;
      this.grid.each(index, (other, rx, ry, rz, distanceSquared) => {
        if (other === index) return;
        let ox = rx, oy = ry, oz = rz, d2 = distanceSquared;
        if (d2 < 1e-24) {
          [ox, oy, oz] = coincidentOffset(index, other);
          d2 = COINCIDENT_EPS_SQ;
        }
        const wRatio = TENSILE_W_DQ > 0 ? densityKernel(d2) / TENSILE_W_DQ : 0;
        const sCorr = -TENSILE_K * wRatio * wRatio * wRatio * wRatio;
        const scale = (this.lambda[index] + (other < count ? this.lambda[other] : 0) + sCorr)
          * gradientScale(d2) / this.restDensity;
        dx += scale * ox; dy += scale * oy; dz += scale * oz;
      });
      const length = Math.hypot(dx, dy, dz);
      const limit = length > FLUID_SPACING_M * 0.25 ? FLUID_SPACING_M * 0.25 / length : 1;
      this.corrections[offset] = dx * limit;
      this.corrections[offset + 1] = dy * limit;
      this.corrections[offset + 2] = dz * limit;
    }
    let boundaryHits = 0;
    this.prevPredicted.set(this.predicted);
    for (let index = 0; index < count; index++) {
      const offset = index * 3;
      for (let axis = 0; axis < 3; axis++) {
        this.predicted[offset + axis] += this.corrections[offset + axis];
      }
      boundaryHits += confine(this.predicted, velocities, index);
      if (this.staticBox) {
        this.obstacleHits += confineStaticBox(
          this.predicted,
          velocities,
          index,
          this.staticBox,
          this.prevPredicted,
        );
      }
    }
    return boundaryHits;
  }

  step(positions: Float64Array, velocities: Float64Array):
    { boundaryHits: number; obstacleHits: number } {
    if (positions.length % 3 !== 0 || velocities.length !== positions.length) {
      throw new Error('Fluid positions and velocities must have matching lengths divisible by 3');
    }
    const count = positions.length / 3;
    this.ensureCapacity(count);
    let boundaryHits = 0;
    this.obstacleHits = 0;
    for (let index = 0; index < count; index++) {
      const offset = index * 3;
      velocities[offset + 1] += FLUID_STEP_SECONDS * FLUID_GRAVITY_MPS2[1];
      for (let axis = 0; axis < 3; axis++) {
        velocities[offset + axis] *= 0.998;
        this.predicted[offset + axis] = positions[offset + axis]
          + FLUID_STEP_SECONDS * velocities[offset + axis];
      }
      boundaryHits += confine(this.predicted, velocities, index);
      if (this.staticBox) {
        this.obstacleHits += confineStaticBox(
          this.predicted,
          velocities,
          index,
          this.staticBox,
          positions,
        );
      }
    }
    for (let iteration = 0; iteration < 3; iteration++) {
      boundaryHits += this.projectDensity(velocities, count);
    }
    for (let index = 0; index < count; index++) {
      const offset = index * 3;
      for (let axis = 0; axis < 3; axis++) {
        velocities[offset + axis] = (this.predicted[offset + axis] - positions[offset + axis])
          / FLUID_STEP_SECONDS;
        positions[offset + axis] = this.predicted[offset + axis];
      }
    }
    if (this.smoothedVelocities) {
      blendVisualViscosity(positions, velocities, this.grid, this.smoothedVelocities,
        this.visualViscosityCoefficient);
    }
    for (let index = 0; index < count; index++) {
      stopOutwardVelocity(positions, velocities, index);
      if (this.staticBox) stopIntoStaticBox(positions, velocities, index, this.staticBox);
    }
    return { boundaryHits, obstacleHits: this.obstacleHits };
  }
}
