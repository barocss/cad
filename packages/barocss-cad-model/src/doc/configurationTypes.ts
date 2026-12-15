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
