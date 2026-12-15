// Type contracts shared by the B-rep part evaluator and its feature families. No runtime imports or state.
import type { AuthoredCircle } from '../brep/authored-circle-nominal.js';
import type { Brep, BrepLineageTable } from '../brep/brep-core.js';
import type { PartLineageSpec } from '../brep/brep-lineage.js';
import type { OpenSweepFitReport } from '../brep/open-rmf-sweep.js';
import type { PrismaticSolid } from '../features/prismatic-solid.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { CylindricalWrapReport } from '../features/cylindrical-wrap-feature.js';
import type { FillFeaturePatternRegion } from '../features/fill-cut-pattern.js';
import type { CombineCutOffsetEdges, CombineCutOffsetFaces } from '../features/combine-cut-offset.js';
import type { ClosedSweepFrameLaw } from '../brep/closed-rmf-fit.js';
import type { ClosedSweepSectionLaw } from '../brep/closed-sweep-section-law.js';
import type { RawNurbsPath } from '../features/curve-cut-pattern.js';
import type { SubdSummary } from '../features/subd.js';
import type { CadBandReport } from '../features/band-surface.js';
import type {
  BlendContinuity, BlendSurfaceReport,
  CapSurfaceMode, CapSurfaceSheetReport, ExtendBoundarySide, ExtendSurfaceMode, ExtendSurfaceReport,
  ExtrudeSurfaceSheetReport, LoftSurfaceSheetReport, NetworkSurfaceMode, NetworkSurfaceReport, OffsetSurfaceSheetReport, PatchContinuity, RailRevolveReport, RailRevolveScaleMode, ReverseSurfaceSheetReport, RevolveSurfaceSheetReport, RuledDirectionMode, RuledSurfaceReport, UnstitchSurfaceSheetReport, UntrimSurfaceMode, UntrimSurfaceSheetReport,
  SurfacePatchReport, SurfaceSweepOrientation, SweepSurfaceSheetReport, TrimKeepSide, TrimSurfaceReport,
} from './part-freeform-surface.js';
import type { BoundaryFillCellInfo, BoundaryFillSelect } from '../brep/boundary-fill.js';
import type { DecimateReport } from '../mesh/mesh-decimate.js';
import type { MeshToCadReport } from '../mesh/mesh-to-cad.js';
import type { OffsetCavityReport } from '../blend/offset-cavity.js';
import type { FilletReport } from '../blend/rolling-ball.js';
import type { FilletContinuity, FilletCornerMode } from '../blend/edge-finish.js';
import type { SideTags } from '../document/side-names.js';
import type {
  BearingFitClasses,
  BearingReport,
  BearingRow,
  BeltReport,
  BevelGearReport,
  CamLaw,
  CamReport,
  ConnectorReport,
  ConnectorRow,
  CouplingReport,
  DriveRow,
  FitTable,
  GlandPlace,
  GlandRanges,
  GlandReport,
  HookedSpringReport,
  InternalGearReport,
  KeyReport,
  KeywayReport,
  PinReport,
  PlacedBevelGear,
  PlacedInternalGear,
  PlacedThroatedWheel,
  PlacedWorm,
  PulleyReport,
  RingReport,
  ShaftReport,
  SpringReport,
  SprocketReport,
  SpurGearReport,
  SpurGearSpec,
  SpurRackReport,
  SpurRackSpec,
  ThroatedWheelReport,
  WormReport,
} from './part-parts-types.js';
import type { SectionTable } from './part-frame-types.js';
import type { RevolveInput } from '../features/revolve.js';
import type { BrepAffine } from '../brep/brep-transform.js';
import type { MassProperties } from '../brep/solid-mass.js';
import type { LoftInput, LoftSectionFrame, LoftSectionInput } from '../features/loft.js';
import type { MeshShellReport } from '../mesh/mesh-offset.js';
import type { BendTable, SheetReport } from './part-sheet-types.js';
import type {
  ThinChainSegmentInput, ThinEndCap, ThinExtrudeBooleanOp, ThinExtrudeExtent, ThinWallSide,
} from '../features/thin-extrude.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { BeadReport, EndCapReport, GussetReport, BeadJointRef, FrameAnchor, FrameMemberReport, GussetPlaced, MemberPlaced } from './part-frame-types.js';
import type { ProjectCurveMode, ProjectCurveReport } from '../features/project-curve.js';
import type { SurfaceEmbossMode, SurfaceEmbossProjection, SurfaceEmbossReport } from '../features/surface-emboss.js';
import type { FaceDomeDirection, FaceDomeReport, FaceDomeShape } from '../features/face-dome.js';
import type { CrushRibProfile, CrushRibReport } from '../features/crush-rib.js';
import type { KnurlMode, KnurlPattern, KnurlReport } from '../features/face-knurl.js';
import type { CadPartCosmeticThread, CosmeticThreadWarningCode, ThreadMode } from '../features/thread-standards.js';
import type { Curve, Point } from '../types.js';
import type { CadPartNameSignature } from './part-expect.js';
import type { CadPartDim, CadPartDimExpr, CadPartDimLinear } from './part-dim.js';
import type { EquationCurveCloseMode, EquationCurveRangeUnit } from '../sketch/equation-curve.js';

export type { CadPartDim, CadPartDimExpr, CadPartDimLinear, EquationCurveCloseMode, EquationCurveRangeUnit };
export type ThickenMode = 'sampled' | 'exact-planar' | 'exact-cylinder';
export type CadPartAxis = 'x' | 'y' | 'z';
export type CadPartPoint2 = readonly [CadPartDim, CadPartDim];
export type CadPartPoint3 = readonly [CadPartDim, CadPartDim, CadPartDim];
export type CadPartLoopSegment =
  | { readonly kind: 'line'; readonly start: CadPartPoint2; readonly end?: CadPartPoint2 }
  | { readonly kind: 'arc'; readonly start: CadPartPoint2; readonly end?: CadPartPoint2; readonly center: CadPartPoint2; readonly direction: 'ccw' | 'cw' }
  | {
      readonly kind: 'nurbs';
      readonly start: CadPartPoint2;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly CadPartPoint2[];
      readonly weights?: readonly number[];
    };
export type CadPartPathSegment =
  | { readonly kind: 'line'; readonly start: CadPartPoint2; readonly end?: CadPartPoint2 }
  | { readonly kind: 'arc'; readonly start: CadPartPoint2; readonly end?: CadPartPoint2; readonly center: CadPartPoint2; readonly direction: 'ccw' | 'cw' };
type Base = { readonly id: string };
/**
 * Where a sketch lies: its X runs along `xAxis` and its Y along normal × xAxis from `origin`, and its
 * solids grow along `normal` (both directions are unit vectors after normalising); any plane, tilted
 * ones included. A body built on a plane with a vertical axis stays upright (exact, prismatic); on any
 * other it is a general B-rep. Without a plane a sketch lies on XY at Z 0.
 */
export interface CadPartSketchPlane { readonly origin: CadPartPoint3; readonly normal: readonly [number, number, number]; readonly xAxis: readonly [number, number, number] }
/**
 * `regions`: more closed loops of material beside the profile; `holes`: closed loops cut from them (a
 * plate with windows, two bosses at once). Features define the combinations they support.
 */
/**
 * `sideTags` (R10a, D86): a stable id for each side of the outer loop (a rectangle's 4, a circle's 1, a polygon's points,
 * a loop's segments), of each region loop and of each hole loop — letters, digits, `_`, `-`, unique in the sketch.
 * With them every wall a body makes of the sketch is named `<id>.side[<tag>]` (a vertex inserted or a segment removed
 * leaves the others' names); without, by position as before (`side<i>`, `region<r>.side<i>`, `hole<h>.side<i>`).
 */
export type CadPartPlaneAlongPathSource =
  | RawNurbsPath
  | { readonly target: string; readonly edge: string };

export type CadPartCurvedFaceTarget = {
  readonly target: string;
  readonly faces: readonly string[];
};

export type CadPartPlanarTarget =
  | { readonly target: string; readonly faces: readonly string[] }
  | { readonly plane: CadPartSketchPlane }
  | { readonly planeRef: string };

export type CadPartAxisSource =
  | CadPartAxis
  | { readonly target: string; readonly edge: string }
  | { readonly origin: CadPartPoint3; readonly direction: CadPartPoint3 };

export type CadPartPointSource =
  | CadPartPoint3
  | { readonly target: string; readonly vertex: string }
  | { readonly target: string; readonly edge: string; readonly end?: 'start' | 'end' | 'mid' };

