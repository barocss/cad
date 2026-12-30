import { brepMassProperties, tessellateBrep } from '@barocss/cad';
import { createPhysicsWorld } from '../world.js';
import type { Geometry, PhysicsCommand, PhysicsModel, QuatXYZW, Vec3 } from '../types.js';
import type { Quat, Vec3 as MutVec3 } from '../internal-types.js';
import { MAX_ANGULAR_IMPULSE_NMS, MAX_IMPULSE_NS, MAX_STEPS } from '../limits.js';
import { add, cross, dot, inverse, multiplyQuaternion, rotate, scale, sub } from '../math.js';
import {
  assertFiniteNumber,
  assertNormalizedQuat,
  assertVec3,
  clamp,
  engineeringError,
  normalizePose,
  normalizeVec3,
  quaternionFromZToAxis,
  transformPoint,
} from './math.js';
import type { DropSettleInput, DropSettlePartInput, DropSettleResult } from './types.js';

type Mat3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

interface ResolvedBrepBodyData {
  /** Deduplicated mesh vertices relative to the true B-Rep CoM (in meters, body-local). */
  readonly localVerticesM: readonly MutVec3[];
  /** Inverse inertia tensor about CoM in body-local frame (kg^-1·m^-2). */
  readonly invInertiaLocal: Mat3;
}

interface ResolvedDropPart {
  readonly massKg: number;
  readonly geometry: Extract<Geometry, { kind: 'box' | 'sphere' | 'capsule' }>;
  readonly localCenterMM: MutVec3;
  readonly initialCenterMM: MutVec3;
  readonly initialOrientation: Quat;
  readonly brepBody?: ResolvedBrepBodyData;
}

/** 27-neighbor spatial vertex welding to deduplicate B-Rep tessellation vertices without half-cell splits. */
function weldLocalVerticesM(positionsMM: ArrayLike<number>, comLocalMM: MutVec3, tolM = 1e-5): MutVec3[] {
  const buckets = new Map<string, MutVec3[]>();
  const unique: MutVec3[] = [];
  const tolSq = tolM * tolM;
  const invTol = 1 / tolM;
  for (let i = 0; i < positionsMM.length; i += 3) {
    const vx = (positionsMM[i] - comLocalMM[0]) / 1000;
    const vy = (positionsMM[i + 1] - comLocalMM[1]) / 1000;
    const vz = (positionsMM[i + 2] - comLocalMM[2]) / 1000;
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) continue;
    const cx = Math.floor(vx * invTol);
    const cy = Math.floor(vy * invTol);
    const cz = Math.floor(vz * invTol);
    let found = false;
    for (let dx = -1; dx <= 1 && !found; dx++) {
      for (let dy = -1; dy <= 1 && !found; dy++) {
        for (let dz = -1; dz <= 1 && !found; dz++) {
          const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const p = list[k];
            const ex = vx - p[0], ey = vy - p[1], ez = vz - p[2];
            if (ex * ex + ey * ey + ez * ez <= tolSq) {
              found = true;
              break;
            }
          }
        }
      }
    }
    if (!found) {
      const pt: MutVec3 = [vx, vy, vz];
      unique.push(pt);
      const key = `${cx},${cy},${cz}`;
      const list = buckets.get(key);
      if (list) list.push(pt);
      else buckets.set(key, [pt]);
    }
  }
  return unique;
}

function invertSymmetricMat3(m: Mat3, fallbackDiagKgM2: number): Mat3 {
  const a = m[0][0], b = m[0][1], c = m[0][2];
  const d = m[1][1], e = m[1][2], f = m[2][2];
  const c00 = d * f - e * e;
  const c01 = c * e - b * f;
  const c02 = b * e - c * d;
  const c11 = a * f - c * c;
  const c12 = b * c - a * e;
  const c22 = a * d - b * b;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || det <= 1e-24) {
    const inv = 1 / Math.max(fallbackDiagKgM2, 1e-9);
    return [[inv, 0, 0], [0, inv, 0], [0, 0, inv]];
  }
  const invDet = 1 / det;
  return [
    [c00 * invDet, c01 * invDet, c02 * invDet],
    [c01 * invDet, c11 * invDet, c12 * invDet],
    [c02 * invDet, c12 * invDet, c22 * invDet],
  ];
}

function mulMat3Vec3(m: Mat3, v: MutVec3): MutVec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

/** Transforms body-local inverse inertia into world frame: R * invI_local * R^T. */
function worldInvInertia(q: Quat, invILocal: Mat3): Mat3 {
  const r0 = rotate(q, [1, 0, 0]);
  const r1 = rotate(q, [0, 1, 0]);
  const r2 = rotate(q, [0, 0, 1]);
  // Rows of R are [r0[row], r1[row], r2[row]]
  const R: Mat3 = [
    [r0[0], r1[0], r2[0]],
    [r0[1], r1[1], r2[1]],
    [r0[2], r1[2], r2[2]],
  ];
  // T = R * invILocal
  const T: Mat3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      T[i][j] = R[i][0] * invILocal[0][j] + R[i][1] * invILocal[1][j] + R[i][2] * invILocal[2][j];
    }
  }
  // Out = T * R^T
  const out: Mat3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = T[i][0] * R[j][0] + T[i][1] * R[j][1] + T[i][2] * R[j][2];
    }
  }
  return out;
}

