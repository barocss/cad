import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import { parseCommandHead, type ParsedCommandHead } from './astDispatch.js';
import {
  assertAllowedKvKeys,
  composeAffine,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

export type BarocadRingRow = NonNullable<StudioDoc['rings']>['rows'][number];

export function collectRingsForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  ringRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!ringRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) if (n.kind === 'retaining-ring' && n.row) ids.add(n.row);
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(ringRows)) {
    for (const row of ringRows as readonly T[]) if (ids.has(row.id)) rows.push(row);
  } else {
    const mapRows = ringRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}

type Kv = Record<string, string>;
type Env = Readonly<Record<string, number>>;
type Axis = 'x' | 'y' | 'z';

const PLACE_KEYS = ['axis', 'at', 'rot', 'color', 'material'] as const;
const ks = (fields: readonly string[]): ReadonlySet<string> => new Set([...fields, ...PLACE_KEYS]);

const VALID_KEYS = {
  internal_gear: ks(['teeth', 'n', 'module', 'm', 'face', 'rim', 'od', 'rim_t', 'helix_angle', 'hand', 'pressure_angle', 'profile_shift', 'reduction', 'cutter_teeth', 'cutter_shift', 'cutter_tip_r']),
  pipe_flange: ks(['style', 'od', 't', 'bore', 'bcd', 'bolt_count', 'bolt_d', 'rf_d', 'rf_h', 'hub', 'hub_d', 'hub_h', 'neck_d']),
  lobed_knob: ks(['od', 'grip_h', 'lobes', 'scallop_r', 'scallop_d', 'hub_d', 'hub_h', 'bore', 'bore_depth', 'pocket_side', 'hex_af', 'hex_depth', 'top_chamfer']),
  ratchet_wheel: ks(['od', 'teeth', 'tooth_d', 't', 'tip_land', 'rake', 'hand', 'hub_d', 'hub_h', 'bore', 'kw_w', 'kw_d']),
  geneva_wheel: ks(['slots', 'center_dist', 'pin_d', 'clearance', 't', 'lock_r', 'hub_d', 'hub_h', 'bore', 'kw_w', 'kw_d']),
  handwheel: ks(['od', 'rim_d', 'spokes', 'spoke_w', 'spoke_t', 'hub_d', 'hub_h', 'bore', 'kw_w', 'kw_d', 'handle_h', 'handle_d']),
  eye_bolt: ks(['style', 'eye_id', 'ring_d', 'shoulder_d', 'shoulder_h', 'shank_d', 'shank_len', 'bore', 'bore_depth']),
  shaft_collar: ks(['style', 'bore', 'od', 'w', 'chamfer', 'screw_d', 'screw_count', 'slit_w']),
  t_slot_nut: ks(['style', 'flange_w', 'flange_t', 'neck_w', 'neck_h', 'len', 'bore', 'bore_depth', 'neck_bevel']),
  pillow_block: ks(['bore', 'housing_od', 'center_h', 'housing_w', 'base_len', 'base_w', 'base_t', 'bolt_spacing', 'bolt_d', 'slot_len', 'grease_h']),
  wing_nut: ks(['bore', 'bore_depth', 'hub_d', 'hub_h', 'flange_d', 'flange_h', 'wing_span', 'wing_h', 'wing_t', 'wing_tip_r']),
  retaining_ring: new Set(['shaft', 'groove', 't', 'od', 'row', 'shaft_d', 'groove_d', 'groove_w', 'source', 'at', 'rot', 'color', 'material']),
  pin: new Set(['shaft', 'hole', 'd', 'len', 'fit', 'at', 'rot', 'color', 'material']),
  oring: new Set(['gland', 'at', 'rot', 'color', 'material']),
} as const;

const unquote = (raw: string): string => (parseQuotedString(raw) ?? raw).trim();

function parseAxis(raw: string | undefined, name: string): Axis {
  if (raw === undefined) return 'z';
  const c = unquote(raw).toLowerCase();
  if (c === 'x' || c === 'y' || c === 'z') return c;
  throw new Error(`Invalid ${name} axis "${raw}" (expected x | y | z)`);
}

