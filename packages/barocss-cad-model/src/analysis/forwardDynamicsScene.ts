/**
 * #4789 — Assembly / Robot Document -> `@barocss/physics` PhysicsModel scene builder.
 * Converts instances, solved mate transforms, robot joints, mass/inertia properties (including
 * COTS physical overrides), collision bounds/shapes, floor, and static obstacles into a deterministic
 * SI `@barocss/physics` `PhysicsModel`, with strict numerical and structural input guards.
 */
import type {
  Collider,
  Geometry,
  Joint as PhysicsJoint,
  PhysicsModel,
  QuatXYZW,
  RigidBody,
  SourceBinding,
  Vec3 as PhysicsVec3,
  WorldOptions,
} from '@barocss/physics';
import type { StudioDoc } from '../doc/types';
import { briefMaterial, materialData, materialOf } from '../doc/materials';
import { lookKey } from '../doc/lookKey';
import { solveDoc } from '../assembly/edit';
import { BASE } from '../assembly/mates';
import { cutDocOf } from '../assembly/cuts';
import { looksDocOf } from '../assembly/looks';
import { assertValidPhysicalOverride, resolveBodyPhysicalProperties } from '../assembly/physicalProperties';
import { evaluateDoc, type BodyResult, type EvalResult } from '../engine/evaluate';
import { rotationMatrix, type Mat3 } from '../engine/placement';
import { refusal } from '../engine/refusal';
import { len, sub, unit, type Vec3 } from '../engine/vec3';
import { linkBodies, STANDARD_GRAVITY, type LinkBody } from '../robot/dynamics';
import type { JointTree } from '../robot/joints';
import { partsOf, robotViewOf, treeOf, type RobotView } from '../robot/verbs';
import { digestOf, documentRevision } from '../util/digest';
import { mat3ToQuatXYZW } from './engineeringPhysics';

export type ForwardDynamicsBodyRole = 'dynamic' | 'static' | 'kinematic';
export type ForwardDynamicsColliderShape = 'auto' | 'box' | 'sphere' | 'capsule';
export type ForwardDynamicsSolverMode = 'auto' | 'physics-world' | 'articulated-rnea-contact';

export interface ForwardDynamicsObstacle {
  readonly id: string;
  readonly shape: 'box' | 'sphere';
  readonly positionMm: readonly [number, number, number];
  readonly orientationXYZW?: readonly [number, number, number, number];
  readonly halfExtentsMm?: readonly [number, number, number];
  readonly radiusMm?: number;
  readonly restitution?: number;
  readonly frictionStatic?: number;
  readonly frictionDynamic?: number;
}

export type ForwardDynamicsJointDrive =
  | { readonly mode: 'torque'; readonly torqueNm: number }
  | { readonly mode: 'velocity'; readonly targetSpeedRadps: number; readonly maxTorqueNm?: number; readonly kd?: number }
  | { readonly mode: 'position'; readonly targetRad: number; readonly kp?: number; readonly kd?: number; readonly maxTorqueNm?: number }
  | {
      readonly mode: 'trajectory';
      readonly waypoints: readonly { readonly tSec: number; readonly valueRad: number }[];
      readonly kp?: number;
      readonly kd?: number;
      readonly maxTorqueNm?: number;
    };

export interface ForwardDynamicsExternalLoad {
  readonly bodyId: string;
  readonly forceN?: readonly [number, number, number];
  readonly torqueNm?: readonly [number, number, number];
  readonly startSec?: number;
  readonly endSec?: number;
}

export interface ForwardDynamicsInitialVelocity {
  readonly linearMps?: readonly [number, number, number];
  readonly angularRadps?: readonly [number, number, number];
}

export interface ForwardDynamicsSceneOptions {
  /** Fixed simulation time step in seconds (admitted range: [1/240, 1/30], default: 1/120). */
  readonly dtSec?: number;
  /** Total simulated duration in seconds (default: 1.0 when `steps` is omitted). */
  readonly durationSec?: number;
  /** Explicit step count (positive integer <= 3600; overrides `durationSec` when given). */
  readonly steps?: number;
  /** Gravity acceleration vector in m/s² (default: [0, 0, -9.80665]). */
  readonly gravityMps2?: readonly [number, number, number];
  /** Optional horizontal static floor plane elevation Z in mm (null/undefined omits floor). */
  readonly floorZMm?: number | null;
  /** Optional static obstacle boxes or spheres placed in world coordinates (mm). */
  readonly obstacles?: readonly ForwardDynamicsObstacle[];
  /** Explicit body role overrides keyed by CAD part/instance ID (`'base'`, instance ID, or body key). */
  readonly bodyRoles?: Readonly<Record<string, ForwardDynamicsBodyRole>>;
  /** Explicit collider shape overrides keyed by CAD part/instance ID. */
  readonly colliderShapes?: Readonly<Record<string, ForwardDynamicsColliderShape>>;
  /** Override contact restitution [0, 1] (default: 0.1). */
  readonly restitution?: number;
  /** Override static Coulomb friction coefficient >= 0 (default: 0.5). */
  readonly frictionStatic?: number;
  /** Override dynamic Coulomb friction coefficient >= 0 (default: 0.4). */
  readonly frictionDynamic?: number;
  /** Enable continuous collision detection on dynamic bodies (default: false). */
  readonly enableCcd?: boolean;
  /** Joint torque/effort limit overrides in N·m (or N for prismatic) keyed by robot joint key. */
  readonly jointTorqueLimitsNm?: Readonly<Record<string, number>>;
  /** Joint angle/position limit overrides in rad (or mm for prismatic) keyed by robot joint key. */
  readonly jointLimitsRad?: Readonly<Record<string, readonly [number, number]>>;
  /** Joint drive commands/trajectories keyed by robot joint key. */
  readonly jointDrives?: Readonly<Record<string, ForwardDynamicsJointDrive>>;
  /** Optional external forces/torques applied to dynamic bodies over [startSec, endSec]. */
  readonly externalLoads?: readonly ForwardDynamicsExternalLoad[];
  /** Optional initial velocities keyed by CAD part/instance ID. */
  readonly initialVelocities?: Readonly<Record<string, ForwardDynamicsInitialVelocity>>;
  /** Solver routing mode (`'auto'` selects `@barocss/physics` world whenever admissible, else articulated RNEA+contact). */
  readonly solver?: ForwardDynamicsSolverMode;
  /** Optional pre-evaluated instance bodies (local coordinates) to avoid re-evaluation. */
  readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
  /** Optional joint viscous damping (N·m·s/rad) for articulated multi-body mode (default: 0.05). */
  readonly jointDamping?: number;
  /** Optional initial joint coordinates in radians (or mm for prismatic) for articulated multi-body mode. */
  readonly initialJointValues?: Readonly<Record<string, number>>;
}

