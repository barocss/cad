// First-class Part & Assembly Configuration Matrix and Design Table schema types (#3445).

/** Per-body material and appearance overrides applied by a configuration row. */
export interface ConfigurationAppearanceOverride {
  material?: string;
  color?: string;
  opacity?: number;
  hidden?: boolean;
  ghost?: boolean;
}

/** Per-occurrence configuration selection, suppression, pose, and appearance overrides for assemblies. */
export interface ConfigurationOccurrenceOverride {
  /** Immutable target configuration rowId to activate on the child PartInstance's document (takes precedence over `configuration`, #3872). */
  configurationRowId?: string;
  /** Target configuration ID or name to activate on the child PartInstance's document. */
  configuration?: string;
  /** Optional explicit numeric parameter overrides layered on top of the selected configuration (#3870). */
  parameterOverrides?: Record<string, number>;
  /** When true, suppresses/omits the occurrence from active assembly evaluation and BOM. */
  suppressed?: boolean;
  /** Optional display visibility override without removing the occurrence from the assembly. */
  hidden?: boolean;
  /** Optional occurrence translation override in world mm (e.g. open/closed assembly states). */
  position?: [number, number, number];
  /** Optional occurrence Euler XYZ rotation override in degrees. */
  rotation?: [number, number, number];
  /** Optional occurrence-level material override. */
  material?: string;
  /** Optional occurrence-level color override. */
  color?: string;
  /** Optional occurrence-specific BOM part number override. */
  partNumber?: string;
}

/** A single named configuration row inside a part or assembly Design Table. */
export interface ConfigurationRow {
  /** Immutable, never-reused document row identity (e.g. 'cfg_1') that survives configuration renames (#3872). */
  rowId?: string;
  /** Stable unique identifier (e.g. 'M3-10', 'LH', 'Open'). */
  id: string;
  /** Human-readable display name. */
  name: string;
  /** Optional parent configuration rowId or ID for derived/hierarchical configuration inheritance. */
  parentId?: string;
  /** Optional description for drawings, BOMs, and Studio configuration pickers. */
  description?: string;
  /** BOM part number propagated whenever this configuration is active or instanced in an assembly. */
  partNumber?: string;
  /** Parameter and dimension overrides keyed by parameter name. */
  parameters?: Record<string, number>;
  /** Optional design formula expressions for numeric parameter cells (e.g. `width * 2`, evaluated without eval, #3872). */
  parameterExpressions?: Record<string, string>;
  /** Feature suppression states keyed by stable feature ID (e.g. 'n2') or node index string. */
  suppressedFeatures?: Record<string, boolean>;
  /** Body material/appearance overrides keyed by body key (or '*' to apply to all bodies). */
  bodyLooks?: Record<string, ConfigurationAppearanceOverride>;
  /** Assembly occurrence overrides keyed by PartInstance.id. */
  occurrences?: Record<string, ConfigurationOccurrenceOverride>;
  /** Optional primary Display State ID bound to this configuration row (#3890). */
  displayStateId?: string;
  /** Optional ordered set of Display State IDs linked exclusively to this configuration row (#3890). */
  displayStateIds?: string[];
  /** Arbitrary custom ERP/BOM properties for this configuration. */
  properties?: Record<string, string | number | boolean>;
}

/** First-class `.bcad` Design Table storing the document's Configuration Matrix. */
export interface ConfigurationDesignTable {
  version: 1;
  /** Monotonic never-reused serial counter for allocating immutable `rowId` values (`cfg_<k>`, #3872). */
  nextRowId?: number;
  /** Retired `rowId` values from deleted configuration rows; never reallocated (#3872). */
  retiredRowIds?: string[];
  /** Default configuration rowId or ID used when none is explicitly selected. */
  defaultConfigurationId?: string;
  /** Currently active configuration rowId or ID in the document. */
  activeConfigurationId?: string;
  /** Ordered configuration rows. */
  rows: ConfigurationRow[];
}

/** Canonical external part/sub-assembly document registered in an assembly for multi-configuration linking (#3870). */
export interface LinkedDesignDefinition {
  /** Stable linked design identifier shared across occurrences (matches `PartInstance.part.id` / `linkedDesign.sourceId`). */
  id: string;
  /** Human-readable display name of the linked design. */
  name: string;
  /** Optional relative/workspace source path of the linked `.bcad` document. */
  sourcePath?: string;
  /** Current revision string (e.g. `'A'`, `'B'`, `'2'`). */
  rev: string;
  /** Deterministic content digest of the canonical linked `doc` (used as cache key with `configurationId`). */
  digest: string;
  /** Canonical un-configured template document from which per-occurrence configurations are derived. */
  doc: import('./types').StudioDoc;
}

/** Per-occurrence binding to a linked external design, configuration row, and optional parameter overrides (#3870). */
export interface LinkedDesignBinding {
  /** Identifier of the linked design entry in `StudioDoc.linkedDesigns` (and `PartInstance.part.id`). */
  sourceId: string;
  /** Optional source path of the external `.bcad` design. */
  sourcePath?: string;
  /** Content digest of the canonical linked source document when this occurrence was last resolved. */
  sourceDigest: string;
  /** Revision string of the linked source document when this occurrence was last resolved. */
  revision?: string;
  /** Immutable configuration rowId bound to this occurrence (takes precedence over `configurationId`). */
  configurationRowId?: string;
  /** Configuration ID bound to this occurrence (e.g. `'short'`, `'tall'`). */
  configurationId?: string;
  /** Explicit numeric parameter overrides layered on top of the selected configuration row. */
  parameterOverrides?: Record<string, number>;
}

/** Mirror plane for an assembly-level occurrence mirror (`'xy' | 'xz' | 'yz'` or explicit origin+normal, #3870). */
export type InstanceMirrorPlane =
  | 'xy'
  | 'xz'
  | 'yz'
  | {
      origin: [number, number, number];
      normal: [number, number, number];
    };

/** Assembly-level mirror feature deriving a mirrored occurrence from a seed occurrence (#3870). */
export interface InstanceMirror {
  id: string;
  /** Seed occurrence ID mirrored by this feature. */
  seed: string;
  /** Mirror plane in assembly world coordinates (mm). */
  plane: InstanceMirrorPlane;
  /** When true, also mirrors the occurrence geometry across the local plane (opposite-hand copy); default false mirrors placement rigidly. */
  handed?: boolean;
}
