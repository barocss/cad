import { matMul3 as mulMat3, buildStrutXAxis, cross3 } from '../sharedHelpers.js';
import { suggestClosestIdentifier } from './diagnostics.js';
import type { DocPlane } from '@barocss/cad-model/doc';
import {
  evaluateBarocadExprDetailed,
  evaluateBarocadValue,
  formatDimLabel,
  type ExprDim,
} from '../expr.js';
import type { BarocadFaceDirection } from '../types.js';
import {
  SHELL_OPEN_DIRS,
  type Mat3,
  type PlaceStatement,
  type PlacementEntry,
  type RepeatBlock,
} from './types.js';

export type NestedPlacementEntry = ({ readonly kind: 'place' } & PlaceStatement) | NestedRepeatBlock;

export interface NestedRepeatBlock extends RepeatBlock {
  readonly children?: NestedPlacementEntry[];
}

const STRICT_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DASH_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const STRICT_IDENT_KEYWORDS = new Set([
  'box', 'cylinder', 'sphere', 'cone', 'torus',
  'pipe', 'flex_pipe', 'dome', 'arc_collar', 'bellows', 'scale_ticks', 'strut', 'gear', 'rack', 'helix',
  'bearing', 'shaft', 'bevel_gear', 'worm', 'worm_wheel', 'bolt', 'nut', 'cam',
  'hex_fitting', 'elbow_fitting', 'rubber_foot', 'toggle_switch', 'control_knob',
  'tube', 'annulus', 'clamp_ring', 'panel_socket',
  'sprocket', 'pulley', 'belt', 'coupling', 'keyway', 'spring',
  'clevis_fork', 'rod_end', 'bellcrank', 'turnbuckle', 'oring_gland',
  'internal_gear', 'pipe_flange', 'lobed_knob', 'ratchet_wheel', 'geneva_wheel', 'handwheel',
  'eye_bolt', 'shaft_collar', 't_slot_nut', 'pillow_block', 'wing_nut', 'retaining_ring', 'pin', 'oring',
  'frame_base_plate', 'frame_corner_bracket', 'weld_bead',
  'split', 'split_face', 'paint_face', 'offset_face', 'delete_face',
  'ruled_surface', 'extend_surface', 'replace_face', 'untrim_surface', 'unstitch_surface',
  'reverse_surface', 'boundary_fill', 'face_dome', 'face_fillet', 'full_round',
  'transform_face', 'thin_extrude', 'rail_revolve', 'cylindrical_wrap',
  'linear_feature_pattern', 'circular_feature_pattern', 'fill_feature_pattern', 'curve_feature_pattern', 'curve_body_pattern',
  'offset_plane', 'plane_along_path', 'plane_at_angle', 'three_point_plane', 'tangent_plane',
  'face_knurl', 'face_thread', 'surface_emboss',
  'subd_box', 'subd_cylinder', 'subd_sphere', 'subd_torus', 'subd_tube',
  'subd_cage', 'subd_extrude', 'subd_crease', 'subd_scale', 'subd_move',
  'sketch', 'extrude', 'revolve', 'loft', 'sweep',
  'param', 'let', 'fn',
  'fillet', 'chamfer', 'shell', 'hole', 'draft', 'thread',
  'rib', 'boss', 'snap_fit', 'lip_groove', 'vent', 'hollow_fill',
  'cable_grommet', 'connector_opening', 'connector_body', 'panel_cutout', 'keyhole_slot',
  'captive_nut_slot', 'living_hinge', 'crush_rib', 'tslot', 'dogbone', 'finger_joint', 'tab_and_slot',
  'sheet', 'sheet_convert', 'flange', 'hem', 'louver', 'corner_relief',
  'sheet_jog', 'sheet_dimple', 'sheet_bead', 'sheet_gusset', 'sheet_extruded_hole',
  'sheet_knockout', 'sheet_lance_tab', 'sheet_bridge_lance', 'sheet_perforate',
  'sheet_lofted_flange', 'sheet_path_flange', 'frame_clamp', 'frame_lug', 'frame_splice',
  'emboss', 'engrave', 'mirror', 'pattern', 'transform', 'move',
  'union', 'subtract', 'intersect',
  'part', 'subassembly', 'place', 'anchor',
]);

const DASH_IDENT_KEYWORDS = new Set(['material', 'study', 'mate']);

/**
 * Checks whether `text` starts with a known BaroCAD keyword followed by an invalid/non-ASCII identifier,
 * returning a targeted diagnostic message instead of falling through to `Unrecognized statement`.
 */
