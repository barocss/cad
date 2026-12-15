// Non-destructive per-process manufacturing intent setups (FDM sacrificial bridges, support/infill modifiers, 3D PMI callouts) (#3901).

/** Supported manufacturing process modes layered non-destructively over a single part timeline. */
export type ManufacturingSetupMode = 'fdm' | 'laser' | 'cnc' | 'weld';

/** Three-state toggle for export-only 1-layer FDM sacrificial print bridges across overhanging holes. */
export type SacrificialBridgeState = 'auto' | 'on' | 'off';

/** Per-hole persistent sacrificial bridge state override inside an FDM manufacturing setup. */
export interface SacrificialBridgeOverride {
  /** Persistent TopoKey identifying the bore cylinder face, step ceiling face, or canonical bridge key. */
  holeKey: string;
  /** `'auto'` tracks automatic overhang detection, `'on'` forces a bridge, `'off'` suppresses it persistently. */
  state: SacrificialBridgeState;
  /** Optional explicit membrane thickness in mm (defaults to setup `layerHeightMM`). */
  thicknessMM?: number;
  /** Optional radial overlap in mm into the surrounding wall for slicer welding (default `0`). */
  radialOverlapMM?: number;
  notes?: string;
}

/** Supported spatial / face manufacturing modifier overlay kinds. */
export type ManufacturingModifierKind =
  | 'support-enforcer'
  | 'support-blocker'
  | 'infill'
  | 'wall-count'
  | 'filament'
  | 'laser-engrave'
  | 'laser-kerf';

/** Supported infill patterns for slicer 3MF modifier volumes. */
export type ManufacturingInfillPattern = 'rectilinear' | 'gyroid' | 'grid' | 'honeycomb' | 'triangles' | 'cubic';

/** Spatial volume geometry for a non-destructive manufacturing modifier overlay. */
export type ManufacturingModifierVolume =
  | {
      kind: 'box';
      /** Center of the modifier box in part coordinates (mm). */
      center: [number, number, number];
      /** Full dimensions `[sx, sy, sz]` in mm (all strictly > 0). */
      size: [number, number, number];
      /** Optional XYZ Euler rotation in degrees. */
      rotation?: [number, number, number];
    }
  | {
      kind: 'cylinder';
      /** Base center of the modifier cylinder in part coordinates (mm). */
      origin: [number, number, number];
      /** Cylinder axis direction vector (non-zero). */
      axis: [number, number, number];
      /** Cylinder radius in mm (> 0). */
      radius: number;
      /** Cylinder height along `axis` in mm (> 0). */
      height: number;
    }
  | {
      kind: 'face-region';
      /** Persistent TopoKey of the target B-Rep face. */
      faceKey: string;
      /** Optional normal offset from face plane in mm (default `0`). */
      offsetMM?: number;
      /** Extrusion thickness along face normal in mm (default `1`). */
      depthMM?: number;
    };

/** Non-destructive spatial or face-anchored manufacturing modifier overlay (3MF modifier mesh / laser layer). */
export interface ManufacturingModifier {
  id: string;
  name?: string;
  kind: ManufacturingModifierKind;
  enabled?: boolean;
  volume: ManufacturingModifierVolume;
  /** Infill density percentage `0..100` (for `kind: 'infill'`). */
  infillDensityPct?: number;
  /** Optional infill pattern name (for `kind: 'infill'`). */
  infillPattern?: ManufacturingInfillPattern;
  /** Perimeter / wall loop count >= 1 (for `kind: 'wall-count'` or `'infill'`). */
  wallLoops?: number;
  /** 1-based AMS / MMU filament slot `1..16` (for `kind: 'filament'`). */
  filamentSlot?: number;
  /** Display RGB hex color `#RGB` or `#RRGGBB` (for `kind: 'filament'` / preview overlay). */
  color?: string;
  /** Material label (for `kind: 'filament'`). */
  material?: string;
  /** Laser kerf compensation in mm >= 0 (for `kind: 'laser-kerf'`). */
  kerfMM?: number;
  /** Target DXF/SVG layer name (for `kind: 'laser-engrave' | 'laser-kerf'`). */
  laserLayer?: string;
  /** Optional laser power percentage `0..100` (for `kind: 'laser-engrave'`). */
  laserPowerPct?: number;
}

/** Semantic kinds of 3D-anchored manufacturing callouts shared across 3D viewer, 2D drawings, and STEP AP242 PMI. */
export type ManufacturingCalloutKind =
  | 'surface-roughness'
  | 'kerf'
  | 'fit-tolerance'
  | 'thread-note'
  | 'draft-note'
  | 'weld-note'
  | 'process-note';

/** Kerf compensation side for laser/waterjet cut callouts. */
export type ManufacturingKerfSide = 'outside' | 'inside' | 'center';

