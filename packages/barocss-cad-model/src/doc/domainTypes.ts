// Pure document-level domain sub-schema types (mates, robot, references, spec, interfaces, ECRs, baselines, BOM).
import type { DocPlane } from './nodeTypes';
import type { Sig, Vec3 } from './refTypes';
import type { BeadAccounting } from './rowTypes';

// --- Assembly mates & connectors ---
export interface Connector {
  point?: 'centre' | 'start' | 'mid' | 'end' | 'apex';
  offset?: Vec3;
  turn?: number;
  flip?: boolean;
}

export type MateKind =
  | 'coincident' | 'concentric' | 'distance' | 'angle' | 'tangent'
  | 'lock' | 'cam' | 'fastened' | 'ball' | 'universal' | 'cylindrical'
  | 'path' | 'slot'
  | 'gear' | 'rack-pinion' | 'screw';

export type PathOrientation = 'free' | 'tangent' | 'up-locked';
export type ScrewHand = 'right' | 'left';

export interface MateRef {
  part: string;
  face: string;
  at?: Connector;
  sig?: Sig;
  was?: string;
}

export interface Mate {
  id: string;
  kind: MateKind;
  a: MateRef;
  b: MateRef;
  distance?: number;
  angle?: number;
  flip?: boolean;
  rel?: { position: Vec3; rotation: Vec3 };
  /** Path / Slot parameter: arc-length along the path or slot in mm (`s ∈ [0, L]`). */
  pathDistance?: number;
  /** Path / Slot parameter: normalized ratio along the path or slot (`u ∈ [0, 1]`). */
  pathRatio?: number;
  /** Path mate orientation mode: `free` (position only), `tangent` (RMF), or `up-locked` (tangent + up vector). */
  orientation?: PathOrientation;
  /** Up vector for `up-locked` Path Mate orientation, in part A's coordinates (default `[0, 0, 1]`). */
  upVector?: Vec3;
  /** Gear mate ratio (`teethA / teethB`, positive finite number). */
  ratio?: number;
  /** Optional gear A tooth count. */
  teethA?: number;
  /** Optional gear B tooth count. */
  teethB?: number;
  /** Gear / Rack-and-Pinion direction flag (`true` = internal gear same-spin / reversed rack travel). */
  reverse?: boolean;
  /** Rack-and-Pinion pitch radius `R` in mm (`Δx = ±R · Δθ`). */
  pitchRadius?: number;
  /** Screw mate pitch in mm per revolution (`Δz = ±(pitchMmPerRev / 2π) · Δθ`). */
  pitchMmPerRev?: number;
  /** Screw mate thread handedness (`'right'` default or `'left'`). */
  hand?: ScrewHand;
  /** Driven angle on part A (deg) for mechanical motion link / screw driving; unbounded for multi-turn state. */
  driveAngle?: number;
  /** Driven linear displacement (mm) on rack (rack-pinion) or axial bolt translation (screw). */
  driveDistance?: number;
  /** Captured reference offsets `{ a, b }` when the link mate was created so phase offsets & multi-turn roundtrip cleanly. */
  home?: { a: number; b: number };
  /** Optional parameter-driven expressions for mate numeric fields (`distance`, `angle`, etc.). */
  expressions?: Record<string, string>;
}

// --- Robot settings ---
export interface JointSettings {
  lower?: number;
  upper?: number;
  effort?: number;
  velocity?: number;
  /** Optional parameter-driven expressions for joint limit/effort/velocity fields. */
  expressions?: Record<string, string>;
}

export interface FrameSettings {
  link: string;
  position?: readonly number[];
  rotation?: readonly number[];
  kind?: 'tool' | 'sensor';
  expressions?: Record<string, string>;
}

export interface MotionLimits {
  velocity: number;
  acceleration: number;
  jerk?: number;
}

export interface MotionPath {
  waypoints: Record<string, number>[];
  profile?: 'trapezoid' | 's-curve';
  limits?: Record<string, MotionLimits>;
  /** Optional per-segment joint rate limits (index k applies to segment waypoints[k] -> waypoints[k + 1]). */
  segmentLimits?: (Record<string, MotionLimits> | null | undefined)[];
}

export interface Motion {
  name: string;
  path: MotionPath;
  expressions?: Record<string, string>;
}

