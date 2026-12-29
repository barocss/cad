import type { LoopSegment } from '@barocss/cad-model/doc';
import type { BarocadAnchorSpec } from '../types.js';
import { resolvePointRefOrVec3, transformAnchor } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  parseAngleVec3,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  revolvePlaneForAxis,
} from './parseHelpers.js';
import { buildFilletedPolylineSweepCurvePath } from './pathAndSweepBuilders.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

type Kv = Record<string, string>;
type Env = Readonly<Record<string, number>>;
type Axis = 'x' | 'y' | 'z';
type StandardAnchor = 'base' | 'center' | 'top';
type ElbowAnchor = 'corner' | 'center' | 'port1' | 'port2';
type KnobStyle = 'knurled' | 'fluted' | 'skirted';

const PLACE_KEYS = ['axis', 'at', 'rot', 'anchor', 'color', 'material'] as const;
const makeKeySet = (fields: readonly string[]): ReadonlySet<string> => new Set([...fields, ...PLACE_KEYS]);

const VALID_HEX_FITTING_KEYS = makeKeySet(['af', 'h', 'height', 'bore', 'collar_d', 'collar_h', 'chamfer']);
const VALID_ELBOW_FITTING_KEYS = makeKeySet(['bore', 'od', 'hex_af', 'leg1', 'leg2', 'angle']);
const VALID_RUBBER_FOOT_KEYS = makeKeySet(['od', 'h', 'height', 'taper_deg', 'recess_d', 'bolt_d']);
const VALID_TOGGLE_SWITCH_KEYS = makeKeySet(['bushing_d', 'bushing_h', 'lever_len', 'lever_angle', 'nut']);
const VALID_CONTROL_KNOB_KEYS = makeKeySet(['od', 'h', 'height', 'style', 'skirt_d', 'skirt_h', 'bore', 'pointer']);

const q6 = (v: number): number => Number(v.toFixed(6));
const unquote = (raw: string): string => (parseQuotedString(raw) ?? raw).trim();

function assertUniqueBodyId(localBodies: ReadonlyMap<string, BodyRecord>, id: string): void {
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
}

function parseAxisOpt(raw: string | undefined, construct: string): Axis {
  if (raw === undefined) return 'z';
  const c = unquote(raw).toLowerCase();
  if (c === 'x' || c === 'y' || c === 'z') return c;
  throw new Error(`Invalid ${construct} axis "${raw}" (expected x | y | z)`);
}

function parseStdAnchor(raw: string | undefined, dflt: StandardAnchor, construct: string): StandardAnchor {
  if (raw === undefined) return dflt;
  const c = unquote(raw).toLowerCase();
  if (c === 'base' || c === 'center' || c === 'top') return c;
  throw new Error(`Invalid ${construct} anchor "${raw}" (expected base | center | top)`);
}

function parseHexFittingAnchor(raw: string | undefined): StandardAnchor | 'collar_top' {
  if (raw === undefined) return 'base';
  const c = unquote(raw).toLowerCase();
  if (c === 'base' || c === 'center' || c === 'top' || c === 'collar_top') return c;
  throw new Error(`Invalid hex_fitting anchor "${raw}" (expected base | center | top | collar_top)`);
}

function parseToggleSwitchAnchor(raw: string | undefined): StandardAnchor | 'panel' {
  if (raw === undefined) return 'base';
  const c = unquote(raw).toLowerCase();
  if (c === 'base' || c === 'center' || c === 'top' || c === 'panel') return c;
  throw new Error(`Invalid toggle_switch anchor "${raw}" (expected base | center | top | panel)`);
}

function parseElbowAnchor(raw: string | undefined): ElbowAnchor {
  if (raw === undefined) return 'corner';
  const c = unquote(raw).toLowerCase();
  if (c === 'corner' || c === 'center' || c === 'port1' || c === 'port2') return c;
  throw new Error(`Invalid elbow_fitting anchor "${raw}" (expected corner | center | port1 | port2)`);
}

function reqPosLen(kv: Kv, key: string, env: Env, construct: string): number {
  if (kv[key] === undefined) throw new Error(`${construct} requires ${key}=<mm>`);
  const v = evalLengthExpr(kv[key], env, `${construct} ${key}`);
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`${construct} ${key} must be > 0 mm (got ${kv[key]})`);
  }
  return v;
}

function optLen(kv: Kv, key: string, env: Env, construct: string, allowZero = true): number | undefined {
  if (kv[key] === undefined) return undefined;
  const v = evalLengthExpr(kv[key], env, `${construct} ${key}`);
  if (!Number.isFinite(v) || (allowZero ? v < 0 : v <= 0)) {
    throw new Error(`${construct} ${key} must be ${allowZero ? '>= 0' : '> 0'} mm (got ${kv[key]})`);
  }
  return v;
}

