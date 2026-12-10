/**
 * Headless declarative JSX CAD components.
 *
 * These components carry only structural metadata via `DSL_KIND` and never
 * touch the DOM, `window`, or `react-dom`. They can be composed with ordinary
 * React function components and compiled directly in Node, Workers, or AI
 * sandboxes using `compileCadElement` / `evaluateCadElement`.
 */
import type * as React from 'react';
import type {
  CadPartAxis,
  CadPartDim,
  CadPartFeature,
  CadPartLoopSegment,
  CadPartSketchPlane,
  CadPartSweepStep,
  LoftInput,
  LoftSectionFrame,
} from '@barocss/cad';
import type { BodyQuery, Direction } from '@barocss/cad/api';

export type CadDslPoint2 = readonly [CadPartDim, CadPartDim];
export type CadDslPoint3 = readonly [CadPartDim, CadPartDim, CadPartDim];
export type CadMirrorPlane = 'xy' | 'xz' | 'yz';
export type CadDraftPull = CadPartAxis | Direction | readonly [number, number, number];

type SweepCurveFeature = Extract<CadPartFeature, { readonly kind: 'sweep-curve' }>;
export type CadSweepCurvePath = SweepCurveFeature['path'];
export type CadSweepSectionLaw = NonNullable<SweepCurveFeature['sectionLaw']>;
export type CadSweepFrameLaw = NonNullable<SweepCurveFeature['frameLaw']>;
export type CadSweepCurveMode = NonNullable<SweepCurveFeature['mode']>;

export const DSL_KIND: unique symbol = Symbol.for('@barocss/cad-react/dsl/kind') as never;

export type CadDslNodeKind =
  | 'part'
  | 'box'
  | 'cylinder'
  | 'rectangle'
  | 'circle'
  | 'polygon'
  | 'loop'
  | 'line-segment'
  | 'arc-segment'
  | 'profile'
  | 'outer'
  | 'voids'
  | 'extrude'
  | 'revolve'
  | 'hole'
  | 'union'
  | 'difference'
  | 'intersect'
  | 'target'
  | 'tools'
  | 'translate'
  | 'rotate'
  | 'fillet'
  | 'chamfer'
  | 'shell'
  | 'draft'
  | 'mirror'
  | 'split'
  | 'loft'
  | 'loft-section'
  | 'sweep'
  | 'rib'
  | 'linear-pattern'
  | 'circular-pattern';

export interface CadDslComponent<P> {
  (props: P): React.ReactElement | null;
  readonly [DSL_KIND]: CadDslNodeKind;
  displayName?: string;
}

function defineDslComponent<P>(kind: CadDslNodeKind, displayName: string): CadDslComponent<P> {
  const Component = ((_props: P): React.ReactElement | null => null) as CadDslComponent<P>;
  Object.defineProperty(Component, DSL_KIND, { value: kind, enumerable: false });
  Component.displayName = displayName;
  return Component;
}

/** Semantic edge selection criteria resolved against the target B-rep during compilation. */
export interface CadEdgeSelector {
  readonly along?: CadPartAxis;
  readonly straight?: boolean;
  readonly curved?: boolean;
  /** Select edges lying on faces matching a cardinal direction ('+z', '-x', ...) or an exact face name. */
  readonly onFace?: Direction | string;
  readonly sortBy?: CadPartAxis;
  readonly first?: number;
  readonly last?: number;
}

/** Semantic face selection criteria resolved against the target B-rep during compilation. */
export interface CadFaceSelector {
  /** Select planar faces whose outward normal matches a cardinal direction or any of the listed directions. */
  readonly facing?: Direction | readonly Direction[];
  readonly planar?: boolean;
  readonly curved?: boolean;
  readonly sortBy?: CadPartAxis;
  readonly first?: number;
  readonly last?: number;
}

export interface PartProps {
  readonly units?: 'mm';
  readonly parameters?: Readonly<Record<string, number>>;
  readonly children: React.ReactNode;
}

export interface BoxProps {
  readonly id?: string;
  readonly width: CadPartDim;
  readonly depth: CadPartDim;
  readonly height: CadPartDim;
  readonly origin?: CadDslPoint3;
  readonly x?: CadPartDim;
  readonly y?: CadPartDim;
  readonly z?: CadPartDim;
  readonly centered?: boolean;
  readonly plane?: CadPartSketchPlane;
}

export interface CylinderProps {
  readonly id?: string;
  readonly radius: CadPartDim;
  readonly height: CadPartDim;
  readonly center?: CadDslPoint2;
  readonly from?: CadPartDim;
  readonly origin?: CadDslPoint3;
  readonly centered?: boolean;
  readonly plane?: CadPartSketchPlane;
}

