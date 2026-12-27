// Pure TypeScript type contracts for sheet-metal & CNC joinery features (#2821 Phase 2).
// Runtime implementations live in `@barocss/cad-sheet`; keeping pure type contracts here
// preserves full static typing on `CadPartDocument` / `CadPartFeature` / `CadPartOutput`
// without introducing a runtime or circular workspace dependency from `@barocss/cad`.
import type { XY } from '../brep/curved-arrangement.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Point } from '../types.js';

export type DogboneStyle = 'classic-dogbone' | 't-bone' | 'minimal';
export type CornerOverlapMode = 'butt' | 'partial' | 'full' | 'miter';
export type SheetPerforationPattern = 'hex' | 'round' | 'square' | 'slotted';
export type SheetUnfoldMethod = 'k_factor' | 'deduction' | 'allowance';
export type SheetBendClassification = 'bend' | 'roll';
export type SheetJogMeasure = 'outside' | 'inside' | 'faces';
export type SheetJogPosition = 'start' | 'middle' | 'end';

export interface BendTableSource {
  readonly id: string;
  readonly label: string;
  readonly url?: string;
  readonly read?: string;
  readonly note?: string;
}

export interface BendTableRow {
  readonly thickness: number;
  readonly radius: number;
  readonly angle?: number;
  readonly kFactor?: number;
  readonly allowance?: number;
  readonly deduction?: number;
  readonly source?: string;
  readonly estimate?: boolean;
}

export interface BendTable {
  readonly id: string;
  readonly material?: string;
  readonly sources?: readonly BendTableSource[];
  readonly rows: readonly BendTableRow[];
}

export interface BendTableUse {
  readonly table: string;
  readonly rows: readonly number[];
  readonly how: 'exact' | 'interpolated';
  readonly estimate: boolean;
}

export interface SheetPerforationReport {
  readonly id: string;
  readonly face: string;
  readonly pattern: SheetPerforationPattern;
  readonly holeCount: number;
  readonly holeSize: number;
  readonly slotLength?: number;
  readonly pitch: number;
  readonly pitchY?: number;
  readonly margin: number;
  readonly bendMargin: number;
  readonly angleDeg: number;
}

export interface SheetBendReport {
  readonly authoredFlange?: { readonly featureId: string };
  readonly name: string;
  readonly inner: string;
  readonly outer: string;
  readonly radius: number;
  readonly angle: number;
  /** Bend angle in degrees (alias of `angle`, 0° = flat, 90° = right angle). */
  readonly angleDeg?: number;
  /** Included angle between flanges in degrees (`180° − angleDeg`). */
  readonly includedAngleDeg?: number;
  /** DIN 6935 neutral-axis classification: `'bend'` (R/T < 5) or `'roll'` (R/T >= 5, K = 0.5). */
  readonly classification?: SheetBendClassification;
  readonly axis: { readonly origin: Point; readonly direction: Point };
  readonly allowance: number;
  readonly setback: number;
  readonly deduction: number;
  readonly kFactor: number;
  readonly table?: BendTableUse;
  readonly cornerOverlap?: CornerOverlapMode;
  readonly cornerGap?: number;
  readonly overlapRatio?: number;
}

export interface SheetCurvedBendReport {
  readonly name: string;
  readonly center: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly spanStart: readonly [number, number, number];
  readonly spanEnd: readonly [number, number, number];
  readonly baseRadius: number;
  readonly radialSign: 1 | -1;
  readonly sweepRad: number;
  readonly straightLength: number;
  readonly legFaces: readonly string[];
  readonly direction: 'up' | 'down';
}

export type SheetFormSegment =
  | { readonly kind: 'line'; readonly from: readonly [number, number, number]; readonly to: readonly [number, number, number] }
  | { readonly kind: 'arc'; readonly from: readonly [number, number, number]; readonly to: readonly [number, number, number]; readonly center: readonly [number, number, number]; readonly normal: readonly [number, number, number]; readonly radius: number; readonly ccw: boolean };

export type SheetFormKind =
  | 'bead'
  | 'louver'
  | 'dimple'
  | 'bridge-lance'
  | 'extruded-hole'
  | 'half-shear'
  | 'lance-tab'
  | 'card-guide'
  | 'gusset';

export interface SheetFormFeature {
  readonly id: string;
  readonly kind: SheetFormKind;
  readonly face: string;
  readonly endCondition: 'rounded' | 'lance' | 'flat';
  readonly width: number;
  readonly depth: number;
  readonly direction: 'up' | 'down';
  readonly closed: boolean;
  readonly centerline3D: readonly SheetFormSegment[];
  readonly footprint3D: readonly (readonly SheetFormSegment[])[];
  readonly lanceCuts3D?: readonly (readonly SheetFormSegment[])[];
  readonly faceNames: readonly string[];
  /** Pre-pierced pilot hole diameter in mm for burring / extruded-hole forms (#5312). */
  readonly pilotHoleDiameter?: number;
  /** Finished outer collar diameter in mm for burring / extruded-hole forms (#5312). */
  readonly outerDiameter?: number;
}

