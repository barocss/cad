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
