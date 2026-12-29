// Pure document-level schema types for barocss-cad-model.
import type { BearingRow, CadLibraryManifest, ConnectorRow, DriveRow, ORingRow } from '@barocss/cad';
import type { Axis, BodyLook, BodyRef, ConstructionPlaneNode, DocPlane, DrivenSketchNode, FrameSectionRow, FrameStockRow, InstanceLook, ModelNode, NodeExtras, RoundedRectangleInsetNode, SketchNode, StockRow } from './nodeTypes';
import type { DirectGeometry, RenderCamera, RenderSettings } from './renderTypes';
import type { DrawingSettings } from './drawingTypes';
import type { Brief, DraftSet, HistoryEntry, Proposal, QuestionLog, RejectedCandidateRecord, Variability } from './workflowTypes';
import type { BaselineLog, EcrLog, Interfaces, Mate, PinnedModuleInterfaceSpec, ReferenceSet, Requirement, RobotSettings } from './domainTypes';
import type { BeadOwnership, RowSupply, StudioCastingRuleRow, StudioFastenerRow, StudioFastenerSizeRow, StudioFits, StudioMountRow, StudioRingRow } from './rowTypes';
import type { DocCanvas } from './canvasTypes';
import type { PcbFitBinding } from './pcbStepManifest';
import type { KicadPcbDocState } from './kicadPcbTypes';
import type {
  ConfigurationDesignTable,
  InstanceMirror,
  LinkedDesignBinding,
  LinkedDesignDefinition,
} from './configurationTypes';
import type { DesignFormDefinition } from './designFormTypes';
import type { CollisionOverride, PhysicalOverride } from './physicalOverride';
import type { AssemblyPositionState, DisplayState, ExplodedViewSpec } from './displayStateTypes';
import type { ManufacturingSetup } from './manufacturingSetupTypes';
<<<<<<< HEAD
import type { ProcurementDocState } from './procurementTypes';
=======
import type { OperatorTicket } from './operatorTicketTypes';
>>>>>>> 9dfbdf13c (feat(cad-model,cli): add Operator Ticket model, safety gate, revision-pinned measurement trace, and CLI/MCP surface (#4926))

export * from './kicadPcbTypes';
export * from './operatorTicketTypes';
export * from './configurationTypes';
export * from './designFormTypes';
export * from './physicalOverride';
export * from './displayStateTypes';
export * from './manufacturingSetupTypes';
export * from './procurementTypes';
export * from './nodeTypes';
export * from './fontSource';
export * from './dim';
export * from './canvasTypes';
export type {
  BoltCircleProfileParams,
  BoltCircleProfileSpec,
  HexNutProfileParams,
  HexNutProfileSpec,
  InvoluteGearProfileParams,
  InvoluteGearProfileSpec,
  KeywayShaftProfileParams,
  KeywayShaftProfileSpec,
  P3,
  ParametricSketchProfileKind,
  ParametricSketchProfileSpec,
  Pt2,
  Sketch3DArcEntity,
  Sketch3DAxis,
  Sketch3DConstraint,
  Sketch3DDimension,
  Sketch3DDocument,
  Sketch3DEntity,
  Sketch3DLineEntity,
  Sketch3DPlaneRef,
  Sketch3DPointEntity,
  Sketch3DSnapRef,
  Sketch3DSplineEntity,
  SketchCircularPatternGroup,
  SketchLinearPatternGroup,
  SketchParametricProfileMeta,
  SketchPatternGroup,
} from './sketchTypes';

export interface DerivedTransform {
  mirror?: 'xy' | 'xz' | 'yz';
  scale?: number;
  rotateDeg?: [number, number, number];
  translate?: [number, number, number];
}

export interface DerivedBodyBinding {
  masterOutputKey: string;
  localNodeId: string;
  localOutputKey?: string;
  name?: string;
}

export interface DerivedSketchBinding {
  masterNodeId: string;
  localNodeId: string;
}

export interface DerivedPlaneBinding {
  masterNodeId: string;
  localNodeId: string;
}

export interface DerivedParameterBinding {
  masterName: string;
  localName: string;
}

export interface DerivedPartLink {
  id: string;
  masterId: string;
  masterLabel?: string;
  /** True when the derived part was inserted into its own master document (`targetDoc === masterDoc`). */
  selfMaster?: boolean;
  masterFingerprint: string;
  transform?: DerivedTransform;
  bodies: DerivedBodyBinding[];
  sketches: DerivedSketchBinding[];
  planes: DerivedPlaneBinding[];
  parameters: DerivedParameterBinding[];
  masterParameterOverrides?: Record<string, number>;
}

export type PartMateConnectorAnchor =
  | {
    readonly kind: 'explicit';
    readonly origin: [number, number, number];
    readonly zAxis?: [number, number, number];
    readonly xAxis?: [number, number, number];
  }
  | {
    readonly kind: 'entity';
    /** Face, edge, or datum name in the part's FaceTable (e.g. 'n1.top', 'n1.side0|n1.top', 'origin:xy'). */
    readonly ref: string;
    readonly point?: 'centre' | 'start' | 'mid' | 'end' | 'apex';
  }
  | {
    /** Onshape-style "Between Entities" Mate Connector centered midway between two faces/edges/datums. */
    readonly kind: 'between';
    readonly refA: string;
    readonly refB: string;
    readonly pointA?: 'centre' | 'start' | 'mid' | 'end' | 'apex';
    readonly pointB?: 'centre' | 'start' | 'mid' | 'end' | 'apex';
  };

/** First-class part-level Mate Connector authored directly on a Part StudioDoc (#2173 Part 8). */
export interface PartMateConnector {
  readonly id: string;
  readonly name: string;
  readonly ownerBodyKey?: string;
  readonly anchor: PartMateConnectorAnchor;
  /** Local offset [dx, dy, dz] in mm applied in the connector's own (X, Y, Z) frame. */
  readonly offset?: [number, number, number];
  /** Rotation about the connector's Z axis in degrees. */
  readonly turnDeg?: number;
  /** Flip connector primary Z axis (-Z). */
  readonly flipZ?: boolean;
  /** Optional explicit axis realignment direction in part coordinates. */
  readonly realignZ?: [number, number, number];
  readonly realignX?: [number, number, number];
}

/** A drawing's reference underlay (O68): polylines and texts in its plane's coordinates (mm). */
export interface DocUnderlay { id: string; name: string; plane?: DocPlane; draft?: string; hidden?: boolean; polylines: [number, number][][]; texts: { at: [number, number]; text: string; height: number; angle: number }[]; counts: Record<string, number> }
/** Saved named inspection view: display-only camera and stable body visibility subset. */
export interface InspectionView {
  id: string;
  name: string;
  camera: RenderCamera;
  visibleKeys: string[];
}
/** Saved named body selection (#1638): explicit stable top-level body keys for repeatable inspection selection. */
export interface NamedBodySelection {
  id: string;
  name: string;
  bodyKeys: string[];
}

export type SectionViewMode = 'plane' | 'box' | 'planes' | 'cutout';

export interface SectionViewPlane {
  normal: [number, number, number];
  offset: number;
  axis?: Axis;
  face?: string;
}

export interface SectionView {
  id: string;
  name: string;
  mode: SectionViewMode;
  planes: SectionViewPlane[];
  active?: boolean;
  showHatch?: boolean;
}
/** Saved print display controls. Omitted values remain omitted; they do not author a build direction. */
export interface PrintPreviewSettings {
  version: 1;
  /** Zero-based layer index, independent of the current display's layer count. */
  layer?: number;
  /** The layer height, mm; absent keeps the existing 0.2 mm estimate. */
  layerHeight?: number;
  supports?: boolean;
  printed?: boolean;
}
/** A fixed-topology route bound to one translated virtual tie, in world millimetres. */
export interface RouteBundleMember {
  id: string;
  curveObjectId: string;
  sourceKey: string;
  geometryId: string;
  handleKey: string;
  sourceRevision: string;
  sourceCanonical: string;
  offsetMM: [number, number, number];
  sweepFeatureId: string;
  profileFeatureId: string;
}
export interface RouteBundle {
  id: string;
  version: 1;
  kind: 'two-open-curves-one-translation-tie';
  frame: 'world-mm';
  tie: { id: string; anchorMM: [number, number, number] };
  members: [RouteBundleMember, RouteBundleMember];
}
export interface DrivenFaceRef {
  body: BodyRef;
  face: string;
}

export interface DrivenEdgeRef {
  body: BodyRef;
  edge: string;
}

export type DrivenDimensionSpec =
  | { kind: 'face-distance'; a: DrivenFaceRef; b: DrivenFaceRef; mode?: 'normal' | 'min' }
  | { kind: 'edge-length'; target: DrivenEdgeRef };

export type SimulationMaterialId = 'aluminum-6061' | 'steel-a36' | 'stainless-304' | 'titanium-ti6al4v' | 'abs';
export type SimulationDisplayField = 'vonMises' | 'safetyFactor' | 'displacement';
export type SimulationLoadDirection = 'normal' | '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

export interface SimulationFaceTarget {
  bodyKey: string;
  face: string;
  centroid?: [number, number, number];
  normal?: [number, number, number];
}

export interface SimulationForceLoad {
  id: string;
  target: SimulationFaceTarget;
  magnitudeN: number;
  direction: SimulationLoadDirection;
}

export type SimulationTelemetryProtocol = 'mqtt' | 'websocket' | 'opcua';

export interface SimulationTelemetryBindingDoc {
  id: string;
  label: string;
  protocol: SimulationTelemetryProtocol;
  topic: string;
  unit: string;
  target: SimulationFaceTarget;
  minValue: number;
  maxValue: number;
  warningThreshold?: number;
  criticalThreshold?: number;
}

export interface SimulationStudyDoc {
  version: 1;
  material: SimulationMaterialId;
  fixedFaces: SimulationFaceTarget[];
  loads: SimulationForceLoad[];
  gravity?: boolean;
  targetSafetyFactor?: number;
  displayField?: SimulationDisplayField;
  meshDivisions?: number;
  telemetryBindings?: SimulationTelemetryBindingDoc[];
}

/** Declarative design invariant check (`check <lhs> <op> <rhs>`) preserved on a `StudioDoc` (#5493, #5554). */
export interface StudioDocCheckSpec {
  readonly expr: string;
  readonly passed?: boolean;
  readonly lhs?: number;
  readonly rhs?: number;
}

export type StudioDocParamDimensionType = 'length' | 'angle' | 'mass' | 'count' | 'ratio';
export type StudioDocParamUnit = 'mm' | 'cm' | 'm' | 'in' | 'deg' | 'rad' | 'g' | 'kg';

/** Optional physical dimension, slider bounds, unit, and UI label metadata for a `StudioDoc` parameter (#5493). */
export interface StudioDocParameterMeta {
  readonly min?: number;
  readonly max?: number;
  readonly dimensionType?: StudioDocParamDimensionType;
  readonly unit?: StudioDocParamUnit;
  readonly label?: string;
}

/** Lossless BaroCAD simulation study metadata preserved across decompile/recompile round-trips (#5554, #5560). */
export interface StudioDocBarocadStudySpec {
  readonly name: string;
  readonly material?: 'steel' | 'aluminum' | 'pla' | 'abs' | 'titanium' | 'carbon';
  readonly fixes: readonly ('top' | 'bottom' | 'front' | 'back' | 'left' | 'right')[];
  readonly loads: readonly {
    readonly forceN: number;
    readonly on: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';
    readonly dir?: readonly [number, number, number];
  }[];
}

export type PartFrameIsolation = 'shared' | 'local-only';

export type PublishedElementKind = 'sketch' | 'plane' | 'datum' | 'body' | 'axis' | 'point' | 'parameter';

/** Explicit published element exposed by a component or assembly across part boundaries (#3903, #3894). */
export interface PublishedElement {
  readonly id: string;
  readonly name: string;
  readonly kind: PublishedElementKind;
  /** Source part ID (`'base'`, an assembly instance ID, or `'self'` for component-level publishing). */
  readonly sourcePart: string;
  /** Source feature ID (e.g. `'n0'`), datum ID, parameter name, or body key inside `sourcePart`. */
  readonly sourceRef: string;
  /** Optional target reference alias (`sourceRef`) for component-level published elements (#3894). */
  readonly targetRef?: string;
  /** Optional persistent elementary region IDs when publishing specific regions of a master sketch (#3894). */
  readonly regionIds?: readonly string[];
  /** Optional human-readable description or tag (e.g. `'mounting-holes'`, `'keepout'`). */
  readonly description?: string;
}

/** Dedicated local coordinate frame automatically owned by a `frameIsolation: 'local-only'` part (#3903). */
export interface LocalDatumFrame {
  readonly partId?: string;
  readonly origin: { readonly id: 'local:origin'; readonly point: readonly [0, 0, 0] };
  readonly axes: {
    readonly x: { readonly id: 'local:x'; readonly origin: readonly [0, 0, 0]; readonly direction: readonly [1, 0, 0] };
    readonly y: { readonly id: 'local:y'; readonly origin: readonly [0, 0, 0]; readonly direction: readonly [0, 1, 0] };
    readonly z: { readonly id: 'local:z'; readonly origin: readonly [0, 0, 0]; readonly direction: readonly [0, 0, 1] };
  };
  readonly planes: {
    readonly xy: { readonly id: 'local:xy'; readonly origin: readonly [0, 0, 0]; readonly normal: readonly [0, 0, 1]; readonly xAxis: readonly [1, 0, 0] };
    readonly yz: { readonly id: 'local:yz'; readonly origin: readonly [0, 0, 0]; readonly normal: readonly [1, 0, 0]; readonly xAxis: readonly [0, 1, 0] };
    readonly zx: { readonly id: 'local:zx'; readonly origin: readonly [0, 0, 0]; readonly normal: readonly [0, 1, 0]; readonly xAxis: readonly [0, 0, 1] };
  };
}

/** An unordered physical contact pair of two distinct assembly occurrence IDs (#3862). */
export type ContactSetPair = readonly [string, string];

/** Assembly contact-sets configuration governing physical contact-stop solving (#3862). */
export interface ContactSetsConfig {
  /** Whether physical contact-stop enforcement is enabled during mechanism sweeps and drags. */
  readonly enabled: boolean;
  /** When true, every unordered pair of distinct non-hidden assembly occurrences participates in contact detection. */
  readonly allComponents?: boolean;
  /** Explicit unordered pairs of occurrence IDs `[occurrenceA, occurrenceB]` participating in contact detection. */
  readonly pairs: readonly ContactSetPair[];
  /** Optional minimum clearance margin in mm (>= 0, default 0). */
  readonly clearanceMm?: number;
  /** Optional Coulomb friction coefficient mu (>= 0, default 0) used for motion reaction force estimates. */
  readonly frictionCoefficient?: number;
}

export interface StudioDoc {
  format: 'barocss-cad-model';
  /** 4: explicit route bundles; 3: stable body keys (schema 1 and 2 files are refused on read, D365). */
  schema: 3 | 4;
  /** The next feature serial to hand out (`n<nextId>`): ids are never used twice, see doc/ids.ts. */
  nextId?: number;
  units: 'mm';
  parameters: Record<string, number>;
  /** Optional physical dimension, slider bounds, unit, and UI display label metadata keyed by parameter name (#5493). */
  parameterMeta?: Record<string, StudioDocParameterMeta>;
  /** Symbolic formulas for derived parameters (evaluated topologically into `parameters`). */
  parameterExpressions?: Record<string, string>;
  /** Named read-only model measurements (e.g., face-to-face distance, edge length) usable in downstream expressions. */
  drivenDimensions?: Record<string, DrivenDimensionSpec>;
  /** Conversation file evidence, separate from strict row source/estimate fields. */
  rowSources?: { version: 1; rows: RowSupply[] };
  libraries?: { library: CadLibraryManifest; authoredBy: 'agent' | 'person'; confirmed?: boolean }[];
  process?: string;
  printer?: string;
  print?: { direction: [number, number, number] };
  printPreview?: PrintPreviewSettings;
  mould?: { version: 1; pull?: [number, number, number]; finish?: string; sides?: Record<string, '+' | '-'> };
  machining?: { version: 1; stock?: StockRow[]; allowance?: number };
  casting?: { version: 1; machined?: string[]; machiningAllowance?: number; shrink?: number; gate?: [number, number, number] };
  fits?: StudioFits;
  bearings?: { version: 1; rows: BearingRow[] };
  orings?: { version: 1; rows: ORingRow[] };
  drives?: { version: 1; rows: DriveRow[] };
  connectors?: { version: 1; rows: ConnectorRow[] };
  rings?: { version: 1; rows: StudioRingRow[] };
  fasteners?: { version: 1; rows: StudioFastenerRow[] };
  fastenerSizes?: { version: 1; rows: StudioFastenerSizeRow[] };
  castingRules?: { version: 1; rows: StudioCastingRuleRow[] };
  mounts?: { version: 1; rows: StudioMountRow[] };
  frames?: { version: 1; stock?: FrameStockRow[]; kerf?: number; beadOwnership?: BeadOwnership; sections?: FrameSectionRow[]; welds?: { joint: string; kind?: 'fillet' | 'butt'; size?: number; allRound?: boolean; inner?: boolean; notes?: string }[] };
  configurations?: Record<string, Record<string, number>>;
  /** First-class Part & Assembly Configuration Matrix and Design Table (#3445). */
  designTable?: ConfigurationDesignTable;
  /** Embedded declarative JSON Design Forms for safe parameter, configuration, and plugin re-editing (#3889). */
  designForms?: DesignFormDefinition[];
  variability?: Variability;
  pendingParts?: Record<string, { doc: StudioDoc; rev: string; name: string }>;
  /** Canonical linked external part/sub-assembly designs shared across multi-configuration occurrences (#3870). */
  linkedDesigns?: Record<string, LinkedDesignDefinition>;
  nodes: ModelNode[];
  outputs: Record<string, BodyRef>;
  render?: RenderSettings;
  inspectionViews?: InspectionView[];
  namedSelections?: NamedBodySelection[];
  sectionViews?: SectionView[];
  direct?: DirectGeometry;
  routeBundles?: RouteBundle[];
  instances?: PartInstance[];
  drawing?: DrawingSettings;
  bodies?: Record<string, BodyLook>;
  mates?: Mate[];
  instancePatterns?: InstancePattern[];
  /** Assembly-level occurrence mirrors derived from seed occurrences (#3870). */
  instanceMirrors?: InstanceMirror[];
  assemblyCuts?: AssemblyCut[];
  assemblySteps?: AssemblyStep[];
  robot?: RobotSettings;
  underlays?: DocUnderlay[];
  canvases?: DocCanvas[];
  brief?: Brief;
  questions?: QuestionLog;
  references?: ReferenceSet;
  drafts?: DraftSet;
  interfaces?: Interfaces;
  /** External module interface specs pinned to this design document for replacement-part compatibility checks (#4920). */
  pinnedModuleInterfaces?: PinnedModuleInterfaceSpec[];
  ecrs?: EcrLog;
  baselines?: BaselineLog;
  requirements?: Requirement[];
  proposals?: Proposal[];
  /** Persisted rejected/refused design candidates, strictly separated from accepted geometry state (#4972). */
  rejectedCandidates?: RejectedCandidateRecord[];
  history?: HistoryEntry[];
  /** Operator tickets delegating physical human actions with revision-pinned measurements (#4926). */
  operatorTickets?: OperatorTicket[];
  pcb?: KicadPcbDocState;
  pcbFitBinding?: PcbFitBinding;
  simulation?: SimulationStudyDoc;
  /** Declarative design invariant checks (`check <lhs> <op> <rhs>`) (#5493, #5554). */
  checks?: StudioDocCheckSpec[];
  /** Lossless BaroCAD simulation study declarations (#5554, #5560). */
  barocadStudies?: StudioDocBarocadStudySpec[];
  derivedLinks?: DerivedPartLink[];
  mateConnectors?: PartMateConnector[];
  /** Part coordinate-frame isolation mode in a single-file assembly (`'shared'` default, or `'local-only'`, #3903). */
  frameIsolation?: PartFrameIsolation;
  /** Explicitly published elements allowed across `local-only` part boundaries (#3903). */
  publishedElements?: PublishedElement[];
  /** Assembly contact-sets configuration for physical contact-stop solving & motion CAE load cases (#3862). */
  contactSets?: ContactSetsConfig;
  /** Named Display States storing visibility and appearance overrides keyed by stable body/occurrence IDs (#3890). */
  displayStates?: DisplayState[];
  /** Active named Display State ID in the document (#3890). */
  activeDisplayStateId?: string;
  /** Named assembly positions / mechanism poses for drawing overlays and independent view evaluation (#3890). */
  assemblyPositions?: AssemblyPositionState[];
  /** Active named assembly position ID in the document (#3890). */
  activeAssemblyPositionId?: string;
  /** Named exploded view configurations for exploded drawing views and trail projection (#3890). */
  explodedViews?: ExplodedViewSpec[];
  /** Non-destructive per-process manufacturing setups layered over the model timeline (#3901). */
  manufacturingSetups?: ManufacturingSetup[];
  /** Persisted procurement progress state (status, notes, pricing, manifest sync digest, #4915). */
  procurement?: ProcurementDocState;
}

/** Occurrence solve mode for placed sub-assemblies: `'flexible'` lets internal child DOFs solve live inside parent mates; `'rigid'` (default) freezes it as one rigid body. */
export type InstanceRigidity = 'rigid' | 'flexible';

/** A copy of another part placed by a rotation (degrees about X, then Y, then Z, through the origin) and a move. */
export interface PartInstance {
  id: string; name: string;
  doc: StudioDoc;
  position: [number, number, number];
  rotation: [number, number, number];
  hidden?: boolean;
  ghost?: boolean;
  opacity?: number;
  grounded?: boolean;
  part?: { id: string; rev: string; source?: string };
  /** Sub-assembly occurrence mode: `'rigid'` (default) freezes internal joints; `'flexible'` articulates child DOFs per occurrence. */
  rigidity?: InstanceRigidity;
  /** Boolean alias synchronized with `rigidity` (`true` = `'flexible'`, `false`/omitted = `'rigid'`). */
  flexible?: boolean;
  joints?: Record<string, number>;
  /** Optional parameter-driven formulas for instance joint values (evaluated into `joints`). */
  jointExpressions?: Record<string, string>;
  /** Optional parameter-driven formulas for instance placement (`position[i]`, `rotation[i]`). */
  expressions?: Record<string, string>;
  looks?: Record<string, InstanceLook>;
  /** Immutable active configuration rowId selected for this assembly occurrence (survives renames, #3872). */
  configurationRowId?: string;
  /** Active configuration ID selected for this assembly occurrence (#3445). */
  configuration?: string;
  /** Explicit numeric parameter overrides layered on top of this occurrence's configuration (#3870). */
  parameterOverrides?: Record<string, number>;
  /** External linked design & per-occurrence configuration binding (#3870). */
  linkedDesign?: LinkedDesignBinding;
  /** Resolved or explicit BOM part number for this assembly occurrence (#3445). */
  partNumber?: string;
  /** COTS component-level physical property override (mass, CoM, inertia tensor, provenance, #3877). */
  physicalOverride?: PhysicalOverride;
  /** Visual-separated component-level collision proxy override (#3877). */
  collisionOverride?: CollisionOverride;
  pattern?: { id: string; k: number };
  /** Present on derived occurrences generated by an `InstanceMirror` feature (#3870). */
  mirror?: { id: string; seed: string };
  savedPlacement?: { position: [number, number, number]; rotation: [number, number, number] };
  /** Part coordinate-frame isolation mode (`'shared'` default, or `'local-only'`, #3903). */
  frameIsolation?: PartFrameIsolation;
}

export type InstancePattern = { id: string; seed: string; count: number; skip?: number[]; expressions?: Record<string, string> }
  & ({ kind: 'linear'; dir: [number, number, number]; spacing: number } | { kind: 'circular' | 'circular-fixed'; origin: [number, number, number]; axis: [number, number, number]; angle: number });

export interface AssemblyCut {
  id: string; name?: string;
  profile: { kind: 'circle'; radius: number } | { kind: 'rectangle'; w: number; d: number };
  at: [number, number, number]; dir: [number, number, number];
  depth: number | 'through';
  targets: string[];
  expressions?: Record<string, string>;
}

export interface AssemblyStep {
  id: string; name: string; note?: string;
  add: string[];
  view?: { eye: [number, number, number]; target: [number, number, number]; up: [number, number, number] };
  explode?: number;
}

export const STUDIO_DOC_FIELDS = ['format', 'schema', 'nextId', 'units', 'parameters', 'parameterMeta', 'parameterExpressions', 'drivenDimensions', 'configurations', 'designTable', 'designForms', 'variability', 'pendingParts', 'linkedDesigns', 'nodes', 'outputs', 'render', 'inspectionViews', 'namedSelections', 'sectionViews', 'direct', 'routeBundles', 'instances', 'drawing', 'bodies', 'mates', 'instancePatterns', 'instanceMirrors', 'assemblyCuts', 'assemblySteps', 'robot', 'underlays', 'canvases', 'pcb', 'pcbFitBinding', 'simulation', 'checks', 'barocadStudies', 'derivedLinks', 'mateConnectors', 'frameIsolation', 'publishedElements', 'contactSets', 'displayStates', 'activeDisplayStateId', 'assemblyPositions', 'activeAssemblyPositionId', 'explodedViews', 'manufacturingSetups', 'procurement', 'brief', 'questions', 'references', 'drafts', 'interfaces', 'pinnedModuleInterfaces', 'ecrs', 'baselines', 'requirements', 'proposals', 'rejectedCandidates', 'history', 'operatorTickets', 'libraries', 'process', 'printer', 'print', 'printPreview', 'mould', 'machining', 'casting', 'frames', 'fits', 'bearings', 'orings', 'rings', 'fasteners', 'fastenerSizes', 'castingRules', 'mounts', 'drives', 'connectors', 'rowSources'] as const satisfies readonly (keyof StudioDoc)[];
export const _docFieldsComplete: [Exclude<keyof StudioDoc, typeof STUDIO_DOC_FIELDS[number]>] extends [never] ? true : never = true;

export const emptyDoc = (): StudioDoc => ({ format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 0 });

export const isSketchNode = (node: ModelNode): node is (SketchNode | DrivenSketchNode | RoundedRectangleInsetNode) & NodeExtras =>
  node.kind === 'sketch' || node.kind === 'driven-sketch' || node.kind === 'rounded-rectangle-inset';
export const isConstructionPlaneNode = (node: ModelNode): node is ConstructionPlaneNode & NodeExtras =>
  node.kind === 'plane-along-path'
  || node.kind === 'tangent-plane'
  || node.kind === 'plane-at-angle'
  || node.kind === 'three-point-plane'
  || node.kind === 'midplane'
  || node.kind === 'offset-plane';
export const isSolidNode = (node: ModelNode) =>
  !isSketchNode(node)
  && node.kind !== 'skeleton'
  && !isConstructionPlaneNode(node)
  && node.kind !== 'project-curve'
  && node.kind !== 'fit-mesh-section'
  && node.kind !== 'point-cloud'
  && !(node.kind === 'text' && (node.style === 'single-line' || node.style === 'skeleton'));
export const isPointCloudNode = (node: ModelNode): node is Extract<ModelNode, { kind: 'point-cloud' }> => node.kind === 'point-cloud';

/** The refusals of a frame's following geometry. */
export type FrameGeometryCode = 'FRAME_SKELETON_UNKNOWN' | 'FRAME_SKELETON_POINT' | 'FRAME_SKETCH_UNKNOWN' | 'FRAME_SKETCH_CURVED' | 'FRAME_PART_SCOPE' | 'FRAME_PART_UNKNOWN' | 'FRAME_PART_FEATURE_GONE';
