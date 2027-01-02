import { type Mat3 } from '../sharedHelpers.js';
import type { DocPlane, ModelNode, Side, StudioDoc, SweepCurvePath } from '@barocss/cad-model/doc';
import type { Brep, evaluateDoc } from '@barocss/cad-model/engine';
import type {
  BarocadAnchorSpec,
  BarocadFaceDirection,
  BarocadMateKind,
  BarocadMaterialDef,
  BarocadRenderCamera,
  BarocadRenderFormat,
  BarocadRenderLook,
  BarocadRenderResolution,
  BarocadSkippedBlend,
  BarocadStudyMaterial,
} from '../types.js';

export const VALID_RENDER_LOOKS: ReadonlySet<BarocadRenderLook> = new Set([
  'dark-rim',
  'studio-white',
  'matte-black',
  'warm-hero',
  'cad-clay',
]);

export const VALID_RENDER_CAMERAS: ReadonlySet<BarocadRenderCamera> = new Set([
  'iso',
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
  'side',
  'hero-low',
]);

export const VALID_RENDER_RESOLUTIONS: ReadonlySet<BarocadRenderResolution> = new Set(['1k', '2k', '4k']);
export const VALID_RENDER_FORMATS: ReadonlySet<BarocadRenderFormat> = new Set(['png', 'webp', 'mp4']);
export const VALID_MATE_KINDS: ReadonlySet<BarocadMateKind> = new Set([
  'fastened',
  'revolute',
  'slider',
  'cylindrical',
  'gear',
]);
export const VALID_STUDY_MATERIALS: ReadonlySet<BarocadStudyMaterial> = new Set([
  'steel',
  'aluminum',
  'pla',
  'abs',
  'titanium',
  'carbon',
]);
export const VALID_FACE_DIRECTIONS: ReadonlySet<BarocadFaceDirection> = new Set([
  'top',
  'bottom',
  'front',
  'back',
  'left',
  'right',
]);

export const VALID_GEAR_KEYS: ReadonlySet<string> = new Set([
  'teeth',
  'n',
  'module',
  'm',
  'h',
  'thickness',
  'height',
  'depth',
  'bore',
  'internal',
  'rim',
  'pressure_angle',
  'phase',
  'axis',
  'anchor',
  'at',
  'rot',
  'color',
  'material',
]);

export const VALID_RACK_KEYS: ReadonlySet<string> = new Set([
  'teeth',
  'n',
  'module',
  'm',
  'h',
  'thickness',
  'height',
  'depth',
  'base_h',
  'pressure_angle',
  'phase',
  'at',
  'rot',
  'color',
  'material',
]);

export const VALID_STRUT_KEYS: ReadonlySet<string> = new Set([
  'from',
  'to',
  'r',
  'radius',
  'size',
  'wall',
  't',
  'thickness',
  'color',
  'material',
]);

export const VALID_SHELL_KEYS: ReadonlySet<string> = new Set([
  't',
  'thickness',
  'open',
  'floor_t',
  'ceiling_t',
  'face_thickness',
]);

export const VALID_DRAFT_KEYS: ReadonlySet<string> = new Set([
  'angle',
  'axis',
]);

export const VALID_MIRROR_KEYS: ReadonlySet<string> = new Set([
  'keep',
  'offset',
  'rot',
  'at',
  'color',
  'material',
]);

export const VALID_THREAD_KEYS: ReadonlySet<string> = new Set([
  'spec',
  'd',
  'diameter',
  'pitch',
  'p',
  'length',
  'len',
  'l',
  'internal',
  'axis',
  'at',
]);

export const VALID_TEXT_OP_KEYS: ReadonlySet<string> = new Set([
  'text',
  'depth',
  'd',
  'size',
  'face',
  'at',
  'mode',
  'color',
  'material',
  'arc_r',
  'arc_start',
  'clockwise',
  'axis',
  'rot',
]);

export const VALID_HOLE_KEYS: ReadonlySet<string> = new Set([
  'd',
  'diameter',
  'r',
  'radius',
  'thread',
  'axis',
  'at',
  'through',
  'depth',
  'cb_d',
  'cb_depth',
  'countersink_d',
  'cs_d',
  'countersink_angle',
  'cs_angle',
  'side',
]);

export const VALID_LINEAR_PATTERN_KEYS: ReadonlySet<string> = new Set([
  'count',
  'step',
  'separate',
  'rot',
  'at',
  'color',
  'material',
]);

export const VALID_CIRCULAR_PATTERN_KEYS: ReadonlySet<string> = new Set([
  'count',
  'axis',
  'angle',
  'center',
  'separate',
  'rot',
  'at',
  'color',
  'material',
]);

export const VALID_TRANSFORM_KEYS: ReadonlySet<string> = new Set([
  'rot',
  'at',
  'pivot',
  'color',
  'material',
]);

