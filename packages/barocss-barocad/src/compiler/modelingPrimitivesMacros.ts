import type { LoopSegment } from '@barocss/cad-model/doc';
import type { BarocadAnchorSpec } from '../types.js';
import { resolvePointRefOrVec3, transformAnchor } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseKvArgs,
  parseQuotedString,
  revolvePlaneForAxis,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

type Kv = Record<string, string>;
type Env = Readonly<Record<string, number>>;
type Axis = 'x' | 'y' | 'z';
type TubeAnchor = 'center' | 'bottom' | 'top' | 'base';
type ClampAnchor = 'center' | 'bottom' | 'top' | 'ear_mid' | 'base';
type PanelSocketAnchor = 'flange_bottom' | 'center' | 'top' | 'base';

const PLACE_KEYS = ['axis', 'at', 'rot', 'anchor', 'color', 'material'] as const;
const makeKeySet = (fields: readonly string[]): ReadonlySet<string> => new Set([...fields, ...PLACE_KEYS]);

const VALID_TUBE_KEYS = makeKeySet(['od', 'r_out', 'id', 'r_in', 'h', 'height', 'depth', 'chamfer']);
const VALID_CLAMP_RING_KEYS = makeKeySet(['id', 'od', 'h', 'height', 'slit', 'ear_len', 'ear_h', 'ear_t', 'bolt_d']);
const VALID_PANEL_SOCKET_KEYS = makeKeySet([
  'od', 'body_d', 'bore_d', 'flange_h', 'body_h', 'pin_count', 'pin_ring_d', 'pin_d',
]);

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

function parseTubeAnchor(raw: string | undefined, construct: string): TubeAnchor {
  if (raw === undefined) return 'center';
  const c = unquote(raw).toLowerCase();
  if (c === 'center' || c === 'bottom' || c === 'top' || c === 'base') return c;
  throw new Error(`Invalid ${construct} anchor "${raw}" (expected center | bottom | top)`);
}

function parseClampAnchor(raw: string | undefined): ClampAnchor {
  if (raw === undefined) return 'center';
  const c = unquote(raw).toLowerCase();
  if (c === 'center' || c === 'bottom' || c === 'top' || c === 'ear_mid' || c === 'base') return c;
  throw new Error(`Invalid clamp_ring anchor "${raw}" (expected center | bottom | top | ear_mid)`);
}

function parsePanelSocketAnchor(raw: string | undefined): PanelSocketAnchor {
  if (raw === undefined) return 'flange_bottom';
  const c = unquote(raw).toLowerCase();
  if (c === 'flange_bottom' || c === 'center' || c === 'top' || c === 'base') return c;
  throw new Error(`Invalid panel_socket anchor "${raw}" (expected flange_bottom | center | top)`);
}

function reqPosLen(kv: Kv, key: string, env: Env, construct: string): number {
  if (kv[key] === undefined) {
    throw new Error(`${construct} ${key} is required`);
  }
  const v = evalLengthExpr(kv[key], env, `${construct} ${key}`);
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`${construct} ${key} must be positive (got ${kv[key]})`);
  }
  return v;
}