export function diagnoseStatementIdentifierError(text: string): string | null {
  const m = text.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$/);
  if (!m) return null;
  const kw = m[1].toLowerCase();
  const rest = (m[2] ?? '').trim();
  const isStrict = STRICT_IDENT_KEYWORDS.has(kw);
  const isDash = DASH_IDENT_KEYWORDS.has(kw);
  if (!isStrict && !isDash) return null;
  if (!rest) {
    return `Missing identifier in ${kw} statement`;
  }
  const firstTok = rest.split(/[\s:=(]+/)[0];
  const re = isDash ? DASH_IDENT_RE : STRICT_IDENT_RE;
  const expectedDesc = isDash ? '[A-Za-z_][A-Za-z0-9_-]*' : '[A-Za-z_][A-Za-z0-9_]*';
  if (!firstTok || !re.test(firstTok)) {
    return `Invalid identifier "${firstTok || rest}" in ${kw} (expected ${expectedDesc})`;
  }
  if (kw === 'extrude' || kw === 'revolve') {
    const fromM = rest.match(/^[A-Za-z_][A-Za-z0-9_]*\s+from\s+([^\s]+)/i);
    if (fromM && !STRICT_IDENT_RE.test(fromM[1])) {
      return `Invalid identifier "${fromM[1]}" in ${kw} (expected [A-Za-z_][A-Za-z0-9_]*)`;
    }
  } else if (kw === 'mirror' || kw === 'pattern') {
    const mpM = rest.match(/^[A-Za-z_][A-Za-z0-9_]*\s+(?:from\s+)?([^\s]+)/i);
    if (mpM) {
      const cand = mpM[1];
      const lower = cand.toLowerCase();
      const isModeKeyword =
        kw === 'mirror'
          ? lower === 'across' || lower.startsWith('plane=')
          : lower === 'linear' || lower === 'circular';
      if (!isModeKeyword && !STRICT_IDENT_RE.test(cand)) {
        return `Invalid identifier "${cand}" in ${kw} (expected [A-Za-z_][A-Za-z0-9_]*)`;
      }
    }
  } else if (kw === 'place') {
    const asM = rest.match(/^[A-Za-z_][A-Za-z0-9_]*\s+as\s+([^\s]+)/i);
    if (asM && !STRICT_IDENT_RE.test(asM[1])) {
      return `Invalid identifier "${asM[1]}" in place (expected [A-Za-z_][A-Za-z0-9_]*)`;
    }
  } else if (kw === 'union' || kw === 'subtract' || kw === 'intersect') {
    const toks = rest.split(/\s+/);
    if (toks[1] && !STRICT_IDENT_RE.test(toks[1])) {
      return `Invalid identifier "${toks[1]}" in ${kw} (expected [A-Za-z_][A-Za-z0-9_]*)`;
    }
    if (toks[2]?.toLowerCase() === 'as' && toks[3] && !STRICT_IDENT_RE.test(toks[3])) {
      return `Invalid identifier "${toks[3]}" in ${kw} (expected [A-Za-z_][A-Za-z0-9_]*)`;
    }
  }
  return null;
}

/** Extracts the first fenced `barocad` / `cad` / `partdown` block from LLM markdown. */
export function extractBarocadBlock(markdown: string): string | null {
  const match = markdown.match(/```(?:barocad|cad|partdown)\s*\r?\n([\s\S]*?)```/i);
  if (!match) return null;
  const code = match[1].trim();
  return code.length > 0 ? code : null;
}

/** Removes the fenced `barocad` block from markdown to keep the chat bubble clean. */
export function stripBarocadBlock(markdown: string): string {
  return markdown.replace(/```(?:barocad|cad|partdown)\s*\r?\n[\s\S]*?```/gi, '').trim();
}

/** Replaces a single `param <name> = <expr>` value in BaroCAD source for instant live edits. */
export function updateBarocadParam(source: string, name: string, newValue: number): string {
  if (!Number.isFinite(newValue)) return source;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `^(\\s*param\\s+${escaped}\\s*=\\s*)([^\\r\\n]*?)(\\s*(?:\\[[^\\]]*\\.\\.[^\\]]*\\]|(?:type|unit|label)\\s*=|#|\\/\\/)[^\\r\\n]*)?$`,
    'm',
  );
  const formatted = Number.isInteger(newValue) ? String(newValue) : String(Math.round(newValue * 1000) / 1000);
  return source.replace(re, (_m, prefix: string, _oldVal: string, rest?: string) => `${prefix}${formatted}${rest ? ` ${rest.trimStart()}` : ''}`);
}

