import { projectDistance, projectPinAnchor } from './constraints.js';
import { projectClothCollider, type CompiledClothCollider } from './colliders.js';
import { CLOTH_PROFILE, CLOTH_SUBSTEPS, CLOTH_ITERATIONS } from './profile.js';
import type { ClothSheet } from './types.js';

export interface ClothSolverConfig {
  readonly dt: number;
  readonly substeps: number;
  readonly iterations: number;
  readonly gravityMps2: readonly [number, number, number];
  readonly velocityDecayPerSecond: number;
  readonly stretchComplianceMPerN: number;
  readonly shearComplianceMPerN: number;
  readonly bendComplianceMPerN: number;
  readonly frictionCoefficient: number;
  readonly colliders: readonly CompiledClothCollider[];
}

const DEFAULT_SPHERE_COLLIDER: CompiledClothCollider = Object.freeze({
  id: 'pinned-sheet-sphere-v1-sphere',
  kind: 'sphere' as const,
  enabled: true,
  clearanceM: CLOTH_PROFILE.collisionOffsetM,
  cx: CLOTH_PROFILE.sphereCentreM[0],
  cy: CLOTH_PROFILE.sphereCentreM[1],
  cz: CLOTH_PROFILE.sphereCentreM[2],
  radiusM: CLOTH_PROFILE.sphereRadiusM,
});

export const DEFAULT_CLOTH_SOLVER_CONFIG: ClothSolverConfig = Object.freeze({
  dt: CLOTH_PROFILE.dt,
  substeps: CLOTH_SUBSTEPS,
  iterations: CLOTH_ITERATIONS,
  gravityMps2: CLOTH_PROFILE.gravityMps2 as readonly [number, number, number],
  velocityDecayPerSecond: CLOTH_PROFILE.velocityDecayPerSecond,
  stretchComplianceMPerN: CLOTH_PROFILE.stretchComplianceMPerN,
  shearComplianceMPerN: CLOTH_PROFILE.stretchComplianceMPerN,
  bendComplianceMPerN: CLOTH_PROFILE.bendComplianceMPerN,
  frictionCoefficient: 0,
  colliders: Object.freeze([DEFAULT_SPHERE_COLLIDER]),
});

/** Shared generalized XPBD cloth solver (also executes the legacy pinned-sheet-sphere-v1 profile identically). */
export class ClothSolver {
  private before = new Float64Array(0);
  private contactMask = new Uint8Array(0);
  private readonly config: ClothSolverConfig;
  private readonly decay: number;

  constructor(config: ClothSolverConfig = DEFAULT_CLOTH_SOLVER_CONFIG) {
    this.config = config;
    this.decay = Math.exp(-config.velocityDecayPerSecond * config.dt);
  }

  step(sheet: ClothSheet, positions: Float64Array, velocities: Float64Array): void {
    const p = positions;
    const cfg = this.config;
    const dt = cfg.dt;
    const nv = sheet.inverseMasses.length;
    if (p.length !== nv * 3 || velocities.length !== p.length) {
      throw new RangeError('Cloth positions/velocities length must match sheet vertex count * 3');
    }
    if (this.before.length !== p.length) {
      this.before = new Float64Array(p.length);
    }
    const useFriction = cfg.frictionCoefficient > 0;
    if (useFriction && this.contactMask.length !== nv) {
      this.contactMask = new Uint8Array(nv);
    }
    const gx = cfg.gravityMps2[0], gy = cfg.gravityMps2[1], gz = cfg.gravityMps2[2];

    for (let substep = 0; substep < cfg.substeps; substep++) {
      this.before.set(p);
      if (useFriction) this.contactMask.fill(0);
      for (let i = 0; i < nv; i++) {
        if (sheet.inverseMasses[i] === 0) continue;
        const j = 3 * i;
        velocities[j] = this.decay * velocities[j] + dt * gx;
        p[j] += dt * velocities[j];
        velocities[j + 1] = this.decay * velocities[j + 1] + dt * gy;
        p[j + 1] += dt * velocities[j + 1];
        velocities[j + 2] = this.decay * velocities[j + 2] + dt * gz;
        p[j + 2] += dt * velocities[j + 2];
      }
      for (const constraint of sheet.constraints) constraint.lambda = 0;
      if (sheet.pinAnchors) {
        for (const pin of sheet.pinAnchors) pin.lambda = 0;
      }
      for (let iteration = 0; iteration < cfg.iterations; iteration++) {
        for (const constraint of sheet.constraints) {
          projectDistance(
            sheet,
            constraint,
            p,
            dt,
            cfg.stretchComplianceMPerN,
            cfg.shearComplianceMPerN,
            cfg.bendComplianceMPerN,
          );
        }
        if (sheet.pinAnchors) {
          for (const pin of sheet.pinAnchors) projectPinAnchor(sheet, pin, p, dt);
        }
        for (let ci = 0; ci < cfg.colliders.length; ci++) {
          projectClothCollider(
            p,
            sheet.inverseMasses,
            sheet.triangles,
            cfg.colliders[ci],
            useFriction ? this.contactMask : undefined,
          );
        }
      }
      const frictionKeep = useFriction ? 1 - cfg.frictionCoefficient : 1;
      for (let i = 0; i < nv; i++) {
        const j = 3 * i;
        if (sheet.inverseMasses[i] === 0) {
          velocities[j] = 0;
          velocities[j + 1] = 0;
          velocities[j + 2] = 0;
          continue;
        }
        const scale = useFriction && this.contactMask[i] ? frictionKeep : 1;
        velocities[j] = scale * (p[j] - this.before[j]) / dt;
        velocities[j + 1] = scale * (p[j + 1] - this.before[j + 1]) / dt;
        velocities[j + 2] = scale * (p[j + 2] - this.before[j + 2]) / dt;
      }
    }
    if (p !== sheet.positions && sheet.positions.length === p.length) {
      sheet.positions.set(p);
    }
  }
}
