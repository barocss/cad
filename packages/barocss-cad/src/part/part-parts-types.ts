// Zero-runtime mechanical parts & gear type contracts for @barocss/cad part documents (#2821 Phase 2.3).
// Runtime implementations live in @barocss/cad-parts; these pure types keep CadPartFeature & CadPartOutput strongly typed.

import type { Brep } from '../brep/brep-core.js';
import type { BrepAffine } from '../brep/brep-transform.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { Point } from '../types.js';
import type { SideTags } from '../document/side-names.js';
import type { CadPartDim, CadPartPoint2 } from './part-types.js';


// ---- bearing.ts ----
export type BearingCode = 'INVALID_INPUT' | 'SEAT_ABUTMENT' | 'SEAT_FIT';
export interface BearingRow {
  readonly id: string; readonly designation?: string;
  readonly bore: number; readonly outside: number; readonly width: number; readonly chamfer?: number;
  readonly daMin?: number; readonly daMax?: number; readonly DaMax?: number; readonly raMax?: number;
  readonly boreDeviation?: readonly [number, number]; readonly outsideDeviation?: readonly [number, number];
  readonly source?: string; readonly estimate?: boolean;
}
export interface BearingFitClasses { readonly tables: readonly FitTable[]; readonly shaft?: string; readonly housing?: string }
export interface BearingRingFit { readonly limit: FitLimit; readonly clearanceMin?: number; readonly clearanceMax?: number; readonly kind?: 'clearance' | 'transition' | 'interference' }
export interface BearingReport {
  readonly row: string; readonly designation?: string; readonly bore: number; readonly outside: number; readonly width: number; readonly chamfer: number;
  readonly estimate: boolean; readonly source?: string;
  /** On its shaft: the step, the side against a shoulder, the bearing's span, the shoulder's diameter and fillet, the other side's location. */
  readonly seat?: { readonly step: number; readonly against: 'start' | 'end'; readonly from: number; readonly to: number; readonly shoulder: number; readonly shoulderFillet: number; readonly located: string | null; readonly overlap: number };
  /**
   * In its housing: the bore, the overlap, whether the bore covers the bearing, and its shoulder (FRk8a, D181): the planar
   * annulus at a face of the bearing stepping in from the bore, its diameter its inner edge's (null: none at either face).
   */
  readonly housing?: { readonly bore: number; readonly overlap: number; readonly covered: boolean; readonly shoulder: { readonly at: 'start' | 'end'; readonly diameter: number } | null };
  readonly shaftFit?: BearingRingFit; readonly housingFit?: BearingRingFit;
  readonly warnings: readonly string[];
  readonly notForStructuralCalculation: true;
}

// ---- cam.ts ----
export type CamLaw = 'uniform' | 'harmonic' | 'cycloidal' | 'polynomial-345' | 'modified-trapezoid';
export type CamCode = 'INVALID_INPUT' | 'CAM_UNDERCUT' | 'PROFILE_BUDGET_EXCEEDED';
export type CamWarningCode = 'PRESSURE_ANGLE' | 'ACCELERATION_STEP' | 'FACE_WIDTH';
export interface CamSegment {
  /** The cam's turn over the segment. */
  readonly angle: number;
  /** The follower's position at the segment's end (mm, or the arm's degrees when oscillating); omitted: a dwell. */
  readonly to?: number;
  readonly law?: CamLaw;
}
export interface CamSpec {
  /** The cam's base circle (its profile's least radius). */
  readonly baseRadius: number;
  readonly follower: 'roller' | 'flat';
  readonly motion?: 'translating' | 'oscillating';
  readonly rollerRadius?: number;
  /** Translating: the follower's line off the cam's centre (along +x). */
  readonly offset?: number;
  /** Oscillating: the arm's pivot at (a, 0). */
  readonly pivotDistance?: number;
  /** Oscillating roller: pivot to roller centre. */
  readonly armLength?: number;
  /** Oscillating flat face: the face's distance from the pivot toward the cam (default 0). */
  readonly faceOffset?: number;
  /** Flat face: its width about the follower's line (translating) or its length from the pivot (oscillating), checked. */
  readonly faceWidth?: number;
  /** Starting at 0; the last segment ends at 0; their angles sum to 360°. */
  readonly segments: readonly CamSegment[];
  readonly thickness: number;
  readonly boreDiameter?: number;
  /** The least rim round a bore, below the base circle; default 1 mm (geometry only: not a strength check). */
  readonly minimumRim?: number;
  /** Default 30° translating, 35° oscillating: a rule-of-thumb estimate, attributed to no source (the user sets their own). */
  readonly pressureAngleLimit?: number;
  /** Default 1e-4 of the base radius. */
  readonly profileTolerance?: number;
}
export interface CamSegmentReport {
  readonly index: number; readonly motion: 'rise' | 'return' | 'dwell'; readonly law?: CamLaw;
  readonly start: number; readonly end: number; readonly from: number; readonly to: number;
  /** Per radian of the cam's turn, in the program's units (|Δ| Cv/β, |Δ| Ca/β²). */
  readonly peakVelocity: number; readonly peakAcceleration: number;
}
export interface CamReport {
  readonly generator: 'cam@0'; readonly motion: 'translating' | 'oscillating'; readonly follower: 'roller' | 'flat';
  readonly baseRadius: number; readonly rollerRadius?: number; readonly primeRadius?: number; readonly offset?: number;
  readonly pivotDistance?: number; readonly armLength?: number; readonly faceOffset?: number;
  /** Oscillating: the arm's angle at rest, ψ0. */
  readonly restAngle?: number;
  readonly units: 'mm' | 'deg'; readonly stroke: number;
  readonly segments: readonly CamSegmentReport[];
  readonly pressureAngle: { readonly max: number; readonly at: number; readonly limit: number; readonly limitEstimate: boolean; readonly limitSource?: string };
  /** Roller: the pitch curve's least convex radius; both: the profile's least convex radius (flat: ρ = h + h_ββ). */
  readonly curvature: { readonly leastPitchRadius?: number; readonly leastProfileRadius: number; readonly at: number };
  /** Flat face: where it touches, along the face from the follower's line (translating) or from the pivot (oscillating). */
  readonly faceContact?: readonly [number, number];
  readonly profilePieces: number; readonly profileDeviation: number; readonly profileTolerance: number;
  /** The follower's position found on the built profile against the law, every half degree. */
  readonly sweep: { readonly samples: number; readonly deviation: number; readonly at: number };
  readonly warnings: readonly { readonly code: CamWarningCode; readonly message: string }[];
  readonly manufacturingValidated: false;
}

// ---- connector.ts ----
export type ConnectorCode = 'INVALID_INPUT' | 'CONNECTOR_PLACEMENT' | 'CONNECTOR_FIT';
export interface ConnectorSection { readonly shape: 'stadium' | 'rect' | 'round'; readonly width: number; readonly height: number; readonly cornerRadius?: number }
export interface ConnectorRow {
  readonly id: string; readonly name?: string;
  /** The opening: its section and how deep it is cut into the face. */
  readonly opening: ConnectorSection & { readonly depth: number };
  /** The mating body (a plug's envelope): its section and its length from the opening's bottom. */
  readonly body?: ConnectorSection & { readonly length: number };
  /** The space in front of the opening the plug and its cable need: grown by a margin round the body (or the opening), this deep. */
  readonly keepOut?: { readonly margin: number; readonly depth: number };
  readonly source?: string; readonly estimate?: boolean;
}
export interface ConnectorReport {
  readonly generator: 'connector@0'; readonly row: string; readonly name?: string; readonly estimate: boolean; readonly source?: string;
  readonly opening: ConnectorSection & { readonly depth: number; readonly area: number };
  readonly frame: { readonly origin: Point; readonly x: Point; readonly y: Point; readonly z: Point };
  /** The body seated in the opening: its gaps across (each side), how far it stands out of the face, its overlap with the panel. */
  readonly body?: ConnectorSection & { readonly length: number; readonly area: number; readonly gapWidth: number; readonly gapHeight: number; readonly standsOut: number; readonly overlap?: number };
  /** In A6.3's form: a box from its frame's origin along x, normal × x and normal. */
  readonly keepOut?: { readonly frame: { readonly origin: Point; readonly normal: Point; readonly xAxis: Point }; readonly size: readonly [number, number, number]; readonly clearance: 0 };
  readonly envelopeOnly: true;
}
export interface ConnectorSpec { readonly row: ConnectorRow; readonly face: string; readonly center: readonly number[]; readonly rotation?: number }