/** Builds a clean `.barocad` download filename preserving Unicode/Korean characters while stripping unsafe path chars. */
export function buildBarocadDownloadFilename(fileName: string): string {
  const base = fileName
    .normalize('NFC')
    .trim()
    .replace(/\.(barocad|bcad|step|stp|stl|3mf|obj)$/i, '')
    .replace(/[<>:"/\\|?*\p{Cc}\s]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return `${base || 'model'}.barocad`;
}

/** Formats a kernel `FriendlyError` or generic error into a concise diagnostic string. */
export function formatKernelEvalError(rawErr: unknown): string {
  if (typeof rawErr === 'string' && rawErr.trim()) return rawErr.trim();
  if (rawErr && typeof rawErr === 'object') {
    const obj = rawErr as {
      detail?: unknown;
      message?: unknown;
      title?: unknown;
      feature?: unknown;
      code?: unknown;
    };
    const detail = typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim() : undefined;
    const message = typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : undefined;
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
    const feature = typeof obj.feature === 'string' && obj.feature.trim() ? `[${obj.feature.trim()}] ` : '';
    const primary = detail ?? message ?? title;
    if (primary) return `${feature}${primary}`;
  }
  return 'Script evaluated to 0 solid bodies';
}

export function stripCommentWithQuoteCheck(line: string): { text: string; unterminatedCol?: number } {
  let quote: '"' | "'" | null = null;
  let quoteStartCol = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (ch === '\\') {
        if (i + 1 >= line.length) {
          return { text: line, unterminatedCol: quoteStartCol };
        }
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      quoteStartCol = i + 1;
    } else if (ch === '#') {
      return { text: line.slice(0, i) };
    } else if (ch === '/' && line[i + 1] === '/') {
      return { text: line.slice(0, i) };
    }
  }
  if (quote !== null) {
    return { text: line, unterminatedCol: quoteStartCol };
  }
  return { text: line };
}

export function stripComment(line: string): string {
  return stripCommentWithQuoteCheck(line).text;
}

export function parseKvArgs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i++;
    if (i >= len) break;
    const keyStart = i;
    while (i < len && /[A-Za-z0-9_]/.test(raw[i])) i++;
    const key = raw.slice(keyStart, i);
    while (i < len && /\s/.test(raw[i])) i++;
    if (!key || !STRICT_IDENT_RE.test(key) || raw[i] !== '=' || raw[i + 1] === '=') {
      const badTok = raw.slice(keyStart).split(/\s+/)[0];
      throw new Error(`Unexpected token "${badTok}" (expected key=value)`);
    }
    i++; // consume '='
    while (i < len && /\s/.test(raw[i])) i++;
    if (i >= len) {
      throw new Error(`Missing value for "${key}="`);
    }
    const valStart = i;
    if (raw[i] === '"' || raw[i] === "'") {
      const quoteCh = raw[i];
      i++;
      let closed = false;
      while (i < len) {
        if (raw[i] === '\\') {
          if (i + 1 >= len) {
            throw new Error(`Col ${valStart + 1}: Syntax error: unterminated string literal in ${key}=`);
          }
          i += 2;
          continue;
        }
        if (raw[i] === quoteCh) {
          closed = true;
          i++;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new Error(`Col ${valStart + 1}: Syntax error: unterminated string literal in ${key}=${raw.slice(valStart)}`);
      }
      if (i < len && !/\s/.test(raw[i])) {
        throw new Error(
          `Unexpected extra "${raw[i]}" after string literal in ${key}=${raw.slice(valStart).split(/\s+/)[0]}`,
        );
      }
    } else {
      let paren = 0;
      let bracket = 0;
      let brace = 0;
      let sawBracket = false;
      let inQuote: '"' | "'" | null = null;
      while (i < len) {
        const ch = raw[i];
        if (inQuote !== null) {
          if (ch === '\\') {
            if (i + 1 >= len) {
              throw new Error(`Col ${valStart + 1}: Syntax error: unterminated string literal in ${key}=`);
            }
            i += 2;
            continue;
          }
          if (ch === inQuote) inQuote = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") {
          if (paren === 0 && bracket === 0 && brace === 0) {
            throw new Error(`Unexpected quote "${ch}" in ${key}=${raw.slice(valStart).split(/\s+/)[0]}`);
          }
          inQuote = ch;
          i++;
          continue;
        }
        if (ch === '(') paren++;
        else if (ch === ')') { if (paren === 0) throw new Error(`Unexpected extra ")" in ${key}=${raw.slice(valStart).split(/\s+/)[0]}`); paren--; }
        else if (ch === '[') { sawBracket = true; bracket++; }
        else if (ch === ']') { if (bracket === 0) throw new Error(`Unexpected extra "]" in ${key}=${raw.slice(valStart, i + 1)}`); bracket--; }
        else if (ch === '{') brace++;
        else if (ch === '}') { if (brace === 0) throw new Error(`Unexpected extra "}" in ${key}=${raw.slice(valStart, i + 1)}`); brace--; }
        else if (ch === ',' && paren === 0 && bracket === 0 && brace === 0 && sawBracket) {
          throw new Error(`Unexpected "," in ${key}=${raw.slice(valStart).split(/\s+/)[0]}`);
        } else if (paren === 0 && bracket === 0 && brace === 0 && /\s/.test(ch)) {
          if (/^[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/.test(raw.slice(i).trimStart())) break;
        }
        i++;
      }
      if (inQuote !== null) throw new Error(`Col ${valStart + 1}: Syntax error: unterminated string literal in ${key}=${raw.slice(valStart)}`);
      if (bracket !== 0) throw new Error(`Unterminated "[" in ${key}=${raw.slice(valStart)}`);
      if (brace !== 0) throw new Error(`Unterminated "{" in ${key}=${raw.slice(valStart)}`);
      if (paren !== 0) {
        throw new Error(`Unterminated "(" in ${key}=${raw.slice(valStart)}`);
      }
    }
    out[key] = raw.slice(valStart, i).trim();
  }
  return out;
}

export function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '[' || ch === '(') {
      depth++;
    } else if (ch === ']' || ch === ')') {
      depth--;
      if (depth < 0) {
        throw new Error(`Unbalanced brackets in "[${inner}]"`);
      }
    } else if (ch === ',' && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) {
    throw new Error(`Unbalanced brackets in "[${inner}]"`);
  }
  const tail = inner.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function isSingleTopLevelBracketLiteral(trimmed: string): boolean {
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return false;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) return false;
    }
  }
  return depth === 0;
}

