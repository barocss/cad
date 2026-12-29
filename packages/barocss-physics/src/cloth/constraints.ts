import { CLOTH_PROFILE } from './profile.js';
import type { ClothSheet, ClothConstraint } from './types.js';

export function projectDistance(
  sheet: ClothSheet,
  constraint: ClothConstraint,
  positions: Float64Array = sheet.positions,
  dt: number = CLOTH_PROFILE.dt,
  stretchComplianceMPerN: number = CLOTH_PROFILE.stretchComplianceMPerN,
  shearComplianceMPerN: number = stretchComplianceMPerN,
  bendComplianceMPerN: number = CLOTH_PROFILE.bendComplianceMPerN,
): void {
  const p = positions;
  const { inverseMasses: w } = sheet;
  const { a, b, rest, kind } = constraint;
  const ia = 3 * a, ib = 3 * b;
  const x = p[ia] - p[ib], y = p[ia + 1] - p[ib + 1], z = p[ia + 2] - p[ib + 2];
  const length = Math.hypot(x, y, z);
  const weight = w[a] + w[b];
  if (length === 0 || weight === 0) return;
  const compliance = constraint.complianceMPerN !== undefined
    ? constraint.complianceMPerN
    : kind === 'bend-distance'
      ? bendComplianceMPerN
      : kind === 'shear'
        ? shearComplianceMPerN
        : stretchComplianceMPerN;
  const alpha = compliance / dt ** 2;
  const delta = (-(length - rest) - alpha * constraint.lambda) / (weight + alpha);
  constraint.lambda += delta;
  const scaleA = w[a] * delta / length, scaleB = w[b] * delta / length;
  p[ia] += scaleA * x; p[ia + 1] += scaleA * y; p[ia + 2] += scaleA * z;
  p[ib] -= scaleB * x; p[ib + 1] -= scaleB * y; p[ib + 2] -= scaleB * z;
}

export function projectPinAnchor(
  sheet: ClothSheet,
  pin: NonNullable<ClothSheet['pinAnchors']>[number],
  positions: Float64Array,
  dt: number,
): void {
  if (pin.weight <= 0) return;
  const idx = 3 * pin.vertexIndex;
  if (pin.weight >= 1) {
    positions[idx] = pin.targetX;
    positions[idx + 1] = pin.targetY;
    positions[idx + 2] = pin.targetZ;
    return;
  }
  const wi = sheet.inverseMasses[pin.vertexIndex];
  if (wi <= 0) return;
  const dx = positions[idx] - pin.targetX;
  const dy = positions[idx + 1] - pin.targetY;
  const dz = positions[idx + 2] - pin.targetZ;
  const dist = Math.hypot(dx, dy, dz);
  if (dist === 0) return;
  const alpha = pin.complianceMPerN / dt ** 2;
  const delta = (-dist - alpha * pin.lambda) / (wi + alpha);
  pin.lambda += delta;
  const scale = wi * delta / dist;
  positions[idx] += scale * dx;
  positions[idx + 1] += scale * dy;
  positions[idx + 2] += scale * dz;
}

/** Exact closest point on triangle (A, B, C) to point P, returning barycentric weights (u, v, w) and closest point. */
export function closestPointOnTriangleBarycentric(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  px: number, py: number, pz: number,
): { u: number; v: number; w: number; qx: number; qy: number; qz: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { u: 1, v: 0, w: 0, qx: ax, qy: ay, qz: az };

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { u: 0, v: 1, w: 0, qx: bx, qy: by, qz: bz };

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { u: 1 - v, v, w: 0, qx: ax + v * abx, qy: ay + v * aby, qz: az + v * abz };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { u: 0, v: 0, w: 1, qx: cx, qy: cy, qz: cz };

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { u: 1 - w, v: 0, w, qx: ax + w * acx, qy: ay + w * acy, qz: az + w * acz };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return {
      u: 0,
      v: 1 - w,
      w,
      qx: bx + w * (cx - bx),
      qy: by + w * (cy - by),
      qz: bz + w * (cz - bz),
    };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  return {
    u,
    v,
    w,
    qx: ax + abx * v + acx * w,
    qy: ay + aby * v + acy * w,
    qz: az + abz * v + acz * w,
  };
}

function projectVerticesAgainstSphere(
  p: Float64Array,
  w: Float64Array,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): void {
  for (let i = 0; i < w.length; i++) {
    if (w[i] === 0) continue;
    const j = 3 * i, x = p[j] - cx, y = p[j + 1] - cy, z = p[j + 2] - cz;
    const distance = Math.hypot(x, y, z);
    if (distance >= radius) continue;
    if (distance === 0) { p[j] = cx; p[j + 1] = cy + radius; p[j + 2] = cz; }
    else {
      p[j] = cx + radius * x / distance;
      p[j + 1] = cy + radius * y / distance;
      p[j + 2] = cz + radius * z / distance;
    }
  }
}

export function projectSphere(
  sheet: ClothSheet,
  positions: Float64Array = sheet.positions,
): void {
  const fixture = CLOTH_PROFILE;
  const p = positions;
  const { inverseMasses: w, triangles } = sheet;
  const [cx, cy, cz] = fixture.sphereCentreM;
  const radius = fixture.sphereRadiusM + fixture.collisionOffsetM;

  projectVerticesAgainstSphere(p, w, cx, cy, cz, radius);

  // Project triangle faces and edges out of the sphere so chord sagitta cannot tunnel inside.
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const a = triangles[t], b = triangles[t + 1], c = triangles[t + 2];
    const wa = w[a], wb = w[b], wc = w[c];
    if (wa === 0 && wb === 0 && wc === 0) continue;
    const ia = 3 * a, ib = 3 * b, ic = 3 * c;
    const hit = closestPointOnTriangleBarycentric(
      p[ia], p[ia + 1], p[ia + 2],
      p[ib], p[ib + 1], p[ib + 2],
      p[ic], p[ic + 1], p[ic + 2],
      cx, cy, cz,
    );
    const dx = hit.qx - cx, dy = hit.qy - cy, dz = hit.qz - cz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist >= radius) continue;

    const pen = radius - dist;
    const nx = dist > 0 ? dx / dist : 0;
    const ny = dist > 0 ? dy / dist : 1;
    const nz = dist > 0 ? dz / dist : 0;
    const denom = wa * hit.u * hit.u + wb * hit.v * hit.v + wc * hit.w * hit.w;
    if (denom <= 0) continue;

    const scale = pen / denom;
    if (wa > 0 && hit.u > 0) {
      const sa = wa * hit.u * scale;
      p[ia] += sa * nx; p[ia + 1] += sa * ny; p[ia + 2] += sa * nz;
    }
    if (wb > 0 && hit.v > 0) {
      const sb = wb * hit.v * scale;
      p[ib] += sb * nx; p[ib + 1] += sb * ny; p[ib + 2] += sb * nz;
    }
    if (wc > 0 && hit.w > 0) {
      const sc = wc * hit.w * scale;
      p[ic] += sc * nx; p[ic + 1] += sc * ny; p[ic + 2] += sc * nz;
    }
  }

  projectVerticesAgainstSphere(p, w, cx, cy, cz, radius);
}