type Placed = { readonly plane?: CadPartSketchPlane; readonly planeRef?: string; readonly regions?: readonly (readonly CadPartLoopSegment[])[]; readonly holes?: readonly (readonly CadPartLoopSegment[])[]; readonly sideTags?: CadPartSideTags };
export type CadPartSideTags = SideTags;
export type CadPartFeature = Base & (
  | {
      readonly kind: 'plane-along-path';
      readonly path: CadPartPlaneAlongPathSource;
      readonly t?: number;
      readonly distance?: CadPartDim;
      readonly distanceMm?: CadPartDim;
      readonly fromEnd?: boolean;
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'tangent-plane';
      readonly source: CadPartCurvedFaceTarget;
      readonly angle?: CadPartDim;
      readonly elevation?: CadPartDim;
      readonly referencePoint?: CadPartPointSource;
      readonly parallelPlane?: CadPartPlanarTarget;
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'plane-at-angle';
      readonly axis: CadPartAxisSource;
      readonly angle: CadPartDim;
      readonly referencePlane?: CadPartPlanarTarget;
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'three-point-plane';
      readonly points: readonly [CadPartPointSource, CadPartPointSource, CadPartPointSource];
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'midplane';
      readonly a: CadPartPlanarTarget;
      readonly b: CadPartPlanarTarget;
      readonly alternate?: boolean;
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'offset-plane';
      readonly source: CadPartPlanarTarget;
      readonly offset: CadPartDim;
      readonly flip?: boolean;
    }
  | ({ readonly kind: 'sketch'; readonly profile: 'rectangle'; readonly min: CadPartPoint2; readonly max: CadPartPoint2 } & Placed)
  | ({ readonly kind: 'sketch'; readonly profile: 'circle'; readonly center: CadPartPoint2; readonly radius: CadPartDim } & Placed)
  | ({ readonly kind: 'sketch'; readonly profile: 'polygon'; readonly points: readonly CadPartPoint2[]; readonly closed?: boolean } & Placed)
  | ({ readonly kind: 'sketch'; readonly profile: 'loop'; readonly segments: readonly CadPartLoopSegment[]; readonly end?: CadPartPoint2; readonly closed?: boolean } & Placed)
  | ({ readonly kind: 'sketch'; readonly profile: 'curve'; readonly curves: readonly RawNurbsPath[]; readonly closed?: boolean } & Placed)
  | ({
      readonly kind: 'sketch';
      readonly profile: 'equation-curve';
      readonly mode: 'parametric' | 'explicit';
      readonly xExpr?: string;
      readonly yExpr: string;
      readonly tMin?: CadPartDim;
      readonly tMax?: CadPartDim;
      readonly xMin?: CadPartDim;
      readonly xMax?: CadPartDim;
      readonly rangeUnit?: EquationCurveRangeUnit;
      readonly samples?: number;
      readonly close?: EquationCurveCloseMode;
    } & Placed)
  /** Along the sketch normal (+Z) from `from` (default 0); a negative height extrudes the other way. */
  /** `draft` (degrees, |θ| < 89) leans every wall into the material away from the sketch plane. */
  | {
      readonly kind: 'extrude';
      readonly sketch: string;
      readonly height?: CadPartDim;
      readonly from?: CadPartDim;
      readonly fromObject?:
        | { readonly plane: 'xy' | 'xz' | 'yz' | CadPartSketchPlane }
        | { readonly planeRef: string }
        | { readonly constructPoint: CadPartPoint3 };
      readonly to?:
        | 'next'
        | { readonly plane: 'xy' | 'xz' | 'yz' | CadPartSketchPlane }
        | { readonly planeRef: string }
        | { readonly constructPoint: CadPartPoint3 }
        | { readonly target: string; readonly faces?: readonly string[] };
      readonly direction?: 1 | -1;
      readonly op?: 'new' | 'join' | 'cut' | 'intersect';
      readonly target?: string;
      readonly draft?: number;
      readonly thin?: {
        readonly wallThickness: CadPartDim;
        readonly wallSide?: ThinWallSide;
        readonly endCap?: ThinEndCap;
        readonly extent?: ThinExtrudeExtent;
        readonly height2?: CadPartDim;
        readonly draft2?: number;
        readonly toObject?: string | { readonly target: string; readonly faces?: readonly string[] };
        readonly op?: ThinExtrudeBooleanOp;
        readonly target?: string;
      };
    }
  /** Constant-thickness thin wall extruded from an open sketch chain, closed sketch loop, or planar NURBS curve(s). */
  | {
      readonly kind: 'thin-extrude';
      readonly sketch?: string;
      readonly curves?: readonly RawNurbsPath[];
      readonly path?: readonly CadPartPoint2[];
      readonly plane?: CadPartSketchPlane;
      readonly planeRef?: string;
      readonly closed?: boolean;
      readonly wallThickness: CadPartDim;
      readonly wallSide?: ThinWallSide;
      readonly endCap?: ThinEndCap;
      readonly extent?: ThinExtrudeExtent;
      readonly height?: CadPartDim;
      readonly height2?: CadPartDim;
      readonly from?: CadPartDim;
      readonly draft?: number;
      readonly draft2?: number;
      readonly toObject?:
        | string
        | { readonly target: string; readonly faces?: readonly string[] }
        | { readonly planeRef: string }
        | { readonly plane: CadPartSketchPlane };
      readonly op?: ThinExtrudeBooleanOp;
      readonly target?: string;
      readonly expect?: Readonly<Record<string, CadPartNameSignature>>;
    }
  /** About an axis in the sketch plane (through `origin`, along X or Y), by angle (default 360) and optional startAngle (degrees), or bounded by axis-containing construction planes / off-axis construction points. */
  | {
      readonly kind: 'revolve';
      readonly sketch: string;
      readonly axis: { readonly origin: CadPartPoint2; readonly direction: 'x' | 'y' | readonly [number, number] };
      readonly angle?: number;
      readonly startAngle?: number;
      readonly fromObject?:
        | { readonly plane: 'xy' | 'xz' | 'yz' | CadPartSketchPlane }
        | { readonly planeRef: string }
        | { readonly constructPoint: CadPartPoint3 };
      readonly to?:
        | { readonly plane: 'xy' | 'xz' | 'yz' | CadPartSketchPlane }
        | { readonly planeRef: string }
        | { readonly constructPoint: CadPartPoint3 };
      readonly direction?: 1 | -1;
    }
  | { readonly kind: 'union' | 'intersect'; readonly target: string; readonly tool: string; readonly keepTool?: boolean }
  | {
      readonly kind: 'difference';
      readonly target: string;
      readonly tool: string;
      readonly keepTool?: boolean;
      /** Signed normal clearance offset in mm (> 0 expands tool outward for clearance, < 0 shrinks tool for press-fit, #3867). */
      readonly offset?: CadPartDim;
      /** Faces to offset on each tool body: `'all'` (default) or `'selected'` (#3867). */
      readonly offsetFaces?: CombineCutOffsetFaces;
      /** Target face names when `offsetFaces === 'selected'` (#3867). */
      readonly facesToOffset?: readonly string[];
      /** Edge treatment between two offset faces: `'sharp'` (default) or `'round'` (#3867). */
      readonly offsetEdges?: CombineCutOffsetEdges;
      /** Rounding radius in mm when `offsetEdges === 'round'` (defaults to `Math.abs(offset)`, #3867). */
      readonly roundRadius?: CadPartDim;
    }
  /** Add a world-axis-aligned rectangular rib to one straight-sided upright solid; actual overlap and added material must both have positive volume. */
  | { readonly kind: 'rib'; readonly target: string; readonly min: CadPartPoint3; readonly max: CadPartPoint3 }
  /** Injection-molded stand-off mounting boss on a planar face with pilot hole, optional draft (degrees), and radial stiffening ribs (#1195). */
  | { readonly kind: 'mounting-boss'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly outerDiameter: CadPartDim; readonly height: CadPartDim; readonly holeDiameter?: CadPartDim; readonly holeDepth?: CadPartDim; readonly draft?: number; readonly ribCount?: number; readonly ribThickness?: CadPartDim; readonly ribHeight?: CadPartDim; readonly ribLength?: CadPartDim; readonly ribAngle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Stepped mating lip or rabbet groove around the open rim of a shelled enclosure half (#1195). */
  | { readonly kind: 'lip-groove'; readonly target: string; readonly face: string; readonly lipHeight: CadPartDim; readonly lipThickness: CadPartDim; readonly clearance?: CadPartDim; readonly side?: 'outer' | 'inner'; readonly mode?: 'lip' | 'groove'; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Tapered cantilever snap-fit hook with undercut barb, entry lead-in ramp, and retention ledge (angles in degrees, #1195). */
  | { readonly kind: 'snap-fit'; readonly target: string; readonly face: string; readonly position: CadPartPoint2; readonly direction?: number; readonly baseThickness: CadPartDim; readonly tipThickness: CadPartDim; readonly beamLength: CadPartDim; readonly width: CadPartDim; readonly hookUndercut: CadPartDim; readonly entryAngle?: number; readonly retentionAngle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Mating snap-fit catch pocket, through-wall window, or raised bridge loop on a planar enclosure wall (#2797). */
  | { readonly kind: 'snap-groove'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'pocket' | 'window' | 'loop'; readonly width: CadPartDim; readonly height: CadPartDim; readonly depth?: CadPartDim; readonly wallThickness?: CadPartDim; readonly leadIn?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Wall-mount keyhole hanging slot (circular screw-head entry bore + narrow locking slot + optional stepped head clearance undercut, #2814). */
  | { readonly kind: 'keyhole-slot'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'through' | 'stepped'; readonly headDiameter: CadPartDim; readonly neckWidth: CadPartDim; readonly slotLength: CadPartDim; readonly depth?: CadPartDim; readonly ledgeThickness?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Captive hex-nut retention trap (drop-in hex counterbore or side-entry captive nut slide slot + coaxial bolt bore, #2843). */
  | { readonly kind: 'captive-nut-slot'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly entry?: 'top' | 'side'; readonly acrossFlats: CadPartDim; readonly nutDepth: CadPartDim; readonly boltDiameter?: CadPartDim; readonly seatDepth?: CadPartDim; readonly slotLength?: CadPartDim; readonly depth?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Anti-rotation bulkhead panel cutout (Double-D, D-flat, or keyed bore with optional twin mounting holes) (#2915). */
  | { readonly kind: 'panel-cutout'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'double-d' | 'd-flat' | 'keyed'; readonly diameter: CadPartDim; readonly flatSpan?: CadPartDim; readonly keyWidth?: CadPartDim; readonly keyDepth?: CadPartDim; readonly mountHoleDiameter?: CadPartDim; readonly mountHoleSpacing?: CadPartDim; readonly depth?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Bulkhead cable grommet & anti-chafe strain-relief pass-through (round, stadium slot, or twin cable) with optional recessed flange seat & raised guide collar (#2947). */
  | { readonly kind: 'cable-grommet'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'round' | 'slot' | 'twin'; readonly boreDiameter: CadPartDim; readonly span?: CadPartDim; readonly flangeDiameter?: CadPartDim; readonly flangeDepth?: CadPartDim; readonly collarHeight?: CadPartDim; readonly collarWall?: CadPartDim; readonly depth?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Parametric cooling vent/grill cutout pattern (linear slots, honeycomb hex, or radial arcs) bounded by a sketch or explicit region (#1195). */
  | { readonly kind: 'vent'; readonly target: string; readonly face: string; readonly sketch?: string; readonly boundary?: 'rectangle' | 'circle'; readonly center?: CadPartPoint2; readonly width?: CadPartDim; readonly height?: CadPartDim; readonly pattern: 'linear' | 'honeycomb' | 'radial'; readonly rimWidth?: CadPartDim; readonly sparWidth: CadPartDim; readonly slotWidth: CadPartDim; readonly depth?: CadPartDim; readonly angle?: number; readonly spokeCount?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Parametric internal stiffening rib network (grid, cross, diagonal, or radial) clipped to a planar face boundary with optional draft (#2509). */
  | { readonly kind: 'web'; readonly target: string; readonly face: string; readonly pattern: 'grid' | 'cross' | 'diagonal' | 'radial'; readonly rows?: number; readonly columns?: number; readonly spokeCount?: number; readonly ribThickness: CadPartDim; readonly height: CadPartDim; readonly draft?: number; readonly margin?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Injection-molded raised, recessed, or stepped flat mounting pad/rest on a planar enclosure wall (#2729). */
  | { readonly kind: 'plastic-rest'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly shape?: 'rectangle' | 'stadium' | 'circle'; readonly mode?: 'raised' | 'recessed' | 'stepped'; readonly width: CadPartDim; readonly length?: CadPartDim; readonly height: CadPartDim; readonly cornerRadius?: CadPartDim; readonly angle?: number; readonly draft?: number; readonly rimWidth?: CadPartDim; readonly recessDepth?: CadPartDim; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Compliant kerf-bend living hinge slit array cut through or into a planar wall (#2776). */
  | { readonly kind: 'living-hinge'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly pattern?: 'staggered' | 'straight' | 'lattice'; readonly hingeLength: CadPartDim; readonly hingeWidth: CadPartDim; readonly slitWidth: CadPartDim; readonly slitPitch: CadPartDim; readonly bridgeWidth: CadPartDim; readonly depth?: CadPartDim; readonly angle?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Parametric raised/cut Cell Grid tool for knurls, grip pads, custom sketch lattices, and boundary-trimmed perforation grids (#1337, #3861). */
  | {
      readonly kind: 'cell-grid';
      readonly target: string;
      readonly face: string;
      readonly mode: 'raised' | 'cut';
      readonly cellShape: 'diamond' | 'hex' | 'square' | 'circle' | 'sketch';
      readonly cellSketch?: string;
      readonly pitch?: CadPartDim;
      readonly pitchX?: CadPartDim;
      readonly pitchY?: CadPartDim;
      readonly cellSize?: CadPartDim;
      readonly wallWidth?: CadPartDim;
      readonly ribWidth?: CadPartDim;
      readonly web?: CadPartDim;
      readonly stagger?: number;
      readonly cellAngle?: number;
      readonly flip?: boolean;
      readonly cellOrigin?: CadPartPoint2;
      readonly clip?: 'whole' | 'free';
      readonly minClippedAreaRatio?: number;
      readonly depth?: CadPartDim;
      readonly through?: boolean;
      readonly draft?: number;
      readonly margin?: CadPartDim;
      readonly angle?: number;
      readonly sketch?: string;
      readonly boundary?: 'rectangle' | 'circle';
      readonly center?: CadPartPoint2;
      readonly width?: CadPartDim;
      readonly height?: CadPartDim;
      readonly maxCells?: number;
      readonly expect?: Readonly<Record<string, CadPartNameSignature>>;
    }
  /** A supported XY rectangle raised above or recessed below the top of one straight-sided, single-slab upright solid. Depth is positive world mm, below the body's height. */
  | { readonly kind: 'rectangular-relief'; readonly target: string; readonly min: CadPartPoint2; readonly max: CadPartPoint2; readonly depth: CadPartDim; readonly mode: 'emboss' | 'engrave' }
  /** Line-only XY components strictly inside exactly one +Z cap in `faces`. `clearance` adds to the existing linear policy (default 0); only engrave depth must remain below slab thickness. */
  | { readonly kind: 'profile-relief'; readonly target: string; readonly faces: readonly string[]; readonly sketches: readonly string[]; readonly depth: CadPartDim; readonly mode: 'emboss' | 'engrave'; readonly clearance?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** One rectangle in original native UV, first +Y wall quarter; height must equal the source radius. Mass is over its certified closed radial reference. */
  | { readonly kind: 'cylindrical-wrap'; readonly target: string; readonly faces: readonly string[]; readonly rectangle: { readonly u: readonly [number, number]; readonly v: readonly [number, number] }; readonly height: CadPartDim; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /**
   * A full round (a face fillet): each named face — planar, facing +Z, an axis-aligned rectangle — becomes a half
   * cylinder tangent to its two sides along `along` (default: each face's longer side), of radius half its width
   * across. The sides must drop at least that radius and nothing may stand above the face: the material taken is
   * checked against L·W²(4 − π)/8. The round faces are named `<id>.round<k>`.
   */
  | { readonly kind: 'full-round'; readonly target: string; readonly faces: readonly string[]; readonly along?: 'x' | 'y'; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /**
   * A modelled ISO metric thread (`hand` right, the default, or left; helical B-spline faces `<id>.thread#k`) cut on one whole cylindrical face
   * of the target, any axis: from the `end` ('+': the end further along the axis, its largest component positive;
   * default) over `length` (default the face). A hole is its tap drill: `diameter` (the nominal) is then required, the
   * hole filled over the length and the thread cut, one pitch past an open end, its profile `clearance` (default
   * 0.04 mm, a modelled nut's) clear of a bolt's of the same size. A shaft's thread has the face's
   * diameter: the face is cut to a core of d/2 − 0.8·pitch and the thread joined, ending `relief` (default one pitch)
   * short of an end that is not a flat free end (a shoulder, a chamfer, the face going on). Each step's volume is
   * checked, so material in the way (a thin wall, a key) refuses rather than builds.
   */
  | {
    readonly kind: 'face-thread';
    readonly target: string;
    readonly face: string;
    /** Optional mode: `'modeled'` (default) cuts physical 3D helix; `'cosmetic'` attaches zero-geometry standard metadata (#3858). */
    readonly mode?: ThreadMode;
    /** Optional standard thread designation (e.g. `"M8x1.25-6H"`, `"1/4-20 UNC-2B"`, `"G1/4"`, `"1/2-14 NPT"`). */
    readonly designation?: string;
    /** Thread pitch in mm (optional when `designation` is provided). */
    readonly pitch?: CadPartDim;
    readonly diameter?: CadPartDim;
    readonly length?: CadPartDim;
    readonly end?: '+' | '-';
    readonly relief?: CadPartDim;
    readonly clearance?: CadPartDim;
    readonly hand?: 'right' | 'left';
    readonly flankAngle?: CadPartDim;
    readonly toleranceClass?: string;
    readonly startOffset?: CadPartDim;
  }
  /** Convex or concave spherical/elliptical dome cap on a planar solid face (#2815). */
  | {
    readonly kind: 'face-dome';
    readonly target: string;
    readonly face: string;
    readonly height?: CadPartDim;
    readonly shape?: FaceDomeShape;
    readonly direction?: FaceDomeDirection;
    readonly inset?: CadPartDim;
    readonly continuous?: boolean;
  }
  /** Press-fit bore crush ribs equally spaced inside an internal cylindrical bore (#2808). */
  | {
    readonly kind: 'crush-rib';
    readonly target: string;
    readonly face: string;
    readonly count?: number;
    readonly profile?: CrushRibProfile;
    readonly height?: CadPartDim;
    readonly width?: CadPartDim;
    readonly leadIn?: CadPartDim;
    readonly length?: CadPartDim;
    readonly startOffset?: CadPartDim;
    readonly angle?: number;
    readonly end?: '+' | '-';
  }
  /** DIN 82 machined cylindrical knurling (diamond, straight, or diagonal helical) on an external round face (#2802). */
  | {
    readonly kind: 'face-knurl';
    readonly target: string;
    readonly face: string;
    readonly pattern?: KnurlPattern;
    readonly mode?: KnurlMode;
    readonly count?: number;
    readonly depth?: CadPartDim;
    readonly helixAngle?: number;
    readonly length?: CadPartDim;
    readonly startOffset?: CadPartDim;
    readonly end?: '+' | '-';
  }
  /**
   * A face fillet of constant `radius` between two planar faces that need not touch (a step, a chamfer or a groove
   * between them is replaced): the round tangent to both, along their planes' meeting line, over the length both run
   * beside it. A planar face and a whole cylinder square to it (a boss, a rim, a hole's edge) take the round revolved
   * about the cylinder's axis; the plane must then hold the tangent circle and the cylinder the tangent height. A plane
   * along a cylinder's axis, or two parallel cylinders, take the round extruded along it, at every corner they make;
   * cones, spheres and tori with planes and cylinders turning about one axis take it revolved. Other pairs go to the
   * rolling ball (the edge fillet): faces that meet by every edge they share; faces apart (planes and surfaces of
   * revolution) with the corner between them restored first — anything within 3r of both on its side replaced. At an inside corner the round is joined, at an outside one cut. Each face must hold its tangent line
   * there (its edges straight); the material joined or cut is checked. The round face is `<id>.round`.
   */
  | { readonly kind: 'face-fillet'; readonly target: string; readonly faces: readonly [string, string]; readonly radius: CadPartDim }
  /**
   * A hole along `axis` (default z) through the target, or `depth` deep from its `side` (default max:
   * the top for z). `center` is in the other two coordinates in order: z → [x, y], x → [y, z], y → [x, z].
   * `face` (D148): the planar face it is drilled into, by name — the depth and the countersink measured from that face's
   * plane rather than the target's extreme on `side` (a boss's top inside a shell); its normal along ±axis gives the side.
   */
  | {
      readonly kind: 'hole';
      readonly target: string;
      readonly center: CadPartPoint2;
      readonly radius: CadPartDim;
      readonly depth?: CadPartDim;
      readonly axis?: CadPartAxis;
      readonly side?: 'min' | 'max';
      /** A near-side counterbore (wider than the hole). */
      readonly counterbore?: { readonly diameter: CadPartDim; readonly depth: CadPartDim };
      /** A countersink (default 90°): its diameter at the face (wider than the hole). */
      readonly countersink?: CadPartDim;
      /** Countersink included angle in degrees (default 90; e.g. 82 ANSI, 90 ISO, 100 aerospace). */
      readonly countersinkAngle?: CadPartDim;
      readonly face?: string;
      readonly plane?: CadPartSketchPlane;
      readonly planeRef?: string;
      /** Start surface or construction point along the hole axis. */
      readonly fromObject?:
        | { readonly plane: 'xy' | 'xz' | 'yz' | CadPartSketchPlane }
        | { readonly planeRef: string }
        | { readonly constructPoint: CadPartPoint3 };
      /** Termination condition: through-all, construction plane, or construction point. */
      readonly to?:
        | 'through'
        | { readonly plane: 'xy' | 'xz' | 'yz' | CadPartSketchPlane }
        | { readonly planeRef: string }
        | { readonly constructPoint: CadPartPoint3 };
      /** Far-side seat cut in reverse from the final exit face on through holes (`'same'` mirrors the near-side seat). */
      readonly far?:
        | 'same'
        | { readonly type: 'counterbore'; readonly diameter: CadPartDim; readonly depth: CadPartDim }
        | { readonly type: 'countersink'; readonly diameter: CadPartDim; readonly angle?: CadPartDim };
    }
  /** Fixed 118° point below the required full-diameter depth, strictly blind in an original rectangular stock. */
  | { readonly kind: 'blind-drill-hole'; readonly target: string; readonly center: CadPartPoint2; readonly radius: CadPartDim; readonly depth: CadPartDim; readonly face: string; readonly pointAngle?: number }
  | { readonly kind: 'translate'; readonly target: string; readonly offset: CadPartPoint3 }
  /** About an axis through `pivot` (default the origin) by any angle; off quarter turns about X or Y the body leaves the upright family. */
  | { readonly kind: 'rotate'; readonly target: string; readonly axis: CadPartAxis; readonly angle: CadPartDim; readonly pivot?: CadPartPoint3 }
  /** Mirror in a coordinate plane through the origin or an arbitrary `{ origin, normal }` plane; `keep` also keeps the original (one body). */
  | { readonly kind: 'mirror'; readonly target: string; readonly plane: 'xy' | 'xz' | 'yz' | { readonly origin: CadPartPoint3; readonly normal: CadPartPoint3 }; readonly keep?: boolean }
  | { readonly kind: 'scale'; readonly target: string; readonly factor: CadPartDim; readonly scaleX?: CadPartDim; readonly scaleY?: CadPartDim; readonly scaleZ?: CadPartDim; readonly pivot?: CadPartPoint3 }
  /** `count` copies (the original included) joined into one body, or kept as separate bodies when `result === 'separate'`. */
  | { readonly kind: 'linear-pattern'; readonly target: string; readonly axis: CadPartAxis; readonly spacing: CadPartDim; readonly count: number; readonly result?: 'one' | 'separate' }
  /** Repeat an active difference tool, or an original rectangular difference's tool across a contiguous chain of same-stock rectangular cuts via source; count includes the original cut. */
  | { readonly kind: 'linear-feature-pattern'; readonly target: string; readonly source?: string; readonly axis: CadPartAxis; readonly spacing: CadPartDim; readonly count: number }
  /** Repeat an active difference tool, or an original rectangular difference's tool across a contiguous chain of same-stock rectangular cuts via source; both counts include the original cut. */
  | { readonly kind: 'rectangular-feature-pattern'; readonly target: string; readonly source?: string; readonly axis: CadPartAxis; readonly spacing: CadPartDim; readonly count: number; readonly axis2: CadPartAxis; readonly spacing2: CadPartDim; readonly count2: number }
  /** Repeat the current rectangular CUT tool or one across a contiguous chain of same-stock rectangular cuts on a finite XY grid masked by an inline reference-point region. */
  | { readonly kind: 'fill-feature-pattern'; readonly target: string; readonly source?: string; readonly region: FillFeaturePatternRegion; readonly anchor: readonly [number, number]; readonly spacing: CadPartDim; readonly count: number; readonly spacing2: CadPartDim; readonly count2: number }
  /** Repeat a difference's tool, or an original rectangular tool across a contiguous chain of same-stock rectangular cuts via source, with fixed orientation on an admitted open path. */
  | { readonly kind: 'curve-feature-pattern'; readonly target: string; readonly source?: string; readonly path: RawNurbsPath; readonly spacing: CadPartDim; readonly count: number }
  /** Repeat a body along any 2D/3D NURBS curve chain or B-rep edge chain with RMF follow-tangent, keep-orientation, or surface-normal alignment and optional bank twist. */
  | {
      readonly kind: 'curve-body-pattern';
      readonly target: string;
      readonly path?: RawNurbsPath | readonly RawNurbsPath[];
      readonly edgeRef?: { readonly target: string; readonly edges: readonly string[]; readonly face?: string };
      readonly spacingMode: 'count' | 'spacing' | 'ratios';
      readonly count?: number;
      readonly spacing?: CadPartDim;
      readonly ratios?: readonly number[];
      readonly startOffset?: CadPartDim;
      readonly endOffset?: CadPartDim;
      readonly orientation: 'follow-tangent' | 'keep-orientation' | 'surface-normal';
      /** Twist angle about the local curve tangent, in degrees. */
      readonly bank?: number;
      readonly referenceNormal?: CadPartPoint3;
      readonly anchor?: 'center' | 'origin' | 'relative';
      readonly result?: 'one' | 'separate';
    }
  /** Copies k·angle about the axis through `pivot` (about X or Y: multiples of 90°). */
  | { readonly kind: 'circular-pattern'; readonly target: string; readonly axis: CadPartAxis; readonly angle: number; readonly count: number; readonly pivot?: CadPartPoint3 }
  /**
   * Parts /0 (below `at`) and /1 (above): across the plane `axis` = at, or with `normal` (any direction,
   * not necessarily unit) across the plane normal·p = at — x + y = at for [1, 1, 0], a mitre.
   */
  | { readonly kind: 'split'; readonly target: string; readonly axis?: CadPartAxis; readonly normal?: CadPartPoint3; readonly at: CadPartDim; readonly outputSide?: 'both' | 'negative' | 'positive' }
  | { readonly kind: 'carve-views'; readonly views: readonly string[]; readonly autoAlignCenters?: boolean; readonly extrusionMarginMM?: CadPartDim; readonly softFilletRadius?: CadPartDim }
  /**
   * The sketch's profile swept along a path through its centroid, from the sketch plane up +Z: straight
   * runs and bends of a radius (to the path) towards ±X or ±Y (as a pipe is bent), each from where the
   * last ended.
   */
  | { readonly kind: 'sweep'; readonly sketch: string; readonly path: readonly CadPartSweepStep[] }
  /**
   * A ruled loft through sketches placed at increasing heights: each section's edges joined by straight
   * rulings to the next one's (edge counts are evened out by halving the longest edges). Faces
   * `${id}.bottom`, `.top`, `.side${i}` (two sections) or `.s${k}.side${i}`. `smooth` (three or more
   * sections): one smooth side per edge through them all (C1), named `.side${i}`.
   */
  /** Two world frames: admitted convex polygon or circle/ellipse conic correspondence. */
  | { readonly kind: 'loft'; readonly sections: readonly CadPartLoftSection[]; readonly smooth?: boolean; readonly guide?: LoftInput['guide']; readonly guides?: LoftInput['guides'] }
  /**
   * A body read from a STEP file (its text); its faces keep their names, prefixed `${id}.`. `each`: every
   * solid of the file is its own part (`id/k`, in file order) instead of one body holding them all.
   */
  | { readonly kind: 'import'; readonly step: string; readonly each?: boolean }
  /**
   * A frozen direct-edit base body (`Remove History`): preserves an exact evaluated B-rep (topology, surfaces,
   * curves, persistent face/edge names, analytic descriptors, lineage, and units) without upstream history.
   */
  | { readonly kind: 'base-feature'; readonly name?: string; readonly brep: Brep; readonly units?: 'mm' }
  /**
   * A closed triangle mesh (an STL or OBJ file's, in mm): `positions` x, y, z per vertex, `indices` three a
   * triangle. `representation: 'facets'` (new imports, F0): facet faces, the mesh grouped into regions named
   * `${id}.region${k}`. Absent (or 'planar', documents made before F0): a planar solid, triangles flat against
   * each other one face, named `${id}.facet${k}` — kept so old documents' names resolve.
   */
  /**
   * `each` (with facets): every closed piece of the mesh a part of its own (`id/j`), its faces `${id}.part${j}.region${k}`.
   * `positions` and `indices` may be typed arrays (Float64Array or Float32Array; Uint32Array): taken as they are —
   * not copied, frozen or written into the reuse key (hashed once per array); never changed after they are passed.
   */
  /**
   * `open` (facets): an open mesh taken as a sheet body (what repair could not close: no volume, no Booleans), never
   * assumed. `groups`: per triangle, the repair fill patch it belongs to (≥ 0, its own faces `….fill<k>.region<f>`) or −1.
   */
  | { readonly kind: 'mesh'; readonly positions: readonly number[] | Float64Array | Float32Array; readonly indices: readonly number[] | Uint32Array; readonly representation?: 'facets' | 'planar'; readonly each?: boolean; readonly open?: boolean; readonly groups?: readonly number[] | Int32Array }
  /**
   * Convert a closed triangle mesh (either an upstream `target` body or inline `positions`/`indices`)
   * into an editable analytic B-rep solid with recognized planes, cylinders, cones, and spheres.
   */
  | {
      readonly kind: 'convert-mesh-to-cad';
      readonly target?: string;
      readonly positions?: readonly number[] | Float64Array | Float32Array;
      readonly indices?: readonly number[] | Uint32Array;
      readonly planarAngle?: number;
      readonly smoothAngle?: number;
      readonly residualTolerance?: number;
      readonly keepUnrecognizedFacets?: boolean;
    }
  /**
   * Slice a triangle mesh or solid with a plane and fit closed 2D sketch lines, arcs, and circles
   * usable immediately by downstream `extrude` and `revolve` features.
   */
  | {
      readonly kind: 'fit-mesh-section';
      readonly target?: string;
      readonly positions?: readonly number[] | Float64Array | Float32Array;
      readonly indices?: readonly number[] | Uint32Array;
      readonly plane?: 'xy' | 'xz' | 'yz' | CadPartSketchPlane;
      readonly planeRef?: string;
      readonly offset?: CadPartDim;
      readonly lineTolerance?: number;
      readonly arcTolerance?: number;
      readonly minCircleVertices?: number;
    }
  /**
   * A modelled ISO metric thread (faceted helix, one solid with no Boolean): a rod of `length` below
   * `seat` on the axis through `center`; with `hex`, a hex head bolt (head above the seat), or with
   * `hex.internal` a hex nut above the seat threaded through.
   */
  /**
   * The sketch's profile swept along a curve (any NURBS path in mm): its middle starts on the path's
   * start, square to it, carried along without twisting; the ends capped; holes run through. Faceted by
   * default. The `exact` mode sweeps one closed line-and-arc outline along one circular arc from 30° to
   * 120°. The path must use one rational quadratic span or two spans on the same circle.
   * The outline must clear the bend axis and may contain one strictly interior circular hole.
   * The `exact-straight` mode sweeps one closed line-and-arc profile along a single straight segment.
   * The outer profile's area centroid starts at the first path point. One interior circular hole is allowed.
   */
  | { readonly kind: 'sweep-curve'; readonly sketch: string; readonly path?: RawNurbsPath; readonly pathCurve?: string; readonly guide?: RawNurbsPath; readonly sectionLaw?: ClosedSweepSectionLaw; readonly frameLaw?: ClosedSweepFrameLaw; readonly mode?: 'exact' | 'exact-straight' }
  /**
   * Project 2D sketch or explicit NURBS curve(s) onto one or more faces of a body (read, never consumed)
   * along a direction vector (default: sketch plane normal) or by closest-point normal projection,
   * producing associative 3D NURBS curves riding on the target surfaces.
   */
  | { readonly kind: 'project-curve'; readonly target: string; readonly faces: readonly string[]; readonly sketch?: string; readonly curves?: readonly RawNurbsPath[]; readonly mode: ProjectCurveMode; readonly direction?: CadPartPoint3; readonly trimToFace?: boolean; readonly tolerance?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /**
   * Conformal surface emboss, deboss, or split-face of one or more closed 2D sketch profiles onto
   * analytic curved faces (cylinder, cone, sphere, torus) or freeform NURBS / loft / SubD faces.
   */
  | { readonly kind: 'surface-emboss'; readonly target: string; readonly faces?: readonly string[]; readonly sketch?: string; readonly sketches?: readonly string[]; readonly mode: SurfaceEmbossMode; readonly depth?: CadPartDim; readonly projection?: SurfaceEmbossProjection; readonly direction?: CadPartPoint3; readonly tolerance?: number; readonly tangentChain?: boolean; readonly offsetX?: number; readonly offsetY?: number; readonly rotation?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /**
   * Draft (taper) on chosen side faces along the signed `pull` axis (default: positive Z). Each planar side
   * face turns about its line on the neutral plane by `angle` degrees: positive leans into the material,
   * negative out. `neutral` is the world coordinate in mm along that axis (default: the body's minimum
   * for a positive pull, maximum for a negative pull).
   * The faces are selected by name.
   */
  | { readonly kind: 'draft'; readonly target: string; readonly faces: readonly string[]; readonly angle: number;
    /** Optional second draft angle (degrees) for two-sided / symmetric parting-plane draft along `-pull` from `neutral`. */
    readonly angle2?: number;
    readonly pull?: CadPartAxis | '-x' | '-y' | '-z' | CadPartPoint3; readonly neutral?: CadPartDim;
    /** Original edge shared by the moving face and pull-start face. Explicit pull stays a world axis.
     * An original upright convex polygon extrusion admits one side and an original cap edge with z/-z pull.
     * With pull omitted, an original stock's authored Move/Rotate chain (at least one Rotate) derives the
     * pull from that edge's other original support; polygon stock requires an original cap edge. */
    readonly hingeEdge?: string; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Move a named end cap of a rectangular taper in its outward direction and continue its original side planes. */
  | { readonly kind: 'offset-face'; readonly target: string; readonly face: string; readonly distance: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Replace a supported planar face with a tilted plane and keep the remaining supports. */
  | { readonly kind: 'replace-face'; readonly target: string; readonly face: string; readonly plane: { readonly origin: Point; readonly normal: Point }; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Heal a sole circular through bore, fillet, chamfer, or (with `generalized: true`) general face set via `deleteFacesAndHeal` (#3619). */
  | {
      readonly kind: 'delete-face';
      readonly target: string;
      readonly face: string;
      readonly faces?: readonly string[];
      readonly generalized?: boolean;
      readonly expandCoaxial?: boolean;
      readonly expect?: Readonly<Record<string, CadPartNameSignature>>;
    }
  /** Translate, rotate, normal-offset, or directly resize cylindrical solid faces, re-intersecting adjacent faces cleanly. */
  | {
    readonly kind: 'transform-face';
    readonly target: string;
    readonly faces: readonly string[];
    readonly mode: 'translate' | 'rotate' | 'normal-offset' | 'resize-cylinder';
    readonly distance?: CadPartDim;
    readonly offset?: CadPartPoint3;
    readonly pivot?: CadPartPoint3;
    readonly axis?: CadPartPoint3 | CadPartAxis;
    readonly angle?: CadPartDim;
    readonly radius?: CadPartDim;
    readonly expect?: Readonly<Record<string, CadPartNameSignature>>;
  }
  /**
   * D149: one face of a part split along NURBS curves lying on it (`curves`, mm), or along its isocline n·d = 0 for the pull
   * `pull`; the face by name (a base name naming one face). The pieces are named `<face>#1`, `<face>#2` … (an isocline's +
   * side first), or by `names`; every other face, its name and the volume are kept.
   */
  | { readonly kind: 'split-face'; readonly target: string; readonly face: string; readonly curves?: readonly { readonly degree: number; readonly knots: readonly number[]; readonly controlPoints: readonly (readonly [number, number, number])[]; readonly weights: readonly number[] }[]; readonly projectedCurve?: string; readonly pull?: CadPartPoint3; readonly names?: readonly string[] }
  /** An open NURBS surface thickened into a solid: `thickness` along its normal (or against it, or half each way). Faceted. */
  | { readonly kind: 'thicken'; readonly surface?: { readonly degreeU: number; readonly degreeV: number; readonly knotsU: readonly number[]; readonly knotsV: readonly number[]; readonly controlPoints: readonly (readonly (readonly [number, number, number])[])[]; readonly weights: readonly (readonly number[])[] }; readonly target?: string; readonly thickness: CadPartDim; readonly side?: 'normal' | 'reverse' | 'both'; readonly mode?: ThickenMode }
  /**
   * B2: a ruled band surface between two edge chains of earlier bodies (read, never consumed): `a` and `b` each name a body (`target`,
   * `id` or `id/k`) and its edges by name (up to 32, pick order). One open chain or one closed loop on each side, paired piece by
   * piece (equal counts) or by normalized length, joined by exact ruled NURBS patches `${id}.band<k>` into one sheet body (output
   * `band` report). `flip` runs B the other way. `expect` is each name's signature when stored (checked as a fillet's is).
   */
  | { readonly kind: 'band-surface'; readonly a: { readonly target: string; readonly edges: readonly string[] }; readonly b: { readonly target: string; readonly edges: readonly string[] }; readonly flip?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'blend-surface'; readonly a: { readonly target: string; readonly edges: readonly string[]; readonly face?: string }; readonly b: { readonly target: string; readonly edges: readonly string[]; readonly face?: string }; readonly continuity?: BlendContinuity; readonly bulge1?: number; readonly bulge2?: number; readonly flipA?: boolean; readonly flipB?: boolean; readonly reverse?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'network-surface'; readonly uCurves?: readonly Curve[]; readonly vCurves?: readonly Curve[]; readonly uSides?: readonly { readonly target: string; readonly edges: readonly string[] }[]; readonly vSides?: readonly { readonly target: string; readonly edges: readonly string[] }[]; readonly intersectionTolerance?: number; readonly width?: CadPartDim; readonly depth?: CadPartDim; readonly uCrown?: CadPartDim; readonly vCrown?: CadPartDim; readonly centerHeight?: CadPartDim; readonly twist?: number; readonly origin?: Point; readonly xAxis?: Point; readonly normal?: Point; readonly mode?: NetworkSurfaceMode; readonly uSamples?: number; readonly vSamples?: number; readonly flip?: boolean }
  | { readonly kind: 'surface-patch'; readonly sides?: readonly { readonly target: string; readonly edges: readonly string[]; readonly face?: string }[]; readonly curves?: readonly Curve[]; readonly continuity?: PatchContinuity; readonly bulge?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'surface-extrude'; readonly sketch: string; readonly distance: CadPartDim; readonly direction?: 'one' | 'symmetric' | 'two'; readonly distance2?: CadPartDim; readonly draftAngle?: number; readonly flip?: boolean }
  | { readonly kind: 'surface-revolve'; readonly sketch: string; readonly axis?: { readonly origin: CadPartPoint2; readonly direction: 'x' | 'y' | readonly [number, number] }; readonly angle?: number; readonly direction?: 'one' | 'symmetric' | 'two'; readonly angle2?: number; readonly flip?: boolean }
  | { readonly kind: 'rail-revolve'; readonly profile: string; readonly rail: string; readonly axis?: { readonly origin: CadPartPoint2; readonly direction: 'x' | 'y' | readonly [number, number] } | { readonly origin: readonly [CadPartDim, CadPartDim, CadPartDim]; readonly direction: readonly [number, number, number] }; readonly scaleMode?: RailRevolveScaleMode; readonly referenceRadius?: CadPartDim; readonly capEnds?: boolean; readonly solid?: boolean }
  | { readonly kind: 'surface-loft'; readonly sections: readonly string[]; readonly smooth?: boolean; readonly closed?: boolean }
  | { readonly kind: 'surface-sweep'; readonly profile: string; readonly path: string; readonly orientation?: SurfaceSweepOrientation; readonly twistAngle?: number; readonly endScale?: number }
  | { readonly kind: 'cap-surface'; readonly target: string; readonly mode?: CapSurfaceMode }
  | { readonly kind: 'reverse-surface'; readonly target: string }
  | { readonly kind: 'unstitch-surface'; readonly target: string; readonly faces?: readonly string[] }
  | { readonly kind: 'untrim-surface'; readonly target: string; readonly faces?: readonly string[]; readonly mode?: UntrimSurfaceMode; readonly keepParent?: boolean }
  | { readonly kind: 'offset-surface'; readonly target: string; readonly faces: readonly string[]; readonly distance: CadPartDim; readonly flip?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'ruled-surface'; readonly target?: string; readonly edges?: readonly string[]; readonly curves?: readonly Curve[]; readonly referenceFace?: string; readonly referenceNormal?: Point; readonly directionMode?: RuledDirectionMode; readonly length: CadPartDim; readonly draftAngle?: number; readonly direction?: Point; readonly flip?: boolean; readonly cornerMode?: 'miter' | 'split'; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'trim-surface'; readonly target: string; readonly tool: { readonly kind: 'plane'; readonly origin: Point; readonly normal: Point } | { readonly kind: 'target'; readonly target: string } | { readonly kind: 'curves'; readonly curves: readonly Curve[] }; readonly keep?: TrimKeepSide }
  | { readonly kind: 'extend-surface'; readonly target: string; readonly edges?: readonly string[]; readonly side?: ExtendBoundarySide; readonly distance: CadPartDim; readonly mode?: ExtendSurfaceMode; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'boundary-fill'; readonly tools: readonly ({ readonly kind: 'target'; readonly target: string } | { readonly kind: 'plane'; readonly origin: Point; readonly normal: Point; readonly id?: string })[]; readonly select?: BoundaryFillSelect; readonly consume?: boolean }
  /**
   * Open NURBS surfaces sewn into one closed solid along their natural edges (each edge shared by exactly
   * two of them within `tolerance` mm); the faces keep their exact surfaces.
   */
  /**
   * SD1 (R5): a SubD cage — faces counter-clockwise from outside, optional infinitely sharp creases — as its limit
   * surface (OpenSubdiv rules; boundary edges and corners interpolated): bicubic B-spline faces `${id}.patch<k>`, a
   * solid when the cage is closed, a sheet when it has a boundary. SD2 (R7): with extraordinary vertices, n-gons or
   * darts, one or two Catmull–Clark steps, exact faces `${id}.patch<label>` away from them and G1 caps
   * `${id}.cap<label>` at them.
   */
  | { readonly kind: 'subd'; readonly cage: { readonly positions: readonly number[] | Float64Array; readonly faces: readonly (readonly number[])[]; readonly creases?: readonly (readonly [number, number])[]; readonly weightedCreases?: readonly { readonly edge: readonly [number, number]; readonly sharpness: number }[] }; readonly steps?: 1 | 2 }
  | { readonly kind: 'sew'; readonly surfaces?: readonly { readonly degreeU: number; readonly degreeV: number; readonly knotsU: readonly number[]; readonly knotsV: readonly number[]; readonly controlPoints: readonly (readonly (readonly [number, number, number])[])[]; readonly weights: readonly (readonly number[])[] }[]; readonly targets?: readonly string[]; readonly tolerance?: number }
  /**
   * R6a (issue #2167, D53–D54): an involute spur gear on the XY plane, about `center`, from z `from` through
   * `faceWidth` — 20°, no profile shift in this stage (other input refused with its code). Faces `<id>.flankL#k`,
   * `.flankR#k`, `.tip#k`, `.root#k`, `.rootL#k`/`.rootR#k`, `.face0`/`.face1`, `.bore#1/2`; its report (dimensions,
   * the measured flank deviation, the schematic root's warning) is the output's `gear`. `generator` records the
   * version that made it.
   */
  | { readonly kind: 'spur-gear';
    /** A spur gear's module; a helical gear (`helixAngle` and `hand`, R6a.5c) gives `normalModule` instead. */
    readonly module?: CadPartDim; readonly normalModule?: CadPartDim; readonly helixAngle?: number; readonly hand?: 'right' | 'left'; readonly teeth: number; readonly faceWidth: CadPartDim; readonly pressureAngle?: number; readonly profileShift?: number; readonly bore?: CadPartDim; readonly thicknessReduction?: CadPartDim; readonly profileTolerance?: number; readonly center?: CadPartPoint2; readonly from?: CadPartDim;
    /** Turned about its axis (degrees; tooth 1 on +X at 0). */
    readonly rotation?: number;
    /**
     * Meshing with another spur gear (R6a.4, D56): placed beside it — on its face plane, at `centerDistance` (default
     * the one without backlash: m(z1 + z2)/2, or the working one for shifted gears) along `direction` (degrees from +X) — and turned so its teeth mesh (a space facing the
     * other's tooth on the line of centres, plus `phase` degrees), following the other's turn by −z1/z2. Its own
     * `center`, `from` and `rotation` are then not used.
     */
    readonly mesh?: { readonly gear: string; readonly direction?: number; readonly centerDistance?: CadPartDim; readonly phase?: number };
    /**
     * The generator version: 'spur-gear@0' (the default) the schematic root; 'spur-gear@1' (R12b.1a, D130) the root the
     * basic rack generates, its tip radius `toolTipRadius` (default 0.38 m) — spur and helical (R12b.1b), undercut taken as cut.
     */
    readonly generator?: 'spur-gear@0' | 'spur-gear@1'; readonly toolTipRadius?: CadPartDim }
  /**
   * A rack (R6a.5b, D58): its pitch line from `origin` along `angle` degrees (teeth to its left, the back `height` below
   * the line), standing on z `from`; or, with `mesh`, under a spur gear — its pitch line `centerDistance` from the gear's
   * axis (default r + x m) across `direction` (degrees from +X, the axis to the pitch point), on the gear's face plane,
   * slid so its middle gap meets a tooth (plus `phase` mm) and travelling r per radian of the gear's turn.
   */
  | { readonly kind: 'spur-rack';
    /** A straight rack's module; a helical rack's `normalModule`, `helixAngle` and `hand` (meshing: taken from the gear, the opposite hand). */
    readonly module?: CadPartDim; readonly normalModule?: CadPartDim; readonly helixAngle?: number; readonly hand?: 'right' | 'left'; readonly teeth: number; readonly faceWidth: CadPartDim; readonly height: CadPartDim; readonly pressureAngle?: number; readonly thicknessReduction?: CadPartDim;
    readonly origin?: CadPartPoint2; readonly angle?: number; readonly from?: CadPartDim;
    readonly mesh?: { readonly gear: string; readonly direction?: number; readonly centerDistance?: CadPartDim; readonly phase?: CadPartDim };
    /** 'spur-rack@0' (the default) the schematic root corner; 'spur-rack@1' (R12b.1b, D131) the basic rack's root fillet, radius `rootFillet` (default 0.38 m). */
    readonly generator?: 'spur-rack@0' | 'spur-rack@1'; readonly rootFillet?: CadPartDim }
  /**
   * An internal (ring) gear (R12b.2a, D132): module (a helical one's normalModule, helixAngle and hand — its pinion's
   * hand), teeth, face width and the rim's outer diameter `rim`; profile shift x2 (−0.5 to 0.75), thickness reduction;
   * standing on z `from` about `center`, turned `rotation` degrees (tooth 1 on +X at 0). A spur gear meshes inside it by
   * its `mesh: { gear: <this> }`.
   */
  | { readonly kind: 'internal-gear'; readonly module?: CadPartDim; readonly normalModule?: CadPartDim; readonly helixAngle?: number; readonly hand?: 'right' | 'left'; readonly teeth: number; readonly faceWidth: CadPartDim; readonly rim: CadPartDim;
    readonly pressureAngle?: number; readonly profileShift?: number; readonly thicknessReduction?: CadPartDim; readonly profileTolerance?: number; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    /** 'internal-gear@0' (the default) the schematic root; 'internal-gear@1' (R12b.2b, D133) the root a pinion-type `cutter` cuts (its teeth, shift, tip radius). */
    readonly generator?: 'internal-gear@0' | 'internal-gear@1'; readonly cutter?: { readonly teeth: number; readonly shift?: number; readonly tipRadius?: CadPartDim } }
  /**
   * A straight bevel gear (R12b.3, D134): the spherical involute, standard proportions (addendum m, dedendum 1.25 m at
   * the heel, the cones through the apex), spherical ends. Its module and teeth, its mate's teeth `mateTeeth` and the
   * shaft angle (90° by default) fix its pitch cone; face width along the cone; a bore, a thickness reduction. Its apex
   * at (`center`, `from`), its axis +Z (the teeth above the apex), turned `rotation` degrees (tooth 1 on +X at 0); or,
   * with `mesh`, beside the bevel gear it meshes with — the same apex, its axis at the shaft angle toward `direction`
   * (degrees about the other's axis from its X), a space facing the other's tooth on the pitch line (plus `phase`
   * degrees), following its turn by −z1/z2. Faces `<id>.flankL#k`, `.flankR#k` (`.flankL2#k` … root outward),
   * `.tip#k`, `.root#k`, `.rootL#k`/`.rootR#k`, `.heel`, `.toe`, `.bore#1/2`.
   */
  | { readonly kind: 'bevel-gear'; readonly module: CadPartDim; readonly teeth: number; readonly mateTeeth: number; readonly shaftAngle?: number; readonly faceWidth: CadPartDim; readonly pressureAngle?: number;
    readonly bore?: CadPartDim; readonly thicknessReduction?: CadPartDim; readonly profileTolerance?: number; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    readonly mesh?: { readonly gear: string; readonly direction?: number; readonly phase?: number };
    /**
     * A spiral bevel gear (R12b.4, D135), the ideal conjugate (flagged as an ideal model): its mean spiral angle (degrees,
     * at most 45), hand (right: seen from its apex, the tooth turns clockwise from the toe to the heel) and the circular
     * trace's cutter radius. A mate takes the same angle and radius, the other hand, the same face width.
     */
    readonly spiral?: { readonly angle: number; readonly hand: 'right' | 'left'; readonly cutterRadius: CadPartDim };
    /** 'bevel-gear@0' (the default): straight or spiral, standard, spherical involute, schematic meridian root. */
    readonly generator?: 'bevel-gear@0' }
  /**
   * A cylindrical worm (R12b.5, D136): ZI (the default) or ZA, its axial module, starts (1–4), reference diameter, hand
   * and length; a bore, an axial thickness reduction. On its own its axis is +Z through `center` from `from`, turned
   * `rotation` degrees; or, with `mesh`, beside a helical spur gear (its wheel, at β = the worm's lead angle, of its hand):
   * its axis square to the wheel's, at the centre distance toward `direction` (degrees from +X about the wheel's axis), in
   * the wheel's mid-plane, its length centred there, turned to mesh (plus `phase` degrees of the worm's turn). A meshing
   * worm left without its axial module, diameter or hand takes them from the wheel (m_x = m_n / cos β, d1 = z1 m_x / tan β).
   * Faces `<id>.flankL#k`, `.flankR#k` (`.flankL2#k` …), `.tip#k`, `.root#k`, `.face0`, `.face1`, `.bore#1/2`, segments `.2` ….
   */
  | { readonly kind: 'worm'; readonly axialModule?: CadPartDim; readonly starts: number; readonly diameter?: CadPartDim; readonly hand?: 'right' | 'left'; readonly length: CadPartDim; readonly form?: 'ZI' | 'ZA' | 'ZN' | 'ZK' | 'ZC';
    readonly bore?: CadPartDim; readonly thicknessReduction?: CadPartDim; readonly profileTolerance?: number; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    readonly mesh?: { readonly gear: string; readonly direction?: number; readonly phase?: number };
    /** 'worm@0' (the default). */
    readonly generator?: 'worm@0' }
  /**
   * A throated (single-enveloping) worm wheel (R12b.6, D137): cut by a hob of its ZA worm's thread (`worm`: axialModule,
   * starts, diameter, hand), teeth, face width (centred on its mid-plane), a bore, the spaces widened by
   * `thicknessReduction`; its axis +Z through `center` from `from`, turned `rotation` degrees (tooth 1 on +X in the
   * mid-plane). Its worm meshes with it by the worm's `mesh` (taking the wheel's worm). Faces `<id>.filletL#k`,
   * `.flankL#k`, `.tip#k` (the throat torus), `.flankR#k`, `.filletR#k`, `.root#k` (the root torus), `.face0`, `.face1`, `.bore#1/2`, segments `.2` ….
   */
  | { readonly kind: 'worm-wheel'; readonly worm: { readonly axialModule: CadPartDim; readonly starts: number; readonly diameter: CadPartDim; readonly hand: 'right' | 'left' }; readonly teeth: number; readonly faceWidth: CadPartDim;
    readonly bore?: CadPartDim; readonly thicknessReduction?: CadPartDim; readonly profileTolerance?: number; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    /** 'worm-wheel@0' (the default). */
    readonly generator?: 'worm-wheel@0' }
  /**
   * A compression spring (R12c.1a, D153): round wire `wire` (d) on a coil of mean `diameter` (or `outerDiameter`, or
   * `innerDiameter`: one of them), `activeCoils`, the body's `pitch` or the `freeLength` (one of them), `hand` (right),
   * `ends` open | closed | closed-ground (the default), `endCoils` (dead coils at each closed end, default 1, at most 1),
   * `transition` (the pitch's change to the dead coil, degrees, default 90); `shearModulus` (G, MPa — with
   * `shearModulusEstimate` when it is one) for the rate, `load` (N) for the deflection and stress. Its axis +Z through
   * `center` from `from` (its lowest point, or its ground plane), the wire starting `rotation` degrees from +X. A `type`,
   * `body` or `wireSection` other than compression, cylindrical and round is refused (UNSUPPORTED_SPRING_KIND). The wire
   * is the exact normal-plane circle swept along the coil, fitted within `profileTolerance` (default 1e-4·d). Faces
   * `<id>.wire#k`, `.end0`, `.end1` (the wire's ends), `.ground0`, `.ground1` (the ground planes).
   * R12c.1b (D154): `type` extension — close-wound (or at `pitch`), `hooks` machine-loop (default) or crossover, `bendRadius`,
   * `loopRadius`, `loopAngle` (degrees), `initialTension` (N, the user's figure); torsion — tangent `legLengths` [start, end],
   * `youngsModulus` (E, MPa, with `youngsModulusEstimate`), `moment` (N·mm). Faces `.hook0#k`/`.hook1#k` or `.leg0#k`/`.leg1#k`.
   */
  | { readonly kind: 'spring'; readonly wire: CadPartDim; readonly diameter?: CadPartDim; readonly outerDiameter?: CadPartDim; readonly innerDiameter?: CadPartDim; readonly activeCoils: number;
    readonly pitch?: CadPartDim; readonly freeLength?: CadPartDim; readonly hand?: 'right' | 'left'; readonly ends?: 'open' | 'closed' | 'closed-ground'; readonly endCoils?: number; readonly transition?: number;
    readonly shearModulus?: number; readonly shearModulusEstimate?: boolean; readonly load?: number; readonly profileTolerance?: number;
    readonly hooks?: 'machine-loop' | 'crossover'; readonly bendRadius?: CadPartDim; readonly loopRadius?: CadPartDim; readonly loopAngle?: number; readonly initialTension?: number;
    readonly legLengths?: readonly [CadPartDim, CadPartDim]; readonly youngsModulus?: number; readonly youngsModulusEstimate?: boolean; readonly moment?: number;
    readonly type?: 'compression' | 'extension' | 'torsion'; readonly body?: 'cylindrical' | 'conical' | 'barrel' | 'variable-pitch'; readonly wireSection?: 'round' | 'rectangular';
    readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    /** 'spring@0' (the default). */
    readonly generator?: 'spring@0' }
  /**
   * A disc cam (R12c.6a, D160) for a `follower` roller | flat, its `motion` translating (the default; `offset` its line off
   * the centre) or oscillating (`pivotDistance`, the roller's `armLength`, the face's `faceOffset`), the `roller` radius,
   * the `base` circle, its `segments` — { angle (degrees), to (the follower's position, mm or the arm's degrees; omitted a
   * dwell), law uniform | harmonic | cycloidal | polynomial-345 | modified-trapezoid } from 0 round to 0 over 360° —
   * `thickness`, `bore`; `pressureAngleLimit` (degrees; default 30 translating, 35 oscillating, estimates), `faceWidth`
   * checked, `profileTolerance` (default 1e-4·base). The cam turns counter-clockwise; the follower above it at `rotation` 0
   * (degrees about +Z through `center`, from `from`). Faces `<id>.rise1#k`, `.dwell1#k`, `.return1#k`, `.bore#1`/`#2`,
   * `.face0`/`.face1`. Refused: CAM_UNDERCUT, INVALID_INPUT.
   */
  | { readonly kind: 'cam'; readonly base: CadPartDim; readonly thickness: CadPartDim; readonly follower: 'roller' | 'flat'; readonly motion?: 'translating' | 'oscillating';
    readonly roller?: CadPartDim; readonly offset?: CadPartDim; readonly pivotDistance?: CadPartDim; readonly armLength?: CadPartDim; readonly faceOffset?: CadPartDim; readonly faceWidth?: CadPartDim;
    readonly segments: readonly { readonly angle: number; readonly to?: number; readonly law?: CamLaw }[];
    readonly bore?: CadPartDim; readonly minimumRim?: CadPartDim; readonly pressureAngleLimit?: number; readonly profileTolerance?: number;
    readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    /** 'cam@0' (the default). */
    readonly generator?: 'cam@0' }
  /**
   * R12c.6b (D161): drive elements from the user's rows (`row` inline: a chain, a belt or a coupling row, citing its source
   * or flagged an estimate). A `sprocket` for a chain row, `teeth`, `tip` Ø and `width` (the tooth form `pivot-clearance`,
   * derived; `seat` Ø at least the roller's); a `pulley` for a belt row (timing: `teeth`, `width`; V: `diameter` the datum,
   * `grooves`; flat: `diameter`, `width`, `crown`); a `belt` (its row a belt or a chain) as a band on two wheels' pitch
   * radii `pitchRadii` at `centerDistance` along the turned +X (`rounding` a chain's links); a `coupling`'s envelope.
   * Each on its axis +Z through `center` from `from`, turned `rotation` degrees. Faces in `drive.ts`.
   */
  | { readonly kind: 'sprocket'; readonly row: DriveRow; readonly teeth: number; readonly tip: CadPartDim; readonly width: CadPartDim; readonly seat?: CadPartDim; readonly toothForm?: string; readonly bore?: CadPartDim; readonly minimumRim?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number; readonly generator?: 'sprocket@0' }
  | { readonly kind: 'pulley'; readonly row: DriveRow; readonly teeth?: number; readonly diameter?: CadPartDim; readonly grooves?: number; readonly width?: CadPartDim; readonly crown?: CadPartDim; readonly bore?: CadPartDim; readonly minimumRim?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number; readonly generator?: 'pulley@0' }
  | { readonly kind: 'belt'; readonly row: DriveRow; readonly pitchRadii: readonly [CadPartDim, CadPartDim]; readonly centerDistance: CadPartDim; readonly rounding?: 'whole' | 'even'; readonly width?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number; readonly generator?: 'belt@0' }
  | { readonly kind: 'coupling'; readonly row: DriveRow; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number; readonly generator?: 'coupling@0' }
  /** ANSI/DIN bolted pipe flange (slip-on, weld-neck, or blind) with raised sealing face and PCD bolt circle (#2806). */
  | { readonly kind: 'pipe-flange'; readonly style?: 'slip-on' | 'weld-neck' | 'blind'; readonly outerDiameter: CadPartDim; readonly flangeThickness: CadPartDim; readonly boreDiameter?: CadPartDim; readonly boltCircleDiameter: CadPartDim; readonly boltCount?: number; readonly boltHoleDiameter: CadPartDim; readonly raisedFaceDiameter?: CadPartDim; readonly raisedFaceHeight?: CadPartDim; readonly hubDiameter?: CadPartDim; readonly hubHeight?: CadPartDim; readonly neckDiameter?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** DIN 6336 ergonomic star / lobed clamping knob with finger scallops, hub collar, bore, and optional hex-nut pocket (#2820). */
  | { readonly kind: 'lobed-knob'; readonly outerDiameter: CadPartDim; readonly gripHeight: CadPartDim; readonly lobeCount?: number; readonly scallopRadius?: CadPartDim; readonly scallopDepth?: CadPartDim; readonly hubDiameter?: CadPartDim; readonly hubHeight?: CadPartDim; readonly boreDiameter?: CadPartDim; readonly boreDepth?: CadPartDim; readonly pocketSide?: 'top' | 'bottom' | 'none'; readonly hexAcrossFlats?: CadPartDim; readonly hexDepth?: CadPartDim; readonly topChamfer?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** Parametric asymmetric sawtooth ratchet / escapement wheel with optional coaxial hub and keyed shaft bore (#2828). */
  | { readonly kind: 'ratchet-wheel'; readonly outerDiameter: CadPartDim; readonly toothCount?: number; readonly toothDepth: CadPartDim; readonly thickness: CadPartDim; readonly tipLand?: CadPartDim; readonly rakeAngle?: number; readonly hand?: 'ccw' | 'cw'; readonly hubDiameter?: CadPartDim; readonly hubHeight?: CadPartDim; readonly boreDiameter?: CadPartDim; readonly keywayWidth?: CadPartDim; readonly keywayDepth?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  | { readonly kind: 'geneva-wheel'; readonly slotCount: number; readonly centerDistance: CadPartDim; readonly pinDiameter: CadPartDim; readonly slotClearance?: CadPartDim; readonly thickness: CadPartDim; readonly lockingRadius?: CadPartDim; readonly hubDiameter?: CadPartDim; readonly hubHeight?: CadPartDim; readonly boreDiameter?: CadPartDim; readonly keywayWidth?: CadPartDim; readonly keywayDepth?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  | { readonly kind: 'handwheel'; readonly outerDiameter: CadPartDim; readonly rimDiameter?: CadPartDim; readonly spokeCount?: number; readonly spokeWidth?: CadPartDim; readonly spokeThickness?: CadPartDim; readonly hubDiameter?: CadPartDim; readonly hubHeight?: CadPartDim; readonly boreDiameter?: CadPartDim; readonly keywayWidth?: CadPartDim; readonly keywayDepth?: CadPartDim; readonly handleHeight?: CadPartDim; readonly handleDiameter?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** DIN 580 forged shoulder lifting eye bolt or DIN 582 lifting eye nut (#2846). */
  | { readonly kind: 'eye-bolt'; readonly style?: 'bolt' | 'nut'; readonly eyeInnerDiameter: CadPartDim; readonly ringDiameter: CadPartDim; readonly shoulderDiameter: CadPartDim; readonly shoulderHeight: CadPartDim; readonly shankDiameter?: CadPartDim; readonly shankLength?: CadPartDim; readonly boreDiameter?: CadPartDim; readonly boreDepth?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** DIN 705 set-screw shaft collar or single-split clamping shaft collar (#2850). */
  | { readonly kind: 'shaft-collar'; readonly style?: 'set-screw' | 'split-clamp'; readonly boreDiameter: CadPartDim; readonly outerDiameter: CadPartDim; readonly width: CadPartDim; readonly chamfer?: CadPartDim; readonly screwDiameter?: CadPartDim; readonly screwCount?: number; readonly slitWidth?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  | { readonly kind: 'bellcrank'; readonly armAngle?: number; readonly arm1Length: CadPartDim; readonly arm2Length: CadPartDim; readonly thickness: CadPartDim; readonly pivotOuterDiameter?: CadPartDim; readonly pivotBoreDiameter?: CadPartDim; readonly endOuterDiameter?: CadPartDim; readonly endBoreDiameter?: CadPartDim; readonly hubHeight?: CadPartDim; readonly slotLength?: CadPartDim; readonly slotWidth?: CadPartDim; readonly keywayWidth?: CadPartDim; readonly keywayDepth?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** DIN 508 machined or aluminum extrusion profile T-slot nut (#2868). */
  | { readonly kind: 't-slot-nut'; readonly style?: 'din-508' | 'extrusion'; readonly flangeWidth: CadPartDim; readonly flangeThickness: CadPartDim; readonly neckWidth: CadPartDim; readonly neckHeight: CadPartDim; readonly length: CadPartDim; readonly boreDiameter?: CadPartDim; readonly boreDepth?: CadPartDim; readonly neckBevel?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** DIN 71752 / ISO 8140 U-yoke clevis fork rod end (#2911). */
  | { readonly kind: 'clevis-fork'; readonly forkLength: CadPartDim; readonly forkWidth: CadPartDim; readonly forkHeight: CadPartDim; readonly slotWidth: CadPartDim; readonly slotDepth: CadPartDim; readonly pinBoreDiameter?: CadPartDim; readonly shankDiameter?: CadPartDim; readonly shankLength?: CadPartDim; readonly rodBoreDiameter?: CadPartDim; readonly rodBoreDepth?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** Open-body forged or hex-body machined turnbuckle tensioner sleeve (#2922). */
  | { readonly kind: 'turnbuckle'; readonly style?: 'open-body' | 'hex-body'; readonly bodyLength: CadPartDim; readonly bodyWidth: CadPartDim; readonly bodyHeight?: CadPartDim; readonly windowLength?: CadPartDim; readonly windowWidth?: CadPartDim; readonly bossDiameter?: CadPartDim; readonly bossLength?: CadPartDim; readonly boreDiameter?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** Lovejoy / Rotex curved-jaw spider coupling hub (#2925). */
  | { readonly kind: 'jaw-coupling'; readonly outerDiameter: CadPartDim; readonly hubLength: CadPartDim; readonly jawHeight: CadPartDim; readonly jawCount?: number; readonly jawInnerDiameter?: CadPartDim; readonly jawFillRatio?: number; readonly boreDiameter?: CadPartDim; readonly keywayWidth?: CadPartDim; readonly keywayDepth?: CadPartDim; readonly setScrewDiameter?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** UCP-style bolted pedestal pillow-block bearing housing (#2930). */
  | { readonly kind: 'pillow-block'; readonly boreDiameter: CadPartDim; readonly housingOuterDiameter: CadPartDim; readonly centerHeight: CadPartDim; readonly housingWidth: CadPartDim; readonly baseLength: CadPartDim; readonly baseWidth: CadPartDim; readonly baseThickness: CadPartDim; readonly boltSpacing?: CadPartDim; readonly boltHoleDiameter?: CadPartDim; readonly boltSlotLength?: CadPartDim; readonly greaseBossHeight?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** 90° gusseted structural frame corner L-bracket (#2936). */
  | { readonly kind: 'frame-corner-bracket'; readonly gussetStyle?: 'twin-side' | 'center' | 'none'; readonly legLength: CadPartDim; readonly legHeight: CadPartDim; readonly width: CadPartDim; readonly wallThickness: CadPartDim; readonly gussetThickness?: CadPartDim; readonly boltDiameter?: CadPartDim; readonly slotLength?: CadPartDim; readonly holesPerLeg?: 1 | 2; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** Ergonomic butterfly wing nut / thumb fastener with twin sweeping grip wings (#2946). */
  | { readonly kind: 'wing-nut'; readonly boreDiameter?: CadPartDim; readonly boreDepth?: CadPartDim; readonly hubDiameter: CadPartDim; readonly hubHeight: CadPartDim; readonly flangeDiameter?: CadPartDim; readonly flangeHeight?: CadPartDim; readonly wingSpan: CadPartDim; readonly wingHeight: CadPartDim; readonly wingThickness: CadPartDim; readonly wingTipRadius?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /** ISO 12240-4 spherical rod end bearing / Heim joint with male or female shank (#2975). */
  | { readonly kind: 'rod-end'; readonly shankStyle?: 'male' | 'female'; readonly boreDiameter: CadPartDim; readonly ballWidth: CadPartDim; readonly headDiameter: CadPartDim; readonly headThickness: CadPartDim; readonly centerToEnd: CadPartDim; readonly shankDiameter: CadPartDim; readonly shankBoreDiameter?: CadPartDim; readonly shankBoreDepth?: CadPartDim; readonly wrenchFlat?: CadPartDim; readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number }
  /**
   * R12c.7 (D162): a connector's opening cut into a flat `face` of `target` at `center` (on the face), its width turned
   * `rotation` degrees about the face's normal, from the user's `row` inline (opening, body?, keepOut?; source or
   * estimate); the output's `connector` is the report (the frame, the body's gaps, the keep-out in A6.3's form). A
   * `connector-body` is the row's body envelope seated in that opening (it refers to it), its overlap with the panel
   * checked: touching at most (`CONNECTOR_FIT`).
   */
  | { readonly kind: 'connector-opening'; readonly target: string; readonly face: string; readonly row: ConnectorRow; readonly center: CadPartPoint3; readonly rotation?: number }
  | { readonly kind: 'connector-body'; readonly opening: string }
  /**
   * FRk1 (D165): a `gusset` — a plate in the plane of two members of `frame` meeting at its skeleton `point` (the two
   * there, or `members` [a, b] where more meet; a member passing through takes `along` 1 or −1, its own direction or
   * the other way), its legs `legs` [l1, l2] along their inner faces from the corner where those faces meet, the corner
   * clipped `clip` along each leg, `thickness` thick, its mid-plane through the members' lines or moved `offset` along
   * its normal. An `end-cap` — a plate `over` a member's square end (its section's outer loop) or `inset` in its bore,
   * `thickness` thick. Each an output of its own; `gusset` / `endCap` its report. Refused GUSSET_FIT, CAP_END.
   */
  | { readonly kind: 'gusset'; readonly frame: string; readonly point: number; readonly members?: readonly [number, number]; readonly along?: number; readonly legs: readonly [CadPartDim, CadPartDim]; readonly thickness: CadPartDim; readonly clip?: CadPartDim; readonly offset?: CadPartDim }
  | { readonly kind: 'end-cap'; readonly frame: string; readonly member: number; readonly end: 'start' | 'end'; readonly fit: 'over' | 'inset'; readonly thickness: CadPartDim }
  /** Bolted structural weldment base plate / mounting foot on any planar member or column end face (#2785). */
  | { readonly kind: 'frame-base-plate'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly width: CadPartDim; readonly length: CadPartDim; readonly thickness: CadPartDim; readonly cornerRadius?: CadPartDim; readonly boltPattern?: '4-bolt' | '2-bolt' | 'none'; readonly boltHoleDiameter?: CadPartDim; readonly boltMargin?: CadPartDim; readonly angle?: number; readonly join?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'frame-lug'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'single' | 'clevis'; readonly width: CadPartDim; readonly height: CadPartDim; readonly thickness: CadPartDim; readonly holeDiameter: CadPartDim; readonly clevisGap?: CadPartDim; readonly angle?: number; readonly join?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'frame-clamp'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'u-strap' | 'p-clip'; readonly tubeDiameter: CadPartDim; readonly bandWidth: CadPartDim; readonly thickness: CadPartDim; readonly earLength: CadPartDim; readonly boltHoleDiameter?: CadPartDim; readonly standoff?: CadPartDim; readonly angle?: number; readonly join?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'frame-splice'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly length: CadPartDim; readonly width: CadPartDim; readonly thickness: CadPartDim; readonly chamfer?: CadPartDim; readonly boltDiameter: CadPartDim; readonly boltsPerSide?: number; readonly boltRows?: 1 | 2; readonly seamSpan?: CadPartDim; readonly boltPitch?: CadPartDim; readonly rowGauge?: CadPartDim; readonly angle?: number; readonly join?: boolean; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /**
   * FRk2 (D166): a fillet `weld-bead` of leg `leg` on a frame's joint: `on` a member's end landing square on other
   * members' flat faces (a butt, a T's butt, a square end on a face; `inner` the bore's loop too), or `on` a gusset (both
   * its seams, both faces). Its body the fillet (the end's loop offset by the leg, drafted 45°, less the member, kept on
   * the faces it lands on); `bead` its report. Refused BEAD_KIND, BEAD_SEAM_NOT_PLANAR, BEAD_ANGLE, BEAD_SIZE.
   */
  | { readonly kind: 'weld-bead'; readonly frame: string; readonly on: { readonly member: number; readonly end: 'start' | 'end' } | { readonly gusset: string } | { readonly cap: string }; readonly leg: CadPartDim; readonly inner?: boolean; readonly sharing?: CadPartBeadSharing }
  /**
   * A shaft (R12c.3a, D156): `steps` [{ diameter, length, fillet? (at the shoulder after it), undercut? { width, depth },
   * grooves? [{ diameter, width, at }], keyseats? [{ width, depth, length, offset, ends? square | end-mill (default) |
   * disc, cutterRadius?, angle? }] }] along +Z from `from` through `center`, `chamfers` [start, end], cross `holes`
   * [{ diameter, at, angle? }], turned `rotation` degrees. Faces `<id>.seatk`, `.shoulders`, `.fillets`, `.undercuts`,
   * `.grooveg`, `.keyseatj`, `.holej`, `.chamfer0/1`, `.end0/1` (each revolved one in halves `#1`, `#2`).
   */
  | { readonly kind: 'shaft'; readonly steps: readonly { readonly diameter: CadPartDim; readonly length: CadPartDim; readonly fillet?: CadPartDim; readonly undercut?: { readonly width: CadPartDim; readonly depth: CadPartDim };
      readonly grooves?: readonly { readonly diameter: CadPartDim; readonly width: CadPartDim; readonly at: CadPartDim }[];
      readonly keyseats?: readonly { readonly width: CadPartDim; readonly depth: CadPartDim; readonly length: CadPartDim; readonly offset: CadPartDim; readonly ends?: 'square' | 'end-mill' | 'disc'; readonly cutterRadius?: CadPartDim; readonly angle?: number }[] }[];
    readonly chamfers?: readonly [CadPartDim, CadPartDim]; readonly holes?: readonly { readonly diameter: CadPartDim; readonly at: CadPartDim; readonly angle?: number }[];
    readonly center?: CadPartPoint2; readonly from?: CadPartDim; readonly rotation?: number;
    /** 'shaft@0' (the default). */
    readonly generator?: 'shaft@0' }
  /**
   * R12c.3b (D157): what goes on a shaft. A parallel `key` in keyseat `keyseat` of the shaft feature `shaft` (width and
   * length the seat's by default; its height; ends round | square), checked against the seat and, with `hub` (a keyway
   * feature), against the hub's keyway; `fit` { tables, key, seat?, hub? } its width's classes (R12c.2). A `keyway` cut
   * into `target`'s bore `face` (width, depth t2, angle). A `retaining-ring` envelope in groove `groove` (thickness, outer
   * diameter; `row` the user's ring row). A `pin` in cross hole `hole` (diameter and length the hole's and the step's by
   * default; `fit` true when its classes make an interference a declared fit). Sizes are the user's.
   */
  | { readonly kind: 'key'; readonly shaft: string; readonly keyseat: number; readonly width?: CadPartDim; readonly height: CadPartDim; readonly length?: CadPartDim; readonly ends?: 'round' | 'square'; readonly hub?: string; readonly fit?: { readonly tables: readonly FitTable[]; readonly key: string; readonly seat?: string; readonly hub?: string } }
  | { readonly kind: 'keyway'; readonly target: string; readonly face: string; readonly width: CadPartDim; readonly depth: CadPartDim; readonly angle?: number }
  | { readonly kind: 'retaining-ring'; readonly shaft: string; readonly groove: number; readonly thickness: CadPartDim; readonly outerDiameter: CadPartDim; readonly row?: { readonly shaftDiameter?: number; readonly grooveDiameter?: number; readonly grooveWidth?: number; readonly source?: string; readonly estimate?: boolean } }
  /**
   * R12c.4 (D158): a rolling bearing's envelope from the user's catalogue `row` (bore, outside, width, chamfer, the
   * abutment values, the rings' deviations; source | estimate: none built in) on step `step` of the shaft feature `shaft`
   * against the shoulder at the step's `against` end; `housing` a body whose bore takes it; `fit` the seats' classes
   * { tables, shaft?, housing? } (R12c.2). Faces `<id>.bore`, `.outside`, `.face0/1`, `.corner1–4`.
   */
  /**
   * R12c.5 (D159): an O-ring gland's groove cut into `target` at its `face` — `gland` piston (a shaft's outside, sealing
   * on a bore of Ø `seal`), rod (a bore, sealing on a rod of Ø `seal`) or face (a flat face, the groove `depth` deep about
   * `center`) — from the user's ring `ring` row { id, dash?, insideDiameter, crossSection, source | estimate } and the
   * groove { diameter (its bottom, or a face groove's inner Ø), width, at (along the face) }; `ranges` the guidance (by
   * default D139's O2, estimates); `fit` the seal's and the groove's classes. An `oring` is the ring in a gland feature.
   */
  | { readonly kind: 'oring-gland'; readonly target: string; readonly face: string; readonly gland: 'piston' | 'rod' | 'face'; readonly ring: { readonly id: string; readonly dash?: string; readonly insideDiameter: number; readonly crossSection: number; readonly source?: string; readonly estimate?: boolean };
      readonly groove: { readonly diameter: CadPartDim; readonly width: CadPartDim; readonly at?: CadPartDim; readonly depth?: CadPartDim; readonly center?: CadPartPoint3 }; readonly seal?: CadPartDim; readonly ranges?: GlandRanges; readonly fit?: { readonly tables: readonly FitTable[]; readonly seal?: string; readonly groove?: string } }
  | { readonly kind: 'oring'; readonly gland: string }
  | { readonly kind: 'bearing'; readonly row: BearingRow; readonly shaft: string; readonly step: number; readonly against: 'start' | 'end'; readonly housing?: string; readonly fit?: BearingFitClasses }
  | { readonly kind: 'pin'; readonly shaft: string; readonly hole: number; readonly diameter?: CadPartDim; readonly length?: CadPartDim; readonly fit?: boolean }
  | { readonly kind: 'thread'; readonly diameter: CadPartDim; readonly pitch: CadPartDim; readonly center?: CadPartPoint2; readonly seat?: CadPartDim; readonly length?: CadPartDim; readonly hex?: { readonly across: CadPartDim; readonly height: CadPartDim; readonly internal?: boolean };
    /** `helical` (B-spline faces `.thread#k`, `.end`, `.seat`, `.head`, `.hex0–5`…) or `faceted` (`.facet${k}`). Left out: faceted, the form documents written before helical became the default keep (their names keep resolving). New documents write `helical`. */
    readonly form?: 'faceted' | 'helical';
    /** Included flank angle in degrees (default 60 per ISO 68-1; e.g. 90 for 3D-printable 45° overhang flanks). */
    readonly flankAngle?: CadPartDim;
    /** Optional ISO metric tolerance class metadata (e.g. 'M8-6g', 'M8-6H'). */
    readonly toleranceClass?: string;
    /** Smooth unthreaded start offset from the start end face (mm >= 0). */
    readonly startOffset?: CadPartDim;
    /** Radial flank clearance (mm >= 0, below pitch/4): shifts external bolt/rod flanks inward by -clearance and internal nut flanks outward by +clearance (default 0 for external, 0.04 for internal nuts). */
    readonly clearance?: CadPartDim }
  /**
   * A body in several pieces (a cut right through it) as one part per piece, `id/0`, `id/1` … in the
   * order of its B-rep's bodies; refused for a body in one piece.
   */
  | { readonly kind: 'separate'; readonly target: string }
  /**
   * R9 (M4, D85): a mesh body (facet faces) simplified by edge collapse under the quadric error metric — to
   * `triangles`, or a `ratio` of its triangles, no collapse past `maxError` mm (its quadric bound). Its faces keep
   * their regions and names: the regions' boundaries (where the mesh's creases are) and open edges are kept as lines,
   * and with `featureAngle` (degrees) any edge sharper than it too — left out, none (a scan's noise is no crease). The
   * output's `decimate` reports the counts and the measured distance both ways.
   */
  | { readonly kind: 'decimate'; readonly target: string; readonly triangles?: number; readonly ratio?: number; readonly maxError?: CadPartDim; readonly featureAngle?: number }
  /**
   * Sheet metal (R12.1, D116). Each sheet feature gives its rules, none defaulted: `thickness` T, `bendRadius` R (its
   * bends' inner radius) and `kFactor` K from 0 to 1 (the neutral layer at R + K·T: a bend's developed length is
   * θ(R + K·T)). The output reports them and its bends (`sheet`).
   * `sheet-base`: a plate from a closed sketch (one loop, holes allowed), T thick from its plane along its normal
   * (`reverse`: the other way); its faces an extrude's (`top`, `bottom`, the sides).
   * `sheet-contour`: an open `path` of 2–64 points in a plane (`plane`, default XY) is one skin of the sheet, the material
   * T thick to its `side` (looking along it), a bend of inner radius R at each corner, extruded `width` along the plane's
   * normal. Faces: `.leg<i>.a` (on the path) and `.leg<i>.b`, `.bend<k>.inner` / `.outer` (k the corner's point),
   * `.start` / `.end` (the path's ends), `.front` (in the plane) and `.back`.
   */
  | ({ readonly kind: 'sheet-base'; readonly sketch: string; readonly thickness: CadPartDim; readonly bendRadius: CadPartDim; readonly reverse?: boolean } & CadPartSheetK)
  | ({ readonly kind: 'sheet-contour'; readonly path: readonly CadPartPoint2[]; readonly plane?: CadPartSketchPlane; readonly side: 'left' | 'right'; readonly width: CadPartDim; readonly thickness: CadPartDim; readonly bendRadius: CadPartDim } & CadPartSheetK)
  /**
   * A structural member (FR1, D123): a `section` placed square to the line `start` → `end` and extruded its length, one
   * body. The section's `anchor` point (default its centroid) lies on the line, then the section moves by `offset` (in its own XY); the
   * section's y runs along `up` (default +Z) made square to the line (a line along it takes +X, else +Y, and the report
   * says so), then the section turns `roll` degrees about the line. Sections: `rect-tube`, `round-tube`, `angle`,
   * `channel`, `tslot` (every dimension given: no sizes or radii built in, D122) or `sketch` (a closed sketch's loops in its
   * own XY, holes allowed). Faces by the section's roles (`<id>.top`, `<id>.bore.left`, `<id>.root`, `<id>.t1.floor` …;
   * a sketch's by its sides) and the ends `<id>.start` / `<id>.end`. The output's `member` reports the section, its area
   * and centroid, the line and the section's frame. Refused by name: `SECTION_DIMENSIONS`, `SEGMENT_ZERO_LENGTH`.
   */
  /**
   * A frame (FR2, D124): one member (as `frame-member`) along each of `segments` (pairs of indices into `points`, from →
   * to), each its own body, `<id>/<k>` for segment k — never united. The frame's `section`, `anchor`, `offset`, `roll`
   * and `mirror` (the section turned over across its own y axis) hold for every member unless `overrides` says otherwise
   * for one; `up` for all. Faces `<id>.m<k>.<role>` and the ends `<id>.m<k>.start` / `.end`. Each output's `member`
   * report carries its `frame` place (member, from, to). Refused by name: `SEGMENT_ZERO_LENGTH`, `MEMBER_DUPLICATE` (two
   * segments on the same two points), `SKELETON_OVERLAP` (two on one line sharing a length), and the sections'
   * `SECTION_DIMENSIONS`.
   */
  | { readonly kind: 'frame'; readonly points: readonly CadPartPoint3[]; readonly segments: readonly CadPartFrameSegment[]; readonly bends?: readonly { readonly point: number; readonly radius: CadPartDim }[]; readonly section: CadPartSection; readonly anchor?: FrameAnchor; readonly offset?: readonly [CadPartDim, CadPartDim]; readonly roll?: number; readonly mirror?: boolean; readonly up?: CadPartPoint3; readonly overrides?: readonly CadPartFrameOverride[]; readonly corners?: CadPartFrameCorners; readonly trims?: readonly CadPartFrameTrim[] }
  | { readonly kind: 'frame-member'; readonly section: CadPartSection; readonly start: CadPartPoint3; readonly end: CadPartPoint3; readonly anchor?: FrameAnchor; readonly offset?: readonly [CadPartDim, CadPartDim]; readonly roll?: number; readonly up?: CadPartPoint3 }
  /**
   * An edge flange (R12.3, D118) on a sheet (its rules from its report): on a straight `edge` between a planar skin face
   * and a thickness face, bent `angle` (default 90, in (0, 180)) towards that skin's outside, inner radius
   * `bendRadius` (default the sheet's). `length` to the outer virtual sharp (`measure` 'outer', the default), the inner
   * one ('inner'), or from the bend's tangent ('tangent'). `position`: 'material-inside' (the default: the outer virtual
   * sharp on the edge, the plate trimmed back by (R + T)·tan(θ/2)), 'material-outside' (the inner one on the edge,
   * trimmed R·tan(θ/2)) or 'bend-outside' (the bend from the edge). `offsets` [from the edge's start, from its end] (mm,
   * default 0) narrow it; at an end inside the edge a `relief` is cut into the plate — 'rectangular' or 'obround', its
   * `width` and `depth` past the bend given (no defaults, D119), or 'none'; left out there, refused `RELIEF_REQUIRED`. Faces `<id>.bend.inner/outer`,
   * `.leg.inner/outer`, `.tip`, `.start`, `.end`, the plate's cut `<id>.trim.*` and `<id>.relief<k>.*`. Refused by name:
   * `NOT_A_SHEET`, `EDGE_NOT_SHEET`, `BEND_ANGLE`, `BEND_DOES_NOT_FIT`, `FLANGES_COLLIDE`, `SHEET_IN_PIECES`, `RELIEF_REQUIRED`.
   */
  /**
   * A corner relief (R12.3b, D119) on a sheet's plate, before the flanges of the corner's two edges: at the square convex
   * corner whose thickness `corner` names (the edge between two thickness faces, T long), the plate's corner cut away — a
   * `square` of side `size` along both edges, or a `round` quarter of radius `size` about the corner — through the sheet.
   * Flanges then on both edges, full length, stop `size` from the corner: past their setback they meet nowhere. Refused
   * by name: `NOT_A_SHEET`, `EDGE_NOT_SHEET`, `CORNER_NOT_SQUARE` (CAPABILITY), `CORNER_NOT_CLEAR` (the cut would take more
   * or other than the plate's corner: a flange or a cut already there, a size past the plate).
   */
  | { readonly kind: 'sheet-corner-relief'; readonly target: string; readonly corner: string; readonly shape: 'square' | 'round'; readonly size: CadPartDim }
  | { readonly kind: 'sheet-flange'; readonly target: string; readonly edge: string; readonly length?: CadPartDim; readonly height?: CadPartDim; readonly angle?: number; readonly bendRadius?: CadPartDim; readonly measure?: 'outer' | 'inner' | 'tangent'; readonly position?: 'material-inside' | 'material-outside' | 'bend-outside'; readonly offsets?: readonly [CadPartDim, CadPartDim]; readonly relief?: { readonly kind: 'rectangular' | 'obround'; readonly width: CadPartDim; readonly depth: CadPartDim } | { readonly kind: 'none' }; readonly cornerOverlap?: 'butt' | 'partial' | 'full'; readonly cornerGap?: CadPartDim; readonly gap?: CadPartDim; readonly overlapRatio?: number; readonly flip?: boolean; readonly segments?: readonly { readonly from: number; readonly to: number; readonly height?: CadPartDim; readonly length?: CadPartDim; readonly angle?: number; readonly flip?: boolean; readonly bendRadius?: CadPartDim; readonly measure?: 'outer' | 'inner' | 'tangent'; readonly position?: 'material-inside' | 'material-outside' | 'bend-outside' }[]; readonly junctionSlitWidth?: CadPartDim; readonly junctionSlitDepth?: CadPartDim }
  /** Sheet-metal hem (180°–270° folded edge: open, closed, teardrop, or rolled) on a straight sheet edge. */
  | { readonly kind: 'sheet-hem'; readonly target: string; readonly edge: string; readonly hemType?: 'open' | 'closed' | 'teardrop' | 'rolled'; readonly length?: CadPartDim; readonly gap?: CadPartDim; readonly radius?: CadPartDim; readonly angle?: number; readonly offsets?: readonly [CadPartDim, CadPartDim]; readonly flip?: boolean }
  | { readonly kind: 'sheet-jog'; readonly target: string; readonly edge?: string; readonly face?: string; readonly sketch?: string; readonly line?: readonly [CadPartPoint2 | CadPartPoint3, CadPartPoint2 | CadPartPoint3]; readonly offset?: CadPartDim; readonly length?: CadPartDim; readonly angle?: number; readonly measure?: 'outside' | 'inside' | 'faces'; readonly position?: 'start' | 'middle' | 'end'; readonly fixed?: 'left' | 'right' | CadPartPoint2 | CadPartPoint3; readonly stays?: 'left' | 'right' | CadPartPoint2 | CadPartPoint3; readonly bendRadius?: CadPartDim; readonly offsets?: readonly [CadPartDim, CadPartDim]; readonly flip?: boolean }
  /** Sheet-metal interior plate bend (sketched bend): folds a flat sheet along a bend line offset inward from a straight edge while preserving the flat blank length. */
  | { readonly kind: 'sheet-bend'; readonly target: string; readonly edge: string; readonly distance?: CadPartDim; readonly angle?: number; readonly bendRadius?: CadPartDim; readonly offsets?: readonly [CadPartDim, CadPartDim]; readonly flip?: boolean }
  /** Sheet Metal Path Flange (#1335): sweeps a sheet-metal flange profile along a connected G1 path of lines and tangent arcs (sketch, segments, polyline path, or connected sheet edges), producing exact planes/cylinders/tori and unfolding cleanly into flat patterns and DXF. */
  | { readonly kind: 'sheet-path-flange'; readonly target?: string; readonly edges?: readonly string[]; readonly sketch?: string; readonly segments?: readonly CadPartPathSegment[]; readonly path?: readonly CadPartPoint2[]; readonly closed?: boolean; readonly plane?: CadPartSketchPlane; readonly side?: 'left' | 'right'; readonly direction?: 'up' | 'down'; readonly width?: CadPartDim; readonly height?: CadPartDim; readonly length?: CadPartDim; readonly angle?: number; readonly thickness?: CadPartDim; readonly bendRadius?: CadPartDim; readonly kFactor?: number; readonly bendTable?: BendTable; readonly measure?: 'outer' | 'inner' | 'tangent'; readonly position?: 'material-inside' | 'material-outside' | 'bend-outside' }
  /** Formed stiffening bead (#1335) pressed along open or closed lines/arcs on a planar sheet face with `rounded`, `lance`, or `flat` end condition and flat-pattern form annotations. */
  | { readonly kind: 'sheet-bead'; readonly target: string; readonly face: string; readonly sketch?: string; readonly segments?: readonly CadPartPathSegment[]; readonly path?: readonly CadPartPoint2[]; readonly closed?: boolean; readonly width: CadPartDim; readonly depth: CadPartDim; readonly draftAngle?: number; readonly filletRadius?: CadPartDim; readonly endCondition?: 'rounded' | 'lance' | 'flat'; readonly direction?: 'up' | 'down' }
  /** Stamped directional sheet-metal louver (or linear stack of louvers) on a planar sheet skin face (#2535). */
  | { readonly kind: 'sheet-louver'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly length: CadPartDim; readonly width: CadPartDim; readonly height: CadPartDim; readonly count?: number; readonly spacing?: CadPartDim; readonly angle?: number; readonly direction?: 'up' | 'down' }
  /** Stamped U-bridge cable-tie / clip loop punched from a planar sheet-metal skin face (#2760). */
  /** Stamped burring / drawn flanged collar (extruded hole) on a planar sheet-metal skin face (#2795). */
  | { readonly kind: 'sheet-extruded-hole'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly innerDiameter: CadPartDim; readonly height: CadPartDim; readonly wallThickness?: CadPartDim; readonly flare?: CadPartDim; readonly count?: number; readonly spacing?: CadPartDim; readonly angle?: number; readonly direction?: 'up' | 'down' }
  | { readonly kind: 'sheet-bridge-lance'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly length: CadPartDim; readonly width: CadPartDim; readonly height: CadPartDim; readonly legAngle?: number; readonly count?: number; readonly spacing?: CadPartDim; readonly angle?: number; readonly direction?: 'up' | 'down' }
  /** Electrical conduit / enclosure sheet-metal knock-out with retaining micro-tabs and optional dual concentric outer ring (#2790). */
  | { readonly kind: 'sheet-knockout'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly diameter: CadPartDim; readonly outerDiameter?: CadPartDim; readonly kerfWidth?: CadPartDim; readonly tabCount?: number; readonly tabWidth?: CadPartDim; readonly angle?: number; readonly depth?: CadPartDim }
  /** Twin parallel raised sheet-metal PCB / slide-panel card guide rails (lanced bridge or embossed sealed, #2824). */
  | { readonly kind: 'sheet-card-guide'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly style?: 'lanced' | 'embossed'; readonly length: CadPartDim; readonly slotWidth: CadPartDim; readonly railHeight: CadPartDim; readonly railWidth?: CadPartDim; readonly leadIn?: CadPartDim; readonly angle?: number }
  | { readonly kind: 'sheet-half-shear'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly shape?: 'round' | 'obround'; readonly diameter: CadPartDim; readonly slotLength?: CadPartDim; readonly depth: CadPartDim; readonly chamfer?: CadPartDim; readonly recess?: boolean; readonly direction?: 'up' | 'down'; readonly angle?: number }
  /** Stamped 3-sided sheared & bent retaining / wire-clip / grounding lance tab (#2940). */
  | { readonly kind: 'sheet-lance-tab'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly length: CadPartDim; readonly width: CadPartDim; readonly bendAngle?: number; readonly holeDiameter?: CadPartDim; readonly direction?: 'up' | 'down'; readonly angle?: number }
  /** Stamped sheet-metal dimple / emboss standoff (round, rectangle, or hex) with optional central pilot hole (#2594). */
  | { readonly kind: 'sheet-dimple'; readonly target: string; readonly face: string; readonly center: CadPartPoint2; readonly shape?: 'round' | 'rectangle' | 'hex'; readonly size: CadPartDim; readonly length?: CadPartDim; readonly depth: CadPartDim; readonly draftAngle?: number; readonly holeDiameter?: CadPartDim; readonly angle?: number; readonly direction?: 'up' | 'down' }
  /** Convert a planar-plate solid (or update an existing sheet body) into a Sheet Metal body with auto-detected or verified thickness and bend rules (#2612). */
  | { readonly kind: 'sheet-convert'; readonly target: string; readonly face: string; readonly thickness?: CadPartDim; readonly bendRadius: CadPartDim; readonly kFactor?: number; readonly bendTable?: BendTable; readonly unfoldMethod?: 'k_factor' | 'deduction' | 'allowance'; readonly bendDeduction?: number; readonly bendAllowance?: number; readonly referenceAngle?: number; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  /** Recognize a uniform-thickness shell or imported STEP solid into a Sheet Metal body with automatic opposite-skin pairing, non-uniform thickness refusal, DIN 6935 Bend/Roll classification, and optional `newRule` auto-generation (#3868). */
  | { readonly kind: 'sheet-recognize'; readonly target: string; readonly face?: string; readonly thickness?: CadPartDim; readonly bendRadius?: CadPartDim; readonly kFactor?: number; readonly bendTable?: BendTable; readonly unfoldMethod?: 'k_factor' | 'deduction' | 'allowance'; readonly bendDeduction?: number; readonly bendAllowance?: number; readonly referenceAngle?: number; readonly newRule?: boolean | { readonly kFactor?: number; readonly bendRadius?: CadPartDim; readonly unfoldMethod?: 'k_factor' | 'deduction' | 'allowance'; readonly bendDeduction?: number; readonly bendAllowance?: number; readonly referenceAngle?: number; readonly rollRatioThreshold?: number }; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  /** Stamped triangular or flat-back stiffening gusset pressed across a sheet-metal bend (#2652). */
  | { readonly kind: 'sheet-gusset'; readonly target: string; readonly face: string; readonly width: CadPartDim; readonly leg1: CadPartDim; readonly leg2?: CadPartDim; readonly profile?: 'triangular' | 'flat'; readonly stamped?: boolean; readonly count?: number; readonly spacing?: CadPartDim; readonly offset?: CadPartDim }
  /** Constant-thickness sheet-metal lofted flange transition (square-to-round / hopper / shroud) bridging two sketches (#2707). */
  | { readonly kind: 'sheet-lofted-flange'; readonly sketchA: string; readonly sketchB: string; readonly thickness: CadPartDim; readonly bendRadius: CadPartDim; readonly kFactor?: number; readonly bendTable?: BendTable; readonly forming?: 'bent' | 'formed'; readonly facetsPerQuarter?: number; readonly side?: 'outside' | 'inside' | 'midplane'; readonly seamGap?: CadPartDim }
  /** Sketch-bounded sheet metal perforation (#1336): punches hex, round, square, or slotted whole-hole arrays strictly inside a planar sheet face and optional closed sketch/profile boundary with margin and bend-zone clearances and flat-pattern DXF preservation. */
  | { readonly kind: 'sheet-perforate'; readonly target: string; readonly face: string; readonly boundarySketch?: string; readonly sketch?: string; readonly profiles?: readonly (readonly CadPartPathSegment[])[]; readonly plane?: CadPartSketchPlane; readonly pattern: 'hex' | 'round' | 'square' | 'slotted'; readonly holeSize: CadPartDim; readonly slotLength?: CadPartDim; readonly pitch: CadPartDim; readonly pitchY?: CadPartDim; readonly margin?: CadPartDim; readonly bendMargin?: CadPartDim; readonly angle?: number }
  /** Tab & Slot joinery: extrudes evenly spaced rectangular tabs on `plateA`'s straight `edge` and cuts matching clearance slots into `plateB`'s planar `face` (`<id>/0` for plateA, `<id>/1` for plateB). */
  | { readonly kind: 'tab-and-slot'; readonly plateA: string; readonly edge: string; readonly plateB: string; readonly face: string; readonly length: CadPartDim; readonly height: CadPartDim; readonly count?: number; readonly pitch?: CadPartDim; readonly edgeOffset?: CadPartDim; readonly clearance?: CadPartDim; readonly through?: boolean; readonly slotDepth?: CadPartDim; readonly bypass?: boolean }
  /** Interlocking alternating Finger Joints between two crossing planar plates (`<id>/0` for plateA, `<id>/1` for plateB). */
  | { readonly kind: 'finger-joint'; readonly plateA: string; readonly plateB: string; readonly fingerCount?: number; readonly fingerWidth?: CadPartDim; readonly clearance?: CadPartDim; readonly startWithTab?: boolean; readonly bypass?: boolean }
  /** CNC Dogbone circular corner reliefs (`classic-dogbone`, `t-bone`, or `minimal`) sized to `bitDiameter` at concave pocket/slot corners. */
  | { readonly kind: 'dogbone'; readonly target: string; readonly edges?: readonly string[]; readonly faces?: readonly string[]; readonly bitDiameter: CadPartDim; readonly style?: 'classic-dogbone' | 't-bone' | 'minimal'; readonly flip?: boolean }
  /** Hollowed to walls `thickness` thick; `open` names removed faces. On an original upright orthogonal L, literal `floorThickness` alone needs a top opening and `ceilingThickness` alone needs a bottom opening. Both fields together need no openings and set the two caps of one internal cavity. All support default Round or explicit `sharp`/`arc` join. Explicit `join` without an independent cap is for an original upright orthogonal L, closed or with only its original top or bottom opened; absent keeps the incumbent route. */
  | { readonly kind: 'shell'; readonly target: string; readonly thickness: CadPartDim; readonly floorThickness?: number; readonly ceilingThickness?: number; readonly open?: readonly string[]; readonly join?: 'sharp' | 'arc'; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Independent walls of an original cardinal box or generalized named-face solid (`open[]` + `walls`). */
  | { readonly kind: 'shell-walls'; readonly target: string; readonly opening?: string | null; readonly secondOpening?: string; readonly thirdOpening?: string; readonly fourthOpening?: string; readonly open?: readonly string[]; readonly join?: 'sharp' | 'arc'; readonly walls: Readonly<Record<string, number>>; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /**
   * Constant equal-leg 45° bevel (`distance`), two-distance asymmetric bevel (`distance` + `distance2`), or
   * distance-angle bevel (`distance` + `angle` in (0°, 90°)). Legs map deterministically to the two incident
   * faces ordered by canonical face name (ignoring `#k` suffixes); `flip: true` swaps the two legs.
   */
  | { readonly kind: 'chamfer'; readonly target: string; readonly edges: readonly string[]; readonly distance: CadPartDim; readonly distance2?: CadPartDim; readonly angle?: number; readonly flip?: boolean; readonly overflow?: 'auto' | 'none'; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  /** Vertical edges of upright bodies. */
  /**
   * `radius` rounds the edges with one radius. `radii` instead gives the radius at points of the edges (2–16, each on
   * one of them; R10.5, D100): between them it varies smoothly by arc length along each chain (shape-preserving cubic,
   * two points: linear), carried on at its end slopes past the outer points of an open chain (it must stay positive
   * to the chain's ends), periodic round a closed one. Give one of them. A point with `atEnd: true` is the radius at an end
   * of the open chain the edges make: evaluated, it is the chain end nearest its `at` (the two of a pair at the two ends), so
   * it follows the ends when an earlier feature moves them. `fraction` binds one or two interior points to a single
   * native straight edge oriented by the two authored end points. Give the start, increasing fractions strictly
   * inside (0, 1), then the end. Two fractional points require one convex edge without tangent continuations.
   */
  /**
   * `section` (R10.5b, D103): the fillet's shape across — `circular` (the default, the rolling ball's arc); `conic` with
   * `rho` in (0, 1) (0.5 a parabola, less flatter, more fuller); `g2`, curvature-continuous with the faces, `tension` in
   * (0, 1) (0.5 when left out). Not circular: the rolling ball's chains, not where it rolls round or onto an edge.
   */
  | {
    readonly kind: 'fillet';
    readonly target: string;
    readonly edges: readonly string[];
    readonly radius?: CadPartDim;
    readonly edgeRadii?: readonly CadPartDim[];
    readonly radii?: readonly { readonly at: CadPartPoint3; readonly radius: CadPartDim; readonly atEnd?: true; readonly fraction?: number }[];
    readonly continuity?: FilletContinuity;
    readonly corner?: FilletCornerMode;
    readonly setback?: CadPartDim;
    readonly section?: { readonly kind: 'circular' } | { readonly kind: 'conic'; readonly rho: number } | { readonly kind: 'g2'; readonly tension?: number };
    readonly keepTopEdge?: boolean;
    readonly rollOver?: boolean;
    readonly overflow?: 'auto' | 'none';
    readonly expect?: Readonly<Record<string, CadPartNameSignature>>;
  }
  /** Auto-Defeature (#2192 Item 3): batch removes small holes, fillets, chamfers, pockets, and bosses below thresholds while honoring `keepFaces`. */
  | { readonly kind: 'defeature'; readonly target: string; readonly removeHoles?: boolean | { readonly maxDiameter?: number; readonly includeThrough?: boolean; readonly includeBlind?: boolean }; readonly removeFillets?: boolean | { readonly maxRadius?: number }; readonly removeChamfers?: boolean | { readonly maxWidth?: number }; readonly removePockets?: boolean | { readonly maxDepth?: number }; readonly removeBosses?: boolean | { readonly maxDiameter?: number }; readonly keepFaces?: readonly string[] }
  /** Spherical or elliptical Dome cap on a planar face (#2173 Part 7), convex outward or concave inward dish. */
  | { readonly kind: 'dome'; readonly target: string; readonly face: string; readonly height: CadPartDim; readonly shape?: 'spherical' | 'elliptical'; readonly direction?: 'convex' | 'concave' }
  /** Split Line (#2173 Part 7): partitions one or more faces by sketch projection, plane intersection, or draft silhouette isocline without altering solid volume. */
  | { readonly kind: 'split-line'; readonly target: string; readonly faces: readonly string[]; readonly mode: 'projection' | 'intersection' | 'silhouette'; readonly sketch?: string; readonly direction?: CadPartPoint3; readonly plane?: { readonly origin: CadPartPoint3; readonly normal: CadPartPoint3 }; readonly pull?: CadPartPoint3 }
  /** Simultaneous Sheet Metal Flat-Pattern Cut -> Refold (#2173 Part 5): cuts a 2D circle, rectangle, slot, or polygon specified in normalized flat-pattern coordinates back onto the folded 3D sheet (single flange or across bends). */
  | { readonly kind: 'sheet-flat-cut'; readonly target: string; readonly cut: { readonly kind: 'circle'; readonly center: CadPartPoint2; readonly radius: CadPartDim } | { readonly kind: 'rectangle'; readonly center: CadPartPoint2; readonly width: CadPartDim; readonly height: CadPartDim; readonly angleDeg?: number } | { readonly kind: 'slot'; readonly center: CadPartPoint2; readonly length: CadPartDim; readonly width: CadPartDim; readonly angleDeg?: number } | { readonly kind: 'polygon'; readonly points: readonly CadPartPoint2[] }; readonly fixedFace?: string }
);
/**
 * A sheet's K (R12.4, D120): one `kFactor` for every bend, or a `bendTable` (rows of T, R, angle → K, BA or BD, each
 * citing a source or saying it is an estimate) giving each bend's — one of them, no default.
 */
export type CadPartSheetK =
  | { readonly kFactor: number; readonly bendTable?: undefined; readonly unfoldMethod?: 'k_factor'; readonly bendDeduction?: undefined; readonly bendAllowance?: undefined; readonly referenceAngle?: number; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  | { readonly bendTable: BendTable; readonly kFactor?: undefined; readonly unfoldMethod?: undefined; readonly bendDeduction?: undefined; readonly bendAllowance?: undefined; readonly referenceAngle?: undefined; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  | { readonly unfoldMethod: 'deduction'; readonly bendDeduction: number; readonly referenceAngle?: number; readonly kFactor?: undefined; readonly bendTable?: undefined; readonly bendAllowance?: undefined; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  | { readonly unfoldMethod: 'allowance'; readonly bendAllowance: number; readonly referenceAngle?: number; readonly kFactor?: undefined; readonly bendTable?: undefined; readonly bendDeduction?: undefined; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number };
export interface CadPartDocument {
  readonly format: 'barocss-cad-part'; readonly version: 1; readonly units: 'mm';
  readonly parameters: Readonly<Record<string, number>>;
  readonly features: readonly CadPartFeature[];
}
export type CadPartLoftSection = ({ readonly sketch: string; readonly profile?: never } & (
  | { readonly z: CadPartDim; readonly frame?: never }
  /** An explicit world frame replaces the sketch's placement, keeping its local profile coordinates. */
  | { readonly frame: LoftSectionFrame; readonly z?: never }
)) | { readonly profile: Exclude<LoftSectionInput['profile'], readonly ProfileSegmentInput[]>; readonly frame: LoftSectionFrame; readonly sketch?: never; readonly z?: never };
export type CadPartSweepStep = { readonly kind: 'straight'; readonly length: CadPartDim } | { readonly kind: 'bend'; readonly radius: CadPartDim; readonly angle: number; readonly toward: 'x' | '-x' | 'y' | '-y' };
/**
 * A frame's corners (FR3a, D125): where exactly two members end at a skeleton point, `default` finishes them — `mitre`
 * (both cut on the plane halfway between them), `butt` (one runs through to cover the other, which ends on its face) or
 * `none` (left square, overlapping); `mitre` when left out — and `at` sets a point apart (`through`: the member that runs
 * on at a butt; by default the larger section, the lower index on a tie). `corners` left out: no corner is finished (an
 * FR2 frame as it was).
 * Points where three or more members end are left as they are (an ordered trim, FR3b) and reported square.
 */
export interface CadPartFrameCorners {
  readonly default?: 'mitre' | 'butt' | 'none';
  /** Full joint clearance in mm; a mitre moves each plane by gap/2. */
  readonly gap?: CadPartDim;
  /** Where three or more members end (FR3b, D126): `order` (an ordered trim: the larger sections first, then the lower index) or `none` (the default: left square). */
  readonly multi?: 'order' | 'none';
  /** Where members end on another's length — a T-joint (FR3b): `butt` (on its box face), `cope` (to its envelope) or `none` (the default). */
  readonly tee?: 'butt' | 'cope' | 'none';
  /** A point set apart: `through` at a butt or cope; `trim` at a butt (`face`, the default, or `envelope`); `order` at an ordered trim (its members, the first running through). */
  readonly at?: readonly { readonly point: number; readonly kind: 'mitre' | 'butt' | 'cope' | 'order' | 'none'; readonly through?: number; readonly trim?: 'face' | 'envelope'; readonly order?: readonly number[]; readonly gap?: CadPartDim; readonly notch?: CadPartFrameNotch }[];
}
export type CadPartFrameNotch = { readonly kind: 'holesaw'; readonly diameter: CadPartDim; readonly offset?: CadPartDim } | { readonly kind: 'v'; readonly depth: CadPartDim; readonly angle: CadPartDim };
/** A member's end trimmed to a plane (the side holding its other end kept) or to an earlier body (FR3b, D126). */
export type CadPartFrameTrim = { readonly member: number; readonly end: 'start' | 'end' } & ({ readonly plane: { readonly origin: CadPartPoint3; readonly normal: CadPartPoint3 } } | { readonly body: string });
/** One member of a frame set apart (FR2, D124): its own section, anchor, offset, roll or mirror. */
export interface CadPartFrameOverride { readonly member: number; readonly section?: CadPartSection; readonly anchor?: FrameAnchor; readonly offset?: readonly [CadPartDim, CadPartDim]; readonly roll?: number; readonly mirror?: boolean }
/** A member's section (FR1, D123): a kind and its dimensions, or a closed sketch. */
export type CadPartFrameSegment = readonly [number, number] | { readonly from: number; readonly to: number; readonly through: number } | { readonly from: number; readonly to: number; readonly center: CadPartPoint3 };

export type CadPartSection =
  | { readonly kind: 'rect-tube'; readonly width: CadPartDim; readonly height: CadPartDim; readonly wall: CadPartDim; readonly outerRadius: CadPartDim; readonly innerRadius?: CadPartDim }
  | { readonly kind: 'round-tube'; readonly diameter: CadPartDim; readonly wall: CadPartDim }
  | { readonly kind: 'angle'; readonly legX: CadPartDim; readonly legY: CadPartDim; readonly thickness: CadPartDim; readonly rootRadius: CadPartDim; readonly toeRadius: CadPartDim }
  | { readonly kind: 'channel'; readonly height: CadPartDim; readonly width: CadPartDim; readonly web: CadPartDim; readonly flange: CadPartDim; readonly rootRadius: CadPartDim; readonly toeRadius?: CadPartDim; readonly flangeSlope?: CadPartDim }
  | { readonly kind: 'i-beam'; readonly height: CadPartDim; readonly width: CadPartDim; readonly web: CadPartDim; readonly flange: CadPartDim; readonly rootRadius: CadPartDim; readonly toeRadius: CadPartDim; readonly flangeSlope: CadPartDim }
  | { readonly kind: 'tslot'; readonly size: CadPartDim; readonly cells: 1 | 2; readonly openSlots?: number; readonly opening: CadPartDim; readonly lip: CadPartDim; readonly undercut: CadPartDim; readonly depth: CadPartDim; readonly bore: CadPartDim }
  | { readonly kind: 'sketch'; readonly sketch: string }
  /** A size from a section table (R12c.7, D162): the user's rows of one kind, inline; checked whole, a size it lacks refused. */
  | { readonly kind: 'table'; readonly table: SectionTable; readonly size: string };
export type CadPartErrorCode = 'FORMAT' | 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'CAPABILITY' | 'GEOMETRY';
/** Complete declared endpoint manifest for one frame; rebuild after an atomic retry removes a component. */
export interface CadPartBeadSharing {
  readonly version: 1; readonly policy: 'equal-length';
  /** Complete active endpoint manifest for this frame; membership is not a geometric component. */
  readonly joints: readonly (BeadJointRef & { readonly leg: CadPartDim })[];
}
export interface CadPartOutputDiagnostic {
  readonly code: 'FEATURE_PATTERN_NO_EFFECT' | 'FEATURE_PATTERN_DISJOINT_COPIES' | CosmeticThreadWarningCode;
  readonly message: string;
  readonly warning: true;
}
export interface PatternStep {
  readonly op: 'union' | 'difference';
  readonly solid: Solid;
}
export interface HoleAxisSpec {
  readonly origin: Point;
  readonly dir: Point;
}
export interface PatternAudit {
  readonly featureId: string;
  readonly volumeBefore: number;
  readonly bodiesBefore: number;
  readonly copyCount: number;
  readonly hasUnion: boolean;
}
export interface CadPartOutput {
  /** The feature id, or `id/k` for one part of a multi-part feature. */
  readonly id: string; readonly feature: string;
  /** 'upright': a Z-prismatic solid (closed-form mass, curved Booleans); otherwise a general B-rep. */
  readonly representation: 'upright' | 'planar' | 'curved' | 'faceted';
  readonly brep: Brep;
  readonly bodyCount: number;
  /** Serializable B-rep topology lineage (TNP v2) recorded across modeling operations on this output. */
  readonly lineage?: BrepLineageTable;
  /** Sampled fit of a native Sweep, recomputed from its authored rail. */
  readonly sweepFit?: OpenSweepFitReport;
  /** Closed-reference qualification; mass requires this evaluation's owned live provider. */
  readonly cylindricalWrap?: CylindricalWrapReport;
  // (R7.3b: its results are functions over it — massPropertiesOf, surfaceAreaOf, checkOutput, exportStl, exportStep, flatPatternOf.)
  /** A generated gear's report: its dimensions, the measured flank deviation, its diagnostics (R6a). */
  readonly gear?: SpurGearReport;
  /** A gear's placement (spec, centre, face plane, turn; the gear it meshes with). */
  readonly gearPlacement?: GearPlacement;
  /** A rack's report and placement (R6a.5b). */
  readonly rack?: SpurRackReport;
  readonly rackPlacement?: RackPlacement;
  /** An internal gear's report and placement (R12b.2a). */
  readonly internalGear?: InternalGearReport;
  readonly internalGearPlacement?: PlacedInternalGear;
  /** A bevel gear's report and placement (R12b.3). */
  readonly bevelGear?: BevelGearReport;
  readonly bevelGearPlacement?: BevelGearPlacement;
  /** A worm's report and placement (R12b.5). */
  readonly worm?: WormReport;
  readonly wormPlacement?: WormPlacement;
  /** A throated worm wheel's report and placement (R12b.6). */
  readonly wormWheel?: ThroatedWheelReport;
  readonly wormWheelPlacement?: PlacedThroatedWheel;
  /** A spring's report: its dimensions, rate and stresses, the sweep's measured fit (R12c.1a; extension and torsion R12c.1b). */
  readonly spring?: SpringReport | HookedSpringReport;
  /** A cam's report: its program, pressure angle, curvature, fit and the follower's sweep on the built profile (R12c.6a). */
  readonly cam?: CamReport;
  /** A drive element's report (R12c.6b): a sprocket's, a pulley's, a belt's or chain's, a coupling's (a bought item). */
  readonly sprocket?: SprocketReport; readonly pulley?: PulleyReport; readonly belt?: BeltReport; readonly coupling?: CouplingReport;
  /** A connector's opening report (R12c.7): its frame, the body's fit, the keep-out; on a body, its overlap with the panel. */
  readonly connector?: ConnectorReport; readonly connectorBody?: { readonly row: string; readonly overlap: number };
  /** A shaft's report: its steps, keyseats, grooves and holes (R12c.3a). */
  readonly shaft?: ShaftReport;
  /** A key's, a keyway's, a ring's or a pin's report and checks (R12c.3b). */
  readonly key?: KeyReport; readonly keyway?: KeywayReport; readonly ring?: RingReport; readonly pin?: PinReport;
  /** A bearing's report: its row, seat, housing, fits and warnings (R12c.4). */
  readonly bearing?: BearingReport;
  /** An O-ring gland's check and the ring's free overlap with its sealing surface (R12c.5). */
  readonly gland?: GlandReport; readonly oring?: { readonly ring: string; readonly overlap: number; readonly stretchedCrossSection: number };
  /** A SubD body's make-up: steps, caps and their distance from the limit surface (R7, D79). */
  readonly subd?: SubdSummary;
  /** A band surface's report: patches, closed or open, exactness, the measured boundary deviation (B2). */
  readonly band?: CadBandReport;
  /** Conformal surface emboss/deboss/split-face report. */
  readonly surfaceEmboss?: SurfaceEmbossReport;
  readonly surfacePatch?: SurfacePatchReport;
  readonly surfaceExtrude?: ExtrudeSurfaceSheetReport;
  readonly surfaceRevolve?: RevolveSurfaceSheetReport;
  readonly railRevolve?: RailRevolveReport;
  readonly surfaceLoft?: LoftSurfaceSheetReport;
  readonly surfaceSweep?: SweepSurfaceSheetReport;
  readonly capSurface?: CapSurfaceSheetReport;
  readonly reverseSurface?: ReverseSurfaceSheetReport;
  readonly unstitchSurface?: UnstitchSurfaceSheetReport;
  readonly untrimSurface?: UntrimSurfaceSheetReport;
  readonly blendSurface?: BlendSurfaceReport;
  readonly networkSurface?: NetworkSurfaceReport;
  readonly offsetSurface?: OffsetSurfaceSheetReport;
  readonly ruledSurface?: RuledSurfaceReport;
  readonly trimSurface?: TrimSurfaceReport;
  readonly extendSurface?: ExtendSurfaceReport;
  readonly boundaryFill?: { readonly selectedCellIndices: readonly number[]; readonly cells: readonly BoundaryFillCellInfo[]; readonly volume: number; readonly surfaceArea: number; readonly genus: number; readonly strictValid: boolean };
  /** A decimated mesh's report: triangles before and after, why it stopped, the measured distance both ways (R9, D85). */
  readonly decimate?: DecimateReport;
  /** Recognition summary when converted from a triangle mesh into analytic B-rep faces. */
  readonly recognition?: MeshToCadReport;
  /** A general fillet's reports (R10.2, D89), one a rolling-ball tool: its stations, patches and measured deviations. */
  readonly fillet?: readonly FilletReport[];
  /** Native edge-filleting targets on the original body, including tangent continuation. */
  readonly filletTargets?: readonly string[];
  /** Native Chamfer targets on the original body, including known tangent continuation. */
  readonly chamferTargets?: readonly string[];
  /** A mesh body's shell (R11.3, D114): the wall asked for and the wall its offset achieves, measured. */
  readonly shell?: MeshShellReport;
  /** Offset approximation deviation bound reported by a NURBS or mixed-face Shell (`offsetCavity`, `offsetShell`, `regionShellWithReport`). */
  readonly shellOffset?: OffsetCavityReport;
  /** A sheet-metal body's rules and bends (R12.1, D116); carried through holes and cuts (R12.2). */
  readonly sheet?: SheetReport;
  /** A structural member's section, line and frame (FR1, D123). */
  readonly member?: FrameMemberReport;
  /** A gusset's and an end cap's report (FRk1, D165): what the weld list and the BOM read. */
  readonly gusset?: GussetReport; readonly endCap?: EndCapReport;
  /** A fillet weld bead's report (FRk2, D166): its joint, leg, seam and volume. */
  readonly bead?: BeadReport;
  /** Thread form, start offset, and optional ISO tolerance class metadata on threaded parts/faces. */
  readonly thread?: CadPartThreadMetadata;
  /** Lightweight cosmetic thread bindings attached to cylindrical faces of this output (#3858). */
  readonly cosmeticThreads?: readonly CadPartCosmeticThread[];
  readonly dome?: FaceDomeReport;
  readonly crushRib?: CrushRibReport;
  readonly knurl?: KnurlReport;
  /** Non-fatal modeling diagnostics (e.g. a feature pattern whose copies miss the target solid). */
  readonly diagnostics?: readonly CadPartOutputDiagnostic[];
}
export interface CadPartThreadMetadata {
  readonly diameter: number;
  readonly pitch: number;
  readonly flankAngle: number;
  readonly startOffset: number;
  readonly toleranceClass?: string;
  readonly hand: 'right' | 'left';
  readonly external?: boolean;
}
export interface CadPartCurveOutput {
  readonly id: string;
  readonly feature: string;
  readonly curves: readonly Curve[];
  readonly report: ProjectCurveReport;
}
export interface CadPartSnapshot {
  readonly document: CadPartDocument;
  /** Parts no later feature consumes, in feature order. */
  readonly outputs: readonly CadPartOutput[];
  /** First-class 3D curve outputs (e.g., `project-curve`), in feature order. */
  readonly curves?: readonly CadPartCurveOutput[];
  readonly features: readonly { readonly id: string; readonly kind: CadPartFeature['kind']; readonly dependencies: readonly string[] }[];
  /** Features computed in this evaluation, and features reused unchanged from the previous one. */
  readonly recomputation: { readonly evaluated: readonly string[]; readonly reused: readonly string[] };
  /** With `profile`: each feature's cost, by id (a reused feature's is its lookup). */
  readonly profile?: Readonly<Record<string, CadPartFeatureProfile>>;
  // (R7.3b: outputOf, reevaluate and saveCadPart over it.)
}
export type Solid = { readonly kind: 'upright'; readonly solid: PrismaticSolid } | { readonly kind: 'brep'; readonly brep: Brep };
/** `history`: an upright body of one section and the edge finishes applied to it since (for shell). */
export interface Finish { readonly kind: 'chamfer' | 'fillet'; readonly edges: readonly string[]; readonly size: number; readonly id: string; /** A variable radius (D100), the radius at points of the edges. */ readonly radii?: readonly { readonly at: Point; readonly radius: number }[] }
/** `moved`: the part this one is a moved (turned, mirrored, uniformly scaled) copy of, for shell. */
export interface Part {
  readonly solid: Solid; brep?: Brep; readonly mass?: (density: number) => MassProperties;
  readonly lineageOp?: PartLineageSpec<Part>;
  readonly sweepFit?: OpenSweepFitReport;
  readonly cylindricalWrap?: CylindricalWrapReport;
  readonly history?: { readonly base: PrismaticSolid; readonly finishes: readonly Finish[] };
  readonly moved?: { readonly from: Part; readonly m: BrepAffine['matrix']; readonly o: Point };
  /** How a revolved or swept body was made (shell erodes its section and makes it again). */
  readonly revolved?: RevolveInput;
  readonly swept?: { readonly profile: readonly ProfileSegmentInput[]; readonly holes?: readonly (readonly ProfileSegmentInput[])[]; readonly steps: readonly SweepStep[]; readonly sideTags?: readonly string[]; readonly holeTags?: readonly (readonly string[])[] };
  /** A generated gear's report (R6a), and where it stands (its spec, centre, face plane, turn). */
  readonly gear?: SpurGearReport;
  readonly gearPlace?: GearPlacement;
  /** A generated rack's report and placement (R6a.5b). */
  readonly rack?: SpurRackReport;
  readonly rackPlace?: RackPlacement;
  /** An internal gear's report and placement (R12b.2a). */
  readonly internalGear?: InternalGearReport;
  readonly internalPlace?: PlacedInternalGear;
  readonly bevelGear?: BevelGearReport;
  readonly bevelPlace?: BevelGearPlacement;
  readonly worm?: WormReport;
  readonly wormPlace?: WormPlacement;
  readonly wormWheel?: ThroatedWheelReport;
  readonly wormWheelPlace?: PlacedThroatedWheel;
  readonly spring?: SpringReport | HookedSpringReport;
  readonly cam?: CamReport;
  readonly sprocket?: SprocketReport; readonly pulley?: PulleyReport; readonly belt?: BeltReport; readonly coupling?: CouplingReport;
  readonly connector?: ConnectorReport; readonly connectorBody?: { readonly row: string; readonly overlap: number };
  readonly shaft?: ShaftReport;
  readonly shaftPlace?: BrepAffine;
  readonly key?: KeyReport; readonly keyway?: KeywayReport; readonly ring?: RingReport; readonly pin?: PinReport;
  readonly bearing?: BearingReport;
  readonly gland?: GlandReport; readonly glandPlace?: GlandPlace; readonly oring?: { readonly ring: string; readonly overlap: number; readonly stretchedCrossSection: number };
  readonly subd?: SubdSummary;
  /** A band surface's report (B2). */
  readonly band?: CadBandReport;
  /** Conformal surface emboss/deboss/split-face report. */
  readonly surfaceEmboss?: SurfaceEmbossReport;
  readonly surfacePatch?: SurfacePatchReport;
  readonly surfaceExtrude?: ExtrudeSurfaceSheetReport;
  readonly surfaceRevolve?: RevolveSurfaceSheetReport;
  readonly railRevolve?: RailRevolveReport;
  readonly surfaceLoft?: LoftSurfaceSheetReport;
  readonly surfaceSweep?: SweepSurfaceSheetReport;
  readonly capSurface?: CapSurfaceSheetReport;
  readonly reverseSurface?: ReverseSurfaceSheetReport;
  readonly unstitchSurface?: UnstitchSurfaceSheetReport;
  readonly untrimSurface?: UntrimSurfaceSheetReport;
  readonly blendSurface?: BlendSurfaceReport;
  readonly networkSurface?: NetworkSurfaceReport;
  readonly offsetSurface?: OffsetSurfaceSheetReport;
  readonly ruledSurface?: RuledSurfaceReport;
  readonly trimSurface?: TrimSurfaceReport;
  readonly extendSurface?: ExtendSurfaceReport;
  readonly boundaryFill?: { readonly selectedCellIndices: readonly number[]; readonly cells: readonly BoundaryFillCellInfo[]; readonly volume: number; readonly surfaceArea: number; readonly genus: number; readonly strictValid: boolean };
  readonly decimate?: DecimateReport;
  readonly recognition?: MeshToCadReport;
  readonly fillet?: readonly FilletReport[];
  readonly filletTargets?: readonly string[];
  readonly chamferTargets?: readonly string[];
  readonly shell?: MeshShellReport;
  readonly shellOffset?: OffsetCavityReport;
  readonly sheet?: SheetReport;
  readonly member?: FrameMemberReport;
  /** A frame member's placement as built (FRk1): its section on its line, its length and how far each end runs on, its face prefix. */
  readonly memberPlace?: MemberPlaced;
  readonly gusset?: GussetReport; readonly endCap?: EndCapReport;
  /** A gusset's placement as built (FRk2: its beads): its plane's frame and corner, its legs, clip, thickness and offset. */
  readonly gussetPlace?: GussetPlaced;
  readonly bead?: BeadReport;
  readonly thread?: CadPartThreadMetadata;
  readonly cosmeticThreads?: readonly CadPartCosmeticThread[];
  readonly dome?: FaceDomeReport;
  readonly crushRib?: CrushRibReport;
  readonly knurl?: KnurlReport;
  /** Internal patternable steps extracted by feature builders (holes, blind drills, ribs, reliefs, enclosure features). */
  readonly patternSteps?: readonly PatternStep[];
  /** Internal coaxial drill axis used to bundle coaxial counterbores into hole pattern steps. */
  readonly holeAxis?: HoleAxisSpec;
  /** Internal non-fatal diagnostics surfaced on CadPartOutput. */
  readonly diagnostics?: readonly CadPartOutputDiagnostic[];
  /** Internal deferred pattern volume/topology audit evaluated when the output B-rep materializes. */
  readonly patternAudit?: PatternAudit;
}
/** A rack as placed: its pitch line from `origin` along `angle` (radians); the gear it meshes with, if any. */
export interface RackPlacement { readonly spec: SpurRackSpec; readonly origin: XY; readonly angle: number; readonly from: number; readonly meshesWith?: string; readonly driver?: GearPlacement }
/** A spur gear as placed: its spec, axis through `center` along +Z from `from`, turned by `rotation` (radians). */
export interface GearPlacement {
  readonly spec: SpurGearSpec; readonly center: XY; readonly from: number; readonly rotation: number;
  /** A meshing gear: the feature it meshes with, and that gear's placement (for the pair checks, checkPlacedSpurGears). */
  readonly meshesWith?: string; readonly driver?: GearPlacement;
  /** A pinion meshing inside a ring (R12b.2a): the ring's placement (checkPlacedInternalGears). */
  readonly ring?: PlacedInternalGear;
}
/** A worm as placed (R12b.5): its frame and turn; the wheel it meshes with and that one's placement. */
export interface WormPlacement extends PlacedWorm { readonly meshesWith?: string; readonly wheel?: GearPlacement; readonly throatedWheel?: PlacedThroatedWheel }
/** A bevel gear as placed (R12b.3): its apex, axis and turn; the bevel gear it meshes with and that one's placement. */
export interface BevelGearPlacement extends PlacedBevelGear { readonly meshesWith?: string; readonly driver?: BevelGearPlacement }
export type SweepStep = { kind: 'straight'; length: number } | { kind: 'bend'; radius: number; angle: number; toward: 'x' | '-x' | 'y' | '-y' };
/** x ↦ m·x + o from a sketch's own XY (Z along its normal) into the part. */
export type Frame = { readonly m: BrepAffine['matrix']; readonly o: Point };
export type Result =
  | {
      readonly kind: 'sketch';
      readonly outer: readonly ProfileSegmentInput[];
      readonly authoredCircle?: AuthoredCircle;
      readonly open?: true;
      readonly openChain?: readonly ThinChainSegmentInput[];
      readonly openCurves?: readonly Curve[];
      readonly frame?: Frame;
      readonly regions?: readonly (readonly ProfileSegmentInput[])[];
      readonly holes?: readonly (readonly ProfileSegmentInput[])[];
      readonly tags?: SideTags;
    }
  | { readonly kind: 'plane'; readonly plane: CadPartSketchPlane; readonly frame: Frame; readonly parameter?: number; readonly arcLength?: number; readonly totalLength?: number; readonly ratio?: number; readonly contactPoint?: readonly [number, number, number]; readonly angle?: number; readonly parallel?: boolean }
  | { readonly kind: 'solid'; readonly parts: readonly Part[] }
  | { readonly kind: 'curve'; readonly curves: readonly Curve[]; readonly report: ProjectCurveReport };

import type { CadAbortSignal, CadOperationProgress } from '../core/cancel.js';

/**
 * `facetExplodeTriangles`: the F0 planar-path limit for this evaluation (FACET_PREVIEW_TRIANGLES for a preview; default
 * FACET_EXPLODE_TRIANGLES). `profile` (O10, D228): the snapshot's `profile`, each feature's own wall time and kernel calls.
 */
export interface CadPartEvaluationOptions {
  readonly facetExplodeTriangles?: number;
  readonly profile?: boolean;
  readonly signal?: CadAbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
}
/**
 * A feature's kernel calls during its evaluation (`profile`), counted at the part model's own entry points: its Boolean
 * dispatcher (`booleans`), the planar Boolean (`planarBooleans`), tessellations it makes, sweeps (the stepped and the
 * curved path), shells and edge finishes (fillets and chamfers). Calls a machine element's own sub-evaluation makes count
 * for the feature that made it. A body's B-rep built lazily, after the evaluation, is not counted.
 */
export interface CadPartProfileCalls { booleans: number; planarBooleans: number; tessellations: number; sweeps: number; shells: number; finishes: number }
/** A feature's cost in one evaluation: `wallTime` in seconds (performance.now(), not CPU time); `calls`, as above. */
export interface CadPartFeatureProfile { readonly wallTime: number; readonly calls: Readonly<CadPartProfileCalls> }
