// Public types for the Parametric Assembly Constraint Solver SDK (`@barocss/cad/assembly`, M4.1).
import type { Brep } from '../brep/brep-core.js';
import type {
  AnchorMateOrientation,
  BboxAnchorSide,
  ClearanceOptions,
  PartAnchor3D,
  SolvedAnchoredAssembly,
} from '../analysis/assembly-anchors.js';
import type {
  AssemblySolveResult3D,
  AssemblySolveStatus3D,
  Quat4,
  RigidPose3D,
} from '../document/assembly-mate-solver.js';
import type { StepExportOptions } from '../io/step.js';
import type { StepSchema } from '../io/step-assembly.js';
import type { Point } from '../types.js';
import type {
  BeltPulleyCouplerSpec,
  CamFollowerMateSpec,
  CamMateSpec,
  CouplerEvaluationRecord,
  GearCouplerSpec,
  PathMateSpec,
  RackPinionCouplerSpec,
  ScrewCouplerSpec,
  SlotMateSpec,
  WidthCenterMateSpec,
} from './mechanical-couplers.js';

/** Row-major 4×4 rigid homogeneous SE(3) transformation matrix. */
export type Matrix4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** Ergonomic rigid transform input accepted when adding parts or subassemblies. */
export type RigidTransformInput =
  | Matrix4
  | RigidPose3D
  | {
      readonly position?: Point;
      /** Intrinsic XYZ Euler rotation angles in degrees `[rx, ry, rz]`. */
      readonly rotationDeg?: Point;
      /** Unit quaternion `[qx, qy, qz, qw]`. */
      readonly rotation?: Quat4;
    };

/** Target reference for one side of an assembly mate: named anchor, face name, bbox side, or explicit frame. */
export type AssemblyMateTarget =
  | {
      readonly part: string;
      readonly anchor: string;
    }
  | {
      readonly part: string;
      readonly face: string;
      readonly flipNormal?: boolean;
      readonly offsetMm?: number;
      readonly axialPosition?: 'start' | 'mid' | 'end';
    }
  | {
      readonly part: string;
      readonly side: BboxAnchorSide;
      readonly flipNormal?: boolean;
      readonly offsetMm?: number;
    }
  | {
      readonly part: string;
      readonly origin: Point;
      readonly axis: Point;
      readonly xAxis?: Point;
    };

export type AssemblyMateKind =
  | 'rigid'
  | 'fastened'
  | 'lock'
  | 'coincident'
  | 'concentric'
  | 'distance'
  | 'angle'
  | 'tangent'
  | 'ball'
  | 'universal'
  | 'cylindrical'
  | 'revolute'
  | 'slider'
  | 'gear'
  | 'rack-pinion'
  | 'screw'
  | 'belt-pulley'
  | 'width'
  | 'slot'
  | 'path'
  | 'cam'
  | 'cam-follower'
  | 'linear-spring-damper'
  | 'torsional-spring-damper';

export interface RigidMateSpec {
  readonly id: string;
  readonly kind: 'rigid';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  /** Axial offset along targetA's Z axis in mm (default: 0). */
  readonly offsetMm?: number;
  /** In-plane spin rotation around targetA's Z axis in degrees (default: 0). */
  readonly spinDeg?: number;
  /** Lateral `[dx, dy]` offset in targetA's XY plane in mm (default: `[0, 0]`). */
  readonly lateralOffsetMm?: readonly [number, number];
}

export interface CoincidentMateSpec {
  readonly id: string;
  readonly kind: 'coincident';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** `'opposed'` (default): planar faces flush facing each other; `'aligned'`: same normal direction. */
  readonly orientation?: AnchorMateOrientation;
  /** Optional signed axial offset in mm (default: 0). */
  readonly offsetMm?: number;
}

export interface ConcentricMateSpec {
  readonly id: string;
  readonly kind: 'concentric';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation | 'any';
  /** Optional axial offset along targetA's axis in mm (pins axial translation when provided). */
  readonly axialOffsetMm?: number;
}

export interface DistanceMateSpec {
  readonly id: string;
  readonly kind: 'distance';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** Signed distance in mm (planar mode) or Euclidean distance in mm (point mode). */
  readonly distanceMm: number;
  /** `'opposed'` (default for planar faces), `'aligned'`, or `'any'`. */
  readonly orientation?: AnchorMateOrientation | 'any';
  /** `'planar'` (default: parallel faces at signed distance) or `'point'` (origin-to-origin Euclidean distance). */
  readonly mode?: 'planar' | 'point';
}