function reqLen(kv: Kv, key: string, env: Env, name: string): number {
  if (kv[key] === undefined) throw new Error(`${name} ${key} is required (${key}=<mm>)`);
  const v = evalLengthExpr(kv[key], env, `${name} ${key}`);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} ${key} must be > 0 mm (got ${kv[key]})`);
  return v;
}

function optLen(kv: Kv, key: string, env: Env, name: string, allowZero = true): number | undefined {
  if (kv[key] === undefined) return undefined;
  const v = evalLengthExpr(kv[key], env, `${name} ${key}`);
  if (!Number.isFinite(v) || (allowZero ? v < 0 : v <= 0)) {
    throw new Error(`${name} ${key} must be ${allowZero ? '>= 0' : '> 0'} mm (got ${kv[key]})`);
  }
  return v;
}

function parseIntRange(raw: string, label: string, minVal: number, maxVal: number, env: Env): number {
  const v = evalScalarExpr(raw, env, label);
  const rounded = Math.round(v);
  if (!Number.isFinite(v) || Math.abs(v - rounded) > 1e-6 || rounded < minVal || rounded > maxVal) {
    throw new Error(`${label} must be an integer in [${minVal}, ${maxVal}] (got ${raw})`);
  }
  return rounded;
}

function parseEnum<T extends string>(raw: string | undefined, allowed: readonly T[], dflt: T, label: string): T {
  if (raw === undefined) return dflt;
  const v = unquote(raw).toLowerCase() as T;
  if (allowed.includes(v)) return v;
  throw new Error(`Invalid ${label} "${raw}" (expected ${allowed.join(' | ')})`);
}

function assertKeywayPair(kv: Kv, kwW: number | undefined, kwD: number | undefined, name: string): void {
  if (kv.kw_w !== undefined || kv.kw_d !== undefined) {
    if ((kwW ?? 0) > 0 !== (kwD ?? 0) > 0) throw new Error(`${name} keyway requires both kw_w > 0 and kw_d > 0`);
  }
}

function prepareBody(
  name: keyof typeof VALID_KEYS,
  id: string,
  rest: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): Kv {
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_KEYS[name], name);
  return kv;
}

function emitPlacedNode(
  id: string,
  name: string,
  kv: Kv,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  buildNode: (upright: { center?: [number, number]; from?: number; rotation?: number }, at: [number, number, number], rot: [number, number, number], uprightOnly: boolean) => ModelNode,
): void {
  const axis = parseAxis(kv.axis, name);
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], `${name} rot`);
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', `${name} at`);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const upright = uprightOnly
    ? {
        ...(Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9 ? { center: [at[0], at[1]] as [number, number] } : {}),
        ...(Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
        ...(Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
      }
    : {};
  const nodeIdx = ctx.pushNode(buildNode(upright, at, rot, uprightOnly));
  let finalIdx = nodeIdx;
  if (!uprightOnly) {
    const axisRot: [number, number, number] = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
    const afterAxis = axis === 'z' ? nodeIdx : ctx.applyTransforms(nodeIdx, axisRot, [0, 0, 0]);
    finalIdx = ctx.applyTransforms(afterAxis, rot, at);
  }
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function emitRefLinkedNode(
  id: string,
  name: string,
  kv: Kv,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  node: ModelNode,
  preTransform?: { readonly rot: [number, number, number]; readonly at: [number, number, number] },
): void {
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], `${name} rot`);
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', `${name} at`);
  const nodeIdx = ctx.pushNode(node);
  const afterBase = preTransform ? ctx.applyTransforms(nodeIdx, preTransform.rot, preTransform.at) : nodeIdx;
  const finalIdx = ctx.applyTransforms(afterBase, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
}

function optNum(val: number | undefined, key: string): Record<string, number> {
  return val !== undefined ? { [key]: val } : {};
}

function registerOrVerifyRingRow(ringRowsMap: Map<string, BarocadRingRow>, row: BarocadRingRow): BarocadRingRow {
  const existing = ringRowsMap.get(row.id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(row)) {
      throw new Error(`Retaining ring row "${row.id}" is already defined with different dimensions`);
    }
    return existing;
  }
  ringRowsMap.set(row.id, row);
  return row;
}

function unwrapOringGlandChain(
  nodes: readonly ModelNode[],
  startIdx: number,
): { glandIdx: number; rot: [number, number, number]; at: [number, number, number] } | null {
  const chain: ModelNode[] = [];
  const seen = new Set<number>();
  let cur = startIdx;
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return null;
    if (n.kind === 'oring-gland') {
      let rot: [number, number, number] = [0, 0, 0];
      let at: [number, number, number] = [0, 0, 0];
      for (let k = chain.length - 1; k >= 0; k--) {
        const w = chain[k];
        if (w.kind === 'translate') {
          const [dx, dy, dz] = w.offset.map((v) => (typeof v === 'number' ? v : NaN));
          if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return null;
          at = [at[0] + dx, at[1] + dy, at[2] + dz];
        } else if (w.kind === 'rotate' && !w.axisVector) {
          if (typeof w.angle !== 'number' || !Number.isFinite(w.angle)) return null;
          if (w.pivot && w.pivot.some((v) => typeof v !== 'number' || Math.abs(v) > 1e-6)) return null;
          const stepRot: [number, number, number] = w.axis === 'x' ? [w.angle, 0, 0] : w.axis === 'y' ? [0, w.angle, 0] : [0, 0, w.angle];
          const c = composeAffine(stepRot, [0, 0, 0], rot, at);
          rot = c.rot;
          at = c.at;
        } else {
          return null;
        }
      }
      return { glandIdx: cur, rot, at };
    }
    if ((n.kind === 'translate' || n.kind === 'rotate') && n.parent.side === 'solid') {
      chain.push(n);
      cur = n.parent.node;
      continue;
    }
    return null;
  }
  return null;
}

function buildInternalGear(kv: Kv, env: Env): (u: { from?: number; rotation?: number }, at: [number, number, number], rot: [number, number, number], uprightOnly: boolean) => ModelNode {
  const teethRaw = kv.teeth ?? kv.n;
  const modRaw = kv.module ?? kv.m;
  if (teethRaw === undefined) throw new Error('internal_gear requires teeth=<N>');
  if (modRaw === undefined) throw new Error('internal_gear requires module=<mm>');
  const teeth = parseIntRange(teethRaw, 'internal_gear teeth', 6, 400, env);
  const mod = evalLengthExpr(modRaw, env, 'internal_gear module');
  if (!Number.isFinite(mod) || mod <= 0 || mod > 100) {
    throw new Error(`internal_gear module must be in (0, 100] mm (got ${modRaw})`);
  }
  const faceWidth = reqLen(kv, 'face', env, 'internal_gear');
  const rimKeys = ['rim', 'od', 'rim_t'].filter((k) => kv[k] !== undefined);
  if (rimKeys.length === 0) throw new Error('internal_gear requires rim=<od> (or od=<od> or rim_t=<wall>)');
  if (rimKeys.length > 1) throw new Error(`internal_gear cannot combine ${rimKeys.join(' and ')}`);
  const helixAngle = kv.helix_angle !== undefined ? evalAngleExpr(kv.helix_angle, env, 'internal_gear helix_angle') : 0;
  if (!Number.isFinite(helixAngle) || Math.abs(helixAngle) >= 60) {
    throw new Error(`internal_gear helix_angle must be in (-60, 60) degrees (got ${kv.helix_angle})`);
  }
  const helical = Math.abs(helixAngle) > 1e-9;
  if (kv.hand !== undefined && !helical) throw new Error('internal_gear hand= requires non-zero helix_angle=');
  const hand = helical ? parseEnum(kv.hand, ['right', 'left'] as const, 'right', 'internal_gear hand') : undefined;
  const pressureAngle = kv.pressure_angle !== undefined ? evalAngleExpr(kv.pressure_angle, env, 'internal_gear pressure_angle') : undefined;
  if (pressureAngle !== undefined && (!Number.isFinite(pressureAngle) || pressureAngle < 12 || pressureAngle > 35)) {
    throw new Error(`internal_gear pressure_angle must be in [12, 35] degrees (got ${kv.pressure_angle})`);
  }
  const profileShift = kv.profile_shift !== undefined ? evalScalarExpr(kv.profile_shift, env, 'internal_gear profile_shift') : undefined;
  if (profileShift !== undefined && (!Number.isFinite(profileShift) || profileShift < -0.5 || profileShift > 0.75)) {
    throw new Error(`internal_gear profile_shift must be in [-0.5, 0.75] (got ${kv.profile_shift})`);
  }
  let rim: number;
  if (kv.rim_t !== undefined) {
    const rimT = reqLen(kv, 'rim_t', env, 'internal_gear');
    if (rimT < mod) throw new Error(`internal_gear rim_t (${rimT} mm) must be at least module (${mod} mm) beyond the root circle`);
    const mt = helical ? mod / Math.cos((helixAngle * Math.PI) / 180) : mod;
    const rf = (mt * teeth) / 2 + (1.25 + (profileShift ?? 0)) * mod;
    rim = Math.ceil(2 * (rf + rimT) * 1e6) / 1e6;
  } else {
    rim = reqLen(kv, kv.od !== undefined ? 'od' : 'rim', env, 'internal_gear');
  }
  const thicknessReduction = optLen(kv, 'reduction', env, 'internal_gear', true);
  let cutter: { teeth: number; shift?: number; tipRadius?: number } | undefined;
  if (kv.cutter_teeth !== undefined || kv.cutter_shift !== undefined || kv.cutter_tip_r !== undefined) {
    if (helical) throw new Error('internal_gear shaper-cut cutter_* options are supported on straight rings only');
    if (kv.cutter_teeth === undefined) throw new Error('internal_gear cutter_shift/cutter_tip_r require cutter_teeth=<N>');
    const cutterTeeth = parseIntRange(kv.cutter_teeth, 'internal_gear cutter_teeth', 6, 400, env);
    const cutterShift = kv.cutter_shift !== undefined ? evalScalarExpr(kv.cutter_shift, env, 'internal_gear cutter_shift') : undefined;
    if (cutterShift !== undefined && !Number.isFinite(cutterShift)) throw new Error('internal_gear cutter_shift must be finite');
    const cutterTipRadius = optLen(kv, 'cutter_tip_r', env, 'internal_gear', false);
    cutter = { teeth: cutterTeeth, ...optNum(cutterShift, 'shift'), ...optNum(cutterTipRadius, 'tipRadius') };
  }
  return (_u, at, rot, uprightOnly) => ({
    kind: 'internal-gear',
    module: mod,
    ...(helical ? { helixAngle, hand: hand ?? 'right' } : {}),
    teeth,
    faceWidth,
    rim,
    ...optNum(pressureAngle, 'pressureAngle'),
    ...optNum(profileShift, 'profileShift'),
    ...(thicknessReduction !== undefined && thicknessReduction > 0 ? { thicknessReduction } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: cutter ? 'internal-gear@1' : 'internal-gear@0',
    ...(cutter ? { cutter } : {}),
  });
}

const RETAINING_HARDWARE_VERBS: ReadonlySet<string> = new Set([
  'internal_gear', 'pipe_flange', 'lobed_knob', 'ratchet_wheel', 'geneva_wheel',
  'handwheel', 'eye_bolt', 'shaft_collar', 't_slot_nut', 'pillow_block',
  'wing_nut', 'retaining_ring', 'pin', 'oring',
]);

export function tryEmitRetainingHardwareStatement(
  text: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  ringRowsMap: Map<string, BarocadRingRow>,
  head: ParsedCommandHead = parseCommandHead(text),
): boolean {
  if (head.id === undefined || !RETAINING_HARDWARE_VERBS.has(head.verb)) return false;
  const cmd = head.verb as keyof typeof VALID_KEYS;
  const id = head.id;
  const kv = prepareBody(cmd, id, head.afterId ?? '', localBodies);

  if (cmd === 'internal_gear') {
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, buildInternalGear(kv, env));
    return true;
  }
  if (cmd === 'pipe_flange') {
    const style = parseEnum(kv.style, ['slip-on', 'weld-neck', 'blind'] as const, 'slip-on', 'pipe_flange style');
    if (style === 'blind' && (kv.bore !== undefined || kv.hub !== undefined || kv.hub_d !== undefined || kv.hub_h !== undefined)) {
      throw new Error('pipe_flange bore/hub/hub_d/hub_h are not applicable to style=blind');
    }
    const hasHubOpt = kv.hub !== undefined ? parseStrictBool(kv.hub, 'pipe_flange hub', true) : undefined;
    if (hasHubOpt === false && style === 'weld-neck') {
      throw new Error('pipe_flange hub=false is not applicable to style=weld-neck');
    }
    const outerDiameter = reqLen(kv, 'od', env, cmd);
    const flangeThickness = reqLen(kv, 't', env, cmd);
    const boltCircleDiameter = reqLen(kv, 'bcd', env, cmd);
    const boltHoleDiameter = reqLen(kv, 'bolt_d', env, cmd);
    const boltCount = kv.bolt_count !== undefined ? parseIntRange(kv.bolt_count, 'pipe_flange bolt_count', 1, 128, env) : undefined;
    const boreDiameter = optLen(kv, 'bore', env, cmd, style === 'blind');
    const raisedFaceDiameter = optLen(kv, 'rf_d', env, cmd, true);
    const raisedFaceHeight = optLen(kv, 'rf_h', env, cmd, true);
    const parsedHubHeight = optLen(kv, 'hub_h', env, cmd, style !== 'weld-neck');
    if (hasHubOpt === false && parsedHubHeight !== undefined && parsedHubHeight > 1e-6) {
      throw new Error('pipe_flange hub=false cannot be combined with positive hub_h');
    }
    if (hasHubOpt === false && kv.hub_d !== undefined) {
      throw new Error('pipe_flange hub=false cannot be combined with hub_d');
    }
    const hubHeight = hasHubOpt === false ? 0 : parsedHubHeight;
    const hubDiameter = optLen(kv, 'hub_d', env, cmd, style === 'blind' || hubHeight === 0);
    const neckDiameter = optLen(kv, 'neck_d', env, cmd, false);
    // Upfront geometric clearance validation matching `pipe-flange` kernel defaults so errors report
    // exact line, body ID, computed hubDiameter, and actionable bcd/hub_d bounds instead of raw [n0].
    const effBoltCount = boltCount ?? 6;
    if (outerDiameter < 20) throw new Error(`pipe_flange "${id}": od (${outerDiameter} mm) must be at least 20 mm`);
    if (flangeThickness < 2) throw new Error(`pipe_flange "${id}": t (${flangeThickness} mm) must be at least 2 mm`);
    if (effBoltCount < 3 || effBoltCount > 16) {
      throw new Error(`pipe_flange "${id}": bolt_count (${effBoltCount}) must be an integer between 3 and 16`);
    }
    if (boltHoleDiameter < 2) throw new Error(`pipe_flange "${id}": bolt_d (${boltHoleDiameter} mm) must be at least 2 mm`);
    const rOD = outerDiameter / 2;
    const rPCD = boltCircleDiameter / 2;
    const rBolt = boltHoleDiameter / 2;
    if (!(rPCD + rBolt <= rOD - 1.5)) {
      const minOd = Number((boltCircleDiameter + boltHoleDiameter + 3.0).toFixed(3));
      throw new Error(
        `pipe_flange "${id}": bcd (${boltCircleDiameter} mm) + bolt_d (${boltHoleDiameter} mm) leaves less than 1.5 mm outer rim on od=${outerDiameter} mm (need od >= ${minOd} mm or smaller bcd)`,
      );
    }
    const chord = 2 * rPCD * Math.sin(Math.PI / effBoltCount);
    if (!(chord >= boltHoleDiameter + 1.5)) {
      throw new Error(
        `pipe_flange "${id}": ${effBoltCount} bolt holes (bolt_d=${boltHoleDiameter} mm) crowd along bcd=${boltCircleDiameter} mm (chord ${chord.toFixed(2)} mm < ${(boltHoleDiameter + 1.5).toFixed(2)} mm)`,
      );
    }
    const hasRF = (raisedFaceHeight ?? 0) > 1e-4 && (raisedFaceDiameter ?? 0) > 1e-4;
    if (hasRF && !((raisedFaceDiameter! / 2) <= rPCD - rBolt - 1.0)) {
      const minBcd = Number((raisedFaceDiameter! + boltHoleDiameter + 2.0).toFixed(3));
      throw new Error(
        `pipe_flange "${id}": rf_d (${raisedFaceDiameter} mm) encroaches on bolt holes (bcd=${boltCircleDiameter} mm, bolt_d=${boltHoleDiameter} mm); increase bcd >= ${minBcd} mm or reduce rf_d`,
      );
    }
    if (style !== 'blind') {
      const effBore = boreDiameter ?? 35;
      const effHubD = hubDiameter ?? effBore + 18;
      const effHubH = hubHeight ?? 14;
      const isFlatSlipOn = style === 'slip-on' && effHubH >= 0 && effHubH <= 1e-4;
      if (effBore < 4) throw new Error(`pipe_flange "${id}": bore (${effBore} mm) must be at least 4 mm`);
      if (hasRF && !(raisedFaceDiameter! >= effBore + 3)) {
        throw new Error(`pipe_flange "${id}": rf_d (${raisedFaceDiameter} mm) must exceed bore (${effBore} mm) by at least 3 mm`);
      }
      if (!isFlatSlipOn) {
        if (!(effHubD >= effBore + 4)) {
          throw new Error(`pipe_flange "${id}": hubDiameter (${effHubD} mm) must exceed bore (${effBore} mm) by at least 4 mm`);
        }
        if (!(effHubD / 2 <= rPCD - rBolt - 1.0)) {
          const minBcd = Number((effHubD + boltHoleDiameter + 2.0).toFixed(3));
          const maxHubD = Number((boltCircleDiameter - boltHoleDiameter - 2.0).toFixed(3));
          const hubNote = hubDiameter === undefined ? ` (default bore + 18 mm)` : '';
          const hubHint = maxHubD >= effBore + 4
            ? ` or set hub_d in [${Number((effBore + 4).toFixed(3))}, ${maxHubD}] mm`
            : ' or reduce bore/bolt_d';
          throw new Error(
            `pipe_flange "${id}": hubDiameter=${effHubD} mm${hubNote} must clear inner edge of bolt holes by at least 1 mm (bcd=${boltCircleDiameter} mm, bolt_d=${boltHoleDiameter} mm); minimum recommended bcd >= ${minBcd} mm${hubHint}`,
          );
        }
        if (effHubH < 2) {
          throw new Error(
            style === 'slip-on'
              ? `pipe_flange "${id}": hubHeight must be 0 (flat) or at least 2 mm (got ${effHubH} mm)`
              : `pipe_flange "${id}": hubHeight must be at least 2 mm (got ${effHubH} mm)`,
          );
        }
        if (style === 'weld-neck' && neckDiameter !== undefined && (neckDiameter < effBore + 3 || neckDiameter > effHubD)) {
          throw new Error(
            `pipe_flange "${id}": weld-neck neck_d (${neckDiameter} mm) must lie between bore + 3 mm (${effBore + 3} mm) and hubDiameter (${effHubD} mm)`,
          );
        }
      }
    }
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'pipe-flange', ...(style !== 'slip-on' ? { style } : {}), outerDiameter, flangeThickness,
      ...optNum(boreDiameter, 'boreDiameter'), boltCircleDiameter, ...optNum(boltCount, 'boltCount'),
      boltHoleDiameter, ...optNum(raisedFaceDiameter, 'raisedFaceDiameter'), ...optNum(raisedFaceHeight, 'raisedFaceHeight'),
      ...optNum(hubDiameter, 'hubDiameter'), ...optNum(hubHeight, 'hubHeight'), ...optNum(neckDiameter, 'neckDiameter'), ...u,
    }));
    return true;
  }
  if (cmd === 'lobed_knob') {
    const outerDiameter = reqLen(kv, 'od', env, cmd);
    const gripHeight = reqLen(kv, 'grip_h', env, cmd);
    const lobeCount = kv.lobes !== undefined ? parseIntRange(kv.lobes, 'lobed_knob lobes', 2, 64, env) : undefined;
    const scallopRadius = optLen(kv, 'scallop_r', env, cmd, false);
    const scallopDepth = optLen(kv, 'scallop_d', env, cmd, false);
    const hubDiameter = optLen(kv, 'hub_d', env, cmd, true);
    const hubHeight = optLen(kv, 'hub_h', env, cmd, true);
    const boreDiameter = optLen(kv, 'bore', env, cmd, true);
    const boreDepth = optLen(kv, 'bore_depth', env, cmd, true);
    const pocketSide = kv.pocket_side !== undefined ? parseEnum(kv.pocket_side, ['top', 'bottom', 'none'] as const, 'top', 'lobed_knob pocket_side') : undefined;
    const hexAcrossFlats = optLen(kv, 'hex_af', env, cmd, true);
    const hexDepth = optLen(kv, 'hex_depth', env, cmd, true);
    const topChamfer = optLen(kv, 'top_chamfer', env, cmd, true);
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'lobed-knob', outerDiameter, gripHeight, ...optNum(lobeCount, 'lobeCount'),
      ...optNum(scallopRadius, 'scallopRadius'), ...optNum(scallopDepth, 'scallopDepth'),
      ...optNum(hubDiameter, 'hubDiameter'), ...optNum(hubHeight, 'hubHeight'),
      ...optNum(boreDiameter, 'boreDiameter'), ...optNum(boreDepth, 'boreDepth'),
      ...(pocketSide !== undefined ? { pocketSide } : {}),
      ...optNum(hexAcrossFlats, 'hexAcrossFlats'), ...optNum(hexDepth, 'hexDepth'), ...optNum(topChamfer, 'topChamfer'), ...u,
    }));
    return true;
  }
  if (cmd === 'ratchet_wheel') {
    const outerDiameter = reqLen(kv, 'od', env, cmd);
    const toothDepth = reqLen(kv, 'tooth_d', env, cmd);
    const thickness = reqLen(kv, 't', env, cmd);
    const toothCount = kv.teeth !== undefined ? parseIntRange(kv.teeth, 'ratchet_wheel teeth', 3, 200, env) : undefined;
    const tipLand = optLen(kv, 'tip_land', env, cmd, true);
    const rakeAngle = kv.rake !== undefined ? evalAngleExpr(kv.rake, env, 'ratchet_wheel rake') : undefined;
    if (rakeAngle !== undefined && (!Number.isFinite(rakeAngle) || rakeAngle < -45 || rakeAngle > 45)) {
      throw new Error(`ratchet_wheel rake must be in [-45, 45] degrees (got ${kv.rake})`);
    }
    const hand = kv.hand !== undefined ? parseEnum(kv.hand, ['ccw', 'cw'] as const, 'ccw', 'ratchet_wheel hand') : undefined;
    const hubDiameter = optLen(kv, 'hub_d', env, cmd, true);
    const hubHeight = optLen(kv, 'hub_h', env, cmd, true);
    const boreDiameter = optLen(kv, 'bore', env, cmd, true);
    const keywayWidth = optLen(kv, 'kw_w', env, cmd, true);
    const keywayDepth = optLen(kv, 'kw_d', env, cmd, true);
    assertKeywayPair(kv, keywayWidth, keywayDepth, cmd);
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'ratchet-wheel', outerDiameter, ...optNum(toothCount, 'toothCount'), toothDepth, thickness,
      ...optNum(tipLand, 'tipLand'), ...optNum(rakeAngle, 'rakeAngle'), ...(hand !== undefined ? { hand } : {}),
      ...optNum(hubDiameter, 'hubDiameter'), ...optNum(hubHeight, 'hubHeight'),
      ...optNum(boreDiameter, 'boreDiameter'), ...optNum(keywayWidth, 'keywayWidth'), ...optNum(keywayDepth, 'keywayDepth'), ...u,
    }));
    return true;
  }
  if (cmd === 'geneva_wheel') {
    if (kv.slots === undefined) throw new Error('geneva_wheel slots is required (slots=<N>)');
    const slotCount = parseIntRange(kv.slots, 'geneva_wheel slots', 3, 24, env);
    const centerDistance = reqLen(kv, 'center_dist', env, cmd);
    const pinDiameter = reqLen(kv, 'pin_d', env, cmd);
    const slotClearance = optLen(kv, 'clearance', env, cmd, true);
    const thickness = reqLen(kv, 't', env, cmd);
    const lockingRadius = optLen(kv, 'lock_r', env, cmd, true);
    const hubDiameter = optLen(kv, 'hub_d', env, cmd, true);
    const hubHeight = optLen(kv, 'hub_h', env, cmd, true);
    const boreDiameter = optLen(kv, 'bore', env, cmd, true);
    const keywayWidth = optLen(kv, 'kw_w', env, cmd, true);
    const keywayDepth = optLen(kv, 'kw_d', env, cmd, true);
    assertKeywayPair(kv, keywayWidth, keywayDepth, cmd);
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'geneva-wheel', slotCount, centerDistance, pinDiameter, ...optNum(slotClearance, 'slotClearance'), thickness,
      ...optNum(lockingRadius, 'lockingRadius'), ...optNum(hubDiameter, 'hubDiameter'), ...optNum(hubHeight, 'hubHeight'),
      ...optNum(boreDiameter, 'boreDiameter'), ...optNum(keywayWidth, 'keywayWidth'), ...optNum(keywayDepth, 'keywayDepth'), ...u,
    }));
    return true;
  }
  if (cmd === 'handwheel') {
    const outerDiameter = reqLen(kv, 'od', env, cmd);
    const rimDiameter = optLen(kv, 'rim_d', env, cmd, false);
    const spokeCount = kv.spokes !== undefined ? parseIntRange(kv.spokes, 'handwheel spokes', 2, 24, env) : undefined;
    const spokeWidth = optLen(kv, 'spoke_w', env, cmd, false);
    const spokeThickness = optLen(kv, 'spoke_t', env, cmd, false);
    const hubDiameter = optLen(kv, 'hub_d', env, cmd, false);
    const hubHeight = optLen(kv, 'hub_h', env, cmd, false);
    const boreDiameter = optLen(kv, 'bore', env, cmd, true);
    const keywayWidth = optLen(kv, 'kw_w', env, cmd, true);
    const keywayDepth = optLen(kv, 'kw_d', env, cmd, true);
    assertKeywayPair(kv, keywayWidth, keywayDepth, cmd);
    const handleHeight = optLen(kv, 'handle_h', env, cmd, true);
    const handleDiameter = optLen(kv, 'handle_d', env, cmd, true);
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'handwheel', outerDiameter, ...optNum(rimDiameter, 'rimDiameter'), ...optNum(spokeCount, 'spokeCount'),
      ...optNum(spokeWidth, 'spokeWidth'), ...optNum(spokeThickness, 'spokeThickness'),
      ...optNum(hubDiameter, 'hubDiameter'), ...optNum(hubHeight, 'hubHeight'),
      ...optNum(boreDiameter, 'boreDiameter'), ...optNum(keywayWidth, 'keywayWidth'), ...optNum(keywayDepth, 'keywayDepth'),
      ...optNum(handleHeight, 'handleHeight'), ...optNum(handleDiameter, 'handleDiameter'), ...u,
    }));
    return true;
  }
  if (cmd === 'eye_bolt') {
    const style = parseEnum(kv.style, ['bolt', 'nut'] as const, 'bolt', 'eye_bolt style');
    const eyeInnerDiameter = reqLen(kv, 'eye_id', env, cmd);
    const ringDiameter = reqLen(kv, 'ring_d', env, cmd);
    const shoulderDiameter = reqLen(kv, 'shoulder_d', env, cmd);
    const shoulderHeight = reqLen(kv, 'shoulder_h', env, cmd);
    if (style === 'bolt' && (kv.bore !== undefined || kv.bore_depth !== undefined)) throw new Error('eye_bolt bore/bore_depth require style=nut');
    if (style === 'nut' && (kv.shank_d !== undefined || kv.shank_len !== undefined)) throw new Error('eye_bolt shank_d/shank_len require style=bolt');
    const shankDiameter = optLen(kv, 'shank_d', env, cmd, style === 'nut');
    const shankLength = optLen(kv, 'shank_len', env, cmd, style === 'nut');
    const boreDiameter = optLen(kv, 'bore', env, cmd, style === 'bolt');
    const boreDepth = optLen(kv, 'bore_depth', env, cmd, style === 'bolt');
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'eye-bolt', ...(style !== 'bolt' ? { style } : {}), eyeInnerDiameter, ringDiameter, shoulderDiameter, shoulderHeight,
      ...optNum(shankDiameter, 'shankDiameter'), ...optNum(shankLength, 'shankLength'),
      ...optNum(boreDiameter, 'boreDiameter'), ...optNum(boreDepth, 'boreDepth'), ...u,
    }));
    return true;
  }
  if (cmd === 'shaft_collar') {
    const style = parseEnum(kv.style, ['set-screw', 'split-clamp'] as const, 'split-clamp', 'shaft_collar style');
    const boreDiameter = reqLen(kv, 'bore', env, cmd);
    const outerDiameter = reqLen(kv, 'od', env, cmd);
    const width = reqLen(kv, 'w', env, cmd);
    const chamfer = optLen(kv, 'chamfer', env, cmd, true);
    const screwDiameter = optLen(kv, 'screw_d', env, cmd, false);
    const screwCount = kv.screw_count !== undefined ? parseIntRange(kv.screw_count, 'shaft_collar screw_count', 1, 8, env) : undefined;
    if (style === 'set-screw' && kv.slit_w !== undefined) {
      throw new Error('shaft_collar slit_w requires style=split-clamp');
    }
    const slitWidth = optLen(kv, 'slit_w', env, cmd, style === 'set-screw');
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'shaft-collar', ...(style !== 'split-clamp' ? { style } : {}), boreDiameter, outerDiameter, width,
      ...optNum(chamfer, 'chamfer'), ...optNum(screwDiameter, 'screwDiameter'),
      ...optNum(screwCount, 'screwCount'), ...optNum(slitWidth, 'slitWidth'), ...u,
    }));
    return true;
  }
  if (cmd === 't_slot_nut') {
    const style = parseEnum(kv.style, ['din-508', 'extrusion'] as const, 'din-508', 't_slot_nut style');
    const flangeWidth = reqLen(kv, 'flange_w', env, cmd);
    const flangeThickness = reqLen(kv, 'flange_t', env, cmd);
    const neckWidth = reqLen(kv, 'neck_w', env, cmd);
    const neckHeight = reqLen(kv, 'neck_h', env, cmd);
    const length = reqLen(kv, 'len', env, cmd);
    const boreDiameter = optLen(kv, 'bore', env, cmd, true);
    const boreDepth = optLen(kv, 'bore_depth', env, cmd, true);
    const neckBevel = optLen(kv, 'neck_bevel', env, cmd, true);
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 't-slot-nut', ...(style !== 'din-508' ? { style } : {}), flangeWidth, flangeThickness, neckWidth, neckHeight, length,
      ...optNum(boreDiameter, 'boreDiameter'), ...optNum(boreDepth, 'boreDepth'), ...optNum(neckBevel, 'neckBevel'), ...u,
    }));
    return true;
  }
  if (cmd === 'pillow_block') {
    const boreDiameter = reqLen(kv, 'bore', env, cmd);
    const housingOuterDiameter = reqLen(kv, 'housing_od', env, cmd);
    const centerHeight = reqLen(kv, 'center_h', env, cmd);
    const housingWidth = reqLen(kv, 'housing_w', env, cmd);
    const baseLength = reqLen(kv, 'base_len', env, cmd);
    const baseWidth = reqLen(kv, 'base_w', env, cmd);
    const baseThickness = reqLen(kv, 'base_t', env, cmd);
    let boltSpacing = optLen(kv, 'bolt_spacing', env, cmd, false);
    let boltHoleDiameter = optLen(kv, 'bolt_d', env, cmd, true);
    let boltSlotLength = optLen(kv, 'slot_len', env, cmd, true);
    const greaseBossHeight = optLen(kv, 'grease_h', env, cmd, true);
    // Scale omitted bolt defaults proportionally to authored base/housing dimensions (#5867).
    if (boltHoleDiameter === undefined && 10 > baseWidth - 4 && baseWidth - 4 >= 2.5) {
      boltHoleDiameter = Math.max(2.5, Math.min(10, Number(((baseWidth - 4) * 0.8).toFixed(4))));
    }
    const effBoltD = boltHoleDiameter ?? 10;
    if (effBoltD > 0 && boltSpacing === undefined) {
      let effSlotLen = boltSlotLength ?? 6;
      let minBS = housingOuterDiameter + effBoltD + effSlotLen + 6;
      let maxBS = baseLength - effBoltD - effSlotLen - 6;
      if (minBS > maxBS && boltSlotLength === undefined) {
        effSlotLen = Math.max(0, Math.min(6, Number(((baseLength - housingOuterDiameter - 2 * effBoltD - 12) * 0.5).toFixed(4))));
        boltSlotLength = effSlotLen;
        minBS = housingOuterDiameter + effBoltD + effSlotLen + 6;
        maxBS = baseLength - effBoltD - effSlotLen - 6;
      }
      if ((90 < minBS || 90 > maxBS) && minBS <= maxBS) {
        boltSpacing = Number((0.5 * (minBS + maxBS)).toFixed(4));
      }
    }
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'pillow-block', boreDiameter, housingOuterDiameter, centerHeight, housingWidth, baseLength, baseWidth, baseThickness,
      ...optNum(boltSpacing, 'boltSpacing'), ...optNum(boltHoleDiameter, 'boltHoleDiameter'),
      ...optNum(boltSlotLength, 'boltSlotLength'), ...optNum(greaseBossHeight, 'greaseBossHeight'), ...u,
    }));
    return true;
  }
  if (cmd === 'wing_nut') {
    const boreDiameter = optLen(kv, 'bore', env, cmd, true);
    const boreDepth = optLen(kv, 'bore_depth', env, cmd, true);
    const hubDiameter = reqLen(kv, 'hub_d', env, cmd);
    const hubHeight = reqLen(kv, 'hub_h', env, cmd);
    const flangeDiameter = optLen(kv, 'flange_d', env, cmd, true);
    const flangeHeight = optLen(kv, 'flange_h', env, cmd, true);
    const wingSpan = reqLen(kv, 'wing_span', env, cmd);
    const wingHeight = reqLen(kv, 'wing_h', env, cmd);
    const wingThickness = reqLen(kv, 'wing_t', env, cmd);
    const wingTipRadius = optLen(kv, 'wing_tip_r', env, cmd, false);
    emitPlacedNode(id, cmd, kv, env, scope, ctx, localBodies, (u) => ({
      kind: 'wing-nut', ...optNum(boreDiameter, 'boreDiameter'), ...optNum(boreDepth, 'boreDepth'),
      hubDiameter, hubHeight, ...optNum(flangeDiameter, 'flangeDiameter'), ...optNum(flangeHeight, 'flangeHeight'),
      wingSpan, wingHeight, wingThickness, ...optNum(wingTipRadius, 'wingTipRadius'), ...u,
    }));
    return true;
  }
  if (cmd === 'retaining_ring') {
    if (kv.shaft === undefined) throw new Error('retaining_ring requires shaft=<shaftId>');
    const shaftName = unquote(kv.shaft);
    const shaftRec = localBodies.get(shaftName);
    if (!shaftRec || ctx.nodes[shaftRec.rootIdx]?.kind !== 'shaft') {
      throw new Error(`retaining_ring shaft "${shaftName}" must reference an earlier shaft in the same scope`);
    }
    if (kv.groove === undefined) throw new Error('retaining_ring requires groove=<1-based index>');
    const groove = parseIntRange(kv.groove, 'retaining_ring groove', 1, 128, env);
    const thickness = reqLen(kv, 't', env, cmd);
    const outerDiameter = reqLen(kv, 'od', env, cmd);
    let rowId: string | undefined;
    if (kv.shaft_d !== undefined || kv.groove_d !== undefined || kv.groove_w !== undefined || kv.source !== undefined) {
      const shaftDiameter = reqLen(kv, 'shaft_d', env, cmd);
      const grooveDiameter = reqLen(kv, 'groove_d', env, cmd);
      const grooveWidth = reqLen(kv, 'groove_w', env, cmd);
      const source = kv.source !== undefined ? unquote(kv.source) : undefined;
      if (kv.source !== undefined && !source) throw new Error('retaining_ring source= cannot be empty');
      rowId = kv.row !== undefined ? unquote(kv.row) : `ring_${id}`;
      registerOrVerifyRingRow(ringRowsMap, { id: rowId, shaftDiameter, grooveDiameter, grooveWidth, ...(source ? { source } : { estimate: true }) });
    } else if (kv.row !== undefined) {
      rowId = unquote(kv.row);
      if (!ringRowsMap.has(rowId)) throw new Error(`Unknown retaining ring row "${rowId}"`);
    }
    emitRefLinkedNode(id, cmd, kv, env, scope, ctx, localBodies, {
      kind: 'retaining-ring', shaft: shaftRec.nodeIdx, groove, thickness, outerDiameter, ...(rowId !== undefined ? { row: rowId } : {}),
    });
    return true;
  }
  if (cmd === 'pin') {
    if (kv.shaft === undefined) throw new Error('pin requires shaft=<shaftId>');
    const shaftName = unquote(kv.shaft);
    const shaftRec = localBodies.get(shaftName);
    if (!shaftRec || ctx.nodes[shaftRec.rootIdx]?.kind !== 'shaft') {
      throw new Error(`pin shaft "${shaftName}" must reference an earlier shaft in the same scope`);
    }
    if (kv.hole === undefined) throw new Error('pin requires hole=<1-based index>');
    const hole = parseIntRange(kv.hole, 'pin hole', 1, 128, env);
    const diameter = optLen(kv, 'd', env, cmd, false);
    const length = optLen(kv, 'len', env, cmd, false);
    const fit = parseStrictBool(kv.fit, 'fit', false);
    emitRefLinkedNode(id, cmd, kv, env, scope, ctx, localBodies, {
      kind: 'pin', shaft: shaftRec.nodeIdx, hole, ...optNum(diameter, 'diameter'), ...optNum(length, 'length'), ...(fit ? { fit: true } : {}),
    });
    return true;
  }
  if (kv.gland === undefined) throw new Error('oring requires gland=<oringGlandId>');
  const glandName = unquote(kv.gland);
  const glandRec = localBodies.get(glandName);
  if (!glandRec) throw new Error(`oring gland "${glandName}" must reference an earlier oring_gland in the same scope`);
  const unwrapped = unwrapOringGlandChain(ctx.nodes, glandRec.nodeIdx);
  if (!unwrapped) throw new Error(`oring gland "${glandName}" must reference an oring_gland body`);
  emitRefLinkedNode(id, cmd, kv, env, scope, ctx, localBodies, { kind: 'oring', gland: unwrapped.glandIdx }, { rot: unwrapped.rot, at: unwrapped.at });
  return true;
}