function axisRotDeg(axis: Axis): [number, number, number] {
  if (axis === 'x') return [0, 90, 0];
  if (axis === 'y') return [-90, 0, 0];
  return [0, 0, 0];
}

function applyAxisRotAt(
  ctx: SliceEvaluatorContext,
  rootIdx: number,
  axis: Axis,
  rot: [number, number, number],
  at: [number, number, number],
): number {
  const afterAxis = axis === 'z' ? rootIdx : ctx.applyTransforms(rootIdx, axisRotDeg(axis), [0, 0, 0]);
  return ctx.applyTransforms(afterAxis, rot, at);
}

function registerCotsAnchors(
  id: string,
  localSpecs: readonly { readonly name: string; readonly at: readonly [number, number, number]; readonly dir: readonly [number, number, number] }[],
  axis: Axis,
  rot: [number, number, number],
  at: [number, number, number],
  scope: GeometryScopeSpec,
): void {
  const localMap = scope.localAnchors as Map<string, BarocadAnchorSpec> | undefined;
  const globalMap = scope.anchors as Map<string, BarocadAnchorSpec> | undefined;
  const aRot = axisRotDeg(axis);
  for (const spec of localSpecs) {
    const afterAxis = axis === 'z'
      ? { at: spec.at, dir: spec.dir }
      : transformAnchor({ at: spec.at, dir: spec.dir }, aRot, [0, 0, 0]);
    const inScope = transformAnchor(afterAxis, rot, at);
    const localKey = `${id}.${spec.name}`;
    if (localMap && !localMap.has(localKey)) {
      localMap.set(localKey, inScope);
    }
    if (globalMap) {
      if (scope.prefix) {
        const worldAnchor = transformAnchor(inScope, scope.instanceRot, scope.instanceAt, scope.instanceMirror);
        const worldKey = `${scope.prefix}.${localKey}`;
        if (!globalMap.has(worldKey)) globalMap.set(worldKey, worldAnchor);
      } else if (!globalMap.has(localKey)) {
        globalMap.set(localKey, inScope);
      }
    }
  }
}

function regularHexPoints(af: number): [number, number][] {
  const rCorner = af / Math.sqrt(3);
  const pts: [number, number][] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    pts.push([rCorner * Math.cos(a), rCorner * Math.sin(a)]);
  }
  return pts;
}

/**
 * Builds a Z-axis regular hex nut spanning `z in [z0, z0 + h]` with authentic 30-deg turned
 * washer-face chamfers on both ends (`chamfer=true`) via exact analytic conic-prism intersection.
 */
function buildChamferedHexSolid(
  ctx: SliceEvaluatorContext,
  af: number,
  h: number,
  z0: number,
  chamfer: boolean,
  innerHoleR = 0,
): number {
  const hexSkIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'polygon',
    points: regularHexPoints(af),
    ...(innerHoleR > 0
      ? { holes: [[{ kind: 'arc', start: [innerHoleR, 0] as [number, number], center: [0, 0] as [number, number], direction: 'ccw' as const }]] }
      : {}),
    plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const hexExtIdx = ctx.pushNode({ kind: 'extrude', sketch: hexSkIdx, height: h });
  if (!chamfer) return hexExtIdx;

  const rFlat = af / 2;
  const rCorner = af / Math.sqrt(3);
  const rWasher = rFlat * 0.985;
  const rOuter = rCorner * 1.05;
  const ch = Math.min(h * 0.28, (rOuter - rWasher) * Math.tan((30 * Math.PI) / 180));
  if (!(ch > 1e-4) || h - 2 * ch <= 1e-3) return hexExtIdx;

  const sleeveSkIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'polygon',
    points: [
      [0, z0],
      [rWasher, z0],
      [rOuter, z0 + ch],
      [rOuter, z0 + h - ch],
      [rWasher, z0 + h],
      [0, z0 + h],
    ],
    plane: revolvePlaneForAxis('z'),
  });
  const sleeveIdx = ctx.pushNode({ kind: 'revolve', sketch: sleeveSkIdx, axis: 'y', angle: 360 });
  return pushIntersect(ctx, hexExtIdx, sleeveIdx);
}

function pushUnion(ctx: SliceEvaluatorContext, a: number, b: number): number {
  return ctx.pushNode({
    kind: 'union',
    left: { node: a, side: 'solid' },
    right: { node: b, side: 'solid' },
  });
}

function pushIntersect(ctx: SliceEvaluatorContext, a: number, b: number): number {
  return ctx.pushNode({
    kind: 'intersect',
    left: { node: a, side: 'solid' },
    right: { node: b, side: 'solid' },
  });
}

function pushDifference(ctx: SliceEvaluatorContext, a: number, b: number): number {
  return ctx.pushNode({
    kind: 'difference',
    parent: { node: a, side: 'solid' },
    tool: { node: b, side: 'solid' },
  });
}

