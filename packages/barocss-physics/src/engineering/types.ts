import type { Brep } from '@barocss/cad';
import type { QuatXYZW, Vec3 } from '../types.js';
import type { CadSurfaceProxy } from '../cad-proxy-types.js';

export type Vec2 = readonly [number, number];

/** Rigid-body pose expressed in CAD-native millimetres and XYZW unit quaternion. */
export interface EngineeringPose {
  readonly positionMM?: Vec3;
  readonly orientationXYZW?: QuatXYZW;
}

/** Datum or support plane defined by an origin point (mm) and outward unit normal. */
export interface DatumPlane {
  readonly originMM?: Vec3;
  readonly normal?: Vec3;
}

export interface BrepMassOptions {
  readonly segmentsPerQuarter?: number;
  readonly quadratureSegments?: number;
}

export interface DirectStabilityBodyInput {
  readonly id: string;
  readonly massKg: number;
  readonly comMM: Vec3;
  readonly pose?: EngineeringPose;
}

export interface BrepStabilityBodyInput {
  readonly id: string;
  readonly brep: Brep;
  /** Material density in g/cm³ (MMGS native to @barocss/cad, e.g. aluminum 2.7, steel 7.85). */
  readonly densityGPerCm3?: number;
  /** Material density in kg/m³ (SI, e.g. aluminum 2700, steel 7850). */
  readonly densityKgPerM3?: number;
  readonly pose?: EngineeringPose;
  readonly massPropertiesOptions?: BrepMassOptions;
}

export type StabilityBodyInput = DirectStabilityBodyInput | BrepStabilityBodyInput;

export interface AssemblyStabilityInput {
  readonly bodies: readonly StabilityBodyInput[];
  /** World-space support contact points (mm) projected onto the support plane to form the support polygon. */
  readonly supportPointsMM: readonly Vec3[];
  /** Support datum plane. Defaults to Z=0 with normal [0, 0, 1] (or opposite gravityDirection if provided). */
  readonly supportPlane?: DatumPlane;
  /** Gravity direction vector (need not be unit length). Defaults to opposite supportPlane.normal ([0, 0, -1]). */
  readonly gravityDirection?: Vec3;
  /** Minimum required stability margin (mm) to be considered stable. Defaults to 0. */
  readonly minMarginMM?: number;
  /** Numerical tolerance (mm) for boundary inclusion. Defaults to 1e-6. */
  readonly toleranceMM?: number;
}

export interface StabilityBodySummary {
  readonly id: string;
  readonly massKg: number;
  readonly comMM: Vec3;
  readonly source: 'direct' | 'brep';
}

export interface StabilityTippingEdge {
  readonly edgeIndex: number;
  readonly startMM: Vec3;
  readonly endMM: Vec3;
  readonly closestPointMM: Vec3;
}

export interface AssemblyStabilityResult {
  readonly stable: boolean;
  readonly totalMassKg: number;
  readonly centerOfMassMM: Vec3;
  readonly projectedComMM: Vec3;
  readonly projectedCom2D: Vec2;
  readonly supportPlane: {
    readonly originMM: Vec3;
    readonly normal: Vec3;
    readonly uAxis: Vec3;
    readonly vAxis: Vec3;
  };
  readonly gravityDirection: Vec3;
  readonly supportPolygonMM: readonly Vec3[];
  readonly supportPolygon2D: readonly Vec2[];
  readonly supportAreaMM2: number;
  /** Signed perpendicular gravity tipping lever arm (mm) from CoM gravity line to support polygon boundary (>0 inside, <0 outside/tipping). */
  readonly marginMM: number;
  /** Signed in-plane distance (mm) along the support plane from projected CoM to support polygon boundary. */
  readonly inPlaneMarginMM: number;
  /** Unit 3D vector in the support plane pointing in the tipping / minimum-margin direction. */
  readonly tippingDirection: Vec3;
  readonly tippingEdge: StabilityTippingEdge | null;
  readonly bodies: readonly StabilityBodySummary[];
}

export interface ClearanceMeshFace {
  readonly faceId: string;
  readonly indexOffset: number;
  readonly indexCount: number;
}

export type ClearanceGeometry =
  | {
      readonly kind: 'box';
      readonly halfExtentsMM: Vec3;
      readonly localOffsetMM?: Vec3;
      readonly localOrientationXYZW?: QuatXYZW;
    }
  | {
      readonly kind: 'sphere';
      readonly radiusMM: number;
      readonly localOffsetMM?: Vec3;
    }
  | {
      readonly kind: 'mesh';
      readonly positionsMM: readonly number[] | Float64Array | Float32Array;
      readonly indices: readonly number[] | Uint32Array | Uint16Array;
      readonly faces?: readonly ClearanceMeshFace[];
    }
  | {
      readonly kind: 'brep';
      readonly brep: Brep;
      readonly segmentsPerQuarter?: number;
    };

export interface ClearancePartInput {
  readonly id: string;
  readonly geometry: ClearanceGeometry;
  readonly initialPose?: EngineeringPose;
}

export interface MotionStepSample {
  readonly t: number;
  readonly poses: Readonly<Record<string, EngineeringPose>>;
}

export interface MotionClearanceInput {
  readonly parts: readonly ClearancePartInput[];
  readonly steps: readonly MotionStepSample[];
  /** Part ID pairs excluded from interference checks (for example adjacent joint-connected links). */
  readonly ignorePairs?: readonly (readonly [string, string])[];
  /** Stop evaluating further steps after the first detected collision. Defaults to false. */
  readonly stopOnFirstCollision?: boolean;
  /** Collision penetration threshold (mm). Signed distance <= collisionToleranceMM counts as collision. Defaults to 1e-6. */
  readonly collisionToleranceMM?: number;
}

