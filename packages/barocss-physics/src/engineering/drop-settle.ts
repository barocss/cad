import { brepMassProperties, tessellateBrep } from '@barocss/cad';
import { createPhysicsWorld } from '../world.js';
import type { Geometry, PhysicsCommand, PhysicsModel, QuatXYZW, Vec3 } from '../types.js';
import type { Quat, Vec3 as MutVec3 } from '../internal-types.js';
import { MAX_ANGULAR_IMPULSE_NMS, MAX_IMPULSE_NS, MAX_STEPS } from '../limits.js';
import { dot, inverse, multiplyQuaternion, rotate, scale, sub } from '../math.js';
import {
  assertFiniteNumber,
  assertVec3,
  clamp,
  engineeringError,
  normalizePose,
  normalizeVec3,
  quaternionFromZToAxis,
  transformPoint,
} from './math.js';
import type { DropSettleInput, DropSettlePartInput, DropSettleResult } from './types.js';

interface ResolvedDropPart {
  readonly massKg: number;
  readonly geometry: Extract<Geometry, { kind: 'box' | 'sphere' | 'capsule' }>;
  readonly localCenterMM: MutVec3;
  readonly initialCenterMM: MutVec3;
  readonly initialOrientation: Quat;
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
    if (!proxy || typeof proxy !== 'object' || proxy.body.kind !== 'dynamic') {
      engineeringError('INVALID_CONFIG', 'cad-proxy drop part must be a dynamic CadSurfaceProxy');
    }
    const geom = proxy.collider.geometry;
    if (geom.kind !== 'box' && geom.kind !== 'sphere' && geom.kind !== 'capsule') {
      engineeringError('INVALID_CONFIG', 'unsupported CadSurfaceProxy collider geometry');
    }
    const localCenterMM: MutVec3 = [proxy.sourceCenterMM[0], proxy.sourceCenterMM[1], proxy.sourceCenterMM[2]];
    let initialCenterMM: MutVec3;
    let initialOrientation: Quat;
    if (part.initialPose !== undefined) {
      const pose = normalizePose(part.initialPose, 'part.initialPose');
      initialCenterMM = transformPoint(pose, localCenterMM);
      initialOrientation = pose.orientationXYZW;
    } else {
      initialCenterMM = [
        proxy.body.initial.positionM[0] * 1000,
        proxy.body.initial.positionM[1] * 1000,
        proxy.body.initial.positionM[2] * 1000,
      ];
      initialOrientation = [
        proxy.body.initial.orientationXYZW[0],
        proxy.body.initial.orientationXYZW[1],
        proxy.body.initial.orientationXYZW[2],
        proxy.body.initial.orientationXYZW[3],
      ];
    }
    return {
      massKg: proxy.body.massKg,
      geometry: geom,
      localCenterMM,
      initialCenterMM,
      initialOrientation,
    };
  }

  if (part.kind === 'brep') {
    const massKg = part.massKgOverride !== undefined
      ? assertFiniteNumber(part.massKgOverride, 'part.massKgOverride', 1e-6, 1e6)
      : (() => {
          const densityGPerCm3 = resolveBrepDensityGPerCm3(part);
          const props = brepMassProperties(part.brep, densityGPerCm3, part.massPropertiesOptions);
          return assertFiniteNumber(props.mass / 1000, 'brep massKg', 1e-6, 1e6);
        })();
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
    const localCenterMM: MutVec3 = [
      (min[0] + max[0]) * 0.5,
      (min[1] + max[1]) * 0.5,
      (min[2] + max[2]) * 0.5,
    ];
    const halfExtentsM: MutVec3 = [
      assertFiniteNumber(Math.max((max[0] - min[0]) / 2000, 0.0001), 'brep halfExtentsM[0]', 0.0001, 1000),
      assertFiniteNumber(Math.max((max[1] - min[1]) / 2000, 0.0001), 'brep halfExtentsM[1]', 0.0001, 1000),
      assertFiniteNumber(Math.max((max[2] - min[2]) / 2000, 0.0001), 'brep halfExtentsM[2]', 0.0001, 1000),
    ];
    const pose = normalizePose(part.initialPose, 'part.initialPose');
    return {
      massKg,
      geometry: { kind: 'box', halfExtentsM },
      localCenterMM,
      initialCenterMM: transformPoint(pose, localCenterMM),
      initialOrientation: pose.orientationXYZW,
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
    : [...planeNormal];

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
  const initialSupportM = supportExtentM(resolved.geometry, resolved.initialOrientation, planeNormal);
  const initialClearanceM = dot(sub(initialCenterM, planeOriginM), planeNormal) - initialSupportM;
  if (initialClearanceM < -0.005) {
    engineeringError('INITIAL_OVERLAP', `part starts ${(Math.abs(initialClearanceM) * 1000).toFixed(3)} mm below the datum plane`);
  }

  // Construct static datum floor box whose local +Z face sits exactly on datumPlane.
  const floorHalfSpanM = 50;
  const floorHalfThicknessM = 0.5;
  const floorOrientation = quaternionFromZToAxis(planeNormal);
  const floorCenterM = sub(planeOriginM, scale(planeNormal, floorHalfThicknessM));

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
