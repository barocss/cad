import type { StudioDoc } from '@barocss/cad-model/doc';
import { resolvePointRefOrVec3 } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  parseAngleVec3,
  parseKvArgs,
  parseQuotedString,
  parseVec3,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceBody, SliceEvaluatorContext } from './types.js';

export type BarocadOringRow = NonNullable<StudioDoc['orings']>['rows'][number];

const VALID_CLEVIS_FORK_KEYS: ReadonlySet<string> = new Set([
  'len', 'w', 'h', 'slot_w', 'slot_d', 'pin_d', 'shank_d', 'shank_len', 'rod_d', 'rod_depth',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_ROD_END_KEYS: ReadonlySet<string> = new Set([
  'style', 'bore', 'ball_w', 'head_d', 'head_t', 'len', 'shank_d',
  'shank_bore', 'shank_depth', 'wrench',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_BELLCRANK_KEYS: ReadonlySet<string> = new Set([
  'angle', 'arm1', 'arm2', 't', 'pivot_od', 'pivot_id', 'end_od', 'end_id',
  'hub_h', 'slot_len', 'slot_w', 'kw_w', 'kw_d',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_TURNBUCKLE_KEYS: ReadonlySet<string> = new Set([
  'style', 'len', 'w', 'h', 'win_len', 'win_w', 'boss_d', 'boss_len', 'bore',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_ORING_GLAND_KEYS: ReadonlySet<string> = new Set([
  'type', 'ring', 'ring_id', 'ring_cs', 'dash', 'source',
  'd', 'w', 'at', 'depth', 'center', 'seal', 'face', 'seal_class', 'groove_class', 'as',
]);

function assertUniqueBodyId(localBodies: ReadonlyMap<string, BodyRecord>, id: string): void {
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
}

function unquote(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

function parseAxisOpt(raw: string | undefined, construct: string): 'x' | 'y' | 'z' {
  if (raw === undefined) return 'z';
  const cleaned = unquote(raw).toLowerCase();
  if (cleaned === 'x' || cleaned === 'y' || cleaned === 'z') return cleaned;
  throw new Error(`Invalid ${construct} axis "${raw}" (expected x | y | z)`);
}

function axisRotDeg(axis: 'x' | 'y' | 'z'): [number, number, number] {
  if (axis === 'x') return [0, 90, 0];
  if (axis === 'y') return [-90, 0, 0];
  return [0, 0, 0];
}

function applyAxisAndTransforms(
  ctx: SliceEvaluatorContext,
  rootIdx: number,
  axis: 'x' | 'y' | 'z',
  rot: [number, number, number],
  at: [number, number, number],
): number {
  const afterAxis = axis === 'z' ? rootIdx : ctx.applyTransforms(rootIdx, axisRotDeg(axis), [0, 0, 0]);
  return ctx.applyTransforms(afterAxis, rot, at);
}

function optLen(
  kv: Record<string, string>,
  key: string,
  env: Readonly<Record<string, number>>,
  label: string,
  allowZero = true,
): number | undefined {
  if (kv[key] === undefined) return undefined;
  const v = evalLengthExpr(kv[key], env, label);
  if (!Number.isFinite(v) || (allowZero ? v < 0 : v <= 0)) {
    throw new Error(`${label} must be ${allowZero ? '>= 0' : '> 0'} mm (got ${kv[key]})`);
  }
  return v;
}

function reqLen(
  kv: Record<string, string>,
  key: string,
  env: Readonly<Record<string, number>>,
  label: string,
): number {
  if (kv[key] === undefined) throw new Error(`${label} is required (${key}=<mm>)`);
  const v = evalLengthExpr(kv[key], env, label);
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`${label} must be > 0 mm (got ${kv[key]})`);
  }
  return v;
}

function registerOrVerifyOringRow(
  oringRowsMap: Map<string, BarocadOringRow>,
  row: BarocadOringRow,
): BarocadOringRow {
  const existing = oringRowsMap.get(row.id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(row)) {
      throw new Error(`O-ring row "${row.id}" is already defined with different dimensions`);
    }
    return existing;
  }
  oringRowsMap.set(row.id, row);
  return row;
}

function emitClevisFork(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CLEVIS_FORK_KEYS, 'clevis_fork');
  const forkLength = reqLen(kv, 'len', env, 'clevis_fork len');
  const forkWidth = reqLen(kv, 'w', env, 'clevis_fork w');
  const forkHeight = reqLen(kv, 'h', env, 'clevis_fork h');
  const slotWidth = reqLen(kv, 'slot_w', env, 'clevis_fork slot_w');
  const slotDepth = reqLen(kv, 'slot_d', env, 'clevis_fork slot_d');
  const pinBoreDiameterRaw = optLen(kv, 'pin_d', env, 'clevis_fork pin_d', true);
  const shankDiameter = optLen(kv, 'shank_d', env, 'clevis_fork shank_d', false);
  const shankLength = optLen(kv, 'shank_len', env, 'clevis_fork shank_len', true);
  let rodBoreDiameter = optLen(kv, 'rod_d', env, 'clevis_fork rod_d', true);
  let rodBoreDepth = optLen(kv, 'rod_depth', env, 'clevis_fork rod_depth', true);
  // Scale omitted optional defaults proportionally to authored dimensions so compact clevis forks compile cleanly (#5867).
  const earR = forkHeight / 2;
  const maxPin = Math.min(forkHeight - 3, (slotDepth - earR) * 2 + forkHeight - 4);
  const pinBoreDiameter = pinBoreDiameterRaw === undefined && 10 > maxPin && maxPin >= 2
    ? Math.max(2, Math.min(10, Number((maxPin * 0.8).toFixed(4))))
    : pinBoreDiameterRaw;
  const effShankD = shankDiameter ?? 18;
  const effShankLen = shankLength ?? 16;
  if (rodBoreDiameter === undefined) {
    if (effShankLen <= 0) {
      rodBoreDiameter = 0;
    } else if (10 > effShankD - 2.4 && effShankD - 2.4 >= 2) {
      rodBoreDiameter = Math.max(2, Math.min(10, Number((effShankD * 0.65).toFixed(4)), Number((effShankD - 2.4).toFixed(4))));
    }
  }
  const effRodD = rodBoreDiameter ?? 10;
  const maxRodDepth = effShankLen + (forkLength - slotDepth) - 2;
  if (rodBoreDepth === undefined && effRodD > 0 && 14 > maxRodDepth && maxRodDepth >= 3) {
    rodBoreDepth = Math.max(3, Math.min(14, Number((maxRodDepth * 0.85).toFixed(4))));
  }
  const axis = parseAxisOpt(kv.axis, 'clevis_fork');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'clevis_fork rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'clevis_fork at', scope);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'clevis-fork',
    forkLength,
    forkWidth,
    forkHeight,
    slotWidth,
    slotDepth,
    ...(pinBoreDiameter !== undefined ? { pinBoreDiameter } : {}),
    ...(shankDiameter !== undefined ? { shankDiameter } : {}),
    ...(shankLength !== undefined ? { shankLength } : {}),
    ...(rodBoreDiameter !== undefined ? { rodBoreDiameter } : {}),
    ...(rodBoreDepth !== undefined ? { rodBoreDepth } : {}),
    ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitRodEnd(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_ROD_END_KEYS, 'rod_end');
  const styleRaw = kv.style !== undefined ? unquote(kv.style).toLowerCase() : 'male';
  if (styleRaw !== 'male' && styleRaw !== 'female') {
    throw new Error(`Invalid rod_end style "${styleRaw}" (expected male | female)`);
  }
  const boreDiameter = reqLen(kv, 'bore', env, 'rod_end bore');
  const ballWidth = reqLen(kv, 'ball_w', env, 'rod_end ball_w');
  const headDiameter = reqLen(kv, 'head_d', env, 'rod_end head_d');
  const headThickness = reqLen(kv, 'head_t', env, 'rod_end head_t');
  const centerToEnd = reqLen(kv, 'len', env, 'rod_end len');
  const shankDiameter = reqLen(kv, 'shank_d', env, 'rod_end shank_d');
  const shankBoreDiameter = optLen(kv, 'shank_bore', env, 'rod_end shank_bore', true);
  const shankBoreDepth = optLen(kv, 'shank_depth', env, 'rod_end shank_depth', true);
  const wrenchFlat = optLen(kv, 'wrench', env, 'rod_end wrench', true);
  if (styleRaw === 'male' && (shankBoreDiameter !== undefined || shankBoreDepth !== undefined)) {
    throw new Error('rod_end shank_bore/shank_depth require style=female');
  }
  const axis = parseAxisOpt(kv.axis, 'rod_end');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'rod_end rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'rod_end at', scope);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'rod-end',
    shankStyle: styleRaw,
    boreDiameter,
    ballWidth,
    headDiameter,
    headThickness,
    centerToEnd,
    shankDiameter,
    ...(shankBoreDiameter !== undefined ? { shankBoreDiameter } : {}),
    ...(shankBoreDepth !== undefined ? { shankBoreDepth } : {}),
    ...(wrenchFlat !== undefined ? { wrenchFlat } : {}),
    ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitBellcrank(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BELLCRANK_KEYS, 'bellcrank');
  const arm1Length = reqLen(kv, 'arm1', env, 'bellcrank arm1');
  const arm2Length = reqLen(kv, 'arm2', env, 'bellcrank arm2');
  const thickness = reqLen(kv, 't', env, 'bellcrank t');
  const armAngle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'bellcrank angle') : undefined;
  if (armAngle !== undefined && (!Number.isFinite(armAngle) || armAngle < 60 || armAngle > 180)) {
    throw new Error(`bellcrank angle must be in [60, 180] degrees (got ${kv.angle})`);
  }
  const pivotOuterDiameter = optLen(kv, 'pivot_od', env, 'bellcrank pivot_od', false);
  const pivotBoreDiameter = optLen(kv, 'pivot_id', env, 'bellcrank pivot_id', true);
  const endOuterDiameter = optLen(kv, 'end_od', env, 'bellcrank end_od', false);
  const endBoreDiameter = optLen(kv, 'end_id', env, 'bellcrank end_id', true);
  const hubHeight = optLen(kv, 'hub_h', env, 'bellcrank hub_h', true);
  const slotLength = optLen(kv, 'slot_len', env, 'bellcrank slot_len', true);
  const slotWidth = optLen(kv, 'slot_w', env, 'bellcrank slot_w', true);
  const keywayWidth = optLen(kv, 'kw_w', env, 'bellcrank kw_w', true);
  const keywayDepth = optLen(kv, 'kw_d', env, 'bellcrank kw_d', true);
  if ((keywayWidth ?? 0) > 0 !== (keywayDepth ?? 0) > 0) {
    throw new Error('bellcrank keyway requires both kw_w > 0 and kw_d > 0');
  }
  const axis = parseAxisOpt(kv.axis, 'bellcrank');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'bellcrank rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'bellcrank at', scope);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'bellcrank',
    ...(armAngle !== undefined ? { armAngle } : {}),
    arm1Length,
    arm2Length,
    thickness,
    ...(pivotOuterDiameter !== undefined ? { pivotOuterDiameter } : {}),
    ...(pivotBoreDiameter !== undefined ? { pivotBoreDiameter } : {}),
    ...(endOuterDiameter !== undefined ? { endOuterDiameter } : {}),
    ...(endBoreDiameter !== undefined ? { endBoreDiameter } : {}),
    ...(hubHeight !== undefined ? { hubHeight } : {}),
    ...(slotLength !== undefined ? { slotLength } : {}),
    ...(slotWidth !== undefined ? { slotWidth } : {}),
    ...(keywayWidth !== undefined ? { keywayWidth } : {}),
    ...(keywayDepth !== undefined ? { keywayDepth } : {}),
    ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitTurnbuckle(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_TURNBUCKLE_KEYS, 'turnbuckle');
  const styleRaw = kv.style !== undefined ? unquote(kv.style).toLowerCase() : 'open-body';
  if (styleRaw !== 'open-body' && styleRaw !== 'hex-body') {
    throw new Error(`Invalid turnbuckle style "${styleRaw}" (expected open-body | hex-body)`);
  }
  const bodyLength = reqLen(kv, 'len', env, 'turnbuckle len');
  const bodyWidth = reqLen(kv, 'w', env, 'turnbuckle w');
  if (styleRaw === 'hex-body' && (kv.h !== undefined || kv.win_len !== undefined || kv.boss_d !== undefined || kv.boss_len !== undefined)) {
    throw new Error('turnbuckle hex-body does not accept h, win_len, boss_d, or boss_len');
  }
  const bodyHeight = optLen(kv, 'h', env, 'turnbuckle h', false);
  const windowLength = optLen(kv, 'win_len', env, 'turnbuckle win_len', false);
  const windowWidth = optLen(kv, 'win_w', env, 'turnbuckle win_w', true);
  const bossDiameter = optLen(kv, 'boss_d', env, 'turnbuckle boss_d', false);
  const bossLength = optLen(kv, 'boss_len', env, 'turnbuckle boss_len', true);
  const boreDiameter = optLen(kv, 'bore', env, 'turnbuckle bore', true);
  const axis = parseAxisOpt(kv.axis, 'turnbuckle');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'turnbuckle rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'turnbuckle at', scope);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nodeIdx = ctx.pushNode({
    kind: 'turnbuckle',
    style: styleRaw,
    bodyLength,
    bodyWidth,
    ...(bodyHeight !== undefined ? { bodyHeight } : {}),
    ...(windowLength !== undefined ? { windowLength } : {}),
    ...(windowWidth !== undefined ? { windowWidth } : {}),
    ...(bossDiameter !== undefined ? { bossDiameter } : {}),
    ...(bossLength !== undefined ? { bossLength } : {}),
    ...(boreDiameter !== undefined ? { boreDiameter } : {}),
    ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
  });
  const finalIdx = uprightOnly ? nodeIdx : applyAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function resolveGlandFaceName(
  body: SliceBody,
  glandKind: 'piston' | 'rod' | 'face',
  faceOptRaw: string | undefined,
  center: readonly [number, number, number] | undefined,
  targetId: string,
): string {
  const faces = body.mesh.faces;
  if (faceOptRaw !== undefined) {
    const req = unquote(faceOptRaw);
    const exact = faces.find((f) => f.name === req) ?? faces.find((f) => f.name?.replace(/#\d+$/, '') === req);
    if (exact?.name) return exact.name;
    const reqSuffix = req.replace(/^n\d+\./, '');
    const reqBaseSuffix = reqSuffix.replace(/#\d+$/, '');
    const bySuffix = faces.filter((f) => {
      if (!f.name) return false;
      const s = f.name.replace(/^n\d+\./, '');
      return s === reqSuffix || s.replace(/#\d+$/, '') === reqBaseSuffix;
    });
    const uniqueBases = new Set(bySuffix.map((f) => f.name!.replace(/#\d+$/, '')));
    if (uniqueBases.size === 1) return bySuffix[0].name!;
    throw new Error(`oring_gland could not find face "${req}" on "${targetId}"`);
  }
  if (glandKind === 'face') {
    const planes = faces.filter((f) => f.exact?.kind === 'plane' && Boolean(f.name));
    if (center) {
      const onPlane = planes.filter((f) => {
        const pl = f.exact as Extract<NonNullable<typeof f.exact>, { kind: 'plane' }>;
        return Math.abs(dot3([center[0] - pl.o[0], center[1] - pl.o[1], center[2] - pl.o[2]], pl.n)) <= 1e-4;
      });
      if (onPlane.length === 1) return onPlane[0].name!;
      if (onPlane.length > 1) {
        throw new Error(`oring_gland center matches ${onPlane.length} planar faces on "${targetId}"; specify face="<name>"`);
      }
    }
    throw new Error(`oring_gland type=face on "${targetId}" requires face="<planarFaceName>" (or center on a unique face)`);
  }
  const wantOut = glandKind === 'piston' ? 1 : -1;
  const uniqueBases = new Map<string, string>();
  for (const f of faces) {
    if (f.exact?.kind === 'cylinder' && f.exact.out === wantOut && f.name) {
      const base = f.name.replace(/#\d+$/, '');
      if (!uniqueBases.has(base)) uniqueBases.set(base, f.name);
    }
  }
  if (uniqueBases.size === 0) {
    throw new Error(`oring_gland type=${glandKind} target "${targetId}" has no ${glandKind === 'piston' ? 'outer cylindrical' : 'bore cylindrical'} face`);
  }
  if (uniqueBases.size === 1) return [...uniqueBases.values()][0];
  if (glandKind === 'rod') {
    const namedBores = [...uniqueBases.entries()].filter(([base]) => /\.bore$/.test(base));
    if (namedBores.length === 1) return namedBores[0][1];
  }
  throw new Error(
    `oring_gland type=${glandKind} target "${targetId}" has ${uniqueBases.size} matching faces; specify face="<name>" (${[...uniqueBases.keys()].join(', ')})`,
  );
}

function emitOringGland(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  oringRowsMap: Map<string, BarocadOringRow>,
): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error('oring_gland requires a target body identifier');
  const targetId = m[1];
  let rest = m[2].trim();
  let trailingAlias = targetId;
  const asTrailing = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) {
    trailingAlias = asTrailing[1];
    rest = rest.slice(0, asTrailing.index).trim();
  }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_ORING_GLAND_KEYS, 'oring_gland');
  if (kv.as !== undefined && trailingAlias !== targetId) {
    throw new Error('Specify oring_gland alias either with trailing "as <id>" or "as=<id>", not both');
  }
  const outId = kv.as !== undefined ? unquote(kv.as) : trailingAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(outId)) {
    throw new Error(`Invalid oring_gland alias identifier "${outId}"`);
  }
  if (outId !== targetId && localBodies.has(outId)) {
    throw new Error(`Duplicate body identifier "${outId}" in the same scope`);
  }
  const targetRec = localBodies.get(targetId);
  if (!targetRec) throw new Error(`Unknown body "${targetId}" in oring_gland`);
  const glandRaw = kv.type !== undefined ? unquote(kv.type).toLowerCase() : '';
  if (glandRaw !== 'piston' && glandRaw !== 'rod' && glandRaw !== 'face') {
    throw new Error(`oring_gland requires type=piston|rod|face (got "${kv.type ?? ''}")`);
  }
  const hasInlineRing = kv.ring_id !== undefined || kv.ring_cs !== undefined || kv.dash !== undefined;
  let row: BarocadOringRow;
  if (!hasInlineRing) {
    if (!kv.ring) throw new Error('oring_gland requires either ring_id=<mm> ring_cs=<mm> or ring="<rowId>"');
    const rowId = unquote(kv.ring);
    const existing = oringRowsMap.get(rowId);
    if (!existing) throw new Error(`Unknown O-ring row "${rowId}"`);
    if (kv.source !== undefined) throw new Error('oring_gland source= cannot be combined when reusing ring="<id>" without inline dimensions');
    row = existing;
  } else {
    const insideDiameter = reqLen(kv, 'ring_id', env, 'oring_gland ring_id');
    const crossSection = reqLen(kv, 'ring_cs', env, 'oring_gland ring_cs');
    const dash = kv.dash !== undefined ? unquote(kv.dash) : undefined;
    const source = kv.source !== undefined ? unquote(kv.source) : undefined;
    const rowId = kv.ring !== undefined
      ? unquote(kv.ring)
      : `oring_${targetId}_${Math.round(insideDiameter * 100)}x${Math.round(crossSection * 100)}`;
    row = registerOrVerifyOringRow(oringRowsMap, {
      id: rowId,
      ...(dash ? { dash } : {}),
      insideDiameter,
      crossSection,
      ...(source ? { source } : { estimate: true }),
    });
  }
  const diameter = reqLen(kv, 'd', env, 'oring_gland d');
  const width = reqLen(kv, 'w', env, 'oring_gland w');
  let at: number | undefined;
  let seal: number | undefined;
  let depth: number | undefined;
  let center: [number, number, number] | undefined;
  if (glandRaw === 'face') {
    if (kv.at !== undefined || kv.seal !== undefined) {
      throw new Error('oring_gland type=face does not accept at= or seal=; use depth= and center=[x,y,z]');
    }
    depth = reqLen(kv, 'depth', env, 'oring_gland depth');
    if (kv.center === undefined) throw new Error('oring_gland type=face requires center=[x,y,z]');
    center = parseVec3(kv.center, env, [0, 0, 0], 'length', 'oring_gland center');
  } else {
    if (kv.depth !== undefined || kv.center !== undefined) {
      throw new Error(`oring_gland type=${glandRaw} does not accept depth= or center=; use at= and seal=`);
    }
    at = optLen(kv, 'at', env, 'oring_gland at', true);
    if (at === undefined) throw new Error(`oring_gland type=${glandRaw} requires at=<mm> (position along cylindrical face)`);
    seal = reqLen(kv, 'seal', env, 'oring_gland seal');
  }
  const sealClass = kv.seal_class !== undefined ? unquote(kv.seal_class) : undefined;
  const grooveClass = kv.groove_class !== undefined ? unquote(kv.groove_class) : undefined;
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`oring_gland cannot inspect target "${targetId}": ${slice.errorMessage}`);
  const face = resolveGlandFaceName(slice.body, glandRaw, kv.face, center, targetId);
  const gIdx = ctx.pushNode({
    kind: 'oring-gland',
    parent: { node: targetRec.nodeIdx, side: 'solid' },
    face,
    gland: glandRaw,
    ring: row.id,
    diameter,
    width,
    ...(at !== undefined ? { at } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(center ? { center } : {}),
    ...(seal !== undefined ? { seal } : {}),
    ...(sealClass ? { sealClass } : {}),
    ...(grooveClass ? { grooveClass } : {}),
  });
  if (outId === targetId) {
    targetRec.nodeIdx = gIdx;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, {
      nodeIdx: gIdx,
      rootIdx: gIdx,
      consumed: false,
      color: targetRec.color,
      material: targetRec.material,
    });
  }
}

export function tryEmitLinkageOrSealStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  oringRowsMap: Map<string, BarocadOringRow>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^clevis_fork\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitClevisFork(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^rod_end\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitRodEnd(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^bellcrank\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitBellcrank(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^turnbuckle\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitTurnbuckle(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^oring_gland\s+(.+)$/i))) {
    emitOringGland(m[1], env, ctx, localBodies, oringRowsMap);
    return true;
  }
  return false;
}