/** Persistent TopoKey anchor binding a 3D manufacturing callout to a face, edge, or hole. */
export interface ManufacturingCalloutAnchor {
  kind: 'face' | 'edge' | 'hole';
  /** Persistent TopoKey (e.g. `'n1.top'`, `'n2.side'`, `'n1.top|n1.side[e1]'`). */
  topoKey: string;
  /** Optional body output key when a document has multiple bodies. */
  bodyKey?: string;
  /** Optional 3D leader tip offset in mm from the resolved anchor point. */
  offsetMM?: [number, number, number];
}

/** 3D-anchored manufacturing process callout (surface roughness Ra, kerf, fit tolerance, thread/draft/weld note). */
export interface ManufacturingCallout {
  id: string;
  kind: ManufacturingCalloutKind;
  anchor: ManufacturingCalloutAnchor;
  /** Optional explicit override label; when omitted, formatted canonically from semantic fields. */
  label?: string;
  /** Optional supplementary engineering note. */
  note?: string;
  /** Surface roughness Ra in micrometres (> 0, for `kind: 'surface-roughness'`). */
  raUm?: number;
  /** Optional Rz surface roughness in micrometres (> 0). */
  rzUm?: number;
  /** Whether material removal by machining is required (ISO 1302). */
  machiningRequired?: boolean;
  /** Kerf compensation width in mm (>= 0, for `kind: 'kerf'`). */
  kerfMM?: number;
  /** Kerf compensation side (`'outside' | 'inside' | 'center'`). */
  kerfSide?: ManufacturingKerfSide;
  /** ISO fit class or designation (e.g. `'H7'`, `'H7/g6'`, for `kind: 'fit-tolerance'`). */
  fitClass?: string;
  /** Optional nominal size in mm (for `kind: 'fit-tolerance'`). */
  nominalMM?: number;
  /** Upper deviation in mm (for `kind: 'fit-tolerance'`). */
  plusToleranceMM?: number;
  /** Lower deviation in mm (for `kind: 'fit-tolerance'`). */
  minusToleranceMM?: number;
  /** Thread designation note (e.g. `'M6x1.0-6H'`, for `kind: 'thread-note'`). */
  threadDesignation?: string;
  /** Draft angle in degrees (for `kind: 'draft-note'`). */
  draftAngleDeg?: number;
}

/** Non-destructive process-specific manufacturing setup layered over a single document timeline (#3901). */
export interface ManufacturingSetup {
  id: string;
  name: string;
  mode: ManufacturingSetupMode;
  /** Marks the currently active setup for inspection & export (at most one active at a time). */
  active?: boolean;
  /** FDM layer height in mm (e.g. `0.2`); governs 1-layer sacrificial bridge thickness. */
  layerHeightMM?: number;
  /** FDM nozzle diameter in mm (e.g. `0.4`). */
  nozzleDiameterMM?: number;
  /** Build / print up direction in part coordinates (defaults to `[0, 0, 1]`). */
  buildDirection?: [number, number, number];
  /** Default auto-detection policy for sacrificial print bridges (`'auto'` default for FDM, or `'off'`). */
  sacrificialBridgesDefault?: 'auto' | 'off';
  /** Per-hole persistent 3-state sacrificial bridge overrides (`auto` / `on` / `off`). */
  sacrificialBridges?: SacrificialBridgeOverride[];
  /** Laser/waterjet nominal kerf width in mm. */
  kerfMM?: number;
  /** CNC minimum cutter corner radius in mm. */
  minToolRadiusMM?: number;
  /** CNC finishing stock allowance in mm. */
  stockAllowanceMM?: number;
  /** Weld process hint for `mode: 'weld'`. */
  weldProcess?: 'mig' | 'tig' | 'stick' | 'laser-weld' | 'spot';
  /** Spatial & face-anchored modifier overlays (support enforcer/blocker, infill, wall count, filament, laser). */
  modifiers?: ManufacturingModifier[];
  /** 3D TopoKey-anchored process callouts (Ra, kerf, fit tolerance, thread/draft/weld notes). */
  callouts?: ManufacturingCallout[];
}

/** Structured diagnostic code emitted by non-destructive manufacturing setup evaluation & export. */
export type ManufacturingDiagnosticCode =
  | 'INVALID_LAYER_HEIGHT'
  | 'INVALID_BUILD_DIRECTION'
  | 'INVALID_PROCESS_PARAM'
  | 'UNRESOLVED_TOPO_KEY'
  | 'INVALID_MODIFIER_VOLUME'
  | 'INVALID_MODIFIER_SETTING'
  | 'INVALID_CALLOUT_VALUE'
  | 'BRIDGE_EXCEEDS_BORE_DEPTH'
  | 'BRIDGE_NON_FDM_MODE'
  | 'NO_ACTIVE_SETUP';

/** Non-throwing structured diagnostic produced when evaluating or exporting manufacturing setups. */
export interface ManufacturingDiagnostic {
  readonly severity: 'info' | 'warning' | 'error';
  readonly code: ManufacturingDiagnosticCode;
  readonly setupId?: string;
  readonly targetId?: string;
  readonly topoKey?: string;
  readonly message: string;
}
