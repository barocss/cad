// Pure TypeScript type contracts for structural frame & weldment features (#2821 Phase 2).
// Runtime implementations live in `@barocss/cad-frames`; keeping pure type contracts here
// preserves full static typing on `CadPartDocument` / `CadPartFeature` / `CadPartOutput`
// without introducing a runtime or circular workspace dependency from `@barocss/cad`.
import type { XY } from '../brep/curved-arrangement.js';
import type { SideTags } from '../document/side-names.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Point } from '../types.js';

type P3 = readonly [number, number, number];

export type FrameAnchor =
  | 'centroid'
  | 'origin'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'
  | 'left'
  | 'center'
  | 'right'
  | 'top-left'
  | 'top'
  | 'top-right';

/** A section kind's numbers, resolved (millimetres). */
export type FrameSectionSpec =
  | { readonly kind: 'rect-tube'; readonly width: number; readonly height: number; readonly wall: number; readonly outerRadius: number; readonly innerRadius?: number }
  | { readonly kind: 'round-tube'; readonly diameter: number; readonly wall: number }
  | { readonly kind: 'angle'; readonly legX: number; readonly legY: number; readonly thickness: number; readonly rootRadius: number; readonly toeRadius: number }
  | { readonly kind: 'channel'; readonly height: number; readonly width: number; readonly web: number; readonly flange: number; readonly rootRadius: number; readonly toeRadius?: number; readonly flangeSlope?: number }
  | { readonly kind: 'i-beam'; readonly height: number; readonly width: number; readonly web: number; readonly flange: number; readonly rootRadius: number; readonly toeRadius: number; readonly flangeSlope: number }
  | { readonly kind: 'tslot'; readonly size: number; readonly cells: 1 | 2; readonly openSlots: number; readonly opening: number; readonly lip: number; readonly undercut: number; readonly depth: number; readonly bore: number };

/** A built section: loops in its own XY, the name of each segment (each loop's in order), area, centroid and box. */
export interface FrameSection {
  readonly outer: readonly ProfileSegmentInput[];
  readonly outerNames: readonly string[];
  readonly holes: readonly (readonly ProfileSegmentInput[])[];
  readonly holeNames: readonly (readonly string[])[];
  readonly area: number;
  readonly centroid: XY;
  readonly box: { readonly min: XY; readonly max: XY };
  readonly label: string;
  readonly derived?: Readonly<Record<string, string>>;
}

export type FrameNotchReport =
  | { readonly kind: 'holesaw'; readonly diameter: number; readonly offset: number }
  | { readonly kind: 'v'; readonly depth: number; readonly angle: number };

export interface FrameEndReport {
  readonly gap?: number;
  readonly notch?: FrameNotchReport;
  readonly end: 'start' | 'end';
  readonly point: number;
  readonly kind: 'square' | 'mitre' | 'butt' | 'through' | 'cope' | 'trim' | 'notch';
  readonly with?: number;
  readonly angle?: number;
  readonly extended?: number;
  readonly rank?: number;
  readonly against?: readonly number[];
  readonly plane?: { readonly origin: P3; readonly normal: P3 };
}

export interface FrameMemberReport {
  readonly curve?: {
    readonly kind: 'arc' | 'bend';
    readonly center: P3;
    readonly axis: P3;
    readonly radius: number;
    readonly centroidRadius: number;
    readonly angle: number;
    readonly startTangent: P3;
    readonly endTangent: P3;
    readonly developedLength: number;
    readonly straightLengths: readonly [number, number];
    readonly segmentIndices: readonly number[];
  };
  readonly sectionKind: string;
  readonly section: string;
  readonly area: number;
  readonly centroid: XY;
  readonly derived?: Readonly<Record<string, string>>;
  readonly anchor: FrameAnchor;
  readonly offset: XY;
  readonly roll: number;
  readonly mirrored?: true;
  readonly reversible?: boolean;
  readonly frame?: { readonly member: number; readonly from: number; readonly to: number };
  readonly start: P3;
  readonly end: P3;
  readonly length: number;
  readonly axis: P3;
  readonly xAxis: P3;
  readonly yAxis: P3;
  readonly upFallback?: P3;
  readonly ends?: readonly FrameEndReport[];
  readonly centroidLine: { readonly start: P3; readonly end: P3 };
}

