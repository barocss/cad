import type { DocPlane, ModelNode } from '@barocss/cad-model/doc';
import {
  layoutVectorTextCharGroups,
  layoutVectorTextStrokes,
  type GlyphStroke2D,
} from '../glyphs.js';
import type { BarocadFaceDirection } from '../types.js';
import {
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseQuotedString,
  parseStrictBool,
  parseVec2,
  parseVec3,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

export interface ScaleTicksLabelsSpec {
  readonly mode: 'none' | 'deg' | 'custom';
  readonly customLabels?: readonly string[];
}

export interface ArcSweepSpec {
  readonly startDeg: number;
  readonly spanDeg: number;
  readonly clockwise: boolean;
}

export interface CurvedTextHostLike {
  readonly kind: 'cylinder' | 'cone';
  readonly center: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly localAxis?: readonly [number, number, number];
  readonly e1: { readonly x: number; readonly y: number; readonly z: number };
  readonly e2: { readonly x: number; readonly y: number; readonly z: number };
  readonly outerRadius: number;
  readonly halfAngle: number;
  readonly normalSign: 1 | -1;
  readonly tMin: number;
  readonly tMax: number;
}

export interface PlanarTextHostLike {
  readonly center: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly uAxis: readonly [number, number, number];
  readonly vAxis: readonly [number, number, number];
}

function cross3Arr(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3Arr(v: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function frameToEulerXYZDeg(
  xAxis: readonly [number, number, number],
  normal: readonly [number, number, number],
): [number, number, number] {
  const n = norm3Arr(normal);
  const x = norm3Arr(xAxis);
  const y = norm3Arr(cross3Arr(n, x));
  const r20 = Math.max(-1, Math.min(1, x[2]));
  const beta = Math.asin(-r20);
  const cosB = Math.cos(beta);
  let alpha: number;
  let gamma: number;
  if (Math.abs(cosB) > 1e-6) {
    alpha = Math.atan2(y[2], n[2]);
    gamma = Math.atan2(x[1], x[0]);
  } else {
    alpha = 0;
    gamma = Math.atan2(-y[0], y[1]);
  }
  const toDeg = 180 / Math.PI;
  return [alpha * toDeg, beta * toDeg, gamma * toDeg];
}

function reduceBalancedUnionLocal(ctx: SliceEvaluatorContext, indices: readonly number[]): number {
  let layer = [...indices];
  while (layer.length > 1) {
    const next: number[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      if (i + 1 < layer.length) {
        next.push(ctx.pushNode({ kind: 'union', left: { node: layer[i], side: 'solid' }, right: { node: layer[i + 1], side: 'solid' } }));
      } else {
        next.push(layer[i]);
      }
    }
    layer = next;
  }
  return layer[0];
}

const CANONICAL_XY_PLANE: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function emitStrokesOnPlane(
  ctx: SliceEvaluatorContext,
  strokes: readonly GlyphStroke2D[],
  plane: DocPlane,
  extHeight: number,
  out: number[],
): void {
  if (strokes.length === 0) return;
  const localIndices: number[] = [];
  for (const stroke of strokes) {
    const skNode: Extract<ModelNode, { kind: 'sketch' }> =
      stroke.kind === 'rect'
        ? {
            kind: 'sketch',
            profile: 'rectangle',
            min: [stroke.min[0], stroke.min[1]],
            max: [stroke.max[0], stroke.max[1]],
            plane: CANONICAL_XY_PLANE,
          }
        : stroke.holes && stroke.holes.length > 0
          ? {
              kind: 'sketch',
              profile: 'loop',
              segments: stroke.points.map((p) => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] })),
              holes: stroke.holes.map((h) => h.map((p) => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] }))),
              plane: CANONICAL_XY_PLANE,
            }
          : {
              kind: 'sketch',
              profile: 'polygon',
              points: stroke.points.map((p) => [p[0], p[1]] as [number, number]),
              plane: CANONICAL_XY_PLANE,
            };
    const skIdx = ctx.pushNode(skNode);
    localIndices.push(ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: extHeight }));
  }
  const mergedLocal = reduceBalancedUnionLocal(ctx, localIndices);
  const rotDeg = frameToEulerXYZDeg(plane.xAxis, plane.normal);
  const placed = ctx.applyTransforms(mergedLocal, rotDeg, [plane.origin[0], plane.origin[1], plane.origin[2]]);
  out.push(placed);
}

function splitQuotedArrayItems(inner: string): string[] {
  const items: string[] = [];
  let inQuote: '"' | "'" | null = null;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuote !== null) {
      if (ch === '\\') { i++; continue; }
      if (ch === inQuote) inQuote = null;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === ',') {
      const seg = inner.slice(start, i).trim();
      if (!seg) {
        throw new Error('Invalid scale_ticks labels "empty_item" (expected non-empty quoted strings without empty or trailing commas)');
      }
      items.push(seg);
      start = i + 1;
    }
  }
  if (inQuote !== null) {
    throw new Error('Invalid scale_ticks labels "unclosed_quote" (expected closed quote in string array)');
  }
  const tail = inner.slice(start).trim();
  if (!tail) {
    throw new Error('Invalid scale_ticks labels "trailing_comma" (expected non-empty quoted strings without trailing commas)');
  }
  items.push(tail);
  return items;
}

