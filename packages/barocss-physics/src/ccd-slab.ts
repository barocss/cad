import type { Vec3 } from './internal-types.js';
import { sub } from './math.js';

export interface SlabHit { fraction: number; normalLocal: Vec3 }

const FLUSH_BOUNDARY_EPS = 1e-12;

export function sweepBox(start: Vec3, end: Vec3, halfExtents: Vec3): SlabHit | null {
  for (let axis = 0; axis < 3; axis++) {
    if (
      !Number.isFinite(start[axis]) ||
      !Number.isFinite(end[axis]) ||
      !Number.isFinite(halfExtents[axis]) ||
      halfExtents[axis] < 0
    ) {
      return null;
    }
  }
  const travel = sub(end, start);
  if (start.every((value, axis) => Math.abs(value) <= halfExtents[axis] + FLUSH_BOUNDARY_EPS)) {
    // Treat flush boundary contact moving inward into the slab as an immediate fraction=0 contact
    // instead of returning null and allowing tunneling through walls.
    let bestAxis = -1;
    let bestInwardSpeed = 0;
    let bestSign = 0;
    for (let axis = 0; axis < 3; axis++) {
      const h = halfExtents[axis];
      const s = start[axis];
      const v = travel[axis];
      const onPosFace = Math.abs(s - h) <= FLUSH_BOUNDARY_EPS;
      const onNegFace = Math.abs(s + h) <= FLUSH_BOUNDARY_EPS;
      if (onPosFace && onNegFace) {
        if (Math.abs(v) > bestInwardSpeed) {
          bestAxis = axis;
          bestInwardSpeed = Math.abs(v);
          bestSign = v < 0 ? 1 : -1;
        }
        continue;
      }
      if (onPosFace) {
        if (v > 0) return null; // Moving outward across +face: immediately leaves the box.
        if (v < 0 && -v > bestInwardSpeed) {
          bestAxis = axis;
          bestInwardSpeed = -v;
          bestSign = 1;
        }
      } else if (onNegFace) {
        if (v < 0) return null; // Moving outward across -face: immediately leaves the box.
        if (v > 0 && v > bestInwardSpeed) {
          bestAxis = axis;
          bestInwardSpeed = v;
          bestSign = -1;
        }
      }
    }
    if (bestAxis >= 0) {
      const normalLocal: Vec3 = [0, 0, 0];
      normalLocal[bestAxis] = bestSign;
      return { fraction: 0, normalLocal };
    }
    return null;
  }
  let entry = 0;
  let exit = 1;
  let normalLocal: Vec3 | null = null;
  for (let axis = 0; axis < 3; axis++) {
    const velocity = travel[axis];
    if (velocity === 0) {
      if (Math.abs(start[axis]) > halfExtents[axis]) return null;
      continue;
    }
    const first = (-halfExtents[axis] - start[axis]) / velocity;
    const second = (halfExtents[axis] - start[axis]) / velocity;
    const near = Math.min(first, second);
    const far = Math.max(first, second);
    if (near > entry) {
      entry = near;
      normalLocal = [0, 0, 0];
      normalLocal[axis] = velocity > 0 ? -1 : 1;
    }
    exit = Math.min(exit, far);
    if (entry > exit) return null;
  }
  return normalLocal && entry <= 1 && exit >= 0 ? { fraction: entry, normalLocal } : null;
}