function optLen(kv: Kv, key: string, env: Env, construct: string, allowZero = true): number | undefined {
  if (kv[key] === undefined) return undefined;
  const v = evalLengthExpr(kv[key], env, `${construct} ${key}`);
  if (!Number.isFinite(v) || (allowZero ? v < 0 : v <= 0)) {
    throw new Error(`${construct} ${key} must be ${allowZero ? 'non-negative' : 'positive'} (got ${kv[key]})`);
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

function registerMacroAnchors(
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

function pushUnion(ctx: SliceEvaluatorContext, a: number, b: number): number {
  return ctx.pushNode({
    kind: 'union',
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

function buildRevolvedPolygon(ctx: SliceEvaluatorContext, pts: readonly [number, number][]): number {
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'polygon',
    points: pts.map(([r, z]) => [q6(r), q6(z)] as [number, number]),
    plane: revolvePlaneForAxis('z'),
  });
  return ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
}

function buildHollowCylinderZ(
  ctx: SliceEvaluatorContext,
  rOut: number,
  rIn: number,
  z0: number,
  h: number,
): number {
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: q6(rOut),
    holes: [[{ kind: 'arc', start: [q6(rIn), 0], center: [0, 0], direction: 'ccw' }]],
    plane: { origin: [0, 0, q6(z0)], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: q6(h) });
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
    center: [q6(cx), q6(cy)],
    radius: q6(r),
    plane: { origin: [0, 0, q6(z0)], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: q6(h) });
}

function buildCylinderY(
  ctx: SliceEvaluatorContext,
  r: number,
  cx: number,
  y0: number,
  cz: number,
  h: number,
): number {
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: q6(r),
    plane: { origin: [q6(cx), q6(y0), q6(cz)], normal: [0, 1, 0], xAxis: [1, 0, 0] },
  });
  return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: q6(h) });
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
    min: [q6(minX), q6(minY)],
    max: [q6(maxX), q6(maxY)],
    plane: { origin: [0, 0, q6(z0)], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: q6(h) });
}

/**
 * `tube` (alias `annulus`): Hollow cylindrical collar/ring primitive (#5855).
 * Prevents overlapping coaxial collars (`pan_collar` / `lock_ring`) and coplanar Z-fighting.
 */
