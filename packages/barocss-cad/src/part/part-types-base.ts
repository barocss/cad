// Foundational scalar, loop, plane, frame, and target types for @barocss/cad part documents.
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


// Type contracts shared by the B-rep part evaluator and its feature families. No runtime imports or state.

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
export type Base = { readonly id: string; readonly suppressed?: boolean };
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

export type Placed = { readonly plane?: CadPartSketchPlane; readonly planeRef?: string; readonly regions?: readonly (readonly CadPartLoopSegment[])[]; readonly holes?: readonly (readonly CadPartLoopSegment[])[]; readonly sideTags?: CadPartSideTags };
export type CadPartSideTags = SideTags;

export type CadPartSheetK =
  | { readonly kFactor: number; readonly bendTable?: undefined; readonly unfoldMethod?: 'k_factor'; readonly bendDeduction?: undefined; readonly bendAllowance?: undefined; readonly referenceAngle?: number; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  | { readonly bendTable: BendTable; readonly kFactor?: undefined; readonly unfoldMethod?: undefined; readonly bendDeduction?: undefined; readonly bendAllowance?: undefined; readonly referenceAngle?: undefined; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  | { readonly unfoldMethod: 'deduction'; readonly bendDeduction: number; readonly referenceAngle?: number; readonly kFactor?: undefined; readonly bendTable?: undefined; readonly bendAllowance?: undefined; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number }
  | { readonly unfoldMethod: 'allowance'; readonly bendAllowance: number; readonly referenceAngle?: number; readonly kFactor?: undefined; readonly bendTable?: undefined; readonly bendDeduction?: undefined; readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number };
export type CadPartLoftSection = ({ readonly sketch: string; readonly profile?: never } & (
  | { readonly z: CadPartDim; readonly frame?: never }
  /** An explicit world frame replaces the sketch's placement, keeping its local profile coordinates. */
  | { readonly frame: LoftSectionFrame; readonly z?: never }
  /** Uses each sketch's own 3D plane frame directly for non-parallel / rotated-plane 3D lofts (#5917). */
  | { readonly z?: never; readonly frame?: never }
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
  readonly default?: 'mitre' | 'butt' | 'cope' | 'none';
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

/** Complete declared endpoint manifest for one frame; rebuild after an atomic retry removes a component. */
export interface CadPartBeadSharing {
  readonly version: 1; readonly policy: 'equal-length';
  /** Complete active endpoint manifest for this frame; membership is not a geometric component. */
  readonly joints: readonly (BeadJointRef & { readonly leg: CadPartDim })[];
}
