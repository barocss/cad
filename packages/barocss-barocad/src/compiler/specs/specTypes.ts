export type CommandSpecDomain =
  | 'core'
  | 'enclosure'
  | 'hardware'
  | 'sheet_frame'
  | 'surface_subd'
  | 'render_mate';

export interface CommandSpec {
  readonly name: string;
  readonly domain: CommandSpecDomain;
  readonly keys: readonly string[];
  readonly required?: readonly string[];
  readonly aliases?: Readonly<Record<string, string>>;
  /** Optional allowed literal enum values per canonical option key (case-insensitive check in `lintScript`). */
  readonly enums?: Readonly<Record<string, readonly string[]>>;
  readonly example?: string;
}

export const SOLID_COMMON_KEYS = ['at', 'rot', 'color', 'material'] as const;
export const HARDWARE_AXIS_PLACE_KEYS = ['axis', 'at', 'rot', 'color', 'material'] as const;
export const HARDWARE_PLACE_KEYS = ['axis', 'at', 'rot', 'anchor', 'color', 'material'] as const;

export function buildCommandKeySet(spec: CommandSpec): Set<string> {
  const keys = new Set<string>(spec.keys);
  if (spec.aliases) {
    for (const alias of Object.keys(spec.aliases)) {
      keys.add(alias);
    }
  }
  return keys;
}