export type ParallelMechanismKind = 'stewart-6dof' | 'delta-3dof' | 'five-bar-2dof';
export type ParallelActuatorKind = 'prismatic' | 'revolute';
export type ParallelPassiveJointKind = 'spherical' | 'universal' | 'revolute';
export type ParallelBranchMode =
  | 'platform-above' | 'platform-below'
  | 'elbow-out' | 'elbow-in'
  | 'elbow-up' | 'elbow-down';

export interface ParallelPose {
  /** Platform center position in base frame (mm). */
  position: Vec3;
  /** Platform orientation as intrinsic ZYX Euler angles `[rx, ry, rz]` in radians (default `[0, 0, 0]`). */
  rotation?: Vec3;
}

export interface ParallelLegSpec {
  id: string;
  /** Base anchor point in base frame (mm). */
  baseAnchor: Vec3;
  /** Platform anchor point in platform local frame (mm). */
  platformAnchor: Vec3;
  /** Actuated joint type: `'prismatic'` (variable-length leg) or `'revolute'` (actuated upper arm/crank). */
  actuatorKind: ParallelActuatorKind;
  /** Passive joint at base end. */
  baseJoint: ParallelPassiveJointKind;
  /** Passive joint at platform end. */
  platformJoint: ParallelPassiveJointKind;
  /** Actuator range: `[min, max]` in mm for prismatic, `[min, max]` in rad for revolute. */
  limit: { min: number; max: number };
  /** Optional passive joint cone half-angle limit at base (rad). */
  baseJointMaxTiltRad?: number;
  /** Optional passive joint cone half-angle limit at platform (rad). */
  platformJointMaxTiltRad?: number;
  /** Optional base passive joint nominal axis (unit vector in base frame). */
  baseJointAxis?: Vec3;
  /** Optional platform passive joint nominal axis (unit vector in platform frame). */
  platformJointAxis?: Vec3;
  /** Actuated crank/upper arm length in mm (required for revolute-actuated Delta / 5-bar legs). */
  upperArmLengthMm?: number;
  /** Passive forearm/connecting rod length in mm (required for revolute-actuated Delta / 5-bar legs). */
  forearmLengthMm?: number;
  /** Revolute actuator hinge axis unit vector in base frame (optional; auto-derived for Delta/5-bar when omitted). */
  actuatorAxis?: Vec3;
  /** Outward radial direction of a Delta arm plane in the base plane (optional; auto-derived from baseAnchor when omitted). */
  radialDir?: Vec3;
  /** Leg collision cylinder radius in mm (default 6 mm). */
  radiusMm?: number;
  /** Forearm collision cylinder radius in mm for Delta/5-bar (defaults to `radiusMm`). */
  forearmRadiusMm?: number;
}

export interface ParallelMechanismSpec {
  id: string;
  name?: string;
  kind: ParallelMechanismKind;
  /** Nominal reference pose used as default FK seed and branch reference (mm, rad). */
  nominalPose: ParallelPose;
  /** Declared primary assembly branch (preserved strictly by IK and FK; branch flips are refused). */
  branch: ParallelBranchMode;
  /** Optional secondary elbow assembly branch for Delta/5-bar (`'elbow-out'` default for Delta). */
  elbowBranch?: 'elbow-out' | 'elbow-in' | 'elbow-up' | 'elbow-down';
  /** Base frame unit normal (default `[0, 0, 1]`). */
  baseNormal?: Vec3;
  /** Optional platform collision disk radius (mm) and thickness (mm). */
  platformRadiusMm?: number;
  platformThicknessMm?: number;
  /** Optional base collision disk radius (mm) and thickness (mm). */
  baseRadiusMm?: number;
  baseThicknessMm?: number;
  /** Optional minimum required clearance margin for interference checks (mm, default 0). */
  minClearanceMm?: number;
  /** Optional document instance id representing the moving platform (default `'platform'`). */
  platformInstanceId?: string;
  /** Ordered closed-loop leg declarations. */
  legs: ParallelLegSpec[];
}

export type CooperativeGraspActionKind = 'attach' | 'detach';

export interface CooperativeGraspEvent {
  readonly action: CooperativeGraspActionKind;
  readonly part: string;
  readonly gripper?: string;
  readonly gripForceN?: number;
  readonly partMassKg?: number;
  readonly frictionCoeff?: number;
  readonly peakAccelMs2?: number;
  readonly minSafetyMargin?: number;
}

export interface CooperativeSyncCondition {
  readonly waitForSignals?: readonly string[];
  readonly emitSignals?: readonly string[];
  readonly barrier?: string;
}

