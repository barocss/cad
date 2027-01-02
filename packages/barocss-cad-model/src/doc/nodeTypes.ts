// Pure AST / feature-node schema types for barocss-cad-model documents.
import type { FillFeaturePatternRegion, CurveFeaturePatternPath, ThickenOptions } from '@barocss/cad/api';
import type {
  BendTable,
  Brep,
  CadLibraryInterface,
  CadLibraryOrigin,
  CadPartFeature,
  CadPartPathSegment,
  CamLaw,
  Curve,
  CurveBodyPatternAnchor,
  CurveBodyPatternOrientation,
  CurveBodyPatternResultMode,
  CurveBodyPatternSpacingMode,
  FrameAnchor,
  LoftInput,
  LoftSectionFrame,
  MeshRepairReport,
  MeshRepairSteps,
  PointCloudAxis,
  PointCloudColorMode,
  PointCloudColormap,
} from '@barocss/cad';
import type { FontSource, TextFontSource, TextStyle } from './fontSource';
import type { BearingHousingRef, PocketFloorBinding, RevolveAxisRef, Sig } from './refTypes';
import type { BoundConstraint3D } from './renderTypes';
import type { SketchLinearPattern, SketchOffsetCornerStyle, SketchOffsetSide, SketchOffsetSpec, SketchPatternGroup, SketchReferenceDimension, SketchRule } from './sketchTypes';
import type { CollisionOverride, PhysicalOverride } from './physicalOverride';
export type { SketchOffsetCornerStyle, SketchOffsetSide, SketchOffsetSpec };

import type { Dim } from './dim';

export type { BearingHousingRef } from './refTypes';
export type { Dim, DimExpr, DimLinear } from './dim';

export type Axis = 'x' | 'y' | 'z';
/** A loft section: a legacy height, an explicit world-mm frame, or sketch-plane native 3D placement (#5917). */
export type LoftSection = { sketch: number } & ({ z: Dim; frame?: never } | { frame: LoftSectionFrame; z?: never } | { z?: never; frame?: never });
/** A cam's motion laws (R12c.6a, D160): closed forms, the kernel's. */
export type CamLawName = CamLaw;
/**
 * What a frame follows (FRf, O121; FRf2, O125): a skeleton or a sketch of this document by index, or a placed part's
 * sketch by its stable feature id — `revision` the part's A7 revision when the person linked it (its staleness).
 */
export type FrameFollows = { skeleton: number } | { sketch: number } | { part: string; sketch: string; revision?: string };
/** The local feature a frame follows (a skeleton or sketch of this document), or null for a placed part's sketch. */
export const followsIndex = (f: FrameFollows): number | null => 'part' in f ? null : 'skeleton' in f ? f.skeleton : f.sketch;
/** A member's section (FR1, D123): the kernel's kinds with their dimensions, or a closed sketch by its node. */
export type MemberSection =
  | { kind: 'rect-tube'; width: Dim; height: Dim; wall: Dim; outerRadius: Dim; innerRadius?: Dim }
  | { kind: 'round-tube'; diameter: Dim; wall: Dim }
  | { kind: 'angle'; legX: Dim; legY: Dim; thickness: Dim; rootRadius: Dim; toeRadius: Dim }
  | { kind: 'channel'; height: Dim; width: Dim; web: Dim; flange: Dim; rootRadius: Dim; toeRadius?: Dim; flangeSlope?: Dim }
  | { kind: 'i-beam'; height: Dim; width: Dim; web: Dim; flange: Dim; rootRadius: Dim; toeRadius: Dim; flangeSlope: Dim }
  | { kind: 'tslot'; size: Dim; cells: 1 | 2; openSlots?: number; opening: Dim; lip: Dim; undercut: Dim; depth: Dim; bore: Dim }
  | { kind: 'sketch'; sketch: number }
  /** FRc (O117): a row of the document's section library (`frames.sections`) by its id — resolved before the kernel. */
  | { kind: 'library'; id: string };
/** A section given by its dimensions: what a library row holds (FRc). */
export type InlineSection = Exclude<MemberSection, { kind: 'sketch' } | { kind: 'library' }>;
/** A row of the user's section library (FRc, O117): an id, a name, the section, and where its sizes come from — a source, or flagged as an estimate. */
export interface FrameSectionRow { id: string; name?: string; section: InlineSection; source?: string; estimate?: true }
/** FRk5 cutter dimensions; offset is mm along cross(through axis, branch inward). */
export type FrameNotch = { kind: 'holesaw'; diameter: Dim; offset?: Dim } | { kind: 'v'; depth: Dim; angle: Dim };
export interface FrameCorners {
  /** Full joint clearance in mm; a per-point zero overrides this default. */
  gap?: Dim;
  default?: 'mitre' | 'butt' | 'cope' | 'none';
  /** Three or more members ending at a point (FR3b, D126): an ordered trim (`order`) or left square (`none`, the default). */
  multi?: 'order' | 'none';
  /** Members ending on another's length (T-joints, FR3b): butted on its face, coped to its envelope, or left (`none`, the default). */
  tee?: 'butt' | 'cope' | 'none';
  at?: { point: number; kind: 'mitre' | 'butt' | 'cope' | 'order' | 'none'; through?: number; trim?: 'face' | 'envelope'; order?: number[]; gap?: Dim; notch?: FrameNotch }[];
}
/** A member's end trimmed to a plane or an earlier body (FR3b, D126; the kernel's `trims`). */
export type FrameTrim = { member: number; end: 'start' | 'end' } & ({ plane: { origin: [number, number, number]; normal: [number, number, number] } } | { body: BodyRef });
/** One member of a frame set apart (FR2, D124): its own section, anchor, offset, roll or mirror. */
export interface FrameOverride { member: number; section?: MemberSection; anchor?: FrameAnchor; offset?: [Dim, Dim]; roll?: number; mirror?: boolean }
export type { FrameAnchor };
/** `part<k>`: solid k of an imported STEP file that holds several (see the import node's `solids`). */
export type Side = 'solid' | 'negative' | 'positive' | 'instance1' | 'instance2' | 'instance3' | `part${number}`;
export interface BodyRef { node: number; side: Side }
export interface FaceEndExtrudeNode {
  kind: 'face-end-extrude';
  sketch: number;
  target: { body: BodyRef; feature: string; face: string };
}

/** A stock row (CNC7b): a block's three sides, or a bar's diameter (and the longest length it comes in), with its source (the shop's own, a page …). */
export type StockRow = { id: string; kind: 'block'; size: [number, number, number]; source: string } | { id: string; kind: 'bar'; diameter: number; maxLength?: number; source: string };
/** A frame stock row (FRb, O116): a length bars come in, how many if limited, the section it is (a cut list's section text; unset: any), with its source. */
export interface FrameStockRow { id: string; length: number; count?: number; section?: string; source: string }
export interface RegionExtrudeNode {
  kind: 'region-extrude';
  sketch: number;
  sourceFeature: string;
  plane: DocPlane;
  height: Dim;
  boundary: { side: string; ends: [[number, number], [number, number]] }[];
}
export interface DocPlane { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number]; frame?: 'local' | 'world' }
/** A standalone text feature (extruded solid outline or single-line/skeleton centerline path). Font defaults to built-in MIT vector font when omitted. */
export interface TextNode {
  kind: 'text';
  text: string;
  font?: TextFontSource;
  style?: TextStyle;
  size: Dim;
  height?: Dim;
  strokeWidth?: Dim;
  tolerance?: number;
  tracking?: Dim;
  plane?: DocPlane;
}
/** Bounded +Z cap text modifier. Font defaults to built-in MIT vector font when omitted. */
export interface TextReliefNode {
  kind: 'text-relief';
  parent: BodyRef;
  faces: [string];
  text: string;
  font?: TextFontSource;
  style?: TextStyle;
  size: Dim;
  at: [Dim, Dim];
  depth: Dim;
  strokeWidth?: Dim;
  mode: 'emboss' | 'engrave';
  tolerance?: number;
  tracking?: Dim;
}
/** Bounded +Z cap profile relief from 1..64 component sketches. */
export interface ProfileReliefNode { kind: 'profile-relief'; parent: BodyRef; faces: [string]; sketches: number[]; depth: Dim; mode: 'emboss' | 'engrave'; clearance?: number }
/** Fillet weld bead on a frame member end, a gusset's seams, or an end cap's seam. */
export interface WeldBeadNode { kind: 'weld-bead'; frame: number; on: { member: number; end: 'start' | 'end' } | { gusset: number } | { cap: number }; leg: Dim; inner?: boolean }
/** One side of a band surface: a body and its kernel edge names, in pick order. */
export interface BandSide { parent: BodyRef; edges: string[] }
export const BAND_MAX_EDGES = 32;
/** One boundary chain of a freeform surface patch. */
export interface SurfacePatchSide { parent: BodyRef; edges: string[]; face?: string }
export type TrimSurfaceToolNode =
  | { kind: 'plane'; origin: [number, number, number]; normal: [number, number, number] }
  | { kind: 'body'; target: BodyRef }
  | { kind: 'curves'; curves: Curve[] };
export type BoundaryFillToolNode =
  | { kind: 'body'; target: BodyRef }
  | { kind: 'plane'; id?: string; origin: [number, number, number]; normal: [number, number, number] };
/** One rectangle on the original +Y wall's first native quarter; outward height must equal the source radius. */
export interface CylindricalWrapNode { kind: 'cylindrical-wrap'; parent: BodyRef; faces: [string]; rectangle: { u: [number, number]; v: [number, number] }; height: Dim }
/** Signed offset of one exact face on an existing solid. */
export interface OffsetPlaneRef {
  body: BodyRef;
  feature: string;
  face: string;
  normal: [number, number, number];
  localAnchor: [number, number, number];
  localSupport: number;
}
export type OffsetFaceNode = { kind: 'offset-face'; parent: BodyRef; faces: [string] } &
  ({ distance: number; target?: never } | { target: OffsetPlaneRef; distance?: never });
export type ReplaceFaceNode =
  | { kind: 'replace-face'; parent: BodyRef; faces: [string]; target: OffsetPlaneRef; sheet?: never; consume?: never }
  | { kind: 'replace-face'; parent: BodyRef; faces: [string]; sheet: BodyRef; consume?: boolean; target?: never };
export type DeleteFaceNode = {
  kind: 'delete-face';
  parent: BodyRef;
  faces: [string, ...string[]];
  generalized?: boolean;
  expandCoaxial?: boolean;
};
export interface DefeatureNode {
  kind: 'defeature';
  parent: BodyRef;
  removeHoles?: boolean | { maxDiameter?: number };
  removeFillets?: boolean | { maxRadius?: number };
  removeChamfers?: boolean | { maxWidth?: number };
  removePockets?: boolean | { maxDepth?: number };
  removeBosses?: boolean | { maxDiameter?: number };
  keepFaces?: string[];
}
export interface SplitLineNode {
  kind: 'split-line';
  parent: BodyRef;
  faces: string[];
  mode: 'intersection' | 'silhouette' | 'projection';
  planeAxis?: 'x' | 'y' | 'z';
  planeOffset?: Dim;
  pullAxis?: 'x' | 'y' | 'z';
  sketch?: number;
}
export type TransformFaceNode = Extract<ModelNode, { kind: 'transform-face' }>;

