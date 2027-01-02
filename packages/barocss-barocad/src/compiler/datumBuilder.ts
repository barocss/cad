import {
  findKvDatumValueSpan,
  parseCommandHead,
  parseDirectiveHead,
  parseMirrorDatumRef,
  parsePrepositionIdTail,
} from './astDispatch.js';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  parseKvArgs,
  parseVec3,
  planeFor,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import type {
  BarocadDatumAxisSpec,
  BarocadDatumPlaneSpec,
  BarocadDatumSpec,
} from '../types.js';
import type { ScopedMateLine, SourceLine, TourBlock } from './types.js';

const DATUM_LINE_RE = /^datum\b/i;
const DATUM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const RESERVED_DATUM_NAMES: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'xy',
  'xz',
  'yz',
  'x',
  'y',
  'z',
]);

const PLANE_OFFSET_KEY: Readonly<Record<'xy' | 'xz' | 'yz', 'x' | 'y' | 'z'>> = {
  xy: 'z',
  xz: 'y',
  yz: 'x',
};

const VALID_DATUM_AXIS_KEYS: ReadonlySet<string> = new Set(['axis', 'at']);

function datumNormZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function datumFmtNum(v: number): string {
  return String(datumNormZero(v));
}

function datumStripQuotes(raw: string): string {
  return raw.replace(/^["']|["']$/g, '').trim();
}

function formatOffsetOrigin(plane: 'xy' | 'xz' | 'yz', offset: number): [number, number, number] {
  const o = datumNormZero(offset);
  if (plane === 'yz') return [o, 0, 0];
  if (plane === 'xz') return [0, o, 0];
  return [0, 0, o];
}

function isNonFiniteLiteral(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower === 'nan'
    || lower === 'infinity'
    || lower === '+infinity'
    || lower === '-infinity'
    || lower === 'inf'
    || lower === '+inf'
    || lower === '-inf'
  );
}

function parseScalarLengthStrict(raw: string, env: Record<string, number>, label: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${label} cannot be empty`);
  }
  if (isNonFiniteLiteral(trimmed)) {
    throw new Error(`${label} must be finite, got "${raw}"`);
  }
  const val = evalLengthExpr(trimmed, env, label);
  if (!Number.isFinite(val)) {
    throw new Error(`${label} must evaluate to a finite number, got ${val}`);
  }
  return datumNormZero(val);
}

/**
 * Separates top-level `datum ...` declarations from the rest of the script lines.
 * Indented `datum` declarations are rejected immediately.
 */
export function extractDatumLines(
  lines: readonly SourceLine[],
  errors: string[],
): { readonly datumLines: SourceLine[]; readonly remainingLines: SourceLine[] } {
  const datumLines: SourceLine[] = [];
  const remainingLines: SourceLine[] = [];
  for (const line of lines) {
    if (DATUM_LINE_RE.test(line.text)) {
      if (line.indent !== 0) {
        errors.push(`Line ${line.lineNo}: datum must be declared at top-level (indent 0)`);
        continue;
      }
      datumLines.push(line);
    } else {
      remainingLines.push(line);
    }
  }
  return { datumLines, remainingLines };
}

/**
 * Parses and validates top-level `datum` declarations into a prototype-safe `Map`.
 *
 * Supported forms:
 * - `datum <name> plane=xy|xz|yz [x=|y=|z=<expr>]`
 * - `datum <name> axis=x|y|z at=[x,y,z]`
 */
export function parseDatumDeclarations(
  datumLines: readonly SourceLine[],
  env: Record<string, number>,
  errors: string[],
): Map<string, BarocadDatumSpec> {
  const datums = new Map<string, BarocadDatumSpec>();
  for (const line of datumLines) {
    try {
      const stmt = parseStatement(line.text, line.lineNo, line.indent);
      if (stmt.hasBlockColon) {
        throw new Error(`Unexpected trailing ":" on datum`);
      }
      if (stmt.hasTopLevelComma) {
        throw new Error(`Unexpected "," in datum (use space-separated key=value options)`);
      }
      if (stmt.positional.length === 0) {
        throw new Error(
          `Invalid datum syntax "${line.text}" (expected datum <name> plane=xy|xz|yz [x=|y=|z=<expr>] or datum <name> axis=x|y|z at=[x,y,z])`,
        );
      }
      if (stmt.positional.length > 1) {
        throw new Error(`Unexpected token "${valueExprToRaw(stmt.positional[1])}" (expected key=value)`);
      }
      const name = valueExprToRaw(stmt.positional[0]);
      if (!DATUM_NAME_RE.test(name)) {
        throw new Error(`Invalid datum name "${name}" (must match [A-Za-z_][A-Za-z0-9_]*)`);
      }
      if (RESERVED_DATUM_NAMES.has(name.toLowerCase())) {
        throw new Error(`Datum name "${name}" is reserved and cannot shadow built-in planes, axes, or object keys`);
      }
      if (datums.has(name)) {
        throw new Error(`Duplicate datum "${name}"`);
      }

      const kv = statementKvToStrings(stmt);
      if (Object.keys(kv).length === 0) {
        throw new Error(`datum "${name}" requires either plane=xy|xz|yz or axis=x|y|z at=[x,y,z]`);
      }
      const hasPlane = kv.plane !== undefined;
      const hasAxis = kv.axis !== undefined;
      if (hasPlane && hasAxis) {
        throw new Error(`datum "${name}" cannot combine "plane" and "axis"`);
      }
      if (!hasPlane && !hasAxis) {
        throw new Error(`datum "${name}" requires either plane=xy|xz|yz or axis=x|y|z at=[x,y,z]`);
      }

      if (hasPlane) {
        const planeToken = datumStripQuotes(kv.plane).toLowerCase();
        if (planeToken !== 'xy' && planeToken !== 'xz' && planeToken !== 'yz') {
          throw new Error(`Invalid datum plane "${kv.plane}" (expected xy | xz | yz)`);
        }
        const offsetKey = PLANE_OFFSET_KEY[planeToken];
        const allowedKeys = new Set<string>(['plane', offsetKey]);
        for (const k of Object.keys(kv)) {
          if (!allowedKeys.has(k)) {
            if (k === 'x' || k === 'y' || k === 'z') {
              throw new Error(
                `datum "${name}" with plane=${planeToken} expects optional offset "${offsetKey}=", got "${k}="`,
              );
            }
            if (k === 'at') {
              throw new Error(
                `datum "${name}" with plane=${planeToken} does not accept "at=" (use "${offsetKey}=<expr>")`,
              );
            }
            throw new Error(`Unknown option "${k}" in datum "${name}"`);
          }
        }
        const offset = kv[offsetKey] !== undefined
          ? parseScalarLengthStrict(kv[offsetKey], env, `datum ${name} ${offsetKey}`)
          : 0;
        const origin = formatOffsetOrigin(planeToken, offset);
        const basis = planeFor(planeToken, origin);
        const spec: BarocadDatumPlaneSpec = {
          kind: 'plane',
          name,
          plane: planeToken,
          offset,
          origin,
          normal: basis.normal,
          xAxis: basis.xAxis,
        };
        datums.set(name, spec);
      } else {
        assertAllowedKvKeys(kv, VALID_DATUM_AXIS_KEYS, `datum "${name}"`);
        const axisToken = datumStripQuotes(kv.axis).toLowerCase();
        if (axisToken !== 'x' && axisToken !== 'y' && axisToken !== 'z') {
          throw new Error(`Invalid datum axis "${kv.axis}" (expected x | y | z)`);
        }
        if (kv.at === undefined) {
          throw new Error(`datum "${name}" with axis=${axisToken} requires at=[x,y,z]`);
        }
        const atTrim = kv.at.trim();
        if (atTrim.startsWith('[') && atTrim.endsWith(']')) {
          const parts = splitTopLevelCommas(atTrim.slice(1, -1));
          if (parts.some((p) => isNonFiniteLiteral(p))) {
            throw new Error(`datum "${name}" at= must evaluate to finite coordinates, got "${kv.at}"`);
          }
        }
        const atRaw = parseVec3(kv.at, env, [0, 0, 0], 'length', `datum ${name} at`);
        if (!atRaw.every((v) => Number.isFinite(v))) {
          throw new Error(`datum "${name}" at= must evaluate to finite coordinates, got "${kv.at}"`);
        }
        const at: [number, number, number] = [datumNormZero(atRaw[0]), datumNormZero(atRaw[1]), datumNormZero(atRaw[2])];
        const spec: BarocadDatumAxisSpec = {
          kind: 'axis',
          name,
          axis: axisToken,
          at,
        };
        datums.set(name, spec);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${line.lineNo}: ${msg}`);
    }
  }
  return datums;
}

