// Shared SubD cage data types (extracted from subd/cageEdit.ts to break subd/ 4-file cycle).
import type { MirrorAxis } from '@barocss/cad';

export type CageMode = 'vertex' | 'edge' | 'face';
export interface CageSelection {
  readonly vertices: readonly number[];
  readonly edges: readonly (readonly [number, number])[];
  readonly faces: readonly number[];
}
export const emptyCageSel: CageSelection = { vertices: [], edges: [], faces: [] };
export interface WeightedCageCrease {
  edge: [number, number];
  sharpness: number;
}
export interface StudioCage {
  positions: number[];
  faces: number[][];
  creases?: [number, number][];
  weightedCreases?: WeightedCageCrease[];
}
export interface CageSession {
  readonly node: number;
  readonly cage: StudioCage;
  readonly mirror?: MirrorAxis;
  readonly start: { readonly cage: StudioCage; readonly mirror?: MirrorAxis };
  readonly mode: CageMode;
  readonly sel: CageSelection;
  readonly smooth: boolean;
  readonly undo: readonly { cage: StudioCage; mirror?: MirrorAxis; sel: CageSelection }[];
  readonly redo: readonly { cage: StudioCage; mirror?: MirrorAxis; sel: CageSelection }[];
}