export interface CooperativeTargetPose {
  readonly position: readonly [number, number, number];
  readonly rotationDeg?: readonly [number, number, number];
  readonly frame?: string;
}

export interface CooperativeStepSuccessCriteria {
  readonly maxPositionErrorMm?: number;
  readonly maxOrientationErrorDeg?: number;
  readonly zeroInterference?: boolean;
  readonly minClearanceMm?: number;
  readonly maintainGrasp?: boolean;
  readonly minGraspSafetyMargin?: number;
}

export interface CooperativeTaskStep {
  readonly id: string;
  readonly label?: string;
  readonly robot: string;
  readonly tool?: string;
  readonly dependsOn?: readonly string[];
  readonly startTimeSec?: number;
  readonly durationSec?: number;
  readonly joints?: Readonly<Record<string, number>>;
  readonly motion?: string;
  readonly targetPose?: CooperativeTargetPose;
  readonly commandPose?: {
    readonly position: readonly [number, number, number];
    readonly rotationDeg?: readonly [number, number, number];
  };
  readonly graspEvents?: readonly CooperativeGraspEvent[];
  readonly sync?: CooperativeSyncCondition;
  readonly criteria?: CooperativeStepSuccessCriteria;
}

export interface CooperativeTaskSequence {
  readonly version: 1;
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly robots?: readonly string[];
  readonly steps: readonly CooperativeTaskStep[];
}

// --- Tendon-driven & flexure continuum mechanism (#4909) ---
export interface FlexureStiffnessSpec {
  /** Number of serial flexure hinges distributed along the section (`>= 1`, integer). */
  hingeCount: number;
  /** Minimum flexure web thickness `t` in mm (`> 0`). */
  thicknessMm: number;
  /** Flexure width `b` perpendicular to bending plane in mm (`> 0`). */
  widthMm: number;
  /** Effective elastic modulus `E` in MPa (= N/mm², `> 0`). */
  modulusMPa: number;
  /** Optional individual hinge active length `l_h` in mm (`> 0`; defaults to `lengthMm / hingeCount`). */
  hingeLengthMm?: number;
}

export interface ContinuumSectionSpec {
  id: string;
  /** Section arc length `L` in mm (`> 0`). */
  lengthMm: number;
  /** Local bending deflection directions supported (`'x'` bends toward ±X about Y; `'y'` bends toward ±Y about X). */
  bendingAxes: readonly ('x' | 'y')[];
  /** Maximum allowed curvature magnitude `κ_max` in rad/mm (`> 0`). */
  maxCurvaturePerMm: number;
  /** Direct effective bending stiffness `EI` in N·mm² (`> 0`), or derived from `flexure`. */
  stiffnessNmm2?: number;
  /** Optional flexure-hinge geometry from which section bending stiffness `EI` is derived. */
  flexure?: FlexureStiffnessSpec;
  /** Outer backbone cross-section radius in mm (`> 0`, default `5`) for bent-pose interference checks. */
  outerRadiusMm?: number;
  /** Number of centerline samples along this section (integer `>= 3`, default `16`). */
  sampleCount?: number;
}

export interface TendonWaypointSpec {
  /** Continuum section id this routing guide belongs to. */
  sectionId: string;
  /** Radial guide offset `[rx, ry]` in mm in the section's local cross-section frame. */
  offsetMm: readonly [number, number];
  /** Optional normalized arc-length station `s ∈ [0, 1]` along the section (default `1`). */
  arcFraction?: number;
}

export interface TendonSpec {
  id: string;
  /** Ordered routing waypoints from base toward distal termination (at least 1). */
  waypoints: readonly TendonWaypointSpec[];
  /** Actuator spool radius in mm (`> 0`, mapping spool angle rad <-> tendon pull mm). */
  spoolRadiusMm: number;
  /** Maximum allowable tendon tension in N (`> 0`). */
  maxTensionN: number;
  /** Optional minimum pretension in N (`>= 0` and `<= maxTensionN`, default `0`). */
  minTensionN?: number;
  /** Optional actuator / motor identifier. */
  driveId?: string;
}

export interface ContinuumMechanismSpec {
  version: 1;
  /** Optional base placement in world coordinates (`position` mm, `rotation` Euler XYZ deg). */
  baseFrame?: {
    position: readonly [number, number, number];
    rotation: readonly [number, number, number];
  };
  /** Ordered serial continuum sections from base to tip. */
  sections: readonly ContinuumSectionSpec[];
  /** Tendons driving the continuum sections. */
  tendons: readonly TendonSpec[];
}