/**
 * Input shape accepted by `Assembly.addMate` for `distance` mates: accepts either the canonical
 * `distanceMm` field or the backward-compatible `distance` alias (in mm), rejecting conflicts or
 * non-finite values.
 */
export type DistanceMateInput =
  | DistanceMateSpec
  | (Omit<DistanceMateSpec, 'distanceMm'> & {
      readonly distanceMm?: number;
      /** Backward-compatible alias for `distanceMm` (in mm). */
      readonly distance?: number;
    });

export interface RevoluteMateSpec {
  readonly id: string;
  readonly kind: 'revolute';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** `'aligned'` (default for coaxial shaft/bore joints) or `'opposed'`. */
  readonly orientation?: AnchorMateOrientation;
  /** Axial offset along targetA's axis in mm (default: 0). */
  readonly axialOffsetMm?: number;
  /** Optional driven rotation angle in degrees around targetA's axis. */
  readonly angleDeg?: number;
  /** Optional mechanical angular travel limits `[minDeg, maxDeg]`. */
  readonly limitsDeg?: readonly [number, number];
}

export interface SliderMateSpec {
  readonly id: string;
  readonly kind: 'slider';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** `'aligned'` (default) or `'opposed'`. */
  readonly orientation?: AnchorMateOrientation;
  /** Optional driven linear travel along targetA's axis in mm. */
  readonly travelMm?: number;
  /** Optional mechanical linear travel limits `[minMm, maxMm]`. */
  readonly limitsMm?: readonly [number, number];
  /** Fixed roll orientation around the slide axis in degrees (default: 0). */
  readonly spinDeg?: number;
}

export interface FastenedMateSpec {
  readonly id: string;
  readonly kind: 'fastened';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  readonly offsetMm?: number;
  readonly spinDeg?: number;
  readonly lateralOffsetMm?: readonly [number, number];
}

export interface LockMateSpec {
  readonly id: string;
  readonly kind: 'lock';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  readonly offsetMm?: number;
  readonly spinDeg?: number;
  readonly lateralOffsetMm?: readonly [number, number];
  /** When true, locks the two parts at their current relative initial pose instead of snapping anchorA to anchorB. */
  readonly preserveCurrentRelativePose?: boolean;
}

export interface AngleMateSpec {
  readonly id: string;
  readonly kind: 'angle';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** Target included angle between `targetA` and `targetB` axes/normals in degrees (`[0, 180]`). */
  readonly angleDeg: number;
}

export interface TangentMateSpec {
  readonly id: string;
  readonly kind: 'tangent';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation;
  /** Additional signed gap/clearance from exact tangency in mm (default: 0). */
  readonly offsetMm?: number;
  /** Optional explicit radius override for curved surface A in mm (auto-derived for B-Rep cylindrical/spherical faces). */
  readonly radiusAMm?: number;
  /** Optional explicit radius override for curved surface B in mm (auto-derived for B-Rep cylindrical/spherical faces). */
  readonly radiusBMm?: number;
  /** Internal tangency (`|R_A - R_B|` or `-R`) when true; external tangency (`R_A + R_B` or `+R`) by default. */
  readonly inside?: boolean;
}

export interface BallMateSpec {
  readonly id: string;
  readonly kind: 'ball';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** Optional axial offset of socket center along `targetA.zAxis` in mm (default: 0). */
  readonly offsetMm?: number;
  /** Optional lateral `[dx, dy]` offset of socket center in `targetA`'s XY plane in mm (default: `[0, 0]`). */
  readonly lateralOffsetMm?: readonly [number, number];
}

export interface UniversalMateSpec {
  readonly id: string;
  readonly kind: 'universal';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** Optional driven input shaft spin angle in degrees around `targetA.zAxis`. */
  readonly angleDeg?: number;
  /** Optional angular travel limits `[minDeg, maxDeg]`. */
  readonly limitsDeg?: readonly [number, number];
}

export interface CylindricalMateSpec {
  readonly id: string;
  readonly kind: 'cylindrical';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  readonly orientation?: AnchorMateOrientation | 'any';
  /** Optional driven axial position along `targetA.zAxis` in mm (free axial slide when omitted). */
  readonly axialOffsetMm?: number;
  /** Optional driven spin angle around `targetA.zAxis` in degrees (free spin when omitted). */
  readonly angleDeg?: number;
  /** Optional linear travel limits `[minMm, maxMm]`. */
  readonly limitsMm?: readonly [number, number];
  /** Optional angular travel limits `[minDeg, maxDeg]`. */
  readonly limitsDeg?: readonly [number, number];
}