// ---- drive.ts ----
export type DriveCode = 'INVALID_INPUT' | 'UNSUPPORTED_TOOTH_FORM' | 'TOOTH_FORM' | 'BELT_GEOMETRY';
export interface ChainRow { readonly kind: 'chain'; readonly id: string; readonly pitch: number; readonly rollerDiameter: number; readonly innerWidth?: number; readonly plateHeight?: number; readonly source?: string; readonly estimate?: boolean }
export interface TimingBeltRow { readonly kind: 'timing-belt'; readonly id: string; readonly pitch: number; readonly pitchLineOffset: number; readonly groove: readonly (readonly [number, number])[]; readonly thickness?: number; readonly source?: string; readonly estimate?: boolean }
export interface VBeltRow { readonly kind: 'v-belt'; readonly id: string; readonly angle: number; readonly datumWidth: number; readonly aboveDatum: number; readonly belowDatum: number; readonly spacing: number; readonly edge: number; readonly thickness?: number; readonly source?: string; readonly estimate?: boolean }
export interface FlatBeltRow { readonly kind: 'flat-belt'; readonly id: string; readonly width: number; readonly thickness: number; readonly source?: string; readonly estimate?: boolean }
export interface CouplingRow { readonly kind: 'coupling'; readonly id: string; readonly type?: string; readonly bore: readonly [number, number]; readonly outside: number; readonly length: number; readonly boreStep?: number; readonly partNumber?: string; readonly supplier?: string; readonly source?: string; readonly estimate?: boolean }
export type DriveRow = ChainRow | TimingBeltRow | VBeltRow | FlatBeltRow | CouplingRow;
export type BeltRow = TimingBeltRow | VBeltRow | FlatBeltRow;
export interface SprocketSpec {
  readonly chain: ChainRow; readonly teeth: number;
  /** The tip circle's Ø (the user's). */
  readonly tipDiameter: number;
  /** The tooth's width across the chain (the user's). */
  readonly width: number;
  /** The seat's Ø, at least the roller's (default the roller's). */
  readonly seatDiameter?: number;
  readonly toothForm?: 'pivot-clearance';
  readonly boreDiameter?: number; readonly minimumRim?: number;
}
export interface SprocketReport {
  readonly generator: 'sprocket@0'; readonly chain: string; readonly chainEstimate: boolean; readonly chainSource?: string;
  readonly pitch: number; readonly rollerDiameter: number; readonly teeth: number; readonly toothForm: 'pivot-clearance';
  readonly pitchDiameter: number; readonly seatDiameter: number; readonly rootDiameter: number; readonly flankRadius: number;
  readonly tipDiameter: number; readonly pointedTipDiameter: number; readonly width: number;
  /** The least gap between a roller turning out of its seat about its neighbour and the built teeth (measured): r_s − r_1. */
  readonly engagementClearance: number;
  readonly warnings: readonly string[];
  readonly manufacturingValidated: false;
}
export interface PulleySpec {
  readonly belt: BeltRow;
  /** Timing: its grooves. */
  readonly teeth?: number;
  /** V: the datum Ø; flat: the face's Ø (at its crown). */
  readonly diameter?: number;
  /** V: the grooves (default 1). */
  readonly grooves?: number;
  /** Timing and flat: the face's width (a flat one at least the belt's). */
  readonly width?: number;
  /** Flat: the crown's height (default 0). */
  readonly crown?: number;
  readonly boreDiameter?: number; readonly minimumRim?: number;
}
export interface PulleyReport {
  readonly generator: 'pulley@0'; readonly type: 'timing' | 'v' | 'flat'; readonly belt: string; readonly beltEstimate: boolean; readonly beltSource?: string;
  /** The belt's pitch line on it: timing pz/π, V the datum Ø, flat the face's Ø. */
  readonly pitchDiameter: number; readonly outsideDiameter: number; readonly width: number;
  readonly teeth?: number; readonly grooves?: number; readonly grooveBottomDiameter?: number; readonly crown?: number;
  readonly warnings: readonly string[];
  readonly manufacturingValidated: false;
}
export interface BeltSpec {
  readonly row: ChainRow | BeltRow;
  /** The two wheels' pitch radii; the first at the origin, the second at (C, 0). */
  readonly pitchRadii: readonly [number, number];
  readonly centerDistance: number;
  /** Chains: whole (default) or even links. */
  readonly rounding?: 'whole' | 'even';
  /** The band's width across (default the row's: a flat belt's width, a chain's inner width, else 5). */
  readonly width?: number;
}
export interface BeltReport {
  readonly generator: 'belt@0'; readonly row: string; readonly kind: DriveRow['kind']; readonly rowEstimate: boolean; readonly rowSource?: string;
  readonly pitchRadii: readonly [number, number]; readonly centerDistance: number; readonly length: number; readonly wrap: readonly [number, number];
  /** Chains: pitches at this distance, the links, the distance for them. */
  readonly chain?: { readonly pitches: number; readonly links: number; readonly centerDistance: number };
  readonly bandThickness: number; readonly bandWidth: number; readonly bandEstimate: boolean;
  readonly warnings: readonly string[];
}
// ---------------------------------------------------------------- couplings

export interface CouplingReport {
  readonly generator: 'coupling@0'; readonly row: string; readonly type?: string; readonly estimate: boolean; readonly source?: string;
  readonly bore: readonly [number, number]; readonly outside: number; readonly length: number; readonly boreStep: number;
  /** A bought item: the BOM's defaults from the row. */
  readonly bought: { readonly bought: true; readonly partNumber?: string; readonly supplier?: string; readonly source?: string };
  readonly envelopeOnly: true;
}

// ---- fits.ts ----
export type FitErrorCode = 'FIT_TABLE' | 'FIT_TABLE_MISS' | 'FIT_FACE' | 'FIT_PAIR';
export interface FitSource { readonly id: string; readonly label: string; readonly url?: string; readonly read?: string; readonly note?: string }
/** A class's limits over a range of nominal sizes: over < size ≤ up to (mm), the upper and lower deviations (mm). */
export interface FitRow { readonly class: string; readonly over: number; readonly upTo: number; readonly upper: number; readonly lower: number; readonly source?: string; readonly estimate?: boolean }
export interface FitTable { readonly id: string; readonly sources?: readonly FitSource[]; readonly rows: readonly FitRow[] }
/** A class's limits at a nominal size: the deviations, the limit sizes and the row they come from. */
export interface FitLimit {
  readonly class: string; readonly nominal: number; readonly upper: number; readonly lower: number;
  /** The greatest and least sizes: nominal + upper, nominal + lower. */
  readonly max: number; readonly min: number;
  readonly table: string; readonly row: number; readonly estimate: boolean; readonly source?: string;
}
export interface FitLimits {
  readonly hole: FitLimit; readonly shaft: FitLimit;
  /** EI − es and ES − ei (mm): the least and the greatest clearance; negative is interference. */
  readonly clearanceMin: number; readonly clearanceMax: number;
  readonly kind: 'clearance' | 'transition' | 'interference';
  /** Whether either row is an estimate. */
  readonly estimate: boolean;
}
/** A cylindrical face of a B-rep, by name or id, and its class. */
export interface FitFace { readonly brep: Brep; readonly face: string; readonly class: string }
/** One material condition: the sizes, the overlap the Boolean finds and the closed form for coaxial cylinders. */
export interface FitCondition { readonly hole: number; readonly shaft: number; readonly overlap: number; readonly coaxial: number }
export interface FitCheck {
  readonly limits: FitLimits;
  /** The axes' distance, and the length along them both faces cover. */
  readonly offset: number; readonly length: number;
  /** The least radial clearance at MMC less the offset (negative: they meet). */
  readonly margin: number;
  readonly mmc: FitCondition; readonly lmc: FitCondition;
  /** A clearance fit whose bodies overlap at MMC. */
  readonly contradicted: boolean;
  readonly message: string;
}

