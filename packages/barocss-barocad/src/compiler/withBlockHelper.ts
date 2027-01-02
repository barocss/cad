/**
 * Pure, zero-dependency desugaring preprocessor for `with <targetId>:` context blocks (#6381, #6541).
 *
 * Rewrites:
 *   with b:
 *     fillet r=2 edges=vertical
 *     shell t=3 open=top
 * into:
 *   (blank line to preserve 1:1 source line numbers)
 *   fillet b r=2 edges=vertical
 *   shell b t=3 open=top
 *
 * Works at top-level as well as inside `part:` / `subassembly:` blocks.
 * Leaves flat syntax and `variant:` / `render:` / `study:` / `tour:` blocks untouched.
 */

const TARGET_ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const WITH_HEADER_RE = /^with\b/i;
const SKIP_TOP_BLOCK_RE = /^(?:variant|render|study|tour)\b.*:$/i;

/**
 * Known single-target modifier commands that accept `<targetId>` immediately after the verb.
 */
export const WITH_BLOCK_MODIFIER_COMMANDS: ReadonlySet<string> = new Set([
  // Core solid & plastic modifiers
  'fillet',
  'chamfer',
  'shell',
  'lip_groove',
  'boss',
  'rib',
  'hole',
  'snap_fit',
  'vent',
  'thread',
  'face_thread',
  'face_knurl',
  'emboss',
  'engrave',
  'scale_ticks',
  'draft',
  'transform',
  'move',
  'cut',
  // Enclosure & joinery single-target modifiers
  'cable_grommet',
  'connector_opening',
  'panel_cutout',
  'keyhole_slot',
  'captive_nut_slot',
  'living_hinge',
  'crush_rib',
  'dogbone',
  // Mechanical & seal single-target modifiers
  'keyway',
  'oring_gland',
  // Sheet metal single-target modifiers
  'sheet_convert',
  'flange',
  'hem',
  'louver',
  'corner_relief',
  'sheet_jog',
  'sheet_dimple',
  'sheet_bead',
  'sheet_gusset',
  'sheet_extruded_hole',
  'sheet_knockout',
  'sheet_lance_tab',
  'sheet_bridge_lance',
  'sheet_perforate',
  // Direct face & body shaping single-target modifiers
  'split_face',
  'paint_face',
  'split',
  'offset_face',
  'delete_face',
  // Surfacing & Sub-D single-target modifiers
  'thicken',
  'cap',
  'offset_surface',
  'trim_surface',
  'extend_surface',
  'replace_face',
  'untrim_surface',
  'unstitch_surface',
  'reverse_surface',
  'face_dome',
  'face_fillet',
  'full_round',
  'transform_face',
  'cylindrical_wrap',
  'surface_emboss',
  'subd_crease',
  'subd_extrude',
  'subd_scale',
  'subd_move',
  // Single-target feature & curve patterns
  'linear_feature_pattern',
  'circular_feature_pattern',
  'fill_feature_pattern',
  'curve_feature_pattern',
  'curve_body_pattern',
]);

interface ActiveWithBlock {
  readonly targetId: string;
  readonly lineNo: number;
  readonly indent: number;
  bodyCount: number;
}

/**
 * Strips `#` line comments while respecting single/double quoted string literals.
 */
function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Injects `targetId` right after a known modifier command verb when no explicit target is given.
 */