export interface SheetReport {
  readonly thickness: number;
  readonly bendRadius: number;
  readonly kFactor?: number;
  readonly bendTable?: BendTable;
  readonly unfoldMethod?: SheetUnfoldMethod;
  readonly bendDeduction90?: number;
  readonly bendAllowance90?: number;
  readonly din6935RollCorrection?: boolean;
  readonly din6935RollThreshold?: number;
  readonly fixedFace: string;
  readonly bends: readonly SheetBendReport[];
  readonly curvedBends?: readonly SheetCurvedBendReport[];
  readonly forms?: readonly SheetFormFeature[];
  readonly perforations?: readonly SheetPerforationReport[];
}

export interface ContourBend {
  readonly vertex: number;
  readonly center: XY;
  readonly angle: number;
  readonly inner: string;
  readonly outer: string;
}

export interface ContourSection {
  readonly segments: readonly ProfileSegmentInput[];
  readonly names: readonly string[];
  readonly bends: readonly ContourBend[];
}

export type FlatSegment =
  | { readonly kind: 'line'; readonly a: XY; readonly b: XY }
  | { readonly kind: 'arc'; readonly center: XY; readonly radius: number; readonly start: XY; readonly end: XY; readonly ccw: boolean }
  | { readonly kind: 'spline'; readonly degree: number; readonly knots: readonly number[]; readonly control: readonly XY[]; readonly weights: readonly number[] };

export interface FlatLoop {
  readonly outer: boolean;
  readonly segments: readonly FlatSegment[];
  readonly area: number;
}

export interface FlatFormFeature {
  readonly id: string;
  readonly kind: SheetFormKind;
  readonly endCondition: 'rounded' | 'lance' | 'flat';
  readonly direction: 'up' | 'down';
  readonly width: number;
  readonly depth: number;
  readonly closed: boolean;
  readonly centerline: readonly FlatSegment[];
  readonly outline: readonly (readonly FlatSegment[])[];
  readonly lanceCuts?: readonly (readonly FlatSegment[])[];
  readonly labelAt: XY;
  readonly pilotHoleDiameter?: number;
  readonly outerDiameter?: number;
}

export interface FlatBend {
  readonly name: string;
  readonly direction: 'up' | 'down';
  readonly angle: number;
  readonly angleDeg?: number;
  readonly includedAngle: number;
  readonly includedAngleDeg?: number;
  readonly classification?: SheetBendClassification;
  readonly radius: number;
  readonly kFactor: number;
  readonly allowance: number;
  readonly deduction?: number;
  readonly centre: readonly [XY, XY];
  readonly tangents: readonly [readonly [XY, XY], readonly [XY, XY]];
  readonly arc?: { readonly center: XY; readonly radius: number; readonly start: XY; readonly end: XY; readonly ccw: boolean };
  readonly faces: readonly string[];
  readonly table?: BendTableUse;
}

export interface FlatPattern {
  readonly thickness: number;
  readonly kFactor?: number;
  readonly fixedFace: string;
  readonly loops: readonly FlatLoop[];
  readonly bends: readonly FlatBend[];
  readonly forms?: readonly FlatFormFeature[];
  readonly area: number;
  readonly box: { readonly min: XY; readonly max: XY };
}

export type FlatPatternErrorCode =
  | 'NOT_A_SHEET'
  | 'NON_NORMAL_CUT'
  | 'BEND_NOT_CYLINDRICAL'
  | 'FLAT_OVERLAPS'
  | 'CUT_ACROSS_BEND'
  | 'BEND_TABLE_MISS'
  | 'INVALID_INPUT';

export interface FlatPatternOptions {
  readonly thickness: number;
  readonly kFactor?: number;
  readonly bendTable?: BendTable;
  readonly din6935RollCorrection?: boolean;
  readonly din6935RollThreshold?: number;
  readonly fixedFace?: string;
  readonly bendNames?: readonly { readonly name: string; readonly faces: readonly string[] }[];
  readonly bends?: readonly SheetBendReport[];
  readonly curvedBends?: readonly SheetCurvedBendReport[];
  readonly forms?: readonly SheetFormFeature[];
}

export type FlatPatternDxfProfile = 'default' | 'shop' | 'cut-only';

export interface FlatPatternDxfOptions {
  readonly profile?: FlatPatternDxfProfile;
  readonly includeBendLines?: boolean;
  readonly includeBendNotes?: boolean;
  readonly separateCutLayers?: boolean;
  readonly includeIncludedAngle?: boolean;
  readonly textHeight?: number;
}
