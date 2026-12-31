// Modeling, sketch, datum-plane, plastic, and pattern CadPartFeature variants.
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
import type { Base, CadPartAxis, CadPartAxisSource, CadPartCurvedFaceTarget, CadPartFrameCorners, CadPartFrameNotch, CadPartFrameOverride, CadPartFrameSegment, CadPartFrameTrim, CadPartLoftSection, CadPartLoopSegment, CadPartPathSegment, CadPartPlanarTarget, CadPartPlaneAlongPathSource, CadPartPoint2, CadPartPoint3, CadPartPointSource, CadPartSection, CadPartSheetK, CadPartSideTags, CadPartSketchPlane, CadPartSweepStep, Placed, ThickenMode } from './part-types-base.js';

export type CadPartModelingFeature = Base & (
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
  | { readonly kind: 'union'; readonly target: string; readonly tool: string; readonly keepTool?: boolean; readonly disjointPolicy?: 'keep' | 'split' | 'refuse' }
  | { readonly kind: 'intersect'; readonly target: string; readonly tool: string; readonly keepTool?: boolean }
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
  /** Add a rectangular or oriented rib (optional diagonal `from`/`to`, `thickness`, `height`, `normal`) to one solid; overlap and added volume must both be positive. */
  | {
      readonly kind: 'rib';
      readonly target: string;
      readonly min: CadPartPoint3;
      readonly max: CadPartPoint3;
      readonly from?: CadPartPoint3;
      readonly to?: CadPartPoint3;
      readonly thickness?: CadPartDim;
      readonly height?: CadPartDim;
      readonly normal?: readonly [number, number, number];
    }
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
  | { readonly kind: 'vent'; readonly target: string; readonly face: string; readonly sketch?: string; readonly boundary?: 'rectangle' | 'circle'; readonly center?: CadPartPoint2; readonly width?: CadPartDim; readonly height?: CadPartDim; readonly pattern: 'linear' | 'honeycomb' | 'radial' | 'grid'; readonly rimWidth?: CadPartDim; readonly sparWidth: CadPartDim; readonly slotWidth: CadPartDim; readonly depth?: CadPartDim; readonly angle?: number; readonly spokeCount?: number; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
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
   * A full round (a face fillet): each named face — any planar rectangle regardless of orientation — becomes a half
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
  | { readonly kind: 'rotate'; readonly target: string; readonly axis?: CadPartAxis; readonly axisVector?: CadPartPoint3; readonly angle: CadPartDim; readonly pivot?: CadPartPoint3 }
  /** Mirror in a coordinate plane through the origin or an arbitrary `{ origin, normal }` plane; `keep` also keeps the original (one body). */
  | { readonly kind: 'mirror'; readonly target: string; readonly plane?: 'xy' | 'xz' | 'yz' | { readonly origin: CadPartPoint3; readonly normal: CadPartPoint3 }; readonly planeFace?: string; readonly planeRef?: string; readonly keep?: boolean; readonly result?: 'combined' | 'separate' | 'reflected' }
  | { readonly kind: 'scale'; readonly target: string; readonly factor: CadPartDim; readonly scaleX?: CadPartDim; readonly scaleY?: CadPartDim; readonly scaleZ?: CadPartDim; readonly pivot?: CadPartPoint3 }
  /** `count` copies (the original included) joined into one body, or kept as separate bodies when `result === 'separate'`. */
  | { readonly kind: 'linear-pattern'; readonly target: string; readonly axis?: CadPartAxis; readonly direction?: CadPartPoint3; readonly spacing: CadPartDim; readonly count: number; readonly result?: 'one' | 'separate' }
  /** Repeat an active difference/union/hole/detail feature rotated around an axis through `pivot` (default origin); count includes the original feature. */
  | { readonly kind: 'circular-feature-pattern'; readonly target: string; readonly source?: string; readonly axis: CadPartAxis; readonly axisVector?: CadPartPoint3; readonly pivot?: CadPartPoint3; readonly count: number; readonly span?: CadPartDim; readonly full?: boolean }
  /** Repeat an active difference tool, or an original rectangular difference's tool across a contiguous chain of same-stock rectangular cuts via source; count includes the original cut. */
  | { readonly kind: 'linear-feature-pattern'; readonly target: string; readonly source?: string; readonly axis: CadPartAxis; readonly spacing: CadPartDim; readonly count: number }
  /** Repeat an active difference tool, or an original rectangular difference's tool across a contiguous chain of same-stock rectangular cuts via source; both counts include the original cut. */
  | { readonly kind: 'rectangular-feature-pattern'; readonly target: string; readonly source?: string; readonly axis: CadPartAxis; readonly spacing: CadPartDim; readonly count: number; readonly axis2: CadPartAxis; readonly spacing2: CadPartDim; readonly count2: number }
  /** Repeat the current rectangular CUT tool or one across a contiguous chain of same-stock rectangular cuts on a finite XY grid masked by an inline reference-point region. */
  | { readonly kind: 'fill-feature-pattern'; readonly target: string; readonly source?: string; readonly region: FillFeaturePatternRegion; readonly anchor: readonly [number, number]; readonly spacing: CadPartDim; readonly count: number; readonly spacing2: CadPartDim; readonly count2: number; readonly margin?: CadPartDim }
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
  /** Copies k·angle about the axis (or 3D `axisVector`) through `pivot`. */
  | { readonly kind: 'circular-pattern'; readonly target: string; readonly axis?: CadPartAxis; readonly axisVector?: CadPartPoint3; readonly angle: number; readonly count: number; readonly pivot?: CadPartPoint3; readonly result?: 'one' | 'separate' }
  /**
   * Parts /0 (below `at` / negative side) and /1 (above `at` / positive side): across a plane (`axis` = at or
   * `normal`·p = at), across a 2D sketch curve (`toolKind: 'sketch'`, `toolSketch`), or across an open
   * surface/sheet body (`toolKind: 'surface'`, `toolSurface`).
   */
  | {
      readonly kind: 'split';
      readonly target: string;
      readonly toolKind?: 'plane' | 'sketch' | 'surface';
      readonly axis?: CadPartAxis;
      readonly normal?: CadPartPoint3;
      readonly at?: CadPartDim;
      readonly toolSketch?: string;
      readonly toolSurface?: string;
      readonly outputSide?: 'both' | 'negative' | 'positive';
    }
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
  /** Two world frames: admitted convex polygon or circle/ellipse conic correspondence; or 3D sketch-plane skin loft (#5917). */
  | { readonly kind: 'loft'; readonly sections: readonly CadPartLoftSection[]; readonly smooth?: boolean; readonly closed?: boolean; readonly guide?: LoftInput['guide']; readonly guides?: LoftInput['guides']; readonly startContinuity?: 'free' | 'normal-to-profile'; readonly endContinuity?: 'free' | 'normal-to-profile' }
  /**
   * A body read from a STEP file (its text); its faces keep their names, prefixed `${id}.`. `each`: every
   * solid of the file is its own part (`id/k`, in file order) instead of one body holding them all.
   */
  | { readonly kind: 'import'; readonly step: string; readonly each?: boolean }
  /**
   * A frozen direct-edit base body (`Remove History`): preserves an exact evaluated B-rep (topology, surfaces,
   * curves, persistent face/edge names, analytic descriptors, lineage, and units) without upstream history.
   */
);