const PLANAR_SIDE_ALIASES: Readonly<Record<string, BarocadFaceDirection>> = {
  top: 'top',
  bottom: 'bottom',
  front: 'front',
  back: 'back',
  left: 'left',
  right: 'right',
  '+x': 'front',
  '-x': 'back',
  '+y': 'left',
  '-y': 'right',
  '+z': 'top',
  '-z': 'bottom',
};

/**
 * Normalizes `scale_ticks face=planar side=` accepting both face direction names
 * (`top|bottom|front|back|left|right`) and axis-sign aliases (`+x|-x|+y|-y|+z|-z`, #6118).
 */
export function normalizePlanarSideToken(raw: string | undefined): BarocadFaceDirection {
  if (raw === undefined) return 'top';
  const cleaned = (parseQuotedString(raw) ?? raw).trim().toLowerCase();
  const mapped = PLANAR_SIDE_ALIASES[cleaned];
  if (!mapped) {
    throw new Error(
      `Invalid scale_ticks side "${raw}" (expected top | bottom | front | back | left | right | +x | -x | +y | -y | +z | -z; side must be top | bottom | front | back | left | right or ±x/±y/±z)`,
    );
  }
  return mapped;
}

/**
 * Validates optional `scale_ticks label_decimals=<0..3>` integer parameter (#6118).
 */
export function parseScaleTicksLabelDecimals(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  labelsMode: 'none' | 'deg' | 'custom',
): 0 | 1 | 2 | 3 | undefined {
  if (raw === undefined) return undefined;
  if (labelsMode !== 'deg') {
    throw new Error('scale_ticks label_decimals requires labels=deg');
  }
  const val = evalScalarExpr(raw, env, 'scale_ticks label_decimals');
  if (!Number.isFinite(val) || !Number.isInteger(val) || val < 0 || val > 3) {
    throw new Error(`Invalid scale_ticks label_decimals "${raw}" (expected integer 0..3)`);
  }
  return val as 0 | 1 | 2 | 3;
}

/**
 * Formats a numeric `scale_ticks labels=deg` value with optional fixed decimal precision (`0..3`),
 * normalizing `-0` to `"0"` (#6118).
 */
export function formatScaleNumericLabel(raw: number, labelDecimals?: number): string {
  if (labelDecimals === undefined) {
    const rounded = Math.abs(raw - Math.round(raw)) < 1e-6 ? Math.round(raw) : Number(raw.toFixed(1));
    const val = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
    return String(val);
  }
  const fixed = Number(raw.toFixed(labelDecimals));
  const val = Object.is(fixed, -0) || fixed === 0 ? 0 : fixed;
  return labelDecimals === 0 ? String(Math.round(val)) : val.toFixed(labelDecimals);
}

/**
 * Parses `scale_ticks labels=` supporting `none`, `deg`, or a non-empty string array `["T1.4", "2", ...]`.
 */