function rewriteWithBodyLine(rawLine: string, targetIndent: number, targetId: string): string {
  const leading = ' '.repeat(targetIndent);
  const content = rawLine.trimStart();
  const verbMatch = content.match(/^([A-Za-z_][A-Za-z0-9_]*)(\s+)([\s\S]*)$/);
  if (!verbMatch) {
    return `${leading}${content}`;
  }
  const [, verb, ws, rest] = verbMatch;
  if (!WITH_BLOCK_MODIFIER_COMMANDS.has(verb.toLowerCase())) {
    return `${leading}${content}`;
  }

  const restTrimmed = rest.trimStart();
  if (!restTrimmed) {
    return `${leading}${verb} ${targetId}`;
  }

  // If the first token is a bare identifier (not `key=value` / `key = value` and not the trailing `as` keyword),
  // an explicit targetId is already supplied — leave the modifier arguments untouched.
  const firstTokMatch = restTrimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)(\s|$)/);
  if (firstTokMatch) {
    const firstTok = firstTokMatch[1];
    const afterFirstTok = restTrimmed.slice(firstTok.length);
    if (firstTok.toLowerCase() !== 'as' && !/^\s*=/.test(afterFirstTok)) {
      return `${leading}${verb}${ws}${rest}`;
    }
  }

  return `${leading}${verb} ${targetId} ${rest}`;
}

function reportEmptyWithBlock(active: ActiveWithBlock | null, errors: string[]): void {
  if (active !== null && active.bodyCount === 0) {
    errors.push(
      `Line ${active.lineNo}: Empty with block "with ${active.targetId}:" (expected at least one modifier statement)`,
    );
  }
}

/**
 * Desugars `with <targetId>:` context blocks while preserving exact 1:1 source line numbers.
 */
export function desugarWithBlocks(source: string, errors: string[]): string {
  const rawLines = source.split(/\r?\n/);
  const out: string[] = new Array(rawLines.length);

  let active: ActiveWithBlock | null = null;
  let skipRejectedIndent: number | null = null;
  let skipTopBlock = false;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const lineNo = i + 1;
    const uncommented = stripInlineComment(rawLine);
    const trimmed = uncommented.trim();

    if (!trimmed) {
      out[i] = rawLine;
      continue;
    }

    const indent = uncommented.length - uncommented.trimStart().length;

    // Leave top-level `variant:`, `render:`, `study:`, `tour:` blocks untouched so their
    // dedicated validators report exact contextual errors.
    if (skipTopBlock) {
      if (indent > 0) {
        out[i] = rawLine;
        continue;
      }
      skipTopBlock = false;
    }

    // Swallow the indented body of a rejected `with` header (invalid header or nested `with`)
    // without shifting line numbers or emitting cascading errors.
    if (skipRejectedIndent !== null) {
      if (indent > skipRejectedIndent) {
        out[i] = '';
        continue;
      }
      skipRejectedIndent = null;
    }

    if (active !== null) {
      if (indent > active.indent) {
        if (WITH_HEADER_RE.test(trimmed)) {
          errors.push(
            `Line ${lineNo}: Nested "with" blocks are not supported (inside "with ${active.targetId}:")`,
          );
          active.bodyCount += 1;
          out[i] = '';
          skipRejectedIndent = indent;
          continue;
        }
        active.bodyCount += 1;
        out[i] = rewriteWithBodyLine(rawLine, active.indent, active.targetId);
        continue;
      }
      reportEmptyWithBlock(active, errors);
      active = null;
    }

    if (indent === 0 && SKIP_TOP_BLOCK_RE.test(trimmed)) {
      skipTopBlock = true;
      out[i] = rawLine;
      continue;
    }

    if (WITH_HEADER_RE.test(trimmed)) {
      const headerMatch = trimmed.match(/^with\s+([^\s:]+)\s*:$/i);
      if (!headerMatch) {
        errors.push(
          `Line ${lineNo}: Invalid with header "${trimmed}" (expected with <targetId>:)`,
        );
        out[i] = '';
        skipRejectedIndent = indent;
        continue;
      }
      const targetId = headerMatch[1];
      if (!TARGET_ID_RE.test(targetId)) {
        errors.push(
          `Line ${lineNo}: Invalid target identifier "${targetId}" in with block (must match [A-Za-z_][A-Za-z0-9_]*)`,
        );
        out[i] = '';
        skipRejectedIndent = indent;
        continue;
      }
      active = {
        targetId,
        lineNo,
        indent,
        bodyCount: 0,
      };
      out[i] = '';
      continue;
    }

    out[i] = rawLine;
  }

  reportEmptyWithBlock(active, errors);
  return out.join('\n');
}
