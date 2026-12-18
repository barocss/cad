// Public and kernel part document types (re-exporting modularized feature & base definitions).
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
import type { CadPartModelingFeature } from './part-types-modeling.js';
import type { CadPartMechanicalFeature } from './part-types-mechanical.js';
export * from './part-types-base.js';
export type { CadPartModelingFeature } from './part-types-modeling.js';
export type { CadPartMechanicalFeature } from './part-types-mechanical.js';

export type CadPartFeature = CadPartModelingFeature | CadPartMechanicalFeature;

export interface CadPartDocument {
  readonly format: 'barocss-cad-part'; readonly version: 1; readonly units: 'mm';
  readonly parameters: Readonly<Record<string, number>>;
  readonly features: readonly CadPartFeature[];
}

export type CadPartErrorCode = 'FORMAT' | 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'CAPABILITY' | 'GEOMETRY';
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
  lineageOp?: PartLineageSpec<Part>;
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