/** First-class `.bcad` history node wrapping `@barocss/cad`'s `directMoveEdges` (#113). */
export interface DirectMoveEdgeNode {
  kind: 'direct-move-edge';
  parent: BodyRef;
  edges: string[];
  mode: 'translate' | 'slide' | 'tilt' | 'fillet' | 'chamfer';
  offset?: [Dim, Dim, Dim];
  distance?: Dim;
  distance2?: Dim;
  angle?: Dim;
  radius?: Dim;
  targetFace?: string;
  along?: [Dim, Dim, Dim];
  pivot?: [Dim, Dim, Dim];
  axis?: [Dim, Dim, Dim];
  propagation?: 'none' | 'tangent-chain' | 'face-loop';
  autoReblend?: boolean;
  shape?: { kind: 'g2'; tension?: number };
}

/** Injection-molded enclosure DFM feature nodes (#1195). */
export interface MountingBossNode {
  kind: 'mounting-boss';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  outerDiameter: Dim;
  height: Dim;
  holeDiameter?: Dim;
  holeDepth?: Dim;
  draft?: number;
  ribCount?: number;
  ribThickness?: Dim;
  ribHeight?: Dim;
  ribLength?: Dim;
  ribAngle?: number;
}
export interface LipGrooveNode {
  kind: 'lip-groove';
  parent: BodyRef;
  face: string;
  lipHeight: Dim;
  lipThickness: Dim;
  clearance?: Dim;
  side?: 'outer' | 'inner';
  mode?: 'lip' | 'groove';
}
export interface SnapFitNode {
  kind: 'snap-fit';
  parent: BodyRef;
  face: string;
  position: [Dim, Dim];
  direction?: number;
  baseThickness: Dim;
  tipThickness: Dim;
  beamLength: Dim;
  width: Dim;
  hookUndercut: Dim;
  entryAngle?: number;
  retentionAngle?: number;
}
export interface VentNode {
  kind: 'vent';
  parent: BodyRef;
  face: string;
  sketch?: number;
  boundary?: 'rectangle' | 'circle';
  center?: [Dim, Dim];
  width?: Dim;
  height?: Dim;
  pattern: 'linear' | 'honeycomb' | 'radial' | 'grid';
  rimWidth?: Dim;
  sparWidth: Dim;
  slotWidth: Dim;
  depth?: Dim;
  angle?: number;
  spokeCount?: number;
}
export interface WebNode {
  kind: 'web';
  parent: BodyRef;
  face: string;
  pattern: 'grid' | 'cross' | 'diagonal' | 'radial';
  rows?: number;
  columns?: number;
  spokeCount?: number;
  ribThickness: Dim;
  height: Dim;
  draft?: number;
  margin?: Dim;
  angle?: number;
}
export interface PlasticRestNode {
  kind: 'plastic-rest';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  shape?: 'rectangle' | 'stadium' | 'circle';
  mode?: 'raised' | 'recessed' | 'stepped';
  width: Dim;
  length?: Dim;
  height: Dim;
  cornerRadius?: Dim;
  angle?: number;
  draft?: number;
  rimWidth?: Dim;
  recessDepth?: Dim;
}
export interface LivingHingeNode {
  kind: 'living-hinge';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  pattern?: 'staggered' | 'straight' | 'lattice';
  hingeLength: Dim;
  hingeWidth: Dim;
  slitWidth: Dim;
  slitPitch: Dim;
  bridgeWidth: Dim;
  depth?: Dim;
  angle?: number;
}
export interface SnapGrooveNode {
  kind: 'snap-groove';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  style?: 'pocket' | 'window' | 'loop';
  width: Dim;
  height: Dim;
  depth?: Dim;
  wallThickness?: Dim;
  leadIn?: Dim;
  angle?: number;
}
export interface KeyholeSlotNode {
  kind: 'keyhole-slot';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  style?: 'through' | 'stepped';
  headDiameter: Dim;
  neckWidth: Dim;
  slotLength: Dim;
  depth?: Dim;
  ledgeThickness?: Dim;
  angle?: number;
}
export interface CaptiveNutSlotNode {
  kind: 'captive-nut-slot';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  entry?: 'top' | 'side';
  acrossFlats: Dim;
  nutDepth: Dim;
  boltDiameter?: Dim;
  seatDepth?: Dim;
  slotLength?: Dim;
  depth?: Dim;
  angle?: number;
}
export interface PanelCutoutNode {
  kind: 'panel-cutout';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  style?: 'double-d' | 'd-flat' | 'keyed';
  diameter: Dim;
  flatSpan?: Dim;
  keyWidth?: Dim;
  keyDepth?: Dim;
  mountHoleDiameter?: Dim;
  mountHoleSpacing?: Dim;
  depth?: Dim;
  angle?: number;
}
export interface CableGrommetNode {
  kind: 'cable-grommet';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  style?: 'round' | 'slot' | 'twin';
  boreDiameter: Dim;
  span?: Dim;
  flangeDiameter?: Dim;
  flangeDepth?: Dim;
  collarHeight?: Dim;
  collarWall?: Dim;
  depth?: Dim;
  angle?: number;
}
export interface FrameBasePlateNode {
  kind: 'frame-base-plate';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  width: Dim;
  length: Dim;
  thickness: Dim;
  cornerRadius?: Dim;
  boltPattern?: '4-bolt' | '2-bolt' | 'none';
  boltHoleDiameter?: Dim;
  boltMargin?: Dim;
  angle?: number;
  join?: boolean;
}
export interface FrameLugNode {
  kind: 'frame-lug';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  style?: 'single' | 'clevis';
  width: Dim;
  height: Dim;
  thickness: Dim;
  holeDiameter: Dim;
  clevisGap?: Dim;
  angle?: number;
  join?: boolean;
}
export interface FrameClampNode {
  kind: 'frame-clamp';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  style?: 'u-strap' | 'p-clip';
  tubeDiameter: Dim;
  bandWidth: Dim;
  thickness: Dim;
  earLength: Dim;
  boltHoleDiameter?: Dim;
  standoff?: Dim;
  angle?: number;
  join?: boolean;
}

export interface FrameSpliceNode {
  kind: 'frame-splice';
  parent: BodyRef;
  face: string;
  center: [Dim, Dim];
  length: Dim;
  width: Dim;
  thickness: Dim;
  chamfer?: Dim;
  boltDiameter: Dim;
  boltsPerSide?: number;
  boltRows?: 1 | 2;
  seamSpan?: Dim;
  boltPitch?: Dim;
  rowGauge?: Dim;
  angle?: number;
  join?: boolean;
}

