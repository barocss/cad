/**
 * Persistent document state for linked KiCad PCB imports (`StudioDoc.pcb`).
 */
import type { KicadBoardSide, KicadDrillSelectionOptions, KicadTitleBlock } from '@barocss/cad-interop/kicad-pcb';

export interface KicadPcbLayerState {
  readonly name: string;
  readonly kind: 'copper' | 'mask' | 'silkscreen' | 'courtyard' | 'fab' | 'edge';
  readonly zMM: number;
  readonly color: readonly [number, number, number];
  readonly opacity: number;
  readonly visible: boolean;
}

export interface KicadPcbHoleState {
  readonly id: string;
  readonly kind: 'thru_hole' | 'np_thru_hole' | 'via' | 'cutout';
  readonly shape: 'circle' | 'oval' | 'polygon';
  readonly centerMM: readonly [number, number];
  readonly diameterMM: number;
  readonly sizeMM: readonly [number, number];
  readonly angleDeg: number;
  readonly castellated: boolean;
  readonly selected: boolean;
  readonly refdes?: string;
  readonly padNumber?: string;
  readonly footprint?: string;
  readonly net?: string;
  readonly tag: string;
  /** Persistent face name on the board substrate (e.g. `n1.side[hole_MH1_1_0]` or `n1.side[cast_...]`). */
  readonly faceName?: string;
}

export interface KicadPcbComponentState {
  readonly id: string;
  readonly instanceId: string;
  readonly refdes: string;
  readonly value: string;
  readonly footprint: string;
  readonly side: KicadBoardSide;
  readonly positionMM: readonly [number, number, number];
  readonly angleDeg: number;
  readonly heightMM: number;
  readonly sourceKind: 'step' | 'embedded-step' | 'vrml' | 'embedded-vrml' | 'parametric';
  readonly modelPath?: string;
  /** Optional manufacturer part number for unified mechanical+electrical BOM merge (#4482). */
  readonly mpn?: string;
  /** Optional Do-Not-Populate flag for PCB BOM aggregation (#4482). */
  readonly dnp?: boolean;
}

export interface KicadPcbDocState {
  readonly version: 1;
  readonly fileName: string;
  readonly sourceDigest: string;
  readonly linkedSource?: string;
  readonly originOffsetMM: readonly [number, number];
  readonly thicknessMM: number;
  readonly boardBoundsMM: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly titleBlock: KicadTitleBlock;
  readonly textVariables: Readonly<Record<string, string>>;
  readonly drills: KicadDrillSelectionOptions;
  readonly holes: readonly KicadPcbHoleState[];
  readonly layers: readonly KicadPcbLayerState[];
  readonly components: readonly KicadPcbComponentState[];
  readonly boardSketchNodeIndex: number;
  readonly boardEndNodeIndex: number;
  readonly boardBodyKey: string;
  readonly xRaySubstrate?: boolean;
  readonly lastReloadedAt?: string;
}