export interface LinearSpringDamperMateSpec {
  readonly id: string;
  readonly kind: 'linear-spring-damper';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** Linear spring stiffness in N/mm (`>= 0`). */
  readonly stiffnessNPerMm: number;
  /** Viscous linear damping coefficient in N·s/mm (`>= 0`). */
  readonly dampingNsPerMm: number;
  /** Installed preload force at free length in N (`>= 0`). */
  readonly preloadN: number;
  /** Uncompressed free length in mm (`>= 0`). */
  readonly freeLengthMm: number;
  /** Optional minimum compressed length in mm. */
  readonly minLengthMm?: number;
  /** Optional maximum extended length in mm. */
  readonly maxLengthMm?: number;
  /** When true, spring resists compression only and exerts zero tension above `freeLengthMm`. */
  readonly compressionOnly?: boolean;
}

export interface TorsionalSpringDamperMateSpec {
  readonly id: string;
  readonly kind: 'torsional-spring-damper';
  readonly targetA: AssemblyMateTarget;
  readonly targetB: AssemblyMateTarget;
  /** Torsional spring stiffness in N·mm/rad (`>= 0`). */
  readonly stiffnessNmmPerRad: number;
  /** Viscous torsional damping coefficient in N·mm·s/rad (`>= 0`). */
  readonly dampingNmmSPerRad: number;
  /** Installed preload torque at free angle in N·mm (`>= 0`). */
  readonly preloadNmm: number;
  /** Unloaded free angle in degrees. */
  readonly freeAngleDeg: number;
  /** Optional minimum angular travel stop in degrees. */
  readonly minAngleDeg?: number;
  /** Optional maximum angular travel stop in degrees. */
  readonly maxAngleDeg?: number;
  /** When true, spring resists compression only (one-sided return torque). */
  readonly compressionOnly?: boolean;
}

export type AssemblyMate =
  | RigidMateSpec
  | FastenedMateSpec
  | LockMateSpec
  | CoincidentMateSpec
  | ConcentricMateSpec
  | DistanceMateSpec
  | AngleMateSpec
  | TangentMateSpec
  | BallMateSpec
  | UniversalMateSpec
  | CylindricalMateSpec
  | RevoluteMateSpec
  | SliderMateSpec
  | GearCouplerSpec
  | RackPinionCouplerSpec
  | ScrewCouplerSpec
  | BeltPulleyCouplerSpec
  | WidthCenterMateSpec
  | SlotMateSpec
  | PathMateSpec
  | CamMateSpec
  | CamFollowerMateSpec
  | LinearSpringDamperMateSpec
  | TorsionalSpringDamperMateSpec;

export type AssemblyMateInput = Exclude<AssemblyMate, DistanceMateSpec> | DistanceMateInput;

