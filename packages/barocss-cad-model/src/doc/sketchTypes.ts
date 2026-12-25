// Pure document-level 2D sketch rule, linear pattern, offset, and reference dimension types.
import type { Dim } from './dim';

type P2 = [number, number];

export type SketchRevolutionAxis = 'x' | 'y';

export interface AxisDiameterRule {
  kind: 'adia';
  point: number;
  axis: SketchRevolutionAxis;
  side: -1 | 1;
  value: number;
}

export interface EdgeCircleGapRule {
  kind: 'cgap';
  edge: number;
  circle: number;
  axis: 0 | 1;
  side: -1 | 1;
  value: number;
}

export interface PatternCopyDimRule {
  kind: 'pcdx' | 'pcdy';
  a: number;
  pattern: string;
  ordinal: number;
  side: -1 | 1;
  value: number;
}

export type SketchRule =
  | { kind: 'parallel'; a: number; b: number }
  | { kind: 'perpendicular'; a: number; b: number; at?: 'shared-endpoint' }
  | { kind: 'equal'; a: number; b: number }
  | { kind: 'fix'; point: number; at: P2 }
  | { kind: 'coincident'; point: number; arc: number }
  | { kind: 'distance' | 'dx' | 'dy'; a: number; b: number; value: number }
  | { kind: 'angle'; a: number; b: number; value: number }
  | { kind: 'cdist' | 'cdx' | 'cdy'; a: number; circle: number; value: number }
  | { kind: 'cedge'; edge: number; circle: number; axis: 0 | 1; value: number }
  | EdgeCircleGapRule
  | { kind: 'ccdist' | 'ccdx' | 'ccdy'; a: number; b: number; value: number }
  | { kind: 'cconc'; a: number; b: number }
  | { kind: 'carcconc'; arc: number; circle: number }
  | { kind: 'ctan'; edge: number; circle: number }
  | { kind: 'actan'; arc: number; circle: number }
  | { kind: 'cctan'; a: number; b: number }
  | { kind: 'symmetric'; a: number; b: number; line: number }
  | { kind: 'csym'; a: number; b: number; line: number }
  | AxisDiameterRule
  | PatternCopyDimRule;

export type SketchPatternAxis = 'x' | 'y';

export interface SketchLinearPattern {
  id: string;
  seedCircle: number;
  axis: SketchPatternAxis;
  sign: -1 | 1;
  spacing: number;
  count: number;
}

/** 2D point tuple in sketch-plane millimeter coordinates. */
export type Pt2 = readonly [number, number];

/** Associative 2D sketch linear pattern (1D or 2D grid) persisted on a sketch draft or `SketchNode`. */
export interface SketchLinearPatternGroup {
  readonly kind: 'linear';
  readonly id: string;
  readonly sourceShapeIds: readonly string[];
  readonly count1: number;
  readonly spacing1: number;
  readonly angle1Deg: number;
  readonly count2: number;
  readonly spacing2: number;
  readonly angle2Deg: number;
  readonly skipIndices?: readonly number[];
  readonly generatedShapeIds: readonly string[];
}

/** Associative 2D sketch circular pattern persisted on a sketch draft or `SketchNode`. */
export interface SketchCircularPatternGroup {
  readonly kind: 'circular';
  readonly id: string;
  readonly sourceShapeIds: readonly string[];
  readonly center: Pt2;
  readonly count: number;
  readonly totalAngleDeg: number;
  readonly equalSpacing: boolean;
  readonly stepAngleDeg?: number;
  readonly rotateInstances: boolean;
  readonly skipIndices?: readonly number[];
  readonly generatedShapeIds: readonly string[];
}

/** Discriminated union of associative 2D sketch pattern groups. */
export type SketchPatternGroup = SketchLinearPatternGroup | SketchCircularPatternGroup;

export type ReferenceDimensionKind = 'distance' | 'dx' | 'dy';

export interface SketchReferenceDimension {
  id: string;
  kind: ReferenceDimensionKind;
  aId: string;
  bId: string;
  /** Optional parameter name exposing this driven dimension to downstream feature expressions. */
  name?: string;
}

/** Offset direction relative to a source sketch loop or open chain. */
export type SketchOffsetSide = 'out' | 'in';