export interface RobotSettings {
  version: 1;
  base?: string;
  joints?: Record<string, JointSettings>;
  frames?: Record<string, FrameSettings>;
  motions?: Motion[];
  parallel?: ParallelMechanismSpec;
  cooperativeSequences?: CooperativeTaskSequence[];
  continuum?: ContinuumMechanismSpec;
}

// --- References & keep-outs ---
export interface Placement {
  position: Vec3;
  rotation: Vec3;
}

export type ReferenceSource = { step: string } | { mesh: { positions: number[]; indices: number[] } };

export interface Reference {
  id: string;
  name: string;
  source: ReferenceSource;
  at: Placement;
  solids?: number;
}

export interface Datum {
  id: string;
  name: string;
  kind: 'plane' | 'axis' | 'point';
  of?: { reference: string; face?: string; vertex?: Vec3 };
  origin: Vec3;
  normal?: Vec3;
  xAxis?: Vec3;
  direction?: Vec3;
  radius?: number;
  residual?: number;
}

export type KeepoutShape = { kind: 'box'; size: Vec3 } | { kind: 'cylinder'; radius: number; height: number };

export interface Keepout {
  id: string;
  name: string;
  frame: DocPlane;
  shape: KeepoutShape;
  around?: { reference: string; offset: number };
  clearance: number;
}

export interface ReferenceSet {
  version: 1;
  references: Reference[];
  datums: Datum[];
  keepouts: Keepout[];
}

// --- Requirements / Spec ---
export type Query =
  | { fn: 'bbox'; axis: 'x' | 'y' | 'z'; body?: string }
  | { fn: 'volume'; body?: string }
  | { fn: 'mass'; body?: string }
  | { fn: 'count_solids' }
  | { fn: 'count_faces_of_kind'; kind: 'plane' | 'curved'; body?: string }
  | { fn: 'distance_between'; a: unknown; b: unknown }
  | { fn: 'radius'; face: unknown }
  | { fn: 'hole_diameter'; face: unknown }
  | { fn: 'radial_wall'; a: string; b: string }
  | { fn: 'planar_wall'; a: string; b: string }
  | { fn: 'min_wall'; body?: string }
  | { fn: 'draft_min'; body?: string; pull?: [number, number, number] }
  | { fn: 'clearance'; a: string; b: string }
  | { fn: 'gear_center_distance' | 'gear_backlash' | 'gear_contact_ratio' | 'gear_clearance'; a: string; b: string }
  | { fn: 'library_check'; feature: string; check: string }
  | { fn: 'hole_alignment'; board: string; features?: string[] }
  | { fn: 'overhang_area'; body?: string; direction?: [number, number, number] }
  | { fn: 'print_rule'; rule: string; direction?: [number, number, number] }
  | { fn: 'subd_deviation'; body?: string; at?: 'all' | 'crease' }
  | { fn: 'keepout'; keepout: string; body?: string }
  | { fn: 'datum_distance'; datum: string; face: unknown }
  | { fn: 'stability'; minMarginMm?: number; datumZ?: number; includeInstances?: boolean }
  | { fn: 'fea_safety_factor'; body?: string }
  | { fn: 'dfm_score'; body?: string }
  | { fn: 'unit_cost'; body?: string; quantity?: number }
  | { fn: 'max_temp'; body?: string }
  | { fn: 'strain_energy'; body?: string };

export interface Predicate {
  op: '==' | '<=' | '>=' | 'between';
  query: Query;
  value?: number;
  tol?: number;
  min?: number;
  max?: number;
  unit?: string;
}

export interface StabilityCheck {
  kind: 'stability';
  minMarginMm?: number;
  datumZ?: number;
  includeInstances?: boolean;
}

export type RequirementCheck = Predicate | StabilityCheck;

export interface Requirement {
  id: string;
  source: string;
  subject?: string;
  assume?: string;
  hard: boolean;
  basis?: 'stated' | 'assumed' | 'ambiguous';
  confirmed?: { by: string; at: string };
  said?: 'verified' | 'unverified';
  invariant?: boolean;
  invariant_reason?: string;
  check: RequirementCheck;
}

// --- Team interfaces, ECRs, freshness results, BOM, and approval baselines ---
export interface HolePattern {
  id: string;
  positions: [number, number, number][];
  diameter: number;
  axis: [number, number, number];
  parts: string[];
}