export interface AssemblyPartOptions {
  readonly name?: string;
  readonly partNumber?: string;
  readonly material?: string;
  /** Material density in kg/m³ (default: 7850 steel, or 2700 if material mentions aluminum). */
  readonly density?: number;
  readonly transform?: RigidTransformInput;
  readonly fixed?: boolean;
  readonly anchors?: readonly PartAnchor3D[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AssemblySubassemblyOptions {
  readonly name?: string;
  readonly partNumber?: string;
  readonly transform?: RigidTransformInput;
  readonly fixed?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AssemblyPartRecord {
  readonly id: string;
  readonly name: string;
  readonly partNumber: string;
  readonly brep: Brep;
  readonly material: string;
  readonly density: number;
  readonly initialPose: RigidPose3D;
  readonly fixed: boolean;
  readonly anchors: Readonly<Record<string, PartAnchor3D>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AssemblySubassemblyRecord {
  readonly id: string;
  readonly name: string;
  readonly partNumber: string;
  readonly assembly: AssemblyLike;
  readonly initialPose: RigidPose3D;
  readonly fixed: boolean;
  readonly metadata: Readonly<Record<string, unknown>>;
}

/** Structural interface for an assembly tree (avoids circular imports between builder and solver). */
export interface AssemblyLike {
  readonly name: string;
  readonly parts: readonly AssemblyPartRecord[];
  readonly subassemblies: readonly AssemblySubassemblyRecord[];
  readonly mates: readonly AssemblyMate[];
}

export interface AssemblySolveOptions {
  /** Kinematic drive values keyed by mate ID (`angleDeg` for revolute, `travelMm` for slider, `distanceMm` for distance). */
  readonly drives?: Readonly<Record<string, number>>;
  /** Solver convergence tolerance in mm / rad (default: 1e-7). */
  readonly tolerance?: number;
  /** Maximum SE(3) Levenberg-Marquardt iterations (default: 120). */
  readonly maxIterations?: number;
  /** When true, clamps driven values to declared `[min, max]` limits instead of only reporting violations (default: false). */
  readonly clampLimits?: boolean;
}

export interface AssemblyLimitViolation {
  readonly mateId: string;
  readonly kind: 'revolute' | 'slider' | 'slot' | 'path' | 'screw' | 'cylindrical' | 'universal';
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly unit: 'deg' | 'mm';
}

export interface ResolvedAssemblyBody {
  readonly id: string;
  readonly name: string;
  readonly partNumber: string;
  readonly parentPath: string | null;
  readonly level: number;
  readonly material: string;
  readonly density: number;
  readonly fixed: boolean;
  readonly pose: RigidPose3D;
  readonly transform: Matrix4;
  readonly brep: Brep;
  readonly localBrep: Brep;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly worldAnchors: Readonly<Record<string, PartAnchor3D>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AssemblySolveResult {
  readonly ok: boolean;
  readonly status: AssemblySolveStatus3D;
  readonly transforms: Readonly<Record<string, Matrix4>>;
  readonly poses: Readonly<Record<string, RigidPose3D>>;
  readonly residualMm: number;
  readonly residualRad: number;
  readonly degreesOfFreedom: number;
  readonly overConstrainedMates: readonly string[];
  readonly conflictingMates: readonly string[];
  readonly underConstrainedParts: readonly string[];
  readonly limitViolations: readonly AssemblyLimitViolation[];
  readonly couplerRecords?: readonly CouplerEvaluationRecord[];
  readonly resolvedBodies: readonly ResolvedAssemblyBody[];
  readonly solverDetail: AssemblySolveResult3D;
  readonly solvedAnchored: SolvedAnchoredAssembly;
  readonly assembly: AssemblyLike;
}

/** What an intended overlap between two parts is (#29179). */
export type AssemblyIntentionalInterferenceKind = 'press-fit' | 'fastener' | 'thread' | 'weld' | 'other';

/**
 * A part pair whose solid overlap is designed in (#29179): a press-fit pin, a threaded fastener modelled at its major
 * diameter, a weld bead. The overlap is still measured; it is classified `'intentional'` while it stays within the
 * declared allowance, and `'collision'` (with `allowanceExceeded`) past it.
 */
export interface AssemblyIntentionalInterference {
  readonly idA: string;
  readonly idB: string;
  /** Default `'press-fit'`. */
  readonly kind?: AssemblyIntentionalInterferenceKind;
  /** Largest overlap volume (mm³) still read as intended. Omit for any volume. */
  readonly maxVolumeMm3?: number;
  /** Largest mean overlap depth (mm, see `interferenceDepthMm`) still read as intended. Omit for any depth. */
  readonly maxDepthMm?: number;
}

/**
 * How a part pair meets (#29179): `'clear'` (a gap past the touch tolerance), `'contact'` (touching, no overlap volume),
 * `'intentional'` (a declared or inferred designed overlap within its allowance), `'collision'` (any other overlap).
 */
export type AssemblyInterferenceClass = 'clear' | 'contact' | 'intentional' | 'collision';

export interface AssemblyInterferenceOptions extends ClearanceOptions {
  /** Optional part ID pairs to ignore (e.g. intentional press-fit pins or threaded fasteners). */
  readonly ignorePairs?: readonly (readonly [string, string])[];
  /** Compute exact Boolean intersection volume for interfering pairs (default: true). */
  readonly computeExactVolume?: boolean;
  /** Part pairs whose overlap is designed in, measured and classified rather than ignored (#29179). */
  readonly intentional?: readonly AssemblyIntentionalInterference[];
  /**
   * Infer a press fit (#29179): an undeclared overlap whose mean depth (`interferenceDepthMm`) is at most this many mm
   * — a thin shell such as a pin's interference band, not a bulk penetration — is classified `'intentional'`
   * (`intentionalKind: 'press-fit'`, `inferred: true`). Off by default.
   */
  readonly inferPressFitMaxDepthMm?: number;
}

export interface AssemblyInterferencePairDetail {
  readonly idA: string;
  readonly idB: string;
  readonly interfering: boolean;
  readonly interferenceVolumeMm3: number;
  readonly minClearanceMm: number;
  readonly closestPointA: Point;
  readonly closestPointB: Point;
  /** How the pair meets (#29179). */
  readonly classification: AssemblyInterferenceClass;
  /**
   * Geometric penetration depth (mm) of the overlap solid: minimum separating directional span across
   * separating face/axis/edge normals, or exact radial thickness (`rOuter - rInner`) for coaxial annular
   * press-fit shells. 0 without an overlap volume (#29179, #5464).
   */
  readonly interferenceDepthMm: number;
  /** The intended kind, for an `'intentional'` pair or a declared one past its allowance. */
  readonly intentionalKind?: AssemblyIntentionalInterferenceKind;
  /** True when the intention was inferred (`inferPressFitMaxDepthMm`) rather than declared. */
  readonly inferred?: boolean;
  /** True when a declared intentional pair overlaps past its `maxVolumeMm3` / `maxDepthMm`. */
  readonly allowanceExceeded?: boolean;
}

export interface AssemblyUncheckedPair {
  readonly idA: string;
  readonly idB: string;
  readonly reason: 'boolean-error' | 'non-finite-volume';
  readonly message?: string;
}

export interface AssemblyInterferenceSummary {
  readonly hasInterference: boolean;
  readonly interferingPairCount: number;
  readonly totalInterferenceVolumeMm3: number;
  readonly minClearanceMm: number;
  readonly pairs: readonly AssemblyInterferencePairDetail[];
  /** True when any pair is classified `'collision'` (#29179). */
  readonly hasCollision: boolean;
  /** Pairs classified `'collision'`. */
  readonly collisionPairCount: number;
  /** Pairs classified `'intentional'`. */
  readonly intentionalPairCount: number;
  /** Overlap volume (mm³) summed over `'collision'` pairs only. */
  readonly totalCollisionVolumeMm3: number;
  /** Pairs whose exact Boolean overlap check failed or produced a non-finite volume (#4413). */
  readonly unchecked?: readonly AssemblyUncheckedPair[];
}

export interface AssemblyClearancePair {
  readonly idA: string;
  readonly idB: string;
  readonly minClearanceMm: number;
  readonly interfering: boolean;
  readonly closestPointA: Point;
  readonly closestPointB: Point;
}

export interface AssemblyClearanceSummary {
  readonly minClearanceMm: number;
  readonly closestPair: AssemblyClearancePair | null;
  readonly pairs: readonly AssemblyClearancePair[];
}

export type AssemblyBomMode = 'indented' | 'flat' | 'per-parent';

export interface AssemblyBomOptions {
  readonly mode?: AssemblyBomMode;
}

export interface AssemblyBomRow {
  readonly itemNumber: string;
  readonly kind: 'part' | 'subassembly';
  readonly partNumber: string;
  readonly name: string;
  readonly material: string;
  readonly density: number;
  readonly level: number;
  readonly parentId: string | null;
  readonly path: string;
  /** Quantity in this row (per-parent count in `per-parent` mode, total count in `flat` mode, 1 in `indented` mode). */
  readonly quantity: number;
  /** Quantity per direct parent instance (`#30863`). */
  readonly perParentQuantity: number;
  /** Total quantity across the full root assembly. */
  readonly totalQuantity: number;
  readonly unitVolumeMm3: number;
  readonly totalVolumeMm3: number;
  readonly unitMassKg: number;
  readonly totalMassKg: number;
  readonly occurrencePaths: readonly string[];
}

export interface AssemblyBomReport {
  readonly assemblyName: string;
  readonly mode: AssemblyBomMode;
  readonly totalPartCount: number;
  readonly uniquePartCount: number;
  readonly totalVolumeMm3: number;
  readonly totalMassKg: number;
  readonly rows: readonly AssemblyBomRow[];
}

export interface ExplodedTransformOptions {
  /** Explosion factor >= 0 (0 = assembled, 1 = default explosion separation; default: 1). */
  readonly scale?: number;
  /** Optional primary explosion axis (radial from centroid when omitted). */
  readonly axis?: Point;
  /** Explosion center override (defaults to bounding-box center of the solved assembly). */
  readonly center?: Point;
  /** Keep grounded (`fixed: true`) bodies stationary at their assembled pose (default: true). */
  readonly anchorFixed?: boolean;
}

export interface ExplodedAssemblyResult {
  readonly scale: number;
  readonly center: Point;
  readonly axis: Point | null;
  readonly transforms: Readonly<Record<string, Matrix4>>;
  readonly poses: Readonly<Record<string, RigidPose3D>>;
  readonly displacements: Readonly<Record<string, Point>>;
  readonly resolvedBodies: readonly ResolvedAssemblyBody[];
}

export interface ExportSolvedAssemblyStepOptions extends StepExportOptions {
  readonly schema?: StepSchema;
  /** Use exploded transforms instead of assembled transforms when exporting STEP. */
  readonly exploded?: ExplodedAssemblyResult;
}