/** Corner treatment at non-tangent vertices when offsetting a sketch outline or open chain. */
export type SketchOffsetCornerStyle = 'miter' | 'round' | 'bevel';

/** Associative parametric offset recipe attached to a sketch outline/chain. */
export interface SketchOffsetSpec {
  /** Stable offset relation ID within the sketch (e.g. `'off1'`). */
  id: string;
  /** Stable identifier of the source shape (its first side/segment ID `ids[0]`, or `'outline:<i>'`). */
  source: string;
  /** Distance between adjacent offset instances in mm (numeric literal or parameter/expression `Dim`). */
  distance: Dim;
  /** Number of offset instances per side (`>= 1`, numeric literal or parameter/expression `Dim`, default `1`). */
  instances?: Dim;
  /** Side of the source contour (`'out'` or `'in'`). */
  side: SketchOffsetSide;
  /** Corner join style (`'miter'` default, `'round'`, or `'bevel'`). */
  cornerStyle?: SketchOffsetCornerStyle;
  /** When true, generates `instances` offset contours on both sides (`+k * distance` and `-k * distance`). */
  symmetric?: boolean;
  /** Persistent per-instance side tag lists (`tags[copyIndex][segIndex]`) kept across associative updates. */
  tags?: string[][];
}

// ---------------------------------------------------------------------------
// 3D Sketch Entities, Associative Snap References, Constraints & Dimensions (#3895)
// ---------------------------------------------------------------------------

export type P3 = [number, number, number];

export type Sketch3DAxis = 'x' | 'y' | 'z';

export interface Sketch3DPlaneRef {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
}

/** Associative snap binding keeping a 3D sketch point locked to upstream 3D geometry or a 2D sketch point. */
export type Sketch3DSnapRef =
  | { readonly kind: 'vertex'; readonly bodyId?: string; readonly vertexId: string; readonly position?: P3 }
  | { readonly kind: 'edge-start' | 'edge-end' | 'edge-mid'; readonly bodyId?: string; readonly edgeId: string; readonly position?: P3 }
  | { readonly kind: 'face-center'; readonly bodyId?: string; readonly faceId: string; readonly position?: P3 }
  | { readonly kind: 'sketch2d-point'; readonly sketchId?: string; readonly shapeIndex?: number; readonly pointIndex: number };

export interface Sketch3DPointEntity {
  readonly kind: 'point3d';
  readonly id: string;
  readonly at: P3;
  readonly fixed?: boolean;
  readonly snap?: Sketch3DSnapRef;
  readonly construction?: true;
}

export interface Sketch3DLineEntity {
  readonly kind: 'line3d';
  readonly id: string;
  readonly startPointId: string;
  readonly endPointId: string;
  readonly construction?: true;
}

export interface Sketch3DArcEntity {
  readonly kind: 'arc3d';
  readonly id: string;
  readonly startPointId: string;
  readonly throughPointId: string;
  readonly endPointId: string;
  readonly construction?: true;
}

export interface Sketch3DSplineEntity {
  readonly kind: 'spline3d';
  readonly id: string;
  readonly controlPointIds: readonly string[];
  readonly construction?: true;
}

export type Sketch3DEntity =
  | Sketch3DPointEntity
  | Sketch3DLineEntity
  | Sketch3DArcEntity
  | Sketch3DSplineEntity;

export type Sketch3DConstraint =
  | { readonly id: string; readonly kind: 'fix'; readonly pointId: string; readonly at: P3 }
  | { readonly id: string; readonly kind: 'coincident'; readonly pointA: string; readonly pointB: string }
  | { readonly id: string; readonly kind: 'along_axis'; readonly lineId: string; readonly axis: Sketch3DAxis }
  | { readonly id: string; readonly kind: 'on_plane'; readonly pointId: string; readonly plane: Sketch3DPlaneRef }
  | { readonly id: string; readonly kind: 'parallel'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'perpendicular'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'equal'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'collinear'; readonly lineA: string; readonly lineB: string }
  | { readonly id: string; readonly kind: 'tangent'; readonly lineId: string; readonly arcId?: string; readonly splineId?: string; readonly end?: 'start' | 'end' };