/**
 * Converts a validated datum `Map` to a plain record (all reserved/prototype keys are already rejected).
 */
export function datumsMapToRecord(datums: ReadonlyMap<string, BarocadDatumSpec>): Record<string, BarocadDatumSpec> {
  const out: Record<string, BarocadDatumSpec> = {};
  for (const [k, v] of datums) {
    out[k] = v;
  }
  return out;
}

const DATUMS_MATERIAL_KEY = 'barocad:datums';

/**
 * Persists validated top-level `datum` declarations on `doc.render.materials['barocad:datums']`
 * so they survive JSON serialization and decompile round-trips (#6372).
 */
export function registerCompiledDatums(
  doc: { render?: { version: number; appearances: Record<string, unknown>; defaultAppearance: unknown; environment: unknown; lights: unknown[]; camera: unknown; materials?: Record<string, string>; scene: string; sceneScale: number; animation: unknown } },
  datums: ReadonlyMap<string, BarocadDatumSpec>,
): void {
  if (datums.size === 0) return;
  const render = doc.render ?? (doc.render = {
    version: 1,
    appearances: {},
    defaultAppearance: { color: '#94a3b8', metallic: 0.15, roughness: 0.45, opacity: 1 },
    environment: {
      top: '#1e293b',
      bottom: '#0f172a',
      ambient: 0.4,
      exposure: 1,
      toneMapping: 'aces',
      occlusion: true,
      ground: true,
      grid: false,
      edges: false,
    },
    lights: [],
    camera: null,
    materials: { 'barocad:syntheticRender': 'true' },
    scene: 'studio',
    sceneScale: 1,
    animation: { duration: 1, tracks: {}, turntable: false },
  });
  render.materials = {
    ...(render.materials ?? {}),
    [DATUMS_MATERIAL_KEY]: JSON.stringify(Array.from(datums.values())),
  };
}