export interface MotionCollisionDetail {
  readonly stepIndex: number;
  readonly t: number;
  readonly pair: readonly [string, string];
  readonly clearanceMM: number;
  readonly contactPointMM: Vec3;
  readonly faceAId: string | null;
  readonly faceBId: string | null;
}

export interface MotionClearanceStepSummary {
  readonly stepIndex: number;
  readonly t: number;
  readonly minClearanceMM: number;
  readonly collides: boolean;
  readonly closestPair: readonly [string, string] | null;
  readonly contactPointMM: Vec3 | null;
  readonly faceAId: string | null;
  readonly faceBId: string | null;
}

export interface MotionClearanceResult {
  readonly collides: boolean;
  readonly minClearanceMM: number;
  readonly minClearanceStepIndex: number | null;
  readonly minClearanceTime: number | null;
  readonly minClearancePair: readonly [string, string] | null;
  readonly minClearancePointMM: Vec3 | null;
  readonly minClearanceFaces: readonly [string | null, string | null] | null;
  readonly firstCollision: MotionCollisionDetail | null;
  readonly stepSummaries: readonly MotionClearanceStepSummary[];
  readonly stats: {
    readonly stepsEvaluated: number;
    readonly broadPhasePairsTested: number;
    readonly narrowPhasePairsEvaluated: number;
  };
}

export type DropSettlePartInput =
  | {
      readonly kind: 'box';
      readonly id?: string;
      readonly massKg: number;
      readonly halfExtentsMM: Vec3;
      readonly initialPose?: EngineeringPose;
    }
  | {
      readonly kind: 'sphere';
      readonly id?: string;
      readonly massKg: number;
      readonly radiusMM: number;
      readonly initialPose?: EngineeringPose;
    }
  | {
      readonly kind: 'capsule';
      readonly id?: string;
      readonly massKg: number;
      readonly radiusMM: number;
      readonly halfLengthMM: number;
      readonly initialPose?: EngineeringPose;
    }
  | {
      readonly kind: 'cad-proxy';
      readonly proxy: CadSurfaceProxy;
      readonly initialPose?: EngineeringPose;
    }
  | {
      readonly kind: 'brep';
      readonly id?: string;
      readonly brep: Brep;
      readonly densityGPerCm3?: number;
      readonly densityKgPerM3?: number;
      /** Optional COTS mass override in kg (takes precedence over geometry*density, #3877). */
      readonly massKgOverride?: number;
      readonly initialPose?: EngineeringPose;
      readonly massPropertiesOptions?: BrepMassOptions;
    };

export interface DropSettleInput {
  readonly part: DropSettlePartInput;
  /** Target datum plane onto which the part settles. Defaults to origin [0,0,0], normal [0,0,1]. */
  readonly datumPlane?: DatumPlane;
  /** Gravity acceleration vector (m/s²). Defaults to -9.81 along datumPlane.normal. */
  readonly gravityMps2?: Vec3;
  /** Fixed simulation timestep in seconds (must lie in [1/240, 1/30]). Defaults to 1/120. */
  readonly fixedStepSeconds?: number;
  /** Maximum simulation steps (1..3600). Defaults to 600. */
  readonly maxSteps?: number;
  /** Contact material properties. Defaults to restitution 0, static friction 0.5, dynamic friction 0.4. */
  readonly material?: {
    readonly restitution?: number;
    readonly staticFriction?: number;
    readonly dynamicFriction?: number;
  };
  /** Optional viscous linear damping ratio (1/s) applied via PhysicsWorld force commands to aid clean settling. Defaults to 1.5. */
  readonly linearDamping?: number;
  /** Optional viscous angular damping ratio (1/s) applied via PhysicsWorld torque commands to aid clean settling. Defaults to 3.0. */
  readonly angularDamping?: number;
  /** Linear speed convergence threshold (m/s). Defaults to 0.005. */
  readonly linearToleranceMps?: number;
  /** Angular speed convergence threshold (rad/s). Defaults to 0.01. */
  readonly angularToleranceRadps?: number;
  /** Consecutive steps within speed tolerances and datum contact required for convergence. Defaults to 20. */
  readonly settleWindowSteps?: number;
  /** Reference body-local up axis used to compute final tiltAngleDeg relative to datum normal. Defaults to datum normal. */
  readonly referenceUpAxis?: Vec3;
}

export interface DropSettleResult {
  readonly converged: boolean;
  readonly stepsSimulated: number;
  readonly simulatedTimeSeconds: number;
  readonly finalPose: {
    readonly positionMM: Vec3;
    readonly orientationXYZW: QuatXYZW;
  };
  /** Rigid transform mapping original local CAD coordinates to the settled world pose. */
  readonly partTransformMM: {
    readonly translationMM: Vec3;
    readonly orientationXYZW: QuatXYZW;
  };
  /** Elevation along datum normal of the settled part's lowest contact point (mm). */
  readonly contactHeightMM: number;
  /** Signed gap from the settled part's lowest point to the datum plane (mm). Near 0 when resting on datum. */
  readonly clearanceToDatumMM: number;
  /** Tilt angle (degrees) between the settled part's reference up axis and the datum normal. */
  readonly tiltAngleDeg: number;
  readonly tiltAngleRad: number;
  /** Angular change (degrees) between initial orientation and settled orientation. */
  readonly rotationDeltaDeg: number;
  readonly inContact: boolean;
  readonly linearSpeedMps: number;
  readonly angularSpeedRadps: number;
  readonly contactPointMM: Vec3 | null;
  readonly massKg: number;
  readonly profileUsed: 'rigid-persistent-box-v1' | 'rigid-discrete-v1';
}