export interface Envelope {
  id: string;
  part: string;
  min: [number, number, number];
  max: [number, number, number];
}

export interface Interfaces {
  version: 1;
  datums: string[];
  keepouts: string[];
  holePatterns: HolePattern[];
  envelopes: Envelope[];
  budgets: { mass?: number; parts?: Record<string, number> };
}

export interface EcrChange {
  item: string;
  kind: 'added' | 'removed' | 'changed';
  parts: string[];
}

export interface EcrImpact {
  parts: string[];
  requirements: string[];
  openPatches: string[];
  leases: string[];
}

export interface EcrPin {
  interfaces: string;
  parts: Record<string, string>;
  record: string;
}

export interface Ecr {
  id: string;
  by: string;
  base: string;
  next: Interfaces;
  changes: EcrChange[];
  impact: EcrImpact;
  status: 'open' | 'approved' | 'rejected';
  decided?: { by: 'user'; at: string };
  reason?: string;
  pin?: EcrPin;
}

export interface EcrLog {
  version: 1;
  ecrs: Ecr[];
}

export interface BomLine {
  item: string;
  parts: string[];
  qty: number;
  material: string | null;
  mass: number;
  source: string | null;
  massBound?: number | null;
  lumps?: number;
  kind?: string;
  size?: string;
  row?: string | null;
  estimate?: boolean;
  override?: boolean;
  /** Linked/shared component identifier when grouped per (componentId, configurationId) (#3870). */
  componentId?: string;
  /** Bound configuration ID for this BOM line (#3870). */
  configurationId?: string;
  /** Bound immutable configuration rowId for this BOM line (#3870). */
  configurationRowId?: string;
  /** Resolved configuration or occurrence part number (#3870). */
  partNumber?: string;
  /** Physical mass/inertia provenance (`calculated`, `measured`, `vendor_datasheet`, or `mixed`, #3877). */
  physicalProvenance?: 'calculated' | 'measured' | 'vendor_datasheet' | 'mixed';
  /** Optional COTS vendor datasheet / measurement source note when mass is overridden (#3877). */
  physicalOverrideSource?: string;
  plate?: { kind: 'gusset' | 'end-cap'; thickness: number; area: number; volume: number };
  catalogue?: string;
  member?: { section: string; length: number };
  assembly?: true;
  level?: number;
  parent?: string;
  perParent?: number;
}

export interface Bom {
  lines: BomLine[];
  totalQty: number;
  totalMass: number;
  totalMassBound?: number | null;
  beadAccounting?: BeadAccounting;
  elementQty?: number;
  plateQty?: number;
}

export type ResultKind =
  | 'requirement'
  | 'check_spec'
  | 'keepout'
  | 'mass'
  | 'inertia'
  | 'dfm'
  | 'bom'
  | 'drawing'
  | 'fea'
  | 'interference'
  | 'clearance';
export type InputName =
  | 'model'
  | 'material'
  | 'process'
  | 'interfaces'
  | 'references'
  | 'requirement'
  | 'requirements'
  | 'drafts'
  | 'drawing'
  | 'simulation'
  | 'pose';
export type ResultStatus = 'ok' | 'failed' | 'unsupported' | 'non_converged';

export interface Fingerprint {
  inputs: Partial<Record<InputName, string>>;
  faces?: Record<string, Sig>;
  refs?: string[];
}

export interface Result {
  id: string;
  kind: ResultKind;
  subject: string;
  run: string;
  part?: string;
  status: ResultStatus;
  value: unknown;
  number: number | null;
  verdict?: 'pass' | 'fail' | 'unknown';
  why?: string;
  fingerprint: Fingerprint;
  late?: true;
}

export type BaselineState = 'draft' | 'review' | 'approved' | 'rejected';

export interface Pins {
  interfaces: string;
  bom: string;
  parts: Record<string, string>;
}

export interface Baseline {
  id: string;
  kind: 'bom';
  parent: string | null;
  parentDigest: string | null;
  state: BaselineState;
  content: { bom: Bom; interfaces: Interfaces };
  pins: Pins;
  cites?: Result[];
  moves: { to: BaselineState; at: string }[];
  digest: string;
}

export interface BaselineLog {
  version: 1;
  baselines: Baseline[];
}

// --- Standalone Module Interface Spec File (#4920) ---
export const MODULE_INTERFACE_SPEC_SCHEMA = 'barocss.module-interface-spec/v1' as const;