export function parseScaleTicksLabelsSpec(raw: string | undefined, maxLabels: number): ScaleTicksLabelsSpec {
  if (raw === undefined) return { mode: 'none' };
  const trimmed = raw.trim();
  if (trimmed.startsWith('[') || trimmed.endsWith(']')) {
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      throw new Error(`Invalid scale_ticks labels "${raw}" (expected bracketed string array ["a", "b", ...])`);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) {
      throw new Error('Invalid scale_ticks labels "[]" (expected at least 1 non-empty string)');
    }
    const tokens = splitQuotedArrayItems(inner);
    if (tokens.length > maxLabels) {
      throw new Error(`Invalid scale_ticks labels "${tokens.length}" (expected 1..${maxLabels} items)`);
    }
    const parsed: string[] = [];
    for (const tok of tokens) {
      const t = tok.trim();
      const isQuoted =
        (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
        (t.startsWith("'") && t.endsWith("'") && t.length >= 2);
      const s = isQuoted ? parseQuotedString(t) : undefined;
      if (!s || s.trim().length === 0) {
        const safeTok = t.replace(/"/g, "'") || 'empty';
        throw new Error(`Invalid scale_ticks labels "${safeTok}" (expected non-empty quoted string)`);
      }
      parsed.push(s);
    }
    return { mode: 'custom', customLabels: parsed };
  }
  const unquoted = (parseQuotedString(trimmed) ?? trimmed).trim().toLowerCase();
  if (unquoted === 'none') return { mode: 'none' };
  if (unquoted === 'deg') return { mode: 'deg' };
  throw new Error(`Invalid scale_ticks labels "${raw}" (expected none | deg | ["label1", ...]; labels must be none, deg, or a string array)`);
}

/**
 * Computes angular placement (in degrees) for N custom string labels along a scale arc.
 */
export function computeCustomLabelAnglesDeg(
  customLabels: readonly string[],
  count: number,
  majorEvery: number,
  explicitLabelEvery: number | undefined,
  arc: ArcSweepSpec,
): readonly { readonly text: string; readonly angleDeg: number }[] {
  const isFullCircle = Math.abs(arc.spanDeg - 360) <= 1e-6;
  const dir = arc.clockwise ? -1 : 1;
  const denom = isFullCircle ? count : Math.max(1, count - 1);
  if (explicitLabelEvery !== undefined) {
    const slots: number[] = [];
    for (let i = 0; i < count; i += explicitLabelEvery) slots.push(i);
    if (!isFullCircle && slots.length > 0) {
      const last = slots[slots.length - 1];
      if (last < count - 1 && count - 1 - last >= Math.max(1, Math.ceil(explicitLabelEvery * 0.5))) {
        slots.push(count - 1);
      }
    }
    const kMax = Math.min(slots.length, customLabels.length);
    return Array.from({ length: kMax }, (_, k) => ({
      text: customLabels[k],
      angleDeg: arc.startDeg + (dir * arc.spanDeg * slots[k]) / denom,
    }));
  }
  const step = majorEvery > 0 ? majorEvery : Math.max(1, Math.round(count / Math.max(1, customLabels.length)));
  const majorSlots: number[] = [];
  for (let i = 0; i < count; i += step) majorSlots.push(i);
  if (!isFullCircle && majorSlots.length > 0 && majorSlots[majorSlots.length - 1] < count - 1) {
    majorSlots.push(count - 1);
  }
  if (majorSlots.length === customLabels.length) {
    return customLabels.map((text, k) => ({
      text,
      angleDeg: arc.startDeg + (dir * arc.spanDeg * majorSlots[k]) / denom,
    }));
  }
  const n = customLabels.length;
  const denomN = isFullCircle ? n : Math.max(1, n - 1);
  return customLabels.map((text, k) => ({
    text,
    angleDeg: arc.startDeg + (n <= 1 ? 0 : (dir * arc.spanDeg * k) / denomN),
  }));
}

function emitWrappedTextOnCurvedHost(
  ctx: SliceEvaluatorContext,
  host: CurvedTextHostLike,
  text: string,
  size: number,
  tAxial: number,
  thetaCenterRad: number,
  d0: number,
  extHeight: number,
  out: number[],
): void {
  const { e1, e2 } = host;
  const u = host.axis;
  const c = host.center;
  const cosA = Math.cos(host.halfAngle);
  const sinA = Math.sin(host.halfAngle);
  const tanA = Math.tan(host.halfAngle);
  const isCone = host.kind === 'cone';
  const rSurf = Math.max(1e-3, isCone ? host.outerRadius + tAxial * tanA : host.outerRadius);
  const uRef = host.localAxis ?? u;
  const upSign = isCone ? (Math.abs(uRef[2]) > 0.5 ? (uRef[2] >= 0 ? 1 : -1) : 1) : 1;
  const ns = host.normalSign;

  const frameAt = (theta: number) => {
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const rx = cs * e1.x + sn * e2.x;
    const ry = cs * e1.y + sn * e2.y;
    const rz = cs * e1.z + sn * e2.z;
    const gx = cosA * u[0] + sinA * rx;
    const gy = cosA * u[1] + sinA * ry;
    const gz = cosA * u[2] + sinA * rz;
    const nx = ns * (cosA * rx - sinA * u[0]);
    const ny = ns * (cosA * ry - sinA * u[1]);
    const nz = ns * (cosA * rz - sinA * u[2]);
    const upVec: [number, number, number] = [gx * upSign, gy * upSign, gz * upSign];
    const nVec: [number, number, number] = [nx, ny, nz];
    const rightVec = norm3Arr(cross3Arr(upVec, nVec));
    const tangVec: [number, number, number] = [
      -sn * e1.x + cs * e2.x,
      -sn * e1.y + cs * e2.y,
      -sn * e1.z + cs * e2.z,
    ];
    return { r: [rx, ry, rz] as const, n: nVec, right: rightVec, tang: tangVec };
  };

  const base = frameAt(thetaCenterRad);
  const sSign = (base.right[0] * base.tang[0] + base.right[1] * base.tang[1] + base.right[2] * base.tang[2]) >= 0 ? 1 : -1;
  const layout = layoutVectorTextCharGroups(text, size);
  for (const ch of layout.chars) {
    const thetaC = thetaCenterRad + (sSign * ch.centerX) / rSurf;
    const f = frameAt(thetaC);
    const plane: DocPlane = {
      origin: [
        c[0] + u[0] * tAxial + f.r[0] * rSurf + f.n[0] * d0,
        c[1] + u[1] * tAxial + f.r[1] * rSurf + f.n[1] * d0,
        c[2] + u[2] * tAxial + f.r[2] * rSurf + f.n[2] * d0,
      ],
      normal: f.n,
      xAxis: f.right,
    };
    emitStrokesOnPlane(ctx, ch.strokes, plane, extHeight, out);
  }
}

/**
 * Builds extruded custom string label tool bodies wrapped flush onto a curved cylinder or cone host.
 */
export function buildCurvedCustomLabelIndices(
  ctx: SliceEvaluatorContext,
  host: CurvedTextHostLike,
  placements: readonly { readonly text: string; readonly angleDeg: number }[],
  depth: number,
  tLabel: number,
  labelSize: number,
  mode: 'decal' | 'engrave',
): number[] {
  const margin = Math.min(0.15, Math.max(0.05, depth * 0.5));
  const d0 = mode === 'engrave' ? -depth : 0.02;
  const extHeight = mode === 'engrave' ? depth + margin : depth;
  const out: number[] = [];
  for (const p of placements) {
    emitWrappedTextOnCurvedHost(ctx, host, p.text, labelSize, tLabel, (p.angleDeg * Math.PI) / 180, d0, extHeight, out);
  }
  return out;
}

export interface PlanarOffsetHostLike extends PlanarTextHostLike {
  readonly maxRadius: number;
  readonly minRadius: number;
  readonly boreCenterOffset?: readonly [number, number];
  readonly innerBores?: readonly { readonly radius: number; readonly du: number; readonly dv: number }[];
  readonly halfU: number;
  readonly halfV: number;
  readonly isCircular: boolean;
  readonly bodyThickness: number;
}

/** Parses optional planar `scale_ticks at=[u, v]` 2D face-local offset in mm. */
export function parsePlanarScaleTicksOffset(
  rawAt: string | undefined,
  env: Readonly<Record<string, number>>,
  sideRaw: BarocadFaceDirection,
): readonly [number, number] | undefined {
  if (rawAt === undefined) return undefined;
  let uv: [number, number];
  try {
    uv = parseVec2(rawAt, env, 'length', 'scale_ticks at');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Expected 2 components|Expected \[u,v\]/i.test(msg)) {
      throw new Error(
        `Invalid scale_ticks at "${rawAt}" (expects face-local 2D [u, v] offset from the "${sideRaw}" face center, not 3D [x, y, z]; front/back uses u=±Y,v=Z, left/right uses u=∓X,v=Z, top/bottom uses u=X,v=±Y)`,
      );
    }
    throw err;
  }
  if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
    throw new Error(`Invalid scale_ticks at "${rawAt}" (must be finite [u, v] mm)`);
  }
  return [uv[0], uv[1]];
}

