import type { Body, Vec3 } from './internal-types.js';
import { error } from './validation.js';

export interface Bounds { min: Vec3; max: Vec3 }

/** Write a body's exact world-space AABB into a flat Float64Array at offset `o` (minX..minZ, maxX..maxZ). */
export function writeBodyBounds(body: Body, out: Float64Array, o: number): void {
  const shape = body.shape;
  let hx: number, hy: number, hz: number;
  if (shape.kind === 'sphere') {
    hx = shape.radiusM; hy = hx; hz = hx;
  } else if (shape.kind === 'capsule') {
    const q = body.orientation, qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    // rotate(q, [0, 1, 0]) in exact IEEE-754 order
    const tx = (-qz) * 2, ty = 0, tz = qx * 2;
    const ax = 0 + (tx * qw + (qy * tz - qz * ty));
    const ay = 1 + (ty * qw + (qz * tx - qx * tz));
    const az = 0 + (tz * qw + (qx * ty - qy * tx));
    const r = shape.radiusM, hl = shape.halfLengthM;
    hx = r + hl * Math.abs(ax);
    hy = r + hl * Math.abs(ay);
    hz = r + hl * Math.abs(az);
  } else {
    const q = body.orientation, qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const he = shape.halfExtentsM, he0 = he[0], he1 = he[1], he2 = he[2];
    // rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1]) in exact IEEE-754 order
    const t0x = 0, t0y = qz * 2, t0z = (-qy) * 2;
    const b0x = 1 + (t0x * qw + (qy * t0z - qz * t0y));
    const b0y = 0 + (t0y * qw + (qz * t0x - qx * t0z));
    const b0z = 0 + (t0z * qw + (qx * t0y - qy * t0x));
    const t1x = (-qz) * 2, t1y = 0, t1z = qx * 2;
    const b1x = 0 + (t1x * qw + (qy * t1z - qz * t1y));
    const b1y = 1 + (t1y * qw + (qz * t1x - qx * t1z));
    const b1z = 0 + (t1z * qw + (qx * t1y - qy * t1x));
    const t2x = qy * 2, t2y = (-qx) * 2, t2z = 0;
    const b2x = 0 + (t2x * qw + (qy * t2z - qz * t2y));
    const b2y = 0 + (t2y * qw + (qz * t2x - qx * t2z));
    const b2z = 1 + (t2z * qw + (qx * t2y - qy * t2x));
    hx = 0 + Math.abs(b0x) * he0 + Math.abs(b1x) * he1 + Math.abs(b2x) * he2;
    hy = 0 + Math.abs(b0y) * he0 + Math.abs(b1y) * he1 + Math.abs(b2y) * he2;
    hz = 0 + Math.abs(b0z) * he0 + Math.abs(b1z) * he1 + Math.abs(b2z) * he2;
  }
  const p = body.positionM, px = p[0], py = p[1], pz = p[2];
  const minX = px - hx, minY = py - hy, minZ = pz - hz;
  const maxX = px + hx, maxY = py + hy, maxZ = pz + hz;
  if (!(Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(minZ) &&
    Number.isFinite(maxX) && Number.isFinite(maxY) && Number.isFinite(maxZ))) {
    error('NUMERIC_LIMIT', 'nonfinite broad-phase bounds');
  }
  out[o] = minX; out[o + 1] = minY; out[o + 2] = minZ;
  out[o + 3] = maxX; out[o + 4] = maxY; out[o + 5] = maxZ;
}

const boundsScratch = new Float64Array(6);
export function bodyBounds(body: Body): Bounds {
  writeBodyBounds(body, boundsScratch, 0);
  return {
    min: [boundsScratch[0], boundsScratch[1], boundsScratch[2]],
    max: [boundsScratch[3], boundsScratch[4], boundsScratch[5]],
  };
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  const aMin = a.min, aMax = a.max, bMin = b.min, bMax = b.max;
  return !(aMax[0] + 1e-9 < bMin[0] || bMax[0] + 1e-9 < aMin[0] ||
    aMax[1] + 1e-9 < bMin[1] || bMax[1] + 1e-9 < aMin[1] ||
    aMax[2] + 1e-9 < bMin[2] || bMax[2] + 1e-9 < aMin[2]);
}