/** Right-handed orthonormal 3D coordinate frame (`|normal| = |xAxis| = 1`, `normal · xAxis = 0`, `yAxis = normal × xAxis`). */
export interface SpecFrame {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
}

export interface ModuleMountingPatternSpec {
  readonly id: string;
  readonly name?: string;
  readonly positions: readonly (readonly [number, number, number])[];
  readonly diameterMm: number;
  readonly axis: readonly [number, number, number];
  readonly positionToleranceMm: number;
  readonly diameterToleranceMm: number;
  readonly axisToleranceDeg: number;
  readonly parts?: readonly string[];
}

export type ModuleConnectorClearanceZone =
  | { readonly kind: 'box'; readonly size: readonly [number, number, number] }
  | { readonly kind: 'cylinder'; readonly radius: number; readonly height: number };

export interface ModuleConnectorSpec {
  readonly id: string;
  readonly name?: string;
  readonly connectorType: string;
  readonly position: readonly [number, number, number];
  /** Signed unit vector pointing along the connector mating / plug-insertion direction. */
  readonly direction: readonly [number, number, number];
  /** Optional signed unit keying / roll-reference vector orthogonal to `direction`. */
  readonly up?: readonly [number, number, number];
  readonly positionToleranceMm: number;
  readonly angleToleranceDeg: number;
  readonly clearanceZone?: ModuleConnectorClearanceZone;
}

export type ModuleEnvelopeShape =
  | { readonly kind: 'aabb'; readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] }
  | { readonly kind: 'box'; readonly frame: SpecFrame; readonly size: readonly [number, number, number] }
  | { readonly kind: 'cylinder'; readonly frame: SpecFrame; readonly radius: number; readonly height: number };

export interface ModuleEnvelopeSpec {
  readonly id: string;
  readonly name?: string;
  readonly part?: string;
  readonly shape: ModuleEnvelopeShape;
  readonly toleranceMm: number;
}

export interface ModuleKeepoutSpec {
  readonly id: string;
  readonly name?: string;
  readonly frame: SpecFrame;
  readonly shape:
    | { readonly kind: 'box'; readonly size: readonly [number, number, number] }
    | { readonly kind: 'cylinder'; readonly radius: number; readonly height: number };
  readonly clearanceMm: number;
}

export interface ModuleMatingFaceSpec {
  readonly id: string;
  readonly name?: string;
  readonly origin: readonly [number, number, number];
  /** Signed unit outward plane normal. */
  readonly normal: readonly [number, number, number];
  /** Unit tangent axis orthogonal to `normal`. */
  readonly xAxis: readonly [number, number, number];
  /** `'coplanar'` expects the replacement face normal aligned with `normal`; `'opposing'` expects `-normal`. */
  readonly contactMode: 'coplanar' | 'opposing';
  /** Target signed clearance offset along `normal` in mm (`0` = flush contact). */
  readonly clearanceMm: number;
  readonly planeOffsetToleranceMm: number;
  readonly angleToleranceDeg: number;
  readonly minAreaMm2?: number;
  readonly maxOriginDistanceMm?: number;
}

export interface ModuleInterfaceBudgetsSpec {
  readonly maxMassG?: number;
}

export interface ModuleInterfaceSpecBody {
  readonly schema: typeof MODULE_INTERFACE_SPEC_SCHEMA;
  readonly specVersion: string;
  readonly moduleId: string;
  readonly name: string;
  readonly units: 'mm';
  readonly frame: SpecFrame;
  readonly mountingPatterns: readonly ModuleMountingPatternSpec[];
  readonly connectors: readonly ModuleConnectorSpec[];
  readonly envelopes: readonly ModuleEnvelopeSpec[];
  readonly keepouts: readonly ModuleKeepoutSpec[];
  readonly matingFaces: readonly ModuleMatingFaceSpec[];
  readonly budgets?: ModuleInterfaceBudgetsSpec;
  readonly exportedAt?: string;
  readonly sourceRevision?: string;
}

export interface ModuleInterfaceSpec extends ModuleInterfaceSpecBody {
  /** 64-char lowercase hex SHA-256 of canonical `ModuleInterfaceSpecBody`. */
  readonly digest: string;
}

export interface PinnedModuleInterfaceSpec {
  readonly id: string;
  readonly targetPart?: string;
  readonly pinnedAt: string;
  readonly spec: ModuleInterfaceSpec;
}