export interface ForwardDynamicsBodyMeta {
  readonly physicsId: string;
  readonly cadId: string;
  readonly name: string;
  readonly kind: ForwardDynamicsBodyRole;
  readonly colliderShape: 'box' | 'sphere' | 'capsule';
  readonly massKg: number;
  readonly centerOffsetLocalMm: readonly [number, number, number];
  readonly halfExtentsM: readonly [number, number, number];
  readonly initialPositionM: readonly [number, number, number];
  readonly initialOrientationXYZW: QuatXYZW;
  readonly isFloor: boolean;
  readonly isObstacle: boolean;
  readonly restitution: number;
  readonly frictionStatic: number;
  readonly frictionDynamic: number;
}

export interface ForwardDynamicsJointMeta {
  readonly physicsId: string | null;
  readonly jointKey: string;
  readonly kind: 'fixed' | 'hinge' | 'prismatic';
  readonly parentCadId: string;
  readonly childCadId: string;
  readonly parentPhysicsId: string;
  readonly childPhysicsId: string;
  readonly axisWorld: readonly [number, number, number];
  readonly anchorWorldM: readonly [number, number, number];
  readonly torqueLimitNm: number | null;
  readonly angleLimitsRad: readonly [number, number] | null;
  readonly drive: ForwardDynamicsJointDrive | null;
}

export interface ArticulatedSceneContext {
  readonly tree: JointTree;
  readonly linkBodies: ReadonlyMap<string, LinkBody>;
  readonly initialQ: Readonly<Record<string, number>>;
  readonly jointDamping: number;
  readonly linkLocalBoundsMm: ReadonlyMap<string, { readonly min: Vec3; readonly max: Vec3; readonly placementR: Mat3; readonly placementT: Vec3 }>;
}

export interface ForwardDynamicsScene {
  readonly engine: 'barocss-physics-world' | 'articulated-rnea-contact';
  readonly engineReason: string;
  readonly model: PhysicsModel | null;
  readonly worldOptions: WorldOptions | null;
  readonly dtSec: number;
  readonly steps: number;
  readonly durationSec: number;
  readonly gravityMps2: readonly [number, number, number];
  readonly floorZMm: number | null;
  readonly bodyMeta: readonly ForwardDynamicsBodyMeta[];
  readonly bodyByPhysicsId: ReadonlyMap<string, ForwardDynamicsBodyMeta>;
  readonly bodyByCadId: ReadonlyMap<string, ForwardDynamicsBodyMeta>;
  readonly jointMeta: readonly ForwardDynamicsJointMeta[];
  readonly externalLoads: readonly ForwardDynamicsExternalLoad[];
  readonly articulatedContext: ArticulatedSceneContext | null;
  readonly sceneDigest: string;
}

type EvaluateFn = (doc: StudioDoc) => Promise<EvalResult | null>;

const MIN_DT_SEC = 1 / 240;
const MAX_DT_SEC = 1 / 30;
const MAX_SIM_STEPS = 3600;
const PHYSICS_MAX_HINGE_LIMIT = Math.PI / 2;
const FLOOR_HALF_EXTENT_M = 25;
const FLOOR_HALF_THICKNESS_M = 0.05;
const DEFAULT_RESTITUTION = 0.1;
const DEFAULT_FRICTION_STATIC = 0.5;
const DEFAULT_FRICTION_DYNAMIC = 0.4;
const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const IDENTITY_QUAT: QuatXYZW = [0, 0, 0, 1];

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function assertFiniteVec3(v: unknown, label: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isFiniteNum)) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `${label} must be a 3-element finite number vector.`);
  }
  return [v[0], v[1], v[2]];
}

function assertUnitQuat(v: unknown, label: string): QuatXYZW {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(isFiniteNum)) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `${label} must be a 4-element finite XYZW quaternion.`);
  }
  const n = Math.hypot(v[0], v[1], v[2], v[3]);
  if (!(n > 1e-9)) throw refusal('FORWARD_DYNAMICS_INPUT', `${label} quaternion must have non-zero norm.`);
  return [v[0] / n, v[1] / n, v[2] / n, v[3] / n];
}

function applyMat3(R: Mat3, p: readonly [number, number, number]): Vec3 {
  return [
    R[0] * p[0] + R[1] * p[1] + R[2] * p[2],
    R[3] * p[0] + R[4] * p[1] + R[5] * p[2],
    R[6] * p[0] + R[7] * p[1] + R[8] * p[2],
  ];
}

function applyMat3T(R: Mat3, p: readonly [number, number, number]): Vec3 {
  return [
    R[0] * p[0] + R[3] * p[1] + R[6] * p[2],
    R[1] * p[0] + R[4] * p[1] + R[7] * p[2],
    R[2] * p[0] + R[5] * p[1] + R[8] * p[2],
  ];
}

function sanitizeEntityId(raw: string, prefix: string, used: Set<string>): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._:-]/g, '_');
  let base = /^[A-Za-z]/.test(cleaned) ? cleaned : `${prefix}_${cleaned || 'e'}`;
  if (base.length > 56) base = base.slice(0, 56);
  let cand = base;
  let k = 2;
  while (used.has(cand)) {
    const suffix = `_${k++}`;
    cand = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  used.add(cand);
  return cand;
}

function densityGPerCm3Of(doc: StudioDoc, body: BodyResult): number {
  const own = doc.bodies?.[lookKey(doc.nodes, body)]?.material;
  const requested = own === undefined || own === '' ? briefMaterial(doc) : own;
  const known = typeof requested === 'string' ? materialData(requested) : undefined;
  return (known ?? materialOf(undefined)).density;
}