// ---- gear-bevel.ts ----
/** Version 0 of the straight bevel gear's inputs (lengths in mm, at the heel). */
export interface BevelGearSpec {
  /** The module at the heel (the outer end): the reference diameter there is m × teeth. */
  readonly module: number;
  readonly teeth: number;
  /** The mating gear's teeth: with the shaft angle they fix the pitch cone, tan δ = sin Σ / (z_mate / z + cos Σ). */
  readonly mateTeeth: number;
  /** The angle between the two axes, above 0 and below 180°; 90° by default. */
  readonly shaftAngle?: number;
  /** Along the cone (heel to toe); below the cone distance (b over R/3 is warned of). */
  readonly faceWidth: number;
  /** 20° only. */
  readonly pressureAngle?: number;
  /** 0 only: the Gleason uniform-clearance system's shifts are not built (`UNSUPPORTED_GEAR_KIND`). */
  readonly profileShiftCoefficient?: number;
  /** 'standard' only (addendum m, dedendum 1.25 m, the cones through the apex); 'gleason' refused. */
  readonly system?: 'standard' | 'gleason';
  /** A cylindrical bore on the axis; 0 or left out: none. */
  readonly boreDiameter?: number;
  /** The least wall between the bore and the root cone at the toe; the module by default. */
  readonly minimumRim?: number;
  /** Thinned at the heel's pitch circle by this much (backlash; scaled along the cone with it). */
  readonly toothThicknessReduction?: number;
  /** The flank fit's largest distance from the spherical involute at the heel; 1e-4 m by default. */
  readonly profileTolerance?: number;
  /**
   * A spiral bevel gear (R12b.4, D135), the ideal conjugate: its mean spiral angle (above 0, at most 45°), its hand
   * (right: seen from its apex along its axis, the tooth turns clockwise from the toe to the heel) and the radius of
   * the circular tooth trace (the face-mill cutter's). The module is then transverse, at the heel; the pressure angle
   * normal at the mean point. 'epicycloidal' (face-hobbed) traces are refused.
   */
  readonly spiral?: { readonly angle: number; readonly hand: 'right' | 'left'; readonly cutterRadius: number; readonly trace?: 'circular' | 'epicycloidal' };
  /** A hypoid offset: 0 only. */
  readonly offset?: number;
}
export interface BevelGearReport {
  readonly generator: 'bevel-gear@0';
  readonly kind: 'straight' | 'spiral'; readonly system: 'standard'; readonly profile: 'spherical-involute'; readonly ends: 'spherical';
  readonly dimensions: {
    readonly referenceDiameter: number; readonly shaftAngle: number; readonly pitchAngle: number; readonly baseConeAngle: number;
    readonly addendumAngle: number; readonly dedendumAngle: number; readonly tipAngle: number; readonly rootAngle: number;
    readonly coneDistance: number; readonly innerConeDistance: number; readonly faceWidth: number;
    /** On the heel sphere (not a back cone's): 2 Re sin(δ + θa), 2 Re sin(δ − θf). */
    readonly tipDiameterAtHeel: number; readonly rootDiameterAtHeel: number;
    readonly circularPitch: number; readonly toothThickness: number;
    /** Along the axis from the apex: the nearest point (the toe's tip edge) and the farthest (the heel at the axis or the bore). */
    readonly axialExtent: readonly [number, number];
  };
  /** Tredgold's back-cone approximation, an estimate only: the virtual spur gear's teeth z / cos δ. */
  readonly virtualTeeth: number;
  readonly flankPieces: number; readonly flankFaces: number; readonly profileDeviation: number; readonly profileTolerance: number;
  readonly rootPolicy: 'schematic-meridian'; readonly manufacturingValidated: false;
  /** True for a spiral bevel gear (R12b.4): the ideal conjugate, line contact, not a cut tooth (the IDEAL_MODEL warning says so). */
  readonly idealModel: boolean;
  /** A spiral bevel gear's trace and twist. */
  readonly spiral?: {
    readonly meanSpiralAngle: number; readonly hand: 'right' | 'left'; readonly cutterRadius: number; readonly trace: 'circular'; readonly meanConeDistance: number;
    readonly spiralAngleAtToe: number; readonly spiralAngleAtHeel: number;
    /** The section's (on every sphere) and the normal one it gives at the toe and the heel (tan α_n = tan α_t cos β). */
    readonly transversePressureAngle: number; readonly normalPressureAngleAtToe: number; readonly normalPressureAngleAtHeel: number;
    /** The section's turn from the toe to the heel, φ(Re) − φ(Ri); its fit (cubic pieces along the cone, in axial segments) and the fit's largest distance. */
    readonly twist: number; readonly twistPieces: number; readonly axialSegments: number; readonly twistDeviation: number;
  };
  readonly diagnostics: readonly GearDiagnostic[];
}
/**
 * A circular tooth trace on the crown plane (R12b.4): the apex at the origin, the mean point M at (Rm, 0), the trace
 * through it at the spiral angle β_m to the cone element (its tangent (cos β_m, sin β_m)), its centre C = M + r_c (−sin
 * β_m, cos β_m), the side the trace turns toward — q = |C| from the apex, q² = Rm² + r_c² − 2 Rm r_c sin β_m — so
 * sin β(R) = (R² + r_c² − q²) / (2 R r_c) = (R² − Rm²) / (2 R r_c) + (Rm / R) sin β_m (growing toward the heel on a small
 * cutter, falling on a large one). ψ(R) is the trace's crown angle at the cone distance R (0 at Rm), the branch
 * through M; the gear's section turns by φ(R) = h ψ(R) / sin δ (h +1 right-hand).
 */
export interface SpiralTrace { readonly Rm: number; readonly rc: number; readonly q: number; readonly omegaC: number; readonly branch: number; readonly h: number; readonly sinDelta: number; readonly betaM: number }
export interface BevelGearDimensions {
  readonly m: number;
  readonly z: number;
  readonly zm: number;
  readonly b: number;
  readonly Sigma: number;
  readonly delta: number;
  readonly deltaB: number;
  readonly sb: number;
  readonly cb: number;
  readonly Re: number;
  readonly Ri: number;
  readonly thA: number;
  readonly thF: number;
  readonly tipPolar: number;
  readonly rootPolar: number;
  readonly startPolar: number;
  readonly psiB: number;
  readonly tipHalf: number;
  readonly rootHalf: number;
  readonly step: number;
  readonly red: number;
  readonly s: number;
  readonly zv: number;
  readonly bore: number;
  readonly toBase: number;
  readonly alpha: number;
  readonly trace: SpiralTrace | null;
}
// ——— The pair ———

export interface BevelGearPairOptions { readonly relativePhase?: number; readonly samples?: number; readonly mode?: 'report' | 'verdict' }
export interface BevelGearPairCheck {
  readonly shaftAngle: number; readonly pitchAngles: readonly [number, number]; readonly coneDistance: number;
  /** z2 / z1: gear 2 turns this many times slower. */
  readonly speedRatio: number;
  /** Circumferential at the heel's pitch circle: the two thickness reductions. */
  readonly backlash: number;
  /** At the heel, along the sphere: Re (θf2 − θa1) and Re (θf1 − θa2). */
  readonly tipClearances: readonly [number, number];
  /**
   * The exact spherical contact ratio (the arc of the great circle of action between the tip cones over the base pitch
   * 2π sin δb / z), the usable one (from where each flank starts), and Tredgold's virtual spur pair's (an estimate).
   */
  readonly idealContactRatio: number; readonly usableContactRatio: number; readonly tredgoldContactRatio: number;
  /**
   * One tooth period of gear 1 swept on the heel sphere, at `samples` and twice as many, the least clearance refined (mm
   * at the heel). The outlines are chords of the involutes, inside each convex tooth: the least can come out larger than
   * the true one by up to `chordSag`, the two outlines' largest chord sag at the heel — never smaller.
   */
  readonly sweep: { readonly samples: number; readonly minimumClearance: number; readonly at: number; readonly interference: boolean; readonly converged: boolean; readonly coarseMinimum: number; readonly chordSag: number };
  /**
   * A spiral pair (R12b.4): the same sweep on five spheres from the toe to the heel, each section turned by its gear's
   * φ(R) (an ideal pair: the same on every sphere, its clearance scaled by R; the heel's refined, the others the least of
   * `samples`); the face contact ratio |ψ(Re) − ψ(Ri)|
   * over the crown pitch 2π sin δ1 / z1, and the total with the transverse one.
   */
  readonly spheres?: readonly { readonly coneDistance: number; readonly minimumClearance: number; readonly interference: boolean }[];
  readonly faceContactRatio?: number; readonly totalContactRatio?: number;
  /** Which way each gear is pushed along its axis, gear 1 driving either way (a direction, no load). */
  readonly axialThrust: string;
  readonly diagnostics: readonly GearDiagnostic[];
}
// ——— Placed ———

/** A bevel gear as it stands: its apex, its axis (toward its teeth: the frame's Z), the frame's X, turned by `rotation` (radians) about the axis from X. */
export interface PlacedBevelGear { readonly spec: BevelGearSpec; readonly apex: Point; readonly axis: Point; readonly xAxis: Point; readonly rotation: number }
export interface PlacedBevelGearPairCheck extends BevelGearPairCheck { readonly relativePhase: number }

