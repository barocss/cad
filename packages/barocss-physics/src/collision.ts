import type { Body, BoxShape, CapsuleShape, Hit, PhysicsContact, SphereShape, Vec3 } from './internal-types.js';
import { error } from './validation.js';
import { add, sub, scale, dot, cross, inverse, rotate, localPoint, worldPoint, inverseInertia } from './math.js';
import { capsuleBox, capsuleCapsule } from './capsule-contact.js';
import { solveStaticTangent } from './contact-tangent.js';
import { contactApplication, normalContactApplication, emptyContactContribution, combineContactContributions } from './contact-contribution.js';
import type { ContactContribution } from './contact-contribution.js';

const UNIT_X: Vec3 = [1, 0, 0];
const UNIT_Y: Vec3 = [0, 1, 0];
const UNIT_Z: Vec3 = [0, 0, 1];

function capsuleCenter(body: Body, point: Vec3): Vec3 {
  const half = (body.shape as CapsuleShape).halfLengthM;
  const local = localPoint(body, point);
  return worldPoint(body, [0, Math.max(-half, Math.min(half, local[1])), 0]);
}
function boxSupportFromAxes(pos: Vec3, a0: Vec3, a1: Vec3, a2: Vec3, extents: Vec3, dx: number, dy: number, dz: number): Vec3 {
  const p0 = a0[0] * dx + a0[1] * dy + a0[2] * dz;
  const o0 = Math.abs(p0) <= 1e-12 ? 0 : p0 > 0 ? extents[0] : -extents[0];
  let rx = a0[0] * o0, ry = a0[1] * o0, rz = a0[2] * o0;
  const p1 = a1[0] * dx + a1[1] * dy + a1[2] * dz;
  const o1 = Math.abs(p1) <= 1e-12 ? 0 : p1 > 0 ? extents[1] : -extents[1];
  rx += a1[0] * o1; ry += a1[1] * o1; rz += a1[2] * o1;
  const p2 = a2[0] * dx + a2[1] * dy + a2[2] * dz;
  const o2 = Math.abs(p2) <= 1e-12 ? 0 : p2 > 0 ? extents[2] : -extents[2];
  rx += a2[0] * o2; ry += a2[1] * o2; rz += a2[2] * o2;
  return [pos[0] + rx, pos[1] + ry, pos[2] + rz];
}
function sphereSphere(a: Body, b: Body): Hit | null {
  const aRadius = (a.shape as SphereShape).radiusM;
  const bRadius = (b.shape as SphereShape).radiusM;
  const dx = b.positionM[0] - a.positionM[0];
  const dy = b.positionM[1] - a.positionM[1];
  const dz = b.positionM[2] - a.positionM[2];
  const distance = Math.hypot(dx, dy, dz);
  if (distance > aRadius + bRadius) return null;
  let nx: number, ny: number, nz: number;
  if (distance === 0) {
    nx = 1; ny = 0; nz = 0;
  } else {
    const invD = 1 / distance;
    nx = dx * invD; ny = dy * invD; nz = dz * invD;
  }
  const ax = a.positionM[0] + nx * aRadius, ay = a.positionM[1] + ny * aRadius, az = a.positionM[2] + nz * aRadius;
  const bx = b.positionM[0] - nx * bRadius, by = b.positionM[1] - ny * bRadius, bz = b.positionM[2] - nz * bRadius;
  return { normal: [nx, ny, nz], penetration: Math.max(0, aRadius + bRadius - distance),
    pointM: [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5] };
}
function sphereBox(sphere: Body, box: Body): Hit | null {
  const radius = (sphere.shape as SphereShape).radiusM;
  const extents = (box.shape as BoxShape).halfExtentsM;
  const relative = localPoint(box, sphere.positionM);
  const rx = relative[0], ry = relative[1], rz = relative[2];
  const ex = extents[0], ey = extents[1], ez = extents[2];
  const nx = Math.max(-ex, Math.min(ex, rx));
  const ny = Math.max(-ey, Math.min(ey, ry));
  const nz = Math.max(-ez, Math.min(ez, rz));
  const tx = nx - rx, ty = ny - ry, tz = nz - rz;
  const distance = Math.hypot(tx, ty, tz);
  if (distance > radius) return null;
  if (distance > 0) {
    const invD = 1 / distance;
    return { normal: rotate(box.orientation, [tx * invD, ty * invD, tz * invD]),
      penetration: Math.max(0, radius - distance), pointM: worldPoint(box, [nx, ny, nz]) };
  }
  // Inside or on a face: axis X, Y, Z; negative face first on a tie.
  let axis = 0, side = -1, faceDistance = Infinity;
  for (let index = 0; index < 3; index++) {
    const e = extents[index], r = relative[index];
    const gapNeg = e + r;
    if (gapNeg < faceDistance) { faceDistance = gapNeg; axis = index; side = -1; }
    const gapPos = e - r;
    if (gapPos < faceDistance) { faceDistance = gapPos; axis = index; side = 1; }
  }
  const nearest: Vec3 = [nx, ny, nz];
  const localNormal: Vec3 = [0, 0, 0];
  localNormal[axis] = -side;
  nearest[axis] = side * extents[axis];
  return { normal: rotate(box.orientation, localNormal), penetration: radius + faceDistance,
    pointM: worldPoint(box, nearest) };
}
function capsuleSphere(capsule: Body, sphere: Body): Hit | null {
  const center = capsuleCenter(capsule, sphere.positionM);
  const dx = sphere.positionM[0] - center[0];
  const dy = sphere.positionM[1] - center[1];
  const dz = sphere.positionM[2] - center[2];
  const distance = Math.hypot(dx, dy, dz);
  const capsuleRadius = (capsule.shape as CapsuleShape).radiusM;
  const sphereRadius = (sphere.shape as SphereShape).radiusM;
  if (distance > capsuleRadius + sphereRadius) return null;
  let nx: number, ny: number, nz: number;
  if (distance === 0) {
    nx = 1; ny = 0; nz = 0;
  } else {
    const invD = 1 / distance;
    nx = dx * invD; ny = dy * invD; nz = dz * invD;
  }
  const ax = center[0] + nx * capsuleRadius, ay = center[1] + ny * capsuleRadius, az = center[2] + nz * capsuleRadius;
  const bx = sphere.positionM[0] - nx * sphereRadius, by = sphere.positionM[1] - ny * sphereRadius, bz = sphere.positionM[2] - nz * sphereRadius;
  return { normal: [nx, ny, nz], penetration: Math.max(0, capsuleRadius + sphereRadius - distance),
    pointM: [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5] };
}
function boxClosestPointFromAxes(pos: Vec3, a0: Vec3, a1: Vec3, a2: Vec3, extents: Vec3, target: Vec3): Vec3 {
  const rx = target[0] - pos[0], ry = target[1] - pos[1], rz = target[2] - pos[2];
  const p0 = Math.max(-extents[0], Math.min(extents[0], a0[0] * rx + a0[1] * ry + a0[2] * rz));
  const p1 = Math.max(-extents[1], Math.min(extents[1], a1[0] * rx + a1[1] * ry + a1[2] * rz));
  const p2 = Math.max(-extents[2], Math.min(extents[2], a2[0] * rx + a2[1] * ry + a2[2] * rz));
  return [
    pos[0] + a0[0] * p0 + a1[0] * p1 + a2[0] * p2,
    pos[1] + a0[1] * p0 + a1[1] * p1 + a2[1] * p2,
    pos[2] + a0[2] * p0 + a1[2] * p1 + a2[2] * p2,
  ];
}
const satAxes = new Float64Array(45);
function boxBox(a: Body, b: Body): Hit | null {
  const qA = a.orientation, qB = b.orientation;
  const a0 = rotate(qA, UNIT_X), a1 = rotate(qA, UNIT_Y), a2 = rotate(qA, UNIT_Z);
  const b0 = rotate(qB, UNIT_X), b1 = rotate(qB, UNIT_Y), b2 = rotate(qB, UNIT_Z);
  const extentA = (a.shape as BoxShape).halfExtentsM, extentB = (b.shape as BoxShape).halfExtentsM;
  const exA0 = extentA[0], exA1 = extentA[1], exA2 = extentA[2];
  const exB0 = extentB[0], exB1 = extentB[1], exB2 = extentB[2];
  const dx = b.positionM[0] - a.positionM[0];
  const dy = b.positionM[1] - a.positionM[1];
  const dz = b.positionM[2] - a.positionM[2];
  const a00 = a0[0], a01 = a0[1], a02 = a0[2];
  const a10 = a1[0], a11 = a1[1], a12 = a1[2];
  const a20 = a2[0], a21 = a2[1], a22 = a2[2];
  const b00 = b0[0], b01 = b0[1], b02 = b0[2];
  const b10 = b1[0], b11 = b1[1], b12 = b1[2];
  const b20 = b2[0], b21 = b2[1], b22 = b2[2];
  // Fill the 6 face axes first; only fill the 9 cross-product axes if all 6 face axes overlap.
  satAxes[0] = a00; satAxes[1] = a01; satAxes[2] = a02;
  satAxes[3] = a10; satAxes[4] = a11; satAxes[5] = a12;
  satAxes[6] = a20; satAxes[7] = a21; satAxes[8] = a22;
  satAxes[9] = b00; satAxes[10] = b01; satAxes[11] = b02;
  satAxes[12] = b10; satAxes[13] = b11; satAxes[14] = b12;
  satAxes[15] = b20; satAxes[16] = b21; satAxes[17] = b22;
  let bestX = 1, bestY = 0, bestZ = 0, bestOverlap = Infinity, bestAxisOffset = 0;
  for (let pass = 0; pass < 2; pass++) {
    let start: number, end: number;
    if (pass === 0) {
      start = 0; end = 18;
    } else {
      satAxes[18] = a01 * b02 - a02 * b01; satAxes[19] = a02 * b00 - a00 * b02; satAxes[20] = a00 * b01 - a01 * b00;
      satAxes[21] = a01 * b12 - a02 * b11; satAxes[22] = a02 * b10 - a00 * b12; satAxes[23] = a00 * b11 - a01 * b10;
      satAxes[24] = a01 * b22 - a02 * b21; satAxes[25] = a02 * b20 - a00 * b22; satAxes[26] = a00 * b21 - a01 * b20;
      satAxes[27] = a11 * b02 - a12 * b01; satAxes[28] = a12 * b00 - a10 * b02; satAxes[29] = a10 * b01 - a11 * b00;
      satAxes[30] = a11 * b12 - a12 * b11; satAxes[31] = a12 * b10 - a10 * b12; satAxes[32] = a10 * b11 - a11 * b10;
      satAxes[33] = a11 * b22 - a12 * b21; satAxes[34] = a12 * b20 - a10 * b22; satAxes[35] = a10 * b21 - a11 * b20;
      satAxes[36] = a21 * b02 - a22 * b01; satAxes[37] = a22 * b00 - a20 * b02; satAxes[38] = a20 * b01 - a21 * b00;
      satAxes[39] = a21 * b12 - a22 * b11; satAxes[40] = a22 * b10 - a20 * b12; satAxes[41] = a20 * b11 - a21 * b10;
      satAxes[42] = a21 * b22 - a22 * b21; satAxes[43] = a22 * b20 - a20 * b22; satAxes[44] = a20 * b21 - a21 * b20;
      start = 18; end = 45;
    }
    for (let o = start; o < end; o += 3) {
      const cx = satAxes[o], cy = satAxes[o + 1], cz = satAxes[o + 2];
      const length = Math.hypot(cx, cy, cz);
      if (length < 1e-12) continue;
      const invLen = 1 / length;
      const ax = cx * invLen, ay = cy * invLen, az = cz * invLen;
      const radiusA = exA0 * Math.abs(a00 * ax + a01 * ay + a02 * az)
        + exA1 * Math.abs(a10 * ax + a11 * ay + a12 * az)
        + exA2 * Math.abs(a20 * ax + a21 * ay + a22 * az);
      const radiusB = exB0 * Math.abs(b00 * ax + b01 * ay + b02 * az)
        + exB1 * Math.abs(b10 * ax + b11 * ay + b12 * az)
        + exB2 * Math.abs(b20 * ax + b21 * ay + b22 * az);
      const signedDistance = dx * ax + dy * ay + dz * az;
      const overlap = radiusA + radiusB - Math.abs(signedDistance);
      if (overlap < -1e-12) return null;
      if (overlap < bestOverlap) {
        bestOverlap = overlap;
        bestAxisOffset = o;
        const sign = signedDistance < 0 ? -1 : 1;
        bestX = ax * sign; bestY = ay * sign; bestZ = az * sign;
      }
    }
  }
  const pen = Math.max(0, bestOverlap);
  let aPoint: Vec3, bPoint: Vec3;
  if (bestAxisOffset < 9) {
    // Reference face belongs to A: project B's deepest support point onto A so the contact stays
    // on the actual incident contact rather than pulling toward A's center (#4532).
    bPoint = boxSupportFromAxes(b.positionM, b0, b1, b2, extentB, -bestX, -bestY, -bestZ);
    aPoint = boxClosestPointFromAxes(a.positionM, a0, a1, a2, extentA, bPoint);
  } else if (bestAxisOffset < 18) {
    // Reference face belongs to B: project A's deepest support point onto B.
    aPoint = boxSupportFromAxes(a.positionM, a0, a1, a2, extentA, bestX, bestY, bestZ);
    bPoint = boxClosestPointFromAxes(b.positionM, b0, b1, b2, extentB, aPoint);
  } else {
    aPoint = boxSupportFromAxes(a.positionM, a0, a1, a2, extentA, bestX, bestY, bestZ);
    bPoint = boxSupportFromAxes(b.positionM, b0, b1, b2, extentB, -bestX, -bestY, -bestZ);
  }
  return { normal: [bestX, bestY, bestZ], penetration: pen,
    pointM: [(aPoint[0] + bPoint[0]) * 0.5, (aPoint[1] + bPoint[1]) * 0.5, (aPoint[2] + bPoint[2]) * 0.5] };
}
export function detect(a: Body, b: Body): Hit | null {
  if (a.shape.kind === 'sphere' && b.shape.kind === 'sphere') return sphereSphere(a, b);
  if (a.shape.kind === 'sphere' && b.shape.kind === 'box') return sphereBox(a, b);
  if (a.shape.kind === 'box' && b.shape.kind === 'sphere') {
    const hit = sphereBox(b, a);
    return hit && { ...hit, normal: scale(hit.normal, -1) };
  }
  if (a.shape.kind === 'capsule' && b.shape.kind === 'sphere') return capsuleSphere(a, b);
  if (a.shape.kind === 'sphere' && b.shape.kind === 'capsule') {
    const hit = capsuleSphere(b, a);
    return hit && { ...hit, normal: scale(hit.normal, -1) };
  }
  if (a.shape.kind === 'box' && b.shape.kind === 'box') return boxBox(a, b);
  if (a.shape.kind === 'capsule' && b.shape.kind === 'box') return capsuleBox(a, b);
  if (a.shape.kind === 'box' && b.shape.kind === 'capsule') {
    const hit = capsuleBox(b, a);
    return hit && { ...hit, normal: scale(hit.normal, -1) };
  }
  if (a.shape.kind === 'capsule' && b.shape.kind === 'capsule') return capsuleCapsule(a, b);
  return null;
}
export function sphereOverlaps(center: Vec3, radius: number, body: Body): boolean {
  if (body.shape.kind === 'sphere') {
    return Math.hypot(center[0] - body.positionM[0], center[1] - body.positionM[1], center[2] - body.positionM[2]) <= radius + body.shape.radiusM;
  }
  if (body.shape.kind === 'capsule') {
    const c = capsuleCenter(body, center);
    return Math.hypot(center[0] - c[0], center[1] - c[1], center[2] - c[2]) <= radius + body.shape.radiusM;
  }
  const extents = body.shape.halfExtentsM;
  const local = localPoint(body, center);
  return Math.hypot(
    Math.max(0, Math.abs(local[0]) - extents[0]),
    Math.max(0, Math.abs(local[1]) - extents[1]),
    Math.max(0, Math.abs(local[2]) - extents[2]),
  ) <= radius;
}
function raySphere(origin: Vec3, direction: Vec3, center: Vec3, radius: number): number | null {
  const relative = sub(origin, center);
  const c = dot(relative, relative) - radius ** 2;
  if (c <= 0) return 0;
  const projection = dot(relative, direction);
  const discriminant = projection ** 2 - c;
  return projection > 0 || discriminant < 0 ? null : -projection - Math.sqrt(discriminant);
}
export function rayDistance(origin: Vec3, direction: Vec3, body: Body): number | null {
  if (body.shape.kind === 'sphere') return raySphere(origin, direction, body.positionM, body.shape.radiusM);
  const localOrigin = localPoint(body, origin);
  const localDirection = rotate(inverse(body.orientation), direction);
  if (body.shape.kind === 'capsule') {
    const { radiusM: radius, halfLengthM: half } = body.shape;
    const closest: Vec3 = [0, Math.max(-half, Math.min(half, localOrigin[1])), 0];
    if (Math.hypot(...sub(localOrigin, closest)) <= radius) return 0;
    const results: number[] = [];
    for (const y of [-half, half]) {
      const hit = raySphere(localOrigin, localDirection, [0, y, 0], radius);
      if (hit !== null) results.push(hit);
    }
    const a = localDirection[0] ** 2 + localDirection[2] ** 2;
    if (a > 1e-12) {
      const b = 2 * (localOrigin[0] * localDirection[0] + localOrigin[2] * localDirection[2]);
      const c = localOrigin[0] ** 2 + localOrigin[2] ** 2 - radius ** 2;
      const discriminant = b ** 2 - 4 * a * c;
      if (discriminant >= 0) for (const sign of [-1, 1]) {
        const hit = (-b + sign * Math.sqrt(discriminant)) / (2 * a);
        const y = localOrigin[1] + localDirection[1] * hit;
        if (hit >= 0 && y >= -half && y <= half) results.push(hit);
      }
    }
    return results.length ? Math.min(...results) : null;
  }
  let near = -Infinity, far = Infinity;
  for (let index = 0; index < 3; index++) {
    const lower = -body.shape.halfExtentsM[index];
    const upper = body.shape.halfExtentsM[index];
    const component = localDirection[index];
    if (Math.abs(component) < 1e-12) {
      if (localOrigin[index] < lower || localOrigin[index] > upper) return null;
      continue;
    }
    const first = (lower - localOrigin[index]) / component;
    const second = (upper - localOrigin[index]) / component;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (far < near) return null;
  }
  return far < 0 ? null : Math.max(0, near);
}
export function solve(a: Body, b: Body, hit: Hit): { normalImpulseNs: number; tangentImpulseNs: Vec3; contribution: ContactContribution } {
  const inverseTotal = a.inverseMass + b.inverseMass;
  if (inverseTotal === 0) return { normalImpulseNs: 0, tangentImpulseNs: [0, 0, 0], contribution: emptyContactContribution() };
  const armA = sub(hit.pointM, a.positionM), armB = sub(hit.pointM, b.positionM);
  const pointVelocityA = add(a.velocityMps, cross(a.angularVelocityRadps, armA));
  const pointVelocityB = add(b.velocityMps, cross(b.angularVelocityRadps, armB));
  const relativeSpeed = dot(hit.normal, sub(pointVelocityB, pointVelocityA));
  const torqueAxisA = cross(armA, hit.normal), torqueAxisB = cross(armB, hit.normal);
  const effectiveMass = inverseTotal + dot(torqueAxisA, inverseInertia(a, torqueAxisA))
    + dot(torqueAxisB, inverseInertia(b, torqueAxisB));
  let impulse = 0;
  if (relativeSpeed < 0) {
    const bounce = -relativeSpeed > 0.5 ? Math.min(a.restitution, b.restitution) : 0;
    impulse = -(1 + bounce) * relativeSpeed / effectiveMass;
  }
  const contribution = normalContactApplication(a.positionM, b.positionM, armA, armB,
    hit.normal, torqueAxisA, torqueAxisB, impulse);
  a.angularVelocityRadps = sub(a.angularVelocityRadps, scale(inverseInertia(a, torqueAxisA), impulse));
  b.angularVelocityRadps = add(b.angularVelocityRadps, scale(inverseInertia(b, torqueAxisB), impulse));
  for (let i = 0; i < 3; i++) {
    a.velocityMps[i] -= hit.normal[i] * impulse * a.inverseMass;
    b.velocityMps[i] += hit.normal[i] * impulse * b.inverseMass;
    a.positionM[i] -= hit.normal[i] * hit.penetration * a.inverseMass / inverseTotal;
    b.positionM[i] += hit.normal[i] * hit.penetration * b.inverseMass / inverseTotal;
  }
  const staticFriction = Math.sqrt(a.frictionStatic * b.frictionStatic);
  if (impulse === 0 || staticFriction === 0) {
    return { normalImpulseNs: impulse, tangentImpulseNs: [0, 0, 0], contribution };
  }
  // A sphere against a fixed box acts at its radial surface. Reconstruct
  // that lever directly; subtracting projected coordinates can shorten it
  // by one representable word and change the exact Coulomb boundary.
  const frictionArmA = a.shape.kind === 'sphere' && b.kind === 'static' && b.shape.kind === 'box'
    ? scale(hit.normal, a.shape.radiusM) : sub(hit.pointM, a.positionM);
  const frictionArmB = b.shape.kind === 'sphere' && a.kind === 'static' && a.shape.kind === 'box'
    ? scale(hit.normal, -b.shape.radiusM) : sub(hit.pointM, b.positionM);
  const afterA = add(a.velocityMps, cross(a.angularVelocityRadps, frictionArmA));
  const afterB = add(b.velocityMps, cross(b.angularVelocityRadps, frictionArmB));
  const relative = sub(afterB, afterA);
  const normalSquared = dot(hit.normal, hit.normal);
  if (!(normalSquared > 0) || !Number.isFinite(normalSquared)) {
    error('NUMERIC_LIMIT', 'unsafe tangent projection');
  }
  // Project onto the actual normal plane without assuming exact unit length.
  // Axial normal-only motion then produces exactly zero tangent.
  const tangent = scale(cross(cross(hit.normal, relative), hit.normal), 1 / normalSquared);
  const speed = Math.hypot(...tangent);
  if (speed === 0) return { normalImpulseNs: impulse, tangentImpulseNs: [0, 0, 0], contribution };
  const direction = scale(tangent, 1 / speed);
  const tangentAxisA = cross(frictionArmA, direction), tangentAxisB = cross(frictionArmB, direction);
  const tangentMass = inverseTotal + dot(tangentAxisA, inverseInertia(a, tangentAxisA))
    + dot(tangentAxisB, inverseInertia(b, tangentAxisB));
  const required = speed / tangentMass;
  const sticking = solveStaticTangent(a, b, frictionArmA, frictionArmB,
    hit.normal, direction, speed, tangentMass);
  const dynamicFriction = Math.sqrt(a.frictionDynamic * b.frictionDynamic);
  const tangentImpulse = sticking.magnitudeNs <= staticFriction * impulse
    ? sticking.impulseNs : scale(direction, -Math.min(required, dynamicFriction * impulse));
  const tangentContribution = contactApplication(a.positionM, b.positionM, frictionArmA, frictionArmB, tangentImpulse);
  a.velocityMps = sub(a.velocityMps, scale(tangentImpulse, a.inverseMass));
  b.velocityMps = add(b.velocityMps, scale(tangentImpulse, b.inverseMass));
  a.angularVelocityRadps = sub(a.angularVelocityRadps,
    inverseInertia(a, cross(frictionArmA, tangentImpulse)));
  b.angularVelocityRadps = add(b.angularVelocityRadps,
    inverseInertia(b, cross(frictionArmB, tangentImpulse)));
  return { normalImpulseNs: impulse, tangentImpulseNs: tangentImpulse,
    contribution: combineContactContributions(contribution, tangentContribution) };
}
export function validateResult(bodies: Body[], contacts: PhysicsContact[]): void {
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    const p = body.positionM;
    if (!Number.isFinite(p[0]) || Math.abs(p[0]) > 10000 ||
        !Number.isFinite(p[1]) || Math.abs(p[1]) > 10000 ||
        !Number.isFinite(p[2]) || Math.abs(p[2]) > 10000) {
      error('NUMERIC_LIMIT', `${body.id} position exceeded bounds`);
    }
    const v = body.velocityMps;
    if (!Number.isFinite(v[0]) || Math.abs(v[0]) > 1000 ||
        !Number.isFinite(v[1]) || Math.abs(v[1]) > 1000 ||
        !Number.isFinite(v[2]) || Math.abs(v[2]) > 1000) {
      error('NUMERIC_LIMIT', `${body.id} velocity exceeded bounds`);
    }
    const w = body.angularVelocityRadps;
    if (!Number.isFinite(w[0]) || Math.abs(w[0]) > 1000 ||
        !Number.isFinite(w[1]) || Math.abs(w[1]) > 1000 ||
        !Number.isFinite(w[2]) || Math.abs(w[2]) > 1000) {
      error('NUMERIC_LIMIT', `${body.id} angularVelocity exceeded bounds`);
    }
    const q = body.orientation;
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1]) || !Number.isFinite(q[2]) || !Number.isFinite(q[3]) ||
        Math.abs(Math.hypot(q[0], q[1], q[2], q[3]) - 1) > 1e-12) {
      error('NUMERIC_LIMIT', `${body.id} orientation exceeded tolerance`);
    }
  }
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i], n = c.normalAtoB, pt = c.pointM, t = c.tangentImpulseNs;
    if (!Number.isFinite(c.impulseNs) || !Number.isFinite(c.penetrationM) ||
        !Number.isFinite(n[0]) || !Number.isFinite(n[1]) || !Number.isFinite(n[2]) ||
        !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) || !Number.isFinite(pt[2]) ||
        !Number.isFinite(t[0]) || !Number.isFinite(t[1]) || !Number.isFinite(t[2])) {
      error('NUMERIC_LIMIT', 'unsafe contact result');
    }
  }
}