export interface RectangleProps {
  readonly id?: string;
  readonly min: CadDslPoint2;
  readonly max: CadDslPoint2;
  readonly plane?: CadPartSketchPlane;
}

export interface CircleProps {
  readonly id?: string;
  readonly center: CadDslPoint2;
  readonly radius: CadPartDim;
  readonly plane?: CadPartSketchPlane;
}

export interface PolygonProps {
  readonly id?: string;
  readonly points: readonly CadDslPoint2[];
  readonly plane?: CadPartSketchPlane;
}

export interface LineSegmentProps {
  readonly start: CadDslPoint2;
}

export interface ArcSegmentProps {
  readonly start: CadDslPoint2;
  readonly center: CadDslPoint2;
  readonly direction: 'ccw' | 'cw';
}

export interface LoopProps {
  readonly id?: string;
  readonly segments?: readonly CadPartLoopSegment[];
  readonly plane?: CadPartSketchPlane;
  readonly children?: React.ReactNode;
}

export interface OuterProps {
  readonly children: React.ReactNode;
}

export interface VoidsProps {
  readonly children: React.ReactNode;
}

export interface ProfileProps {
  readonly id?: string;
  readonly plane?: CadPartSketchPlane;
  readonly children: React.ReactNode;
}

export interface ExtrudeProps {
  readonly id?: string;
  readonly height?: CadPartDim;
  readonly distance?: CadPartDim;
  readonly from?: CadPartDim;
  readonly draft?: number;
  readonly children: React.ReactNode;
}

export interface RevolveProps {
  readonly id?: string;
  readonly axis?: 'x' | 'y' | readonly [number, number];
  readonly origin?: CadDslPoint2;
  readonly angle?: number;
  readonly children: React.ReactNode;
}

export interface HoleProps {
  readonly id?: string;
  readonly center: CadDslPoint2;
  readonly radius: CadPartDim;
  readonly depth?: CadPartDim;
  readonly axis?: CadPartAxis;
  readonly side?: 'min' | 'max';
  readonly countersink?: CadPartDim;
  readonly face?: string;
  readonly children: React.ReactNode;
}

export interface UnionProps {
  readonly id?: string;
  readonly children: React.ReactNode;
}

export interface TargetProps {
  readonly children: React.ReactNode;
}

export interface ToolsProps {
  readonly children: React.ReactNode;
}

export interface DifferenceProps {
  readonly id?: string;
  readonly children: React.ReactNode;
}

export interface IntersectProps {
  readonly id?: string;
  readonly children: React.ReactNode;
}

export interface TranslateProps {
  readonly id?: string;
  readonly offset: CadDslPoint3;
  readonly children: React.ReactNode;
}

export interface RotateProps {
  readonly id?: string;
  readonly axis: CadPartAxis;
  readonly angle: number;
  readonly pivot?: CadDslPoint3;
  readonly children: React.ReactNode;
}

export interface FilletProps {
  readonly id?: string;
  readonly radius: CadPartDim;
  /** Persistent edge names, or 'all' to fillet every edge of the target body. */
  readonly edges?: readonly string[] | 'all';
  /** Declarative edge filter resolved against the target B-rep. */
  readonly selector?: CadEdgeSelector;
  /** Custom BodyQuery selector callback returning persistent edge names. */
  readonly select?: (query: BodyQuery) => readonly string[];
  readonly section?:
    | { readonly kind: 'circular' }
    | { readonly kind: 'conic'; readonly rho: number }
    | { readonly kind: 'g2'; readonly tension?: number };
  readonly children: React.ReactNode;
}

export interface ChamferProps {
  readonly id?: string;
  readonly distance: CadPartDim;
  /** Persistent edge names, or 'all' to chamfer every edge of the target body. */
  readonly edges?: readonly string[] | 'all';
  /** Declarative edge filter resolved against the target B-rep. */
  readonly selector?: CadEdgeSelector;
  /** Custom BodyQuery selector callback returning persistent edge names. */
  readonly select?: (query: BodyQuery) => readonly string[];
  readonly children: React.ReactNode;
}

export interface ShellProps {
  readonly id?: string;
  readonly thickness: CadPartDim;
  /** Explicit persistent face names to remove (open). Omit for a closed hollow shell. */
  readonly open?: readonly string[];
  /** Semantic face directions (e.g. ['+z']) to remove, resolved against the target B-rep. */
  readonly openFaces?: readonly Direction[];
  /** Custom BodyQuery selector callback returning persistent face names to remove. */
  readonly select?: (query: BodyQuery) => readonly string[];
  readonly floorThickness?: number;
  readonly ceilingThickness?: number;
  readonly join?: 'sharp' | 'arc';
  readonly children: React.ReactNode;
}

