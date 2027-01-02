// Surface, mechanical COTS, frame, sheet-metal, and joinery CadPartFeature variants.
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
import type { Base, CadPartAxis, CadPartAxisSource, CadPartCurvedFaceTarget, CadPartFrameCorners, CadPartFrameNotch, CadPartFrameOverride, CadPartFrameSegment, CadPartFrameTrim, CadPartLoftSection, CadPartLoopSegment, CadPartPathSegment, CadPartPlanarTarget, CadPartPlaneAlongPathSource, CadPartPoint2, CadPartPoint3, CadPartPointSource, CadPartSection, CadPartSheetK, CadPartSideTags, CadPartSketchPlane, CadPartSweepStep, Placed, ThickenMode , CadPartBeadSharing } from './part-types-base.js';

export type CadPartMechanicalFeature = Base & (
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
  | { readonly kind: 'sweep-curve'; readonly sketch: string; readonly path?: RawNurbsPath; readonly pathCurve?: string; readonly guide?: RawNurbsPath; readonly sectionLaw?: ClosedSweepSectionLaw; readonly frameLaw?: ClosedSweepFrameLaw; readonly corrugation?: { readonly rBase: number; readonly rTip: number; readonly ribs: number; readonly amplitude: number; readonly wall?: number; readonly profile?: 'sharp' | 'round' }; readonly mode?: 'exact' | 'exact-straight' }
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
  /** Replace a supported planar face with a tilted plane or an independent open surface sheet (#5296). */
  | { readonly kind: 'replace-face'; readonly target: string; readonly face: string; readonly plane: { readonly origin: Point; readonly normal: Point }; readonly sheet?: never; readonly consume?: never; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
  | { readonly kind: 'replace-face'; readonly target: string; readonly face: string; readonly sheet: string; readonly consume?: boolean; readonly plane?: never; readonly expect?: Readonly<Record<string, CadPartNameSignature>> }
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
  | { readonly kind: 'rail-revolve'; readonly profile: string; readonly rail: string; readonly axis?: { readonly origin: CadPartPoint2; readonly direction: 'x' | 'y' | readonly [number, number] } | { readonly origin: readonly [CadPartDim, CadPartDim, CadPartDim]; readonly direction: readonly [number, number, number] }; readonly scaleMode?: RailRevolveScaleMode; readonly referenceRadius?: CadPartDim; readonly angle?: number; readonly capEnds?: boolean; readonly solid?: boolean }
  | { readonly kind: 'surface-loft'; readonly sections: readonly string[]; readonly smooth?: boolean; readonly closed?: boolean; readonly guide?: LoftInput['guide']; readonly guides?: LoftInput['guides'] }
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
  | { readonly kind: 'subd'; readonly cage: { readonly positions: readonly number[] | Float64Array; readonly faces: readonly (readonly number[])[]; readonly creases?: readonly (readonly [number, number])[]; readonly weightedCreases?: readonly { readonly edge: readonly [number, number]; readonly sharpness: number }[] }; readonly steps?: 1 | 2 | 3; readonly rejectSelfIntersection?: boolean }
  | { readonly kind: 'sew'; readonly surfaces?: readonly { readonly degreeU: number; readonly degreeV: number; readonly knotsU: readonly number[]; readonly knotsV: readonly number[]; readonly controlPoints: readonly (readonly (readonly [number, number, number])[])[]; readonly weights: readonly (readonly number[])[] }[]; readonly targets?: readonly string[]; readonly tolerance?: number; readonly allowOpenShell?: boolean }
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
  | { readonly kind: 'sheet-corner-relief'; readonly target: string; readonly corner: string; readonly shape: 'square' | 'round' | 'obround' | 'tear'; readonly size: CadPartDim }
  | { readonly kind: 'sheet-flange'; readonly target: string; readonly edge: string; readonly length?: CadPartDim; readonly height?: CadPartDim; readonly angle?: number; readonly bendRadius?: CadPartDim; readonly measure?: 'outer' | 'inner' | 'tangent'; readonly position?: 'material-inside' | 'material-outside' | 'bend-outside'; readonly offsets?: readonly [CadPartDim, CadPartDim]; readonly relief?: { readonly kind: 'rectangular' | 'obround'; readonly width: CadPartDim; readonly depth: CadPartDim } | { readonly kind: 'none' }; readonly cornerOverlap?: 'butt' | 'partial' | 'full' | 'miter'; readonly cornerGap?: CadPartDim; readonly gap?: CadPartDim; readonly overlapRatio?: number; readonly flip?: boolean; readonly segments?: readonly { readonly from: number; readonly to: number; readonly height?: CadPartDim; readonly length?: CadPartDim; readonly angle?: number; readonly flip?: boolean; readonly bendRadius?: CadPartDim; readonly measure?: 'outer' | 'inner' | 'tangent'; readonly position?: 'material-inside' | 'material-outside' | 'bend-outside' }[]; readonly junctionSlitWidth?: CadPartDim; readonly junctionSlitDepth?: CadPartDim }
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
    readonly cornerSolution?: 'hollow' | 'raised';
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