// ---- gear-internal.ts ----
/** Version 0 of the internal gear's inputs (lengths in mm). */
export interface InternalGearSpec {
  /** A straight ring's module; a helical one's `normalModule`, helix angle and hand (its pinion's hand: an internal pair is of one hand). */
  readonly module?: number;
  readonly normalModule?: number;
  readonly helixAngle?: number;
  readonly hand?: 'right' | 'left';
  readonly teeth: number;
  readonly faceWidth: number;
  /** The rim's outer diameter. */
  readonly rimDiameter: number;
  /** 20° only in this stage. */
  readonly pressureAngle?: number;
  /** x2: the tip at r − (1 − x2) m, the spaces 2 x2 m tan α wider; from −0.5 to 0.75. */
  readonly profileShiftCoefficient?: number;
  /** Taken off the ring's teeth at the reference circle (its spaces that much wider): its share of a pair's backlash. */
  readonly toothThicknessReduction?: number;
  /** The largest deviation of a fitted flank from the involute; default 1e-4 m. */
  readonly profileTolerance?: number;
  /** The least rim beyond the root circle; default 1 m (geometry only: not a strength check). */
  readonly minimumRim?: number;
  /**
   * The root (R12b.2b, D133): 'schematic-corner' (the default; internal-gear@0) or 'shaper-cut' (internal-gear@1): the
   * root a pinion-type `cutter` generates — its teeth z0, its shift x0 (default 0; its addendum 1.25 m + x0 m, its tooth
   * m(π/2 + 2 x0 tan α)), its tip radius (default 0.38 m, the basic rack's: an estimate for a cutter's). Straight rings only.
   */
  readonly rootPolicy?: 'schematic-corner' | 'shaper-cut';
  readonly cutter?: { readonly teeth: number; readonly profileShiftCoefficient?: number; readonly tipRadius?: number };
}
export interface InternalGearReport {
  readonly generator: 'internal-gear@0' | 'internal-gear@1';
  readonly dimensions: {
    readonly referenceDiameter: number; readonly baseDiameter: number;
    /** The tip circle (inside) and the root circle (outside), the rim's outer diameter. */
    readonly tipDiameter: number; readonly rootDiameter: number; readonly rimDiameter: number;
    readonly circularPitch: number; readonly spaceWidth: number; readonly toothThickness: number;
  };
  readonly profileShift: number;
  readonly helix?: SpurGearReport['helix'];
  readonly flankPieces: number; readonly profileDeviation: number; readonly profileTolerance: number;
  readonly rootPolicy: 'schematic-corner' | 'shaper-cut'; readonly manufacturingValidated: false;
  /**
   * A shaper-cut root's (R12b.2b): the cutter (teeth, shift, tip radius), the cutting centre distance and pressure angle,
   * the diameter where the ring's involute ends at its root (the fillet's start) and whether the cutter's round crosses
   * the involute there, the fillet's pieces and measured deviation.
   */
  readonly shaperRoot?: { readonly cutterTeeth: number; readonly cutterShift: number; readonly cutterTipRadius: number; readonly cuttingCenterDistance: number; readonly cuttingPressureAngle: number;
    readonly formDiameter: number; readonly crossing: boolean; readonly filletPieces: number; readonly filletDeviation: number };
  readonly diagnostics: readonly GearDiagnostic[];
}
export interface InternalGearPairOptions { readonly centerDistance?: number; readonly relativePhase?: number; readonly samples?: number; readonly mode?: 'report' | 'verdict' }
export interface InternalGearPairCheck {
  readonly centerDistance: number; readonly nominalCenterDistance: number;
  readonly workingPressureAngle: number;
  /** The pinion's and the ring's working pitch diameters, 2a z/(z2 − z1). */
  readonly workingPitchDiameters: readonly [number, number];
  /** +z1/z2: the ring turns the same way as the pinion. */
  readonly speedRatio: number;
  /** The ring's space less the pinion's tooth on their working pitch circles; negative: the teeth jam. */
  readonly backlash: number;
  /** The pinion's tip from the ring's root (rf2 − a − ra1), the ring's tip from the pinion's root (ra2 − a − rf1). */
  readonly tipClearances: readonly [number, number];
  /** The formula's [√(ra1² − rb1²) − √(ra2² − rb2²) + a sin α_w]/(π m_t cos α_t), and the path the usable flanks allow. */
  readonly idealContactRatio: number; readonly usableContactRatio: number;
  readonly axialContactRatio: number; readonly totalContactRatio: number;
  /**
   * The interference conditions (derived, D129: K1's are equation images; checked against the sweep): the margins
   * z1/z2 − (1 − tan α_a2 / tan α_w) (involute) and θ1 z1/z2 + inv α_w − inv α_a2 − θ2 (trochoid), each ≥ 0 when clear
   * (Infinity: the tip circles never meet); `formMargin`, along the line of action, from where the pinion's involute starts
 * (its form circle, or max(rb, rf) under a schematic root) to where the ring's tip meets the line — negative when the
 * ring's tip runs below the pinion's involute, where the contact ends (the usable ratio) and the fillet passes it: not
 * a verdict, the sweep is (D132: mostly clear, 24 in 40 crossing); and trimming — the radial-insertion sweep (the
   * pinion moved from the ring's centre out to the working distance along the line of centres, in its meshing phase, its
   * least clearance on the way; `possible` false: its tip circle does not fit inside the ring's) and the trimming
   * condition θ1 + inv α_a1 − inv α_w ≥ (z2/z1)(θ2 + inv α_a2 − inv α_w) (`conditionMargin`: it reproduces K1's Table
   * 4.8, D133). `interference` when either says so (the straight path clears a few small pairs K1's condition does
   * not); `sweepInterference` the path's alone.
   */
  readonly interference: { readonly involuteMargin: number; readonly formMargin: number; readonly trochoidMargin: number; readonly trimming: { readonly possible: boolean; readonly interference: boolean; readonly leastClearance: number; readonly atOffset: number; readonly conditionMargin: number; readonly sweepInterference: boolean } };
  readonly sweep: { readonly samples: number; readonly minimumClearance: number; readonly at: number; readonly interference: boolean; readonly converged: boolean; readonly coarseMinimum: number };
  readonly diagnostics: readonly GearDiagnostic[];
}
/** A ring as it stands: its axis along +Z through `center`, faces from `from` through b, turned by `rotation` (radians; tooth 1 on +X at 0). */
export interface PlacedInternalGear { readonly spec: InternalGearSpec; readonly center: readonly [number, number]; readonly from: number; readonly rotation: number }
export interface PlacedInternalGearPairCheck extends InternalGearPairCheck { readonly relativePhase: number; readonly faceOverlap: number }

// ---- gear-rack.ts ----
/** Version 0 of the rack's inputs (lengths in mm). */
export interface SpurRackSpec {
  /** A straight rack's module. (A helical rack's is `normalModule`.) */
  readonly module?: number;
  /**
   * A helical rack (R6a.5c, D60): the normal module, the teeth inclined at β to the gear axis and its hand — the label
   * of the z → ∞ external gear it is, so it meshes with gears of the opposite hand: a left-hand rack's teeth slide
   * +X by z tan β (teeth toward +Y), meshing with right-hand gears.
   */
  readonly normalModule?: number;
  readonly helixAngle?: number;
  readonly hand?: 'right' | 'left';
  /** Teeth along its length; the rack is teeth × πm long, a half gap at each end. */
  readonly teeth: number;
  readonly faceWidth: number;
  /** From the pitch line to the back of the bar (more than the dedendum 1.25 m plus a rim of m). */
  readonly height: number;
  /** 20° only in this stage. */
  readonly pressureAngle?: number;
  /** Circumferential thickness taken off each tooth on the pitch line (the rack's share of the backlash). */
  readonly toothThicknessReduction?: number;
  /** The root: 'schematic-corner' (the default; spur-rack@0) or 'filleted' (R12b.1b, D131; spur-rack@1), radius `rootFilletRadius` (default 0.38 m). */
  readonly rootPolicy?: 'schematic-corner' | 'filleted';
  readonly rootFilletRadius?: number;
}
export interface SpurRackReport {
  readonly generator: 'spur-rack@0' | 'spur-rack@1';
  readonly length: number; readonly pitch: number; readonly toothThickness: number; readonly tipWidth: number; readonly rootWidth: number;
  readonly addendum: number; readonly dedendum: number;
  /** A helical rack's: β, its hand label, the normal module, and how far its teeth slide along it per mm up the face. */
  readonly helix?: { readonly helixAngle: number; readonly hand: 'right' | 'left'; readonly normalModule: number; readonly shear: number };
  /** A filleted root's (R12b.1b): its radius, and how deep below the pitch line the straight flank ends (where the fillet starts). */
  readonly rootFillet?: { readonly radius: number; readonly flankEndDepth: number };
  readonly diagnostics: readonly GearDiagnostic[];
}
/**
 * A filleted root's fillet on the gap side of a tooth's right flank (R12b.1b, D131), as offsets from the corner where
 * the flank would meet the root line: the ellipse (a = ρ / cos β along, b = ρ across; a circle when straight) tangent to
 * the root line `dx` along it from the corner, its centre `cx` from the corner and b above the root, and tangent to the
 * flank at the angle θ_T (π + atan((b/a) tan α), the third quadrant), `depth` below the pitch line. Two of them must
 * leave a flat on the root, else refused naming the largest ρ.
 */
export interface RackFillet { readonly rho: number; readonly a: number; readonly b: number; readonly dx: number; readonly thetaT: number; readonly depth: number }
/** Options of the gear-and-rack check: the gear axis's distance from the rack's pitch line, the rack slid off its meshing place. */
export interface SpurRackPairOptions { readonly centerDistance?: number; readonly rackPhase?: number; readonly samples?: number; readonly mode?: 'report' | 'verdict' }
export interface SpurRackPairCheck {
  /** The gear axis from the rack's pitch line, and where it meshes without backlash (r + x m). */
  readonly centerDistance: number; readonly nominalCenterDistance: number;
  readonly workingPressureAngle: number;
  /** Along the pitch line: the two reductions plus 2 d tan α (d: the distance beyond nominal); negative: the teeth jam. */
  readonly backlash: number;
  /** The gear's tip from the rack's root line, the rack's tip from the gear's root circle (0.25 m each, unshifted at nominal). */
  readonly tipClearances: readonly [number, number];
  readonly idealContactRatio: number; readonly usableContactRatio: number;
  /** Helical: εβ = b sin β / (π m_n) over the narrower face, and εγ = the usable εα + εβ (straight: 0 and εα). */
  readonly axialContactRatio: number; readonly totalContactRatio: number;
  readonly sweep: { readonly samples: number; readonly minimumClearance: number; readonly at: number; readonly interference: boolean; readonly converged: boolean; readonly coarseMinimum: number };
  readonly diagnostics: readonly GearDiagnostic[];
}
/** A rack as it stands: its pitch line from `origin` along `angle` (radians), teeth to its left, faces from `from` through b. */
export interface PlacedSpurRack { readonly spec: SpurRackSpec; readonly origin: readonly [number, number]; readonly angle: number; readonly from: number }
export interface PlacedSpurRackCheck extends SpurRackPairCheck { readonly rackPhase: number; readonly faceOverlap: number }

