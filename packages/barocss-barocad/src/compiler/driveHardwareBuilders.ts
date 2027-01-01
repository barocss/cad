import { parseBracketIntInRange as parseIntInRange, applyAxisAndTransforms, parseAxisOpt, assertUniqueBodyId } from './builderSharedHelpers.js';
import { vec3Near as vecNear, type BarocadDriveRow } from '../sharedHelpers.js';
import type { ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceBody, SliceEvaluatorContext } from './types.js';

export type { BarocadDriveRow };

const VALID_SPROCKET_KEYS: ReadonlySet<string> = new Set([
  'row', 'teeth', 'n', 'tip', 'w', 'width', 'seat', 'bore',
  'pitch', 'roller', 'inner_w', 'plate_h', 'source',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_PULLEY_KEYS: ReadonlySet<string> = new Set([
  'row', 'type', 'pitch', 'offset', 'groove', 'teeth', 'n',
  'angle', 'datum_w', 'above', 'below', 'spacing', 'edge', 'grooves',
  'belt_w', 'thickness', 'd', 'diameter', 'w', 'width', 'crown', 'bore', 'source',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_BELT_KEYS: ReadonlySet<string> = new Set([
  'wheels', 'rounding', 'at', 'rot', 'color', 'material',
]);
const VALID_COUPLING_KEYS: ReadonlySet<string> = new Set([
  'row', 'type', 'bore', 'od', 'outside', 'len', 'length', 'step', 'part_number', 'supplier', 'source',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_KEYWAY_KEYS: ReadonlySet<string> = new Set([
  'w', 'width', 'depth', 't2', 'face', 'angle', 'as',
]);
const VALID_SPRING_KEYS: ReadonlySet<string> = new Set([
  'type', 'wire', 'd', 'diameter', 'coils', 'pitch', 'free_len', 'hand',
  'ends', 'hooks', 'initial_tension', 'legs', 'G', 'E', 'load', 'moment',
  'G_est', 'E_est',
  'axis', 'at', 'rot', 'color', 'material',
]);

function unquote(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

function parsePair(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
  kind: 'length' | 'scalar' = 'length',
): [number, number] {
  if (!raw) throw new Error(`${label} requires [a, b]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [a, b])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 2) {
    throw new Error(`Invalid ${label} "${raw}" (expected exactly 2 entries [a, b])`);
  }
  const evalFn = kind === 'length' ? evalLengthExpr : evalScalarExpr;
  const a = evalFn(parts[0].trim(), env, `${label}[0]`);
  const b = evalFn(parts[1].trim(), env, `${label}[1]`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    throw new Error(`${label} values must be finite`);
  }
  return [a, b];
}

function parsePoint2List(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number][] {
  if (!raw) throw new Error(`${label} requires [[x, depth], ...]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [[x, depth], ...])`);
  }
  const items = splitTopLevelCommas(trimmed.slice(1, -1));
  if (items.length < 3) {
    throw new Error(`${label} requires at least 3 points [x, depth]`);
  }
  return items.map((item, idx) => parsePair(item.trim(), env, `${label}[${idx}]`, 'length'));
}

function parseIdentList2(raw: string | undefined, label: string): [string, string] {
  if (!raw) throw new Error(`${label} requires [first, second]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [first, second])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1)).map((p) => unquote(p.trim()));
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`${label} must name exactly 2 wheels [w1, w2]`);
  }
  for (const name of parts) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`Invalid wheel identifier "${name}" in ${label}`);
    }
  }
  return [parts[0], parts[1]];
}

const fmtRowNum = (n: number) => String(Number(n.toPrecision(12))).replace(/-/g, 'm').replace(/\./g, 'p').replace(/\+/g, 'P');
const hashRowSrc = (s?: string) => {
  if (!s) return '';
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `_s${(h >>> 0).toString(16)}`;
};

function registerOrVerifyDriveRow<T extends BarocadDriveRow>(
  driveRowsMap: Map<string, BarocadDriveRow>,
  row: T,
): T {
  const existing = driveRowsMap.get(row.id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(row)) {
      throw new Error(`Drive row "${row.id}" is already defined with different dimensions`);
    }
    return existing as T;
  }
  driveRowsMap.set(row.id, row);
  return row;
}

function readTransformChainFromRoot(
  nodes: readonly ModelNode[],
  rootIdx: number,
  terminalIdx: number,
): { matched: boolean; rot: [number, number, number]; at: [number, number, number]; translateIndices: number[] } {
  const chain: { idx: number; node: ModelNode }[] = [];
  let cur = terminalIdx;
  const seen = new Set<number>();
  while (cur !== rootIdx) {
    if (cur < 0 || cur >= nodes.length || seen.has(cur)) return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
    seen.add(cur);
    const n = nodes[cur];
    if (n?.kind === 'keyway' && n.parent.side === 'solid') {
      cur = n.parent.node;
      continue;
    }
    if (!n || (n.kind !== 'translate' && n.kind !== 'rotate')) {
      return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
    }
    if (n.kind === 'rotate' && n.axisVector) return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
    if (n.parent.side !== 'solid') return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
    chain.push({ idx: cur, node: n });
    cur = n.parent.node;
  }
  chain.reverse();
  let rot: [number, number, number] = [0, 0, 0];
  let at: [number, number, number] = [0, 0, 0];
  let seenTranslate = false;
  const translateIndices: number[] = [];
  for (const { idx, node: n } of chain) {
    if (n.kind === 'rotate') {
      // SE(3) is non-commutative: refuse rotate after translate rather than collapsing into rotate-then-translate.
      if (seenTranslate) {
        return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
      }
      if (typeof n.angle !== 'number' || !Number.isFinite(n.angle)) {
        return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
      }
      if (n.pivot && n.pivot.some((v) => typeof v !== 'number' || Math.abs(v) > 1e-6)) {
        return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
      }
      if (n.axis === 'x') rot = [rot[0] + n.angle, rot[1], rot[2]];
      else if (n.axis === 'y') rot = [rot[0], rot[1] + n.angle, rot[2]];
      else rot = [rot[0], rot[1], rot[2] + n.angle];
    } else if (n.kind === 'translate') {
      seenTranslate = true;
      const dx = typeof n.offset[0] === 'number' ? n.offset[0] : NaN;
      const dy = typeof n.offset[1] === 'number' ? n.offset[1] : NaN;
      const dz = typeof n.offset[2] === 'number' ? n.offset[2] : NaN;
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
        return { matched: false, rot: [0, 0, 0], at: [0, 0, 0], translateIndices: [] };
      }
      at = [at[0] + dx, at[1] + dy, at[2] + dz];
      translateIndices.push(idx);
    }
  }
  return { matched: true, rot, at, translateIndices };
}

