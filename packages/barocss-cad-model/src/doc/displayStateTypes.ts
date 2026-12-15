// Pure document-level Display States, Isolation Stack, Assembly Positions, and Exploded View schema types (#3890).
// Layer 0: zero upward dependencies.

/** Per-body or per-occurrence visibility and appearance overrides stored inside a named Display State. */
export interface DisplayStateEntry {
  /** Visibility override (`true` = hidden, `false` = explicitly shown). */
  hidden?: boolean;
  /** Optional appearance hex color override (`#RRGGBB`). */
  color?: string;
  /** Optional appearance opacity override (`0 < opacity <= 1`). */
  opacity?: number;
  /** Optional ghost/wireframe transparency override. */
  ghost?: boolean;
}

/**
 * Named Display State capturing visibility and appearance overrides keyed by stable
 * `bodyId` (`bodies`) and/or `occurrenceId` (`occurrences`).
 * Survives body/occurrence renames; newly added bodies default to visible; deleted IDs are safely ignored with diagnostics.
 */
export interface DisplayState {
  readonly id: string;
  name: string;
  description?: string;
  /** Visibility & appearance overrides keyed by stable body key (`b0`, `b1`, etc.). */
  bodies?: Record<string, DisplayStateEntry>;
  /** Visibility & appearance overrides keyed by stable occurrence ID (`p1`, `sub1/p2`, etc.). */
  occurrences?: Record<string, DisplayStateEntry>;
}

/** One temporary Isolation layer pushed onto the Isolation Stack (#3890). */
export interface DisplayStateIsolationLayer {
  readonly id: string;
  readonly label?: string;
  /** Stable body IDs kept visible by this isolation layer. */
  readonly isolatedBodyIds?: readonly string[];
  /** Stable occurrence IDs kept visible by this isolation layer. */
  readonly isolatedOccurrenceIds?: readonly string[];
  /** Bodies manually hidden strictly inside this isolation layer (discarded when popped). */
  readonly manuallyHiddenBodyIds?: readonly string[];
  /** Occurrences manually hidden strictly inside this isolation layer (discarded when popped). */
  readonly manuallyHiddenOccurrenceIds?: readonly string[];
}

/** Stack of nested temporary Isolation layers layered above an underlying Display State (#3890). */
export interface DisplayStateIsolationStack {
  readonly baseDisplayStateId?: string;
  readonly layers: readonly DisplayStateIsolationLayer[];
}

/** Per-occurrence pose or joint override inside a named Assembly Position (#3890). */
export interface AssemblyPositionOccurrenceOverride {
  /** World translation [x, y, z] in mm. */
  position?: [number, number, number];
  /** World Euler XYZ rotation [rx, ry, rz] in degrees. */
  rotation?: [number, number, number];
  /** Joint value overrides keyed by joint/mate ID. */
  joints?: Record<string, number>;
}

/** Named assembly position / mechanism pose (e.g., Hinge 0°, Hinge 90°, Gripper Open/Closed) (#3890). */
export interface AssemblyPositionState {
  readonly id: string;
  name: string;
  description?: string;
  /** Optional mate angle/offset overrides keyed by mate ID. */
  mateValues?: Record<string, number>;
  /** Per-occurrence placement / joint overrides keyed by stable occurrence ID. */
  occurrences?: Record<string, AssemblyPositionOccurrenceOverride>;
}

/** Named exploded view specification persisted on the document (#3890). */
export interface ExplodedViewSpec {
  readonly id: string;
  name: string;
  description?: string;
  /** Radial explosion multiplier (>= 0, default 0.5). */
  explodeFactor?: number;
  /** Optional explicit per-occurrence translation offsets [dx, dy, dz] in mm keyed by occurrence ID. */
  occurrenceOffsets?: Record<string, [number, number, number]>;
  /** Optional explicit explosion center [x, y, z] in mm. */
  center?: [number, number, number];
  /** Default explode trail line visibility for this exploded view. */
  showTrails?: boolean;
}