// ---- gear-worm-wheel.ts ----
export interface ThroatedWheelSpec {
  /** The worm it is cut for (a ZA worm; its length is not read). */
  readonly worm: WormSpec;
  readonly teeth: number;
  /** Along the wheel's axis, centred on the mid-plane (below 1.6 R_t). */
  readonly faceWidth: number;
  readonly boreDiameter?: number;
  /** The hob's thread thickened by this much along its axis (the wheel's spaces wider: backlash). */
  readonly toothThicknessReduction?: number;
  /** The flanks' and fillets' fit within this of the generated surface, in every plane; 1e-4 m_n by default. */
  readonly profileTolerance?: number;
}
export interface ThroatedWheelReport {
  readonly generator: 'worm-wheel@0'; readonly kind: 'throated';
  readonly dimensions: {
    readonly referenceDiameter: number; readonly throatDiameter: number; readonly rootDiameter: number; readonly throatRadius: number; readonly rootTorusRadius: number;
    readonly centerDistance: number; readonly faceWidth: number; readonly tipDiameterAtFaces: number; readonly rootDiameterAtFaces: number;
  };
  /** The fits: bicubic pieces across the profile and along the face, the faces they take, and the largest distance from the generated section found in any plane. */
  readonly flank: { readonly piecesAcross: number; readonly piecesAlong: number; readonly faces: number; readonly deviation: number };
  readonly fillet: { readonly piecesAcross: number; readonly piecesAlong: number; readonly faces: number; readonly deviation: number };
  readonly profileTolerance: number;
  readonly manufacturingValidated: false;
  readonly diagnostics: readonly GearDiagnostic[];
}
/** The hob and the wheel's values for the section generator. */
export interface WheelGeom {
  readonly w: WormDimensions; readonly z2: number; readonly r2: number; readonly a: number; readonly Rt: number; readonly Rh: number; readonly b: number;
  /** The hob's section half-thickness angle at radius ρ (ZA, the wheel's backlash added along the axis). */
  readonly psiH: (rho: number) => number;
  readonly bore: number; readonly step: number;
}
export interface ThroatedPairCheck {
  readonly centerDistance: number; readonly speedRatio: number; readonly backlash: number;
  /** Sections square to the wheel's axis (the mid-plane, ±b/4, ±b/2.2), each swept over an axial pitch of the worm. */
  readonly planes: readonly { readonly offset: number; readonly minimumClearance: number; readonly interference: boolean }[];
  readonly interference: boolean;
  /** How close two sections may come and be in contact (the throated wheel touches its worm along lines): the fits and the sections' chords. */
  readonly touch: number;
  readonly diagnostics: readonly GearDiagnostic[];
}
/** A throated wheel as placed: its spec, its axis +Z through `center` from `from` (its mid-plane at from + b/2), turned `rotation` (tooth 1 on +X in the mid-plane at 0). */
export interface PlacedThroatedWheel { readonly spec: ThroatedWheelSpec; readonly center: readonly [number, number]; readonly from: number; readonly rotation: number }

// ---- gear-worm.ts ----
/** Version 0 of a cylindrical worm's inputs (lengths in mm). */
export interface WormSpec {
  /** The axial module m_x (the wheel's transverse module). */
  readonly axialModule: number;
  /** Threads (starts), 1–4. */
  readonly starts: number;
  /** The reference diameter d1 (q = d1 / m_x). */
  readonly diameter: number;
  readonly hand: 'right' | 'left';
  /** Along the axis. */
  readonly length: number;
  /** 'ZI' (the default) or 'ZA'; 'ZN', 'ZK' and 'ZC' are refused (named). */
  readonly form?: 'ZI' | 'ZA' | 'ZN' | 'ZK' | 'ZC';
  /** 'cylindrical' only: double-enveloping (globoid) worms are refused. */
  readonly envelope?: 'cylindrical' | 'double';
  /** The normal pressure angle at the reference cylinder: 20° only. */
  readonly pressureAngle?: number;
  readonly boreDiameter?: number;
  /** Thinned along the axis at the reference cylinder (backlash). */
  readonly toothThicknessReduction?: number;
  /** The flank fit plus the twist's, at most this; 1e-4 m_n by default. */
  readonly profileTolerance?: number;
}
export interface WormReport {
  readonly generator: 'worm@0'; readonly form: 'ZI' | 'ZA'; readonly envelope: 'cylindrical';
  readonly dimensions: {
    readonly referenceDiameter: number; readonly tipDiameter: number; readonly rootDiameter: number; readonly diameterQuotient: number;
    readonly leadAngle: number; readonly lead: number; readonly axialPitch: number; readonly normalModule: number; readonly length: number;
    /** ZI: the section's transverse pressure angle and base diameter; ZA: the axial pressure angle of its straight sides. */
    readonly transversePressureAngle?: number; readonly baseDiameter?: number; readonly axialPressureAngle?: number;
    readonly axialThickness: number;
  };
  readonly flankPieces: number; readonly flankFaces: number; readonly profileDeviation: number; readonly profileTolerance: number;
  readonly twist: { readonly turns: number; readonly pieces: number; readonly axialSegments: number; readonly deviation: number };
  readonly manufacturingValidated: false;
  readonly diagnostics: readonly GearDiagnostic[];
}
export interface WormDimensions {
  readonly m: number;
  readonly z1: number;
  readonly d1: number;
  readonly r1: number;
  readonly ra: number;
  readonly rf: number;
  readonly rb: number;
  readonly r0: number;
  readonly gamma: number;
  readonly p: number;
  readonly h: number;
  readonly mn: number;
  readonly L: number;
  readonly form: 'ZI' | 'ZA';
  readonly red: number;
  readonly sx: number;
  readonly psiRef: number;
  readonly alphaT: number;
  readonly alphaX: number;
  readonly psiAt: (r: number) => number;
  readonly bore: number;
}
// ——— The pair ———

/** `relativePhase`: the worm turned that much past meshing. */
export interface WormPairOptions { readonly relativePhase?: number; readonly samples?: number; readonly mode?: 'report' | 'verdict' }
export interface WormPairCheck {
  /** Crossed at 90°: (d1 + d2)/2 + x m_n. */
  readonly centerDistance: number;
  /** z2 / z1. */
  readonly speedRatio: number;
  /** Along the worm's axis at the reference: the worm's axial reduction and the wheel's transverse one. */
  readonly backlash: number;
  /** a − ra1 − rf2 and a − ra2 − rf1. */
  readonly tipClearances: readonly [number, number];
  /** In the mid-plane, the worm's axial section as a rack of addendum m_x (exact for ZA; an estimate for ZI, a crossed helical pair in point contact). */
  readonly midPlaneContactRatio: number;
  /** Where the worm's thread must reach along its axis for the wheel's tips (from the mid-plane point): the mesh zone's half-length. */
  readonly meshZoneHalfLength: number;
  /**
   * Sections square to the wheel's axis — the mid-plane and ±b/3 — each swept through one axial pitch of the worm, the
   * least clearance (refined in the mid-plane; a clearance of a module or more comes back as m_x), crossings; the
   * outlines are chords, their sag reported.
   */
  readonly planes: readonly { readonly offset: number; readonly minimumClearance: number; readonly interference: boolean }[];
  readonly interference: boolean; readonly chordSag: number;
  readonly diagnostics: readonly GearDiagnostic[];
}
/**
 * The pair's frame: the wheel's axis +Z through the origin, its mid-plane z 0; the worm's axis along +X through (0, −a, 0),
 * its section's angle 0 toward the wheel (+Y) and π/2 toward +Z. The worm turned θ has a thread's middle, in the
 * mid-plane, at x = −θ p / h; the wheel's tooth k in the mid-plane at −π/2 − π/z2 − h θ z1/z2 + 2πk/z2 + phase (a space
 * facing the thread), each turning so their pitch points travel together.
 */
/** What the worm's section in a plane needs (R12b.6 cuts a throated wheel's by it too): its dimensions and outline, the centre distance, the mesh band. */
export interface WormSectionWork { readonly w: WormDimensions; readonly W: Float64Array; readonly a: number; readonly reach: number; readonly yLo: number; readonly yHi: number }
// ——— Placed ———

/** A worm as it stands: its frame's origin (the axis at z 0), its axis (local Z) and local X in the part, its turn about the axis (radians). */
export interface PlacedWorm { readonly spec: WormSpec; readonly origin: Point; readonly axis: Point; readonly xAxis: Point; readonly rotation: number }
/** A wheel as placed (a helical spur gear's GearPlacement's own terms): its spec, centre, face plane and turn. */
export interface PlacedWormWheel { readonly spec: SpurGearSpec; readonly center: readonly [number, number]; readonly from: number; readonly rotation: number }
export interface PlacedWormPairCheck extends WormPairCheck { readonly relativePhase: number }