/** Parametric 3D sketch dimension supporting numeric literals and `Dim` expressions (`{ parameter }` / `{ expr }`). */
export type Sketch3DDimension =
  | { readonly id: string; readonly kind: 'length3d'; readonly lineId: string; readonly value: Dim }
  | { readonly id: string; readonly kind: 'distance3d'; readonly pointA: string; readonly pointB: string; readonly value: Dim }
  | { readonly id: string; readonly kind: 'dx3d'; readonly pointA: string; readonly pointB: string; readonly value: Dim }
  | { readonly id: string; readonly kind: 'dy3d'; readonly pointA: string; readonly pointB: string; readonly value: Dim }
  | { readonly id: string; readonly kind: 'dz3d'; readonly pointA: string; readonly pointB: string; readonly value: Dim }
  | { readonly id: string; readonly kind: 'point_plane_distance'; readonly pointId: string; readonly plane: Sketch3DPlaneRef; readonly value: Dim }
  | { readonly id: string; readonly kind: 'angle_line_line'; readonly lineA: string; readonly lineB: string; readonly valueDeg: Dim }
  | { readonly id: string; readonly kind: 'angle_line_plane'; readonly lineId: string; readonly plane: Sketch3DPlaneRef; readonly valueDeg: Dim; readonly signed?: boolean }
  | { readonly id: string; readonly kind: 'arc3d_radius'; readonly arcId: string; readonly value: Dim };

/** Plane-free 3D sketch payload (serializable across save/reopen). */
export interface Sketch3DDocument {
  readonly sketch3d: true;
  readonly entities: readonly Sketch3DEntity[];
  readonly constraints?: readonly Sketch3DConstraint[];
  readonly dimensions?: readonly Sketch3DDimension[];
}

// ---------------------------------------------------------------------------
// 2D Sketch Parametric Standard Profile Metadata
// ---------------------------------------------------------------------------

export type ParametricSketchProfileKind =
  | 'involute-gear'
  | 'bolt-circle'
  | 'keyway-shaft'
  | 'hex-nut';

export interface InvoluteGearProfileParams {
  readonly module: number;
  readonly teeth: number;
  readonly pressureAngleDeg?: number;
  readonly profileShift?: number;
  readonly boreDiameter?: number;
  readonly keyway?: boolean;
  readonly center?: readonly [number, number];
  readonly rotationDeg?: number;
}

export interface BoltCircleProfileParams {
  readonly pcd: number;
  readonly holeDiameter: number;
  readonly count: number;
  readonly startAngleDeg?: number;
  readonly centerHoleDiameter?: number;
  readonly outerDiameter?: number;
  readonly center?: readonly [number, number];
  readonly skipIndices?: readonly number[];
}

export interface KeywayShaftProfileParams {
  readonly diameter: number;
  readonly keyWidth?: number;
  readonly keyDepth?: number;
  readonly mode: 'shaft' | 'hub';
  readonly center?: readonly [number, number];
  readonly rotationDeg?: number;
}

export interface HexNutProfileParams {
  readonly acrossFlats: number;
  readonly boreDiameter?: number;
  readonly center?: readonly [number, number];
  readonly rotationDeg?: number;
}

export type InvoluteGearProfileSpec = InvoluteGearProfileParams & { readonly kind: 'involute-gear' };
export type BoltCircleProfileSpec = BoltCircleProfileParams & { readonly kind: 'bolt-circle' };
export type KeywayShaftProfileSpec = KeywayShaftProfileParams & { readonly kind: 'keyway-shaft' };
export type HexNutProfileSpec = HexNutProfileParams & { readonly kind: 'hex-nut' };

export type ParametricSketchProfileSpec =
  | InvoluteGearProfileSpec
  | BoltCircleProfileSpec
  | KeywayShaftProfileSpec
  | HexNutProfileSpec;

export type SketchParametricProfileMeta =
  | { readonly kind: 'involute-gear'; readonly params: InvoluteGearProfileParams }
  | { readonly kind: 'bolt-circle'; readonly params: BoltCircleProfileParams }
  | { readonly kind: 'keyway-shaft'; readonly params: KeywayShaftProfileParams }
  | { readonly kind: 'hex-nut'; readonly params: HexNutProfileParams };