/** Selects the body-local principal axis (±X/±Y/±Z) most aligned with datum plane normal at initial pose. */
function defaultReferenceUpAxis(initialOrientation: Quat, planeNormal: MutVec3): MutVec3 {
  const localNormal = rotate(inverse(initialOrientation), planeNormal);
  let bestAxis = 2;
  let bestAbs = Math.abs(localNormal[2]);
  for (let axis = 0; axis < 2; axis++) {
    const absVal = Math.abs(localNormal[axis]);
    if (absVal > bestAbs) {
      bestAbs = absVal;
      bestAxis = axis;
    }
  }
  const up: MutVec3 = [0, 0, 0];
  up[bestAxis] = localNormal[bestAxis] >= 0 ? 1 : -1;
  return up;
}

function resolveBrepDensityGPerCm3(part: Extract<DropSettlePartInput, { kind: 'brep' }>): number {
  const hasG = part.densityGPerCm3 !== undefined;
  const hasKg = part.densityKgPerM3 !== undefined;
  if (!hasG && !hasKg) {
    engineeringError('INVALID_CONFIG', 'part (brep) requires densityGPerCm3 or densityKgPerM3');
  }
  const fromG = hasG ? assertFiniteNumber(part.densityGPerCm3, 'part.densityGPerCm3', 1e-9, 1e6) : null;
  const fromKg = hasKg ? assertFiniteNumber(part.densityKgPerM3, 'part.densityKgPerM3', 1e-6, 1e9) / 1000 : null;
  if (fromG !== null && fromKg !== null && Math.abs(fromG - fromKg) > 1e-6 * Math.max(fromG, fromKg)) {
    engineeringError('INVALID_CONFIG', 'part specifies inconsistent densityGPerCm3 and densityKgPerM3');
  }
  return fromG ?? fromKg!;
}