/** Applies a 2D face-local `at=[u, v]` offset to a planar `scale_ticks` host and validates face bounds. */
export function applyPlanarScaleTicksOffset<T extends PlanarOffsetHostLike>(
  host: T,
  offset: readonly [number, number] | undefined,
  sideRaw: BarocadFaceDirection,
  targetId: string,
): { readonly host: T; readonly boreOffset: number; readonly boreRadius: number; readonly hasNonZeroAt: boolean } {
  const boreRadius = host.minRadius;
  const rawBoreCenter = host.boreCenterOffset;
  const boreDu = rawBoreCenter && Number.isFinite(rawBoreCenter[0]) ? rawBoreCenter[0] : 0;
  const boreDv = rawBoreCenter && Number.isFinite(rawBoreCenter[1]) ? rawBoreCenter[1] : 0;
  if (!offset) return { host, boreOffset: 0, boreRadius, hasNonZeroAt: false };
  const [du, dv] = offset;
  const dist = Math.hypot(du, dv);
  if (dist <= 1e-6) return { host, boreOffset: 0, boreRadius, hasNonZeroAt: false };
  const localMaxR = host.isCircular
    ? host.maxRadius - dist
    : Math.min(host.halfU - Math.abs(du), host.halfV - Math.abs(dv));
  if (!Number.isFinite(localMaxR) || localMaxR <= 0.2) {
    const scopeDesc = host.isCircular
      ? `circular face maxRadius=${host.maxRadius.toFixed(3)} mm`
      : `face half-extents ${host.halfU.toFixed(3)}×${host.halfV.toFixed(3)} mm`;
    throw new Error(
      `Invalid scale_ticks at "[${du}, ${dv}]" on "${targetId}" ${sideRaw} face: offset leaves insufficient room (${localMaxR.toFixed(3)} mm <= 0.2 mm within ${scopeDesc})`,
    );
  }
  const shiftedCenter: [number, number, number] = [
    host.center[0] + host.uAxis[0] * du + host.vAxis[0] * dv,
    host.center[1] + host.uAxis[1] * du + host.vAxis[1] * dv,
    host.center[2] + host.uAxis[2] * du + host.vAxis[2] * dv,
  ];
  let coaxialBoreRadius = 0;
  const boreDist = Math.hypot(du - boreDu, dv - boreDv);
  if (boreRadius > 0 && boreDist <= 1e-3) {
    coaxialBoreRadius = boreRadius;
  }
  if (host.innerBores && host.innerBores.length > 0) {
    for (const b of host.innerBores) {
      if (!Number.isFinite(b.radius) || b.radius <= 0 || !Number.isFinite(b.du) || !Number.isFinite(b.dv)) continue;
      if (Math.hypot(du - b.du, dv - b.dv) <= 1e-3 && b.radius > coaxialBoreRadius) {
        coaxialBoreRadius = b.radius;
      }
    }
  }
  const coaxialWithPrimaryBore = boreRadius > 0 && boreDist <= 1e-3;
  return {
    host: {
      ...host,
      center: shiftedCenter,
      maxRadius: localMaxR,
      minRadius: coaxialBoreRadius,
      halfU: Math.max(0, host.halfU - Math.abs(du)),
      halfV: Math.max(0, host.halfV - Math.abs(dv)),
    },
    boreOffset: coaxialWithPrimaryBore ? 0 : boreDist,
    boreRadius,
    hasNonZeroAt: true,
  };
}

/** Verifies an off-center planar dial does not overlap a concentric bore at the original face center. */
export function assertOffCenterPlanarBoreClearance(
  outerR: number,
  h: number,
  boreRadius: number,
  boreOffset: number,
  offset: readonly [number, number] | undefined,
): void {
  if (boreRadius <= 0 || boreOffset <= 1e-6) return;
  if (boreOffset - outerR >= boreRadius - 1e-4 || (outerR - h) - boreOffset >= boreRadius - 1e-4) return;
  const atStr = offset ? `[${offset[0]}, ${offset[1]}]` : '[0, 0]';
  throw new Error(
    `scale_ticks at=${atStr} (r=${outerR.toFixed(3)} mm, h=${h.toFixed(3)} mm) overlaps planar bore (minRadius=${boreRadius.toFixed(3)} mm at face center)`,
  );
}

/**
 * Parses optional planar `scale_ticks` `label_up=[x,y,z]` and `label_r=<e>` overrides (#6121).
 */