export type SectionTableKind = 'rect-tube' | 'round-tube' | 'angle' | 'channel' | 'i-beam' | 'tslot';
export interface SectionTableRow {
  readonly size: string;
  readonly source?: string;
  readonly estimate?: boolean;
  readonly [dimension: string]: unknown;
}
export interface SectionTable {
  readonly id: string;
  readonly kind: SectionTableKind;
  readonly label?: string;
  readonly source?: string;
  readonly estimate?: boolean;
  readonly rows: readonly SectionTableRow[];
}

export interface BeadJointRef {
  readonly member: number;
  readonly end: 'start' | 'end';
}
export interface BeadSharedComponent {
  readonly frame: string;
  readonly joints: readonly BeadJointRef[];
}
export interface BeadSharedSeam {
  readonly id: string;
  readonly joints: readonly [BeadJointRef, BeadJointRef];
  readonly path: readonly [P3, P3];
  readonly length: number;
  readonly ownedInterval: readonly [number, number];
  readonly nominalSharedVolume: number;
  readonly ownedSharedVolume: number;
}

export interface WeldmentSeam {
  readonly member: number;
  readonly length: number;
  readonly face?: string;
}

export interface GussetReport {
  readonly frame: string;
  readonly point: number;
  readonly members: readonly [number, number];
  readonly legs: readonly [number, number];
  readonly thickness: number;
  readonly clip: number;
  readonly offset: number;
  readonly angle: number;
  readonly plane: { readonly origin: P3; readonly normal: P3 };
  readonly area: number;
  readonly volume: number;
  readonly outline: readonly P3[];
  readonly seams: readonly WeldmentSeam[];
}

export interface EndCapReport {
  readonly frame: string;
  readonly member: number;
  readonly end: 'start' | 'end';
  readonly fit: 'over' | 'inset';
  readonly thickness: number;
  readonly area: number;
  readonly volume: number;
  readonly plane: { readonly origin: P3; readonly normal: P3 };
  readonly seam: { readonly length: number; readonly exact: true };
}

export interface BeadReport {
  readonly frame: string;
  readonly on: { readonly member: number; readonly end: 'start' | 'end' } | { readonly gusset: string };
  readonly kind: 'fillet';
  readonly leg: number;
  readonly throat: number;
  readonly meets: readonly number[];
  readonly seam: { readonly length: number; readonly flush: number; readonly exact: true; readonly inner?: true };
  readonly volume: number;
  readonly nominalVolume: number;
  readonly sharedSeams: readonly BeadSharedSeam[];
  readonly corner: 'mitred';
}

export type MemberShape = {
  readonly kind: string;
  readonly label: string;
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes: readonly (readonly ProfileSegmentInput[])[];
  readonly tags?: SideTags;
  readonly outerNames?: readonly string[];
  readonly holeNames?: readonly (readonly string[])[];
  readonly areaMM2?: number;
  readonly centroid?: XY;
  readonly box?: { readonly min: XY; readonly max: XY };
  readonly derived?: Readonly<Record<string, string>>;
};

export type MemberPlace = {
  readonly shape: MemberShape;
  readonly area: number;
  readonly centroid: XY;
  readonly box: { readonly min: XY; readonly max: XY };
  readonly u: Point;
  readonly F: { x: Point; y: Point; fallback?: Point };
  readonly q: XY;
};

export type MemberPlaced = {
  readonly place: MemberPlace;
  readonly lengthMM: number;
  readonly extend: readonly [number, number];
  readonly at: string;
};

export type GussetPlaced = {
  readonly p: Point;
  readonly n: Point;
  readonly ua: Point;
  readonly ey: Point;
  readonly ub: Point;
  readonly wb: Point;
  readonly xV: number;
  readonly yV: number;
  readonly s: number;
  readonly legs: readonly [number, number];
  readonly clip: number;
  readonly t: number;
  readonly offset: number;
  readonly members: readonly [number, number];
};