export type ExpectedSlotDim = 'length' | 'angle' | 'scalar';

export function assertSlotDimCompatible(
  actualDim: ExprDim,
  expected: ExpectedSlotDim,
  label?: string,
): void {
  if (actualDim === 'scalar') return;
  if (expected === 'length' && actualDim === 'length') return;
  if (expected === 'angle' && actualDim === 'angle') return;
  const expectedDesc = expected === 'scalar' ? 'dimensionless scalar' : expected;
  throw new Error(
    `Dimension mismatch${label ? ` in ${label}` : ''}: expected ${expectedDesc}, got ${formatDimLabel(actualDim)}`,
  );
}

export function evalSlotExpr(
  raw: string,
  env: Readonly<Record<string, number>>,
  expected: ExpectedSlotDim,
  label?: string,
): number {
  const res = evaluateBarocadExprDetailed(raw, env);
  assertSlotDimCompatible(res.dim, expected, label);
  return res.value;
}

export function evalLengthExpr(
  raw: string,
  env: Readonly<Record<string, number>>,
  label?: string,
): number {
  return evalSlotExpr(raw, env, 'length', label);
}

export function evalAngleExpr(
  raw: string,
  env: Readonly<Record<string, number>>,
  label?: string,
): number {
  return evalSlotExpr(raw, env, 'angle', label);
}

export function evalScalarExpr(
  raw: string,
  env: Readonly<Record<string, number>>,
  label?: string,
): number {
  return evalSlotExpr(raw, env, 'scalar', label);
}

export function parseVec3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number, number],
  expectedDim: ExpectedSlotDim = 'length',
  label?: string,
): [number, number, number] {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (isSingleTopLevelBracketLiteral(trimmed)) {
    const parts = splitTopLevelCommas(trimmed.slice(1, -1));
    if (parts.length !== 3) throw new Error(`Expected 3 components in "${raw}"`);
    return [
      evalSlotExpr(parts[0], env, expectedDim, label),
      evalSlotExpr(parts[1], env, expectedDim, label),
      evalSlotExpr(parts[2], env, expectedDim, label),
    ];
  }
  const val = evaluateBarocadValue(trimmed, env);
  if (val.kind === 'scalar' && val.isSentinel) {
    return [1, 1, 1];
  }
  if (val.kind !== 'list' || val.items.length !== 3 || val.items.some((it) => it.kind !== 'scalar' || !Number.isFinite(it.val))) {
    throw new Error(`Expected [x,y,z] (3 finite components), got "${raw}"`);
  }
  const [c0, c1, c2] = val.items as readonly { val: number; dim: ExprDim; isSentinel?: boolean }[];
  if (!c0.isSentinel) assertSlotDimCompatible(c0.dim, expectedDim, label);
  if (!c1.isSentinel) assertSlotDimCompatible(c1.dim, expectedDim, label);
  if (!c2.isSentinel) assertSlotDimCompatible(c2.dim, expectedDim, label);
  return [c0.val, c1.val, c2.val];
}

export function parseAngleVec3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number, number],
  label = 'rot',
): [number, number, number] {
  return parseVec3(raw, env, fallback, 'angle', label);
}