function buildRevolvedPolygon(
  ctx: SliceEvaluatorContext,
  pts: readonly [number, number][],
): number {
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'polygon',
    points: pts.map(([r, z]) => [r, z] as [number, number]),
    plane: revolvePlaneForAxis('z'),
  });
  return ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
}

function buildCylinderZ(
  ctx: SliceEvaluatorContext,
  r: number,
  z0: number,
  h: number,
  cx = 0,
  cy = 0,
): number {
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'circle',
    center: [cx, cy],
    radius: r,
    plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: h });
}

function buildBoxZ(
  ctx: SliceEvaluatorContext,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  z0: number,
  h: number,
): number {
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'rectangle',
    min: [minX, minY],
    max: [maxX, maxY],
    plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: h });
}

function emitHexFitting(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_HEX_FITTING_KEYS, 'hex_fitting');

  const af = reqPosLen(kv, 'af', env, 'hex_fitting');
  const hKey = kv.h !== undefined ? 'h' : 'height';
  const h = reqPosLen(kv, hKey, env, 'hex_fitting');
  const bore = optLen(kv, 'bore', env, 'hex_fitting', true) ?? 0;
  const collarD = optLen(kv, 'collar_d', env, 'hex_fitting', true) ?? 0;
  const collarH = optLen(kv, 'collar_h', env, 'hex_fitting', true) ?? 0;
  const chamfer = kv.chamfer !== undefined ? parseStrictBool(kv.chamfer, 'hex_fitting chamfer', true) : true;

  if (bore >= af * 0.92) {
    throw new Error(`hex_fitting bore (${bore} mm) must be < 0.92 * af (${(af * 0.92).toFixed(2)} mm)`);
  }
  if ((collarD > 0) !== (collarH > 0)) {
    throw new Error('hex_fitting collar requires both collar_d > 0 and collar_h > 0');
  }
  if (collarD > 0) {
    if (collarD <= bore * 1.05) {
      throw new Error(`hex_fitting collar_d (${collarD} mm) must be > bore (${bore} mm)`);
    }
    if (collarD > af * 1.12) {
      throw new Error(`hex_fitting collar_d (${collarD} mm) must be <= 1.12 * af (${(af * 1.12).toFixed(2)} mm)`);
    }
  }

  const anchor = parseHexFittingAnchor(kv.anchor);
  const axis = parseAxisOpt(kv.axis, 'hex_fitting');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'hex_fitting rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'hex_fitting at', scope);

  const totalH = h + collarH;
  const z0 = anchor === 'base' ? 0 : anchor === 'top' || anchor === 'collar_top' ? -totalH : -totalH / 2;

  let rootIdx = buildChamferedHexSolid(ctx, af, h, z0, chamfer);

  if (collarD > 0 && collarH > 0) {
    const rCol = collarD / 2;
    const overlap = Math.min(h * 0.3, 0.8);
    const cCol = Math.min(collarH * 0.25, rCol * 0.16, 0.6);
    const collarIdx = buildRevolvedPolygon(ctx, [
      [0, z0 + h - overlap],
      [rCol, z0 + h - overlap],
      [rCol, z0 + totalH - cCol],
      [rCol - cCol, z0 + totalH],
      [0, z0 + totalH],
    ]);
    rootIdx = pushUnion(ctx, rootIdx, collarIdx);
  }

  if (bore > 0) {
    const borePad = Math.max(1.0, totalH * 0.15);
    const boreIdx = buildCylinderZ(ctx, bore / 2, z0 - borePad, totalH + 2 * borePad);
    rootIdx = pushDifference(ctx, rootIdx, boreIdx);
  }

  const finalIdx = applyAxisRotAt(ctx, rootIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  const anchors: { name: string; at: readonly [number, number, number]; dir: readonly [number, number, number] }[] = [
    { name: 'base', at: [0, 0, z0], dir: [0, 0, -1] },
    { name: 'top', at: [0, 0, z0 + totalH], dir: [0, 0, 1] },
    { name: 'center', at: [0, 0, z0 + totalH / 2], dir: [0, 0, 1] },
  ];
  if (collarH > 0) {
    anchors.push({ name: 'collar_top', at: [0, 0, z0 + totalH], dir: [0, 0, 1] });
  }
  registerCotsAnchors(id, anchors, axis, rot, at, scope);
}