function emitTube(
  construct: 'tube' | 'annulus',
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_TUBE_KEYS, construct);

  if (kv.od !== undefined && kv.r_out !== undefined) {
    throw new Error(`Invalid dimension in ${construct}: specify either od or r_out, not both`);
  }
  if (kv.id !== undefined && kv.r_in !== undefined) {
    throw new Error(`Invalid dimension in ${construct}: specify either id or r_in, not both`);
  }

  const rOut = kv.od !== undefined
    ? reqPosLen(kv, 'od', env, construct) / 2
    : kv.r_out !== undefined
      ? reqPosLen(kv, 'r_out', env, construct)
      : (() => { throw new Error(`${construct} od is required`); })();
  const rIn = kv.id !== undefined
    ? reqPosLen(kv, 'id', env, construct) / 2
    : kv.r_in !== undefined
      ? reqPosLen(kv, 'r_in', env, construct)
      : (() => { throw new Error(`${construct} id is required`); })();

  if (rIn >= rOut - 1e-6) {
    throw new Error(`${construct} id (${(2 * rIn).toFixed(3)} mm) must be less than od (${(2 * rOut).toFixed(3)} mm)`);
  }

  const hKey = kv.h !== undefined ? 'h' : kv.height !== undefined ? 'height' : kv.depth !== undefined ? 'depth' : 'h';
  const h = reqPosLen(kv, hKey, env, construct);
  const chamfer = optLen(kv, 'chamfer', env, construct, true) ?? 0;
  const wall = rOut - rIn;
  if (chamfer > 0) {
    if (chamfer >= wall - 1e-4) {
      throw new Error(`${construct} chamfer (${chamfer} mm) must be less than wall thickness (${wall.toFixed(3)} mm)`);
    }
    if (2 * chamfer >= h - 1e-4) {
      throw new Error(`${construct} chamfer (${chamfer} mm) must be less than half of height (${(h / 2).toFixed(3)} mm)`);
    }
  }

  const anchor = parseTubeAnchor(kv.anchor, construct);
  const axis = parseAxisOpt(kv.axis, construct);
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], `${construct} rot`);
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', `${construct} at`, scope);

  const z0 = anchor === 'bottom' || anchor === 'base' ? 0 : anchor === 'top' ? -h : -h / 2;
  const z1 = z0 + h;

  const rootIdx = chamfer > 0
    ? buildRevolvedPolygon(ctx, [
        [rIn, z0],
        [rOut - chamfer, z0],
        [rOut, z0 + chamfer],
        [rOut, z1 - chamfer],
        [rOut - chamfer, z1],
        [rIn, z1],
      ])
    : buildHollowCylinderZ(ctx, rOut, rIn, z0, h);

  const finalIdx = applyAxisRotAt(ctx, rootIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  registerMacroAnchors(
    id,
    [
      { name: 'center', at: [0, 0, z0 + h / 2], dir: [0, 0, 1] },
      { name: 'bottom', at: [0, 0, z0], dir: [0, 0, -1] },
      { name: 'base', at: [0, 0, z0], dir: [0, 0, -1] },
      { name: 'top', at: [0, 0, z1], dir: [0, 0, 1] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

/**
 * `clamp_ring`: Cylindrical split clamp collar with axial slit, twin clamping ears,
 * and transverse clamping bolt bore (#5833).
 */
function emitClampRing(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CLAMP_RING_KEYS, 'clamp_ring');

  const idVal = reqPosLen(kv, 'id', env, 'clamp_ring');
  const odVal = reqPosLen(kv, 'od', env, 'clamp_ring');
  if (idVal >= odVal - 1e-4) {
    throw new Error(`clamp_ring id (${idVal} mm) must be less than od (${odVal} mm)`);
  }
  const hKey = kv.h !== undefined ? 'h' : kv.height !== undefined ? 'height' : 'h';
  const h = reqPosLen(kv, hKey, env, 'clamp_ring');

  const rIn = idVal / 2;
  const rOut = odVal / 2;
  const wall = rOut - rIn;

  const slit = optLen(kv, 'slit', env, 'clamp_ring', false) ?? q6(Math.min(2.0, rIn * 0.5));
  const halfSlit = slit / 2;
  if (halfSlit >= rIn * 0.85) {
    throw new Error(`clamp_ring slit (${slit} mm) must be less than 0.85 * id (${(idVal * 0.85).toFixed(3)} mm)`);
  }

  const earH = optLen(kv, 'ear_h', env, 'clamp_ring', false) ?? h;
  if (earH > h + 1e-6) {
    throw new Error(`clamp_ring ear_h (${earH} mm) is out of range (expected 0..${h} mm)`);
  }

  const maxSafeEarT = Math.max(1e-3, rOut * 0.80 - halfSlit);
  const defaultEarT = q6(Math.min(Math.max(wall * 0.85, Math.min(3.0, rOut * 0.45)), maxSafeEarT));
  const earT = optLen(kv, 'ear_t', env, 'clamp_ring', false) ?? defaultEarT;
  const halfEarSpan = halfSlit + earT;
  if (halfEarSpan >= rOut * 0.86) {
    throw new Error(
      `clamp_ring slit/2 + ear_t (${halfEarSpan.toFixed(3)} mm) must be less than 0.86 * r_out (${(rOut * 0.86).toFixed(3)} mm)`,
    );
  }

  const explicitEarLen = optLen(kv, 'ear_len', env, 'clamp_ring', false);
  const explicitBoltD = optLen(kv, 'bolt_d', env, 'clamp_ring', true);
  const boltD = explicitBoltD !== undefined
    ? explicitBoltD
    : q6(Math.min(4.2, earH * 0.62, explicitEarLen !== undefined ? explicitEarLen * 0.58 : 4.2));
  const earLen = explicitEarLen !== undefined
    ? explicitEarLen
    : q6(Math.max(8.0, wall * 1.4, boltD * 2.2));

  if (boltD > 0) {
    if (boltD >= earH * 0.85) {
      throw new Error(`clamp_ring bolt_d (${boltD} mm) must be less than 0.85 * ear_h (${(earH * 0.85).toFixed(3)} mm)`);
    }
    if (boltD >= earLen * 0.82) {
      throw new Error(`clamp_ring bolt_d (${boltD} mm) must be less than 0.82 * ear_len (${(earLen * 0.82).toFixed(3)} mm)`);
    }
  }

  const anchor = parseClampAnchor(kv.anchor);
  const axis = parseAxisOpt(kv.axis, 'clamp_ring');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'clamp_ring rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'clamp_ring at', scope);

  const earMidX = q6(rOut + earLen / 2);
  const xEarEnd = q6(rOut + earLen);
  const z0 = anchor === 'bottom' || anchor === 'base' ? 0 : anchor === 'top' ? -h : -h / 2;
  const z1 = z0 + h;
  const zMid = z0 + h / 2;
  const shiftX = anchor === 'ear_mid' ? -earMidX : 0;

  let rootIdx: number;
  if (Math.abs(earH - h) <= 1e-4) {
    // Full-height ears: single analytic 2D closed loop extrusion (zero 3D booleans for ring + ears + slit!).
    // Split outer/inner circular arcs at the cardinal poles (0, ±R) and (-R, 0) so every arc spans <= 90 deg
    // and both compile & decompiled round-trip meshes hit exact cardinal AABB extrema (maxAabbDiffMm = 0).
    const xIn = Math.sqrt(rIn * rIn - halfSlit * halfSlit);
    const xAttach = Math.sqrt(rOut * rOut - halfEarSpan * halfEarSpan);
    const cleanSegments: LoopSegment[] = [
      { kind: 'line', start: [q6(xIn), q6(halfSlit)] },
      { kind: 'line', start: [xEarEnd, q6(halfSlit)] },
      { kind: 'line', start: [xEarEnd, q6(halfEarSpan)] },
      { kind: 'arc', start: [q6(xAttach), q6(halfEarSpan)], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [0, q6(rOut)], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [q6(-rOut), 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [0, q6(-rOut)], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [q6(xAttach), q6(-halfEarSpan)] },
      { kind: 'line', start: [xEarEnd, q6(-halfEarSpan)] },
      { kind: 'line', start: [xEarEnd, q6(-halfSlit)] },
      { kind: 'arc', start: [q6(xIn), q6(-halfSlit)], center: [0, 0], direction: 'cw' },
      { kind: 'arc', start: [0, q6(-rIn)], center: [0, 0], direction: 'cw' },
      { kind: 'arc', start: [q6(-rIn), 0], center: [0, 0], direction: 'cw' },
      { kind: 'arc', start: [0, q6(rIn)], center: [0, 0], direction: 'cw' },
    ];
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'loop',
      segments: cleanSegments,
      plane: { origin: [0, 0, q6(z0)], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    rootIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: q6(h) });
  } else {
    // Reduced-height ears (`ear_h < h`): hollow tube + embedded ear boss (zero coplanar/tangent overlap) -> slit cut.
    const tubeIdx = buildHollowCylinderZ(ctx, rOut, rIn, z0, h);
    const rEmbed = rOut - 0.10 * wall;
    const xEmbed = Math.sqrt(rEmbed * rEmbed - halfEarSpan * halfEarSpan);
    const earZ0 = zMid - earH / 2;
    const earSegs: LoopSegment[] = [
      { kind: 'line', start: [q6(xEmbed), q6(-halfEarSpan)] },
      { kind: 'line', start: [xEarEnd, q6(-halfEarSpan)] },
      { kind: 'line', start: [xEarEnd, q6(halfEarSpan)] },
      { kind: 'arc', start: [q6(xEmbed), q6(halfEarSpan)], center: [0, 0], direction: 'cw' },
    ];
    const earSkIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'loop',
      segments: earSegs,
      plane: { origin: [0, 0, q6(earZ0)], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const earIdx = ctx.pushNode({ kind: 'extrude', sketch: earSkIdx, height: q6(earH) });
    const joinedIdx = pushUnion(ctx, tubeIdx, earIdx);
    const zPad = Math.max(1.0, h * 0.15);
    const slitBoxIdx = buildBoxZ(ctx, 0, -halfSlit, xEarEnd + 2.0, halfSlit, z0 - zPad, h + 2 * zPad);
    rootIdx = pushDifference(ctx, joinedIdx, slitBoxIdx);
  }

  if (boltD > 0) {
    const boltPad = Math.max(1.5, earT * 0.5);
    const boltCylIdx = buildCylinderY(
      ctx,
      boltD / 2,
      earMidX,
      -(halfEarSpan + boltPad),
      zMid,
      2 * (halfEarSpan + boltPad),
    );
    rootIdx = pushDifference(ctx, rootIdx, boltCylIdx);
  }

  const anchoredIdx = shiftX !== 0 ? ctx.applyTransforms(rootIdx, [0, 0, 0], [shiftX, 0, 0]) : rootIdx;
  const finalIdx = applyAxisRotAt(ctx, anchoredIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  registerMacroAnchors(
    id,
    [
      { name: 'center', at: [shiftX, 0, zMid], dir: [0, 0, 1] },
      { name: 'bottom', at: [shiftX, 0, z0], dir: [0, 0, -1] },
      { name: 'base', at: [shiftX, 0, z0], dir: [0, 0, -1] },
      { name: 'top', at: [shiftX, 0, z1], dir: [0, 0, 1] },
      { name: 'ear_mid', at: [earMidX + shiftX, 0, zMid], dir: [1, 0, 0] },
      { name: 'bolt_axis', at: [earMidX + shiftX, 0, zMid], dir: [0, 1, 0] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

/**
 * `panel_socket`: Recessed/flanged circular vacuum-tube or panel connector socket (#5842).
 * Default `anchor=flange_bottom` sits at `Z=0` so mounting on a chassis top face produces 0 mm^3 interference.
 */
function emitPanelSocket(
  id: string,
  rest: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  assertUniqueBodyId(localBodies, id);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_PANEL_SOCKET_KEYS, 'panel_socket');

  const od = reqPosLen(kv, 'od', env, 'panel_socket');
  const rFlange = od / 2;

  const bodyD = optLen(kv, 'body_d', env, 'panel_socket', false) ?? q6(od * 0.74);
  if (bodyD >= od - 1e-4) {
    throw new Error(`panel_socket body_d (${bodyD} mm) must be less than od (${od} mm)`);
  }
  const rBody = bodyD / 2;

  const boreD = optLen(kv, 'bore_d', env, 'panel_socket', true) ?? q6(bodyD * 0.48);
  if (boreD >= bodyD * 0.92) {
    throw new Error(`panel_socket bore_d (${boreD} mm) must be less than 0.92 * body_d (${(bodyD * 0.92).toFixed(3)} mm)`);
  }
  const rBore = boreD / 2;

  const flangeH = optLen(kv, 'flange_h', env, 'panel_socket', false) ?? q6(Math.max(1.5, od * 0.09));
  const bodyH = optLen(kv, 'body_h', env, 'panel_socket', false) ?? q6(Math.max(3.0, od * 0.24));

  const pinCount = kv.pin_count !== undefined
    ? evalScalarExpr(kv.pin_count, env, 'panel_socket pin_count')
    : 0;
  if (!Number.isFinite(pinCount) || !Number.isInteger(pinCount) || pinCount < 0 || pinCount > 12) {
    throw new Error(`panel_socket pin_count (${kv.pin_count}) must be an integer (expected 0..12)`);
  }

  const rawFlangeC = Math.min(flangeH * 0.24, (rFlange - rBody) * 0.32, 0.5);
  const cFlange = rawFlangeC >= 0.05 ? q6(rawFlangeC) : 0;
  const rawBodyC = Math.min(bodyH * 0.18, (rBody - rBore) * 0.22, 0.55);
  const cBody = rawBodyC >= 0.05 ? q6(rawBodyC) : 0;

  let rPinRing = 0;
  let rPin = 0;
  const optPinRingD = optLen(kv, 'pin_ring_d', env, 'panel_socket', false);
  const optPinD = optLen(kv, 'pin_d', env, 'panel_socket', false);
  if (pinCount > 0) {
    const rFlatTopMax = rBody - cBody;
    const bandWidth = rFlatTopMax - rBore;
    if (bandWidth <= 0.6) {
      throw new Error('panel_socket pin ring width must be positive (increase body_d or decrease bore_d)');
    }
    rPinRing = optPinRingD !== undefined ? optPinRingD / 2 : q6((rBore + rFlatTopMax) * 0.5);
    const radialAvail = Math.min(rPinRing - rBore, rFlatTopMax - rPinRing);
    if (radialAvail <= 0.2) {
      throw new Error(
        `panel_socket pin_ring_d (${(2 * rPinRing).toFixed(2)} mm) is out of range (expected ${(2 * (rBore + 0.2)).toFixed(2)}..${(2 * (rFlatTopMax - 0.2)).toFixed(2)} mm)`,
      );
    }
    const chordPitch = pinCount >= 2 ? 2 * rPinRing * Math.sin(Math.PI / pinCount) : radialAvail * 2;
    const defaultPinD = q6(Math.min(2.0, radialAvail * 1.1, chordPitch * 0.45));
    const pinD = optPinD !== undefined ? optPinD : defaultPinD;
    rPin = pinD / 2;
    if (rPin >= radialAvail - 0.05) {
      throw new Error(
        `panel_socket pin_d (${pinD} mm) must be less than radial ring clearance (${(2 * (radialAvail - 0.05)).toFixed(2)} mm)`,
      );
    }
    if (pinCount >= 2 && pinD >= chordPitch - 0.10) {
      throw new Error(
        `panel_socket pin_d (${pinD} mm) must be less than adjacent pin spacing (${(chordPitch - 0.10).toFixed(2)} mm)`,
      );
    }
  }

  const anchor = parsePanelSocketAnchor(kv.anchor);
  const axis = parseAxisOpt(kv.axis, 'panel_socket');
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'panel_socket rot');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'panel_socket at', scope);

  const totalH = flangeH + bodyH;
  const z0 = anchor === 'flange_bottom' || anchor === 'base' ? 0 : anchor === 'top' ? -totalH : -totalH / 2;
  const zFlangeTop = z0 + flangeH;
  const z1 = z0 + totalH;

  const pts: [number, number][] = [
    [rBore, z0],
    [rFlange, z0],
  ];
  if (cFlange > 0) {
    pts.push([rFlange, zFlangeTop - cFlange], [rFlange - cFlange, zFlangeTop]);
  } else {
    pts.push([rFlange, zFlangeTop]);
  }
  pts.push([rBody, zFlangeTop]);
  if (cBody > 0) {
    pts.push([rBody, z1 - cBody], [rBody - cBody, z1]);
  } else {
    pts.push([rBody, z1]);
  }
  pts.push([rBore, z1]);

  let rootIdx = buildRevolvedPolygon(ctx, pts);

  if (pinCount > 0) {
    const pinPad = Math.max(1.0, totalH * 0.15);
    for (let i = 0; i < pinCount; i++) {
      const ang = (i * 2 * Math.PI) / pinCount;
      const px = rPinRing * Math.cos(ang);
      const py = rPinRing * Math.sin(ang);
      const pinCylIdx = buildCylinderZ(ctx, rPin, z0 - pinPad, totalH + 2 * pinPad, px, py);
      rootIdx = pushDifference(ctx, rootIdx, pinCylIdx);
    }
  }

  const finalIdx = applyAxisRotAt(ctx, rootIdx, axis, rot, at);
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });

  registerMacroAnchors(
    id,
    [
      { name: 'flange_bottom', at: [0, 0, z0], dir: [0, 0, -1] },
      { name: 'base', at: [0, 0, z0], dir: [0, 0, -1] },
      { name: 'flange_top', at: [0, 0, zFlangeTop], dir: [0, 0, 1] },
      { name: 'top', at: [0, 0, z1], dir: [0, 0, 1] },
      { name: 'center', at: [0, 0, z0 + totalH / 2], dir: [0, 0, 1] },
    ],
    axis,
    rot,
    at,
    scope,
  );
}

export function tryEmitModelingPrimitivesStatement(
  text: string,
  env: Env,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^(tube|annulus)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const kw = m[1].toLowerCase() === 'annulus' ? 'annulus' : 'tube';
    emitTube(kw, m[2], m[3], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^clamp_ring\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitClampRing(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^panel_socket\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitPanelSocket(m[1], m[2], env, scope, ctx, localBodies);
    return true;
  }
  return false;
}