export const VALID_FILLET_KEYS: ReadonlySet<string> = new Set([
  'r',
  'radius',
  'r1',
  'r2',
  'edges',
  'continuity',
  'corner',
  'corner_solution',
  'setback',
]);

export const VALID_CHAMFER_KEYS: ReadonlySet<string> = new Set([
  'd',
  'distance',
  'd1',
  'd2',
  'angle',
  'along',
  'flip',
  'edges',
]);

export const VALID_STUDY_LOAD_KEYS: ReadonlySet<string> = new Set([
  'dir',
]);

export const VALID_PIPE_KEYS: ReadonlySet<string> = new Set([
  'path',
  'r',
  'radius',
  'wall',
  't',
  'thickness',
  'corner_r',
  'bend_r',
  'smooth',
  'at',
  'rot',
  'color',
  'material',
]);

export const VALID_DOME_KEYS: ReadonlySet<string> = new Set([
  'r',
  'radius',
  'h',
  'height',
  'cap_height',
  'rise',
  'wall',
  't',
  'thickness',
  'angle',
  'at',
  'rot',
  'color',
  'material',
]);

export const VALID_ARC_COLLAR_KEYS: ReadonlySet<string> = new Set([
  'r_in',
  'r_out',
  'h',
  'height',
  'span',
  'start',
  'axis',
  'at',
  'rot',
  'color',
  'material',
]);

export const VALID_BELLOWS_KEYS: ReadonlySet<string> = new Set([
  'r_base',
  'r_tip',
  'ribs',
  'length',
  'path',
  'wall',
  'amplitude',
  'profile',
  'axis',
  'at',
  'rot',
  'color',
  'material',
]);

export const VALID_SCALE_TICKS_KEYS: ReadonlySet<string> = new Set([
  'face',
  'side',
  'at',
  'r',
  'radius',
  'count',
  'major_every',
  'h',
  'width',
  'depth',
  'mode',
  'axis',
  'color',
  'material',
  'labels',
  'label_every',
  'label_size',
  'label_min',
  'label_max',
  'label_decimals',
  'start',
  'span',
  'clockwise',
  'label_orientation',
  'label_up',
  'label_r',
]);

export type BarocadEdgeFilter =
  | 'all'
  | 'top'
  | 'bottom'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'vertical'
  | 'horizontal'
  | 'outer'
  | 'junction'
  | 'concave'
  | 'convex';
export const VALID_EDGE_FILTERS: ReadonlySet<BarocadEdgeFilter> = new Set([
  'all',
  'top',
  'bottom',
  'front',
  'back',
  'left',
  'right',
  'vertical',
  'horizontal',
  'outer',
  'junction',
  'concave',
  'convex',
]);

export const SHELL_OPEN_DIRS: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

export const GRAZING_SUBTRACT_ERROR_RE = /touches itself|only touches another|not a manifold solid|non-manifold/i;
export const GRAZING_MICRO_SHIFTS_MM: readonly [number, number, number][] = [
  [0.025, 0, 0],
  [-0.025, 0, 0],
  [0, 0.025, 0],
  [0, -0.025, 0],
  [0, 0, 0.025],
  [0, 0, -0.025],
];

export type { Mat3 };

export type AnalyticSectionSpec =
  | { readonly kind: 'circle'; readonly r: number; readonly cx: number; readonly cy: number }
  | { readonly kind: 'ellipse'; readonly rx: number; readonly ry: number; readonly cx: number; readonly cy: number }
  | { readonly kind: 'rect'; readonly w: number; readonly h: number; readonly cx: number; readonly cy: number; readonly r?: number }
  | { readonly kind: 'slot'; readonly w: number; readonly h: number; readonly cx: number; readonly cy: number };

export interface LoftShellMeta {
  readonly planeName: 'xy' | 'xz' | 'yz';
  readonly smooth: boolean;
  readonly sections: readonly (AnalyticSectionSpec & { readonly z: number })[];
  readonly transforms: readonly { readonly rot: [number, number, number]; readonly at: [number, number, number] }[];
}

export interface BuiltSplineSpec {
  readonly closed: boolean;
  readonly closedExplicit?: boolean;
  readonly endpointsCoincident?: boolean;
  readonly points: [number, number][];
  readonly profileNode: Extract<ModelNode, { kind: 'sketch' }>;
  readonly openPoints3D?: [number, number, number][];
  readonly openSweepPath?: SweepCurvePath;
}

export interface ParsedPathSpec {
  readonly is3D: boolean;
  readonly points2D: [number, number][];
  readonly points3D: [number, number, number][];
  readonly smooth: boolean;
  readonly cornerR?: number;
}

export interface SourceLine {
  readonly lineNo: number;
  readonly indent: number;
  readonly text: string;
}