function emitElbowFitting(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_ELBOW_FITTING_KEYS, 'elbow_fitting');

  const bore = reqPosLen(kv, 'bore', env, 'elbow_fitting');
  const od = reqPosLen(kv, 'od', env, 'elbow_fitting');
  if (od <= bore * 1.05) {
    throw new Error(`elbow_fitting od (${od} mm) must be > 1.05 * bore (${(bore * 1.05).toFixed(2)} mm)`);
  }
  const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'elbow_fitting angle') : 90;
  if (!Number.isFinite(angle) || angle < 45 || angle > 135) {
    throw new Error(`elbow_fitting angle (${angle} deg) must be in [45, 135]`);
  }
  const rOd = od / 2;
  const rBore = bore / 2;
  const angRad = (angle * Math.PI) / 180;
  const tanHalf = Math.tan(angRad / 2);
  const hexAf = optLen(kv, 'hex_af', env, 'elbow_fitting', true) ?? 0;
  if (hexAf > 0 && hexAf <= od * 1.02) {
    throw new Error(`elbow_fitting hex_af (${hexAf} mm) must be > 1.02 * od (${(od * 1.02).toFixed(2)} mm)`);
  }
  const minBendR = rOd * 1.04;
  // buildFilletedPolylineSweepCurvePath clamps fillet tangent length to <= 0.45 * legLen,
  // so guarantee minLeg leaves enough room for a non-self-intersecting bend radius > rOd.
  const minLegForBend = (minBendR * tanHalf) / 0.44;
  const minStraight = hexAf > 0 ? Math.max(1.8, od * 0.14) : 0.6;
  const minLeg = Math.max(od * 0.65, minLegForBend + minStraight);
  const defaultLeg = Math.max(od * 1.45, minLeg + od * 0.45, 12);
  const q6 = (v: number): number => Number(v.toFixed(6));
  const leg1 = q6(optLen(kv, 'leg1', env, 'elbow_fitting', false) ?? defaultLeg);
  const leg2 = q6(optLen(kv, 'leg2', env, 'elbow_fitting', false) ?? (kv.leg1 !== undefined ? leg1 : defaultLeg));
  if (leg1 < minLeg || leg2 < minLeg) {
    throw new Error(`elbow_fitting leg1/leg2 must be >= ${minLeg.toFixed(2)} mm for angle=${angle} deg and od=${od} mm`);
  }

  const anchor = parseElbowAnchor(kv.anchor);
  const axis = parseAxisOpt(kv.axis, 'elbow_fitting');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'elbow_fitting rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'elbow_fitting at', scope);

  const d2x = Math.sin(angRad);
  const d2z = Math.cos(angRad);
  // Port 1 extends along -Z from corner [0,0,0] to [0,0,-leg1].
  // Port 2 extends along dir2 = [sin(angle), 0, cos(angle)] (for 90 deg: +X) from [0,0,0] to dir2 * leg2.
  // Quantize to 6 decimals matching decompiler fmtNum precision so compile & round-trip recompile are bit-identical.
  const port1Local: [number, number, number] = [0, 0, q6(-leg1)];
  const port2Local: [number, number, number] = [q6(d2x * leg2), 0, q6(d2z * leg2)];
  const centerLocal: [number, number, number] = [0.5 * port2Local[0], 0, 0.5 * (port1Local[2] + port2Local[2])];
  const shift: [number, number, number] =
    anchor === 'port1' ? [-port1Local[0], -port1Local[1], -port1Local[2]]
      : anchor === 'port2' ? [-port2Local[0], -port2Local[1], -port2Local[2]]
        : anchor === 'center' ? [-centerLocal[0], -centerLocal[1], -centerLocal[2]]
          : [0, 0, 0];

  // Smooth forged mandrel-bent hollow elbow via exact C1 rational NURBS sweep-curve (zero crossing-cylinder tangencies!).
  const minLegs = Math.min(leg1, leg2);
  const maxBendRFromClamp = (minLegs * 0.44) / tanHalf;
  const maxStraightReserve = hexAf > 0 ? Math.min(minLegs * 0.42, hexAf * 0.55) : 0.6;
  const maxBendRFromReserve = (minLegs - maxStraightReserve) / tanHalf;
  const bendR = q6(Math.max(minBendR, Math.min(rOd * 1.38, maxBendRFromClamp, maxBendRFromReserve)));
  const tangentLen = Math.min(bendR * tanHalf, minLegs * 0.45);
  const curvePath = buildFilletedPolylineSweepCurvePath(
    [port1Local, [0, 0, 0], port2Local],
    bendR,
    { clampToSegments: true, minBendRadius: rOd + 1e-3, label: 'elbow_fitting bend' },
  );
  const pipeSkIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: rOd,
    holes: [[{ kind: 'arc', start: [rBore, 0], center: [0, 0], direction: 'ccw' }]],
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  let rootIdx = ctx.pushNode({
    kind: 'sweep-curve',
    sketch: pipeSkIdx,
    name: id,
    path: curvePath,
  });

  // Optional 30-deg chamfered hex compression collars on both straight port legs.
  // Each collar carries an inner bore rMid strictly inside the pipe wall (rBore < rMid < rOd),
  // and Leg 2 is unioned in its canonical Z-aligned frame (rotate -angle -> union -> rotate +angle)
  // so every plane-cylinder intersection stays strictly axis-aligned across all angles [45, 135] deg.
  if (hexAf > 0) {
    const straight1 = Math.max(1.2, leg1 - tangentLen);
    const straight2 = Math.max(1.2, leg2 - tangentLen);
    const lip1 = q6(Math.min(straight1 * 0.16, 1.5));
    const lip2 = q6(Math.min(straight2 * 0.16, 1.5));
    const hNut = q6(Math.min(straight1 - lip1 - 0.3, straight2 - lip2 - 0.3, hexAf * 0.52));
    if (hNut > 0.8) {
      const rMid = q6((rBore + rOd) * 0.5);
      const nut1Idx = buildChamferedHexSolid(ctx, hexAf, hNut, q6(-leg1 + lip1), true, rMid);
      rootIdx = pushUnion(ctx, rootIdx, nut1Idx);

      const alignedForLeg2 = ctx.applyTransforms(rootIdx, [0, -angle, 0], [0, 0, 0]);
      const nut2Idx = buildChamferedHexSolid(ctx, hexAf, hNut, q6(leg2 - lip2 - hNut), true, rMid);
      const unionedLeg2 = pushUnion(ctx, alignedForLeg2, nut2Idx);
      rootIdx = ctx.applyTransforms(unionedLeg2, [0, angle, 0], [0, 0, 0]);
    }
  }

  const shiftedIdx = (shift[0] !== 0 || shift[1] !== 0 || shift[2] !== 0)
    ? ctx.applyTransforms(rootIdx, [0, 0, 0], shift)
    : rootIdx;
  const finalIdx = applyAxisRotAt(ctx, shiftedIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  const addShift = (p: readonly [number, number, number]): [number, number, number] => [
    p[0] + shift[0],
    p[1] + shift[1],
    p[2] + shift[2],
  ];
  registerCotsAnchors(
    id,
    [
      { name: 'corner', at: addShift([0, 0, 0]), dir: [0, 0, 1] },
      { name: 'port1', at: addShift(port1Local), dir: [0, 0, -1] },
      { name: 'port2', at: addShift(port2Local), dir: [d2x, 0, d2z] },
      { name: 'center', at: addShift(centerLocal), dir: [0, 0, 1] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

function emitRubberFoot(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_RUBBER_FOOT_KEYS, 'rubber_foot');

  const od = reqPosLen(kv, 'od', env, 'rubber_foot');
  const hKey = kv.h !== undefined ? 'h' : 'height';
  const h = reqPosLen(kv, hKey, env, 'rubber_foot');
  const taperDeg = kv.taper_deg !== undefined ? evalAngleExpr(kv.taper_deg, env, 'rubber_foot taper_deg') : 8;
  if (!Number.isFinite(taperDeg) || taperDeg < 0 || taperDeg > 40) {
    throw new Error(`rubber_foot taper_deg (${taperDeg} deg) must be in [0, 40]`);
  }
  const rTop = od / 2;
  const rBot = rTop - h * Math.tan((taperDeg * Math.PI) / 180);
  if (!(rBot > rTop * 0.25)) {
    throw new Error(`rubber_foot taper_deg (${taperDeg} deg) collapses bottom radius below 25% of od`);
  }
  const recessD = optLen(kv, 'recess_d', env, 'rubber_foot', true) ?? 0;
  const boltD = optLen(kv, 'bolt_d', env, 'rubber_foot', true) ?? 0;
  if (recessD > 0 && recessD >= rBot * 1.80) {
    throw new Error(`rubber_foot recess_d (${recessD} mm) must be < 1.80 * bottom radius (${(rBot * 1.80).toFixed(2)} mm)`);
  }
  if (boltD > 0) {
    const maxBolt = recessD > 0 ? recessD * 0.92 : rBot * 1.60;
    if (boltD >= maxBolt) {
      throw new Error(`rubber_foot bolt_d (${boltD} mm) must be < ${maxBolt.toFixed(2)} mm`);
    }
  }

  const anchor = parseStdAnchor(kv.anchor, 'base', 'rubber_foot');
  const axis = parseAxisOpt(kv.axis, 'rubber_foot');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'rubber_foot rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'rubber_foot at', scope);

  const z0 = anchor === 'base' ? 0 : anchor === 'top' ? -h : -h / 2;
  const z1 = z0 + h;
  const rRec = recessD / 2;
  const rBolt = boltD / 2;
  const maxBotC = Math.min(h * 0.16, (rBot - rRec) * 0.35, 0.9);
  const cBot = maxBotC > 0.08 ? maxBotC : 0;
  const zRec = z0 + h * 0.45;

  const pts: [number, number][] = [];
  if (rBolt > 0 && rRec > 0) {
    pts.push([rBolt, zRec], [rRec, zRec], [rRec, z0]);
  } else if (rRec > 0) {
    pts.push([0, zRec], [rRec, zRec], [rRec, z0]);
  } else if (rBolt > 0) {
    pts.push([rBolt, z0]);
  } else {
    pts.push([0, z0]);
  }
  if (cBot > 0) {
    pts.push([rBot - cBot, z0], [rBot, z0 + cBot]);
  } else {
    pts.push([rBot, z0]);
  }
  pts.push([rTop, z1], [rBolt > 0 ? rBolt : 0, z1]);

  const rootIdx = buildRevolvedPolygon(ctx, pts);
  const finalIdx = applyAxisRotAt(ctx, rootIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  registerCotsAnchors(
    id,
    [
      { name: 'base', at: [0, 0, z0], dir: [0, 0, -1] },
      { name: 'top', at: [0, 0, z1], dir: [0, 0, 1] },
      { name: 'center', at: [0, 0, z0 + h / 2], dir: [0, 0, 1] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

function emitToggleSwitch(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_TOGGLE_SWITCH_KEYS, 'toggle_switch');

  const bushingD = optLen(kv, 'bushing_d', env, 'toggle_switch', false) ?? 6.35;
  const bushingH = optLen(kv, 'bushing_h', env, 'toggle_switch', false) ?? 8.0;
  const leverLen = optLen(kv, 'lever_len', env, 'toggle_switch', false) ?? 14.5;
  const leverAngle = kv.lever_angle !== undefined
    ? evalAngleExpr(kv.lever_angle, env, 'toggle_switch lever_angle')
    : 22;
  if (!Number.isFinite(leverAngle) || leverAngle < -45 || leverAngle > 45) {
    throw new Error(`toggle_switch lever_angle (${leverAngle} deg) must be in [-45, 45]`);
  }
  const hasNut = kv.nut !== undefined ? parseStrictBool(kv.nut, 'toggle_switch nut', true) : true;

  const anchor = parseToggleSwitchAnchor(kv.anchor);
  const axis = parseAxisOpt(kv.axis, 'toggle_switch');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'toggle_switch rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'toggle_switch at', scope);

  const angRad = (leverAngle * Math.PI) / 180;
  const sinAbs = Math.sin(Math.abs(angRad));
  const cosAbs = Math.cos(Math.abs(angRad));
  const rNeckRaw = Math.max(0.75, bushingD * 0.19);
  const pivotZ0 = rNeckRaw * sinAbs + 0.45 > bushingH * 0.72
    ? Math.min(bushingH * 0.88, rNeckRaw * sinAbs + 0.45)
    : bushingH * 0.72;
  const rNeck = sinAbs > 1e-6
    ? Math.min(rNeckRaw, Math.max(0.35, (pivotZ0 * 0.82) / sinAbs))
    : rNeckRaw;
  const minClearAboveBase = Math.min(0.18, bushingH * 0.08);
  const maxEmbedForBase = Math.max(0.05, (pivotZ0 - rNeck * sinAbs - minClearAboveBase) / cosAbs);
  const embedDepth = Math.min(bushingH * 0.45, 2.5, maxEmbedForBase);
  const tipZ0 = pivotZ0 + leverLen * Math.cos(angRad);
  const zOff = anchor === 'base' || anchor === 'panel' ? 0 : anchor === 'top' ? -tipZ0 : -tipZ0 / 2;

  // 1. Cylindrical threaded bushing with subtle top chamfer
  const rBush = bushingD / 2;
  const cBush = Math.min(bushingH * 0.14, rBush * 0.22, 0.6);
  let rootIdx = buildRevolvedPolygon(ctx, [
    [0, zOff],
    [rBush, zOff],
    [rBush, zOff + bushingH - cBush],
    [rBush - cBush, zOff + bushingH],
    [0, zOff + bushingH],
  ]);

  // 2. Chamfered hex panel-mount nut flush with panel face (zOff)
  if (hasNut) {
    const nutAf = bushingD * 1.48;
    const nutH = Math.min(bushingH * 0.45, Math.max(2.0, bushingD * 0.42));
    const nutIdx = buildChamferedHexSolid(ctx, nutAf, nutH, zOff, true);
    rootIdx = pushUnion(ctx, rootIdx, nutIdx);
  }

  // 3. Tapered bat-handle toggle lever with analytic spherical dome tip
  const rTip = Math.max(rNeck * 1.25, Math.min(bushingD * 0.34, leverLen * 0.22));
  const shaftTopZ = Math.max(rTip + 0.5, leverLen - rTip);
  // Compute tangent transition from cone neck to spherical tip dome of radius rTip centered at [0, shaftTopZ]
  const leverSegs: LoopSegment[] = [
    { kind: 'line', start: [0, -embedDepth] },
    { kind: 'line', start: [rNeck, -embedDepth] },
    { kind: 'arc', start: [rTip, shaftTopZ], center: [0, shaftTopZ], direction: 'ccw' },
    { kind: 'line', start: [0, shaftTopZ + rTip] },
  ];
  const leverSkIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'loop',
    segments: leverSegs,
    plane: revolvePlaneForAxis('z'),
  });
  const leverRevIdx = ctx.pushNode({ kind: 'revolve', sketch: leverSkIdx, axis: 'y', angle: 360 });
  const leverPlacedIdx = ctx.applyTransforms(leverRevIdx, [0, leverAngle, 0], [0, 0, zOff + pivotZ0]);
  rootIdx = pushUnion(ctx, rootIdx, leverPlacedIdx);

  const finalIdx = applyAxisRotAt(ctx, rootIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  const tipLocal: [number, number, number] = [
    leverLen * Math.sin(angRad),
    0,
    zOff + pivotZ0 + leverLen * Math.cos(angRad),
  ];
  registerCotsAnchors(
    id,
    [
      { name: 'panel', at: [0, 0, zOff], dir: [0, 0, -1] },
      { name: 'base', at: [0, 0, zOff], dir: [0, 0, -1] },
      { name: 'tip', at: tipLocal, dir: [Math.sin(angRad), 0, Math.cos(angRad)] },
      { name: 'center', at: [0, 0, zOff + tipZ0 / 2], dir: [0, 0, 1] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

function buildKnurledBandPolygon(rOuter: number, rValley: number, ribs: number): [number, number][] {
  const pts: [number, number][] = [];
  const step = (2 * Math.PI) / ribs;
  for (let i = 0; i < ribs; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 0.5;
    pts.push([q6(rOuter * Math.cos(a0)), q6(rOuter * Math.sin(a0))]);
    pts.push([q6(rValley * Math.cos(a1)), q6(rValley * Math.sin(a1))]);
  }
  return pts;
}

function emitControlKnob(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CONTROL_KNOB_KEYS, 'control_knob');

  const od = reqPosLen(kv, 'od', env, 'control_knob');
  const hKey = kv.h !== undefined ? 'h' : 'height';
  const h = reqPosLen(kv, hKey, env, 'control_knob');
  const rawStyle = kv.style !== undefined ? unquote(kv.style).toLowerCase() : 'skirted';
  if (rawStyle !== 'knurled' && rawStyle !== 'fluted' && rawStyle !== 'skirted') {
    throw new Error(`Invalid control_knob style "${kv.style}" (expected knurled | fluted | skirted)`);
  }
  const style: KnobStyle = rawStyle;
  const skirtD = optLen(kv, 'skirt_d', env, 'control_knob', true) ?? (style === 'skirted' ? od * 1.24 : 0);
  const skirtH = optLen(kv, 'skirt_h', env, 'control_knob', true) ?? (style === 'skirted' ? h * 0.24 : 0);
  const bore = optLen(kv, 'bore', env, 'control_knob', true) ?? 0;
  const pointer = kv.pointer !== undefined
    ? parseStrictBool(kv.pointer, 'control_knob pointer', style === 'skirted')
    : style === 'skirted';

  if ((skirtD > 0) !== (skirtH > 0)) {
    throw new Error('control_knob skirt requires both skirt_d > 0 and skirt_h > 0');
  }
  if (skirtD > 0) {
    if (skirtD < od * 1.02) {
      throw new Error(`control_knob skirt_d (${skirtD} mm) must be >= 1.02 * od (${(od * 1.02).toFixed(2)} mm)`);
    }
    if (skirtH >= h * 0.65) {
      throw new Error(`control_knob skirt_h (${skirtH} mm) must be < 0.65 * h (${(h * 0.65).toFixed(2)} mm)`);
    }
  }
  if (bore >= od * 0.70) {
    throw new Error(`control_knob bore (${bore} mm) must be < 0.70 * od (${(od * 0.70).toFixed(2)} mm)`);
  }

  const anchor = parseStdAnchor(kv.anchor, 'base', 'control_knob');
  const axis = parseAxisOpt(kv.axis, 'control_knob');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'control_knob rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'control_knob at', scope);

  const z0 = anchor === 'base' ? 0 : anchor === 'top' ? -h : -h / 2;
  const z1 = z0 + h;
  const rBody = od / 2;
  const rSkirt = skirtD / 2;
  const cTop = Math.min(h * 0.14, rBody * 0.16, 1.8);
  const rBore = bore / 2;
  const boreDepth = h * 0.70;
  const rTopBarrel = style === 'skirted' ? Math.max(rBody * 0.88, rBody - (h - skirtH) * 0.05) : rBody;

  const gripMarginBot = skirtH > 0 ? Math.min(0.6, (h - skirtH) * 0.06) : Math.min(0.6, h * 0.08);
  const gripZ0 = z0 + skirtH + gripMarginBot;
  const gripZ1 = z1 - cTop * 1.15;
  const gripH = Math.max(0, gripZ1 - gripZ0);
  const knurlRibDepth = style === 'knurled' ? Math.min(0.65, rBody * 0.055) : 0;
  const knurlROuter = rBody;
  const knurlRValley = rBody - knurlRibDepth;
  const knurlCoreGap = Math.min(0.25, Math.max(0.06, rBody * 0.03));
  const rBarrel = style === 'knurled'
    ? Math.min(knurlRValley - knurlCoreGap, Math.max(rBore + Math.min(0.4, (knurlRValley - rBore) * 0.5), knurlRValley - 0.25))
    : rBody;
  const rTopKnob = style === 'skirted' ? rTopBarrel : rBarrel;

  // 1. Base revolved knob body (with optional blind shaft bore built directly into the revolve profile!)
  const pts: [number, number][] = [];
  if (rBore > 0) {
    pts.push([0, z0 + boreDepth], [rBore, z0 + boreDepth], [rBore, z0]);
  } else {
    pts.push([0, z0]);
  }
  if (rSkirt > 0 && skirtH > 0) {
    const cSkirt = Math.min(skirtH * 0.25, (rSkirt - rBarrel) * 0.35, 0.8);
    pts.push(
      [rSkirt, z0],
      [rSkirt, z0 + skirtH - cSkirt],
      [rSkirt - cSkirt, z0 + skirtH],
      [rBarrel, z0 + skirtH],
    );
  } else {
    pts.push([rBarrel, z0]);
  }
  pts.push(
    [rTopKnob, z1 - cTop],
    [rTopKnob - cTop, z1],
    [0, z1],
  );
  let rootIdx = buildRevolvedPolygon(ctx, pts);

  // 2. Style-specific grip geometry (strictly bounded within [z0 + skirtH, z1 - cTop])
  if (style === 'knurled' && gripH > 0.12) {
    const ribs = Math.max(18, Math.min(36, Math.round(od * 1.15)));
    const bandSkIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'polygon',
      points: buildKnurledBandPolygon(knurlROuter, knurlRValley, ribs),
      plane: { origin: [0, 0, q6(gripZ0)], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const bandIdx = ctx.pushNode({ kind: 'extrude', sketch: bandSkIdx, height: q6(gripH) });
    rootIdx = pushUnion(ctx, rootIdx, bandIdx);
  } else if (style === 'fluted' && gripH > 0.14) {
    const nFlutes = Math.max(8, Math.min(16, Math.round(od * 0.42)));
    const rFlute = Math.max(0.65, Math.min((Math.PI * od) / (nFlutes * 3.6), rBody * 0.14));
    const fluteOrbit = rBody + rFlute * 0.38;
    const fluteZ0 = gripZ0 + gripH * 0.06;
    const fluteH = gripH * 0.88;
    for (let i = 0; i < nFlutes; i++) {
      const a = (i * 2 * Math.PI) / nFlutes;
      const fIdx = buildCylinderZ(ctx, rFlute, fluteZ0, fluteH, fluteOrbit * Math.cos(a), fluteOrbit * Math.sin(a));
      rootIdx = pushDifference(ctx, rootIdx, fIdx);
    }
  }

  // 3. Optional raised pointer indicator bar on top face (strictly seated within flat top cap disk)
  if (pointer) {
    const rFlatCap = Math.max(0.2, rTopKnob - cTop);
    const ptrW = Math.min(Math.max(0.35, Math.min(rBody * 0.18, 2.4)), rFlatCap * 0.45);
    const maxPtrX1 = Math.sqrt(Math.max(0, (rFlatCap * 0.94) ** 2 - (ptrW / 2) ** 2));
    const ptrX0 = Math.min(rFlatCap * 0.22, maxPtrX1 * 0.30);
    const ptrLen = Math.max(0.2, Math.min(rFlatCap * 0.72, maxPtrX1 - ptrX0));
    const ptrH = Math.min(Math.max(0.25, h * 0.09), 1.3);
    const embed = Math.min(h * 0.18, 1.2);
    const ptrIdx = buildBoxZ(ctx, ptrX0, -ptrW / 2, ptrX0 + ptrLen, ptrW / 2, z1 - embed, ptrH + embed);
    rootIdx = pushUnion(ctx, rootIdx, ptrIdx);
  }

  const finalIdx = applyAxisRotAt(ctx, rootIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  registerCotsAnchors(
    id,
    [
      { name: 'base', at: [0, 0, z0], dir: [0, 0, -1] },
      { name: 'top', at: [0, 0, z1], dir: [0, 0, 1] },
      { name: 'center', at: [0, 0, z0 + h / 2], dir: [0, 0, 1] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

export function tryEmitCotsHardwareStatement(
  text: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^hex_fitting\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitHexFitting(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^elbow_fitting\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitElbowFitting(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^rubber_foot\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitRubberFoot(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^toggle_switch\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitToggleSwitch(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^control_knob\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitControlKnob(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  return false;
}