export function parseScalarVec3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number, number],
  label?: string,
): [number, number, number] {
  return parseVec3(raw, env, fallback, 'scalar', label);
}

export function parseVec2(
  raw: string,
  env: Readonly<Record<string, number>>,
  expectedDim: ExpectedSlotDim = 'length',
  label?: string,
): [number, number] {
  const trimmed = raw.trim();
  if (isSingleTopLevelBracketLiteral(trimmed)) {
    const parts = splitTopLevelCommas(trimmed.slice(1, -1));
    if (parts.length !== 2) throw new Error(`Expected 2 components in "${raw}"`);
    return [
      evalSlotExpr(parts[0], env, expectedDim, label),
      evalSlotExpr(parts[1], env, expectedDim, label),
    ];
  }
  const val = evaluateBarocadValue(trimmed, env);
  if (val.kind === 'scalar' && val.isSentinel) {
    return [1, 1];
  }
  if (val.kind !== 'list' || val.items.length !== 2 || val.items.some((it) => it.kind !== 'scalar' || !Number.isFinite(it.val))) {
    throw new Error(`Expected [a,b] (2 finite components), got "${raw}"`);
  }
  const [c0, c1] = val.items as readonly { val: number; dim: ExprDim; isSentinel?: boolean }[];
  if (!c0.isSentinel) assertSlotDimCompatible(c0.dim, expectedDim, label);
  if (!c1.isSentinel) assertSlotDimCompatible(c1.dim, expectedDim, label);
  return [c0.val, c1.val];
}

export function parseAngleVec2(
  raw: string,
  env: Readonly<Record<string, number>>,
  label?: string,
): [number, number] {
  return parseVec2(raw, env, 'angle', label);
}

export function extractLeadingArrayAndRest(raw: string, label: string): { arrRaw: string; restRaw: string } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) throw new Error(`Expected ${label} [[x,y], ...], got "${raw}"`);
  let depth = 0;
  let endIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx < 0) throw new Error(`Unterminated ${label} array in "${raw}"`);
  if (endIdx + 1 < trimmed.length && !/\s/.test(trimmed[endIdx + 1])) {
    throw new Error(`Unexpected extra "${trimmed[endIdx + 1]}" after ${label} array in "${raw}"`);
  }
  return {
    arrRaw: trimmed.slice(0, endIdx + 1),
    restRaw: trimmed.slice(endIdx + 1).trim(),
  };
}

export function assertAllowedKvKeys(
  kv: Readonly<Record<string, string>>,
  allowed: ReadonlySet<string>,
  construct: string,
): void {
  for (const key of Object.keys(kv)) {
    if (!allowed.has(key)) {
      const allowedList = [...allowed].sort();
      const suggested = suggestClosestIdentifier(key, allowedList);
      const hint = suggested ? `; did you mean "${suggested}"?` : '';
      throw new Error(`Unknown option "${key}" on ${construct} (allowed: ${allowedList.join(', ')})${hint}`);
    }
  }
}

export function parseStrictBool(raw: string | undefined, optName: string, defaultVal: boolean): boolean {
  if (raw === undefined) return defaultVal;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned === 'true') return true;
  if (cleaned === 'false') return false;
  throw new Error(`Invalid boolean ${optName}="${raw}" (expected true | false)`);
}

function canonicalizeSignedHalfPeriod(raw: number, period: number, tol = 1e-5): number {
  const half = period / 2;
  const effTol = Math.max(tol, tol * half);
  let d = ((raw % period) + period) % period;
  if (d > half) d -= period;
  if (Math.abs(Math.abs(d) - half) <= effTol) return half;
  if (Math.abs(d) <= tol) return 0;
  return d;
}

export function normalizeAngle180(rawDeg: number): number {
  return canonicalizeSignedHalfPeriod(rawDeg, 360, 1e-5);
}

export function normalizeHalfPitchDeg(rawDeg: number, teeth: number): number {
  return canonicalizeSignedHalfPeriod(rawDeg, 360 / teeth, 1e-5);
}

export function normalizeHalfPitchMm(rawMm: number, pitchMm: number): number {
  return canonicalizeSignedHalfPeriod(rawMm, pitchMm, 1e-5);
}

export function parseQuotedString(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"') && t.length >= 2) || (t.startsWith("'") && t.endsWith("'") && t.length >= 2)) {
    return t.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  }
  return t;
}

export function parseColor(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  const isQuoted =
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2);
  const unquoted = isQuoted ? (parseQuotedString(t) ?? '').trim() : t;
  if (!/^#[0-9a-fA-F]{3,8}$/.test(unquoted)) {
    throw new Error(`Invalid color "${unquoted}" (expected "#RGB" or "#RRGGBB")`);
  }
  return unquoted;
}