export interface PipeFlangeNode {
  kind: 'pipe-flange';
  style?: 'slip-on' | 'weld-neck' | 'blind';
  outerDiameter: Dim;
  flangeThickness: Dim;
  boreDiameter?: Dim;
  boltCircleDiameter: Dim;
  boltCount?: number;
  boltHoleDiameter: Dim;
  raisedFaceDiameter?: Dim;
  raisedFaceHeight?: Dim;
  hubDiameter?: Dim;
  hubHeight?: Dim;
  neckDiameter?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface LobedKnobNode {
  kind: 'lobed-knob';
  outerDiameter: Dim;
  gripHeight: Dim;
  lobeCount?: number;
  scallopRadius?: Dim;
  scallopDepth?: Dim;
  hubDiameter?: Dim;
  hubHeight?: Dim;
  boreDiameter?: Dim;
  boreDepth?: Dim;
  pocketSide?: 'top' | 'bottom' | 'none';
  hexAcrossFlats?: Dim;
  hexDepth?: Dim;
  topChamfer?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface RatchetWheelNode {
  kind: 'ratchet-wheel';
  outerDiameter: Dim;
  toothCount?: number;
  toothDepth: Dim;
  thickness: Dim;
  tipLand?: Dim;
  rakeAngle?: number;
  hand?: 'ccw' | 'cw';
  hubDiameter?: Dim;
  hubHeight?: Dim;
  boreDiameter?: Dim;
  keywayWidth?: Dim;
  keywayDepth?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface GenevaWheelNode {
  kind: 'geneva-wheel';
  slotCount: number;
  centerDistance: Dim;
  pinDiameter: Dim;
  slotClearance?: Dim;
  thickness: Dim;
  lockingRadius?: Dim;
  hubDiameter?: Dim;
  hubHeight?: Dim;
  boreDiameter?: Dim;
  keywayWidth?: Dim;
  keywayDepth?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface HandwheelNode {
  kind: 'handwheel';
  outerDiameter: Dim;
  rimDiameter?: Dim;
  spokeCount?: number;
  spokeWidth?: Dim;
  spokeThickness?: Dim;
  hubDiameter?: Dim;
  hubHeight?: Dim;
  boreDiameter?: Dim;
  keywayWidth?: Dim;
  keywayDepth?: Dim;
  handleHeight?: Dim;
  handleDiameter?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface EyeBoltNode {
  kind: 'eye-bolt';
  style?: 'bolt' | 'nut';
  eyeInnerDiameter: Dim;
  ringDiameter: Dim;
  shoulderDiameter: Dim;
  shoulderHeight: Dim;
  shankDiameter?: Dim;
  shankLength?: Dim;
  boreDiameter?: Dim;
  boreDepth?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface ShaftCollarNode {
  kind: 'shaft-collar';
  style?: 'set-screw' | 'split-clamp';
  boreDiameter: Dim;
  outerDiameter: Dim;
  width: Dim;
  chamfer?: Dim;
  screwDiameter?: Dim;
  screwCount?: number;
  slitWidth?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface BellcrankNode {
  kind: 'bellcrank';
  armAngle?: number;
  arm1Length: Dim;
  arm2Length: Dim;
  thickness: Dim;
  pivotOuterDiameter?: Dim;
  pivotBoreDiameter?: Dim;
  endOuterDiameter?: Dim;
  endBoreDiameter?: Dim;
  hubHeight?: Dim;
  slotLength?: Dim;
  slotWidth?: Dim;
  keywayWidth?: Dim;
  keywayDepth?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface TSlotNutNode {
  kind: 't-slot-nut';
  style?: 'din-508' | 'extrusion';
  flangeWidth: Dim;
  flangeThickness: Dim;
  neckWidth: Dim;
  neckHeight: Dim;
  length: Dim;
  boreDiameter?: Dim;
  boreDepth?: Dim;
  neckBevel?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface ClevisForkNode {
  kind: 'clevis-fork';
  forkLength: Dim;
  forkWidth: Dim;
  forkHeight: Dim;
  slotWidth: Dim;
  slotDepth: Dim;
  pinBoreDiameter?: Dim;
  shankDiameter?: Dim;
  shankLength?: Dim;
  rodBoreDiameter?: Dim;
  rodBoreDepth?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface TurnbuckleNode {
  kind: 'turnbuckle';
  style?: 'open-body' | 'hex-body';
  bodyLength: Dim;
  bodyWidth: Dim;
  bodyHeight?: Dim;
  windowLength?: Dim;
  windowWidth?: Dim;
  bossDiameter?: Dim;
  bossLength?: Dim;
  boreDiameter?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface JawCouplingNode {
  kind: 'jaw-coupling';
  outerDiameter: Dim;
  hubLength: Dim;
  jawHeight: Dim;
  jawCount?: number;
  jawInnerDiameter?: Dim;
  jawFillRatio?: number;
  boreDiameter?: Dim;
  keywayWidth?: Dim;
  keywayDepth?: Dim;
  setScrewDiameter?: Dim;
  center?: [number, number];
  from?: number;
  rotation?: number;
  made?: Made;
}

export interface PillowBlockNode {
  kind: 'pillow-block';
  boreDiameter: Dim;
  housingOuterDiameter: Dim;
  centerHeight: Dim;
  housingWidth: Dim;
  baseLength: Dim;
  baseWidth: Dim;
  baseThickness: Dim;
  boltSpacing?: Dim;
  boltHoleDiameter?: Dim;
  boltSlotLength?: Dim;
  greaseBossHeight?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface FrameCornerBracketNode {
  kind: 'frame-corner-bracket';
  gussetStyle?: 'twin-side' | 'center' | 'none';
  legLength: Dim;
  legHeight: Dim;
  width: Dim;
  wallThickness: Dim;
  gussetThickness?: Dim;
  boltDiameter?: Dim;
  slotLength?: Dim;
  holesPerLeg?: 1 | 2;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface WingNutNode {
  kind: 'wing-nut';
  boreDiameter?: Dim;
  boreDepth?: Dim;
  hubDiameter: Dim;
  hubHeight: Dim;
  flangeDiameter?: Dim;
  flangeHeight?: Dim;
  wingSpan: Dim;
  wingHeight: Dim;
  wingThickness: Dim;
  wingTipRadius?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface RodEndNode {
  kind: 'rod-end';
  shankStyle?: 'male' | 'female';
  boreDiameter: Dim;
  ballWidth: Dim;
  headDiameter: Dim;
  headThickness: Dim;
  centerToEnd: Dim;
  shankDiameter: Dim;
  shankBoreDiameter?: Dim;
  shankBoreDepth?: Dim;
  wrenchFlat?: Dim;
  center?: [Dim, Dim];
  from?: Dim;
  rotation?: number;
}
export interface CellGridNode {
  kind: 'cell-grid';
  parent: BodyRef;
  face: string;
  mode: 'raised' | 'cut';
  cellShape: 'diamond' | 'hex' | 'square' | 'circle' | 'sketch';
  cellSketch?: number;
  pitch?: Dim;
  pitchX?: Dim;
  pitchY?: Dim;
  cellSize?: Dim;
  wallWidth?: Dim;
  ribWidth?: Dim;
  web?: Dim;
  stagger?: number;
  cellAngle?: number;
  flip?: boolean;
  cellOrigin?: [Dim, Dim];
  clip?: 'whole' | 'free';
  minClippedAreaRatio?: number;
  depth?: Dim;
  through?: boolean;
  draft?: number;
  margin?: Dim;
  angle?: number;
  sketch?: number;
  boundary?: 'rectangle' | 'circle';
  center?: [Dim, Dim];
  width?: Dim;
  height?: Dim;
  maxCells?: number;
}

import type { EquationCurveCloseMode, EquationCurveRangeUnit, RigidSketchBlock } from '@barocss/cad';
export type { EquationCurveCloseMode, EquationCurveRangeUnit, RigidSketchBlock };

/** Persisted rigid sketch block binding a subset of circles inside a sketch outline (#1533). */
export interface RigidSketchBlockRecord {
  readonly block: RigidSketchBlock;
  readonly circleIndices: readonly number[];
  readonly circleIds: readonly string[];
}

/** A sheet's K (R12.4, D120): one K-factor, or a bend table (the shop's, loaded from a file) giving each bend's. */
export type SheetK = { kFactor: number; bendTable?: undefined } | { bendTable: BendTable; kFactor?: undefined };
export type LoopSegment =
  | { kind: 'line'; start: [Dim, Dim]; end?: [Dim, Dim] }
  | { kind: 'arc'; start: [Dim, Dim]; end?: [Dim, Dim]; center: [Dim, Dim]; direction: 'ccw' | 'cw' }
  | { kind: 'nurbs'; start: [Dim, Dim]; degree: number; knots: number[]; controlPoints: [Dim, Dim][]; weights?: number[] };
/**
 * The closed outline a polygon / loop profile was drawn from, with its constraints and driving dimensions
 * (see sketch/rules.ts): lengths and radii by segment, tangent joints, arc pairs, kept H/V edges, rules.
 */
export interface SketchOutline {
  points: [number, number][]; bulges?: number[];
  /** Optional per-segment exact cubic Bézier handles (parallel to `points`/`bulges`). */
  beziers?: ({ cp1: [number, number]; cp2: [number, number] } | null)[];
  lengths?: Record<number, number>; radii?: Record<number, number>; tangents?: number[];
  equalRadii?: [number, number][]; concentric?: [number, number][]; hv?: { h: number[]; v: number[] }; rules?: SketchRule[];
  /** Optional parameter/formula expressions keyed by outline dimension key (e.g. "len0", "rad1", "dist0_1", "ang0_1", "cdia0"). */
  expressions?: Record<string, string>;
  /** Read-only persistent reference dimensions bound by stable side IDs (never emit solver equations). */
  references?: SketchReferenceDimension[];
  /** Circles dimensioned from the outline (they are also the profile's holes or regions). */
  circles?: { c: [number, number]; r: number }[];
  /** Persisted rigid sketch blocks moving grouped holes as one proper SE(2) rigid unit (#1533). */
  rigidBlocks?: RigidSketchBlockRecord[];
  /** 1D linear circle patterns derived from attached seed circles (#223). */
  patterns?: SketchLinearPattern[];
  /** Monotonic pattern ID counter so deleted pattern IDs are never reused. */
  patternSeq?: number;
  /** A spline outline's fit points and handle directions (degrees; null = automatic), kept while the points still are what it makes. */
  spline?: { fit: [number, number][]; closed: boolean; handles?: (number | null)[] };
  /** An ellipse outline's definition (centre, semi-axes in mm, the first axis's angle in degrees), kept while the points still are what it makes. */
  ellipse?: { center: [number, number]; rx: number; ry: number; angle: number };
}
export interface PrintFaceRef { readonly face: string; readonly normal: readonly [number, number, number] }
export interface BodyLook { name?: string; group?: string; color?: string; hidden?: boolean; ghost?: boolean; opacity?: number; material?: string; faces?: Record<string, string>; faceSigs?: Record<string, Sig>; facesWas?: Record<string, string>; printFace?: PrintFaceRef; /** COTS physical property override (mass, CoM, inertia tensor, provenance, #3877). */ physicalOverride?: PhysicalOverride; /** Visual-separated collision proxy override (#3877). */ collisionOverride?: CollisionOverride }
export type InstanceLook = Pick<BodyLook, 'color' | 'faces' | 'material' | 'hidden' | 'ghost' | 'opacity' | 'physicalOverride' | 'collisionOverride'>;
export interface Made { command: string; values: Record<string, number | string>; nodes?: number }
/** One explicit same-document planar face outline and its inward offset. */
export interface PlanarFaceOutlineInsetAssociation {
  kind: 'planar-face-outline-inset'; version: 1; source: BodyRef; sourceFeature: string; face: string; insetMM: number;
}
export interface SketchBand { version: 1; id: string; sources: string[]; offset?: Dim; width?: Dim }
/** Driving lengths and axis locks for a secondary material loop, in its native side order. */
export interface RegionLengths { sides: string[]; points: [number, number][]; lengths: Record<number, number>; hv: { h: number[]; v: number[] } }
export interface HoleOutline { sides: string[]; outline: Pick<SketchOutline, 'points' | 'bulges' | 'beziers' | 'lengths' | 'radii' | 'tangents' | 'hv'> }
export interface SketchTextItem {
  text: string;
  font: FontSource;
  size: Dim;
  at: [Dim, Dim];
  angle?: number;
  tracking?: Dim;
  tolerance: number;
  construction?: true;
  id?: string;
}
export type DerivedSketchLinkTransformMode = 'occurrence' | 'target-plane' | 'explicit';

export type DerivedSketchLinkStatus =
  | 'up-to-date'
  | 'out-of-date'
  | 'missing-source'
  | 'broken-published'
  | 'broken-target'
  | 'cycle';

/** Associative cross-component published-sketch link persisted on a derived `SketchNode` (#3894). */
export interface DerivedSketchLinkMeta {
  readonly version: 1;
  /** Source component ID (assembly instance ID or external linked component ID). */
  readonly sourceComponentId: string;
  /** Stable published element ID (`PublishedElement.id`) inside the source component. */
  readonly publishedId: string;
  /** Last resolved sketch feature ID inside the source component. */
  readonly sourceFeatureId?: string;
  /** Deterministic fingerprint of the source sketch geometry, parameters, and transform at last sync. */
  readonly sourceFingerprint: string;
  /** Coordinate mapping mode used to project/align the source sketch into this component. */
  readonly transformMode: DerivedSketchLinkTransformMode;
  /** Live construction plane node index inside the target document when aligned to a local planeRef. */
  readonly targetPlaneRef?: number;
  /** Target alignment plane when `transformMode === 'target-plane'`. */
  readonly targetPlane?: DocPlane;
  /** Whether source 3D sketch geometry is orthogonally projected onto `targetPlane`. */
  readonly projectOntoTargetPlane?: boolean;
  /** Optional 2D translation offset `[du, dv]` (mm) on `targetPlane`. */
  readonly planeOffset2D?: readonly [number, number];
  /** Optional in-plane rotation (degrees) on `targetPlane`. */
  readonly planeAngleDeg?: number;
  /** Optional explicit affine transform when `transformMode === 'explicit'`. */
  readonly transform?: {
    readonly mirror?: 'xy' | 'xz' | 'yz';
    readonly scale?: number;
    readonly rotateDeg?: readonly [number, number, number];
    readonly translate?: readonly [number, number, number];
  };
  /** Persisted source occurrence pose for external linked sources not present in the assembly instance tree (#4089). */
  readonly sourceOccurrence?: {
    readonly position: readonly [number, number, number];
    readonly rotation: readonly [number, number, number];
  };
  /** Optional parameter overrides applied when evaluating the source component. */
  readonly sourceParameterOverrides?: Readonly<Record<string, number>>;
  /** Stable 1:1 mapping from source sketch entity IDs -> derived sketch entity/side tags. */
  readonly entityIdMap: Readonly<Record<string, string>>;
  /** Read-only reference geometry while linked; cleared by `breakDerivedSketchLink`. */
  readonly readOnly: true;
  /** Optional display label for the derived sketch feature. */
  readonly label?: string;
  /** Last-known link health status. */
  readonly status?: DerivedSketchLinkStatus;
}

/** Target binding inside a `SketchNode` driven by an associative 3D-to-2D projection reference. */
export type SketchProjectedTarget =
  | { readonly kind: 'circle' }
  | { readonly kind: 'rectangle' }
  | { readonly kind: 'segment'; readonly loop: 'outer' | 'region' | 'hole' | 'open'; readonly loopIndex?: number; readonly segmentIndex: number }
  | { readonly kind: 'loop'; readonly loop: 'outer' | 'region' | 'hole'; readonly loopIndex?: number };

/** Persistent associative 3D-to-2D sketch projection/intersection link (#1195). */
export interface SketchProjectedRef {
  /** Stable ID for this projected link (matches sketch shape/segment provenance). */
  readonly id: string;
  /** Projection mode: orthogonal edge/circle projection or plane-face intersection. */
  readonly mode: 'project' | 'intersect';
  /** Upstream source body reference (feature node index + optional split/output tag). */
  readonly sourceBody: BodyRef;
  /** Persistent topology name of the referenced 3D edge or face (e.g. `n1.top|n1.side0` or `n1.side2`). */
  readonly entityName: string;
  /** Entity kind on the upstream body. */
  readonly entityKind: 'edge' | 'face';
  /** Target binding in the sketch node: which outer/region/hole/open segment or circle this projection drives. */
  readonly target: SketchProjectedTarget;
  /** Optional last-known resolved 2D signature / status. */
  readonly broken?: boolean;
}

type OnPlane = { pocketFloor?: PocketFloorBinding; association?: PlanarFaceOutlineInsetAssociation; derivedLink?: DerivedSketchLinkMeta; projectedRefs?: readonly SketchProjectedRef[]; plane?: DocPlane; planeRef?: number; regions?: LoopSegment[][]; regionLengths?: RegionLengths[]; holes?: LoopSegment[][]; holeOutlines?: HoleOutline[]; outline?: SketchOutline; offsets?: SketchOffsetSpec[]; offsetSeq?: number; patterns?: readonly SketchPatternGroup[]; references?: SketchReferenceDimension[]; on?: BodyRef; construction?: unknown[]; texts?: SketchTextItem[]; sideTags?: { outer: string[]; regions?: string[][]; holes?: string[][] } };
export interface ThinExtrudeCurveInput {
  degree: number;
  knots: number[];
  controlPoints: [Dim, Dim, Dim][];
  weights: number[];
}

export type ThinExtrudeToObjectNode =
  | { kind: 'body'; target: BodyRef; faces?: string[]; expected?: number }
  | { kind: 'plane'; planeRef: number }
  | { kind: 'plane-data'; plane: DocPlane };

export type SketchNode =
  | ({ kind: 'sketch'; profile: 'rectangle'; min: [Dim, Dim]; max: [Dim, Dim] } & OnPlane)
  | ({ kind: 'sketch'; profile: 'circle'; center: [Dim, Dim]; radius: Dim } & OnPlane)
  | ({ kind: 'sketch'; profile: 'polygon'; points: [Dim, Dim][]; closed?: false } & OnPlane)
  | ({ kind: 'sketch'; profile: 'loop'; segments: LoopSegment[]; end?: [Dim, Dim]; closed?: false; slot?: { a: [number, number]; b: [number, number]; r: number; expressions?: { length?: string; width?: string } } } & OnPlane)
  | ({ kind: 'sketch'; profile: 'curve'; curves: ThinExtrudeCurveInput[]; closed?: boolean } & OnPlane)
  | ({
      kind: 'sketch';
      profile: 'equation-curve';
      mode: 'parametric' | 'explicit';
      xExpr?: string;
      yExpr: string;
      tMin?: Dim;
      tMax?: Dim;
      xMin?: Dim;
      xMax?: Dim;
      rangeUnit?: EquationCurveRangeUnit;
      samples?: number;
      close?: EquationCurveCloseMode;
    } & OnPlane)
  | ({ kind: 'sketch'; profile: 'band'; band: SketchBand } & OnPlane)
  | ({ kind: 'sketch'; profile: 'text'; texts: SketchTextItem[] } & OnPlane);

/** Numeric authored geometry for the one-line named driving-length contract. */
type NumericSketchValue<T> = T extends Dim ? number : T extends readonly unknown[] ? { [K in keyof T]: NumericSketchValue<T[K]> } : T extends object ? { [K in keyof T]: NumericSketchValue<T[K]> } : T;
export type NumericDrivenSketchSeed = {
  profile: 'loop'; segments: NumericSketchValue<LoopSegment>[];
  outline: Omit<SketchOutline, 'spline' | 'ellipse'>;
  sideTags: NonNullable<Extract<SketchNode, { profile: 'loop' }>['sideTags']>;
  holes?: NumericSketchValue<LoopSegment>[][]; regions?: NumericSketchValue<LoopSegment>[][];
  regionLengths?: RegionLengths[];
  holeOutlines?: HoleOutline[];
  construction?: unknown[];
};
export type DrivenSketchNode = {
  kind: 'driven-sketch'; version: 1; seed: NumericDrivenSketchSeed;
  bindings: [{ kind: 'line-length'; entity: string; value: { parameter: string } }];
  plane?: DocPlane; on?: BodyRef;
} & NodeExtras;

export interface RoundedRectangleInsetNode {
  kind: 'rounded-rectangle-inset';
  version: 1;
  sourceSketch: number;
  sourceFeature: string;
  insetMM: number;
  sideMap: Record<string, string>;
}

export type AlignOrientation = 'flush' | 'coplanar';

export interface AlignFace {
  feature: string;
  face: string;
  axis: Axis;
  sign: 1 | -1;
}

export type PlaneAlongPathSource =
  | { kind: 'curve'; curve: SweepCurvePath }
  | { kind: 'direct'; objectId: string }
  | { kind: 'sketch'; sketch: number; segment?: number }
  | { kind: 'skeleton'; skeleton: number; segment?: number }
  | { kind: 'edge'; parent: BodyRef; edge: string };

/** Construction plane perpendicular to a 2D/3D path curve via Rotation-Minimizing Frame (RMF). */
export interface PlaneAlongPathNode {
  kind: 'plane-along-path';
  name?: string;
  source: PlaneAlongPathSource;
  /** Normalized arc-length ratio in [0, 1] (mutually exclusive with distanceMm). */
  t?: number;
  /** Exact arc-length distance in mm (mutually exclusive with t). */
  distanceMm?: Dim;
  /** Measure t or distanceMm from path end instead of start. */
  fromEnd?: boolean;
  /** Flip plane normal (-T(s)) and local X (-X_rmf(s)), preserving right-handedness. */
  flip?: boolean;
}

export interface CurvedFaceSource {
  parent: BodyRef;
  faces: string[];
}

export type PlanarFaceOrPlaneSource =
  | { kind: 'face'; parent: BodyRef; faces: string[] }
  | { kind: 'plane'; plane: DocPlane }
  | { kind: 'plane-ref'; planeRef: number };

export type PlaneAxisSource =
  | { kind: 'datum'; axis: Axis }
  | { kind: 'edge'; parent: BodyRef; edge: string }
  | { kind: 'sketch'; sketch: number; segment: number }
  | { kind: 'skeleton'; skeleton: number; segment: number }
  | { kind: 'line'; origin: [Dim, Dim, Dim]; direction: [Dim, Dim, Dim] };

export type PlanePointSource =
  | { kind: 'point'; point: [Dim, Dim, Dim] }
  | { kind: 'vertex'; parent: BodyRef; vertex: string }
  | { kind: 'edge-end'; parent: BodyRef; edge: string; end?: 'start' | 'end' | 'mid' }
  | { kind: 'sketch-point'; sketch: number; point: number }
  | { kind: 'skeleton-point'; skeleton: number; point: number };

/** Construction plane tangent to a cylindrical, conical, or spherical B-rep face. */
export interface TangentPlaneNode {
  kind: 'tangent-plane';
  name?: string;
  source: CurvedFaceSource;
  angleDeg?: Dim;
  elevationDeg?: Dim;
  referencePoint?: PlanePointSource;
  parallelPlane?: PlanarFaceOrPlaneSource;
  flip?: boolean;
}

/** Construction plane rotated by `angleDeg` around a linear edge, datum axis, or sketch/skeleton segment. */
export interface PlaneAtAngleNode {
  kind: 'plane-at-angle';
  name?: string;
  axis: PlaneAxisSource;
  angleDeg: Dim;
  referencePlane?: PlanarFaceOrPlaneSource;
  flip?: boolean;
}

/** Construction plane passing through three non-collinear vertices, endpoints, or 3D points. */
export interface ThreePointPlaneNode {
  kind: 'three-point-plane';
  name?: string;
  points: [PlanePointSource, PlanePointSource, PlanePointSource];
  flip?: boolean;
}

/** Bisecting construction plane halfway between two parallel or non-parallel planar faces or planes. */
export interface MidplaneNode {
  kind: 'midplane';
  name?: string;
  a: PlanarFaceOrPlaneSource;
  b: PlanarFaceOrPlaneSource;
  alternate?: boolean;
  flip?: boolean;
}

/** Construction plane parallel to a planar face or plane at a signed normal offset distance. */
export interface OffsetPlaneNode {
  kind: 'offset-plane';
  name?: string;
  source: PlanarFaceOrPlaneSource;
  offset: Dim;
  flip?: boolean;
}

export type ConstructionPlaneNode =
  | PlaneAlongPathNode
  | TangentPlaneNode
  | PlaneAtAngleNode
  | ThreePointPlaneNode
  | MidplaneNode
  | OffsetPlaneNode;

export interface AlignNode {
  kind: 'align';
  version: 1;
  parent: BodyRef;
  source: AlignFace;
  target: (AlignFace & { body: BodyRef }) | { plane: number };
  gap: number;
  lineUp: 'touch' | 'centre';
  orientation?: AlignOrientation;
  spinDeg?: number;
}

export interface PlaceOnFaceNode {
  kind: 'place-on-face';
  version: 1;
  parent: BodyRef;
  sourceOrigin: [number, number, number];
  sourceNormal: [number, number, number];
  sourceTangent?: [number, number, number];
  targetPoint: [number, number, number];
  targetNormal: [number, number, number];
  targetTangent?: [number, number, number];
  gap: number;
  spinDeg: number;
  flip?: boolean;
  clampToFace?: boolean;
  targetFaceName?: string;
}

export interface MeshRepairRecord { steps: MeshRepairSteps; result: { positions: string; indices: string; fill: string }; report: MeshRepairReport }
/** A gear meshing with an earlier one (node `gear`). */
export interface GearMesh { gear: number; direction?: number; centerDistance?: Dim; phase?: number }
/** A bevel gear meshing with another (R12b.3): the gear, the direction about its axis (degrees), the phase. */
export interface BevelMesh { gear: number; direction?: number; phase?: number }
/** A rack meshing with an earlier spur gear (node `gear`); `phase` in mm along the rack. */
export interface RackMesh { gear: number; direction?: number; centerDistance?: Dim; phase?: number }
/** FRk4: authored segment indices stay stable when two straight runs form one tangent bend. */
export type ModelFrameSegment = [number, number] | { from: number; to: number; through: number } | { from: number; to: number; center: [Dim, Dim, Dim] };
export interface ModelFrameBend { point: number; radius: Dim }
export const frameSegmentEnds = (segment: ModelFrameSegment): [number, number] => Array.isArray(segment) ? segment : [segment.from, segment.to];

export type PointCloudFileFormat = 'ply' | 'xyz' | 'pts' | 'e57';
export type PointCloudDisplayColorMode = PointCloudColorMode;
export type PointCloudDisplayColormap = PointCloudColormap;
export type PointCloudDisplayAxis = PointCloudAxis;

export interface PointCloudBlobRefs {
  positions: string;
  colors?: string;
  normals?: string;
  intensity?: string;
  scalars?: Record<string, string>;
}

export interface PointCloudDisplaySettings {
  colorMode?: PointCloudDisplayColorMode;
  colorProperty?: string;
  elevationAxis?: PointCloudDisplayAxis;
  colormap?: PointCloudDisplayColormap;
  uniformColor?: string;
  pointSize?: number;
  subsample?: number;
  maxDisplayPoints?: number;
  filterProperty?: string;
  filterMin?: number;
  filterMax?: number;
}

export interface PointCloudNode {
  kind: 'point-cloud';
  name: string;
  format: PointCloudFileFormat;
  unit: string;
  pointCount: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  hasRgb?: boolean;
  hasNormals?: boolean;
  hasIntensity?: boolean;
  scalarRanges?: Record<string, [number, number]>;
  blob?: PointCloudBlobRefs;
  /** Inline array fallbacks for small synthetic/test documents stored without binary blobs. */
  positions?: number[];
  colors?: number[];
  normals?: number[];
  intensity?: number[];
  scalars?: Record<string, number[]>;
  display?: PointCloudDisplaySettings;
}

export type SkeletonCurveTangentSymmetry = 'independent' | 'angle' | 'mirror';

/** Optional 3D curve metadata for one segment of a `skeleton` node (100% backward compatible when omitted). */
export type SkeletonSegmentCurve =
  | { readonly kind: 'line' }
  | {
      readonly kind: 'arc';
      /** Exact 3D point on the circular arc strictly between start and end (3-point 3D circular arc). */
      readonly mid?: [number, number, number];
      /** Optional explicit plane normal, center, radius (mm), and signed sweep (radians). */
      readonly normal?: [number, number, number];
      readonly center?: [number, number, number];
      readonly radius?: number;
      readonly sweep?: number;
    }
  | {
      readonly kind: 'cubic-bezier';
      /** First 3D cubic Bézier control point in mm. */
      readonly c1: [number, number, number];
      /** Second 3D cubic Bézier control point in mm. */
      readonly c2: [number, number, number];
      readonly tangentSymmetry?: SkeletonCurveTangentSymmetry;
    };

/** Direction of a bend step in the current sweep frame (`x` / `-x` / `y` / `-y`). */
export type SweepBendToward = 'x' | '-x' | 'y' | '-y';

/** Optional pipe/duct fitting metadata attached to a sweep chain step (#3678). */
export type SweepStepFitting = 'elbow' | 'tee' | 'flange' | 'none';

/**
 * Optional pipe/duct specification binding for a sweep chain or bend step (#3678).
 * Matches `STANDARD_PIPE_SPECS` keys (e.g. `specId: 'DN50-SCH40'` or `{ dn: 50, schedule: 'SCH40' }`).
 */
export interface SweepPipeSpecRef {
  readonly specId?: string;
  readonly dn?: number;
  readonly schedule?: string;
}

/** Optional tee/wye branch metadata recorded on a split straight sweep step (#3678). */
export interface SweepBranchMeta {
  readonly branchId?: string;
  /** Split position along the parent straight step prior to splitting (0..1). */
  readonly atRatio: number;
  readonly toward: SweepBendToward;
  readonly angleDeg?: number;
  readonly fitting?: 'tee' | 'wye';
  readonly spec?: SweepPipeSpecRef;
  /** Optional child `sweep` node index spawned at this branch tee. */
  readonly childSweepNode?: number;
  readonly stubLength?: Dim;
}

/** Straight run step in a `sweep.path` chain. */
export interface SweepStraightStep {
  readonly kind: 'straight';
  readonly length: Dim;
  readonly fitting?: SweepStepFitting;
  readonly spec?: SweepPipeSpecRef;
  readonly branch?: SweepBranchMeta;
}

/** Bend/elbow step in a `sweep.path` chain. */
export interface SweepBendStep {
  readonly kind: 'bend';
  readonly radius: Dim;
  readonly angle: number;
  readonly toward: SweepBendToward;
  readonly fitting?: SweepStepFitting;
  readonly spec?: SweepPipeSpecRef;
  /** True when the user explicitly overrode `radius` relative to the bound pipe spec default. */
  readonly radiusOverride?: boolean;
}

/** Single step in a `sweep.path` chain (`straight` or `bend`). */
export type SweepPathStep = SweepStraightStep | SweepBendStep;

/** Optional back-link on a child branch `sweep` node created via `splitStep` (#3678). */
export interface SweepParentBranchRef {
  readonly sweepNode: number;
  readonly stepIndex: number;
  readonly branchId?: string;
}

export type ModelNode = ModelNodeBase & NodeExtras;
export interface SweepCurvePath { degree: number; knots: number[]; controlPoints: [number, number, number][]; weights: number[] }
export type { CurveBodyPatternSpacingMode, CurveBodyPatternOrientation, CurveBodyPatternResultMode, CurveBodyPatternAnchor };
export type CurveBodyPatternPath =
  | { objectId: string }
  | { sketch: number }
  | { skeleton: number }
  | { body: BodyRef; edges: string[]; face?: string }
  | SweepCurvePath;
export interface CircularFeaturePatternNode {
  kind: 'circular-feature-pattern';
  parent: BodyRef;
  source?: BodyRef;
  axis: Axis;
  axisVector?: [number, number, number];
  pivot?: [Dim, Dim, Dim];
  count: number;
  span?: Dim;
  full?: boolean;
}

export interface CurveBodyPatternNode {
  kind: 'curve-body-pattern';
  parent: BodyRef;
  path: CurveBodyPatternPath;
  spacingMode: CurveBodyPatternSpacingMode;
  count?: number;
  spacing?: Dim;
  ratios?: number[];
  startOffset?: Dim;
  endOffset?: Dim;
  orientation: CurveBodyPatternOrientation;
  bankDeg?: number;
  anchor?: CurveBodyPatternAnchor;
  result?: CurveBodyPatternResultMode;
}
/** Associative 3D curve(s) projected from a 2D sketch or explicit NURBS curve(s) onto one or more faces of a target body. */
export interface ProjectCurveNode {
  kind: 'project-curve';
  parent: BodyRef;
  faces: string[];
  sketch?: number;
  curves?: SweepCurvePath[];
  mode: 'along-direction' | 'closest-point';
  direction?: [number, number, number];
  trimToFace?: boolean;
  name?: string;
}
/** Conformal surface emboss, deboss, or split-face modifier onto curved analytic/NURBS/SubD faces. */
export interface SurfaceEmbossTextSpec {
  text: string;
  font: FontSource;
  size: Dim;
  at?: [Dim, Dim];
  tracking?: Dim;
  tolerance: number;
  plane?: DocPlane;
}
export interface SurfaceEmbossNode {
  kind: 'surface-emboss';
  parent: BodyRef;
  faces: string[];
  sketch?: number;
  sketches?: number[];
  text?: SurfaceEmbossTextSpec;
  mode: 'emboss' | 'deboss' | 'split-face';
  depth?: Dim;
  projection?: 'along-direction' | 'closest-point' | 'wrap';
  direction?: [number, number, number];
  tolerance?: number;
  /** Expand seed target face(s) across G1-continuous tangent seams (`planar <-> cylindrical <-> planar` or coaxial cones). */
  tangentChain?: boolean;
  /** Optional 2D placement X translation before surface mapping (mm, default 0; omitted from serialization when 0). */
  offsetX?: number;
  /** Optional 2D placement Y translation before surface mapping (mm, default 0; omitted from serialization when 0). */
  offsetY?: number;
  /** Optional 2D placement CCW rotation before translation (degrees, default 0; omitted from serialization when 0). */
  rotationDeg?: number;
  name?: string;
}
/** Cached B-Rep fallback snapshot stored on plugin-contributed nodes for offline read-only display (#3583). */
export interface PluginNodeFallbackSnapshot {
  /** Cached exact B-Rep solid (`barocss-brep` format, mm). */
  readonly brep?: Brep;
  /** Optional human-readable label for the cached body. */
  readonly name?: string;
  /** Optional ISO timestamp or revision tag when the snapshot was captured. */
  readonly capturedAt?: string;
  /** Optional originating plugin ID (e.g. `'com.barocss.gears'` or `'parts'`). */
  readonly pluginId?: string;
  /** Optional originating plugin version (e.g. `'1.0.0'`). */
  readonly pluginVersion?: string;
}

/** What the studio keeps on any node besides the feature itself. */
export type NodeExtras = {
  suppressed?: true;
  id?: string;
  rematched?: Record<string, string>;
  sigs?: Record<string, Sig>;
  held?: string;
  bought?: boolean;
  /** Originating plugin ID for third-party or lazy-loaded plugin feature nodes (#3583). */
  pluginId?: string;
  /** Optional cached B-Rep snapshot rendered in read-only fallback mode when the plugin is unavailable (#3583). */
  fallbackSnapshot?: PluginNodeFallbackSnapshot;
};
export const NODE_EXTRA_FIELDS = ['suppressed', 'id', 'rematched', 'sigs', 'held', 'bought', 'pluginId', 'fallbackSnapshot'] as const satisfies readonly (keyof NodeExtras)[];
export const _nodeFieldsComplete: [Exclude<keyof NodeExtras, typeof NODE_EXTRA_FIELDS[number]>] extends [never] ? true : never = true;

type TerminationBoundaryNode =
  | { plane: 'xy' | 'xz' | 'yz' | DocPlane }
  | { planeRef: number }
  | { constructPoint: number | { node: number; point?: number } | [Dim, Dim, Dim] };

type HoleFarSeatNode =
  | 'same'
  | { type: 'counterbore'; diameter: Dim; depth: Dim }
  | { type: 'countersink'; diameter: Dim; angle?: Dim };

type ModelNodeBase = ConstructionPlaneNode | DrivenSketchNode | RoundedRectangleInsetNode | SketchNode | TextNode | TextReliefNode | ProfileReliefNode | WeldBeadNode | CylindricalWrapNode | ProjectCurveNode | SurfaceEmbossNode | OffsetFaceNode | ReplaceFaceNode | DeleteFaceNode | DefeatureNode | SplitLineNode | DirectMoveEdgeNode
  | MountingBossNode | LipGrooveNode | SnapFitNode | SnapGrooveNode | KeyholeSlotNode | CaptiveNutSlotNode | PanelCutoutNode | CableGrommetNode | VentNode | WebNode | PlasticRestNode | LivingHingeNode | CellGridNode
  | RegionExtrudeNode
  | {
      kind: 'extrude';
      sketch: number;
      region?: number;
      regions?: readonly number[];
      height?: Dim;
      from?: Dim;
      fromObject?: TerminationBoundaryNode;
      to?: 'next' | TerminationBoundaryNode | { target: BodyRef; faces?: string[] };
      direction?: 1 | -1;
      op?: 'new' | 'join' | 'cut' | 'intersect';
      target?: BodyRef;
      draft?: number;
      thin?: { wallThickness: Dim; wallSide?: 'one-side' | 'other-side' | 'symmetric'; endCap?: 'miter' | 'round' | 'square' };
      made?: Made;
      cutDepth?: 'through';
    }
  | {
      kind: 'thin-extrude';
      sketch?: number;
      edgeIndices?: number[];
      curves?: ThinExtrudeCurveInput[];
      path?: [Dim, Dim][];
      plane?: DocPlane;
      planeRef?: number;
      closed?: boolean;
      wallThickness: Dim;
      wallSide?: 'one-side' | 'other-side' | 'symmetric';
      endCap?: 'miter' | 'round' | 'square';
      extent?: 'blind' | 'symmetric' | 'two-sided' | 'to-object';
      height?: Dim;
      height2?: Dim;
      from?: Dim;
      draft?: number;
      draft2?: number;
      toObject?: ThinExtrudeToObjectNode;
      op?: 'new' | 'join' | 'cut' | 'intersect';
      target?: BodyRef;
      made?: Made;
    }
  | FaceEndExtrudeNode
  | { kind: 'revolve'; sketch: number; region?: number; regions?: readonly number[]; axis: 'x' | 'y'; origin?: [Dim, Dim]; angle?: number; direction?: 'one-side' | 'symmetric' | 'two-sided' | 1 | -1; angle2?: number; dir?: [number, number]; axisRef?: RevolveAxisRef; fromObject?: TerminationBoundaryNode; to?: TerminationBoundaryNode; op?: 'new' | 'join' | 'cut' | 'intersect'; target?: BodyRef; made?: Made }
  | { kind: 'translate'; parent: BodyRef; offset: [Dim, Dim, Dim]; made?: Made }
  | { kind: 'rotate'; parent: BodyRef; axis: Axis; axisVector?: [number, number, number]; angle: number; pivot?: [Dim, Dim, Dim]; made?: Made }
  | { kind: 'mirror'; parent: BodyRef; plane?: 'xy' | 'xz' | 'yz' | { origin: [number, number, number]; normal: [number, number, number] }; planeFace?: string; planeRef?: number; keep?: boolean; made?: Made }
  | AlignNode
  | PlaceOnFaceNode
  | { kind: 'scale'; parent: BodyRef; factor: number; scaleX?: number; scaleY?: number; scaleZ?: number; pivot?: [Dim, Dim, Dim] }
  | { kind: 'linear-pattern'; parent: BodyRef; axis: Axis; direction?: [number, number, number]; spacing: Dim; count: number; result?: 'one' | 'separate' }
  | { kind: 'linear-span-pattern'; parent: BodyRef; axis: Axis; direction?: [number, number, number]; span: number; count: number }
  | { kind: 'linear-feature-pattern'; parent: BodyRef; source?: BodyRef; axis: Axis; spacing: Dim; count: number }
  | CircularFeaturePatternNode
  | { kind: 'fill-feature-pattern'; parent: BodyRef; source?: BodyRef; region: FillFeaturePatternRegion; anchor: readonly [number, number]; spacing: Dim; count: number; spacing2: Dim; count2: number; margin?: Dim }
  | { kind: 'curve-feature-pattern'; parent: BodyRef; source?: BodyRef; path: CurveFeaturePatternPath; spacing: Dim; count: number }
  | CurveBodyPatternNode
  | { kind: 'rectangular-feature-pattern'; parent: BodyRef; source?: BodyRef; axis: Axis; spacing: Dim; count: number; axis2: Axis; spacing2: Dim; count2: number }
  | { kind: 'circular-pattern'; parent: BodyRef; axis: Axis; axisVector?: [number, number, number]; angle: number; count: number; pivot?: [Dim, Dim, Dim]; span?: number; result?: 'one' | 'separate' }
  | { kind: 'union'; left: BodyRef; right: BodyRef; made?: Made; bossPattern?: true }
  | { kind: 'intersect'; left: BodyRef; right: BodyRef; keepTool?: boolean }
  | {
      kind: 'difference';
      parent: BodyRef;
      tool: BodyRef;
      keepTool?: boolean;
      offset?: Dim;
      offsetFaces?: 'all' | 'selected';
      facesToOffset?: string[];
      offsetEdges?: 'sharp' | 'round';
      roundRadius?: Dim;
      made?: Made;
    }
  | { kind: 'rib'; parent: BodyRef; min: [Dim, Dim, Dim]; max: [Dim, Dim, Dim]; from?: [Dim, Dim, Dim]; to?: [Dim, Dim, Dim]; thickness?: Dim; height?: Dim; normal?: [number, number, number] }
  | { kind: 'rectangular-relief'; parent: BodyRef; min: [Dim, Dim]; max: [Dim, Dim]; depth: Dim; mode: 'emboss' | 'engrave' }
  | { kind: 'split'; parent: BodyRef; at: Dim; axis: Axis; normal?: [number, number, number]; toolKind?: 'plane' | 'sketch' | 'surface'; toolSketch?: number; toolSurface?: BodyRef; outputSide?: 'negative' | 'positive' }
  /** Multi-view silhouette carving (#3560): intersects 2–3 directional sketches into one watertight parametric B-Rep solid. */
  | { kind: 'carve-views'; views: number[]; autoAlignCenters?: boolean; extrusionMarginMM?: Dim; softFilletRadius?: Dim }
  | { kind: 'sweep'; sketch: number; path: SweepPathStep[]; spec?: SweepPipeSpecRef; parentBranch?: SweepParentBranchRef }
  | { kind: 'sweep-curve'; sketch: number; name: string; mode?: 'exact' | 'exact-straight'; path: SweepCurvePath; pathNode?: number; pathPiece?: number; guide?: { name: string; path: SweepCurvePath }; sectionLaw?: Extract<CadPartFeature, { kind: 'sweep-curve' }>['sectionLaw']; frameLaw?: Extract<CadPartFeature, { kind: 'sweep-curve' }>['frameLaw']; corrugation?: Extract<CadPartFeature, { kind: 'sweep-curve' }>['corrugation']; routeBundleMember?: { bundleId: string; memberId: string }; made?: Made }
  | { kind: 'loft'; sections: LoftSection[]; smooth?: boolean; closed?: boolean; from?: number[]; guide?: LoftInput['guide']; guides?: LoftInput['guides']; startContinuity?: 'free' | 'normal-to-profile'; endContinuity?: 'free' | 'normal-to-profile' }
  | { kind: 'import'; name: string; step: string; solids?: number }
  | { kind: 'base-feature'; name: string; brep: Brep; units?: 'mm' }
  | { kind: 'mesh'; name: string; unit: string; positions?: number[]; indices?: number[]; blob?: { positions: string; indices: string }; representation?: 'facets'; pieces?: number; open?: boolean; repair?: MeshRepairRecord; crossings?: { count: number; at: [number, number, number][] }; role?: 'infill' }
  | PointCloudNode
  | { kind: 'thread'; diameter: number; pitch: number; center: [number, number]; seat: number; length?: number; hex?: { across: number; height: number; internal?: true }; form?: 'helical' | 'faceted'; flankAngle?: Dim; toleranceClass?: string; startOffset?: Dim; made?: Made }
  | { kind: 'shell'; parent: BodyRef; thickness: Dim; open: string[]; join?: 'sharp' | 'arc'; floorThickness?: number; ceilingThickness?: number }
  | { kind: 'shell-corner'; version: 1; parent: BodyRef; thickness: Dim; open: string[]; join: 'sharp' | 'arc'; floorThickness?: number; ceilingThickness?: number }
  | { kind: 'shell-walls'; parent: BodyRef; opening: string | null; secondOpening?: string; thirdOpening?: string; fourthOpening?: string; walls: Record<string, number>; sigs: Record<string, Sig> }
  | { kind: 'shell-walls'; version: 2; parent: BodyRef; open: string[]; walls: Record<string, number>; join?: 'sharp' | 'arc'; sigs: Record<string, Sig> }
  | { kind: 'chamfer'; parent: BodyRef; edges: string[]; distance: Dim; distance2?: Dim; angle?: number; flip?: boolean; overflow?: 'auto' | 'none' }
  | ({ kind: 'sheet-base'; sketch: number; thickness: Dim; bendRadius: Dim; reverse?: boolean } & SheetK)
  | ({ kind: 'sheet-contour'; path: [Dim, Dim][]; plane?: DocPlane; side: 'left' | 'right'; width: Dim; thickness: Dim; bendRadius: Dim } & SheetK)
  | { kind: 'sheet-corner-relief'; parent: BodyRef; edges: [string]; shape: 'square' | 'round' | 'obround' | 'tear'; size: Dim }
  | { kind: 'sheet-flange'; parent: BodyRef; edges: [string]; length: Dim; angle?: number; angleDegrees?: number; bendRadius?: Dim; measure?: 'outer' | 'inner' | 'tangent'; position?: 'material-inside' | 'material-outside' | 'bend-outside'; offsets?: [Dim, Dim]; relief?: { kind: 'rectangular' | 'obround'; width: Dim; depth: Dim } | { kind: 'none' }; cornerOverlap?: 'butt' | 'partial' | 'full' | 'miter'; cornerGap?: Dim; gap?: Dim; overlapRatio?: number; flip?: boolean }
  | { kind: 'sheet-hem'; parent: BodyRef; edges: [string]; hemType?: 'open' | 'closed' | 'teardrop' | 'rolled'; length?: Dim; gap?: Dim; radius?: Dim; angle?: number; offsets?: [Dim, Dim]; flip?: boolean }
  | { kind: 'sheet-jog'; parent: BodyRef; edges: [string]; offset?: Dim; length?: Dim; angle?: number; bendRadius?: Dim; offsets?: [Dim, Dim]; flip?: boolean }
  | { kind: 'sheet-bend'; parent: BodyRef; edges: [string]; distance?: Dim; angle?: number; bendRadius?: Dim; offsets?: [Dim, Dim]; flip?: boolean }
  | {
      kind: 'sheet-path-flange';
      parent?: BodyRef;
      edges?: string[];
      sketch?: number;
      segments?: CadPartPathSegment[];
      path?: [Dim, Dim][];
      closed?: boolean;
      plane?: DocPlane;
      side?: 'left' | 'right';
      direction?: 'up' | 'down';
      width?: Dim;
      height?: Dim;
      length?: Dim;
      angle?: number;
      angleDegrees?: number;
      thickness?: Dim;
      bendRadius?: Dim;
      kFactor?: number;
      bendTable?: BendTable;
      measure?: 'outer' | 'inner' | 'tangent';
      position?: 'material-inside' | 'material-outside' | 'bend-outside';
    }
  | {
      kind: 'sheet-bead';
      parent: BodyRef;
      face: string;
      sketch?: number;
      segments?: CadPartPathSegment[];
      path?: [Dim, Dim][];
      closed?: boolean;
      width: Dim;
      depth: Dim;
      draftAngle?: number;
      filletRadius?: Dim;
      endCondition?: 'rounded' | 'lance' | 'flat';
      direction?: 'up' | 'down';
    }
  | {
      kind: 'sheet-louver';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      length: Dim;
      width: Dim;
      height: Dim;
      count?: number;
      spacing?: Dim;
      angle?: number;
      direction?: 'up' | 'down';
    }
  | {
      kind: 'sheet-extruded-hole';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      innerDiameter: Dim;
      height: Dim;
      wallThickness?: Dim;
      flare?: Dim;
      count?: number;
      spacing?: Dim;
      angle?: number;
      direction?: 'up' | 'down';
    }
  | {
      kind: 'sheet-bridge-lance';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      length: Dim;
      width: Dim;
      height: Dim;
      legAngle?: number;
      count?: number;
      spacing?: Dim;
      angle?: number;
      direction?: 'up' | 'down';
    }
  | {
      kind: 'sheet-knockout';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      diameter: Dim;
      outerDiameter?: Dim;
      kerfWidth?: Dim;
      tabCount?: number;
      tabWidth?: Dim;
      angle?: number;
      depth?: Dim;
    }
  | {
      kind: 'sheet-card-guide';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      style?: 'lanced' | 'embossed';
      length: Dim;
      slotWidth: Dim;
      railHeight: Dim;
      railWidth?: Dim;
      leadIn?: Dim;
      angle?: number;
    }
  | {
      kind: 'sheet-half-shear';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      shape?: 'round' | 'obround';
      diameter: Dim;
      slotLength?: Dim;
      depth: Dim;
      chamfer?: Dim;
      recess?: boolean;
      direction?: 'up' | 'down';
      angle?: number;
    }
  | {
      kind: 'sheet-lance-tab';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      length: Dim;
      width: Dim;
      bendAngle?: number;
      holeDiameter?: Dim;
      direction?: 'up' | 'down';
      angle?: number;
    }
  | {
      kind: 'sheet-flat-cut';
      parent: BodyRef;
      shape: 'circle' | 'rectangle' | 'slot';
      center: [Dim, Dim];
      diameter?: Dim;
      width?: Dim;
      height?: Dim;
      length?: Dim;
      angleDeg?: number;
      fixedFace?: string;
    }
  | {
      kind: 'sheet-dimple';
      parent: BodyRef;
      face: string;
      center: [Dim, Dim];
      shape?: 'round' | 'rectangle' | 'hex';
      size: Dim;
      length?: Dim;
      depth: Dim;
      draftAngle?: number;
      holeDiameter?: Dim;
      angle?: number;
      direction?: 'up' | 'down';
    }
  | {
      kind: 'sheet-convert';
      parent: BodyRef;
      face: string;
      thickness?: Dim;
      bendRadius: Dim;
      kFactor?: number;
      bendTable?: BendTable;
    }
  | {
      kind: 'sheet-gusset';
      parent: BodyRef;
      face: string;
      width: Dim;
      leg1: Dim;
      leg2?: Dim;
      profile?: 'triangular' | 'flat';
      stamped?: boolean;
      count?: number;
      spacing?: Dim;
      offset?: Dim;
    }
  | {
      kind: 'sheet-lofted-flange';
      sketchA: number;
      sketchB: number;
      thickness: Dim;
      bendRadius: Dim;
      kFactor?: number;
      bendTable?: BendTable;
      forming?: 'bent' | 'formed';
      facetsPerQuarter?: number;
      side?: 'outside' | 'inside' | 'midplane';
      seamGap?: Dim;
    }
  | {
      kind: 'sheet-perforate';
      parent: BodyRef;
      face: string;
      boundarySketch?: number;
      sketch?: number;
      profiles?: CadPartPathSegment[][];
      plane?: DocPlane;
      pattern: 'hex' | 'round' | 'square' | 'slotted';
      holeSize: Dim;
      slotLength?: Dim;
      pitch: Dim;
      pitchY?: Dim;
      margin?: Dim;
      bendMargin?: Dim;
      angle?: number;
      angleDegrees?: number;
    }
  | { kind: 'tab-and-slot'; plateA: BodyRef; edges: [string]; plateB: BodyRef; faces: [string]; length: Dim; height: Dim; count?: number; pitch?: Dim; edgeOffset?: Dim; clearance?: Dim; through?: boolean; slotDepth?: Dim }
  | { kind: 'finger-joint'; plateA: BodyRef; plateB: BodyRef; fingerCount?: number; fingerWidth?: Dim; clearance?: Dim; startWithTab?: boolean }
  | { kind: 'dogbone'; parent: BodyRef; edges?: string[]; faces?: string[]; bitDiameter: Dim; style?: 'classic-dogbone' | 't-bone' | 'minimal'; flip?: boolean }
  | { kind: 'skeleton'; points: [Dim, Dim, Dim][]; segments: [number, number][]; curves?: readonly (SkeletonSegmentCurve | null)[]; name?: string; constraints?: BoundConstraint3D[] }
  | { kind: 'frame'; follows?: FrameFollows; points: [Dim, Dim, Dim][]; segments: ModelFrameSegment[]; bends?: ModelFrameBend[]; section: MemberSection; anchor?: FrameAnchor; offset?: [Dim, Dim]; roll?: number; mirror?: boolean; up?: [number, number, number]; overrides?: FrameOverride[]; corners?: FrameCorners; trims?: FrameTrim[]; estimates?: string[] }
  | { kind: 'frame-member'; section: MemberSection; start: [Dim, Dim, Dim]; end: [Dim, Dim, Dim]; anchor?: FrameAnchor; offset?: [Dim, Dim]; roll?: number; up?: [number, number, number]; estimates?: string[] }
  | { kind: 'band-surface'; version: 1; a: BandSide; b: BandSide; flip?: true }
  | { kind: 'blend-surface'; version: 1; a: BandSide; b: BandSide; continuity?: 'g0' | 'g1' | 'g2'; bulge1?: number; bulge2?: number; flipA?: true; flipB?: true; reverse?: true }
  | { kind: 'network-surface'; version: 1; uCurves?: Curve[]; vCurves?: Curve[]; uSides?: BandSide[]; vSides?: BandSide[]; intersectionTolerance?: number; width?: Dim; depth?: Dim; uCrown?: Dim; vCrown?: Dim; centerHeight?: Dim; twist?: number; origin?: [number, number, number]; xAxis?: [number, number, number]; normal?: [number, number, number]; mode?: 'smooth' | 'ruled'; uSamples?: number; vSamples?: number; flip?: boolean }
  | { kind: 'surface-patch'; version: 1; sides?: SurfacePatchSide[]; curves?: Curve[]; skeleton?: number; sketch?: number; continuity?: 'C0' | 'G1'; bulge?: number }
  | {
      kind: 'surface-extrude';
      version: 1;
      sketch?: number;
      edgeIndices?: number[];
      parent?: BodyRef;
      edges?: string[];
      directionAxis?: [number, number, number] | Axis;
      referenceFace?: string;
      distance: Dim;
      direction?: 'one' | 'symmetric' | 'two';
      distance2?: Dim;
      draftAngle?: number;
      flip?: boolean;
    }
  | { kind: 'surface-revolve'; version: 1; sketch: number; axis?: { origin: [Dim, Dim]; direction: 'x' | 'y' | [number, number] }; angle?: number; direction?: 'one' | 'symmetric' | 'two'; angle2?: number; flip?: boolean }
  | { kind: 'rail-revolve'; version?: 1; profile: number; rail: number; axis?: { origin: [Dim, Dim]; direction: 'x' | 'y' | [number, number] } | { origin: [Dim, Dim, Dim]; direction: [number, number, number] }; scaleMode?: 'radial-proportional' | 'rigid-offset'; referenceRadius?: Dim; capEnds?: boolean; solid?: boolean }
  | { kind: 'surface-loft'; version: 1; sections: number[]; smooth?: boolean; closed?: boolean; guide?: LoftInput['guide']; guides?: LoftInput['guides'] }
  | { kind: 'surface-sweep'; version: 1; profile: number; path: number; orientation?: 'perpendicular' | 'parallel'; twistAngle?: number; endScale?: number }
  | { kind: 'offset-surface'; version: 1; parent: BodyRef; faces: string[]; distance: Dim; flip?: boolean }
  | { kind: 'ruled-surface'; version: 1; parent?: BodyRef; edges?: string[]; referenceFace?: string; curves?: Curve[]; referenceNormal?: [number, number, number]; directionMode?: 'normal' | 'tangent' | 'direction'; length: Dim; draftAngle?: number; direction?: [number, number, number]; flip?: boolean; cornerMode?: 'miter' | 'split' }
  | { kind: 'trim-surface'; version: 1; parent: BodyRef; tool: TrimSurfaceToolNode; keep?: 'positive' | 'negative' | 'inside' | 'outside' | 'both' | { point: [number, number, number] } }
  | { kind: 'extend-surface'; version: 1; parent: BodyRef; edges?: string[]; side?: 'u-min' | 'u-max' | 'v-min' | 'v-max'; distance: Dim; mode?: 'linear' | 'natural' }
  | { kind: 'cap-surface'; version: 1; parent: BodyRef; mode?: 'solid' | 'sheet' }
  | { kind: 'reverse-surface'; version: 1; parent: BodyRef }
  | { kind: 'unstitch-surface'; version: 1; parent: BodyRef; faces?: string[]; pieces?: number }
  | { kind: 'untrim-surface'; version: 1; parent: BodyRef; faces?: string[]; mode?: 'internal' | 'all'; keepParent?: boolean }
  | { kind: 'boundary-fill'; version: 1; tools: BoundaryFillToolNode[]; select?: 'largest' | 'all' | 'outer-added' | { indices: number[] } | { seedPoints: [number, number, number][] }; consume?: boolean }
  | { kind: 'thicken'; name: string; surface?: { degreeU: number; degreeV: number; knotsU: number[]; knotsV: number[]; controlPoints: [number, number, number][][]; weights: number[][] }; parent?: BodyRef; thickness: Dim; side?: 'normal' | 'reverse' | 'both'; mode?: ThickenOptions['mode'] }
  | { kind: 'library'; name: string; library: CadLibraryOrigin; prefix: string; features: CadPartFeature[]; outputs: string[]; interfaces: CadLibraryInterface[]; warnings: string[]; placement?: { rotation: [number, number, number]; position: [number, number, number] }; addTo?: BodyRef; on?: { face: string; point: [number, number, number] }; context?: Record<string, number>; cut?: boolean }
  | { kind: 'rack'; module: Dim; teeth: number; faceWidth: Dim; height: Dim; pressureAngle?: number; thicknessReduction?: Dim; origin: [number, number]; angle?: number; from?: number; mesh?: RackMesh; generator: 'spur-rack@0' | 'spur-rack@1'; rootFillet?: Dim }
  | { kind: 'internal-gear'; module: Dim; helixAngle?: number; hand?: 'right' | 'left'; teeth: number; faceWidth: Dim; rim: Dim; pressureAngle?: number; profileShift?: number; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; generator: 'internal-gear@0' | 'internal-gear@1'; shiftDefault?: boolean; cutter?: { teeth: number; shift?: number; tipRadius?: Dim } }
  | { kind: 'bevel-gear'; module: Dim; teeth: number; mateTeeth: number; shaftAngle?: number; faceWidth: Dim; pressureAngle?: number; bore?: Dim; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; mesh?: BevelMesh; generator: 'bevel-gear@0'; spiral?: { angle: number; hand: 'right' | 'left'; cutterRadius: Dim; cutterEstimate?: boolean } }
  | { kind: 'worm-wheel'; module: Dim; starts: number; diameter: Dim; hand: 'right' | 'left'; teeth: number; faceWidth: Dim; bore?: Dim; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; generator: 'worm-wheel@0' }
  | { kind: 'spring'; type?: 'extension' | 'torsion'; wire: Dim; diameter: Dim; activeCoils: number; pitch?: Dim; freeLength?: Dim; hand: 'right' | 'left'; ends?: 'open' | 'closed' | 'closed-ground'; shearModulus?: number; shearModulusEstimate?: boolean; load?: number; hooks?: 'machine-loop' | 'crossover'; initialTension?: number; legLengths?: [number, number]; youngsModulus?: number; youngsModulusEstimate?: boolean; moment?: number; center: [number, number]; from?: number; rotation?: number; generator: 'spring@0' }
  | { kind: 'cam'; follower: 'roller' | 'flat'; motion?: 'translating' | 'oscillating'; base: number; roller?: number; offset?: number; pivotDistance?: number; armLength?: number; faceOffset?: number; segments: { angle: number; to?: number; law?: CamLawName }[]; thickness: number; bore?: number; pressureAngleLimit?: number; center: [number, number]; from?: number; rotation?: number; generator: 'cam@0' }
  | { kind: 'sprocket'; row: string; teeth: number; tip: number; width: number; seat?: number; bore?: number; center: [number, number]; from?: number; rotation?: number; generator: 'sprocket@0' }
  | { kind: 'pulley'; row: string; teeth?: number; diameter?: number; grooves?: number; width?: number; crown?: number; bore?: number; center: [number, number]; from?: number; rotation?: number; generator: 'pulley@0' }
  | { kind: 'belt'; row: string; wheels: [number, number]; rounding?: 'whole' | 'even'; generator: 'belt@0' }
  | { kind: 'coupling'; row: string; center: [number, number]; from?: number; rotation?: number; generator: 'coupling@0' }
  | { kind: 'shaft'; steps: { diameter: Dim; length: Dim; fillet?: number; undercut?: { width: number; depth: number }; grooves?: { diameter: number; width: number; at: number }[]; keyseats?: { width: number; depth: number; length: number; offset: number; ends?: 'square' | 'end-mill' | 'disc'; cutterRadius?: number; angle?: number }[] }[]; chamfers?: [number, number]; holes?: { diameter: number; at: number; angle?: number }[]; center: [number, number]; from?: number; rotation?: number; generator: 'shaft@0' }
  | { kind: 'oring-gland'; parent: BodyRef; face: string; gland: 'piston' | 'rod' | 'face'; ring: string; diameter: number; width: number; at?: number; depth?: number; center?: [number, number, number]; seal?: number; sealClass?: string; grooveClass?: string }
  | { kind: 'oring'; gland: number }
  | { kind: 'connector-opening'; parent: BodyRef; face: string; row: string; center: [number, number, number]; rotation?: number }
  | { kind: 'connector-body'; opening: number }
  | { kind: 'gusset'; frame: number; point: number; members?: [number, number]; along?: 1 | -1; legs: [number, number]; thickness: number; clip?: number; offset?: number }
  | { kind: 'end-cap'; frame: number; member: number; end: 'start' | 'end'; fit: 'over' | 'inset'; thickness: number }
  | FrameBasePlateNode
  | FrameLugNode
  | FrameClampNode
  | FrameSpliceNode
  | PipeFlangeNode
  | LobedKnobNode
  | RatchetWheelNode
  | GenevaWheelNode
  | HandwheelNode
  | EyeBoltNode
  | ShaftCollarNode
  | BellcrankNode
  | TSlotNutNode
  | ClevisForkNode
  | TurnbuckleNode
  | JawCouplingNode
  | PillowBlockNode
  | FrameCornerBracketNode
  | WingNutNode
  | RodEndNode
  | { kind: 'bearing'; row: string; shaft: number; step: number; against: 'start' | 'end'; housing?: number; housingRef?: BearingHousingRef; shaftClass?: string; housingClass?: string }
  | { kind: 'key'; shaft: number; keyseat: number; height: number; width?: number; length?: number; ends?: 'round' | 'square'; hub?: number }
  | { kind: 'keyway'; parent: BodyRef; face: string; width: Dim; depth: Dim; angle?: number }
  | { kind: 'retaining-ring'; shaft: number; groove: number; thickness: number; outerDiameter: number; row?: string }
  | { kind: 'pin'; shaft: number; hole: number; diameter?: number; length?: number; fit?: boolean }
  | { kind: 'worm'; starts: number; form: 'ZI' | 'ZA'; length: Dim; bore?: Dim; thicknessReduction?: Dim; mesh?: BevelMesh; module?: Dim; diameter?: Dim; hand?: 'right' | 'left'; center?: [number, number]; from?: number; rotation?: number; generator: 'worm@0' }
  | { kind: 'bolt'; size: string; length: Dim; head?: 'hex' | 'socket' | 'button'; modelled?: boolean; center?: [number, number]; from?: Dim; rotation?: number; made?: Made }
  | { kind: 'nut'; size: string; modelled?: boolean; center?: [number, number]; from?: Dim; rotation?: number; made?: Made }
  | { kind: 'gear'; module: Dim; helixAngle?: number; hand?: 'right' | 'left'; teeth: number; faceWidth: Dim; pressureAngle?: number; profileShift?: number; bore?: Dim; thicknessReduction?: Dim; center: [number, number]; from?: number; rotation?: number; mesh?: GearMesh; generator: 'spur-gear@0' | 'spur-gear@1'; toolTipRadius?: Dim }
  | { kind: 'subd'; name: string; cage: { positions: number[]; faces: number[][]; creases?: [number, number][]; weightedCreases?: { edge: [number, number]; sharpness: number }[] }; steps?: 1 | 2 | 3; mirror?: 'x' | 'y' | 'z'; made?: Made }
  | { kind: 'sew'; names: string[]; surfaces?: { degreeU: number; degreeV: number; knotsU: number[]; knotsV: number[]; controlPoints: [number, number, number][][]; weights: number[][] }[]; targets?: BodyRef[]; tolerance?: number; allowOpenShell?: boolean }
  | { kind: 'draft'; parent: BodyRef; faces: string[]; angle: number; angle2?: number; pull?: Axis | '-x' | '-y' | '-z' | [number, number, number]; neutral?: Dim; hingeEdge?: string }
  | { kind: 'full-round'; parent: BodyRef; faces: string[]; along?: 'x' | 'y' }
  | { kind: 'face-fillet'; parent: BodyRef; faces: [string, string]; radius: Dim }
  | { kind: 'face-thread'; parent: BodyRef; face: string; mode?: 'cosmetic' | 'modeled'; designation?: string; pitch?: Dim; diameter?: Dim; length?: Dim; end?: '+' | '-'; relief?: Dim; clearance?: number; hand?: 'left' | 'right'; flankAngle?: Dim; toleranceClass?: string; startOffset?: Dim }
  | { kind: 'face-dome'; parent: BodyRef; face: string; height: Dim; shape?: 'elliptical' | 'spherical'; direction?: 'convex' | 'concave'; inset?: Dim; continuous?: boolean }
  | { kind: 'crush-rib'; parent: BodyRef; face: string; count?: number; profile?: 'pointed' | 'flat'; height?: Dim; width?: Dim; leadIn?: Dim; length?: Dim; startOffset?: Dim; angle?: number; end?: '+' | '-' }
  | { kind: 'face-knurl'; parent: BodyRef; face: string; pattern?: 'diamond' | 'straight' | 'diagonal-right' | 'diagonal-left'; mode?: 'raised' | 'cut'; count?: number; depth?: Dim; helixAngle?: number; length?: Dim; startOffset?: Dim; end?: '+' | '-' }
  | { kind: 'transform-face'; parent: BodyRef; faces: string[]; mode: 'translate' | 'rotate' | 'normal-offset' | 'resize-cylinder'; distance?: Dim; offset?: [Dim, Dim, Dim]; pivot?: [Dim, Dim, Dim]; axis?: [Dim, Dim, Dim] | Axis; angle?: Dim; radius?: Dim }
  | { kind: 'split-face'; parent: BodyRef; face: string; pull?: [number, number, number]; curveNode?: number; curves?: SweepCurvePath[]; names?: string[] }
  | ({
      kind: 'fillet';
      parent: BodyRef;
      edges: string[];
      section?: FilletSection;
      continuity?: 'tangent' | 'g1' | 'curvature' | 'g2';
      corner?: 'ball' | 'g2';
      cornerSolution?: 'hollow' | 'raised';
      setback?: Dim;
      edgeRadii?: Dim[];
      keepTopEdge?: boolean;
      rollOver?: boolean;
      overflow?: 'auto' | 'none';
    } & (
      | { radius: Dim; radii?: { at: [number, number, number]; radius: Dim; atEnd?: true; fraction?: number }[] }
      | { radius?: Dim; radii: { at: [number, number, number]; radius: Dim; atEnd?: true; fraction?: number }[] }
      | { radius?: Dim; edgeRadii: Dim[]; radii?: undefined }
    ))
  | { kind: 'separate'; parent: BodyRef }
  | { kind: 'decimate'; parent: BodyRef; ratio?: number; triangles?: number; maxError?: number; featureAngle?: number }
  | { kind: 'convert-mesh-to-cad'; parent: BodyRef; planarAngle?: number; smoothAngle?: number; residualTolerance?: number; keepUnrecognizedFacets?: boolean }
  | { kind: 'fit-mesh-section'; target: BodyRef; plane?: 'xy' | 'xz' | 'yz' | DocPlane; planeRef?: number; offset?: Dim; lineTolerance?: number; arcTolerance?: number; minCircleVertices?: number }
  | { kind: 'blind-drill-hole'; parent: BodyRef; center: [Dim, Dim]; radius: Dim; depth: Dim; face: string; pointAngle?: number }
  | { kind: 'hole'; parent: BodyRef; center: [Dim, Dim]; radius: Dim; axis?: Axis; side?: 'min' | 'max'; depth?: Dim; thread?: string; pattern?: HolePattern; made?: Made; face?: string; counterbore?: { diameter: Dim; depth: Dim }; countersink?: number; countersinkAngle?: number; csk?: number; plane?: DocPlane; planeRef?: number; fromObject?: TerminationBoundaryNode; to?: 'through' | TerminationBoundaryNode; far?: HoleFarSeatNode };

export interface IsoFastenerDims {
  readonly d: number;
  readonly pitch: number;
  readonly s: number; // ISO 4017/4032 across flats
  readonly k: number; // ISO 4017 hex head height
  readonly m: number; // ISO 4032 hex nut height
  readonly dk: number; // ISO 4762 socket cap head diameter
  readonly ks: number; // ISO 4762 socket cap head height
  readonly socket: number; // ISO 4762 hex socket across flats
  readonly bdk: number; // ISO 7380 button head diameter
  readonly bk: number; // ISO 7380 button head height
  readonly bsocket: number; // ISO 7380 hex socket across flats
}

export const ISO_FASTENER_DIMS: Readonly<Record<string, IsoFastenerDims>> = Object.freeze({
  M3: Object.freeze({ d: 3, pitch: 0.5, s: 5.5, k: 2.0, m: 2.4, dk: 5.5, ks: 3.0, socket: 2.5, bdk: 5.7, bk: 1.65, bsocket: 2.0 }),
  M4: Object.freeze({ d: 4, pitch: 0.7, s: 7.0, k: 2.8, m: 3.2, dk: 7.0, ks: 4.0, socket: 3.0, bdk: 7.6, bk: 2.2, bsocket: 2.5 }),
  M5: Object.freeze({ d: 5, pitch: 0.8, s: 8.0, k: 3.5, m: 4.7, dk: 8.5, ks: 5.0, socket: 4.0, bdk: 9.5, bk: 2.75, bsocket: 3.0 }),
  M6: Object.freeze({ d: 6, pitch: 1.0, s: 10.0, k: 4.0, m: 5.2, dk: 10.0, ks: 6.0, socket: 5.0, bdk: 10.5, bk: 3.3, bsocket: 4.0 }),
  M8: Object.freeze({ d: 8, pitch: 1.25, s: 13.0, k: 5.3, m: 6.8, dk: 13.0, ks: 8.0, socket: 6.0, bdk: 14.0, bk: 4.4, bsocket: 5.0 }),
  M10: Object.freeze({ d: 10, pitch: 1.5, s: 16.0, k: 6.4, m: 8.4, dk: 16.0, ks: 10.0, socket: 8.0, bdk: 17.5, bk: 5.5, bsocket: 6.0 }),
  M12: Object.freeze({ d: 12, pitch: 1.75, s: 18.0, k: 7.5, m: 10.8, dk: 18.0, ks: 12.0, socket: 10.0, bdk: 21.0, bk: 6.6, bsocket: 8.0 }),
  M16: Object.freeze({ d: 16, pitch: 2.0, s: 24.0, k: 10.0, m: 14.8, dk: 24.0, ks: 16.0, socket: 14.0, bdk: 28.0, bk: 8.8, bsocket: 10.0 }),
  M20: Object.freeze({ d: 20, pitch: 2.5, s: 30.0, k: 12.5, m: 18.0, dk: 30.0, ks: 20.0, socket: 17.0, bdk: 35.0, bk: 11.0, bsocket: 12.0 }),
});

/** A fillet's section between its contacts (R10.5b, D103): a conic of rho in (0, 1), or G2 (tension in (0, 1), default 0.5). */
export type FilletSection = { kind: 'conic'; rho: number } | { kind: 'g2'; tension?: number };
export type HolePattern = { count: number; step: [number, number] } | { count: number; about: [number, number] };
/** The stored centre coordinate order for a hole along each axis. */
export const HOLE_PLANE = { x: ['y', 'z'], y: ['x', 'z'], z: ['x', 'y'] } as const satisfies Record<Axis, readonly [Axis, Axis]>;
/** The centres of a hole's copies (just its centre without a pattern). */
export function holeCentres(center: readonly number[], p?: HolePattern): [number, number][] {
  const c: [number, number] = [Number(center[0]), Number(center[1])], r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  if (!p || p.count <= 1) return [c];
  if ('step' in p) return Array.from({ length: p.count }, (_, j) => [r6(c[0] + p.step[0] * j), r6(c[1] + p.step[1] * j)]);
  const dx = c[0] - p.about[0], dy = c[1] - p.about[1];
  return Array.from({ length: p.count }, (_, j) => { const a = 2 * Math.PI * j / p.count, cs = Math.cos(a), sn = Math.sin(a); return [r6(p.about[0] + dx * cs - dy * sn), r6(p.about[1] + dx * sn + dy * cs)]; });
}