export function parsePlanarLabelOverrides(
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
  hasLabels: boolean,
  labelOrientation: 'radial' | 'upright',
  normal: readonly [number, number, number],
  outerR: number,
): {
  readonly labelUp?: readonly [number, number, number];
  readonly labelR?: number;
} {
  let labelUp: readonly [number, number, number] | undefined;
  if (kv.label_up !== undefined) {
    if (!hasLabels || labelOrientation !== 'upright') {
      throw new Error(`Invalid scale_ticks label_up "${kv.label_up}" (expected labels=deg or labels=[...] with label_orientation=upright)`);
    }
    const raw = parseVec3(kv.label_up, env, [0, 0, 0], 'scalar', 'scale_ticks label_up');
    const len = Math.hypot(raw[0], raw[1], raw[2]);
    if (!Number.isFinite(len) || len <= 1e-9) {
      throw new Error(`Invalid scale_ticks label_up "${kv.label_up}" (expected non-zero [x,y,z] vector)`);
    }
    const d = raw[0] * normal[0] + raw[1] * normal[1] + raw[2] * normal[2];
    const pLen = Math.hypot(raw[0] - d * normal[0], raw[1] - d * normal[1], raw[2] - d * normal[2]);
    if (!Number.isFinite(pLen) || pLen <= 1e-6) {
      throw new Error(`Invalid scale_ticks label_up "${kv.label_up}" (expected vector not parallel to planar face normal)`);
    }
    labelUp = [raw[0], raw[1], raw[2]];
  }
  let labelR: number | undefined;
  if (kv.label_r !== undefined) {
    if (!hasLabels) {
      throw new Error(`Invalid scale_ticks label_r "${kv.label_r}" (expected labels=deg or labels=[...])`);
    }
    const val = evalLengthExpr(kv.label_r, env, 'scale_ticks label_r');
    if (!Number.isFinite(val) || val <= 0 || val > outerR + 1e-4) {
      throw new Error(`Invalid scale_ticks label_r "${kv.label_r}" (expected length in (0, ${outerR.toFixed(3)}] mm)`);
    }
    labelR = val;
  }
  return { ...(labelUp ? { labelUp } : {}), ...(labelR !== undefined ? { labelR } : {}) };
}

/**
 * Resolves the left-to-right `xAxis` for planar `label_orientation=upright` labels (#6121):
 * - Explicit `label_up=[ux,uy,uz]`: projects onto face plane -> `xAxis = normalize(cross(upProj, n))`.
 * - Horizontal faces (`|n.z| > 0.9`, e.g. `top`/`bottom`): aligns text up with `host.uAxis`
 *   (`+X`, matching `VIEW_SPECS.top` / `VIEW_SPECS.bottom` and rotating rigidly with host `rot=`).
 * - Vertical/tilted faces (`|n.z| <= 0.9`, e.g. `front`/`right`): aligns text up with world `+Z`.
 */
export function resolvePlanarUprightXAxis(
  host: PlanarTextHostLike,
  labelUp?: readonly [number, number, number],
): [number, number, number] {
  const n = host.normal;
  if (labelUp) {
    const d = labelUp[0] * n[0] + labelUp[1] * n[1] + labelUp[2] * n[2];
    const upProj = norm3Arr([labelUp[0] - d * n[0], labelUp[1] - d * n[1], labelUp[2] - d * n[2]]);
    return norm3Arr(cross3Arr(upProj, n));
  }
  if (Math.abs(n[2]) > 0.9) {
    return norm3Arr(cross3Arr(host.uAxis, n));
  }
  return norm3Arr(cross3Arr([0, 0, 1], n));
}

/**
 * Computes exact collision-free radial center `rLabel` so every corner of a `(textW x textH)`
 * planar label clears the inner tick ring `outerR - h` by at least `margin` (#6121, #6142).
 * When `explicitLabelR` is provided, keeps `explicitLabelR` whenever all 4 corners already clear
 * `outerR - h - margin`, and pulls inward to `rSafeMax` when wide/multi-digit upright labels on
 * side arcs would otherwise collide with the ticks.
 */
export function computePlanarLabelRadius(
  outerR: number,
  h: number,
  labelSize: number,
  textW: number,
  textH: number,
  rHat: readonly [number, number, number],
  xAxis: readonly [number, number, number],
  normal: readonly [number, number, number],
  explicitLabelR?: number,
): number {
  const yAxis = norm3Arr(cross3Arr(normal, xAxis));
  const tHat = norm3Arr(cross3Arr(normal, rHat));
  const rx = rHat[0] * xAxis[0] + rHat[1] * xAxis[1] + rHat[2] * xAxis[2];
  const ry = rHat[0] * yAxis[0] + rHat[1] * yAxis[1] + rHat[2] * yAxis[2];
  const tx = tHat[0] * xAxis[0] + tHat[1] * xAxis[1] + tHat[2] * xAxis[2];
  const ty = tHat[0] * yAxis[0] + tHat[1] * yAxis[1] + tHat[2] * yAxis[2];
  const margin = Math.max(0.5, labelSize * 0.35);
  const rLimit = outerR - h - margin;
  const hw = 0.5 * textW;
  const hh = 0.5 * textH;
  let rMax = rLimit;
  for (const sx of [-1, 1] as const) {
    for (const sy of [-1, 1] as const) {
      const rProj = sx * hw * rx + sy * hh * ry;
      const tProj = sx * hw * tx + sy * hh * ty;
      const rSafe = rLimit > Math.abs(tProj)
        ? Math.sqrt(rLimit * rLimit - tProj * tProj) - rProj
        : rLimit - Math.abs(rProj);
      if (rSafe < rMax) rMax = rSafe;
    }
  }
  const rSafeMax = Math.max(labelSize * 0.75, rMax);
  return explicitLabelR !== undefined ? Math.min(explicitLabelR, rSafeMax) : rSafeMax;
}