export interface PartTemplate {
  readonly name: string;
  readonly lineNo: number;
  readonly color?: string;
  readonly materialName?: string;
  readonly process?: string;
  readonly finishSpec?: string;
  readonly tol?: string;
  readonly atRaw?: string;
  readonly rotRaw?: string;
  readonly bodyLines: SourceLine[];
}

export interface PlacePatternSpec {
  readonly mode: 'linear' | 'circular';
  readonly countRaw: string;
  readonly kv: Record<string, string>;
}

export interface PlaceOnSpec {
  readonly targetRef: string;
  readonly face: BarocadFaceDirection;
}

export interface PlaceCoaxialSpec {
  readonly hostRef: string;
  readonly ref: string;
}

export type PlaceTangentFace = BarocadFaceDirection | 'outer';

export interface PlaceAlignSpec {
  readonly targetRef: string;
  readonly face: BarocadFaceDirection;
}

export interface PlaceTangentSpec {
  readonly targetRef: string;
  readonly ref: PlaceTangentFace;
}

export interface PlaceStatement {
  readonly lineNo: number;
  readonly partName: string;
  readonly alias?: string;
  readonly atRaw?: string;
  readonly rotRaw?: string;
  readonly on?: PlaceOnSpec;
  readonly coaxial?: PlaceCoaxialSpec;
  readonly align?: PlaceAlignSpec;
  readonly alignOffsetRaw?: string;
  readonly tangent?: PlaceTangentSpec;
  readonly gapRaw?: string;
  readonly flush?: boolean;
  readonly color?: string;
  readonly materialName?: string;
  readonly mirror?: 'xy' | 'xz' | 'yz';
  readonly mirrorKeep?: boolean;
  readonly pattern?: PlacePatternSpec;
}

export interface RepeatBlock {
  readonly kind: 'repeat';
  readonly lineNo: number;
  readonly countRaw: string;
  readonly mode: 'circular' | 'linear' | 'points';
  readonly kv: Record<string, string>;
  readonly places: PlaceStatement[];
}

export type PlacementEntry = ({ readonly kind: 'place' } & PlaceStatement) | RepeatBlock;

export interface SubassemblyTemplate {
  readonly name: string;
  readonly lineNo: number;
  readonly color?: string;
  readonly materialName?: string;
  readonly atRaw?: string;
  readonly rotRaw?: string;
  readonly entries: PlacementEntry[];
  readonly mates: SourceLine[];
  readonly anchors: SourceLine[];
}

export interface ScopedMateLine {
  readonly lineNo: number;
  readonly text: string;
  readonly prefix?: string;
  readonly parentRot?: readonly [number, number, number];
  readonly parentAt?: readonly [number, number, number];
}

export interface DecalScaleTicksMeta {
  readonly face?: 'curved' | 'conical' | 'planar';
  readonly side?: BarocadFaceDirection | 'inward' | 'outward';
  readonly at?: readonly [number, number];
  readonly r?: number;
  readonly count: number;
  readonly majorEvery: number;
  readonly h?: number;
  readonly width?: number;
  readonly depth?: number;
  readonly axis?: 'x' | 'y' | 'z';
  readonly color?: string;
  readonly materialName?: string;
  readonly labels?: 'deg';
  readonly customLabels?: readonly string[];
  readonly labelEvery?: number;
  readonly labelSize?: number;
  readonly labelMin?: number;
  readonly labelMax?: number;
  readonly labelDecimals?: number;
  readonly start?: number;
  readonly span?: number;
  readonly clockwise?: boolean;
  readonly labelOrientation?: 'radial' | 'upright';
  readonly labelUp?: readonly [number, number, number];
  readonly labelR?: number;
}

export interface DecalTextMeta {
  readonly op?: 'emboss' | 'engrave';
  readonly text: string;
  readonly depth: number;
  readonly size: number;
  readonly face: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'curved';
  readonly at?: readonly [number, number];
  readonly arcR?: number;
  readonly arcStart?: number;
  readonly clockwise?: boolean;
  readonly axis?: 'x' | 'y' | 'z';
  readonly rot?: number;
  readonly color?: string;
  readonly materialName?: string;
}

export interface BodyRecord {
  nodeIdx: number;
  rootIdx: number;
  side?: Side;
  detachedSide?: Side;
  splitGroup?: {
    readonly posId: string;
    readonly negId: string;
    readonly normal: readonly [number, number, number];
  };
  color?: string;
  material?: BarocadMaterialDef;
  faceColors?: Record<string, string>;
  faceMaterials?: Record<string, string>;
  consumed?: boolean;
  partCount?: number;
  instanceTransformed?: boolean;
  loftMeta?: LoftShellMeta;
  shellThickness?: number;
  decalOf?: string;
  decalTargetNodeIdx?: number;
  decalScaleTicks?: DecalScaleTicksMeta;
  decalText?: DecalTextMeta;
  importAlias?: string;
  emittedRot?: readonly [number, number, number];
  emittedMirror?: 'xy' | 'xz' | 'yz';
}