function combineBounds(bodies: readonly BodyResult[]): { min: Vec3; max: Vec3 } | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of bodies) {
    const lo = b.mesh.bounds.min, hi = b.mesh.bounds.max;
    if (!lo.every(isFiniteNum) || !hi.every(isFiniteNum)) {
      throw refusal('FORWARD_DYNAMICS_SCENE', `Body "${b.key}" has non-finite mesh bounds.`);
    }
    if (lo[0] < minX) minX = lo[0]; if (lo[1] < minY) minY = lo[1]; if (lo[2] < minZ) minZ = lo[2];
    if (hi[0] > maxX) maxX = hi[0]; if (hi[1] > maxY) maxY = hi[1]; if (hi[2] > maxZ) maxZ = hi[2];
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function massKgOfPart(doc: StudioDoc, bodies: readonly BodyResult[], instanceOverride?: unknown): number {
  if (instanceOverride !== undefined) {
    const ov = assertValidPhysicalOverride(instanceOverride, 'instance.physicalOverride');
    return ov.massKg;
  }
  let totalKg = 0;
  for (const b of bodies) {
    const resolved = resolveBodyPhysicalProperties(doc, b);
    if (resolved?.overridden) {
      totalKg += resolved.massKg;
      continue;
    }
    if (b.volume !== null && isFiniteNum(b.volume) && b.volume > 0) {
      totalKg += (b.volume * densityGPerCm3Of(doc, b)) / 1e6;
    }
  }
  if (totalKg > 0) return totalKg;
  // Fallback from bounding box volume with default aluminium density (2.7 g/cm³) when mesh volume is absent.
  const bounds = combineBounds(bodies);
  if (!bounds) return 0;
  const dx = Math.max(1e-3, bounds.max[0] - bounds.min[0]);
  const dy = Math.max(1e-3, bounds.max[1] - bounds.min[1]);
  const dz = Math.max(1e-3, bounds.max[2] - bounds.min[2]);
  return (dx * dy * dz * 2.7) / 1e6;
}

function validateDriveSpec(jointKey: string, drive: ForwardDynamicsJointDrive): void {
  if (!drive || typeof drive !== 'object') {
    throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"] must be an object.`);
  }
  if (drive.mode === 'torque') {
    if (!isFiniteNum(drive.torqueNm)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].torqueNm must be a finite number.`);
    }
    return;
  }
  if (drive.mode === 'velocity') {
    if (!isFiniteNum(drive.targetSpeedRadps)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].targetSpeedRadps must be a finite number.`);
    }
    if (drive.maxTorqueNm !== undefined && (!isFiniteNum(drive.maxTorqueNm) || drive.maxTorqueNm <= 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].maxTorqueNm must be a positive finite number.`);
    }
    if (drive.kd !== undefined && (!isFiniteNum(drive.kd) || drive.kd < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].kd must be a non-negative finite number.`);
    }
    return;
  }
  if (drive.mode === 'position') {
    if (!isFiniteNum(drive.targetRad)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].targetRad must be a finite number.`);
    }
    if (drive.kp !== undefined && (!isFiniteNum(drive.kp) || drive.kp < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].kp must be a non-negative finite number.`);
    }
    if (drive.kd !== undefined && (!isFiniteNum(drive.kd) || drive.kd < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].kd must be a non-negative finite number.`);
    }
    if (drive.maxTorqueNm !== undefined && (!isFiniteNum(drive.maxTorqueNm) || drive.maxTorqueNm <= 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].maxTorqueNm must be a positive finite number.`);
    }
    return;
  }
  if (drive.mode === 'trajectory') {
    if (!Array.isArray(drive.waypoints) || drive.waypoints.length < 2) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].waypoints must contain at least 2 waypoints.`);
    }
    let prevT = -Infinity;
    for (let i = 0; i < drive.waypoints.length; i++) {
      const wp = drive.waypoints[i];
      if (!wp || !isFiniteNum(wp.tSec) || !isFiniteNum(wp.valueRad) || wp.tSec < 0) {
        throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].waypoints[${i}] must have finite non-negative tSec and finite valueRad.`);
      }
      if (wp.tSec <= prevT) {
        throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].waypoints must have strictly increasing tSec.`);
      }
      prevT = wp.tSec;
    }
    if (drive.kp !== undefined && (!isFiniteNum(drive.kp) || drive.kp < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].kp must be a non-negative finite number.`);
    }
    if (drive.kd !== undefined && (!isFiniteNum(drive.kd) || drive.kd < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].kd must be a non-negative finite number.`);
    }
    if (drive.maxTorqueNm !== undefined && (!isFiniteNum(drive.maxTorqueNm) || drive.maxTorqueNm <= 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"].maxTorqueNm must be a positive finite number.`);
    }
    return;
  }
  throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives["${jointKey}"] has unsupported drive mode.`);
}

function validateCommonOptions(options: ForwardDynamicsSceneOptions): {
  dtSec: number;
  steps: number;
  durationSec: number;
  gravityMps2: [number, number, number];
  floorZMm: number | null;
  restitution: number;
  frictionStatic: number;
  frictionDynamic: number;
  jointDamping: number;
  solver: ForwardDynamicsSolverMode;
} {
  if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw refusal('FORWARD_DYNAMICS_INPUT', 'options must be an object.');
  }
  const dtSec = options.dtSec ?? 1 / 120;
  if (!isFiniteNum(dtSec) || dtSec <= 0) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `dtSec must be a finite positive number (got ${String(dtSec)}).`);
  }
  if (dtSec < MIN_DT_SEC - 1e-12 || dtSec > MAX_DT_SEC + 1e-12) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `dtSec must lie within [${MIN_DT_SEC.toFixed(6)}, ${MAX_DT_SEC.toFixed(6)}] s (got ${dtSec}).`);
  }

  let steps: number;
  if (options.steps !== undefined) {
    if (!isFiniteNum(options.steps) || !Number.isInteger(options.steps) || options.steps < 1 || options.steps > MAX_SIM_STEPS) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `steps must be an integer in [1, ${MAX_SIM_STEPS}] (got ${String(options.steps)}).`);
    }
    steps = options.steps;
  } else {
    const duration = options.durationSec ?? 1.0;
    if (!isFiniteNum(duration) || duration <= 0) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `durationSec must be a finite positive number (got ${String(duration)}).`);
    }
    steps = Math.round(duration / dtSec);
    if (steps < 1 || steps > MAX_SIM_STEPS) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `durationSec=${duration} at dtSec=${dtSec} yields ${steps} steps, outside [1, ${MAX_SIM_STEPS}].`);
    }
  }
  const durationSec = steps * dtSec;

  const gravityMps2 = options.gravityMps2 !== undefined
    ? assertFiniteVec3(options.gravityMps2, 'gravityMps2')
    : [0, 0, -STANDARD_GRAVITY] as [number, number, number];
  if (gravityMps2.some(g => Math.abs(g) > 1000)) {
    throw refusal('FORWARD_DYNAMICS_INPUT', 'gravityMps2 components must lie within ±1000 m/s².');
  }

  const floorZMm = options.floorZMm === undefined || options.floorZMm === null ? null : options.floorZMm;
  if (floorZMm !== null && !isFiniteNum(floorZMm)) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `floorZMm must be a finite number or null (got ${String(floorZMm)}).`);
  }

  const restitution = options.restitution ?? DEFAULT_RESTITUTION;
  if (!isFiniteNum(restitution) || restitution < 0 || restitution > 1) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `restitution must be finite in [0, 1] (got ${String(restitution)}).`);
  }
  const frictionStatic = options.frictionStatic ?? DEFAULT_FRICTION_STATIC;
  if (!isFiniteNum(frictionStatic) || frictionStatic < 0 || frictionStatic > 2) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `frictionStatic must be finite in [0, 2] (got ${String(frictionStatic)}).`);
  }
  const frictionDynamic = options.frictionDynamic ?? DEFAULT_FRICTION_DYNAMIC;
  if (!isFiniteNum(frictionDynamic) || frictionDynamic < 0 || frictionDynamic > 2) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `frictionDynamic must be finite in [0, 2] (got ${String(frictionDynamic)}).`);
  }
  if (frictionDynamic > frictionStatic + 1e-12) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `frictionDynamic (${frictionDynamic}) must not exceed frictionStatic (${frictionStatic}).`);
  }

  const jointDamping = options.jointDamping ?? 0.05;
  if (!isFiniteNum(jointDamping) || jointDamping < 0) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `jointDamping must be a non-negative finite number (got ${String(jointDamping)}).`);
  }

  const solver = options.solver ?? 'auto';
  if (solver !== 'auto' && solver !== 'physics-world' && solver !== 'articulated-rnea-contact') {
    throw refusal('FORWARD_DYNAMICS_INPUT', `solver must be 'auto', 'physics-world', or 'articulated-rnea-contact'.`);
  }

  return { dtSec, steps, durationSec, gravityMps2, floorZMm, restitution, frictionStatic, frictionDynamic, jointDamping, solver };
}

type RigidGeometry = Exclude<Geometry, { readonly kind: 'box-interior' }>;

function chooseColliderGeometry(
  shapePref: ForwardDynamicsColliderShape,
  halfExtentsM: readonly [number, number, number],
): RigidGeometry {
  const hx = Math.max(1e-4, halfExtentsM[0]);
  const hy = Math.max(1e-4, halfExtentsM[1]);
  const hz = Math.max(1e-4, halfExtentsM[2]);
  if (shapePref === 'sphere') {
    return { kind: 'sphere', radiusM: Math.max(1e-4, Math.cbrt(hx * hy * hz)) };
  }
  if (shapePref === 'capsule') {
    const r = Math.max(1e-4, Math.min(hx, hy));
    const halfLen = Math.max(1e-4, hz - r);
    return { kind: 'capsule', radiusM: r, halfLengthM: halfLen };
  }
  return { kind: 'box', halfExtentsM: [hx, hy, hz] };
}

interface RawScenePart {
  readonly cadId: string;
  readonly name: string;
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly placementR: Mat3;
  readonly placementT: Vec3;
  readonly massKg: number;
  readonly grounded: boolean;
}

function buildSceneCore(
  doc: StudioDoc,
  baseBodies: readonly BodyResult[],
  instanceMap: ReadonlyMap<string, readonly BodyResult[]>,
  options: ForwardDynamicsSceneOptions = {},
): ForwardDynamicsScene {
  if (!doc || typeof doc !== 'object') {
    throw refusal('FORWARD_DYNAMICS_INPUT', 'doc must be a valid StudioDoc.');
  }
  const cfg = validateCommonOptions(options);
  const solved = solveDoc(doc).doc;
  const instances = (solved.instances ?? []).filter(inst => !inst.hidden);
  const hasInstances = instances.length > 0;

  // Build robot joint tree when assembly instances exist.
  const view: RobotView = { doc, bodies: baseBodies, parts: instanceMap };
  const tree: JointTree | null = hasInstances ? treeOf(view) : null;

  // Collect raw CAD parts (base bodies + visible instances).
  const rawParts: RawScenePart[] = [];
  if (baseBodies.length > 0) {
    if (!hasInstances && baseBodies.length > 1) {
      // Multi-body Part Studio without assembly instances: treat each solid body as its own rigid body.
      for (const b of baseBodies) {
        const massKg = massKgOfPart(doc, [b]);
        if (!(massKg > 0) || !Number.isFinite(massKg)) continue;
        rawParts.push({
          cadId: b.key,
          name: b.key,
          doc,
          bodies: [b],
          placementR: IDENTITY_MAT3,
          placementT: [0, 0, 0],
          massKg,
          grounded: false,
        });
      }
    } else {
      const massKg = massKgOfPart(doc, baseBodies);
      if (massKg > 0 && Number.isFinite(massKg)) {
        rawParts.push({
          cadId: BASE,
          name: BASE,
          doc,
          bodies: baseBodies,
          placementR: IDENTITY_MAT3,
          placementT: [0, 0, 0],
          massKg,
          grounded: hasInstances && (tree === null || tree.base === BASE),
        });
      }
    }
  }

  for (const inst of instances) {
    const pos = assertFiniteVec3(inst.position, `instances.${inst.id}.position`);
    const rot = assertFiniteVec3(inst.rotation, `instances.${inst.id}.rotation`);
    const partBodies = instanceMap.get(inst.id) ?? [];
    if (!partBodies.length) continue;
    const looksDoc = looksDocOf(inst);
    const massKg = massKgOfPart(looksDoc, partBodies, inst.physicalOverride);
    if (!(massKg > 0) || !Number.isFinite(massKg)) {
      throw refusal('FORWARD_DYNAMICS_SCENE', `Instance "${inst.id}" has non-positive or non-finite mass (${massKg}).`);
    }
    rawParts.push({
      cadId: inst.id,
      name: inst.name || inst.id,
      doc: looksDoc,
      bodies: partBodies,
      placementR: rotationMatrix(rot),
      placementT: pos,
      massKg,
      grounded: Boolean(inst.grounded) || (tree !== null && tree.base === inst.id),
    });
  }

  if (rawParts.length === 0) {
    throw refusal('FORWARD_DYNAMICS_SCENE', 'Document contains no evaluated solid bodies to simulate.');
  }

  // Validate overrides against CAD part IDs (never static obstacles) and joint keys.
  const knownPartIds = new Set(rawParts.map(p => p.cadId));
  const knownBodyIds = new Set(knownPartIds);
  for (const obs of options.obstacles ?? []) {
    if (!obs || typeof obs.id !== 'string' || !obs.id.trim()) {
      throw refusal('FORWARD_DYNAMICS_INPUT', 'Every obstacle must have a non-empty id.');
    }
    if (knownBodyIds.has(obs.id)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `Obstacle id "${obs.id}" collides with an existing body id.`);
    }
    knownBodyIds.add(obs.id);
  }
  for (const [id, role] of Object.entries(options.bodyRoles ?? {})) {
    if (!knownPartIds.has(id)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `bodyRoles references unknown or static-obstacle body "${id}".`);
    }
    if (role !== 'dynamic' && role !== 'static' && role !== 'kinematic') {
      throw refusal('FORWARD_DYNAMICS_INPUT', `bodyRoles["${id}"] must be dynamic, static, or kinematic.`);
    }
  }
  for (const [id, shape] of Object.entries(options.colliderShapes ?? {})) {
    if (!knownPartIds.has(id)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `colliderShapes references unknown or static-obstacle body "${id}".`);
    }
    if (shape !== 'auto' && shape !== 'box' && shape !== 'sphere' && shape !== 'capsule') {
      throw refusal('FORWARD_DYNAMICS_INPUT', `colliderShapes["${id}"] must be auto, box, sphere, or capsule.`);
    }
  }
  for (const [id, vel] of Object.entries(options.initialVelocities ?? {})) {
    if (!knownPartIds.has(id)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `initialVelocities references unknown or static-obstacle body "${id}".`);
    }
    if (vel.linearMps !== undefined) assertFiniteVec3(vel.linearMps, `initialVelocities["${id}"].linearMps`);
    if (vel.angularRadps !== undefined) assertFiniteVec3(vel.angularRadps, `initialVelocities["${id}"].angularRadps`);
  }
  for (let i = 0; i < (options.externalLoads ?? []).length; i++) {
    const ld = options.externalLoads![i];
    if (!ld || typeof ld.bodyId !== 'string' || !knownPartIds.has(ld.bodyId)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `externalLoads[${i}] references unknown or static-obstacle body "${ld?.bodyId ?? ''}".`);
    }
    if (ld.forceN !== undefined) assertFiniteVec3(ld.forceN, `externalLoads[${i}].forceN`);
    if (ld.torqueNm !== undefined) assertFiniteVec3(ld.torqueNm, `externalLoads[${i}].torqueNm`);
    if (ld.startSec !== undefined && (!isFiniteNum(ld.startSec) || ld.startSec < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `externalLoads[${i}].startSec must be finite >= 0.`);
    }
    if (ld.endSec !== undefined && (!isFiniteNum(ld.endSec) || ld.endSec < 0)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `externalLoads[${i}].endSec must be finite >= 0.`);
    }
    if (ld.startSec !== undefined && ld.endSec !== undefined && ld.endSec < ld.startSec) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `externalLoads[${i}].endSec must be >= startSec.`);
    }
  }

  const knownJointKeys = new Set((tree?.joints ?? []).map(j => j.key));
  for (const [jk, lim] of Object.entries(options.jointTorqueLimitsNm ?? {})) {
    if (!knownJointKeys.has(jk)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointTorqueLimitsNm references unknown joint "${jk}".`);
    }
    if (!isFiniteNum(lim) || lim <= 0) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointTorqueLimitsNm["${jk}"] must be a positive finite number.`);
    }
  }
  for (const [jk, range] of Object.entries(options.jointLimitsRad ?? {})) {
    if (!knownJointKeys.has(jk)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointLimitsRad references unknown joint "${jk}".`);
    }
    if (!Array.isArray(range) || range.length !== 2 || !isFiniteNum(range[0]) || !isFiniteNum(range[1]) || range[0] > range[1]) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointLimitsRad["${jk}"] must be a finite [lower, upper] pair with lower <= upper.`);
    }
  }
  for (const [jk, drv] of Object.entries(options.jointDrives ?? {})) {
    if (!knownJointKeys.has(jk)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `jointDrives references unknown joint "${jk}".`);
    }
    validateDriveSpec(jk, drv);
  }
  for (const [jk, qVal] of Object.entries(options.initialJointValues ?? {})) {
    if (!knownJointKeys.has(jk)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `initialJointValues references unknown joint "${jk}".`);
    }
    if (!isFiniteNum(qVal)) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `initialJointValues["${jk}"] must be a finite number.`);
    }
  }

  // Construct physics bodies, colliders, and metadata.
  const usedIds = new Set<string>();
  const bodyMeta: ForwardDynamicsBodyMeta[] = [];
  const bodyByPhysicsId = new Map<string, ForwardDynamicsBodyMeta>();
  const bodyByCadId = new Map<string, ForwardDynamicsBodyMeta>();
  const physicsBodies: RigidBody[] = [];
  const physicsColliders: Collider[] = [];
  const sourceBindings: SourceBinding[] = [];
  const linkLocalBoundsMm = new Map<string, { readonly min: Vec3; readonly max: Vec3; readonly placementR: Mat3; readonly placementT: Vec3 }>();
  const docRev = documentRevision(doc);
  const revisionTag = `rev_${docRev.slice(0, 12)}`;

  for (const rp of rawParts) {
    const bounds = combineBounds(rp.bodies);
    if (!bounds) continue;
    linkLocalBoundsMm.set(rp.cadId, { min: bounds.min, max: bounds.max, placementR: rp.placementR, placementT: rp.placementT });

    const centerLocalMm: [number, number, number] = [
      0.5 * (bounds.min[0] + bounds.max[0]),
      0.5 * (bounds.min[1] + bounds.max[1]),
      0.5 * (bounds.min[2] + bounds.max[2]),
    ];
    const halfExtentsM: [number, number, number] = [
      Math.max(1e-4, 0.5 * (bounds.max[0] - bounds.min[0]) * 1e-3),
      Math.max(1e-4, 0.5 * (bounds.max[1] - bounds.min[1]) * 1e-3),
      Math.max(1e-4, 0.5 * (bounds.max[2] - bounds.min[2]) * 1e-3),
    ];
    const rotCenter = applyMat3(rp.placementR, centerLocalMm);
    const posM: [number, number, number] = [
      (rp.placementT[0] + rotCenter[0]) * 1e-3,
      (rp.placementT[1] + rotCenter[1]) * 1e-3,
      (rp.placementT[2] + rotCenter[2]) * 1e-3,
    ];
    const quat = mat3ToQuatXYZW(rp.placementR);
    const role: ForwardDynamicsBodyRole = options.bodyRoles?.[rp.cadId] ?? (rp.grounded ? 'static' : 'dynamic');
    const physId = sanitizeEntityId(rp.cadId, 'b', usedIds);
    const colId = sanitizeEntityId(`${rp.cadId}_col`, 'c', usedIds);
    const bindId = sanitizeEntityId(`${rp.cadId}_bind`, 's', usedIds);
    const shapePref = options.colliderShapes?.[rp.cadId] ?? 'auto';
    const geom = chooseColliderGeometry(shapePref, halfExtentsM);

    if (role === 'dynamic') {
      const initVel = options.initialVelocities?.[rp.cadId];
      const linV = initVel?.linearMps ? [initVel.linearMps[0], initVel.linearMps[1], initVel.linearMps[2]] as PhysicsVec3 : [0, 0, 0] as PhysicsVec3;
      const angV = initVel?.angularRadps ? [initVel.angularRadps[0], initVel.angularRadps[1], initVel.angularRadps[2]] as PhysicsVec3 : [0, 0, 0] as PhysicsVec3;
      physicsBodies.push({
        id: physId,
        kind: 'dynamic',
        massKg: Math.max(1e-6, Math.min(1e6, rp.massKg)),
        inertia: { kind: 'primitive-com', about: 'com', frame: 'body-local' },
        initial: { positionM: posM, orientationXYZW: quat, velocityMps: linV, angularVelocityRadps: angV },
      });
    } else {
      physicsBodies.push({
        id: physId,
        kind: role,
        initial: { positionM: posM, orientationXYZW: quat },
      });
    }

    physicsColliders.push({
      id: colId,
      bodyId: physId,
      geometry: geom,
      local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
      material: { restitution: cfg.restitution, friction: { static: cfg.frictionStatic, dynamic: cfg.frictionDynamic } },
      sensor: false,
      ccd: role === 'dynamic' && Boolean(options.enableCcd),
      filter: { categoryBits: 1, maskBits: 65535 },
    });

    sourceBindings.push({
      id: bindId,
      sourceRevision: revisionTag,
      sourceDigest: `sha256:${docRev}`,
      modelId: 'cad-doc',
      occurrenceId: rp.cadId,
      entityIds: [physId, colId],
      approximation: {
        kind: geom.kind === 'sphere' ? 'control-net-sphere' : 'control-net-box',
        lossLabel: `${geom.kind}-bounds-proxy`,
      },
    });

    const meta: ForwardDynamicsBodyMeta = {
      physicsId: physId,
      cadId: rp.cadId,
      name: rp.name,
      kind: role,
      colliderShape: geom.kind,
      massKg: rp.massKg,
      centerOffsetLocalMm: centerLocalMm,
      halfExtentsM,
      initialPositionM: posM,
      initialOrientationXYZW: quat,
      isFloor: false,
      isObstacle: false,
      restitution: cfg.restitution,
      frictionStatic: cfg.frictionStatic,
      frictionDynamic: cfg.frictionDynamic,
    };
    bodyMeta.push(meta);
    bodyByPhysicsId.set(physId, meta);
    bodyByCadId.set(rp.cadId, meta);
  }

  // Optional static floor slab whose top surface lies exactly at z = floorZMm.
  if (cfg.floorZMm !== null) {
    const floorCadId = bodyByCadId.has('floor') ? '__floor__' : 'floor';
    const floorPhysId = sanitizeEntityId('floor', 'f', usedIds);
    const floorColId = sanitizeEntityId('floor_col', 'c', usedIds);
    const floorCenterZM = cfg.floorZMm * 1e-3 - FLOOR_HALF_THICKNESS_M;
    const floorPosM: [number, number, number] = [0, 0, floorCenterZM];
    const floorHalfExtentsM: [number, number, number] = [FLOOR_HALF_EXTENT_M, FLOOR_HALF_EXTENT_M, FLOOR_HALF_THICKNESS_M];
    physicsBodies.push({
      id: floorPhysId,
      kind: 'static',
      initial: { positionM: floorPosM, orientationXYZW: IDENTITY_QUAT },
    });
    physicsColliders.push({
      id: floorColId,
      bodyId: floorPhysId,
      geometry: { kind: 'box', halfExtentsM: floorHalfExtentsM },
      local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
      material: { restitution: cfg.restitution, friction: { static: cfg.frictionStatic, dynamic: cfg.frictionDynamic } },
      sensor: false,
      ccd: false,
      filter: { categoryBits: 1, maskBits: 65535 },
    });
    const floorMeta: ForwardDynamicsBodyMeta = {
      physicsId: floorPhysId,
      cadId: floorCadId,
      name: floorCadId,
      kind: 'static',
      colliderShape: 'box',
      massKg: 0,
      centerOffsetLocalMm: [0, 0, 0],
      halfExtentsM: floorHalfExtentsM,
      initialPositionM: floorPosM,
      initialOrientationXYZW: IDENTITY_QUAT,
      isFloor: true,
      isObstacle: false,
      restitution: cfg.restitution,
      frictionStatic: cfg.frictionStatic,
      frictionDynamic: cfg.frictionDynamic,
    };
    bodyMeta.push(floorMeta);
    bodyByPhysicsId.set(floorPhysId, floorMeta);
    bodyByCadId.set(floorCadId, floorMeta);
  }

  // Optional static obstacles.
  for (const obs of options.obstacles ?? []) {
    const posMm = assertFiniteVec3(obs.positionMm, `obstacles.${obs.id}.positionMm`);
    const quat = obs.orientationXYZW ? assertUnitQuat(obs.orientationXYZW, `obstacles.${obs.id}.orientationXYZW`) : IDENTITY_QUAT;
    const obsRest = obs.restitution ?? cfg.restitution;
    const obsFs = obs.frictionStatic ?? cfg.frictionStatic;
    const obsFd = obs.frictionDynamic ?? cfg.frictionDynamic;
    if (!isFiniteNum(obsRest) || obsRest < 0 || obsRest > 1) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `obstacles.${obs.id}.restitution must be finite in [0, 1].`);
    }
    if (!isFiniteNum(obsFs) || obsFs < 0 || obsFs > 2 || !isFiniteNum(obsFd) || obsFd < 0 || obsFd > obsFs + 1e-12) {
      throw refusal('FORWARD_DYNAMICS_INPUT', `obstacles.${obs.id} friction coefficients are invalid.`);
    }
    let geom: RigidGeometry;
    let halfExtentsM: [number, number, number];
    if (obs.shape === 'sphere') {
      if (!isFiniteNum(obs.radiusMm) || obs.radiusMm <= 0) {
        throw refusal('FORWARD_DYNAMICS_INPUT', `obstacles.${obs.id}.radiusMm must be a positive finite number.`);
      }
      const rM = obs.radiusMm * 1e-3;
      geom = { kind: 'sphere', radiusM: rM };
      halfExtentsM = [rM, rM, rM];
    } else if (obs.shape === 'box') {
      const he = assertFiniteVec3(obs.halfExtentsMm, `obstacles.${obs.id}.halfExtentsMm`);
      if (he.some(x => x <= 0)) {
        throw refusal('FORWARD_DYNAMICS_INPUT', `obstacles.${obs.id}.halfExtentsMm components must be positive.`);
      }
      halfExtentsM = [he[0] * 1e-3, he[1] * 1e-3, he[2] * 1e-3];
      geom = { kind: 'box', halfExtentsM };
    } else {
      throw refusal('FORWARD_DYNAMICS_INPUT', `obstacles.${obs.id}.shape must be 'box' or 'sphere'.`);
    }
    const obsPhysId = sanitizeEntityId(obs.id, 'obs', usedIds);
    const obsColId = sanitizeEntityId(`${obs.id}_col`, 'c', usedIds);
    const posM: [number, number, number] = [posMm[0] * 1e-3, posMm[1] * 1e-3, posMm[2] * 1e-3];
    physicsBodies.push({ id: obsPhysId, kind: 'static', initial: { positionM: posM, orientationXYZW: quat } });
    physicsColliders.push({
      id: obsColId,
      bodyId: obsPhysId,
      geometry: geom,
      local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
      material: { restitution: obsRest, friction: { static: obsFs, dynamic: obsFd } },
      sensor: false,
      ccd: false,
      filter: { categoryBits: 1, maskBits: 65535 },
    });
    const obsMeta: ForwardDynamicsBodyMeta = {
      physicsId: obsPhysId,
      cadId: obs.id,
      name: obs.id,
      kind: 'static',
      colliderShape: geom.kind,
      massKg: 0,
      centerOffsetLocalMm: [0, 0, 0],
      halfExtentsM,
      initialPositionM: posM,
      initialOrientationXYZW: quat,
      isFloor: false,
      isObstacle: true,
      restitution: obsRest,
      frictionStatic: obsFs,
      frictionDynamic: obsFd,
    };
    bodyMeta.push(obsMeta);
    bodyByPhysicsId.set(obsPhysId, obsMeta);
    bodyByCadId.set(obs.id, obsMeta);
  }

  // Convert robot joints into physics joints & joint metadata.
  const jointMeta: ForwardDynamicsJointMeta[] = [];
  const physicsJoints: PhysicsJoint[] = [];
  let physicsWorldAdmissible = true;
  let fallbackReason = '';
  const dynamicChildrenWithJoint = new Set<string>();

  for (const j of tree?.joints ?? []) {
    const parentMeta = bodyByCadId.get(j.parent);
    const childMeta = bodyByCadId.get(j.child);
    if (!parentMeta || !childMeta) {
      physicsWorldAdmissible = false;
      fallbackReason = `joint "${j.key}" links dummy/non-solid link (${j.parent} -> ${j.child})`;
      continue;
    }
    const axisLen = len(j.axis);
    const axisWorld: [number, number, number] = axisLen > 1e-12 ? unit(j.axis) : [0, 0, 1];
    const anchorWorldM: [number, number, number] = [j.origin[0] * 1e-3, j.origin[1] * 1e-3, j.origin[2] * 1e-3];
    const torqueLimitNm = options.jointTorqueLimitsNm?.[j.key] ?? j.limit?.effort ?? null;
    const rawLim = options.jointLimitsRad?.[j.key]
      ?? (j.limit?.lower !== undefined && j.limit?.upper !== undefined ? [j.limit.lower, j.limit.upper] as const : null);
    const drive = options.jointDrives?.[j.key] ?? null;
    const jKind: 'fixed' | 'hinge' | 'prismatic' =
      j.type === 'fixed' ? 'fixed' : j.type === 'prismatic' ? 'prismatic' : 'hinge';

    let physJointId: string | null = null;
    if (jKind === 'fixed' && parentMeta.kind === 'static' && childMeta.kind === 'static') {
      // Both bodies are grounded/static in world space; no dynamic physics joint is needed.
      physJointId = null;
    } else if (jKind === 'prismatic') {
      physicsWorldAdmissible = false;
      fallbackReason = `prismatic joint "${j.key}" requires articulated RNEA+contact dynamics`;
    } else if (parentMeta.kind === 'dynamic' || childMeta.kind !== 'dynamic' || dynamicChildrenWithJoint.has(childMeta.physicsId)) {
      physicsWorldAdmissible = false;
      fallbackReason = `multi-link serial chain joint "${j.key}" (${parentMeta.cadId}[${parentMeta.kind}] -> ${childMeta.cadId}[${childMeta.kind}]) requires articulated RNEA+contact dynamics`;
    } else if (
      jKind === 'hinge' &&
      rawLim !== null &&
      (rawLim[0] < -PHYSICS_MAX_HINGE_LIMIT - 1e-9 || rawLim[0] > 1e-9 || rawLim[1] < -1e-9 || rawLim[1] > PHYSICS_MAX_HINGE_LIMIT + 1e-9)
    ) {
      physicsWorldAdmissible = false;
      fallbackReason = `hinge joint "${j.key}" limits [${rawLim[0].toFixed(3)}, ${rawLim[1].toFixed(3)}] rad exceed single-hop physics-world bounds [-pi/2, +pi/2]`;
    } else if (options.initialJointValues && Object.keys(options.initialJointValues).length > 0) {
      physicsWorldAdmissible = false;
      fallbackReason = 'non-zero initialJointValues require articulated RNEA+contact dynamics';
    } else {
      // Compute exact local anchors relative to body centers (world = pos + R * local -> local = R^T * (world - pos)).
      const pRaw = rawParts.find(p => p.cadId === parentMeta.cadId);
      const cRaw = rawParts.find(p => p.cadId === childMeta.cadId);
      const anchorALocalM = applyMat3T(pRaw?.placementR ?? IDENTITY_MAT3, sub(anchorWorldM, parentMeta.initialPositionM));
      const anchorBLocalM = applyMat3T(cRaw?.placementR ?? IDENTITY_MAT3, sub(anchorWorldM, childMeta.initialPositionM));
      physJointId = sanitizeEntityId(`j_${j.key}`, 'j', usedIds);
      dynamicChildrenWithJoint.add(childMeta.physicsId);
      if (jKind === 'fixed') {
        physicsJoints.push({
          id: physJointId,
          kind: 'fixed',
          bodyAId: parentMeta.physicsId,
          bodyBId: childMeta.physicsId,
          anchorALocalM,
          anchorBLocalM,
        });
      } else {
        const limitRad: readonly [number, number] = rawLim
          ? [Math.max(-PHYSICS_MAX_HINGE_LIMIT, Math.min(0, rawLim[0])), Math.min(PHYSICS_MAX_HINGE_LIMIT, Math.max(0, rawLim[1]))]
          : [-PHYSICS_MAX_HINGE_LIMIT, PHYSICS_MAX_HINGE_LIMIT];
        physicsJoints.push({
          id: physJointId,
          kind: 'hinge',
          bodyAId: parentMeta.physicsId,
          bodyBId: childMeta.physicsId,
          anchorALocalM,
          anchorBLocalM,
          axisWorld,
          limitRad,
          motor: null,
        });
      }
    }

    jointMeta.push({
      physicsId: physJointId,
      jointKey: j.key,
      kind: jKind,
      parentCadId: parentMeta.cadId,
      childCadId: childMeta.cadId,
      parentPhysicsId: parentMeta.physicsId,
      childPhysicsId: childMeta.physicsId,
      axisWorld,
      anchorWorldM,
      torqueLimitNm,
      angleLimitsRad: rawLim ? [rawLim[0], rawLim[1]] : null,
      drive,
    });
  }

  const hasDynamic = physicsBodies.some(b => b.kind === 'dynamic');
  if (!hasDynamic) {
    throw refusal('FORWARD_DYNAMICS_SCENE', 'At least one dynamic rigid body is required for forward dynamics simulation.');
  }
  if (physicsJoints.length > 8 || physicsBodies.length > 32) {
    if (physicsJoints.length === 0 && physicsBodies.length <= 64 && !options.enableCcd) {
      // Admitted via rigid-large-v1 below.
    } else {
      physicsWorldAdmissible = false;
      fallbackReason = `scene has ${physicsBodies.length} bodies and ${physicsJoints.length} joints (exceeds rigid-discrete-v1 cap of 32 bodies / 8 joints)`;
    }
  }

  let engine: 'barocss-physics-world' | 'articulated-rnea-contact';
  let engineReason: string;
  if (cfg.solver === 'physics-world') {
    if (!physicsWorldAdmissible) {
      throw refusal('FORWARD_DYNAMICS_ADMISSION', `Cannot run in strict physics-world mode: ${fallbackReason}.`);
    }
    engine = 'barocss-physics-world';
    engineReason = 'direct @barocss/physics rigid-body world';
  } else if (cfg.solver === 'articulated-rnea-contact') {
    if (!tree || tree.joints.length === 0) {
      throw refusal('FORWARD_DYNAMICS_ADMISSION', 'articulated-rnea-contact mode requires an assembly document with robot joints.');
    }
    engine = 'articulated-rnea-contact';
    engineReason = 'explicitly requested articulated RNEA+contact dynamics';
  } else if (physicsWorldAdmissible) {
    engine = 'barocss-physics-world';
    engineReason = 'direct @barocss/physics rigid-body world';
  } else if (tree && tree.joints.length > 0) {
    engine = 'articulated-rnea-contact';
    engineReason = fallbackReason;
  } else {
    throw refusal('FORWARD_DYNAMICS_ADMISSION', `Scene is not admissible for physics world: ${fallbackReason}.`);
  }

  let model: PhysicsModel | null = null;
  let worldOptions: WorldOptions | null = null;
  if (engine === 'barocss-physics-world') {
    const useLarge = physicsBodies.length > 32 && physicsJoints.length === 0;
    model = {
      format: 'barocss-physics-model',
      version: 1,
      revision: revisionTag,
      frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
      units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
      gravityMps2: cfg.gravityMps2,
      bodies: physicsBodies,
      colliders: physicsColliders,
      joints: physicsJoints,
      cloths: [],
      fluids: [],
      sourceBindings,
    };
    worldOptions = useLarge
      ? { profile: 'rigid-large-v1', fixedStepSeconds: cfg.dtSec, broadPhase: 'aabb' }
      : { profile: 'rigid-discrete-v1', fixedStepSeconds: cfg.dtSec, broadPhase: physicsBodies.length > 8 ? 'aabb' : 'direct' };
  }

  const articulatedContext: ArticulatedSceneContext | null =
    engine === 'articulated-rnea-contact' && tree
      ? {
          tree,
          linkBodies: linkBodies(tree, partsOf(view)),
          initialQ: { ...(options.initialJointValues ?? {}) },
          jointDamping: cfg.jointDamping,
          linkLocalBoundsMm,
        }
      : null;

  const sceneDigest = digestOf({
    engine,
    dtSec: cfg.dtSec,
    steps: cfg.steps,
    gravityMps2: cfg.gravityMps2,
    floorZMm: cfg.floorZMm,
    model,
    worldOptions,
    bodyMeta,
    jointMeta,
    externalLoads: options.externalLoads ?? [],
    initialJointValues: options.initialJointValues ?? {},
    jointDamping: cfg.jointDamping,
  });

  return {
    engine,
    engineReason,
    model,
    worldOptions,
    dtSec: cfg.dtSec,
    steps: cfg.steps,
    durationSec: cfg.durationSec,
    gravityMps2: cfg.gravityMps2,
    floorZMm: cfg.floorZMm,
    bodyMeta,
    bodyByPhysicsId,
    bodyByCadId,
    jointMeta,
    externalLoads: options.externalLoads ?? [],
    articulatedContext,
    sceneDigest,
  };
}

/** Synchronously build a forward-dynamics physics scene from an evaluated StudioDoc and bodies. */
export function buildForwardDynamicsScene(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: ForwardDynamicsSceneOptions = {},
): ForwardDynamicsScene {
  const solved = solveDoc(doc).doc;
  const instanceMap = new Map<string, readonly BodyResult[]>();
  for (const inst of solved.instances ?? []) {
    if (inst.hidden) continue;
    const pre = options.instanceBodies?.get(inst.id);
    if (pre) {
      instanceMap.set(inst.id, pre);
      continue;
    }
    const ev = evaluateDoc(cutDocOf(inst, solved), 0);
    instanceMap.set(inst.id, ev.ok ? ev.bodies : []);
  }
  return buildSceneCore(doc, bodies, instanceMap, options);
}

/** Asynchronously build a forward-dynamics physics scene, evaluating assembly instances via `evaluate`. */
export async function buildForwardDynamicsSceneAsync(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: EvaluateFn,
  options: ForwardDynamicsSceneOptions = {},
): Promise<ForwardDynamicsScene> {
  if (options.instanceBodies) {
    return buildSceneCore(doc, bodies, options.instanceBodies, options);
  }
  const view = await robotViewOf(doc, bodies, evaluate);
  return buildSceneCore(doc, bodies, view.parts, options);
}