export interface LinearPatternProps {
  readonly id?: string;
  readonly axis: CadPartAxis;
  readonly spacing: CadPartDim;
  readonly count: number;
  readonly children: React.ReactNode;
}

export interface CircularPatternProps {
  readonly id?: string;
  readonly axis?: CadPartAxis;
  readonly count: number;
  /** Step angle between consecutive copies in degrees. Mutually exclusive with `span`. */
  readonly angle?: number;
  /** Total angular span in degrees (default 360 when neither `angle` nor `span` is given). */
  readonly span?: number;
  readonly pivot?: CadDslPoint3;
  readonly children: React.ReactNode;
}

export interface DraftProps {
  readonly id?: string;
  /** Draft angle in degrees (nonzero, strictly within (-45, 45)). Positive leans into the material; negative leans out. */
  readonly angle: number;
  /** Explicit persistent face names (1..64 distinct names). Mutually exclusive with `selector` and `select`. */
  readonly faces?: readonly string[];
  /** Declarative face filter resolved against the target B-rep. Mutually exclusive with `faces` and `select`. */
  readonly selector?: CadFaceSelector;
  /** Custom BodyQuery selector callback returning persistent face names. Mutually exclusive with `faces` and `selector`. */
  readonly select?: (query: BodyQuery) => readonly string[];
  /** Pull direction: cardinal axis ('x' | 'y' | 'z' | '+x' | '-x' | '+y' | '-y' | '+z' | '-z') or nonzero 3D vector (default 'z'). */
  readonly pull?: CadDraftPull;
  /** Neutral plane coordinate in mm along the pull axis. Mutually exclusive with `hingeEdge`. */
  readonly neutral?: CadPartDim;
  /** Persistent name of a hinge edge shared by a single moving face and its pull-start face. Mutually exclusive with `neutral`. */
  readonly hingeEdge?: string;
  readonly children: React.ReactNode;
}

export interface MirrorProps {
  readonly id?: string;
  /** Coordinate mirror plane ('xy', 'xz', or 'yz'). */
  readonly plane: CadMirrorPlane;
  /** Keep and union the original body with its mirrored copy (default `true`). Set `false` to reflect without keeping the original. */
  readonly keep?: boolean;
  /** Offset of the mirror plane along its normal axis in mm (default `0`, through the origin). */
  readonly at?: number;
  readonly children: React.ReactNode;
}

export type SplitProps = {
  readonly id?: string;
  /** Plane offset in mm (`axis = at`, or `normal · p = at`). */
  readonly at: CadPartDim;
  readonly children: React.ReactNode;
} & (
  | { readonly axis: CadPartAxis; readonly normal?: never }
  | { readonly normal: CadDslPoint3; readonly axis?: never }
);

export type LoftSectionProps = {
  readonly children: React.ReactNode;
} & (
  | { readonly z: CadPartDim; readonly frame?: never }
  | { readonly frame: LoftSectionFrame; readonly z?: never }
);

export interface LoftProps {
  readonly id?: string;
  /** Create C1 smooth loft sides across three or more sections (default `false`, ruled). */
  readonly smooth?: boolean;
  /** Single seam guide curve (quadratic/cubic Bezier or polynomial NURBS). Mutually exclusive with `guides`. */
  readonly guide?: LoftInput['guide'];
  /** Two quadratic Bezier guides for two or three ruled sections. Mutually exclusive with `guide`. */
  readonly guides?: LoftInput['guides'];
  /** Two to 64 `<LoftSection>` children ordered along the loft direction. */
  readonly children: React.ReactNode;
}

export type SweepProps = {
  readonly id?: string;
  /** Closed 2D profile element (`Rectangle`, `Circle`, `Polygon`, `Loop`, or `Profile`). */
  readonly children: React.ReactNode;
} & (
  | {
      /** Stepped sweep path of straight runs and circular bends (lowers to `kind: 'sweep'`). */
      readonly path: readonly CadPartSweepStep[];
      readonly curve?: never;
      readonly mode?: never;
      readonly guide?: never;
      readonly sectionLaw?: never;
      readonly frameLaw?: never;
    }
  | {
      /** 3D NURBS curve path in mm (lowers to `kind: 'sweep-curve'`). */
      readonly curve: CadSweepCurvePath;
      readonly path?: never;
      readonly mode?: CadSweepCurveMode;
      readonly guide?: CadSweepCurvePath;
      readonly sectionLaw?: CadSweepSectionLaw;
      readonly frameLaw?: CadSweepFrameLaw;
    }
);

export interface RibProps {
  readonly id?: string;
  /** Minimum world-axis-aligned corner `[x, y, z]` of the reinforcing rib in mm. */
  readonly min: CadDslPoint3;
  /** Maximum world-axis-aligned corner `[x, y, z]` of the reinforcing rib in mm (must exceed `min` on every axis). */
  readonly max: CadDslPoint3;
  readonly children: React.ReactNode;
}