export function parseIdent(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  const isQuoted =
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2);
  const unquoted = isQuoted ? (parseQuotedString(t) ?? '').trim() : t;
  if (!DASH_IDENT_RE.test(unquoted)) {
    throw new Error(`Invalid identifier "${raw}" (expected [A-Za-z_][A-Za-z0-9_-]*)`);
  }
  return unquoted;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export { cross3 };

export function normalize3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12)) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export { buildStrutXAxis };

export function parseShellOpenTokens(
  rawOpen: string | undefined,
  warnings?: string[],
  lineNo?: number,
): string[] {
  if (rawOpen === undefined) return [];
  const trimmed = rawOpen.trim().replace(/^["']|["']$/g, '').trim();
  if (trimmed.length === 0) {
    throw new Error('shell open cannot be empty');
  }
  const hasLeft = trimmed.startsWith('[');
  const hasRight = trimmed.endsWith(']');
  if (hasLeft !== hasRight) {
    throw new Error(`Invalid shell open list "${rawOpen}" (unbalanced brackets)`);
  }
  const inner = hasLeft ? trimmed.slice(1, -1).trim() : trimmed;
  if (inner.includes('[') || inner.includes(']')) {
    throw new Error(`Invalid shell open list "${rawOpen}"`);
  }
  if (hasLeft && inner.length === 0) {
    if (warnings) {
      const msg = `${lineNo !== undefined ? `Line ${lineNo}: ` : ''}Empty shell open list [] treated as open=none (use open=none for a closed hollow shell)`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
    return [];
  }
  const tokens = inner
    .split(/[,\s]+/)
    .map((s) => s.replace(/^["']|["']$/g, '').trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 1 && tokens[0] === 'none' && !hasLeft) {
    return [];
  }
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (tok === 'none') {
      throw new Error(`Invalid shell open="${rawOpen}" ("none" cannot be bracketed or combined with face directions)`);
    }
    if (!SHELL_OPEN_DIRS[tok]) {
      throw new Error(
        `Unknown shell open face "${tok}" (expected top | bottom | front | back | left | right | none)`,
      );
    }
    if (seen.has(tok)) {
      throw new Error(`Duplicate shell open face "${tok}"`);
    }
    seen.add(tok);
  }
  if (tokens.length > 5) {
    throw new Error(`shell open accepts at most 5 distinct face directions (got ${tokens.length})`);
  }
  return tokens;
}

export function rodriguesRotate3(
  v: readonly [number, number, number],
  unitAxis: readonly [number, number, number],
  angleDeg: number,
): [number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const kCrossV = cross3(unitAxis, v);
  const kDotV = dot3(unitAxis, v);
  return [
    v[0] * c + kCrossV[0] * s + unitAxis[0] * kDotV * (1 - c),
    v[1] * c + kCrossV[1] * s + unitAxis[1] * kDotV * (1 - c),
    v[2] * c + kCrossV[2] * s + unitAxis[2] * kDotV * (1 - c),
  ];
}

export function axisAngleToMat3(unitAxis: readonly [number, number, number], angleDeg: number): Mat3 {
  const c0 = rodriguesRotate3([1, 0, 0], unitAxis, angleDeg);
  const c1 = rodriguesRotate3([0, 1, 0], unitAxis, angleDeg);
  const c2 = rodriguesRotate3([0, 0, 1], unitAxis, angleDeg);
  return [
    c0[0], c1[0], c2[0],
    c0[1], c1[1], c2[1],
    c0[2], c1[2], c2[2],
  ];
}

export function buildOrthonormalPlaneBasis(
  unitNormal: readonly [number, number, number],
): { readonly ex: [number, number, number]; readonly ey: [number, number, number] } {
  const ref: readonly [number, number, number] =
    Math.abs(unitNormal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const proj = dot3(ref, unitNormal);
  const ex = normalize3([
    ref[0] - proj * unitNormal[0],
    ref[1] - proj * unitNormal[1],
    ref[2] - proj * unitNormal[2],
  ]);
  const ey = normalize3(cross3(unitNormal, ex));
  return { ex, ey };
}

export function projectSketchPointTo3D(pt: readonly [number, number], plane: DocPlane): [number, number, number] {
  const yAxis = cross3(plane.normal, plane.xAxis);
  return [
    plane.origin[0] + pt[0] * plane.xAxis[0] + pt[1] * yAxis[0],
    plane.origin[1] + pt[0] * plane.xAxis[1] + pt[1] * yAxis[1],
    plane.origin[2] + pt[0] * plane.xAxis[2] + pt[1] * yAxis[2],
  ];
}

export function buildFacePlane(
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  face: BarocadFaceDirection,
  normalShift: number,
): DocPlane {
  const cx = (bounds.min[0] + bounds.max[0]) / 2;
  const cy = (bounds.min[1] + bounds.max[1]) / 2;
  const cz = (bounds.min[2] + bounds.max[2]) / 2;
  switch (face) {
    case 'top':
      return { origin: [cx, cy, bounds.max[2] + normalShift], normal: [0, 0, 1], xAxis: [1, 0, 0] };
    case 'bottom':
      return { origin: [cx, cy, bounds.min[2] - normalShift], normal: [0, 0, -1], xAxis: [1, 0, 0] };
    case 'front':
      return { origin: [bounds.max[0] + normalShift, cy, cz], normal: [1, 0, 0], xAxis: [0, 1, 0] };
    case 'back':
      return { origin: [bounds.min[0] - normalShift, cy, cz], normal: [-1, 0, 0], xAxis: [0, -1, 0] };
    case 'left':
      return { origin: [cx, bounds.max[1] + normalShift, cz], normal: [0, 1, 0], xAxis: [-1, 0, 0] };
    case 'right':
      return { origin: [cx, bounds.min[1] - normalShift, cz], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  }
}

export function eulerXYZToMat3(rotDeg: readonly [number, number, number]): Mat3 {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
    cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
    -sy, sx * cy, cx * cy,
  ];
}

export { mulMat3 };

export function mulMat3Vec3(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mat3ToEulerXYZ(m: Mat3): [number, number, number] {
  const sinY = Math.max(-1, Math.min(1, -m[6]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(m[7], m[8]);
    rz = Math.atan2(m[3], m[0]);
  } else {
    rz = 0;
    rx = sinY > 0 ? Math.atan2(m[1], m[4]) : Math.atan2(-m[1], m[4]);
  }
  const toDeg = 180 / Math.PI;
  const clean = (d: number): number => (Math.abs(d) < 1e-9 ? 0 : d);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

export function composeAffine(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
): { rot: [number, number, number]; at: [number, number, number] } {
  const mp = eulerXYZToMat3(parentRot);
  const mc = eulerXYZToMat3(childRot);
  const rot = mat3ToEulerXYZ(mulMat3(mp, mc));
  const rotChildAt = mulMat3Vec3(mp, childAt);
  const at: [number, number, number] = [
    parentAt[0] + rotChildAt[0],
    parentAt[1] + rotChildAt[1],
    parentAt[2] + rotChildAt[2],
  ];
  return { rot, at };
}

export function rotateEulerXYZ(
  v: readonly [number, number, number],
  rotDeg: readonly [number, number, number],
): [number, number, number] {
  let [x, y, z] = v;
  if (Math.abs(rotDeg[0]) > 1e-6) {
    const r = (rotDeg[0] * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    [y, z] = [y * c - z * s, y * s + z * c];
  }
  if (Math.abs(rotDeg[1]) > 1e-6) {
    const r = (rotDeg[1] * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    [x, z] = [x * c + z * s, -x * s + z * c];
  }
  if (Math.abs(rotDeg[2]) > 1e-6) {
    const r = (rotDeg[2] * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  return [x, y, z];
}

export function rotatePrincipalAxis(
  axis: 'x' | 'y' | 'z',
  rotDeg: readonly [number, number, number],
): 'x' | 'y' | 'z' {
  const vec: readonly [number, number, number] =
    axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
  const r = rotateEulerXYZ(vec, rotDeg);
  const ax = Math.abs(r[0]);
  const ay = Math.abs(r[1]);
  const az = Math.abs(r[2]);
  if (ax >= ay && ax >= az) return 'x';
  if (ay >= az) return 'y';
  return 'z';
}

/**
 * Canonical right-handed sketch plane basis for `xy`, `xz`, and `yz`.
 * Every basis satisfies `dot(cross(xAxis, yAxis), normal) === +1` where `yAxis = cross(normal, xAxis)`:
 * - `xy`: `normal=[0,0,1]`, `xAxis=[1,0,0]` (`yAxis=[0,1,0]`)
 * - `xz`: `normal=[0,-1,0]`, `xAxis=[1,0,0]` (`yAxis=[0,0,1]`, front view with +X right, +Z up)
 * - `yz`: `normal=[1,0,0]`, `xAxis=[0,1,0]` (`yAxis=[0,0,1]`)
 */
export function planeFor(name: 'xy' | 'xz' | 'yz', origin: [number, number, number] = [0, 0, 0]): DocPlane {
  if (name === 'xz') return { origin, normal: [0, -1, 0], xAxis: [1, 0, 0] };
  if (name === 'yz') return { origin, normal: [1, 0, 0], xAxis: [0, 1, 0] };
  return { origin, normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

/**
 * Right-handed extrusion/feature plane whose normal points strictly along the positive world axis (`+X`, `+Y`, `+Z`).
 * Note: `axis='y'` intentionally uses `normal=[0,1,0], xAxis=[1,0,0]` (`yAxis=[0,0,-1]`, still right-handed),
 * whereas `planeFor('xz')` uses `normal=[0,-1,0]` so front-view sketches keep `+Z` pointing up.
 */
export function axisPlane(axis: 'x' | 'y' | 'z', origin: [number, number, number]): DocPlane {
  if (axis === 'x') return { origin, normal: [1, 0, 0], xAxis: [0, 1, 0] };
  if (axis === 'y') return { origin, normal: [0, 1, 0], xAxis: [1, 0, 0] };
  return { origin, normal: [0, 0, 1], xAxis: [1, 0, 0] };
}

/** Right-handed revolve profile plane for rotation around world `x`, `y`, or `z`. */
export function revolvePlaneForAxis(axis: 'x' | 'y' | 'z'): DocPlane {
  if (axis === 'x') return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, -1, 0] };
  if (axis === 'y') return { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  return { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
}

export function buildSketchPlane(
  name: 'xy' | 'xz' | 'yz',
  origin: [number, number, number] = [0, 0, 0],
  rot: readonly [number, number, number] = [0, 0, 0],
  tiltDeg = 0,
): DocPlane {
  const base = planeFor(name, origin);
  let normal: [number, number, number] = [...base.normal];
  let xAxis: [number, number, number] = [...base.xAxis];
  if (Math.abs(tiltDeg) > 1e-6) {
    const rad = (tiltDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const kCrossN = cross3(xAxis, normal);
    normal = normalize3([
      normal[0] * c + kCrossN[0] * s,
      normal[1] * c + kCrossN[1] * s,
      normal[2] * c + kCrossN[2] * s,
    ]);
  }
  if (Math.abs(rot[0]) > 1e-6 || Math.abs(rot[1]) > 1e-6 || Math.abs(rot[2]) > 1e-6) {
    normal = normalize3(rotateEulerXYZ(normal, rot));
    xAxis = normalize3(rotateEulerXYZ(xAxis, rot));
    const d = dot3(xAxis, normal);
    xAxis = normalize3([xAxis[0] - d * normal[0], xAxis[1] - d * normal[1], xAxis[2] - d * normal[2]]);
  }
  return { origin, normal, xAxis };
}

export function parseRepeatHeader(text: string, lineNo: number): Omit<RepeatBlock, 'places'> {
  const ptsMatch = text.match(/^repeat\s+(?:points\s+)?(at\s*=\s*.+?):\s*$/i);
  if (ptsMatch) {
    const kv = parseKvArgs(ptsMatch[1]);
    for (const key of Object.keys(kv)) {
      if (key !== 'at') throw new Error(`Unknown option "${key}" on repeat at=...`);
    }
    return { kind: 'repeat', lineNo, countRaw: '0', mode: 'points', kv };
  }
  const m = text.match(/^repeat\s+(.+?)\s+(circular|linear)\b(.*):\s*$/i);
  if (!m) {
    throw new Error(
      `Invalid repeat syntax "${text}" (expected "repeat <count> circular ...", "repeat <count> linear step=[dx,dy,dz]:", or "repeat at=[[x,y,z], ...]:")`,
    );
  }
  const [, countRaw, modeRaw, restRaw] = m;
  const mode = modeRaw.toLowerCase() as 'circular' | 'linear';
  const kv = parseKvArgs(restRaw);
  const validKeys = mode === 'circular'
    ? new Set(['axis', 'span', 'angle', 'start', 'center'])
    : new Set(['step']);
  for (const key of Object.keys(kv)) {
    if (!validKeys.has(key)) {
      throw new Error(`Unknown option "${key}" on repeat ${mode}`);
    }
  }
  if (mode === 'linear' && kv.step === undefined) {
    throw new Error('repeat linear requires step=[dx,dy,dz]');
  }
  return { kind: 'repeat', lineNo, countRaw: countRaw.trim(), mode, kv };
}

export function collectPlacedPartNames(entries: readonly PlacementEntry[]): PlaceStatement[] {
  const out: PlaceStatement[] = [];
  for (const entry of entries) {
    if (entry.kind === 'place') {
      out.push(entry);
    } else {
      const nested = entry as NestedRepeatBlock;
      if (nested.children && nested.children.length > 0) {
        out.push(...collectPlacedPartNames(nested.children));
      } else {
        out.push(...entry.places);
      }
    }
  }
  return out;
}