// ---- gear.ts ----
export type GearDiagnosticCode = 'INVALID_INPUT' | 'UNSUPPORTED_PROFILE_SHIFT' | 'UNSUPPORTED_GEAR_KIND' | 'PROFILE_BUDGET_EXCEEDED' | 'SELF_INTERSECTION' | 'ROOT_TRANSITION_UNVALIDATED' | 'BORE_INTERSECTION' | 'MATE_INCOMPATIBLE' | 'UNDERCUT' | 'INVOLUTE_INTERFERENCE' | 'TROCHOID_INTERFERENCE' | 'TRIMMING_INTERFERENCE' | 'RIM_INTERSECTION' | 'IDEAL_MODEL';
export interface GearDiagnostic { readonly code: GearDiagnosticCode; readonly severity: 'error' | 'warning'; readonly message: string }
/** Version 0 of the spur gear's inputs (lengths in mm). */
export interface SpurGearSpec {
  /** A spur gear's module. (A helical gear's is `normalModule`; giving this with a helix angle is refused.) */
  readonly module?: number;
  /** A helical gear (R6a.5c, D59): its normal module m_n, helix angle β at the reference circle (0 < β ≤ 45°) and hand. */
  readonly normalModule?: number;
  readonly helixAngle?: number;
  readonly hand?: 'right' | 'left';
  readonly teeth: number;
  /** The reference pressure angle (a helical gear's normal one, α_n); 20° only in this stage. */
  readonly pressureAngle?: number;
  readonly faceWidth: number;
  /** x, the cutting rack moved out by x m (R6a.5, D57): from −0.5 to 1 (UNSUPPORTED_PROFILE_SHIFT otherwise). */
  readonly profileShiftCoefficient?: number;
  /** 0: no bore. */
  readonly boreDiameter?: number;
  /** This gear's circumferential tooth thickness taken off at the reference circle (its share of a pair's backlash). */
  readonly toothThicknessReduction?: number;
  /**
   * How the root joins the flanks: 'schematic-radial' (the default; generator spur-gear@0) or 'generated' (R12b.1a,
   * D130; spur-gear@1): the root the basic rack cuts, its tip rounded by `toolTipRadius` — spur and (R12b.1b, D131) helical.
   */
  readonly rootPolicy?: 'schematic-radial' | 'generated';
  /** The basic rack's tip radius ρ for a generated root (default 0.38 m); it must leave a flat between the two rounds. */
  readonly toolTipRadius?: number;
  /** The largest deviation of a fitted flank from the involute; default 1e-4 m. */
  readonly profileTolerance?: number;
  /** The least rim left round a bore, below the root circle; default 1 m (geometry only: not a strength check). */
  readonly minimumRim?: number;
}
export interface SpurGearDimensions {
  readonly referenceDiameter: number; readonly baseDiameter: number; readonly tipDiameter: number; readonly rootDiameter: number;
  readonly circularPitch: number; readonly toothThickness: number; readonly tipThickness: number;
}
export interface SpurGearReport {
  readonly generator: 'spur-gear@0' | 'spur-gear@1';
  readonly dimensions: SpurGearDimensions;
  /** The profile shift coefficient x it was cut with (0: none). */
  readonly profileShift: number;
  /**
   * A helical gear's (R6a.5c, D59): its normal and transverse module and pressure angle, helix angle and hand, lead,
   * the total twist over the face, and the fit of that twist — its largest deviation at the tip circle (the flank
   * surface lies within profileDeviation + twistDeviation of the involute helicoid), the axial segments and the
   * cubic pieces in each.
   */
  readonly helix?: { readonly normalModule: number; readonly transverseModule: number; readonly transversePressureAngle: number; readonly helixAngle: number; readonly hand: 'right' | 'left';
    readonly lead: number; readonly twist: number; readonly twistDeviation: number; readonly axialSegments: number; readonly piecesPerSegment: number };
  /** Cubic pieces in each flank, and the largest measured deviation of a flank from the involute (mm). */
  readonly flankPieces: number; readonly profileDeviation: number; readonly profileTolerance: number;
  readonly rootPolicy: 'schematic-radial' | 'generated'; readonly manufacturingValidated: false;
  /**
   * A generated root's (R12b.1a): the tool's tip radius; the diameter where the involute begins — the form circle, or
   * where the tool cuts the involute when `undercut`; the fillet's cubic pieces and their largest measured deviation
   * from the envelope (a bound: at the same tool position).
   */
  readonly generatedRoot?: { readonly toolTipRadius: number; readonly formDiameter: number; readonly undercut: boolean; readonly filletPieces: number; readonly filletDeviation: number };
  readonly diagnostics: readonly GearDiagnostic[];
}
/**
 * A generated root (R12b.1a, D130), in the frame where the tooth space it cuts is centred on +Y and the tooth it bounds
 * lies at π/2 − π/z: the basic rack as the tool — addendum 1.25 m into the gear, flanks at α, its tooth πm/2 + Δs wide on
 * its reference line (Δs the gear's thickness reduction), the line at r + x m — its tip round's centre (xc, yc) when the
 * gear stands at 0 (rounds ρ, tangent to the flank and to the flat tip between them). As the gear turns φ the rack moves
 * by −rφ. `phiRoot` (= xc / r) is the turn at which the round's lowest point touches the root circle, `phiEnd` the one at
 * which the fillet meets the involute, at radius `rStart`.
 *
 * A helical gear's (R12b.1b, D131) in its transverse plane: the normal rack's round, a cylinder along the tooth (at β to
 * the axis), cut by that plane is an ellipse — semi-axes a = ρ / cos β along the pitch line, b = ρ across it — tangent
 * to the transverse flank (at α_t) and the flat tip; the pitch π m_t, heights in m_n. A spur gear's: a = b = ρ.
 */
export interface RackRoot { readonly rho: number; readonly a: number; readonly b: number; readonly xc: number; readonly yc: number; readonly r: number; readonly rb: number; readonly psi: number; readonly z: number; readonly thetaEnd: number; readonly phiRoot: number; readonly phiEnd: number; readonly rStart: number; readonly undercut: boolean }
/**
 * A root fillet as any tool generates it (R12b.2b: a shaper cutter's tip round, D133): its point and derivative at the
 * tool's turn φ in its own frame, run from `phiRoot` (the root side) to `phiEnd` (where it meets the involute), the
 * tool's tip radius `rho`. The fit below is the rack's (D130), on this interface.
 */
export interface Envelope { point(phi: number): [number, number]; derivative(phi: number): [number, number]; readonly phiRoot: number; readonly phiEnd: number; readonly rho: number }
/** A twist along the depth: the profile turned by `angle` (radians) from bottom to top, in `segments` faces along the axis, each `pieces` cubic pieces. */
export interface ProfileTwist { readonly angle: number; readonly segments: number; readonly pieces: number }
/** The pair check's options: the centre distance (default nominal), gear 2 turned off its meshing phase, the sweep. */
/**
 * The pair check's options: the centre distance (default nominal), gear 2 turned off its meshing phase, the sweep's
 * samples, and `mode` — 'report' (default: the least clearance refined, the depth of a crossing, the convergence
 * check) or 'verdict' (pass or fail: the sweep stops at the first sample whose teeth cross, no depth, one scan).
 */
export interface SpurGearPairOptions { readonly centerDistance?: number; readonly relativePhase?: number; readonly samples?: number; readonly mode?: 'report' | 'verdict' }
export interface SpurGearPairCheck {
  readonly centerDistance: number; readonly nominalCenterDistance: number;
  readonly workingPressureAngle: number; readonly workingPitchDiameters: readonly [number, number];
  /** Circumferential backlash at the working pitch circle, p_w − s_w1 − s_w2 (by the formula); negative: the teeth jam. */
  readonly backlash: number;
  /** a − ra1 − rf2 and a − ra2 − rf1. */
  readonly tipClearances: readonly [number, number];
  /** The formula's (ideal tips, flanks down to the base circle), and the path of contact the usable flanks allow. */
  readonly idealContactRatio: number; readonly usableContactRatio: number;
  /** Helical (R6a.5c): the overlap ratio εβ = b sin β / (π m_n) over the narrower face, and εγ = the usable εα + εβ (spur: 0 and εα). */
  readonly axialContactRatio: number; readonly totalContactRatio: number;
  /** Helical: which way the axial thrust goes, in words (a direction, no load). */
  readonly axialThrust?: string;
  /** One tooth period swept (the configuration repeats), at `samples` then twice as many, the least clearance refined. */
  readonly sweep: { readonly samples: number; readonly minimumClearance: number; readonly at: number; readonly interference: boolean; readonly converged: boolean; readonly coarseMinimum: number };
  readonly diagnostics: readonly GearDiagnostic[];
}
/** A spur gear as it stands: axis along +Z through `center`, its faces from `from` to `from` + b, turned by `rotation` (radians). */
export interface PlacedSpurGear { readonly spec: SpurGearSpec; readonly center: readonly [number, number]; readonly from: number; readonly rotation: number }
export interface PlacedSpurGearPairCheck extends SpurGearPairCheck {
  /** The relative phase the gears stand at (degrees, in [0, 360/z2)), and how far their faces overlap along the axis. */
  readonly relativePhase: number;
  readonly faceOverlap: number;
}

// ---- geneva-wheel.ts ----
export interface GenevaWheelSpec {
  readonly slotCount: number;
  readonly centerDistance: number;
  readonly pinDiameter: number;
  readonly slotClearance: number;
  readonly thickness: number;
  readonly lockingRadius?: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
}

// ---- handwheel.ts ----
export interface HandwheelSpec {
  readonly outerDiameter: number;
  readonly rimDiameter: number;
  readonly spokeCount: number;
  readonly spokeWidth: number;
  readonly spokeThickness: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
  readonly handleHeight: number;
  readonly handleDiameter: number;
}