/**
 * Re-emits persisted top-level `datum` declarations during decompilation (#6372).
 */
export function emitDecompiledDatums(
  doc: { readonly render?: { readonly materials?: Readonly<Record<string, string>> } },
  lines: string[],
): void {
  const raw = doc.render?.materials?.[DATUMS_MATERIAL_KEY];
  if (typeof raw !== 'string' || !raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return;
  const emitted: string[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<BarocadDatumSpec>;
    if (typeof rec.name !== 'string' || !DATUM_NAME_RE.test(rec.name) || RESERVED_DATUM_NAMES.has(rec.name)) continue;
    if (rec.kind === 'plane') {
      if (rec.plane !== 'xy' && rec.plane !== 'xz' && rec.plane !== 'yz') continue;
      const offset = typeof rec.offset === 'number' && Number.isFinite(rec.offset) ? datumNormZero(rec.offset) : 0;
      const offsetKey = PLANE_OFFSET_KEY[rec.plane];
      emitted.push(`datum ${rec.name} plane=${rec.plane} ${offsetKey}=${datumFmtNum(offset)}`);
    } else if (rec.kind === 'axis') {
      if (rec.axis !== 'x' && rec.axis !== 'y' && rec.axis !== 'z') continue;
      if (!Array.isArray(rec.at) || rec.at.length !== 3 || !rec.at.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        continue;
      }
      emitted.push(`datum ${rec.name} axis=${rec.axis} at=[${datumFmtNum(rec.at[0])}, ${datumFmtNum(rec.at[1])}, ${datumFmtNum(rec.at[2])}]`);
    }
  }
  if (emitted.length > 0) {
    lines.push(...emitted);
    lines.push('');
  }
}

function addOriginToSketchAt(restRaw: string, origin: readonly [number, number, number]): string {
  const hasColon = /:\s*$/.test(restRaw);
  const body = restRaw.replace(/:\s*$/, '');
  const kv = parseKvArgs(body);
  if (kv.at === undefined) {
    const atStr = `[${datumFmtNum(origin[0])}, ${datumFmtNum(origin[1])}, ${datumFmtNum(origin[2])}]`;
    const spacer = body.trim().length > 0 ? `${body.trimEnd()} ` : ' ';
    return `${spacer}at=${atStr}${hasColon ? ':' : ''}`;
  }

  const trimmedAt = kv.at.trim();
  if (!trimmedAt.startsWith('[') || !trimmedAt.endsWith(']')) {
    return restRaw;
  }
  const parts = splitTopLevelCommas(trimmedAt.slice(1, -1));
  if (parts.length !== 3) {
    return restRaw;
  }
  const combined = parts.map((p, i) => {
    const off = origin[i];
    if (off === 0) return p.trim();
    return `(${p.trim()}) + (${datumFmtNum(off)})`;
  });
  const newAt = `[${combined.join(', ')}]`;
  const rebuilt = body.replace(/\bat\s*=\s*\[[^\]]*\]/i, `at=${newAt}`);
  return `${rebuilt}${hasColon ? ':' : ''}`;
}