/**
 * Builds extruded custom string label tool bodies placed on a planar circular dial host.
 */
export function buildPlanarCustomLabelIndices(
  ctx: SliceEvaluatorContext,
  host: PlanarTextHostLike,
  outerR: number,
  h: number,
  placements: readonly { readonly text: string; readonly angleDeg: number }[],
  depth: number,
  labelSize: number,
  labelOrientation: 'radial' | 'upright',
  uprightU: readonly [number, number, number],
  mode: 'decal' | 'engrave',
  explicitLabelR?: number,
): number[] {
  const { center: c, normal: n, uAxis: u, vAxis: v } = host;
  const margin = Math.min(0.15, Math.max(0.05, depth * 0.5));
  const d0 = mode === 'engrave' ? -depth : 0.02;
  const extHeight = mode === 'engrave' ? depth + margin : depth;
  const out: number[] = [];
  for (const p of placements) {
    const theta = (p.angleDeg * Math.PI) / 180;
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const rx = cs * u[0] + sn * v[0];
    const ry = cs * u[1] + sn * v[1];
    const rz = cs * u[2] + sn * v[2];
    const xAxis: [number, number, number] = labelOrientation === 'radial'
      ? [sn * u[0] - cs * v[0], sn * u[1] - cs * v[1], sn * u[2] - cs * v[2]]
      : [uprightU[0], uprightU[1], uprightU[2]];
    const strokes = layoutVectorTextStrokes(p.text, labelSize, [0, 0]);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of strokes) {
      if (s.kind === 'rect') {
        if (s.min[0] < minX) minX = s.min[0];
        if (s.max[0] > maxX) maxX = s.max[0];
        if (s.min[1] < minY) minY = s.min[1];
        if (s.max[1] > maxY) maxY = s.max[1];
      } else {
        for (const pt of s.points) {
          if (pt[0] < minX) minX = pt[0];
          if (pt[0] > maxX) maxX = pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[1] > maxY) maxY = pt[1];
        }
      }
    }
    const textW = Number.isFinite(minX) ? 2 * Math.max(Math.abs(minX), Math.abs(maxX)) : 0;
    const textH = Number.isFinite(minY) ? 2 * Math.max(Math.abs(minY), Math.abs(maxY)) : labelSize;
    const rLabel = computePlanarLabelRadius(
      outerR, h, labelSize, textW, textH, [rx, ry, rz], xAxis, n, explicitLabelR,
    );
    const plane: DocPlane = {
      origin: [c[0] + rx * rLabel + n[0] * d0, c[1] + ry * rLabel + n[1] * d0, c[2] + rz * rLabel + n[2] * d0],
      normal: [n[0], n[1], n[2]],
      xAxis,
    };
    emitStrokesOnPlane(ctx, strokes, plane, extHeight, out);
  }
  return out;
}

/**
 * Builds per-glyph tangent strokes arranged along a circular arc (`arc_r`, `arc_start`, `clockwise`)
 * on a planar face (`0 deg` = 12 o'clock `+vAxis`, clockwise sweeps toward `+uAxis`).
 */
export function buildPlanarArcTextStrokeIndices(
  ctx: SliceEvaluatorContext,
  basePlane: DocPlane,
  offset2D: readonly [number, number],
  text: string,
  size: number,
  arcR: number,
  arcStartDeg: number,
  clockwise: boolean,
  extHeight: number,
): number[] {
  const n = basePlane.normal;
  const u = basePlane.xAxis;
  const v = norm3Arr(cross3Arr(n, u));
  const orig = basePlane.origin;
  const cx = orig[0] + u[0] * offset2D[0] + v[0] * offset2D[1];
  const cy = orig[1] + u[1] * offset2D[0] + v[1] * offset2D[1];
  const cz = orig[2] + u[2] * offset2D[0] + v[2] * offset2D[1];

  const layout = layoutVectorTextCharGroups(text, size);
  const startRad = (arcStartDeg * Math.PI) / 180;
  const out: number[] = [];
  for (const ch of layout.chars) {
    const s = ch.centerX + 0.5 * layout.totalWidth;
    const ang = clockwise ? startRad + s / arcR : startRad - s / arcR;
    const sn = Math.sin(ang);
    const cs = Math.cos(ang);
    const px = cx + arcR * (sn * u[0] + cs * v[0]);
    const py = cy + arcR * (sn * u[1] + cs * v[1]);
    const pz = cz + arcR * (sn * u[2] + cs * v[2]);
    // clockwise=true: xAxis = +cos*u - sin*v -> yAxis = cross(n, xAxis) = +radial (outward, upright at 12 o'clock).
    // clockwise=false: xAxis = -cos*u + sin*v -> yAxis = -radial (inward, upright at 6 o'clock).
    const sgn = clockwise ? 1 : -1;
    const xAxis = norm3Arr([
      sgn * (cs * u[0] - sn * v[0]),
      sgn * (cs * u[1] - sn * v[1]),
      sgn * (cs * u[2] - sn * v[2]),
    ]);
    const charPlane: DocPlane = {
      origin: [px, py, pz],
      normal: [n[0], n[1], n[2]],
      xAxis,
    };
    emitStrokesOnPlane(ctx, ch.strokes, charPlane, extHeight, out);
  }
  return out;
}