function emitSprocket(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  driveRowsMap: Map<string, BarocadDriveRow>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SPROCKET_KEYS, 'sprocket');
  const teethRaw = kv.teeth ?? kv.n;
  const wRaw = kv.w ?? kv.width;
  if (teethRaw === undefined) throw new Error('sprocket requires teeth=<N>');
  if (kv.tip === undefined) throw new Error('sprocket requires tip=<mm>');
  if (wRaw === undefined) throw new Error('sprocket requires w=<mm>');
  const teeth = parseIntInRange(teethRaw, 'sprocket teeth', 6, 200, env);
  const tip = evalLengthExpr(kv.tip, env, 'sprocket tip');
  const width = evalLengthExpr(wRaw, env, 'sprocket w');
  if (!Number.isFinite(tip) || tip <= 0 || !Number.isFinite(width) || width <= 0) {
    throw new Error('sprocket requires positive tip and w');
  }
  const hasRowSpec = kv.pitch !== undefined || kv.roller !== undefined || kv.inner_w !== undefined || kv.plate_h !== undefined;
  let row: Extract<BarocadDriveRow, { kind: 'chain' }>;
  if (!hasRowSpec) {
    if (!kv.row) throw new Error('sprocket requires either pitch=<mm> roller=<mm> or row="<chainRowId>"');
    const rowId = unquote(kv.row);
    const existing = driveRowsMap.get(rowId);
    if (!existing) throw new Error(`Unknown chain drive row "${rowId}"`);
    if (existing.kind !== 'chain') throw new Error(`Drive row "${rowId}" is "${existing.kind}", not "chain"`);
    if (kv.source !== undefined) throw new Error('sprocket source= cannot be combined when reusing row="<id>" without inline dimensions');
    row = existing;
  } else {
    if (kv.pitch === undefined || kv.roller === undefined) {
      throw new Error('sprocket inline chain row requires both pitch=<mm> and roller=<mm>');
    }
    const pitch = evalLengthExpr(kv.pitch, env, 'sprocket pitch');
    const rollerDiameter = evalLengthExpr(kv.roller, env, 'sprocket roller');
    if (!Number.isFinite(pitch) || pitch <= 0 || !Number.isFinite(rollerDiameter) || rollerDiameter <= 0 || rollerDiameter >= pitch) {
      throw new Error('sprocket requires 0 < roller < pitch');
    }
    const innerWidth = kv.inner_w !== undefined ? evalLengthExpr(kv.inner_w, env, 'sprocket inner_w') : undefined;
    const plateHeight = kv.plate_h !== undefined ? evalLengthExpr(kv.plate_h, env, 'sprocket plate_h') : undefined;
    if (innerWidth !== undefined && (!Number.isFinite(innerWidth) || innerWidth <= 0)) {
      throw new Error('sprocket inner_w must be positive');
    }
    if (plateHeight !== undefined && (!Number.isFinite(plateHeight) || plateHeight <= 0)) {
      throw new Error('sprocket plate_h must be positive');
    }
    const source = kv.source !== undefined ? unquote(kv.source) : undefined;
    const rowId = kv.row !== undefined ? unquote(kv.row) : `chain_${id}`;
    row = registerOrVerifyDriveRow(driveRowsMap, {
      kind: 'chain',
      id: rowId,
      pitch,
      rollerDiameter,
      ...(innerWidth !== undefined ? { innerWidth } : {}),
      ...(plateHeight !== undefined ? { plateHeight } : {}),
      ...(source ? { source } : { estimate: true }),
    });
  }
  const seat = kv.seat !== undefined ? evalLengthExpr(kv.seat, env, 'sprocket seat') : undefined;
  if (seat !== undefined && (!Number.isFinite(seat) || seat < row.rollerDiameter)) {
    throw new Error(`sprocket seat (${seat} mm) must be >= roller diameter (${row.rollerDiameter} mm)`);
  }
  const bore = kv.bore !== undefined ? evalLengthExpr(kv.bore, env, 'sprocket bore') : 0;
  if (!Number.isFinite(bore) || bore < 0) throw new Error('sprocket bore must be >= 0 mm');
  const axis = parseAxisOpt(kv.axis, 'sprocket');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'sprocket rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'sprocket at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'sprocket',
    row: row.id,
    teeth,
    tip,
    width,
    ...(seat !== undefined ? { seat } : {}),
    ...(bore > 0 ? { bore } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'sprocket@0',
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitPulley(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  driveRowsMap: Map<string, BarocadDriveRow>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_PULLEY_KEYS, 'pulley');
  const hasRowSpec =
    kv.pitch !== undefined || kv.offset !== undefined || kv.groove !== undefined ||
    kv.angle !== undefined || kv.datum_w !== undefined || kv.above !== undefined ||
    kv.below !== undefined || kv.spacing !== undefined || kv.edge !== undefined ||
    kv.belt_w !== undefined || kv.thickness !== undefined;
  let row: BarocadDriveRow;
  if (!hasRowSpec) {
    if (!kv.row) {
      throw new Error('pulley requires either type=timing|v|flat with belt dimensions or row="<beltRowId>"');
    }
    const rowId = unquote(kv.row);
    const existing = driveRowsMap.get(rowId);
    if (!existing) throw new Error(`Unknown belt drive row "${rowId}"`);
    if (existing.kind !== 'timing-belt' && existing.kind !== 'v-belt' && existing.kind !== 'flat-belt') {
      throw new Error(`Drive row "${rowId}" is "${existing.kind}", not a belt row`);
    }
    if (kv.source !== undefined) throw new Error('pulley source= cannot be combined when reusing row="<id>" without inline dimensions');
    if (kv.type !== undefined) {
      const t = unquote(kv.type).toLowerCase();
      const expected = existing.kind.replace('-belt', '');
      if (t !== expected && t !== existing.kind) {
        throw new Error(`pulley type="${t}" does not match row "${rowId}" kind "${existing.kind}"`);
      }
    }
    row = existing;
  } else {
    const typeRaw = kv.type !== undefined ? unquote(kv.type).toLowerCase() : undefined;
    const source = kv.source !== undefined ? unquote(kv.source) : undefined;
    const explicitRowId = kv.row !== undefined ? unquote(kv.row) : undefined;
    const srcSuffix = hashRowSrc(source);
    if (typeRaw === 'timing' || typeRaw === 'timing-belt') {
      if (kv.pitch === undefined || kv.offset === undefined || kv.groove === undefined) {
        throw new Error('timing pulley requires pitch=<mm>, offset=<mm>, and groove=[[x,depth],...]');
      }
      const pitch = evalLengthExpr(kv.pitch, env, 'pulley pitch');
      const pitchLineOffset = evalLengthExpr(kv.offset, env, 'pulley offset');
      const groove = parsePoint2List(kv.groove, env, 'pulley groove');
      const thickness = kv.thickness !== undefined ? evalLengthExpr(kv.thickness, env, 'pulley thickness') : undefined;
      if (!Number.isFinite(pitch) || pitch <= 0 || !Number.isFinite(pitchLineOffset) || pitchLineOffset < 0) {
        throw new Error('timing pulley requires pitch > 0 and offset >= 0');
      }
      if (thickness !== undefined && (!Number.isFinite(thickness) || thickness <= 0)) {
        throw new Error('pulley thickness must be positive');
      }
      const rowId = explicitRowId ?? `timing_p${fmtRowNum(pitch)}_o${fmtRowNum(pitchLineOffset)}${thickness !== undefined ? `_t${fmtRowNum(thickness)}` : ''}_g${groove.map(([x, d]) => `${fmtRowNum(x)}x${fmtRowNum(d)}`).join('_')}${srcSuffix}`;
      row = registerOrVerifyDriveRow(driveRowsMap, {
        kind: 'timing-belt',
        id: rowId,
        pitch,
        pitchLineOffset,
        groove,
        ...(thickness !== undefined ? { thickness } : {}),
        ...(source ? { source } : { estimate: true }),
      });
    } else if (typeRaw === 'v' || typeRaw === 'v-belt') {
      if (
        kv.angle === undefined || kv.datum_w === undefined || kv.above === undefined ||
        kv.below === undefined || kv.spacing === undefined || kv.edge === undefined
      ) {
        throw new Error('v pulley requires angle=<deg>, datum_w=<mm>, above=<mm>, below=<mm>, spacing=<mm>, edge=<mm>');
      }
      const angle = evalAngleExpr(kv.angle, env, 'pulley angle');
      const datumWidth = evalLengthExpr(kv.datum_w, env, 'pulley datum_w');
      const aboveDatum = evalLengthExpr(kv.above, env, 'pulley above');
      const belowDatum = evalLengthExpr(kv.below, env, 'pulley below');
      const spacing = evalLengthExpr(kv.spacing, env, 'pulley spacing');
      const edge = evalLengthExpr(kv.edge, env, 'pulley edge');
      const thickness = kv.thickness !== undefined ? evalLengthExpr(kv.thickness, env, 'pulley thickness') : undefined;
      if (!Number.isFinite(angle) || angle <= 0 || angle >= 120) {
        throw new Error('v pulley angle must be in (0, 120) degrees');
      }
      if (thickness !== undefined && (!Number.isFinite(thickness) || thickness <= 0)) {
        throw new Error('pulley thickness must be positive');
      }
      const rowId = explicitRowId ?? `v_a${fmtRowNum(angle)}_dw${fmtRowNum(datumWidth)}_ab${fmtRowNum(aboveDatum)}_bl${fmtRowNum(belowDatum)}_sp${fmtRowNum(spacing)}_e${fmtRowNum(edge)}${thickness !== undefined ? `_t${fmtRowNum(thickness)}` : ''}${srcSuffix}`;
      row = registerOrVerifyDriveRow(driveRowsMap, {
        kind: 'v-belt',
        id: rowId,
        angle,
        datumWidth,
        aboveDatum,
        belowDatum,
        spacing,
        edge,
        ...(thickness !== undefined ? { thickness } : {}),
        ...(source ? { source } : { estimate: true }),
      });
    } else if (typeRaw === 'flat' || typeRaw === 'flat-belt') {
      if (kv.belt_w === undefined || kv.thickness === undefined) {
        throw new Error('flat pulley requires belt_w=<mm> and thickness=<mm>');
      }
      const beltWidth = evalLengthExpr(kv.belt_w, env, 'pulley belt_w');
      const thickness = evalLengthExpr(kv.thickness, env, 'pulley thickness');
      if (!Number.isFinite(beltWidth) || beltWidth <= 0 || !Number.isFinite(thickness) || thickness <= 0) {
        throw new Error('flat pulley requires positive belt_w and thickness');
      }
      const rowId = explicitRowId ?? `flat_w${fmtRowNum(beltWidth)}_t${fmtRowNum(thickness)}${srcSuffix}`;
      row = registerOrVerifyDriveRow(driveRowsMap, {
        kind: 'flat-belt',
        id: rowId,
        width: beltWidth,
        thickness,
        ...(source ? { source } : { estimate: true }),
      });
    } else {
      throw new Error(`Invalid pulley type "${kv.type ?? ''}" (expected timing | v | flat)`);
    }
  }

  const bore = kv.bore !== undefined ? evalLengthExpr(kv.bore, env, 'pulley bore') : 0;
  if (!Number.isFinite(bore) || bore < 0) throw new Error('pulley bore must be >= 0 mm');
  let sizeFields: Partial<Extract<ModelNode, { kind: 'pulley' }>>;
  if (row.kind === 'timing-belt') {
    const teethRaw = kv.teeth ?? kv.n;
    const wRaw = kv.w ?? kv.width;
    if (teethRaw === undefined || wRaw === undefined) {
      throw new Error('timing pulley requires teeth=<N> and w=<mm>');
    }
    const teeth = parseIntInRange(teethRaw, 'pulley teeth', 6, 400, env);
    const width = evalLengthExpr(wRaw, env, 'pulley w');
    if (!Number.isFinite(width) || width <= 0) throw new Error('pulley w must be positive');
    sizeFields = { teeth, width };
  } else if (row.kind === 'v-belt') {
    const dRaw = kv.d ?? kv.diameter;
    if (dRaw === undefined) throw new Error('v pulley requires d=<datumMm>');
    const diameter = evalLengthExpr(dRaw, env, 'pulley d');
    const grooves = kv.grooves !== undefined ? parseIntInRange(kv.grooves, 'pulley grooves', 1, 20, env) : 1;
    if (!Number.isFinite(diameter) || diameter <= 0) throw new Error('pulley d must be positive');
    if (bore <= 0) throw new Error('v pulley requires bore > 0 mm (revolved profile)');
    sizeFields = { diameter, grooves };
  } else {
    const dRaw = kv.d ?? kv.diameter;
    const wRaw = kv.w ?? kv.width;
    if (dRaw === undefined || wRaw === undefined) {
      throw new Error('flat pulley requires d=<faceMm> and w=<mm>');
    }
    const diameter = evalLengthExpr(dRaw, env, 'pulley d');
    const width = evalLengthExpr(wRaw, env, 'pulley w');
    const crown = kv.crown !== undefined ? evalLengthExpr(kv.crown, env, 'pulley crown') : 0;
    if (!Number.isFinite(diameter) || diameter <= 0 || !Number.isFinite(width) || width <= 0) {
      throw new Error('flat pulley requires positive d and w');
    }
    if (!Number.isFinite(crown) || crown < 0 || crown >= width / 2) {
      throw new Error(`flat pulley crown (${crown} mm) must satisfy 0 <= crown < w / 2`);
    }
    if (bore <= 0) throw new Error('flat pulley requires bore > 0 mm (revolved profile)');
    sizeFields = { diameter, width, ...(crown > 0 ? { crown } : {}) };
  }

  const axis = parseAxisOpt(kv.axis, 'pulley');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'pulley rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'pulley at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'pulley',
    row: row.id,
    ...sizeFields,
    ...(bore > 0 ? { bore } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'pulley@0',
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitBelt(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  driveRowsMap: Map<string, BarocadDriveRow>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BELT_KEYS, 'belt');
  const [w0Name, w1Name] = parseIdentList2(kv.wheels, 'belt wheels');
  if (w0Name === w1Name) {
    throw new Error(`belt "${id}" requires two distinct wheels (got "${w0Name}" twice)`);
  }
  const w0Rec = localBodies.get(w0Name);
  const w1Rec = localBodies.get(w1Name);
  if (!w0Rec) throw new Error(`belt wheel "${w0Name}" not found in the same scope`);
  if (!w1Rec) throw new Error(`belt wheel "${w1Name}" not found in the same scope`);
  const w0 = ctx.nodes[w0Rec.rootIdx];
  const w1 = ctx.nodes[w1Rec.rootIdx];
  if (!w0 || (w0.kind !== 'sprocket' && w0.kind !== 'pulley')) {
    throw new Error(`belt wheel "${w0Name}" must be a sprocket or pulley`);
  }
  if (!w1 || (w1.kind !== 'sprocket' && w1.kind !== 'pulley')) {
    throw new Error(`belt wheel "${w1Name}" must be a sprocket or pulley`);
  }
  if (w0.row !== w1.row) {
    throw new Error(`belt wheels "${w0Name}" (${w0.row}) and "${w1Name}" (${w1.row}) must share the same drive row`);
  }
  const row = driveRowsMap.get(w0.row);
  if (!row) throw new Error(`belt drive row "${w0.row}" is missing`);
  const roundingRaw = kv.rounding !== undefined ? unquote(kv.rounding).toLowerCase() : undefined;
  if (roundingRaw !== undefined) {
    if (row.kind !== 'chain') {
      throw new Error(`belt rounding="${roundingRaw}" is only valid for chain drives (got "${row.kind}")`);
    }
    if (roundingRaw !== 'whole' && roundingRaw !== 'even') {
      throw new Error(`Invalid belt rounding "${roundingRaw}" (expected whole | even)`);
    }
  }
  let beltRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'belt rot');
  let beltAt = parseVec3(kv.at, env, [0, 0, 0], 'length', 'belt at');
  const c0 = readTransformChainFromRoot(ctx.nodes, w0Rec.rootIdx, w0Rec.nodeIdx);
  const c1 = readTransformChainFromRoot(ctx.nodes, w1Rec.rootIdx, w1Rec.nodeIdx);
  const hasExplicitRot = kv.rot !== undefined;
  const hasExplicitAt = kv.at !== undefined;
  const isAxisX = c0.matched && c1.matched && vecNear(c0.rot, [0, 90, 0]) && vecNear(c1.rot, [0, 90, 0]);
  const isAxisY = c0.matched && c1.matched && vecNear(c0.rot, [-90, 0, 0]) && vecNear(c1.rot, [-90, 0, 0]);
  const sameMatch =
    (w0Rec.nodeIdx === w0Rec.rootIdx || (c0.matched && vecNear(c0.rot, beltRot) && vecNear(c0.at, beltAt)))
    && (w1Rec.nodeIdx === w1Rec.rootIdx || (c1.matched && vecNear(c1.rot, beltRot) && vecNear(c1.at, beltAt)));
  if (!sameMatch && (isAxisX || isAxisY) && (!hasExplicitRot || vecNear(beltRot, c0.rot))) {
    const sharedAxis = isAxisX ? 'x' : 'y';
    const planeCoord0 = isAxisX ? c0.at[0] : c0.at[1];
    const planeCoord1 = isAxisX ? c1.at[0] : c1.at[1];
    if (Math.abs(planeCoord0 - planeCoord1) > 1e-5) {
      throw new Error(
        `belt "${id}" wheels "${w0Name}" (${sharedAxis}=${planeCoord0}) and "${w1Name}" (${sharedAxis}=${planeCoord1}) are not coplanar along axis=${sharedAxis}`,
      );
    }
    const sharedAt: [number, number, number] = isAxisX ? [planeCoord0, 0, 0] : [0, planeCoord0, 0];
    if (!hasExplicitAt || vecNear(beltAt, sharedAt)) {
      for (const [rec, ch] of [[w0Rec, c0], [w1Rec, c1]] as const) {
        const wNode = ctx.nodes[rec.rootIdx] as Extract<ModelNode, { kind: 'sprocket' | 'pulley' }>;
        if (typeof wNode.center[0] !== 'number' || typeof wNode.center[1] !== 'number') {
          throw new Error(`belt "${id}" cannot project wheel with non-numeric center`);
        }
        // R_y(90)*[u,v,w] = [w,v,-u]; R_x(-90)*[u,v,w] = [u,w,-v] (exact inverse keeps world pose identical).
        const newCenter: [number, number] = isAxisX
          ? [wNode.center[0] - ch.at[2], wNode.center[1] + ch.at[1]]
          : [wNode.center[0] + ch.at[0], wNode.center[1] - ch.at[2]];
        ctx.nodes[rec.rootIdx] = { ...wNode, center: newCenter };
        if (ch.translateIndices.length > 0) {
          for (let ti = 0; ti < ch.translateIndices.length; ti++) {
            const tIdx = ch.translateIndices[ti];
            const tNode = ctx.nodes[tIdx] as Extract<ModelNode, { kind: 'translate' }>;
            ctx.nodes[tIdx] = { ...tNode, offset: ti === 0 ? sharedAt : [0, 0, 0] };
          }
        } else if (!vecNear(sharedAt, [0, 0, 0])) {
          throw new Error(`belt "${id}" wheel missing translate node for shared plane offset`);
        }
      }
      beltRot = [...c0.rot];
      beltAt = sharedAt;
    }
  }
  for (const [label, rec] of [[w0Name, w0Rec], [w1Name, w1Rec]] as const) {
    if (rec.nodeIdx !== rec.rootIdx) {
      const chain = readTransformChainFromRoot(ctx.nodes, rec.rootIdx, rec.nodeIdx);
      if (!chain.matched || !vecNear(chain.rot, beltRot) || !vecNear(chain.at, beltAt)) {
        throw new Error(
          `belt wheel "${label}" has a transform that does not match belt "${id}"; wrap tilted drives in a part block or give matching rot/at`,
        );
      }
    }
  }
  const nodeIdx = ctx.pushNode({
    kind: 'belt',
    row: row.id,
    wheels: [w0Rec.rootIdx, w1Rec.rootIdx],
    ...(roundingRaw === 'even' ? { rounding: 'even' } : {}),
    generator: 'belt@0',
  });
  const finalIdx = ctx.applyTransforms(nodeIdx, beltRot, beltAt);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitCoupling(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  driveRowsMap: Map<string, BarocadDriveRow>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_COUPLING_KEYS, 'coupling');
  const hasRowSpec =
    kv.bore !== undefined || kv.od !== undefined || kv.outside !== undefined ||
    kv.len !== undefined || kv.length !== undefined || kv.step !== undefined ||
    kv.type !== undefined || kv.part_number !== undefined || kv.supplier !== undefined;
  let row: BarocadDriveRow;
  if (!hasRowSpec) {
    if (!kv.row) throw new Error('coupling requires either bore=[d1,d2] od=<mm> len=<mm> or row="<couplingRowId>"');
    const rowId = unquote(kv.row);
    const existing = driveRowsMap.get(rowId);
    if (!existing) throw new Error(`Unknown coupling drive row "${rowId}"`);
    if (existing.kind !== 'coupling') throw new Error(`Drive row "${rowId}" is "${existing.kind}", not "coupling"`);
    if (kv.source !== undefined) throw new Error('coupling source= cannot be combined when reusing row="<id>" without inline dimensions');
    row = existing;
  } else {
    const odRaw = kv.od ?? kv.outside;
    const lenRaw = kv.len ?? kv.length;
    if (kv.bore === undefined || odRaw === undefined || lenRaw === undefined) {
      throw new Error('coupling inline row requires bore=[d1,d2], od=<mm>, and len=<mm>');
    }
    const bore = parsePair(kv.bore, env, 'coupling bore', 'length');
    const outside = evalLengthExpr(odRaw, env, 'coupling od');
    const length = evalLengthExpr(lenRaw, env, 'coupling len');
    if (bore[0] <= 0 || bore[1] <= 0 || outside <= Math.max(bore[0], bore[1]) || length <= 0) {
      throw new Error('coupling requires 0 < bore[0], bore[1] < od and len > 0');
    }
    const boreStep = kv.step !== undefined ? evalLengthExpr(kv.step, env, 'coupling step') : undefined;
    if (boreStep !== undefined && (!Number.isFinite(boreStep) || boreStep <= 0 || boreStep >= length)) {
      throw new Error(`coupling step (${boreStep} mm) must satisfy 0 < step < len (${length} mm)`);
    }
    const type = kv.type !== undefined ? unquote(kv.type) : undefined;
    const partNumber = kv.part_number !== undefined ? unquote(kv.part_number) : undefined;
    const supplier = kv.supplier !== undefined ? unquote(kv.supplier) : undefined;
    const source = kv.source !== undefined ? unquote(kv.source) : undefined;
    const rowId = kv.row !== undefined ? unquote(kv.row) : `coupling_${id}`;
    row = registerOrVerifyDriveRow(driveRowsMap, {
      kind: 'coupling',
      id: rowId,
      bore,
      outside,
      length,
      ...(boreStep !== undefined ? { boreStep } : {}),
      ...(type ? { type } : {}),
      ...(partNumber ? { partNumber } : {}),
      ...(supplier ? { supplier } : {}),
      ...(source ? { source } : { estimate: true }),
    });
  }
  const axis = parseAxisOpt(kv.axis, 'coupling');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'coupling rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'coupling at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'coupling',
    row: row.id,
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'coupling@0',
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function pickPrimaryCylFace(faces: readonly SliceBody['mesh']['faces'][number][]): string {
  const byBase = new Map<string, { name: string; r: number; area: number }>();
  for (const f of faces) {
    if (!f.name || f.exact?.kind !== 'cylinder') continue;
    const base = f.name.replace(/#\d+$/, '');
    const prev = byBase.get(base);
    byBase.set(base, { name: prev?.name ?? f.name, r: f.exact.r, area: (prev?.area ?? 0) + (Number.isFinite(f.area) ? f.area : 0) });
  }
  return [...byBase.entries()].sort((a, b) => (b[1].r - a[1].r) || (b[1].area - a[1].area) || (a[0] < b[0] ? -1 : 1))[0][1].name;
}

function cylinderUnitAxis(f: SliceBody['mesh']['faces'][number]): [number, number, number] | null {
  if (f.exact?.kind !== 'cylinder') return null;
  const a = f.exact.a;
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null;
}

function resolveBoreFaceName(body: SliceBody, faceOptRaw: string | undefined, targetId: string): string {
  const bores = body.mesh.faces.filter((f) => f.exact?.kind === 'cylinder' && f.exact.out === -1 && Boolean(f.name));
  const externals = body.mesh.faces.filter((f) => f.exact?.kind === 'cylinder' && f.exact.out === 1 && Boolean(f.name));
  const primaryExtName = externals.length > 0 ? pickPrimaryCylFace(externals) : undefined;
  const primaryExtBase = primaryExtName?.replace(/#\d+$/, '');
  const primaryExtFace = primaryExtName
    ? externals.find((f) => f.name === primaryExtName || f.name?.replace(/#\d+$/, '') === primaryExtBase)
    : undefined;
  const primaryAxis = primaryExtFace ? cylinderUnitAxis(primaryExtFace) : null;
  // #6563: Exclude transverse cross-pin/set-screw holes non-parallel to the primary shaft/hub cylinder axis.
  const axialBores = primaryAxis
    ? bores.filter((f) => {
        const ax = cylinderUnitAxis(f);
        return ax !== null && Math.abs(ax[0] * primaryAxis[0] + ax[1] * primaryAxis[1] + ax[2] * primaryAxis[2]) >= 0.99;
      })
    : bores;
  const buildUniqueMap = (pool: readonly SliceBody['mesh']['faces'][number][]) => {
    const map = new Map<string, string>();
    for (const f of pool) {
      const b = f.name!.replace(/#\d+$/, '');
      if (!map.has(b)) map.set(b, f.name!);
    }
    return map;
  };
  const uniqueBores = buildUniqueMap(bores);
  const axialUniqueBores = buildUniqueMap(axialBores);
  const singleFromMap = (map: ReadonlyMap<string, string>): string | undefined => {
    if (map.size === 1) return [...map.values()][0];
    const named = [...map.entries()].filter(([base]) => /\.bore$/.test(base));
    return named.length === 1 ? named[0][1] : undefined;
  };
  const singleAxialBore = (): string | undefined => singleFromMap(axialUniqueBores);
  const singleAnyBore = (): string | undefined => singleFromMap(uniqueBores);

  if (faceOptRaw !== undefined) {
    const req = unquote(faceOptRaw), reqLow = req.toLowerCase();
    const cyls = [...bores, ...externals];
    const exact = cyls.find((f) => f.name === req) ?? cyls.find((f) => f.name!.replace(/#\d+$/, '') === req) ?? body.mesh.faces.find((f) => f.name === req || f.name?.replace(/#\d+$/, '') === req);
    if (exact?.name) return exact.name;
    const reqSuffix = req.replace(/^n\d+\./, ''), reqBaseSuffix = reqSuffix.replace(/#\d+$/, '');
    for (const pool of [bores, externals]) {
      const bySuffix = pool.filter((f) => { const s = f.name!.replace(/^n\d+\./, ''); return s === reqSuffix || s.replace(/#\d+$/, '') === reqBaseSuffix; });
      if (new Set(bySuffix.map((f) => f.name!.replace(/#\d+$/, ''))).size === 1) return bySuffix[0].name!;
    }
    if (reqLow === 'bore') { const sb = singleAxialBore() ?? singleAnyBore(); if (sb) return sb; }
    if (reqLow === 'curved') { const sb = singleAxialBore(); if (sb) return sb; }
    if ((reqLow === 'curved' || reqLow === 'outer' || reqLow === 'shaft') && primaryExtName) return primaryExtName;
    if (reqLow === 'curved') { const sb = singleAnyBore(); if (sb) return sb; }
    throw new Error(`keyway could not find cylindrical bore or shaft face "${req}" on "${targetId}"`);
  }
  const sb = singleAxialBore();
  if (sb) return sb;
  if (axialUniqueBores.size > 1) throw new Error(`keyway target "${targetId}" has ${axialUniqueBores.size} bores; specify face="<boreFaceName>" (${[...axialUniqueBores.keys()].join(', ')})`);
  if (primaryExtName) return primaryExtName;
  const fallbackBore = singleAnyBore();
  if (fallbackBore) return fallbackBore;
  if (uniqueBores.size > 1) throw new Error(`keyway target "${targetId}" has ${uniqueBores.size} bores; specify face="<boreFaceName>" (${[...uniqueBores.keys()].join(', ')})`);
  throw new Error(`keyway target "${targetId}" has no cylindrical bore or shaft face`);
}

function emitKeyway(rawHeader: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error('keyway requires a target body identifier');
  const targetId = m[1];
  let rest = m[2].trim(), trailingAlias = targetId;
  const asTrailing = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) { trailingAlias = asTrailing[1]; rest = rest.slice(0, asTrailing.index).trim(); }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_KEYWAY_KEYS, 'keyway');
  if (kv.as !== undefined && trailingAlias !== targetId) throw new Error('Specify keyway alias either with trailing "as <id>" or "as=<id>", not both');
  const outId = kv.as !== undefined ? unquote(kv.as) : trailingAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(outId)) throw new Error(`Invalid keyway alias identifier "${outId}"`);
  if (outId !== targetId && localBodies.has(outId)) throw new Error(`Duplicate body identifier "${outId}" in the same scope`);
  const targetRec = localBodies.get(targetId);
  if (!targetRec) throw new Error(`Unknown body "${targetId}" in keyway`);
  const wRaw = kv.w ?? kv.width, dRaw = kv.depth ?? kv.t2;
  if (wRaw === undefined || dRaw === undefined) throw new Error('keyway requires w=<mm> and depth=<mm>');
  const width = evalLengthExpr(wRaw, env, 'keyway w'), depth = evalLengthExpr(dRaw, env, 'keyway depth');
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(depth) || depth <= 0) throw new Error('keyway requires positive w and depth');
  const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'keyway angle') : undefined;
  if (angle !== undefined && !Number.isFinite(angle)) throw new Error(`Invalid keyway angle "${kv.angle}"`);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`keyway cannot inspect target "${targetId}": ${slice.errorMessage}`);
  const kwIdx = ctx.pushNode({ kind: 'keyway', parent: { node: targetRec.nodeIdx, side: 'solid' }, face: resolveBoreFaceName(slice.body, kv.face, targetId), width, depth, ...(angle !== undefined && Math.abs(angle) > 1e-9 ? { angle } : {}) });
  if (outId === targetId) targetRec.nodeIdx = kwIdx;
  else { targetRec.consumed = true; localBodies.set(outId, { nodeIdx: kwIdx, rootIdx: targetRec.rootIdx, consumed: false, color: targetRec.color, material: targetRec.material }); }
}

function emitSpring(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SPRING_KEYS, 'spring');
  const typeRaw = kv.type !== undefined ? unquote(kv.type).toLowerCase() : 'compression';
  if (typeRaw !== 'compression' && typeRaw !== 'extension' && typeRaw !== 'torsion') {
    throw new Error(`Invalid spring type "${typeRaw}" (expected compression | extension | torsion)`);
  }
  const dRaw = kv.d ?? kv.diameter;
  if (kv.wire === undefined || dRaw === undefined || kv.coils === undefined) {
    throw new Error('spring requires wire=<mm>, d=<meanMm>, and coils=<N>');
  }
  const wire = evalLengthExpr(kv.wire, env, 'spring wire');
  const diameter = evalLengthExpr(dRaw, env, 'spring d');
  const activeCoils = evalScalarExpr(kv.coils, env, 'spring coils');
  if (!Number.isFinite(wire) || wire <= 0 || !Number.isFinite(diameter) || diameter <= wire) {
    throw new Error('spring requires wire > 0 and mean diameter d > wire');
  }
  if (!Number.isFinite(activeCoils) || activeCoils <= 0) {
    throw new Error('spring coils must be > 0');
  }
  const handRaw = kv.hand !== undefined ? unquote(kv.hand).toLowerCase() : 'right';
  if (handRaw !== 'right' && handRaw !== 'left') {
    throw new Error(`Invalid spring hand "${handRaw}" (expected right | left)`);
  }
  const pitch = kv.pitch !== undefined ? evalLengthExpr(kv.pitch, env, 'spring pitch') : undefined;
  const freeLength = kv.free_len !== undefined ? evalLengthExpr(kv.free_len, env, 'spring free_len') : undefined;
  if (pitch !== undefined && (!Number.isFinite(pitch) || pitch <= 0)) {
    throw new Error('spring pitch must be > 0');
  }
  if (freeLength !== undefined && (!Number.isFinite(freeLength) || freeLength <= 0)) {
    throw new Error('spring free_len must be > 0');
  }

  const shearModEst = parseStrictBool(kv.G_est, 'G_est', false);
  const youngsModEst = parseStrictBool(kv.E_est, 'E_est', false);
  let typeFields: Partial<Extract<ModelNode, { kind: 'spring' }>>;
  if (typeRaw === 'compression') {
    if (kv.hooks !== undefined || kv.initial_tension !== undefined || kv.legs !== undefined || kv.E !== undefined || kv.E_est !== undefined || kv.moment !== undefined) {
      throw new Error('compression spring does not accept hooks, initial_tension, legs, E, or moment');
    }
    if ((pitch === undefined) === (freeLength === undefined)) {
      throw new Error('compression spring requires exactly one of pitch=<mm> or free_len=<mm>');
    }
    const endsRaw = kv.ends !== undefined ? unquote(kv.ends).toLowerCase() : 'closed-ground';
    if (endsRaw !== 'open' && endsRaw !== 'closed' && endsRaw !== 'closed-ground') {
      throw new Error(`Invalid spring ends "${endsRaw}" (expected open | closed | closed-ground)`);
    }
    const shearModulus = kv.G !== undefined ? evalScalarExpr(kv.G, env, 'spring G') : undefined;
    if (shearModulus !== undefined && (!Number.isFinite(shearModulus) || shearModulus <= 0)) {
      throw new Error('spring G must be > 0');
    }
    const load = kv.load !== undefined ? evalScalarExpr(kv.load, env, 'spring load') : undefined;
    if (load !== undefined && (!Number.isFinite(load) || load < 0)) {
      throw new Error('spring load must be >= 0');
    }
    typeFields = {
      ends: endsRaw,
      ...(pitch !== undefined ? { pitch } : { freeLength }),
      ...(shearModulus !== undefined ? { shearModulus, ...(shearModEst ? { shearModulusEstimate: true } : {}) } : {}),
      ...(load !== undefined ? { load } : {}),
    };
  } else if (typeRaw === 'extension') {
    if (freeLength !== undefined || kv.ends !== undefined || kv.legs !== undefined || kv.E !== undefined || kv.E_est !== undefined || kv.moment !== undefined) {
      throw new Error('extension spring does not accept free_len, ends, legs, E, or moment');
    }
    const hooksRaw = kv.hooks !== undefined ? unquote(kv.hooks).toLowerCase() : 'machine-loop';
    if (hooksRaw !== 'machine-loop' && hooksRaw !== 'crossover') {
      throw new Error(`Invalid spring hooks "${hooksRaw}" (expected machine-loop | crossover)`);
    }
    const initialTension = kv.initial_tension !== undefined ? evalScalarExpr(kv.initial_tension, env, 'spring initial_tension') : undefined;
    if (initialTension !== undefined && (!Number.isFinite(initialTension) || initialTension < 0)) {
      throw new Error('spring initial_tension must be >= 0');
    }
    const shearModulus = kv.G !== undefined ? evalScalarExpr(kv.G, env, 'spring G') : undefined;
    if (shearModulus !== undefined && (!Number.isFinite(shearModulus) || shearModulus <= 0)) {
      throw new Error('spring G must be > 0');
    }
    const load = kv.load !== undefined ? evalScalarExpr(kv.load, env, 'spring load') : undefined;
    if (load !== undefined && (!Number.isFinite(load) || load < 0)) {
      throw new Error('spring load must be >= 0');
    }
    typeFields = {
      type: 'extension',
      hooks: hooksRaw,
      ...(pitch !== undefined ? { pitch } : {}),
      ...(initialTension !== undefined ? { initialTension } : {}),
      ...(shearModulus !== undefined ? { shearModulus, ...(shearModEst ? { shearModulusEstimate: true } : {}) } : {}),
      ...(load !== undefined ? { load } : {}),
    };
  } else {
    if (freeLength !== undefined || kv.ends !== undefined || kv.hooks !== undefined || kv.initial_tension !== undefined || kv.G !== undefined || kv.G_est !== undefined || kv.load !== undefined) {
      throw new Error('torsion spring does not accept free_len, ends, hooks, initial_tension, G, or load');
    }
    const legLengths = kv.legs !== undefined ? parsePair(kv.legs, env, 'spring legs', 'length') : undefined;
    if (legLengths && (legLengths[0] <= 0 || legLengths[1] <= 0)) {
      throw new Error('spring legs values must be positive');
    }
    const youngsModulus = kv.E !== undefined ? evalScalarExpr(kv.E, env, 'spring E') : undefined;
    if (youngsModulus !== undefined && (!Number.isFinite(youngsModulus) || youngsModulus <= 0)) {
      throw new Error('spring E must be > 0');
    }
    const moment = kv.moment !== undefined ? evalScalarExpr(kv.moment, env, 'spring moment') : undefined;
    if (moment !== undefined && !Number.isFinite(moment)) {
      throw new Error('spring moment must be finite');
    }
    typeFields = {
      type: 'torsion',
      ...(pitch !== undefined ? { pitch } : {}),
      ...(legLengths ? { legLengths } : {}),
      ...(youngsModulus !== undefined ? { youngsModulus, ...(youngsModEst ? { youngsModulusEstimate: true } : {}) } : {}),
      ...(moment !== undefined ? { moment } : {}),
    };
  }

  const axis = parseAxisOpt(kv.axis, 'spring');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'spring rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'spring at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'spring',
    wire,
    diameter,
    activeCoils,
    hand: handRaw,
    ...typeFields,
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'spring@0',
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

export function tryEmitDriveOrSpringStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  driveRowsMap: Map<string, BarocadDriveRow>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^sprocket\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitSprocket(m[1], m[2], env, scope, ctx, localBodies, driveRowsMap);
    return true;
  }
  if ((m = text.match(/^pulley\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitPulley(m[1], m[2], env, scope, ctx, localBodies, driveRowsMap);
    return true;
  }
  if ((m = text.match(/^belt\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitBelt(m[1], m[2], env, scope, ctx, localBodies, driveRowsMap);
    return true;
  }
  if ((m = text.match(/^coupling\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitCoupling(m[1], m[2], env, scope, ctx, localBodies, driveRowsMap);
    return true;
  }
  if ((m = text.match(/^keyway\s+(.+)$/i))) {
    emitKeyway(m[1], env, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^spring\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitSpring(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  return false;
}