// ---- lobed-knob.ts ----
export type KnobPocketSide = 'top' | 'bottom' | 'none';
export interface LobedKnobSpec {
  readonly outerDiameter: number;
  readonly gripHeight: number;
  readonly lobeCount: number;
  readonly scallopRadius: number;
  readonly scallopDepth: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly boreDepth: number;
  readonly pocketSide: KnobPocketSide;
  readonly hexAcrossFlats: number;
  readonly hexDepth: number;
  readonly topChamfer: number;
}

// ---- machine-primitives.ts ----
export interface MachineSketchPlane {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
}
export type MachineLoopSegment =
  | { readonly kind: 'line'; readonly start: readonly [number, number] }
  | { readonly kind: 'arc'; readonly start: readonly [number, number]; readonly center: readonly [number, number]; readonly direction: 'ccw' | 'cw' };
export type MachineSketchSpec = (
  | { readonly profile: 'circle'; readonly center: readonly [number, number]; readonly radius: number }
  | { readonly profile: 'rectangle'; readonly min: readonly [number, number]; readonly max: readonly [number, number] }
  | { readonly profile: 'loop'; readonly segments: readonly MachineLoopSegment[] }
) & {
  readonly holes?: readonly (readonly MachineLoopSegment[])[];
  readonly plane?: MachineSketchPlane;
  readonly sideTags?: SideTags;
};

// ---- oring.ts ----
export type GlandCode = 'INVALID_INPUT' | 'GLAND_DIMENSIONS' | 'SQUEEZE_RANGE' | 'FILL_RANGE' | 'STRETCH_RANGE';
export interface ORingRow { readonly id: string; readonly dash?: string; readonly insideDiameter: number; readonly crossSection: number; readonly source?: string; readonly estimate?: boolean }
export interface GlandRanges { readonly squeezePercent: readonly [number, number]; readonly fillPercent: readonly [number, number]; readonly stretchMaxPercent: number; readonly source?: string; readonly estimate?: boolean }
export interface GlandSpec {
  readonly kind: 'piston' | 'rod' | 'face';
  readonly ring: ORingRow;
  /** piston: the groove's bottom Ø; rod: its bottom (outer) Ø; face: its inner Ø. */
  readonly grooveDiameter: number;
  readonly width: number;
  /** piston: the bore's Ø; rod: the rod's Ø (radial glands). */
  readonly sealDiameter?: number;
  /** face: the groove's depth. */
  readonly depth?: number;
  readonly ranges?: GlandRanges;
  /** The seal's and the groove's classes (R12c.2): the depth at their extremes. */
  readonly fit?: { readonly tables: readonly FitTable[]; readonly seal?: string; readonly groove?: string };
}
export interface GlandReport {
  readonly kind: 'piston' | 'rod' | 'face'; readonly ring: string; readonly ringEstimate: boolean; readonly ringSource?: string;
  readonly insideDiameter: number; readonly crossSection: number;
  readonly grooveDiameter: number; readonly width: number; readonly depth: number; readonly sealDiameter?: number;
  readonly stretchPercent: number; readonly stretchedCrossSection: number;
  readonly squeezePercent: number; readonly squeezeStretchedPercent: number; readonly fillPercent: number; readonly fillStretchedPercent: number;
  /** At the fit's extremes (stretched section): the least and the greatest squeeze. */
  readonly squeezeRangePercent?: readonly [number, number];
  readonly ranges: GlandRanges;
  readonly warnings: readonly { readonly code: 'SQUEEZE_RANGE' | 'FILL_RANGE' | 'STRETCH_RANGE'; readonly message: string }[];
}
/** Where a gland stands: its axis (a point and direction), its groove's span along it, the side of the ring. */
export interface GlandPlace { readonly origin: Point; readonly axis: Point; readonly from: number; readonly to: number; readonly ringCenterRadius: number; readonly ringCenterAlong: number }

// ---- pipe-flange.ts ----
export type PipeFlangeStyle = 'slip-on' | 'weld-neck' | 'blind';
export interface PipeFlangeSpec {
  readonly style: PipeFlangeStyle;
  readonly outerDiameter: number;
  readonly flangeThickness: number;
  readonly boreDiameter: number;
  readonly boltCircleDiameter: number;
  readonly boltCount: number;
  readonly boltHoleDiameter: number;
  readonly raisedFaceDiameter: number;
  readonly raisedFaceHeight: number;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly neckDiameter?: number;
}

// ---- ratchet-wheel.ts ----
export type RatchetHand = 'ccw' | 'cw';
export interface RatchetWheelSpec {
  readonly outerDiameter: number;
  readonly toothCount: number;
  readonly toothDepth: number;
  readonly thickness: number;
  readonly tipLand: number;
  readonly rakeAngle: number;
  readonly hand: RatchetHand;
  readonly hubDiameter: number;
  readonly hubHeight: number;
  readonly boreDiameter: number;
  readonly keywayWidth: number;
  readonly keywayDepth: number;
}

// ---- shaft-parts.ts ----
export type ShaftPartCode = 'INVALID_INPUT' | 'KEY_FIT' | 'RING_FIT' | 'PIN_FIT';
/** The shaft as placed: its report and the map from its own frame (axis +Z) into the part. */
export interface PlacedShaft { readonly report: ShaftReport; readonly place: BrepAffine }
/** A hub keyway as cut: its sizes, the bore's axis and the keyway's direction from it. */
export interface KeywayReport { readonly face: string; readonly width: number; readonly depth: number; readonly boreRadius: number; readonly floorRadius: number; readonly openSlot?: boolean; readonly axisPoint: Point; readonly axis: Point; readonly direction: Point; readonly angle: number; readonly from: number; readonly to: number }
export interface KeyFitClasses { readonly tables: readonly FitTable[]; readonly key: string; readonly seat?: string; readonly hub?: string }
export interface KeyReport {
  readonly keyseat: number; readonly width: number; readonly height: number; readonly length: number; readonly ends: 'round' | 'square';
  /** The seat's width less the key's (negative: the key is the wider), how far the key stands above the shaft, its length's room in the seat. */
  readonly seatPlay: number; readonly stands: number; readonly lengthRoom: number;
  /** With a hub: the keyway's width less the key's and the clearance over the key's top. */
  readonly hub?: { readonly keywayPlay: number; readonly topClearance: number };
  /** With classes: the seat's and the hub's fits on the key's width (R12c.2). */
  readonly seatFit?: FitLimits; readonly hubFit?: FitLimits;
}
export interface RingRow { readonly shaftDiameter?: number; readonly grooveDiameter?: number; readonly grooveWidth?: number; readonly source?: string; readonly estimate?: boolean }
export interface RingReport { readonly groove: number; readonly thickness: number; readonly innerDiameter: number; readonly outerDiameter: number; readonly axialPlay: number; readonly estimate: boolean; readonly source?: string }
export interface PinReport { readonly hole: number; readonly diameter: number; readonly length: number; readonly holeDiameter: number; readonly clearance: number }

// ---- shaft.ts ----
export type ShaftDiagnosticCode = 'INVALID_INPUT' | 'SHAFT_STEPS' | 'KEYSEAT_DIMENSIONS' | 'GROOVE_DIMENSIONS' | 'HOLE_DIMENSIONS';
export interface ShaftGroove { readonly diameter: number; readonly width: number; readonly at: number }
export interface ShaftKeyseat { readonly width: number; readonly depth: number; readonly length: number; readonly offset: number; readonly ends?: 'square' | 'end-mill' | 'disc'; readonly cutterRadius?: number; readonly angle?: number }
export interface ShaftHole { readonly diameter: number; readonly at: number; readonly angle?: number }
export interface ShaftStep {
  readonly diameter: number; readonly length: number;
  /** The fillet at the shoulder after this step (its radius, in the smaller step's corner). */
  readonly fillet?: number;
  /** A relief in the smaller step against the shoulder after this step. */
  readonly undercut?: { readonly width: number; readonly depth: number };
  readonly grooves?: readonly ShaftGroove[];
  readonly keyseats?: readonly ShaftKeyseat[];
}
export interface ShaftSpec {
  readonly steps: readonly ShaftStep[];
  /** 45° chamfers at the two ends (their legs, mm). */
  readonly chamfers?: readonly [number, number];
  readonly holes?: readonly ShaftHole[];
}
export interface ShaftKeyseatReport { readonly index: number; readonly step: number; readonly ends: 'square' | 'end-mill' | 'disc'; readonly width: number; readonly depth: number; readonly length: number; readonly from: number; readonly floorRadius: number; readonly surfaceLength: number; readonly angle: number; readonly cutterRadius?: number }
export interface ShaftReport {
  readonly generator: 'shaft@0';
  readonly length: number;
  readonly steps: readonly { readonly index: number; readonly diameter: number; readonly from: number; readonly to: number }[];
  readonly keyseats: readonly ShaftKeyseatReport[];
  readonly grooves: readonly { readonly index: number; readonly step: number; readonly diameter: number; readonly width: number; readonly from: number }[];
  readonly holes: readonly { readonly index: number; readonly diameter: number; readonly at: number; readonly angle: number }[];
  /** Each shoulder s (between steps s and s + 1): where it stands, the two diameters, its fillet and undercut (R12c.4's seats read them). */
  readonly shoulders: readonly { readonly index: number; readonly at: number; readonly before: number; readonly after: number; readonly fillet: number; readonly undercut?: { readonly width: number; readonly depth: number } }[];
  readonly manufacturingValidated: false;
}