export interface PlaneRecord {
  nodeIdx: number;
  plane: DocPlane;
}

export interface SketchRecord {
  planeName: 'xy' | 'xz' | 'yz';
  origin: [number, number, number];
  rot: [number, number, number];
  tilt: number;
  plane: DocPlane;
  planeRef?: number;
  profileNode: Extract<ModelNode, { kind: 'sketch' }>;
  analyticSpec?: AnalyticSectionSpec;
  isPath?: boolean;
  pathPoints3D?: [number, number, number][];
  pathSmooth?: boolean;
  pathCornerR?: number;
  splineSweepPath?: SweepCurvePath;
  splinePoints?: [number, number][];
  splineClosedExplicit?: boolean;
  splineEndpointsCoincident?: boolean;
}

export interface StudyBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly bodyLines: SourceLine[];
}

export interface TourBlock {
  readonly name: string;
  readonly lineNo: number;
  readonly bodyLines: SourceLine[];
}

export interface PendingGearPrim {
  readonly localGearId: string;
  readonly partPrefix?: string;
  readonly sketchIdx: number;
  readonly extrudeIdx: number;
  readonly teeth: number;
  readonly module: number;
  readonly height: number;
  readonly bore: number;
  readonly internal: boolean;
  readonly rim: number;
  readonly pressureAngle: number;
  readonly explicitPhase: boolean;
  localPhaseDeg: number;
}

export interface PendingRackPrim {
  readonly localRackId: string;
  readonly partPrefix?: string;
  readonly sketchIdx: number;
  readonly extrudeIdx: number;
  readonly teeth: number;
  readonly module: number;
  readonly height: number;
  readonly baseH: number;
  readonly pressureAngle: number;
  readonly explicitPhase: boolean;
  localPhaseMm: number;
}

export type SliceBody = Extract<ReturnType<typeof evaluateDoc>, { ok: true }>['bodies'][number];
export type SliceResult =
  | { readonly ok: true; readonly body: SliceBody }
  | { readonly ok: false; readonly errorMessage: string };

export interface ScopeTransformFrame {
  readonly instanceAt: [number, number, number];
  readonly instanceRot: [number, number, number];
  readonly instanceMirror?: 'xy' | 'xz' | 'yz';
}

export interface GeometryScopeSpec {
  readonly prefix?: string;
  readonly isPartScope?: boolean;
  readonly defaultColor?: string;
  readonly defaultMaterial?: BarocadMaterialDef;
  readonly instanceAt: [number, number, number];
  readonly instanceRot: [number, number, number];
  readonly instanceMirror?: 'xy' | 'xz' | 'yz';
  /** Base placement frame used by cross-part `project` on derived mirror/pattern copies so template sketch stays invariant. */
  readonly projectFrame?: ScopeTransformFrame;
  readonly anchors?: ReadonlyMap<string, BarocadAnchorSpec>;
  readonly localAnchors?: ReadonlyMap<string, BarocadAnchorSpec>;
}

export interface NodeOriginRecord {
  readonly lineNo: number;
  readonly command: string;
  readonly bodyId?: string;
}

export interface SliceEvaluatorContext {
  readonly nodes: ModelNode[];
  readonly paramEnv: Record<string, number>;
  readonly warnings: string[];
  readonly skippedBlends?: BarocadSkippedBlend[];
  readonly materialsMap: Map<string, BarocadMaterialDef>;
  readonly nodeOrigins?: ReadonlyMap<number, NodeOriginRecord>;
  setCurrentOrigin?(origin: NodeOriginRecord | undefined): void;
  pushNode(node: ModelNode): number;
  buildNodeSliceDoc(rootIndices: readonly number[], extraNode?: ModelNode): { subDoc: StudioDoc; targetIdx: number; targetKey: string };
  evaluateTargetSlice(targetNodeIdx: number, side?: Side): SliceResult;
  getTargetBrep?(targetNodeIdx: number, side?: Side): Brep | undefined;
  invalidateSliceCache?(targetNodeIdx: number): void;
  tryExtraNodeSlice(extraNode: ModelNode): SliceResult;
  pushRobustDifferenceNode(parentNodeIdx: number, toolNodeIdx: number, toolId: string): number;
  applyTransforms(
    startIdx: number,
    rot: [number, number, number],
    at: [number, number, number],
    startSide?: Side,
  ): number;
  resolveAppearance(
    kv: Record<string, string>,
    scope: { defaultColor?: string; defaultMaterial?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef };
}
