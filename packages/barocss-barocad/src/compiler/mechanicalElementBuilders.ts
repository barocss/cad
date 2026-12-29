import { ISO_FASTENER_DIMS, type IsoFastenerDims, type LoopSegment, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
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
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';
import { tryEmitCotsHardwareStatement } from './cotsHardwareBuilders.js';
import { tryEmitModelingPrimitivesStatement } from './modelingPrimitivesMacros.js';

export type BarocadBearingRow = NonNullable<StudioDoc['bearings']>['rows'][number];

/** Nominal ISO 15:2017 single-row radial ball bearing envelopes (mm). */
export const STANDARD_BEARING_ROWS: Readonly<Record<string, BarocadBearingRow>> = Object.freeze({
  '608': Object.freeze({ id: '608', designation: '608', bore: 8, outside: 22, width: 7, chamfer: 0.3, daMin: 10, DaMax: 20, raMax: 0.3, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6000': Object.freeze({ id: '6000', designation: '6000', bore: 10, outside: 26, width: 8, chamfer: 0.3, daMin: 12, DaMax: 24, raMax: 0.3, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6001': Object.freeze({ id: '6001', designation: '6001', bore: 12, outside: 28, width: 8, chamfer: 0.3, daMin: 14, DaMax: 26, raMax: 0.3, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6002': Object.freeze({ id: '6002', designation: '6002', bore: 15, outside: 32, width: 9, chamfer: 0.3, daMin: 17, DaMax: 30, raMax: 0.3, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6003': Object.freeze({ id: '6003', designation: '6003', bore: 17, outside: 35, width: 10, chamfer: 0.3, daMin: 19, DaMax: 33, raMax: 0.3, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6004': Object.freeze({ id: '6004', designation: '6004', bore: 20, outside: 42, width: 12, chamfer: 0.6, daMin: 23.2, DaMax: 38.8, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6005': Object.freeze({ id: '6005', designation: '6005', bore: 25, outside: 47, width: 12, chamfer: 0.6, daMin: 28.2, DaMax: 43.8, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6006': Object.freeze({ id: '6006', designation: '6006', bore: 30, outside: 55, width: 13, chamfer: 1.0, daMin: 34.6, DaMax: 50.4, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6200': Object.freeze({ id: '6200', designation: '6200', bore: 10, outside: 30, width: 9, chamfer: 0.6, daMin: 14, DaMax: 26, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6201': Object.freeze({ id: '6201', designation: '6201', bore: 12, outside: 32, width: 10, chamfer: 0.6, daMin: 16, DaMax: 28, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6202': Object.freeze({ id: '6202', designation: '6202', bore: 15, outside: 35, width: 11, chamfer: 0.6, daMin: 19, DaMax: 31, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6203': Object.freeze({ id: '6203', designation: '6203', bore: 17, outside: 40, width: 12, chamfer: 0.6, daMin: 21, DaMax: 36, raMax: 0.6, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6204': Object.freeze({ id: '6204', designation: '6204', bore: 20, outside: 47, width: 14, chamfer: 1.0, daMin: 25, DaMax: 42, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6205': Object.freeze({ id: '6205', designation: '6205', bore: 25, outside: 52, width: 15, chamfer: 1.0, daMin: 30, DaMax: 47, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
  '6206': Object.freeze({ id: '6206', designation: '6206', bore: 30, outside: 62, width: 16, chamfer: 1.0, daMin: 35, DaMax: 57, raMax: 1.0, source: 'ISO 15:2017 nominal envelope dimensions' }),
});

const VALID_BEARING_KEYS: ReadonlySet<string> = new Set([
  'code', 'od', 'id', 'w', 'width', 'chamfer', 'type', 'shaft', 'step', 'against',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_SHAFT_KEYS: ReadonlySet<string> = new Set([
  'steps', 'grooves', 'holes', 'axis', 'chamfer', 'at', 'rot', 'color', 'material',
]);
const VALID_BEVEL_GEAR_KEYS: ReadonlySet<string> = new Set([
  'teeth', 'n', 'mate_teeth', 'mate', 'module', 'm', 'face', 'bore',
  'pressure_angle', 'shaft_angle', 'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_WORM_WHEEL_KEYS: ReadonlySet<string> = new Set([
  'teeth', 'n', 'module', 'm', 'starts', 'd1', 'hand', 'face', 'bore',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_WORM_KEYS: ReadonlySet<string> = new Set([
  'module', 'm', 'starts', 'length', 'len', 'l', 'wheel', 'd1', 'hand', 'form',
  'bore', 'phase', 'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_BOLT_KEYS: ReadonlySet<string> = new Set([
  'size', 'length', 'len', 'l', 'head', 'modelled', 'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_NUT_KEYS: ReadonlySet<string> = new Set([
  'size', 'modelled', 'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_CAM_KEYS: ReadonlySet<string> = new Set([
  'base_r', 'lift', 'h', 'thickness', 'height', 'profile', 'bore',
  'follower', 'roller', 'axis', 'at', 'rot', 'color', 'material',
]);

function assertUniqueBodyId(localBodies: ReadonlyMap<string, BodyRecord>, id: string): void {
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
}

function parseAxisOpt(raw: string | undefined, construct: string): 'x' | 'y' | 'z' {
  if (raw === undefined) return 'z';
  const cleaned = raw.replace(/^["']|["']$/g, '').trim().toLowerCase();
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

function isZeroVec(v: readonly [number, number, number]): boolean {
  return Math.abs(v[0]) < 1e-9 && Math.abs(v[1]) < 1e-9 && Math.abs(v[2]) < 1e-9;
}

function parsePositiveIntInRange(
  raw: string,
  label: string,
  minVal: number,
  maxVal: number,
  env: Readonly<Record<string, number>>,
): number {
  const v = evalScalarExpr(raw, env, label);
  const rounded = Math.round(v);
  if (!Number.isFinite(v) || Math.abs(v - rounded) > 1e-6 || rounded < minVal || rounded > maxVal) {
    throw new Error(`${label} must be an integer in [${minVal}, ${maxVal}] (got ${raw})`);
  }
  return rounded;
}

function parseIsoFastener(rawSize: string | undefined, construct: string): { readonly size: string; readonly row: IsoFastenerDims } {
  if (rawSize === undefined) {
    throw new Error(`${construct} requires size="M3".."M20"`);
  }
  const cleanedSize = (parseQuotedString(rawSize) ?? rawSize).trim();
  const key = cleanedSize.toUpperCase();
  const row = Object.prototype.hasOwnProperty.call(ISO_FASTENER_DIMS, key) ? ISO_FASTENER_DIMS[key] : undefined;
  if (!row) {
    throw new Error(`Unsupported ${construct} size "${cleanedSize}" (supported: ${Object.keys(ISO_FASTENER_DIMS).join(', ')})`);
  }
  return { size: key, row };
}

function parseShaftSteps(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
): { diameter: number; length: number; grooves?: { diameter: number; width: number; at: number }[] }[] {
  if (!raw) throw new Error('shaft requires steps=[[d1, len1], ...]');
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid shaft steps "${raw}" (expected [[d1, len1], ...])`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) throw new Error('shaft requires at least one step [d, len]');
  const pairs: { diameter: number; length: number }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth < 0) throw new Error(`Malformed bracket in shaft steps "${raw}"`);
      if (depth === 0) {
        const pairInner = inner.slice(start + 1, i).trim();
        const elems = splitTopLevelCommas(pairInner);
        if (elems.length !== 2) {
          throw new Error(`Each shaft step must be [diameter, length] (got "[${pairInner}]")`);
        }
        const d = evalLengthExpr(elems[0].trim(), env, `shaft step ${pairs.length + 1} diameter`);
        const len = evalLengthExpr(elems[1].trim(), env, `shaft step ${pairs.length + 1} length`);
        if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(len) || len <= 0) {
          throw new Error(`shaft step ${pairs.length + 1} requires positive diameter and length`);
        }
        pairs.push({ diameter: d, length: len });
      }
    }
  }
  if (depth !== 0 || pairs.length === 0) {
    throw new Error(`Invalid shaft steps "${raw}" (expected [[d1, len1], ...])`);
  }
  for (let k = 0; k + 1 < pairs.length; k++) {
    if (Math.abs(pairs[k].diameter - pairs[k + 1].diameter) < 1e-6) {
      throw new Error(`shaft steps ${k + 1} and ${k + 2} have identical diameter ${pairs[k].diameter} mm; combine them into one step`);
    }
  }
  return pairs;
}

function buildBearingEnvelopeLoops(bore: number, outside: number, width: number, chamfer: number): LoopSegment[] {
  const ri = bore / 2;
  const ro = outside / 2;
  const z0 = -width / 2;
  const z1 = width / 2;
  const c = chamfer;
  const segs: LoopSegment[] = [];
  segs.push({ kind: 'line', start: [ri + c, z0] });
  if (c > 0) segs.push({ kind: 'arc', start: [ro - c, z0], center: [ro - c, z0 + c], direction: 'ccw' });
  segs.push({ kind: 'line', start: [ro, z0 + c] });
  if (c > 0) segs.push({ kind: 'arc', start: [ro, z1 - c], center: [ro - c, z1 - c], direction: 'ccw' });
  segs.push({ kind: 'line', start: [ro - c, z1] });
  if (c > 0) segs.push({ kind: 'arc', start: [ri + c, z1], center: [ri + c, z1 - c], direction: 'ccw' });
  segs.push({ kind: 'line', start: [ri, z1 - c] });
  if (c > 0) segs.push({ kind: 'arc', start: [ri, z0 + c], center: [ri + c, z0 + c], direction: 'ccw' });
  return segs;
}

function emitBearing(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  bearingRowsMap: Map<string, BarocadBearingRow>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BEARING_KEYS, 'bearing');
  if (kv.type !== undefined) {
    const bType = (parseQuotedString(kv.type) ?? kv.type).trim().toLowerCase();
    if (bType !== 'ball' && bType !== 'roller' && bType !== 'thrust') {
      throw new Error(`Invalid bearing type "${kv.type}" (expected ball | roller | thrust)`);
    }
  }
  let baseRow: BarocadBearingRow;
  if (kv.code !== undefined) {
    if (kv.od !== undefined || kv.id !== undefined || kv.w !== undefined || kv.width !== undefined || kv.chamfer !== undefined) {
      throw new Error('bearing code="..." cannot be combined with explicit od/id/w/chamfer dimensions');
    }
    const code = (parseQuotedString(kv.code) ?? kv.code).trim();
    const found = Object.prototype.hasOwnProperty.call(STANDARD_BEARING_ROWS, code)
      ? STANDARD_BEARING_ROWS[code]
      : undefined;
    if (!found) {
      throw new Error(`Unknown ISO bearing code "${code}" (supported: ${Object.keys(STANDARD_BEARING_ROWS).join(', ')}; or specify od, id, w)`);
    }
    baseRow = found;
  } else {
    if (kv.od === undefined || kv.id === undefined || (kv.w === undefined && kv.width === undefined)) {
      throw new Error('bearing requires either code="<iso>" or explicit od=<mm> id=<mm> w=<mm>');
    }
    const od = evalLengthExpr(kv.od, env, 'bearing od');
    const bore = evalLengthExpr(kv.id, env, 'bearing id');
    const width = evalLengthExpr((kv.w ?? kv.width)!, env, 'bearing w');
    if (!Number.isFinite(od) || !Number.isFinite(bore) || !Number.isFinite(width) || bore <= 0 || od <= bore || width <= 0) {
      throw new Error('bearing requires 0 < id < od and w > 0');
    }
    const maxChamfer = Math.min(width, (od - bore) / 2) / 2;
    const chamfer = kv.chamfer !== undefined
      ? evalLengthExpr(kv.chamfer, env, 'bearing chamfer')
      : Math.min(0.6, maxChamfer * 0.35);
    if (!Number.isFinite(chamfer) || chamfer < 0 || 2 * chamfer >= Math.min(width, (od - bore) / 2)) {
      throw new Error(`bearing chamfer (${chamfer} mm) must satisfy 0 <= 2*chamfer < min(w, (od - id)/2)`);
    }
    const fmtRowDim = (v: number): string => String(Math.round(v * 1e6));
    const rowId = `custom_${id}_${fmtRowDim(bore)}_${fmtRowDim(od)}_${fmtRowDim(width)}_${fmtRowDim(chamfer)}`;
    baseRow = { id: rowId, bore, outside: od, width, chamfer, estimate: true };
  }

  const look = ctx.resolveAppearance(kv, scope);
  const axis = parseAxisOpt(kv.axis, 'bearing');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'bearing rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'bearing at');

  if (kv.shaft !== undefined) {
    const shaftName = (parseQuotedString(kv.shaft) ?? kv.shaft).trim();
    const shaftRec = localBodies.get(shaftName);
    if (!shaftRec || ctx.nodes[shaftRec.rootIdx]?.kind !== 'shaft') {
      throw new Error(`bearing shaft "${shaftName}" must reference an earlier shaft in the same scope`);
    }
    if (axis !== 'z' || !isZeroVec(rot) || !isZeroVec(at)) {
      throw new Error('bearing with shaft=<id> is placed directly from the shaft seat; omit axis/at/rot and move the shaft instead');
    }
    const step = kv.step !== undefined ? parsePositiveIntInRange(kv.step, 'bearing step (1-indexed)', 1, 64, env) : 1;
    const againstRaw = (parseQuotedString(kv.against) ?? kv.against ?? 'end').trim().toLowerCase();
    if (againstRaw !== 'start' && againstRaw !== 'end') {
      throw new Error(`Invalid bearing against "${againstRaw}" (expected start | end)`);
    }
    bearingRowsMap.set(baseRow.id, baseRow);
    const bIdx = ctx.pushNode({
      kind: 'bearing',
      row: baseRow.id,
      shaft: shaftRec.nodeIdx,
      step,
      against: againstRaw,
    });
    localBodies.set(id, { nodeIdx: bIdx, rootIdx: bIdx, color: look.color, material: look.material });
    return;
  }

  if (kv.step !== undefined || kv.against !== undefined) {
    throw new Error('bearing step/against require shaft=<shaftId>');
  }
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'loop',
    segments: buildBearingEnvelopeLoops(baseRow.bore, baseRow.outside, baseRow.width, baseRow.chamfer ?? 0),
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  const revIdx = ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
  const finalIdx = applyAxisAndTransforms(ctx, revIdx, axis, rot, at);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
}

function attachShaftGrooves(
  steps: { diameter: number; length: number; grooves?: { diameter: number; width: number; at: number }[] }[],
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
): void {
  if (!raw) return;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid shaft grooves "${raw}" (expected [[step, diameter, width, at], ...])`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return;
  const items = splitTopLevelCommas(inner);
  for (let i = 0; i < items.length; i++) {
    const t = items[i].trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Invalid shaft groove ${i + 1} "${t}" (expected [step, diameter, width, at])`);
    }
    const elems = splitTopLevelCommas(t.slice(1, -1));
    if (elems.length !== 4) {
      throw new Error(`shaft groove ${i + 1} must be [step, diameter, width, at] (got "${t}")`);
    }
    const step = parsePositiveIntInRange(elems[0].trim(), `shaft groove ${i + 1} step`, 1, steps.length, env);
    const diameter = evalLengthExpr(elems[1].trim(), env, `shaft groove ${i + 1} diameter`);
    const width = evalLengthExpr(elems[2].trim(), env, `shaft groove ${i + 1} width`);
    const at = evalLengthExpr(elems[3].trim(), env, `shaft groove ${i + 1} at`);
    if (!Number.isFinite(diameter) || diameter <= 0 || !Number.isFinite(width) || width <= 0 || !Number.isFinite(at) || at < 0) {
      throw new Error(`shaft groove ${i + 1} requires positive diameter/width and non-negative at`);
    }
    const st = steps[step - 1];
    if (!st.grooves) st.grooves = [];
    st.grooves.push({ diameter, width, at });
  }
}

function parseShaftHoles(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
): { diameter: number; at: number; angle?: number }[] | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid shaft holes "${raw}" (expected [[diameter, at, angle?], ...])`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return undefined;
  const items = splitTopLevelCommas(inner);
  const out: { diameter: number; at: number; angle?: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const t = items[i].trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Invalid shaft hole ${i + 1} "${t}" (expected [diameter, at, angle?])`);
    }
    const elems = splitTopLevelCommas(t.slice(1, -1));
    if (elems.length !== 2 && elems.length !== 3) {
      throw new Error(`shaft hole ${i + 1} must be [diameter, at] or [diameter, at, angle] (got "${t}")`);
    }
    const diameter = evalLengthExpr(elems[0].trim(), env, `shaft hole ${i + 1} diameter`);
    const at = evalLengthExpr(elems[1].trim(), env, `shaft hole ${i + 1} at`);
    if (!Number.isFinite(diameter) || diameter <= 0 || !Number.isFinite(at) || at < 0) {
      throw new Error(`shaft hole ${i + 1} requires positive diameter and non-negative at`);
    }
    if (elems.length === 3) {
      const angle = evalAngleExpr(elems[2].trim(), env, `shaft hole ${i + 1} angle`);
      if (!Number.isFinite(angle)) throw new Error(`shaft hole ${i + 1} angle must be finite`);
      out.push({ diameter, at, angle });
    } else {
      out.push({ diameter, at });
    }
  }
  return out.length > 0 ? out : undefined;
}

function emitShaft(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SHAFT_KEYS, 'shaft');
  const steps = parseShaftSteps(kv.steps, env);
  attachShaftGrooves(steps, kv.grooves, env);
  const holes = parseShaftHoles(kv.holes, env);
  const totalLen = steps.reduce((acc, s) => acc + s.length, 0);
  let chamfers: [number, number] | undefined;
  if (kv.chamfer !== undefined) {
    const c = evalLengthExpr(kv.chamfer, env, 'shaft chamfer');
    const maxStart = Math.min(steps[0].diameter / 2, steps[0].length);
    const maxEnd = Math.min(steps[steps.length - 1].diameter / 2, steps[steps.length - 1].length);
    if (!Number.isFinite(c) || c < 0 || c >= Math.min(maxStart, maxEnd)) {
      throw new Error(`shaft chamfer (${c} mm) must be >= 0 and smaller than both end step radii and lengths`);
    }
    if (c > 0) chamfers = [c, c];
  }
  const axis = parseAxisOpt(kv.axis, 'shaft');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'shaft rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'shaft at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const shaftIdx = ctx.pushNode({
    kind: 'shaft',
    steps,
    ...(chamfers ? { chamfers } : {}),
    ...(holes ? { holes } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    from: (uprightOnly ? at[2] : 0) - totalLen / 2,
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'shaft@0',
  });
  const finalIdx = uprightOnly ? shaftIdx : applyAxisAndTransforms(ctx, shaftIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: shaftIdx, color: look.color, material: look.material });
}

function emitBevelGear(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BEVEL_GEAR_KEYS, 'bevel_gear');
  const teethRaw = kv.teeth ?? kv.n;
  const modRaw = kv.module ?? kv.m;
  if (teethRaw === undefined) throw new Error('bevel_gear requires teeth=<N>');
  if (kv.mate_teeth === undefined) throw new Error('bevel_gear requires mate_teeth=<M>');
  if (modRaw === undefined) throw new Error('bevel_gear requires module=<m>');
  const teeth = parsePositiveIntInRange(teethRaw, 'bevel_gear teeth', 8, 200, env);
  const mateTeeth = parsePositiveIntInRange(kv.mate_teeth, 'bevel_gear mate_teeth', 8, 200, env);
  const mod = evalLengthExpr(modRaw, env, 'bevel_gear module');
  if (!Number.isFinite(mod) || mod <= 0 || mod > 100) {
    throw new Error('bevel_gear module must be in (0, 100] mm');
  }
  const shaftAngle = kv.shaft_angle !== undefined
    ? evalAngleExpr(kv.shaft_angle, env, 'bevel_gear shaft_angle')
    : 90;
  if (!Number.isFinite(shaftAngle) || shaftAngle <= 0 || shaftAngle >= 180) {
    throw new Error('bevel_gear shaft_angle must be in (0, 180) degrees');
  }
  const pressureAngle = kv.pressure_angle !== undefined
    ? evalAngleExpr(kv.pressure_angle, env, 'bevel_gear pressure_angle')
    : 20;
  if (!Number.isFinite(pressureAngle) || pressureAngle < 12 || pressureAngle > 35) {
    throw new Error('bevel_gear pressure_angle must be in [12, 35] degrees');
  }
  const sigma = (shaftAngle * Math.PI) / 180;
  const delta = Math.atan2(Math.sin(sigma), mateTeeth / teeth + Math.cos(sigma));
  if (delta >= Math.PI / 2 - 1e-9) {
    throw new Error(`bevel_gear pitch cone angle (${((delta * 180) / Math.PI).toFixed(2)} deg) must be < 90 deg`);
  }
  const coneDist = (mod * teeth) / (2 * Math.sin(delta));
  const faceWidth = kv.face !== undefined
    ? evalLengthExpr(kv.face, env, 'bevel_gear face')
    : Math.min(0.28 * coneDist, 10 * mod);
  if (!Number.isFinite(faceWidth) || faceWidth <= 0 || faceWidth >= coneDist) {
    throw new Error(`bevel_gear face (${faceWidth} mm) must be > 0 and < cone distance ${coneDist.toFixed(3)} mm`);
  }
  const bore = kv.bore !== undefined ? evalLengthExpr(kv.bore, env, 'bevel_gear bore') : 0;
  if (!Number.isFinite(bore) || bore < 0) {
    throw new Error('bevel_gear bore must be >= 0 mm');
  }
  const axis = parseAxisOpt(kv.axis, 'bevel_gear');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'bevel_gear rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'bevel_gear at');

  let meshRef: { gear: number } | undefined;
  if (kv.mate !== undefined) {
    const mateName = (parseQuotedString(kv.mate) ?? kv.mate).trim();
    const mateRec = localBodies.get(mateName);
    if (!mateRec || ctx.nodes[mateRec.rootIdx]?.kind !== 'bevel-gear') {
      throw new Error(`bevel_gear mate "${mateName}" must reference an earlier bevel_gear in the same scope`);
    }
    if (axis !== 'z' || !isZeroVec(rot) || !isZeroVec(at)) {
      throw new Error('bevel_gear with mate=<id> is placed at the driver apex; omit axis/at/rot and move the driver instead');
    }
    meshRef = { gear: mateRec.nodeIdx };
  }

  const uprightOnly = !meshRef && axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const gIdx = ctx.pushNode({
    kind: 'bevel-gear',
    module: mod,
    teeth,
    mateTeeth,
    shaftAngle,
    faceWidth,
    pressureAngle,
    ...(bore > 0 ? { bore } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    ...(meshRef ? { mesh: meshRef } : {}),
    generator: 'bevel-gear@0',
  });
  const finalIdx = meshRef || uprightOnly ? gIdx : applyAxisAndTransforms(ctx, gIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: gIdx, color: look.color, material: look.material });
}

function emitWormWheel(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_WORM_WHEEL_KEYS, 'worm_wheel');
  const teethRaw = kv.teeth ?? kv.n;
  const modRaw = kv.module ?? kv.m;
  if (teethRaw === undefined) throw new Error('worm_wheel requires teeth=<N>');
  if (modRaw === undefined) throw new Error('worm_wheel requires module=<m>');
  const teeth = parsePositiveIntInRange(teethRaw, 'worm_wheel teeth', 18, 200, env);
  const mod = evalLengthExpr(modRaw, env, 'worm_wheel module');
  if (!Number.isFinite(mod) || mod <= 0 || mod > 100) {
    throw new Error('worm_wheel module must be in (0, 100] mm');
  }
  const starts = kv.starts !== undefined ? parsePositiveIntInRange(kv.starts, 'worm_wheel starts', 1, 4, env) : 1;
  const d1 = kv.d1 !== undefined ? evalLengthExpr(kv.d1, env, 'worm_wheel d1') : 10 * mod;
  if (!Number.isFinite(d1) || d1 <= 2.5 * mod) {
    throw new Error(`worm_wheel d1 (${d1} mm) must exceed 2.5 * module (${(2.5 * mod).toFixed(3)} mm)`);
  }
  const leadAngleDeg = (Math.atan((starts * mod) / d1) * 180) / Math.PI;
  if (leadAngleDeg > 45) {
    throw new Error(`worm_wheel lead angle (${leadAngleDeg.toFixed(2)} deg) exceeds 45 deg limit`);
  }
  const handRaw = (parseQuotedString(kv.hand) ?? kv.hand ?? 'right').trim().toLowerCase();
  if (handRaw !== 'right' && handRaw !== 'left') {
    throw new Error(`Invalid worm_wheel hand "${handRaw}" (expected right | left)`);
  }
  const rt = d1 / 2 - mod;
  const faceWidth = kv.face !== undefined
    ? evalLengthExpr(kv.face, env, 'worm_wheel face')
    : Math.min(1.2 * rt, Math.max(mod * 4, 0.9 * rt));
  if (!Number.isFinite(faceWidth) || faceWidth <= 0 || faceWidth >= 1.6 * rt) {
    throw new Error(`worm_wheel face (${faceWidth} mm) must be > 0 and < 1.6 * Rt (${(1.6 * rt).toFixed(3)} mm)`);
  }
  const bore = kv.bore !== undefined ? evalLengthExpr(kv.bore, env, 'worm_wheel bore') : 0;
  if (!Number.isFinite(bore) || bore < 0) {
    throw new Error('worm_wheel bore must be >= 0 mm');
  }
  const axis = parseAxisOpt(kv.axis, 'worm_wheel');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'worm_wheel rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'worm_wheel at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const wIdx = ctx.pushNode({
    kind: 'worm-wheel',
    module: mod,
    starts,
    diameter: d1,
    hand: handRaw,
    teeth,
    faceWidth,
    ...(bore > 0 ? { bore } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'worm-wheel@0',
  });
  const finalIdx = uprightOnly ? wIdx : applyAxisAndTransforms(ctx, wIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: wIdx, color: look.color, material: look.material });
}

function emitWorm(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_WORM_KEYS, 'worm');
  const modRaw = kv.module ?? kv.m;
  if (modRaw === undefined) throw new Error('worm requires module=<m>');
  const lenRaw = kv.length ?? kv.len ?? kv.l;
  if (lenRaw === undefined) throw new Error('worm requires length=<mm>');
  const mod = evalLengthExpr(modRaw, env, 'worm module');
  if (!Number.isFinite(mod) || mod <= 0 || mod > 100) {
    throw new Error('worm module must be in (0, 100] mm');
  }
  const starts = kv.starts !== undefined ? parsePositiveIntInRange(kv.starts, 'worm starts', 1, 4, env) : 1;
  const length = evalLengthExpr(lenRaw, env, 'worm length');
  if (!Number.isFinite(length) || length <= 0 || length > 10000) {
    throw new Error('worm length must be in (0, 10000] mm');
  }
  const formRaw = (parseQuotedString(kv.form) ?? kv.form ?? 'ZA').trim().toUpperCase();
  if (formRaw !== 'ZI' && formRaw !== 'ZA') {
    throw new Error(`Invalid worm form "${formRaw}" (expected ZI | ZA)`);
  }
  const bore = kv.bore !== undefined ? evalLengthExpr(kv.bore, env, 'worm bore') : 0;
  if (!Number.isFinite(bore) || bore < 0) {
    throw new Error('worm bore must be >= 0 mm');
  }
  const axis = parseAxisOpt(kv.axis, 'worm');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'worm rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'worm at');
  const look = ctx.resolveAppearance(kv, scope);

  if (!kv.wheel) {
    if (kv.d1 === undefined) {
      throw new Error('standalone worm requires d1=<mm> (or specify wheel=<worm_wheel_id>)');
    }
    if (kv.phase !== undefined) {
      throw new Error('worm phase requires wheel=<worm_wheel_id>');
    }
    const d1 = evalLengthExpr(kv.d1, env, 'worm d1');
    if (!Number.isFinite(d1) || d1 <= 2.5 * mod) {
      throw new Error(`worm d1 (${d1} mm) must exceed 2.5 * module (${(2.5 * mod).toFixed(3)} mm)`);
    }
    const leadAngleDeg = (Math.atan((starts * mod) / d1) * 180) / Math.PI;
    if (leadAngleDeg > 45) {
      throw new Error(`worm lead angle (${leadAngleDeg.toFixed(2)} deg) exceeds 45 deg limit`);
    }
    const handRaw = (parseQuotedString(kv.hand) ?? kv.hand ?? 'right').trim().toLowerCase();
    if (handRaw !== 'right' && handRaw !== 'left') {
      throw new Error(`Invalid worm hand "${handRaw}" (expected right | left)`);
    }
    const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
    const wIdx = ctx.pushNode({
      kind: 'worm',
      module: mod,
      starts,
      diameter: d1,
      hand: handRaw,
      form: formRaw,
      length,
      ...(bore > 0 ? { bore } : {}),
      center: uprightOnly ? [at[0], at[1]] : [0, 0],
      ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
      ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
      generator: 'worm@0',
    });
    const finalIdx = uprightOnly ? wIdx : applyAxisAndTransforms(ctx, wIdx, axis, rot, at);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: wIdx, color: look.color, material: look.material });
    return;
  }

  const wheelName = (parseQuotedString(kv.wheel) ?? kv.wheel).trim();
  const wheelRec = localBodies.get(wheelName);
  const wheelNode = wheelRec ? ctx.nodes[wheelRec.rootIdx] : undefined;
  if (!wheelRec || !wheelNode || wheelNode.kind !== 'worm-wheel') {
    throw new Error(`worm wheel "${wheelName}" must reference an earlier worm_wheel in the same scope`);
  }
  if (formRaw === 'ZI') {
    throw new Error(
      `worm form=ZI cannot mesh with throated worm_wheel "${wheelName}" (native @barocss/cad-parts throated worm wheels only mesh with form=ZA)`,
    );
  }
  const wheelMod = typeof wheelNode.module === 'number' ? wheelNode.module : NaN;
  if (Number.isFinite(wheelMod) && Math.abs(mod - wheelMod) > 1e-4) {
    throw new Error(`worm module (${mod} mm) does not match wheel "${wheelName}" module (${wheelMod} mm)`);
  }
  if (starts !== wheelNode.starts) {
    throw new Error(`worm starts (${starts}) does not match wheel "${wheelName}" starts (${wheelNode.starts})`);
  }
  if (kv.d1 !== undefined) {
    const d1 = evalLengthExpr(kv.d1, env, 'worm d1');
    const wheelD1 = typeof wheelNode.diameter === 'number' ? wheelNode.diameter : NaN;
    if (Number.isFinite(wheelD1) && Math.abs(d1 - wheelD1) > 1e-4) {
      throw new Error(`worm d1 (${d1} mm) does not match wheel "${wheelName}" d1 (${wheelD1} mm)`);
    }
  }
  if (kv.hand !== undefined) {
    const handRaw = (parseQuotedString(kv.hand) ?? kv.hand).trim().toLowerCase();
    if (handRaw !== wheelNode.hand) {
      throw new Error(`worm hand ("${handRaw}") does not match wheel "${wheelName}" hand ("${wheelNode.hand}")`);
    }
  }
  const phase = kv.phase !== undefined ? evalAngleExpr(kv.phase, env, 'worm phase') : 0;
  const wIdx = ctx.pushNode({
    kind: 'worm',
    starts,
    form: formRaw,
    length,
    ...(bore > 0 ? { bore } : {}),
    mesh: { gear: wheelRec.nodeIdx, ...(Math.abs(phase) > 1e-9 ? { phase } : {}) },
    generator: 'worm@0',
  });
  const finalIdx = applyAxisAndTransforms(ctx, wIdx, axis, rot, at);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: wIdx, color: look.color, material: look.material });
}

function emitBolt(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BOLT_KEYS, 'bolt');
  const { size } = parseIsoFastener(kv.size, 'bolt');
  const lenRaw = kv.length ?? kv.len ?? kv.l;
  if (lenRaw === undefined) throw new Error('bolt requires length=<mm>');
  const length = evalLengthExpr(lenRaw, env, 'bolt length');
  if (!Number.isFinite(length) || length <= 0 || length > 1000) {
    throw new Error('bolt length must be in (0, 1000] mm');
  }
  const headRaw = (parseQuotedString(kv.head) ?? kv.head ?? 'hex').trim().toLowerCase();
  if (headRaw !== 'hex' && headRaw !== 'socket' && headRaw !== 'button') {
    throw new Error(`Invalid bolt head "${headRaw}" (expected hex | socket | button)`);
  }
  const modelled = parseStrictBool(kv.modelled, 'modelled', false);
  const axis = parseAxisOpt(kv.axis, 'bolt');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'bolt rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'bolt at');
  const look = ctx.resolveAppearance(kv, scope);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const boltIdx = ctx.pushNode({
    kind: 'bolt',
    size,
    length,
    head: headRaw,
    ...(modelled ? { modelled: true } : {}),
    ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
  });
  const finalIdx = uprightOnly ? boltIdx : applyAxisAndTransforms(ctx, boltIdx, axis, rot, at);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: boltIdx, color: look.color, material: look.material });
}

function emitNut(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_NUT_KEYS, 'nut');
  const { size } = parseIsoFastener(kv.size, 'nut');
  const modelled = parseStrictBool(kv.modelled, 'modelled', false);
  const axis = parseAxisOpt(kv.axis, 'nut');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'nut rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'nut at');
  const look = ctx.resolveAppearance(kv, scope);
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const nutIdx = ctx.pushNode({
    kind: 'nut',
    size,
    ...(modelled ? { modelled: true } : {}),
    ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
    ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
  });
  const finalIdx = uprightOnly ? nutIdx : applyAxisAndTransforms(ctx, nutIdx, axis, rot, at);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nutIdx, color: look.color, material: look.material });
}

function emitCam(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CAM_KEYS, 'cam');
  if (kv.base_r === undefined) throw new Error('cam requires base_r=<mm>');
  if (kv.lift === undefined) throw new Error('cam requires lift=<mm>');
  const hRaw = kv.h ?? kv.thickness ?? kv.height;
  if (hRaw === undefined) throw new Error('cam requires h=<mm>');
  const baseR = evalLengthExpr(kv.base_r, env, 'cam base_r');
  const lift = evalLengthExpr(kv.lift, env, 'cam lift');
  const h = evalLengthExpr(hRaw, env, 'cam h');
  if (!Number.isFinite(baseR) || baseR <= 0 || !Number.isFinite(lift) || lift <= 0 || !Number.isFinite(h) || h <= 0) {
    throw new Error('cam requires positive base_r, lift, and h');
  }
  const bore = kv.bore !== undefined ? evalLengthExpr(kv.bore, env, 'cam bore') : 0;
  if (!Number.isFinite(bore) || bore < 0) {
    throw new Error('cam bore must be >= 0 mm');
  }
  if (bore > 0 && bore / 2 > baseR - 1) {
    throw new Error(`cam bore (${bore} mm) leaves less than 1 mm rim below base_r (${baseR} mm)`);
  }
  const followerRaw = (parseQuotedString(kv.follower) ?? kv.follower ?? 'roller').trim().toLowerCase();
  if (followerRaw !== 'roller' && followerRaw !== 'flat') {
    throw new Error(`Invalid cam follower "${followerRaw}" (expected roller | flat)`);
  }
  let roller: number | undefined;
  if (followerRaw === 'roller') {
    roller = kv.roller !== undefined ? evalLengthExpr(kv.roller, env, 'cam roller') : Math.max(1, Math.min(baseR * 0.25, 6));
    if (!Number.isFinite(roller) || roller <= 0) {
      throw new Error('cam roller radius must be > 0 mm');
    }
  } else if (kv.roller !== undefined) {
    throw new Error('cam roller radius cannot be combined with follower=flat');
  }
  const profileRaw = (parseQuotedString(kv.profile) ?? kv.profile ?? 'cycloidal').trim().toLowerCase();
  let segments: Extract<ModelNode, { kind: 'cam' }>['segments'];
  if (profileRaw === 'harmonic') {
    segments = [
      { angle: 180, to: lift, law: 'harmonic' },
      { angle: 180, to: 0, law: 'harmonic' },
    ];
  } else if (profileRaw === 'cycloidal') {
    segments = [
      { angle: 180, to: lift, law: 'cycloidal' },
      { angle: 180, to: 0, law: 'cycloidal' },
    ];
  } else if (profileRaw === 'dwell') {
    segments = [
      { angle: 120, to: lift, law: 'cycloidal' },
      { angle: 60 },
      { angle: 120, to: 0, law: 'cycloidal' },
      { angle: 60 },
    ];
  } else if (profileRaw === 'polynomial-345' || profileRaw === 'modified-trapezoid') {
    segments = [
      { angle: 180, to: lift, law: profileRaw },
      { angle: 180, to: 0, law: profileRaw },
    ];
  } else {
    throw new Error(`Invalid cam profile "${profileRaw}" (expected harmonic | cycloidal | dwell | polynomial-345 | modified-trapezoid)`);
  }
  const axis = parseAxisOpt(kv.axis, 'cam');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'cam rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'cam at');
  const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
  const cIdx = ctx.pushNode({
    kind: 'cam',
    follower: followerRaw,
    base: baseR,
    ...(roller !== undefined ? { roller } : {}),
    segments,
    thickness: h,
    ...(bore > 0 ? { bore } : {}),
    center: uprightOnly ? [at[0], at[1]] : [0, 0],
    from: (uprightOnly ? at[2] : 0) - h / 2,
    ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    generator: 'cam@0',
  });
  const finalIdx = uprightOnly ? cIdx : applyAxisAndTransforms(ctx, cIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: cIdx, color: look.color, material: look.material });
}

export function tryEmitMechanicalElementStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  bearingRowsMap: Map<string, BarocadBearingRow>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^bearing\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitBearing(m[1], m[2], env, scope, ctx, localBodies, bearingRowsMap);
    return true;
  }
  if ((m = text.match(/^shaft\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitShaft(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^bevel_gear\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitBevelGear(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^worm_wheel\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitWormWheel(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^worm\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitWorm(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^bolt\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitBolt(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^nut\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitNut(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^cam\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitCam(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if (tryEmitCotsHardwareStatement(text, env, scope, ctx, localBodies)) {
    return true;
  }
  if (tryEmitModelingPrimitivesStatement(text, env, scope, ctx, localBodies)) {
    return true;
  }
  return false;
}
