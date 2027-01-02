/**
 * Sub-block / mode-specific option key allowlists centralized as SSoT
 * (mode-specific variants like `pattern linear` vs `pattern circular`, `sketch` sub-commands,
 * `render:`/`tour:`/`study:` directives, and template header options).
 */
export const BAROCAD_SUBCOMMAND_KEYS: Readonly<Record<string, readonly string[]>> = {
  'pattern:linear': ['count', 'step', 'separate', 'rot', 'at', 'color', 'material'],
  'pattern:circular': ['count', 'axis', 'angle', 'center', 'separate', 'rot', 'at', 'color', 'material'],
  'sketch:header': ['at', 'rot', 'tilt'],
  'sketch:circle': ['r', 'radius', 'd', 'cx', 'cy'],
};