function resolveDropPart(part: DropSettlePartInput): ResolvedDropPart {
  if (!part || typeof part !== 'object') {
    engineeringError('INVALID_CONFIG', 'part must be an object');
  }

  if (part.kind === 'box') {
    const massKg = assertFiniteNumber(part.massKg, 'part.massKg', 1e-6, 1e6);
    const halfMM = assertVec3(part.halfExtentsMM, 'part.halfExtentsMM');
    const halfM: MutVec3 = [
      assertFiniteNumber(halfMM[0] / 1000, 'part.halfExtentsMM[0] (m)', 0.0001, 1000),
      assertFiniteNumber(halfMM[1] / 1000, 'part.halfExtentsMM[1] (m)', 0.0001, 1000),
      assertFiniteNumber(halfMM[2] / 1000, 'part.halfExtentsMM[2] (m)', 0.0001, 1000),
    ];
    const pose = normalizePose(part.initialPose, 'part.initialPose');
    return {
      massKg,
      geometry: { kind: 'box', halfExtentsM: halfM },
      localCenterMM: [0, 0, 0],
      initialCenterMM: pose.positionMM,
      initialOrientation: pose.orientationXYZW,
    };
  }

  if (part.kind === 'sphere') {
    const massKg = assertFiniteNumber(part.massKg, 'part.massKg', 1e-6, 1e6);
    const radiusM = assertFiniteNumber(part.radiusMM / 1000, 'part.radiusMM (m)', 0.0001, 1000);
    const pose = normalizePose(part.initialPose, 'part.initialPose');
    return {
      massKg,
      geometry: { kind: 'sphere', radiusM },
      localCenterMM: [0, 0, 0],
      initialCenterMM: pose.positionMM,
      initialOrientation: pose.orientationXYZW,
    };
  }

  if (part.kind === 'capsule') {
    const massKg = assertFiniteNumber(part.massKg, 'part.massKg', 1e-6, 1e6);
    const radiusM = assertFiniteNumber(part.radiusMM / 1000, 'part.radiusMM (m)', 0.0001, 1000);
    const halfLengthM = assertFiniteNumber(part.halfLengthMM / 1000, 'part.halfLengthMM (m)', 0.0001, 1000);
    const pose = normalizePose(part.initialPose, 'part.initialPose');
    return {
      massKg,
      geometry: { kind: 'capsule', radiusM, halfLengthM },
      localCenterMM: [0, 0, 0],
      initialCenterMM: pose.positionMM,
      initialOrientation: pose.orientationXYZW,
    };
  }

  if (part.kind === 'cad-proxy') {
    const proxy = part.proxy;
    if (!proxy || typeof proxy !== 'object' || !proxy.body || proxy.body.kind !== 'dynamic' || !proxy.collider) {
      engineeringError('INVALID_CONFIG', 'cad-proxy drop part must be a dynamic CadSurfaceProxy');
    }
    const geom = proxy.collider.geometry;
    if (geom.kind !== 'box' && geom.kind !== 'sphere' && geom.kind !== 'capsule') {
      engineeringError('INVALID_CONFIG', 'unsupported CadSurfaceProxy collider geometry');
    }
    const massKg = assertFiniteNumber(proxy.body.massKg, 'cad-proxy.body.massKg', 1e-6, 1e6);
    const localCenterMM = assertVec3(proxy.sourceCenterMM, 'cad-proxy.sourceCenterMM');
    let initialCenterMM: MutVec3;
    let initialOrientation: Quat;
    if (part.initialPose !== undefined) {
      const pose = normalizePose(part.initialPose, 'part.initialPose');
      initialCenterMM = transformPoint(pose, localCenterMM);
      initialOrientation = pose.orientationXYZW;
    } else {
      const initPosM = assertVec3(proxy.body.initial?.positionM, 'cad-proxy.body.initial.positionM');
      initialCenterMM = [initPosM[0] * 1000, initPosM[1] * 1000, initPosM[2] * 1000];
      initialOrientation = assertNormalizedQuat(
        proxy.body.initial?.orientationXYZW,
        'cad-proxy.body.initial.orientationXYZW',
      );
    }
    return {
      massKg,
      geometry: geom,
      localCenterMM,
      initialCenterMM,
      initialOrientation,
    };
  }

  if (part.kind === 'brep') {
    if (!part.brep || typeof part.brep !== 'object') {
      engineeringError('INVALID_CONFIG', 'part.brep must be a valid B-Rep object');
    }
    const hasDensity = part.densityGPerCm3 !== undefined || part.densityKgPerM3 !== undefined;
    const densityGPerCm3 = hasDensity ? resolveBrepDensityGPerCm3(part) : 1;
    const props = brepMassProperties(part.brep, densityGPerCm3, part.massPropertiesOptions);
    const propsMassKg = assertFiniteNumber(props.mass / 1000, 'brep massKg', 1e-9, 1e9);
    const massKg = part.massKgOverride !== undefined
      ? assertFiniteNumber(part.massKgOverride, 'part.massKgOverride', 1e-6, 1e6)
      : assertFiniteNumber(propsMassKg, 'brep massKg', 1e-6, 1e6);
    const mesh = tessellateBrep(part.brep, part.massPropertiesOptions?.segmentsPerQuarter !== undefined
      ? { segmentsPerQuarter: part.massPropertiesOptions.segmentsPerQuarter }
      : undefined);
    if (mesh.positions.length < 9) {
      engineeringError('INVALID_CONFIG', 'brep tessellated to an empty mesh');
    }
    const min: MutVec3 = [Infinity, Infinity, Infinity];
    const max: MutVec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const v = mesh.positions[i + axis];
        if (v < min[axis]) min[axis] = v;
        if (v > max[axis]) max[axis] = v;
      }
    }
    const localCenterMM = assertVec3([props.centroid[0], props.centroid[1], props.centroid[2]], 'brep.centroid');
    const halfExtentsM: MutVec3 = [
      assertFiniteNumber(Math.max((max[0] - min[0]) / 2000, 0.0001), 'brep halfExtentsM[0]', 0.0001, 1000),
      assertFiniteNumber(Math.max((max[1] - min[1]) / 2000, 0.0001), 'brep halfExtentsM[1]', 0.0001, 1000),
      assertFiniteNumber(Math.max((max[2] - min[2]) / 2000, 0.0001), 'brep halfExtentsM[2]', 0.0001, 1000),
    ];
    const inertiaScale = 1e-9 * (part.massKgOverride !== undefined ? massKg / propsMassKg : 1);
    const inertiaLocal: Mat3 = [
      [props.inertia[0][0] * inertiaScale, props.inertia[0][1] * inertiaScale, props.inertia[0][2] * inertiaScale],
      [props.inertia[1][0] * inertiaScale, props.inertia[1][1] * inertiaScale, props.inertia[1][2] * inertiaScale],
      [props.inertia[2][0] * inertiaScale, props.inertia[2][1] * inertiaScale, props.inertia[2][2] * inertiaScale],
    ];
    const fallbackDiag = (massKg / 3) * (halfExtentsM[0] ** 2 + halfExtentsM[1] ** 2 + halfExtentsM[2] ** 2) * 0.5;
    const invInertiaLocal = invertSymmetricMat3(inertiaLocal, fallbackDiag);
    const localVerticesM = weldLocalVerticesM(mesh.positions, localCenterMM);
    if (localVerticesM.length < 3) {
      engineeringError('INVALID_CONFIG', 'brep tessellated to fewer than 3 unique vertices');
    }
    const pose = normalizePose(part.initialPose, 'part.initialPose');
    return {
      massKg,
      geometry: { kind: 'box', halfExtentsM },
      localCenterMM,
      initialCenterMM: transformPoint(pose, localCenterMM),
      initialOrientation: pose.orientationXYZW,
      brepBody: { localVerticesM, invInertiaLocal },
    };
  }

  engineeringError('INVALID_CONFIG', 'unsupported drop part kind');
}

/** Support radius of a primitive geometry along a unit direction (in metres). */
function supportExtentM(
  geometry: Extract<Geometry, { kind: 'box' | 'sphere' | 'capsule' }>,
  orientation: Quat,
  direction: MutVec3,
): number {
  if (geometry.kind === 'sphere') {
    return geometry.radiusM;
  }
  if (geometry.kind === 'capsule') {
    const axisY = rotate(orientation, [0, 1, 0]);
    return geometry.radiusM + geometry.halfLengthM * Math.abs(dot(axisY, direction));
  }
  const ax = rotate(orientation, [1, 0, 0]);
  const ay = rotate(orientation, [0, 1, 0]);
  const az = rotate(orientation, [0, 0, 1]);
  return (
    geometry.halfExtentsM[0] * Math.abs(dot(ax, direction)) +
    geometry.halfExtentsM[1] * Math.abs(dot(ay, direction)) +
    geometry.halfExtentsM[2] * Math.abs(dot(az, direction))
  );
}