/**
 * Builds per-glyph tangent strokes wrapped flush around a cylindrical/conical host surface
 * for `emboss|engrave ... face=curved mode=decal`.
 */
export function buildCylindricalTextDecalIndices(
  ctx: SliceEvaluatorContext,
  host: CurvedTextHostLike,
  text: string,
  size: number,
  offset2D: readonly [number, number],
  arcStartDeg: number,
  extHeight: number,
): number[] {
  const tMid = 0.5 * (host.tMin + host.tMax) + offset2D[1];
  const rSurf = Math.max(1e-3, host.kind === 'cone' ? host.outerRadius + tMid * Math.tan(host.halfAngle) : host.outerRadius);
  // host.e1 is already anchored to 0° (+Z 12 o'clock on axis=x|y, -Y front on axis=z), matching scale_ticks start=0 (#6126).
  const thetaCenter = (arcStartDeg * Math.PI) / 180 + offset2D[0] / rSurf;
  const out: number[] = [];
  emitWrappedTextOnCurvedHost(ctx, host, text, size, tMid, thetaCenter, 0.02, extHeight, out);
  return out;
}

/**
 * Rotates a planar text plane in-place by `rotDeg` (CCW around `plane.normal`)
 * pivoted at `offset2D` in the unrotated face frame (#6126).
 */
export function rotatePlanarTextPlane(
  plane: DocPlane,
  offset2D: readonly [number, number],
  rotDeg: number,
): DocPlane {
  const n = norm3Arr(plane.normal);
  const u = norm3Arr(plane.xAxis);
  const v = norm3Arr(cross3Arr(n, u));
  const rad = (rotDeg * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  return {
    origin: [
      plane.origin[0] + u[0] * offset2D[0] + v[0] * offset2D[1],
      plane.origin[1] + u[1] * offset2D[0] + v[1] * offset2D[1],
      plane.origin[2] + u[2] * offset2D[0] + v[2] * offset2D[1],
    ],
    normal: n,
    xAxis: norm3Arr([cs * u[0] + sn * v[0], cs * u[1] + sn * v[1], cs * u[2] + sn * v[2]]),
  };
}

/**
 * Computes the unrotated face-space AABB and 9 rotated footprint sample points for planar text (#6126).
 */
export function computePlanarTextFootprint2D(
  strokes: readonly GlyphStroke2D[],
  offset2D: readonly [number, number],
  rotDeg: number,
): {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly samplePts: readonly (readonly [number, number])[];
} {
  let lMinX = Infinity;
  let lMaxX = -Infinity;
  let lMinY = Infinity;
  let lMaxY = -Infinity;
  for (const stroke of strokes) {
    if (stroke.kind === 'rect') {
      if (stroke.min[0] < lMinX) lMinX = stroke.min[0];
      if (stroke.max[0] > lMaxX) lMaxX = stroke.max[0];
      if (stroke.min[1] < lMinY) lMinY = stroke.min[1];
      if (stroke.max[1] > lMaxY) lMaxY = stroke.max[1];
    } else {
      for (const p of stroke.points) {
        if (p[0] < lMinX) lMinX = p[0];
        if (p[0] > lMaxX) lMaxX = p[0];
        if (p[1] < lMinY) lMinY = p[1];
        if (p[1] > lMaxY) lMaxY = p[1];
      }
    }
  }
  const hasRot = Math.abs(rotDeg) > 1e-6;
  const rad = hasRot ? (rotDeg * Math.PI) / 180 : 0;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const toFace = (x: number, y: number): readonly [number, number] =>
    hasRot ? [offset2D[0] + cs * x - sn * y, offset2D[1] + sn * x + cs * y] : [x, y];
  const corners = [
    toFace(lMinX, lMinY),
    toFace(lMaxX, lMinY),
    toFace(lMaxX, lMaxY),
    toFace(lMinX, lMaxY),
  ];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [cu, cv] of corners) {
    if (cu < minU) minU = cu;
    if (cu > maxU) maxU = cu;
    if (cv < minV) minV = cv;
    if (cv > maxV) maxV = cv;
  }
  const localW = Math.max(0, lMaxX - lMinX);
  const localH = Math.max(0, lMaxY - lMinY);
  const eps = Math.min(0.01, localW * 0.05, localH * 0.05);
  const x0 = lMinX + eps;
  const x1 = lMaxX - eps;
  const y0 = lMinY + eps;
  const y1 = lMaxY - eps;
  const xm = 0.5 * (lMinX + lMaxX);
  const ym = 0.5 * (lMinY + lMaxY);
  return {
    minU,
    maxU,
    minV,
    maxV,
    samplePts: [
      toFace(x0, y0), toFace(x1, y0), toFace(x1, y1), toFace(x0, y1),
      toFace(xm, y0), toFace(xm, y1), toFace(x0, ym), toFace(x1, ym), toFace(xm, ym),
    ],
  };
}

export interface ParsedTextArcCurvedOpts {
  readonly arcR?: number;
  readonly arcStartDeg: number;
  readonly clockwise: boolean;
  readonly axis?: 'x' | 'y' | 'z';
  readonly rotDeg: number;
}