// ---- spring.ts ----
export type SpringDiagnosticCode = 'INVALID_INPUT' | 'SELF_INTERSECTION' | 'COILS_OVERLAP' | 'PROFILE_BUDGET_EXCEEDED' | 'UNSUPPORTED_SPRING_KIND' | 'LEG_OVERLAP';
export interface SpringDiagnostic { readonly code: SpringDiagnosticCode; readonly severity: 'error' | 'warning'; readonly message: string }
// ---- the helical sweep -------------------------------------------------------------------------------------------------

/** A run of the centreline: `turns` turns at `pitch`, or easing from it to `toPitch` (smoothstep in the angle). */
export interface HelicalRun { readonly turns: number; readonly pitch: number; readonly toPitch?: number }
/** Version 0 of the helical sweep: a circle swept square to a right-hand helix of radius `helixRadius` about +Z. */
export interface HelicalSweepSpec {
  readonly helixRadius: number;
  readonly runs: readonly HelicalRun[];
  /** The section, in the centreline's normal plane: a circle only in this stage (lines and arcs later, D139). */
  readonly section: { readonly kind: 'circle'; readonly radius: number };
  /** The centreline's height at φ 0 (default 0); the wire starts on +X. */
  readonly startZ?: number;
  /** The largest distance of the fitted surface from the exact pipe (default 1e-4 × the section's diameter). */
  readonly profileTolerance?: number;
  /** The most cubic pieces along the sweep (default 1024). */
  readonly maxPieces?: number;
}
export interface HelicalSweepResult {
  readonly brep: Brep;
  /** The centreline's length (constant runs exactly, easing runs by 24-point Gauss–Legendre). */
  readonly wireLength: number;
  /** The centreline's height at its end. */
  readonly endZ: number;
  readonly pieces: number; readonly segments: number;
  /** The measured bound on the surface's distance from the exact pipe, and the tolerance it was held to. */
  readonly profileDeviation: number; readonly profileTolerance: number;
  /** The centreline's least radius of curvature (sampled on easing runs; R(1 + (h/R)²) on constant ones). */
  readonly minCurvatureRadius: number;
}
// ---- compression springs -----------------------------------------------------------------------------------------------

/** Version 0 of a compression spring's inputs (lengths in mm, G in MPa, loads in N). */
export interface SpringSpec {
  /** `compression` (compressionSpring); `extension` and `torsion` are hookedSpring's (R12c.1b). */
  readonly type?: 'compression' | 'extension' | 'torsion';
  /** Only `cylindrical` (conical, barrel and variable-pitch bodies are not in R12c). */
  readonly body?: 'cylindrical' | 'conical' | 'barrel' | 'variable-pitch';
  /** Only `round` wire. */
  readonly wire?: 'round' | 'rectangular';
  readonly wireDiameter: number;
  /** The mean coil diameter D — or the outer (D + d) or inner (D − d); exactly one. */
  readonly meanDiameter?: number; readonly outerDiameter?: number; readonly innerDiameter?: number;
  readonly activeCoils: number;
  /** The body's pitch, or the free length L0; exactly one. */
  readonly pitch?: number; readonly freeLength?: number;
  readonly hand?: 'right' | 'left';
  readonly ends?: 'open' | 'closed' | 'closed-ground';
  /** Dead coils at each closed end (default 1; above 0, at most 1 in this stage: more would touch each other). */
  readonly endCoils?: number;
  /** The pitch's transition from the dead coil to the body, degrees (default 90). */
  readonly transition?: number;
  /** The wire's shear modulus G for the rate; `shearModulusEstimate` flags a value that is an estimate (the studio's steel). */
  readonly shearModulus?: number; readonly shearModulusEstimate?: boolean;
  /** A working load: its deflection, length and corrected shear stress are reported. */
  readonly load?: number;
  readonly profileTolerance?: number;
}
export interface SpringDimensions {
  readonly wireDiameter: number; readonly meanDiameter: number; readonly outerDiameter: number; readonly innerDiameter: number;
  /** C = D/d, and Wahl's factor K_W = (4C − 1)/(4C − 4) + 0.615/C. */
  readonly springIndex: number; readonly wahlFactor: number;
  readonly activeCoils: number; readonly endCoils: number; readonly totalCoils: number;
  readonly pitch: number; readonly helixAngle: number; readonly freeLength: number;
  /** L0 / D. No buckling claim is made. */
  readonly slenderness: number;
  /** The least pitch keeping neighbouring turns of the centreline d apart (geometric), and the solid height at it. */
  readonly solidPitch: number; readonly solidHeight: number;
  /** The supplier's convention (the formula pages, S1 in D139): d·n_t with ground ends, d·(n_t + 1) otherwise. */
  readonly supplierSolidHeight: number; readonly supplierSolidHeightRule: 'd·n_t' | 'd·(n_t + 1)';
  /** L0 less the geometric solid height. */
  readonly travelToSolid: number;
  /** k = G d⁴ / (8 D³ n_a), when G is given; G and whether it is an estimate. */
  readonly rate?: number; readonly shearModulus?: number; readonly shearModulusEstimate?: boolean;
  /** At the working load: deflection F/k, the length then, τ = K_W 8FD/(πd³) and the uncorrected 8FD/(πd³). */
  readonly load?: { readonly force: number; readonly deflection?: number; readonly length?: number; readonly shearStress: number; readonly uncorrectedShearStress: number };
}
export interface SpringReport {
  readonly generator: 'spring@0'; readonly type: 'compression'; readonly ends: 'open' | 'closed' | 'closed-ground'; readonly hand: 'right' | 'left';
  readonly dimensions: SpringDimensions;
  readonly sweep: Omit<HelicalSweepResult, 'brep' | 'endZ'>;
  /** No fatigue, buckling, relaxation or manufacturing claim. */
  readonly manufacturingValidated: false;
  readonly diagnostics: readonly SpringDiagnostic[];
}
/** Version 0 of an extension or a torsion spring's own inputs (beside SpringSpec's wire, diameter and coils). */
export interface HookedSpringSpec extends SpringSpec {
  /** Extension: the hooks at both ends (default machine-loop). */
  readonly hooks?: 'machine-loop' | 'crossover';
  /** The bends' centreline radius (default d), the crossover's loop radius (default D/2), the loops' angle (degrees; 180 machine loop, 270 crossover). */
  readonly bendRadius?: number; readonly loopRadius?: number; readonly loopAngle?: number;
  /** Extension: the initial tension, the user's figure (no data behind it), taken off the load before the rate. */
  readonly initialTension?: number;
  /** Torsion: the legs' lengths along the coil's tangent at its start and end (default D each). */
  readonly legLengths?: readonly [number, number];
  /** Torsion: Young's modulus E for the rate (an input; `youngsModulusEstimate` flags an estimate), a working moment (N·mm). */
  readonly youngsModulus?: number; readonly youngsModulusEstimate?: boolean; readonly moment?: number;
}
export interface HookedSpringDimensions {
  readonly wireDiameter: number; readonly meanDiameter: number; readonly outerDiameter: number; readonly innerDiameter: number;
  readonly springIndex: number; readonly activeCoils: number; readonly pitch: number; readonly helixAngle: number;
  /** The coil's height (its centreline's rise plus the wire), and the wire's whole centreline length. */
  readonly bodyLength: number; readonly wireLength: number;
  /** Extension: the length inside the hooks (the loops' inner extremes along the axis). */
  readonly lengthInsideHooks?: number;
  /** Extension: k = Gd⁴/(8D³n), the initial tension as given, at a load: the extension (F − F_i)/k, τ = K_W 8FD/(πd³). */
  readonly rate?: number; readonly shearModulus?: number; readonly shearModulusEstimate?: boolean; readonly wahlFactor?: number; readonly initialTension?: number;
  readonly load?: { readonly force: number; readonly extension?: number; readonly shearStress: number };
  /** Torsion: k = Ed⁴/(64Dn) per radian and per degree, the free angle between the legs, at a moment: the turn and σ = K_b 32M/(πd³). */
  /** Torsional stiffness in N·mm per degree. */
  readonly torsionalRate?: number; readonly youngsModulus?: number; readonly youngsModulusEstimate?: boolean;
  readonly legAngle?: number; readonly legLengths?: readonly [number, number]; readonly bendingFactor?: number;
  readonly moment?: { readonly moment: number; readonly turn?: number; readonly bendingStress: number };
  /** The least distance found between the centrelines of pieces that are not neighbours (sampled), against d. */
  readonly leastClearance: number;
}
export interface HookedSpringReport {
  readonly generator: 'spring@0'; readonly type: 'extension' | 'torsion'; readonly hooks?: 'machine-loop' | 'crossover'; readonly hand: 'right' | 'left';
  readonly dimensions: HookedSpringDimensions;
  readonly sweep: Omit<HelicalSweepResult, 'brep' | 'endZ' | 'wireLength'>;
  readonly manufacturingValidated: false;
  readonly diagnostics: readonly SpringDiagnostic[];
}