/** Conservative minimum principal moment of inertia (kg·m²) for bounded viscous damping. */
function minPrincipalInertiaKgM2(
  massKg: number,
  geometry: Extract<Geometry, { kind: 'box' | 'sphere' | 'capsule' }>,
): number {
  if (geometry.kind === 'sphere') {
    return 0.4 * massKg * geometry.radiusM * geometry.radiusM;
  }
  if (geometry.kind === 'capsule') {
    const r = geometry.radiusM;
    return 0.4 * massKg * r * r;
  }
  const [hx, hy, hz] = geometry.halfExtentsM;
  const ix = (massKg / 3) * (hy * hy + hz * hz);
  const iy = (massKg / 3) * (hx * hx + hz * hz);
  const iz = (massKg / 3) * (hx * hx + hy * hy);
  return Math.min(ix, iy, iz);
}

/**
 * Simulate a CAD part, B-Rep solid, or CAD surface proxy dropping under gravity onto a datum plane
 * using `@barocss/physics`'s `createPhysicsWorld`, and report its settled pose, contact height,
 * tilt angle, and convergence status.
 */
export function simulateDropSettle(input: DropSettleInput): DropSettleResult {
  if (!input || typeof input !== 'object') {
    engineeringError('INVALID_CONFIG', 'simulateDropSettle input must be an object');
  }

  const resolved = resolveDropPart(input.part);
  const planeOriginMM: MutVec3 = input.datumPlane?.originMM !== undefined
    ? assertVec3(input.datumPlane.originMM, 'datumPlane.originMM')
    : [0, 0, 0];
  const planeNormal: MutVec3 = input.datumPlane?.normal !== undefined
    ? normalizeVec3(assertVec3(input.datumPlane.normal, 'datumPlane.normal'), 'datumPlane.normal')
    : [0, 0, 1];
  const gravityMps2: MutVec3 = input.gravityMps2 !== undefined
    ? assertVec3(input.gravityMps2, 'gravityMps2')
    : scale(planeNormal, -9.81);
  if (dot(gravityMps2, planeNormal) >= -1e-6) {
    engineeringError('INVALID_CONFIG', 'gravityMps2 must accelerate the part toward the datum plane');
  }

  const fixedStepSeconds = input.fixedStepSeconds !== undefined
    ? assertFiniteNumber(input.fixedStepSeconds, 'fixedStepSeconds', 1 / 240, 1 / 30)
    : 1 / 120;
  const maxSteps = input.maxSteps !== undefined
    ? Math.floor(assertFiniteNumber(input.maxSteps, 'maxSteps', 1, MAX_STEPS))
    : 600;
  const restitution = input.material?.restitution !== undefined
    ? assertFiniteNumber(input.material.restitution, 'material.restitution', 0, 1)
    : 0;
  const staticFriction = input.material?.staticFriction !== undefined
    ? assertFiniteNumber(input.material.staticFriction, 'material.staticFriction', 0.01, 2)
    : 0.5;
  const dynamicFriction = input.material?.dynamicFriction !== undefined
    ? assertFiniteNumber(input.material.dynamicFriction, 'material.dynamicFriction', 0, staticFriction)
    : Math.min(0.4, staticFriction);
  const linearDamping = input.linearDamping !== undefined
    ? assertFiniteNumber(input.linearDamping, 'linearDamping', 0, 100)
    : 1.5;
  const angularDamping = input.angularDamping !== undefined
    ? assertFiniteNumber(input.angularDamping, 'angularDamping', 0, 100)
    : 3.0;
  const linearToleranceMps = input.linearToleranceMps !== undefined
    ? assertFiniteNumber(input.linearToleranceMps, 'linearToleranceMps', 1e-9, 10)
    : 0.005;
  const angularToleranceRadps = input.angularToleranceRadps !== undefined
    ? assertFiniteNumber(input.angularToleranceRadps, 'angularToleranceRadps', 1e-9, 10)
    : 0.01;
  const settleWindowSteps = input.settleWindowSteps !== undefined
    ? Math.floor(assertFiniteNumber(input.settleWindowSteps, 'settleWindowSteps', 1, maxSteps))
    : Math.min(20, maxSteps);
  const referenceUpAxis: MutVec3 = input.referenceUpAxis !== undefined
    ? normalizeVec3(assertVec3(input.referenceUpAxis, 'referenceUpAxis'), 'referenceUpAxis')
    : defaultReferenceUpAxis(resolved.initialOrientation, planeNormal);

  // Validate initial clearance: reject deep initial penetration below datum plane.
  const initialCenterM: MutVec3 = [
    resolved.initialCenterMM[0] / 1000,
    resolved.initialCenterMM[1] / 1000,
    resolved.initialCenterMM[2] / 1000,
  ];
  const planeOriginM: MutVec3 = [
    planeOriginMM[0] / 1000,
    planeOriginMM[1] / 1000,
    planeOriginMM[2] / 1000,
  ];

  if (resolved.brepBody) {
    const { localVerticesM, invInertiaLocal } = resolved.brepBody;
    const minVertexClearanceM = (posM: MutVec3, q: Quat): { minDistM: number; lowestWorldM: MutVec3 } => {
      let minDistM = Infinity;
      let lowestWorldM: MutVec3 = [...posM];
      for (let i = 0; i < localVerticesM.length; i++) {
        const wPos = add(posM, rotate(q, localVerticesM[i]));
        const d = dot(sub(wPos, planeOriginM), planeNormal);
        if (d < minDistM) {
          minDistM = d;
          lowestWorldM = wPos;
        }
      }
      return { minDistM, lowestWorldM };
    };

    const initClear = minVertexClearanceM(initialCenterM, resolved.initialOrientation);
    if (initClear.minDistM < -0.005) {
      engineeringError(
        'INITIAL_OVERLAP',
        `part starts ${(Math.abs(initClear.minDistM) * 1000).toFixed(3)} mm below the datum plane`,
      );
    }

    // Exact rigid-body vertex-against-datum-plane PGS contact solver about true B-Rep CoM and inertia.
    const invMass = 1 / resolved.massKg;
    const inertiaLocalExact = invertSymmetricMat3(invInertiaLocal, 1e-6);
    const kineticEnergyJ = (v: MutVec3, w: MutVec3, q: Quat): number => {
      const linKe = 0.5 * resolved.massKg * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
      const wLocal = rotate(inverse(q), w);
      const iwLocal = mulMat3Vec3(inertiaLocalExact, wLocal);
      const rotKe = 0.5 * dot(wLocal, iwLocal);
      return linKe + Math.max(0, rotKe);
    };
    const integrateOrientation = (dtStep: number): void => {
      const omegaMag = Math.hypot(omegaRadps[0], omegaRadps[1], omegaRadps[2]);
      if (omegaMag > 1e-12) {
        const halfAngle = 0.5 * omegaMag * dtStep;
        const s = Math.sin(halfAngle) / omegaMag;
        const dq: Quat = [omegaRadps[0] * s, omegaRadps[1] * s, omegaRadps[2] * s, Math.cos(halfAngle)];
        const rawQ = multiplyQuaternion(dq, quat);
        const qNorm = Math.hypot(rawQ[0], rawQ[1], rawQ[2], rawQ[3]) || 1;
        quat = [rawQ[0] / qNorm, rawQ[1] / qNorm, rawQ[2] / qNorm, rawQ[3] / qNorm];
      }
    };
    const integratePose = (dtStep: number): void => {
      posM = add(posM, scale(velMps, dtStep));
      integrateOrientation(dtStep);
    };
    const aNormal = dot(gravityMps2, planeNormal);
    let posM: MutVec3 = [...initialCenterM];
    let quat: Quat = [...resolved.initialOrientation];
    let velMps: MutVec3 = [0, 0, 0];
    let omegaRadps: MutVec3 = [0, 0, 0];
    let converged = false;
    let settleCount = 0;
    let stepsSimulated = 0;
    let hadFinalContact = false;
    const substeps = 2;
    const dtSub = fixedStepSeconds / substeps;
    const contactTolM = 1e-5;

    for (let step = 0; step < maxSteps; step++) {
      stepsSimulated = step + 1;
      let stepContact = false;

      for (let subIdx = 0; subIdx < substeps; subIdx++) {
        // 1. For elastic free-flight impact (restitution > 0), advance cleanly to exact quadratic TOI when crossing datum.
        let dtRem = dtSub;
        let elasticToiSplit = false;
        if (restitution > 1e-6) {
          let minToi = Infinity;
          let alreadyTouching = false;
          for (let i = 0; i < localVerticesM.length; i++) {
            const rW = rotate(quat, localVerticesM[i]);
            const wPos = add(posM, rW);
            const dist = dot(sub(wPos, planeOriginM), planeNormal);
            if (dist <= contactTolM) {
              alreadyTouching = true;
              break;
            }
            const vc = add(velMps, cross(omegaRadps, rW));
            const vn0 = dot(vc, planeNormal);
            const dEnd = dist + vn0 * dtSub + 0.5 * aNormal * dtSub * dtSub;
            if (dEnd <= contactTolM) {
              const disc = vn0 * vn0 - 2 * aNormal * dist;
              if (disc >= 0 && aNormal < -1e-12) {
                const toi = (-vn0 - Math.sqrt(disc)) / aNormal;
                if (toi >= 0 && toi < minToi) minToi = toi;
              }
            }
          }
          if (!alreadyTouching && Number.isFinite(minToi) && minToi > 0 && minToi < dtSub) {
            // Exact constant-acceleration advance to datum contact (dist === 0)
            posM = add(posM, add(scale(velMps, minToi), scale(gravityMps2, 0.5 * minToi * minToi)));
            integrateOrientation(minToi);
            velMps = add(velMps, scale(gravityMps2, minToi));
            dtRem = dtSub - minToi;
            elasticToiSplit = true;
          }
        }

        // 2. Apply gravity prior to contact solve (unless elastic TOI split applied exact gravity up to impact)
        if (!elasticToiSplit) {
          velMps = add(velMps, scale(gravityMps2, dtSub));
        }

        // 3. Detect active contact vertices at current pose (or predicted penetration) against datum plane
        const invIWorld = worldInvInertia(quat, invInertiaLocal);
        const contacts: { rW: MutVec3; dist: number; preVn: number; jnAcc: number; jfAcc: MutVec3 }[] = [];
        for (let i = 0; i < localVerticesM.length; i++) {
          const rW = rotate(quat, localVerticesM[i]);
          const wPos = add(posM, rW);
          const dist = dot(sub(wPos, planeOriginM), planeNormal);
          const vc = add(velMps, cross(omegaRadps, rW));
          const vn = dot(vc, planeNormal);
          if (dist <= contactTolM || (!elasticToiSplit && dist + vn * dtRem <= 0)) {
            contacts.push({ rW, dist, preVn: vn, jnAcc: 0, jfAcc: [0, 0, 0] });
          }
        }

        const inContactSub = contacts.length > 0;
        if (inContactSub) {
          stepContact = true;
          const keBeforeContact = kineticEnergyJ(velMps, omegaRadps, quat);
          // 4. Split-impulse sequential impulse (PGS) normal + accumulated Coulomb friction disk
          for (let iter = 0; iter < 8; iter++) {
            for (let c = 0; c < contacts.length; c++) {
              const ct = contacts[c];
              const vc = add(velMps, cross(omegaRadps, ct.rW));
              const vn = dot(vc, planeNormal);
              const rn = cross(ct.rW, planeNormal);
              const invIRn = mulMat3Vec3(invIWorld, rn);
              const kn = invMass + dot(rn, invIRn);
              if (kn <= 1e-18) continue;

              const restBias = ct.dist <= contactTolM * 2 && ct.preVn < -0.05 ? -restitution * ct.preVn : 0;
              const gapBias = restBias > 0 ? 0 : (ct.dist > 0 ? ct.dist / dtRem : 0);
              const rawJn = (-vn - gapBias + restBias) / kn;
              const nextJnAcc = Math.max(0, ct.jnAcc + rawJn);
              const dJn = nextJnAcc - ct.jnAcc;
              ct.jnAcc = nextJnAcc;

              if (dJn !== 0) {
                const jVec = scale(planeNormal, dJn);
                velMps = add(velMps, scale(jVec, invMass));
                omegaRadps = add(omegaRadps, mulMat3Vec3(invIWorld, cross(ct.rW, jVec)));
              }

              // Accumulated tangential Coulomb friction projected onto ||jfAcc|| <= mu * jnAcc
              const vcAfter = add(velMps, cross(omegaRadps, ct.rW));
              const vt = sub(vcAfter, scale(planeNormal, dot(vcAfter, planeNormal)));
              const vtMag = Math.hypot(vt[0], vt[1], vt[2]);
              let nextJf: MutVec3 = [ct.jfAcc[0], ct.jfAcc[1], ct.jfAcc[2]];
              if (vtMag > 1e-12) {
                const tHat: MutVec3 = [vt[0] / vtMag, vt[1] / vtMag, vt[2] / vtMag];
                const rt = cross(ct.rW, tHat);
                const kt = invMass + dot(rt, mulMat3Vec3(invIWorld, rt));
                if (kt > 1e-18) {
                  const deltaJt = -vtMag / kt;
                  nextJf = add(nextJf, scale(tHat, deltaJt));
                }
              }
              const mu = vtMag < 0.05 ? staticFriction : dynamicFriction;
              const maxFriction = mu * ct.jnAcc;
              const nextJfMag = Math.hypot(nextJf[0], nextJf[1], nextJf[2]);
              if (nextJfMag > maxFriction) {
                nextJf = maxFriction > 0 ? scale(nextJf, maxFriction / nextJfMag) : [0, 0, 0];
              }
              const dJf = sub(nextJf, ct.jfAcc);
              ct.jfAcc = nextJf;
              if (dJf[0] !== 0 || dJf[1] !== 0 || dJf[2] !== 0) {
                velMps = add(velMps, scale(dJf, invMass));
                omegaRadps = add(omegaRadps, mulMat3Vec3(invIWorld, cross(ct.rW, dJf)));
              }
            }
          }
          // Enforce passive unilateral contact energy non-increase (E_post <= E_pre).
          const keAfterContact = kineticEnergyJ(velMps, omegaRadps, quat);
          if (keAfterContact > keBeforeContact + 1e-12 && keAfterContact > 1e-12) {
            const energyScale = Math.sqrt(Math.max(0, keBeforeContact) / keAfterContact);
            velMps = scale(velMps, energyScale);
            omegaRadps = scale(omegaRadps, energyScale);
          }
        }

        // 5. Bounded exponential viscous damping
        if (linearDamping > 0 && inContactSub) {
          velMps = scale(velMps, Math.exp(-linearDamping * dtSub));
        }
        if (angularDamping > 0) {
          const effAng = inContactSub ? angularDamping : angularDamping * 0.25;
          omegaRadps = scale(omegaRadps, Math.exp(-effAng * dtSub));
        }

        // 6. Integrate pose over remaining substep (exact constant-accel post-impact step on elastic TOI split)
        if (elasticToiSplit) {
          posM = add(posM, add(scale(velMps, dtRem), scale(gravityMps2, 0.5 * dtRem * dtRem)));
          integrateOrientation(dtRem);
          velMps = add(velMps, scale(gravityMps2, dtRem));
        } else {
          integratePose(dtRem);
        }

        const postClear = minVertexClearanceM(posM, quat);
        if (postClear.minDistM < 0) {
          posM = add(posM, scale(planeNormal, -postClear.minDistM));
          const vnPost = dot(velMps, planeNormal);
          if (vnPost < 0) {
            velMps = sub(velMps, scale(planeNormal, vnPost));
          }
        }
      }

      const endClear = minVertexClearanceM(posM, quat);
      hadFinalContact = stepContact || Math.abs(endClear.minDistM) <= 0.001;
      const linSpeed = Math.hypot(velMps[0], velMps[1], velMps[2]);
      const angSpeed = Math.hypot(omegaRadps[0], omegaRadps[1], omegaRadps[2]);

      if (hadFinalContact && linSpeed <= linearToleranceMps && angSpeed <= angularToleranceRadps) {
        settleCount++;
        if (settleCount >= settleWindowSteps) {
          converged = true;
          break;
        }
      } else {
        settleCount = 0;
      }
    }

    const finalPositionMM: MutVec3 = [posM[0] * 1000, posM[1] * 1000, posM[2] * 1000];
    const translationMM = sub(finalPositionMM, rotate(quat, resolved.localCenterMM));
    const finalClear = minVertexClearanceM(posM, quat);
    const datumElevationMM = dot(planeOriginMM, planeNormal);
    const clearanceToDatumMM = finalClear.minDistM * 1000;
    const contactHeightMM = datumElevationMM + clearanceToDatumMM;

    const settledUp = rotate(quat, referenceUpAxis);
    const tiltAngleRad = Math.acos(clamp(dot(settledUp, planeNormal), -1, 1));
    const tiltAngleDeg = (tiltAngleRad * 180) / Math.PI;

    const qRel = multiplyQuaternion(quat, inverse(resolved.initialOrientation));
    const rotationDeltaRad = 2 * Math.acos(clamp(Math.abs(qRel[3]), 0, 1));
    const rotationDeltaDeg = (rotationDeltaRad * 180) / Math.PI;

    const contactPointMM: Vec3 | null = hadFinalContact || Math.abs(clearanceToDatumMM) <= 1.0
      ? [finalClear.lowestWorldM[0] * 1000, finalClear.lowestWorldM[1] * 1000, finalClear.lowestWorldM[2] * 1000]
      : null;

    return {
      converged,
      stepsSimulated,
      simulatedTimeSeconds: stepsSimulated * fixedStepSeconds,
      finalPose: {
        positionMM: finalPositionMM,
        orientationXYZW: [...quat] as QuatXYZW,
      },
      partTransformMM: {
        translationMM,
        orientationXYZW: [...quat] as QuatXYZW,
      },
      contactHeightMM,
      clearanceToDatumMM,
      tiltAngleDeg,
      tiltAngleRad,
      rotationDeltaDeg,
      inContact: hadFinalContact || Math.abs(clearanceToDatumMM) <= 1.0,
      linearSpeedMps: Math.hypot(velMps[0], velMps[1], velMps[2]),
      angularSpeedRadps: Math.hypot(omegaRadps[0], omegaRadps[1], omegaRadps[2]),
      contactPointMM,
      massKg: resolved.massKg,
      profileUsed: 'rigid-persistent-box-v1',
    };
  }
  const initialSupportM = supportExtentM(resolved.geometry, resolved.initialOrientation, planeNormal);
  const initialClearanceM = dot(sub(initialCenterM, planeOriginM), planeNormal) - initialSupportM;
  if (initialClearanceM < -0.005) {
    engineeringError('INITIAL_OVERLAP', `part starts ${(Math.abs(initialClearanceM) * 1000).toFixed(3)} mm below the datum plane`);
  }

  // Construct static datum floor box centered directly beneath initialCenterM on datumPlane
  // so arbitrary world-offset CAD coordinates (e.g. 100 m from origin) never fall off the datum.
  const floorHalfSpanM = 50;
  const floorHalfThicknessM = 0.5;
  const floorOrientation = quaternionFromZToAxis(planeNormal);
  const initElevM = dot(sub(initialCenterM, planeOriginM), planeNormal);
  const floorAnchorM = sub(initialCenterM, scale(planeNormal, initElevM));
  const floorCenterM = sub(floorAnchorM, scale(planeNormal, floorHalfThicknessM));

  const bodyId = 'part:drop';
  const floorId = 'fixture:datum';
  const profileUsed: 'rigid-persistent-box-v1' | 'rigid-discrete-v1' =
    resolved.geometry.kind === 'box' ? 'rigid-persistent-box-v1' : 'rigid-discrete-v1';

  const model: PhysicsModel = {
    format: 'barocss-physics-model',
    version: 1,
    revision: 'eng-drop-settle-1',
    frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
    units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
    gravityMps2,
    bodies: [
      {
        id: floorId,
        kind: 'static',
        initial: {
          positionM: floorCenterM,
          orientationXYZW: floorOrientation,
        },
      },
      {
        id: bodyId,
        kind: 'dynamic',
        massKg: resolved.massKg,
        inertia: { kind: 'primitive-com', about: 'com', frame: 'body-local' },
        initial: {
          positionM: initialCenterM,
          orientationXYZW: resolved.initialOrientation,
          velocityMps: [0, 0, 0],
          angularVelocityRadps: [0, 0, 0],
        },
      },
    ],
    colliders: [
      {
        id: 'collider:datum',
        bodyId: floorId,
        geometry: { kind: 'box', halfExtentsM: [floorHalfSpanM, floorHalfSpanM, floorHalfThicknessM] },
        local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
        material: { restitution, friction: { static: staticFriction, dynamic: dynamicFriction } },
        sensor: false,
        ccd: false,
        filter: { categoryBits: 1, maskBits: 65535 },
      },
      {
        id: 'collider:drop',
        bodyId,
        geometry: resolved.geometry,
        local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
        material: { restitution, friction: { static: staticFriction, dynamic: dynamicFriction } },
        sensor: false,
        ccd: false,
        filter: { categoryBits: 1, maskBits: 65535 },
      },
    ],
    joints: [],
    cloths: [],
    fluids: [],
    sourceBindings: [],
  };

  const minInertia = minPrincipalInertiaKgM2(resolved.massKg, resolved.geometry);
  const world = createPhysicsWorld(model, {
    profile: profileUsed,
    fixedStepSeconds,
    broadPhase: 'direct',
  });

  let converged = false;
  let settleCount = 0;
  let lastState = world.getState();

  try {
    for (let step = 0; step < maxSteps; step++) {
      const partState = lastState.bodies.find((b) => b.id === bodyId)!;
      const commands: PhysicsCommand[] = [];

      // Apply gentle bounded viscous damping while in contact or moving to prevent numerical ringing.
      const hasContact = lastState.contacts.length > 0;
      const vSpeed = Math.hypot(...partState.velocityMps);
      if (linearDamping > 0 && hasContact && vSpeed > 1e-9) {
        const factor = Math.min(linearDamping * fixedStepSeconds, 0.45);
        const impulseMag = Math.min(factor * resolved.massKg * vSpeed, MAX_IMPULSE_NS * 0.5);
        const s = -impulseMag / vSpeed;
        commands.push({
          kind: 'impulse',
          bodyId,
          impulseNs: [partState.velocityMps[0] * s, partState.velocityMps[1] * s, partState.velocityMps[2] * s],
        });
      }

      const wSpeed = Math.hypot(...partState.angularVelocityRadps);
      if (angularDamping > 0 && wSpeed > 1e-9) {
        const effectiveDamp = hasContact ? angularDamping : angularDamping * 0.25;
        const factor = Math.min(effectiveDamp * fixedStepSeconds, 0.45);
        const angImpulseMag = Math.min(factor * minInertia * wSpeed, MAX_ANGULAR_IMPULSE_NMS * 0.5);
        const s = -angImpulseMag / wSpeed;
        commands.push({
          kind: 'angularImpulse',
          bodyId,
          angularImpulseNms: [
            partState.angularVelocityRadps[0] * s,
            partState.angularVelocityRadps[1] * s,
            partState.angularVelocityRadps[2] * s,
          ],
        });
      }

      lastState = world.step(commands);
      const nextPart = lastState.bodies.find((b) => b.id === bodyId)!;
      const nextOrientation: Quat = [
        nextPart.orientationXYZW[0],
        nextPart.orientationXYZW[1],
        nextPart.orientationXYZW[2],
        nextPart.orientationXYZW[3],
      ];
      const nextPosM: MutVec3 = [nextPart.positionM[0], nextPart.positionM[1], nextPart.positionM[2]];
      const supportM = supportExtentM(resolved.geometry, nextOrientation, planeNormal);
      const clearanceM = dot(sub(nextPosM, planeOriginM), planeNormal) - supportM;
      const inContactNow = lastState.contacts.length > 0 || Math.abs(clearanceM) <= 0.001;
      const linSpeed = Math.hypot(...nextPart.velocityMps);
      const angSpeed = Math.hypot(...nextPart.angularVelocityRadps);

      if (inContactNow && linSpeed <= linearToleranceMps && angSpeed <= angularToleranceRadps) {
        settleCount++;
        if (settleCount >= settleWindowSteps) {
          converged = true;
          break;
        }
      } else {
        settleCount = 0;
      }
    }
  } finally {
    world.dispose();
  }

  const finalBody = lastState.bodies.find((b) => b.id === bodyId)!;
  const finalOrientation: Quat = [
    finalBody.orientationXYZW[0],
    finalBody.orientationXYZW[1],
    finalBody.orientationXYZW[2],
    finalBody.orientationXYZW[3],
  ];
  const finalPositionMM: MutVec3 = [
    finalBody.positionM[0] * 1000,
    finalBody.positionM[1] * 1000,
    finalBody.positionM[2] * 1000,
  ];
  const translationMM = sub(finalPositionMM, rotate(finalOrientation, resolved.localCenterMM));

  const finalSupportMM = supportExtentM(resolved.geometry, finalOrientation, planeNormal) * 1000;
  const centerHeightFromOriginMM = dot(finalPositionMM, planeNormal);
  const datumElevationMM = dot(planeOriginMM, planeNormal);
  const contactHeightMM = centerHeightFromOriginMM - finalSupportMM;
  const clearanceToDatumMM = contactHeightMM - datumElevationMM;

  // Tilt angle between the settled part's reference up axis and datum plane normal.
  const settledUp = rotate(finalOrientation, referenceUpAxis);
  const tiltAngleRad = Math.acos(clamp(dot(settledUp, planeNormal), -1, 1));
  const tiltAngleDeg = (tiltAngleRad * 180) / Math.PI;

  // Total orientation delta relative to initial orientation.
  const qRel = multiplyQuaternion(finalOrientation, inverse(resolved.initialOrientation));
  const rotationDeltaRad = 2 * Math.acos(clamp(Math.abs(qRel[3]), 0, 1));
  const rotationDeltaDeg = (rotationDeltaRad * 180) / Math.PI;

  const contact = lastState.contacts[0];
  const contactPointMM: Vec3 | null = contact
    ? [contact.pointM[0] * 1000, contact.pointM[1] * 1000, contact.pointM[2] * 1000]
    : null;

  return {
    converged,
    stepsSimulated: lastState.stepIndex,
    simulatedTimeSeconds: lastState.timeSeconds,
    finalPose: {
      positionMM: finalPositionMM,
      orientationXYZW: [...finalOrientation] as QuatXYZW,
    },
    partTransformMM: {
      translationMM,
      orientationXYZW: [...finalOrientation] as QuatXYZW,
    },
    contactHeightMM,
    clearanceToDatumMM,
    tiltAngleDeg,
    tiltAngleRad,
    rotationDeltaDeg,
    inContact: lastState.contacts.length > 0 || Math.abs(clearanceToDatumMM) <= 1.0,
    linearSpeedMps: Math.hypot(...finalBody.velocityMps),
    angularSpeedRadps: Math.hypot(...finalBody.angularVelocityRadps),
    contactPointMM,
    massKg: resolved.massKg,
    profileUsed,
  };
}
