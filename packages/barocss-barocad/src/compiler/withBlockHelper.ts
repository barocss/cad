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

import { tokenize, type Token } from '../parser/lexer.js';

const TARGET_ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SKIP_TOP_BLOCK_COMMANDS: ReadonlySet<string> = new Set(['variant', 'render', 'study', 'tour']);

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
  'scale',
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
  'defeature',
  'split_line',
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
  'rectangular_feature_pattern',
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

function tryTokenizeWithLine(line: string): readonly Token[] | null {
  try {
    return tokenize(line);
  } catch {
    return null;
  }
}

/**
 * Injects `targetId` right after a known modifier command verb when no explicit target is given.
 */
function rewriteWithBodyLine(rawLine: string, targetIndent: number, targetId: string): string {
  const leading = ' '.repeat(targetIndent);
  const content = rawLine.trimStart();
  const tokens = tryTokenizeWithLine(content);
  if (!tokens || tokens.length < 2 || tokens[0].kind !== 'ident') {
    return `${leading}${content}`;
  }
  const verbTok = tokens[0];
  if (!WITH_BLOCK_MODIFIER_COMMANDS.has(verbTok.value.toLowerCase())) {
    return `${leading}${content}`;
  }

  const afterVerb = content.slice(verbTok.col - 1 + verbTok.value.length);
  if (tokens[1].kind === 'eof') {
    return `${leading}${verbTok.value} ${targetId}${afterVerb}`;
  }

  // If the first argument token is a bare identifier (not `key=value` and not `as`),
  // an explicit targetId is already supplied — leave the modifier arguments untouched.
  const argTok = tokens[1];
  const nextTok = tokens[2];
  if (argTok.kind === 'ident' && argTok.value.toLowerCase() !== 'as' && nextTok?.kind !== 'eq') {
    return `${leading}${content}`;
  }

  return `${leading}${verbTok.value} ${targetId}${afterVerb}`;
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
    const tokens = tryTokenizeWithLine(rawLine);
    if (tokens && tokens.length === 1 && tokens[0].kind === 'eof') {
      out[i] = rawLine;
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) {
      out[i] = rawLine;
      continue;
    }

    const indent = tokens && tokens.length > 1
      ? tokens[0].col - 1
      : rawLine.length - rawLine.trimStart().length;
    const firstIdent = tokens && tokens[0]?.kind === 'ident' ? tokens[0].value.toLowerCase() : undefined;
    const isWithLine = firstIdent === 'with' || (!tokens && /^with\b/i.test(trimmed));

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
        if (isWithLine) {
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

    if (
      indent === 0 &&
      tokens &&
      firstIdent &&
      SKIP_TOP_BLOCK_COMMANDS.has(firstIdent) &&
      tokens[tokens.length - 2]?.kind === 'colon'
    ) {
      skipTopBlock = true;
      out[i] = rawLine;
      continue;
    }

    if (isWithLine) {
      const hasValidColon = tokens !== null && tokens.length >= 4 && tokens[tokens.length - 2].kind === 'colon';
      if (hasValidColon && tokens.length === 4 && tokens[1].kind === 'ident' && TARGET_ID_RE.test(tokens[1].value)) {
        active = {
          targetId: tokens[1].value,
          lineNo,
          indent,
          bodyCount: 0,
        };
        out[i] = '';
        continue;
      }
      const lastTok = tokens && tokens.length >= 2 ? tokens[tokens.length - 2] : undefined;
      let lastEnd = 0;
      if (lastTok) {
        const startIdx = lastTok.col - 1;
        if (lastTok.kind === 'string') {
          const q = rawLine[startIdx];
          let j = startIdx + 1;
          while (j < rawLine.length) {
            if (rawLine[j] === '\\' && j + 1 < rawLine.length) { j += 2; continue; }
            if (rawLine[j] === q) { j++; break; }
            j++;
          }
          lastEnd = j;
        } else {
          lastEnd = startIdx + lastTok.value.length;
        }
      }
      const headerContent = tokens && lastTok
        ? rawLine.slice(tokens[0].col - 1, lastEnd).trim()
        : trimmed;
      const singleBadTarget = headerContent.match(/^with\s+([^\s:]+)\s*:$/i);
      if (singleBadTarget) {
        errors.push(
          `Line ${lineNo}: Invalid target identifier "${singleBadTarget[1]}" in with block (must match [A-Za-z_][A-Za-z0-9_]*)`,
        );
      } else {
        errors.push(
          `Line ${lineNo}: Invalid with header "${headerContent}" (expected with <targetId>:)`,
        );
      }
      out[i] = '';
      skipRejectedIndent = indent;
      continue;
    }

    out[i] = rawLine;
  }

  reportEmptyWithBlock(active, errors);
  return out.join('\n');
}