export function parseTextArcAndCurvedOpts(
  op: 'emboss' | 'engrave',
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
  faceRaw: BarocadFaceDirection | 'curved',
  modeRaw: 'solid' | 'decal',
): ParsedTextArcCurvedOpts {
  let arcR: number | undefined;
  if (kv.arc_r !== undefined) {
    if (faceRaw === 'curved') {
      throw new Error(`Invalid ${op} arc_r "${kv.arc_r}" (expected omission when using face=curved)`);
    }
    arcR = evalLengthExpr(kv.arc_r, env, `${op} arc_r`);
    if (!Number.isFinite(arcR) || arcR <= 0) {
      throw new Error(`${op} arc_r must be a positive finite length (got ${kv.arc_r})`);
    }
  }
  const arcStartDeg = kv.arc_start !== undefined ? evalAngleExpr(kv.arc_start, env, `${op} arc_start`) : 0;
  if (!Number.isFinite(arcStartDeg)) {
    throw new Error(`${op} arc_start must be a finite angle (got ${kv.arc_start})`);
  }
  if (kv.arc_start !== undefined && arcR === undefined && faceRaw !== 'curved') {
    throw new Error(`Invalid ${op} arc_start "${kv.arc_start}" (expected arc_r=<mm> or face=curved)`);
  }
  if (kv.clockwise !== undefined && arcR === undefined) {
    throw new Error(`Invalid ${op} clockwise "${kv.clockwise}" (expected arc_r=<mm>)`);
  }
  const clockwise = kv.clockwise !== undefined ? parseStrictBool(kv.clockwise, 'clockwise', true) : true;
  let axis: 'x' | 'y' | 'z' | undefined;
  if (kv.axis !== undefined) {
    if (faceRaw !== 'curved') {
      throw new Error(`Invalid ${op} axis "${kv.axis}" (expected face=curved when specifying axis)`);
    }
    const ax = (parseQuotedString(kv.axis) ?? kv.axis).trim().toLowerCase();
    if (ax !== 'x' && ax !== 'y' && ax !== 'z') {
      throw new Error(`Invalid ${op} axis "${kv.axis}" (expected x | y | z)`);
    }
    axis = ax;
  }
  if (faceRaw === 'curved' && modeRaw !== 'decal') {
    throw new Error(`Invalid ${op} mode "${modeRaw}" (expected decal with face=curved, or use surface_emboss projection=wrap)`);
  }
  const rotDeg = kv.rot !== undefined ? evalAngleExpr(kv.rot, env, `${op} rot`) : 0;
  if (!Number.isFinite(rotDeg)) {
    throw new Error(`Invalid ${op} rot "${kv.rot}" (expected finite angle in degrees)`);
  }
  if (kv.rot !== undefined && faceRaw === 'curved') {
    throw new Error(`Invalid ${op} rot "${kv.rot}" (expected planar face; use arc_start=<deg> for face=curved)`);
  }
  return { arcR, arcStartDeg, clockwise, axis, rotDeg };
}

export function registerTextDecalBody(params: {
  readonly op: 'emboss' | 'engrave';
  readonly targetId: string;
  readonly target: BodyRecord;
  readonly combinedNodeIdx: number;
  readonly label: string;
  readonly depth: number;
  readonly size: number;
  readonly face: BarocadFaceDirection | 'curved';
  readonly offset2D: readonly [number, number];
  readonly opts: ParsedTextArcCurvedOpts;
  readonly kv: Readonly<Record<string, string>>;
  readonly scope: GeometryScopeSpec;
  readonly ctx: SliceEvaluatorContext;
  readonly localBodies: Map<string, BodyRecord>;
}): void {
  const { op, targetId, target, combinedNodeIdx, label, depth, size, face, offset2D, opts, kv, scope, ctx, localBodies } = params;
  const look = ctx.resolveAppearance(kv, scope);
  const rawMatName = kv.material !== undefined ? (parseQuotedString(kv.material) ?? kv.material).trim() : undefined;
  let k = 1;
  let decalId = `__text_decal_${targetId}_${k}`;
  while (localBodies.has(decalId)) {
    k++;
    decalId = `__text_decal_${targetId}_${k}`;
  }
  const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
  localBodies.set(decalId, {
    nodeIdx: combinedNodeIdx,
    rootIdx: combinedNodeIdx,
    color: look.color,
    material: look.material,
    decalOf: fullTargetId,
    decalTargetNodeIdx: target.nodeIdx,
    decalText: {
      ...(op === 'engrave' ? { op: 'engrave' as const } : {}),
      text: label,
      depth,
      size,
      face,
      ...(Math.abs(offset2D[0]) > 1e-6 || Math.abs(offset2D[1]) > 1e-6 ? { at: [offset2D[0], offset2D[1]] as const } : {}),
      ...(opts.arcR !== undefined ? { arcR: opts.arcR } : {}),
      ...(Math.abs(opts.arcStartDeg) > 1e-6 ? { arcStart: opts.arcStartDeg } : {}),
      ...(opts.arcR !== undefined && !opts.clockwise ? { clockwise: false } : {}),
      ...(opts.axis ? { axis: opts.axis } : {}),
      ...(Math.abs(opts.rotDeg) > 1e-6 ? { rot: opts.rotDeg } : {}),
      ...(kv.color !== undefined && look.color ? { color: look.color } : {}),
      ...(rawMatName ? { materialName: rawMatName } : {}),
    },
  });
}