/**
 * Rewrites `sketch <id> on <datum>` lines to canonical right-handed `xy`/`xz`/`yz` planes
 * with the datum's offset folded into `at=[...]`.
 */
export function rewriteSketchDatumRefs(
  lines: readonly SourceLine[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
): SourceLine[] {
  if (datums.size === 0) return [...lines];
  const out: SourceLine[] = [];
  for (const line of lines) {
    const head = parseCommandHead(line.text);
    const onTail = head.verb === 'sketch' && head.id !== undefined ? parsePrepositionIdTail(head.afterId ?? '', 'on') : null;
    if (!onTail || head.id === undefined) {
      out.push(line);
      continue;
    }
    const id = head.id;
    const target = onTail.refId;
    const restRaw = onTail.rest;
    const datum = datums.get(target);
    if (!datum) {
      out.push(line);
      continue;
    }
    if (datum.kind !== 'plane') {
      errors.push(`Line ${line.lineNo}: sketch "${id}" on "${target}" requires a plane datum, got axis datum`);
      out.push(line);
      continue;
    }
    const nextRest = addOriginToSketchAt(restRaw, datum.origin);
    out.push({
      ...line,
      text: `sketch ${id} on ${datum.plane}${nextRest}`,
    });
  }
  return out;
}

/**
 * Rewrites `cutaway plane=<datum>` lines to `cutaway plane=<axis> offset=<mm>`.
 */
export function rewriteCutawayDatumRefs(
  lines: readonly SourceLine[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
): SourceLine[] {
  if (datums.size === 0) return [...lines];
  const out: SourceLine[] = [];
  for (const line of lines) {
    const span = findKvDatumValueSpan(line.text, 'plane');
    if (!span) {
      out.push(line);
      continue;
    }
    const target = datumStripQuotes(span.rawValue);
    const datum = datums.get(target);
    if (!datum) {
      out.push(line);
      continue;
    }
    if (datum.kind !== 'plane') {
      errors.push(`Line ${line.lineNo}: cutaway plane="${target}" requires a plane datum, got axis datum`);
      out.push(line);
      continue;
    }
    const rest = line.text.replace(/^cutaway\b/i, '').trim();
    const kv = parseKvArgs(rest);
    if (kv.offset !== undefined) {
      errors.push(`Line ${line.lineNo}: cutaway plane="${target}" cannot also specify offset=`);
      out.push(line);
      continue;
    }
    const normalAxis = PLANE_OFFSET_KEY[datum.plane];
    const replaced = `${line.text.slice(0, span.valStart)}${normalAxis} offset=${datumFmtNum(datum.offset)}${line.text.slice(span.valEnd)}`;
    out.push({ ...line, text: replaced });
  }
  return out;
}

function rewriteSectionDatumLines(
  lines: readonly SourceLine[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
  contextLabel: string,
): SourceLine[] {
  if (datums.size === 0) return [...lines];
  const out: SourceLine[] = [];
  for (const line of lines) {
    const dir = parseDirectiveHead(line.text);
    if (!dir || dir.key !== 'section') {
      out.push(line);
      continue;
    }
    const wsIdx = dir.rest.search(/\s/);
    const rawTarget = wsIdx < 0 ? dir.rest : dir.rest.slice(0, wsIdx);
    const tail = wsIdx < 0 ? '' : dir.rest.slice(wsIdx);
    const target = datumStripQuotes(rawTarget);
    const datum = datums.get(target);
    if (!datum) {
      out.push(line);
      continue;
    }
    if (datum.kind !== 'plane') {
      errors.push(`Line ${line.lineNo}: ${contextLabel} "${target}" requires a plane datum, got axis datum`);
      out.push(line);
      continue;
    }
    const kv = parseKvArgs(tail);
    if (kv.offset !== undefined) {
      errors.push(`Line ${line.lineNo}: ${contextLabel} "${target}" cannot also specify offset=`);
      out.push(line);
      continue;
    }
    const normalAxis = PLANE_OFFSET_KEY[datum.plane];
    out.push({
      ...line,
      text: `section ${normalAxis} offset=${datumFmtNum(datum.offset)}${tail}`,
    });
  }
  return out;
}

/**
 * Rewrites `render:` `section <datum> ...` lines to `section <axis> offset=<mm> ...`.
 */
export function rewriteRenderSectionDatumRefs(
  lines: readonly SourceLine[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
): SourceLine[] {
  return rewriteSectionDatumLines(lines, datums, errors, 'render section');
}

/**
 * Rewrites `tour` `step` `section <datum> ...` lines to `section <axis> offset=<mm> ...` (#6541).
 */
export function rewriteTourSectionDatumRefs(
  tourBlocks: readonly TourBlock[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
): TourBlock[] {
  if (datums.size === 0 || tourBlocks.length === 0) return [...tourBlocks];
  return tourBlocks.map((block) => ({
    ...block,
    bodyLines: rewriteSectionDatumLines(block.bodyLines, datums, errors, 'tour step section'),
  }));
}

/**
 * Rewrites `mirror <id> [from] <target> across|plane=<datum> ...` lines to canonical
 * `xy`/`xz`/`yz` planes with an optional `offset=<mm>` for non-zero plane datum offsets.
 * Built-in `xy`/`xz`/`yz` references are left untouched.
 */
export function rewriteMirrorDatumRefs(
  lines: readonly SourceLine[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
): SourceLine[] {
  if (datums.size === 0) return [...lines];
  const out: SourceLine[] = [];
  for (const line of lines) {
    const ref = parseMirrorDatumRef(line.text);
    if (!ref) {
      out.push(line);
      continue;
    }
    const { prefix, target, tail } = ref;
    const datum = datums.get(target);
    if (!datum) {
      out.push(line);
      continue;
    }
    if (datum.kind !== 'plane') {
      errors.push(`Line ${line.lineNo}: mirror across "${target}" requires a plane datum, got axis datum`);
      out.push(line);
      continue;
    }
    const kv = parseKvArgs(tail);
    if (kv.offset !== undefined) {
      errors.push(`Line ${line.lineNo}: mirror across "${target}" cannot also specify offset=`);
      out.push(line);
      continue;
    }
    const offsetSuffix = datum.offset !== 0 ? ` offset=${datumFmtNum(datum.offset)}` : '';
    out.push({
      ...line,
      text: `${prefix}${datum.plane}${offsetSuffix}${tail}`,
    });
  }
  return out;
}

/**
 * Rewrites `mate ... axis=<datum>` lines to `axis=<x|y|z> [at=[x,y,z]]`.
 * Explicit `at=` on the mate line is preserved.
 */
export function rewriteMateAxisDatumRefs(
  rawMateLines: readonly ScopedMateLine[],
  datums: ReadonlyMap<string, BarocadDatumSpec>,
  errors: string[],
): ScopedMateLine[] {
  if (datums.size === 0) return [...rawMateLines];
  const out: ScopedMateLine[] = [];
  for (const line of rawMateLines) {
    const span = findKvDatumValueSpan(line.text, 'axis');
    if (!span) {
      out.push(line);
      continue;
    }
    const target = datumStripQuotes(span.rawValue);
    const datum = datums.get(target);
    if (!datum) {
      out.push(line);
      continue;
    }
    if (datum.kind !== 'axis') {
      errors.push(`Line ${line.lineNo}: mate axis="${target}" requires an axis datum, got plane datum`);
      out.push(line);
      continue;
    }
    const hasExplicitAt = /\bat\s*=/i.test(line.text);
    const replaced = `${line.text.slice(0, span.valStart)}${datum.axis}${line.text.slice(span.valEnd)}`;
    const atSuffix = hasExplicitAt
      ? ''
      : ` at=[${datumFmtNum(datum.at[0])}, ${datumFmtNum(datum.at[1])}, ${datumFmtNum(datum.at[2])}]`;
    out.push({
      ...line,
      text: `${replaced}${atSuffix}`,
    });
  }
  return out;
}
