import { assertAllowedKvKeys } from './parseHelpers.js';
import { CORE_COMMAND_SPECS } from './specs/coreSpecs.js';
import { ENCLOSURE_COMMAND_SPECS } from './specs/enclosureSpecs.js';
import { HARDWARE_COMMAND_SPECS } from './specs/hardwareSpecs.js';
import { RENDER_MATE_COMMAND_SPECS } from './specs/renderMateSpecs.js';
import { SHEET_FRAME_COMMAND_SPECS } from './specs/sheetFrameSpecs.js';
import { buildCommandKeySet, type CommandSpec, type CommandSpecDomain } from './specs/specTypes.js';
import { BAROCAD_SUBCOMMAND_KEYS } from './specs/subcommandSpecs.js';
import { SURFACE_SUBD_COMMAND_SPECS } from './specs/surfaceSubdSpecs.js';

export { BAROCAD_SUBCOMMAND_KEYS, buildCommandKeySet, type CommandSpec, type CommandSpecDomain };

export const BAROCAD_COMMAND_SPECS: Readonly<Record<string, CommandSpec>> = {
  ...CORE_COMMAND_SPECS,
  ...HARDWARE_COMMAND_SPECS,
  ...ENCLOSURE_COMMAND_SPECS,
  ...SHEET_FRAME_COMMAND_SPECS,
  ...SURFACE_SUBD_COMMAND_SPECS,
  ...RENDER_MATE_COMMAND_SPECS,
};

const COMMAND_SPEC_KEY_SETS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(BAROCAD_COMMAND_SPECS).map(([name, spec]) => [name, buildCommandKeySet(spec)]),
);

const SUBCOMMAND_SPEC_KEY_SETS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(BAROCAD_SUBCOMMAND_KEYS).map(([name, keys]) => [name, new Set(keys)]),
);

export function getCommandSpec(name: string): CommandSpec | undefined {
  return Object.prototype.hasOwnProperty.call(BAROCAD_COMMAND_SPECS, name)
    ? BAROCAD_COMMAND_SPECS[name]
    : undefined;
}

export function assertCommandSpecKeys(
  kv: Readonly<Record<string, string>>,
  specName: string,
  displayName = specName,
): void {
  const allowed = COMMAND_SPEC_KEY_SETS.get(specName);
  if (!allowed) {
    throw new Error(`Unknown CommandSpec "${specName}"`);
  }
  assertAllowedKvKeys(kv, allowed, displayName);
}

export function getSubcommandKeySet(specKey: string): ReadonlySet<string> | undefined {
  return SUBCOMMAND_SPEC_KEY_SETS.get(specKey);
}

export function assertSubcommandSpecKeys(
  kv: Readonly<Record<string, string>>,
  specKey: string,
  displayName: string,
): void {
  const allowed = SUBCOMMAND_SPEC_KEY_SETS.get(specKey);
  if (!allowed) {
    throw new Error(`Unknown SubcommandSpec "${specKey}"`);
  }
  assertAllowedKvKeys(kv, allowed, displayName);
}