export const Part: CadDslComponent<PartProps> = defineDslComponent<PartProps>('part', 'Cad.Part');
export const Box: CadDslComponent<BoxProps> = defineDslComponent<BoxProps>('box', 'Cad.Box');
export const Cylinder: CadDslComponent<CylinderProps> = defineDslComponent<CylinderProps>('cylinder', 'Cad.Cylinder');
export const Rectangle: CadDslComponent<RectangleProps> = defineDslComponent<RectangleProps>('rectangle', 'Cad.Rectangle');
export const Circle: CadDslComponent<CircleProps> = defineDslComponent<CircleProps>('circle', 'Cad.Circle');
export const Polygon: CadDslComponent<PolygonProps> = defineDslComponent<PolygonProps>('polygon', 'Cad.Polygon');
export const Loop: CadDslComponent<LoopProps> = defineDslComponent<LoopProps>('loop', 'Cad.Loop');
export const LineSegment: CadDslComponent<LineSegmentProps> = defineDslComponent<LineSegmentProps>('line-segment', 'Cad.LineSegment');
export const ArcSegment: CadDslComponent<ArcSegmentProps> = defineDslComponent<ArcSegmentProps>('arc-segment', 'Cad.ArcSegment');
export const Profile: CadDslComponent<ProfileProps> = defineDslComponent<ProfileProps>('profile', 'Cad.Profile');
export const Outer: CadDslComponent<OuterProps> = defineDslComponent<OuterProps>('outer', 'Cad.Outer');
export const Voids: CadDslComponent<VoidsProps> = defineDslComponent<VoidsProps>('voids', 'Cad.Voids');
export const Extrude: CadDslComponent<ExtrudeProps> = defineDslComponent<ExtrudeProps>('extrude', 'Cad.Extrude');
export const Revolve: CadDslComponent<RevolveProps> = defineDslComponent<RevolveProps>('revolve', 'Cad.Revolve');
export const Hole: CadDslComponent<HoleProps> = defineDslComponent<HoleProps>('hole', 'Cad.Hole');
export const Union: CadDslComponent<UnionProps> = defineDslComponent<UnionProps>('union', 'Cad.Union');
export const Difference: CadDslComponent<DifferenceProps> = defineDslComponent<DifferenceProps>('difference', 'Cad.Difference');
export const Intersect: CadDslComponent<IntersectProps> = defineDslComponent<IntersectProps>('intersect', 'Cad.Intersect');
export const Target: CadDslComponent<TargetProps> = defineDslComponent<TargetProps>('target', 'Cad.Target');
export const Tools: CadDslComponent<ToolsProps> = defineDslComponent<ToolsProps>('tools', 'Cad.Tools');
export const Translate: CadDslComponent<TranslateProps> = defineDslComponent<TranslateProps>('translate', 'Cad.Translate');
export const Rotate: CadDslComponent<RotateProps> = defineDslComponent<RotateProps>('rotate', 'Cad.Rotate');
export const Fillet: CadDslComponent<FilletProps> = defineDslComponent<FilletProps>('fillet', 'Cad.Fillet');
export const Chamfer: CadDslComponent<ChamferProps> = defineDslComponent<ChamferProps>('chamfer', 'Cad.Chamfer');
export const Shell: CadDslComponent<ShellProps> = defineDslComponent<ShellProps>('shell', 'Cad.Shell');
export const Draft: CadDslComponent<DraftProps> = defineDslComponent<DraftProps>('draft', 'Cad.Draft');
export const Mirror: CadDslComponent<MirrorProps> = defineDslComponent<MirrorProps>('mirror', 'Cad.Mirror');
export const Split: CadDslComponent<SplitProps> = defineDslComponent<SplitProps>('split', 'Cad.Split');
export const Loft: CadDslComponent<LoftProps> = defineDslComponent<LoftProps>('loft', 'Cad.Loft');
export const LoftSection: CadDslComponent<LoftSectionProps> = defineDslComponent<LoftSectionProps>('loft-section', 'Cad.LoftSection');
export const Sweep: CadDslComponent<SweepProps> = defineDslComponent<SweepProps>('sweep', 'Cad.Sweep');
export const Rib: CadDslComponent<RibProps> = defineDslComponent<RibProps>('rib', 'Cad.Rib');
export const LinearPattern: CadDslComponent<LinearPatternProps> = defineDslComponent<LinearPatternProps>('linear-pattern', 'Cad.LinearPattern');
export const CircularPattern: CadDslComponent<CircularPatternProps> = defineDslComponent<CircularPatternProps>('circular-pattern', 'Cad.CircularPattern');
