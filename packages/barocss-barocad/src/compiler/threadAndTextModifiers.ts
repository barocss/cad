import type { ModelNode } from '@barocss/cad-model/doc';
import { layoutVectorTextStrokes } from '../glyphs.js';
import type { BarocadFaceDirection } from '../types.js';
import {
  assertAllowedKvKeys,
  buildFacePlane,
  cross3,
  dot3,
  evalLengthExpr,
  parseKvArgs,
  parseQuotedString,
  parseVec2,
  parseVec3,
  revolvePlaneForAxis,
} from './parseHelpers.js';
import {
  VALID_FACE_DIRECTIONS,
  VALID_TEXT_OP_KEYS,
  VALID_THREAD_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceEvaluatorContext,
} from './types.js';

export function parseStrictBoolOption(
  raw: string | undefined,
  keyName: string,
  cmdName: string,
): boolean | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned !== 'true' && cleaned !== 'false') {
    throw new Error(`Invalid ${cmdName} ${keyName}="${raw}" (expected true | false)`);
  }
  return cleaned === 'true';
}

export interface AnalyticAabb {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  readonly isAxisAlignedBox: boolean;
  readonly prevHoles: readonly {
    readonly axis: 'x' | 'y' | 'z';
    readonly center: readonly [number, number];
    readonly outerRadius: number;
  }[];
}

function principalAxisOfUnitVec(v: readonly [number, number, number]): 0 | 1 | 2 | -1 {
  if (Math.abs(Math.abs(v[0]) - 1) <= 1e-6 && Math.abs(v[1]) <= 1e-6 && Math.abs(v[2]) <= 1e-6) return 0;
  if (Math.abs(Math.abs(v[1]) - 1) <= 1e-6 && Math.abs(v[0]) <= 1e-6 && Math.abs(v[2]) <= 1e-6) return 1;
  if (Math.abs(Math.abs(v[2]) - 1) <= 1e-6 && Math.abs(v[0]) <= 1e-6 && Math.abs(v[1]) <= 1e-6) return 2;
  return -1;
}

/**
 * Computes exact O(1) analytic world AABB for upright axis-aligned box/cylinder primitives
 * composed with translations and interior holes, avoiding unnecessary intermediate `evaluateDoc` calls (#5553, #5593).
 */
export function tryComputeAnalyticTargetBounds(
  nodes: readonly ModelNode[],
  startIdx: number,
): AnalyticAabb | null {
  let cur = startIdx;
  let tx = 0;
  let ty = 0;
  let tz = 0;
  const prevHoles: {
    readonly axis: 'x' | 'y' | 'z';
    readonly center: readonly [number, number];
    readonly outerRadius: number;
  }[] = [];
  const seen = new Set<number>();

  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (!node || node.suppressed) return null;
    if (node.kind === 'translate' && node.parent.side === 'solid') {
      const [dx, dy, dz] = node.offset;
      if (typeof dx !== 'number' || typeof dy !== 'number' || typeof dz !== 'number') return null;
      tx += dx;
      ty += dy;
      tz += dz;
      cur = node.parent.node;
      continue;
    }
    if (node.kind === 'hole' && node.parent.side === 'solid') {
      const c0 = node.center[0];
      const c1 = node.center[1];
      const r = node.radius;
      if (typeof c0 !== 'number' || typeof c1 !== 'number' || typeof r !== 'number') return null;
      const cbR = node.counterbore && typeof node.counterbore.diameter === 'number'
        ? node.counterbore.diameter / 2
        : 0;
      prevHoles.push({
        axis: node.axis ?? 'z',
        center:
          (node.axis ?? 'z') === 'x'
            ? [c0 + ty, c1 + tz]
            : (node.axis ?? 'z') === 'y'
              ? [c0 + tx, c1 + tz]
              : [c0 + tx, c1 + ty],
        outerRadius: Math.max(r, cbR),
      });
      cur = node.parent.node;
      continue;
    }
    if (node.kind === 'extrude' && typeof node.height === 'number' && node.height > 0 && !node.draft) {
      const sk = nodes[node.sketch];
      if (!sk || sk.kind !== 'sketch' || sk.holes?.length || sk.regions?.length) return null;
      const plane = sk.plane ?? { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
      const [nx, ny, nz] = plane.normal;
      const [xx, xy, xz] = plane.xAxis;
      const nLen = Math.hypot(nx, ny, nz);
      const xLen = Math.hypot(xx, xy, xz);
      if (
        !Number.isFinite(nLen) ||
        !Number.isFinite(xLen) ||
        Math.abs(nLen - 1) > 1e-5 ||
        Math.abs(xLen - 1) > 1e-5
      ) {
        return null;
      }
      const n: [number, number, number] = [nx / nLen, ny / nLen, nz / nLen];
      const ex: [number, number, number] = [xx / xLen, xy / xLen, xz / xLen];
      if (Math.abs(dot3(n, ex)) > 1e-5) return null;
      const nAxis = principalAxisOfUnitVec(n);
      if (nAxis < 0) return null;
      const ey = cross3(n, ex);
      const h = node.height;
      const t: readonly [number, number, number] = [tx, ty, tz];

      if (sk.profile === 'rectangle' && principalAxisOfUnitVec(ex) >= 0) {
        const [x0, y0] = sk.min;
        const [x1, y1] = sk.max;
        if (
          typeof x0 !== 'number' ||
          typeof y0 !== 'number' ||
          typeof x1 !== 'number' ||
          typeof y1 !== 'number' ||
          !Number.isFinite(x0) ||
          !Number.isFinite(y0) ||
          !Number.isFinite(x1) ||
          !Number.isFinite(y1)
        ) {
          return null;
        }
        const uMin = Math.min(x0, x1);
        const uMax = Math.max(x0, x1);
        const vMin = Math.min(y0, y1);
        const vMax = Math.max(y0, y1);
        const termMin = (c: number, lo: number, hi: number): number => (c >= 0 ? c * lo : c * hi);
        const termMax = (c: number, lo: number, hi: number): number => (c >= 0 ? c * hi : c * lo);
        const min: [number, number, number] = [0, 0, 0];
        const max: [number, number, number] = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          min[k] =
            plane.origin[k] +
            t[k] +
            termMin(ex[k], uMin, uMax) +
            termMin(ey[k], vMin, vMax) +
            termMin(n[k], 0, h);
          max[k] =
            plane.origin[k] +
            t[k] +
            termMax(ex[k], uMin, uMax) +
            termMax(ey[k], vMin, vMax) +
            termMax(n[k], 0, h);
        }
        for (const ph of prevHoles) {
          const [minU, maxU, minV, maxV] =
            ph.axis === 'x'
              ? [min[1], max[1], min[2], max[2]]
              : ph.axis === 'y'
                ? [min[0], max[0], min[2], max[2]]
                : [min[0], max[0], min[1], max[1]];
          if (
            ph.center[0] - ph.outerRadius <= minU + 1e-4 ||
            ph.center[0] + ph.outerRadius >= maxU - 1e-4 ||
            ph.center[1] - ph.outerRadius <= minV + 1e-4 ||
            ph.center[1] + ph.outerRadius >= maxV - 1e-4
          ) {
            return null;
          }
        }
        return {
          min,
          max,
          isAxisAlignedBox: true,
          prevHoles,
        };
      }

      if (sk.profile === 'circle' && prevHoles.length === 0) {
        const [cx, cy] = sk.center;
        const r = sk.radius;
        if (
          typeof cx !== 'number' ||
          typeof cy !== 'number' ||
          typeof r !== 'number' ||
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(r) ||
          r <= 0
        ) {
          return null;
        }
        const c0: readonly [number, number, number] = [
          plane.origin[0] + cx * ex[0] + cy * ey[0] + tx,
          plane.origin[1] + cx * ex[1] + cy * ey[1] + ty,
          plane.origin[2] + cx * ex[2] + cy * ey[2] + tz,
        ];
        const c1: readonly [number, number, number] = [
          c0[0] + h * n[0],
          c0[1] + h * n[1],
          c0[2] + h * n[2],
        ];
        const min: [number, number, number] = [
          nAxis === 0 ? Math.min(c0[0], c1[0]) : c0[0] - r,
          nAxis === 1 ? Math.min(c0[1], c1[1]) : c0[1] - r,
          nAxis === 2 ? Math.min(c0[2], c1[2]) : c0[2] - r,
        ];
        const max: [number, number, number] = [
          nAxis === 0 ? Math.max(c0[0], c1[0]) : c0[0] + r,
          nAxis === 1 ? Math.max(c0[1], c1[1]) : c0[1] + r,
          nAxis === 2 ? Math.max(c0[2], c1[2]) : c0[2] + r,
        ];
        return {
          min,
          max,
          isAxisAlignedBox: false,
          prevHoles,
        };
      }
      return null;
    }
    return null;
  }
  return null;
}

export function isGuaranteedSafeInteriorBoxHole(
  aabb: AnalyticAabb | null,
  axis: 'x' | 'y' | 'z',
  center: readonly [number, number],
  outerRadius: number,
  through: boolean,
  depth: number | undefined,
  cbDepth: number | undefined,
): boolean {
  if (!aabb || !aabb.isAxisAlignedBox) return false;
  const margin = 0.05;
  const [minU, maxU, minV, maxV, span] =
    axis === 'x'
      ? [aabb.min[1], aabb.max[1], aabb.min[2], aabb.max[2], aabb.max[0] - aabb.min[0]]
      : axis === 'y'
        ? [aabb.min[0], aabb.max[0], aabb.min[2], aabb.max[2], aabb.max[1] - aabb.min[1]]
        : [aabb.min[0], aabb.max[0], aabb.min[1], aabb.max[1], aabb.max[2] - aabb.min[2]];

  if (
    center[0] - outerRadius <= minU + margin ||
    center[0] + outerRadius >= maxU - margin ||
    center[1] - outerRadius <= minV + margin ||
    center[1] + outerRadius >= maxV - margin
  ) {
    return false;
  }
  if (!through && depth !== undefined) {
    if (depth <= margin || depth >= span - margin) return false;
  }
  if (cbDepth !== undefined) {
    const maxCbSpan = through ? span : (depth ?? span);
    if (cbDepth <= margin || cbDepth >= maxCbSpan - margin) return false;
  }
  for (const prev of aabb.prevHoles) {
    if (prev.axis !== axis) return false;
    const dist = Math.hypot(center[0] - prev.center[0], center[1] - prev.center[1]);
    if (dist <= outerRadius + prev.outerRadius + margin) return false;
  }
  return true;
}

/**
 * Builds an axisymmetric ISO 60°-flank trapezoidal thread profile (`sketch` + `360° revolve`)
 * composed purely of exact analytic planes, cones, and cylinders with embedded non-grazing roots (#5553, #5554).
 */
export function buildAnnularThreadProfilePoints(
  d: number,
  pitch: number,
  length: number,
  internal: boolean,
  extendMinMm: number,
  extendMaxMm: number,
): [number, number][] {
  const majorR = d / 2;
  const nRings = Math.max(1, Math.floor(length / pitch + 1e-6));
  const activeLen = nRings * pitch;
  const y0 = -activeLen / 2;
  const tan30 = 1 / Math.sqrt(3);

  if (!internal) {
    const rCore = Math.max(0.2 * majorR, majorR - 0.55 * pitch);
    const rValley = majorR - 0.08 * pitch;
    const rCrest = majorR + 0.36 * pitch;
    const dr = rCrest - rValley;
    const flankDy = dr * tan30;
    const crestHalf = 0.08 * pitch;
    const inset = Math.min(0.02 * pitch, 0.02);
    const yBot = -length / 2 + inset;
    const yTop = length / 2 - inset;
    const pts: [number, number][] = [[rCore, yBot], [rValley, yBot]];
    for (let k = 0; k < nRings; k++) {
      const yc = y0 + (k + 0.5) * pitch;
      const zA = Math.max(yBot + 1e-4, yc - crestHalf - flankDy);
      const zB = yc - crestHalf;
      const zC = yc + crestHalf;
      const zD = Math.min(yTop - 1e-4, yc + crestHalf + flankDy);
      if (zA > pts[pts.length - 1][1] + 1e-5) pts.push([rValley, zA]);
      pts.push([rCrest, zB], [rCrest, zC], [rValley, zD]);
    }
    if (yTop > pts[pts.length - 1][1] + 1e-5) pts.push([rValley, yTop]);
    pts.push([rCore, yTop]);
    return pts;
  }

  const rMinor = Math.max(0.15 * majorR, majorR - 0.54 * pitch);
  const rCrest = majorR;
  const dr = rCrest - rMinor;
  const flankDy = dr * tan30;
  const crestHalf = 0.07 * pitch;
  const yBot = -length / 2 - extendMinMm;
  const yTop = length / 2 + extendMaxMm;
  const pts: [number, number][] = [[0, yBot], [rMinor, yBot]];
  for (let k = 0; k < nRings; k++) {
    const yc = y0 + (k + 0.5) * pitch;
    const zA = yc - crestHalf - flankDy;
    const zB = yc - crestHalf;
    const zC = yc + crestHalf;
    const zD = yc + crestHalf + flankDy;
    if (zA > pts[pts.length - 1][1] + 1e-5) pts.push([rMinor, zA]);
    pts.push([rCrest, zB], [rCrest, zC], [rMinor, zD]);
  }
  if (yTop > pts[pts.length - 1][1] + 1e-5) pts.push([rMinor, yTop]);
  pts.push([0, yTop]);
  return pts;
}

function reduceBalancedUnion(ctx: SliceEvaluatorContext, bodyIndices: readonly number[]): number {
  let layer = [...bodyIndices];
  while (layer.length > 1) {
    const next: number[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      if (i + 1 < layer.length) {
        next.push(
          ctx.pushNode({
            kind: 'union',
            left: { node: layer[i], side: 'solid' },
            right: { node: layer[i + 1], side: 'solid' },
          }),
        );
      } else {
        next.push(layer[i]);
      }
    }
    layer = next;
  }
  return layer[0];
}

export function tryEmitThreadOrTextModifier(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  const threadMatch = text.match(/^thread\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (threadMatch) {
    const [, targetId, rest] = threadMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in thread`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_THREAD_KEYS, 'thread');
    const d = evalLengthExpr(kv.d ?? kv.diameter ?? '', env, 'thread d');
    const pitch = evalLengthExpr(kv.pitch ?? kv.p ?? '', env, 'thread pitch');
    const length = evalLengthExpr(kv.length ?? kv.len ?? kv.l ?? '', env, 'thread length');
    if (!Number.isFinite(d) || !Number.isFinite(pitch) || !Number.isFinite(length)) {
      throw new Error('thread requires finite d, pitch, and length');
    }
    if (d <= 0 || pitch <= 0 || length <= 0) {
      throw new Error('thread requires positive d, pitch, and length');
    }
    if (pitch >= d * 0.5) {
      throw new Error(`thread pitch (${pitch}) must be strictly less than d * 0.5 (${d * 0.5})`);
    }
    if (length < pitch) {
      throw new Error(`thread length (${length}) must be at least one full pitch (${pitch})`);
    }
    const turns = length / pitch;
    if (turns > 40) {
      throw new Error('thread length / pitch must not exceed 40 turns');
    }
    const internal = parseStrictBoolOption(kv.internal, 'internal', 'thread') ?? false;
    const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid thread axis "${kv.axis}" (expected x | y | z)`);
    }
    const fastAabb = tryComputeAnalyticTargetBounds(ctx.nodes, target.nodeIdx);
    let b: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
    if (fastAabb) {
      b = fastAabb;
    } else {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) {
        throw new Error(`Could not evaluate "${targetId}" for thread placement: ${slice.errorMessage}`);
      }
      b = slice.body.mesh.bounds;
    }
    const at: [number, number, number] = kv.at !== undefined
      ? parseVec3(kv.at, env, [0, 0, 0], 'length', 'thread at')
      : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const halfX = axisRaw === 'x' ? length / 2 : d / 2;
    const halfY = axisRaw === 'y' ? length / 2 : d / 2;
    const halfZ = axisRaw === 'z' ? length / 2 : d / 2;
    const overlapsTarget =
      at[0] + halfX > b.min[0] + 1e-6 &&
      at[0] - halfX < b.max[0] - 1e-6 &&
      at[1] + halfY > b.min[1] + 1e-6 &&
      at[1] - halfY < b.max[1] - 1e-6 &&
      at[2] + halfZ > b.min[2] + 1e-6 &&
      at[2] - halfZ < b.max[2] - 1e-6;
    if (!overlapsTarget) {
      throw new Error(`thread on "${targetId}" does not intersect target body bounds`);
    }

    const axisIdx: 0 | 1 | 2 = axisRaw === 'x' ? 0 : axisRaw === 'y' ? 1 : 2;
    const extendMinMm = internal && at[axisIdx] - length / 2 <= b.min[axisIdx] + 1e-3 ? 0.05 : 0;
    const extendMaxMm = internal && at[axisIdx] + length / 2 >= b.max[axisIdx] - 1e-3 ? 0.05 : 0;
    const profilePts = buildAnnularThreadProfilePoints(d, pitch, length, internal, extendMinMm, extendMaxMm);
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'polygon',
      points: profilePts,
      plane: revolvePlaneForAxis(axisRaw),
    });
    const revIdx = ctx.pushNode({
      kind: 'revolve',
      sketch: skIdx,
      axis: 'y',
      angle: 360,
      made: {
        command: 'thread',
        values: {
          d,
          pitch,
          length,
          internal: internal ? 1 : 0,
          axis: axisRaw,
          ...(kv.at !== undefined ? { atX: at[0], atY: at[1], atZ: at[2] } : {}),
        },
      },
    });
    const orientedIdx = ctx.applyTransforms(revIdx, [0, 0, 0], at);
    const nextIdx = internal
      ? ctx.pushNode({
          kind: 'difference',
          parent: { node: target.nodeIdx, side: 'solid' },
          tool: { node: orientedIdx, side: 'solid' },
        })
      : ctx.pushNode({
          kind: 'union',
          left: { node: target.nodeIdx, side: 'solid' },
          right: { node: orientedIdx, side: 'solid' },
        });
    localBodies.set(targetId, { ...target, nodeIdx: nextIdx, loftMeta: undefined });
    return true;
  }

  const textOpMatch = text.match(/^(emboss|engrave)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (textOpMatch) {
    const [, opRaw, targetId, rest] = textOpMatch;
    const op = opRaw.toLowerCase() as 'emboss' | 'engrave';
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in ${op}`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_TEXT_OP_KEYS, op);
    const label = parseQuotedString(kv.text);
    if (!label || label.trim().length === 0) {
      throw new Error(`${op} requires non-empty text="..."`);
    }
    const depth = evalLengthExpr(kv.depth ?? kv.d ?? '', env, `${op} depth`);
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error(`${op} requires positive finite depth`);
    }
    const size = kv.size !== undefined ? evalLengthExpr(kv.size, env, `${op} size`) : 6;
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`${op} requires positive finite size`);
    }
    const faceRaw = (kv.face ? kv.face.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'top') as BarocadFaceDirection;
    if (!VALID_FACE_DIRECTIONS.has(faceRaw)) {
      throw new Error(`Invalid ${op} face "${kv.face}" (expected top | bottom | front | back | left | right)`);
    }
    const modeRaw = kv.mode !== undefined
      ? (parseQuotedString(kv.mode) ?? kv.mode).trim().toLowerCase()
      : 'solid';
    if (op === 'engrave') {
      if (kv.mode !== undefined || kv.color !== undefined || kv.material !== undefined) {
        throw new Error('engrave does not support mode, color, or material');
      }
    } else {
      if (modeRaw !== 'solid' && modeRaw !== 'decal') {
        throw new Error(`Invalid emboss mode "${kv.mode}" (expected solid | decal)`);
      }
      if (modeRaw !== 'decal' && (kv.color !== undefined || kv.material !== undefined)) {
        throw new Error('emboss color/material requires mode=decal');
      }
    }
    let offset2D: [number, number] = [0, 0];
    if (kv.at !== undefined) {
      try {
        offset2D = parseVec2(kv.at, env, 'length', `${op} at`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Expected 2 components|Expected \[u,v\]/i.test(msg)) {
          throw new Error(
            `${op} at=${kv.at} expects face-local 2D [u, v] offset from the "${faceRaw}" face center, not 3D [x, y, z] (front/back=+X/-X uses u=Y,v=Z; left/right=+Y/-Y uses u=X,v=Z; top/bottom=+Z/-Z uses u=X,v=Y)`,
          );
        }
        throw err;
      }
    }
    const strokes = layoutVectorTextStrokes(label, size, offset2D);
    if (strokes.length === 0) {
      throw new Error(`${op} text "${label}" produced no drawable strokes`);
    }
    const fastAabb = tryComputeAnalyticTargetBounds(ctx.nodes, target.nodeIdx);
    let bounds: { readonly min: [number, number, number]; readonly max: [number, number, number] };
    if (fastAabb) {
      bounds = { min: fastAabb.min, max: fastAabb.max };
    } else {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) {
        throw new Error(`Could not evaluate "${targetId}" for ${op} face placement: ${slice.errorMessage}`);
      }
      bounds = slice.body.mesh.bounds;
    }
    const faceW =
      faceRaw === 'front' || faceRaw === 'back'
        ? bounds.max[1] - bounds.min[1]
        : bounds.max[0] - bounds.min[0];
    const faceH =
      faceRaw === 'top' || faceRaw === 'bottom'
        ? bounds.max[1] - bounds.min[1]
        : bounds.max[2] - bounds.min[2];
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const stroke of strokes) {
      if (stroke.kind === 'rect') {
        if (stroke.min[0] < minU) minU = stroke.min[0];
        if (stroke.max[0] > maxU) maxU = stroke.max[0];
        if (stroke.min[1] < minV) minV = stroke.min[1];
        if (stroke.max[1] > maxV) maxV = stroke.max[1];
      } else {
        for (const p of stroke.points) {
          if (p[0] < minU) minU = p[0];
          if (p[0] > maxU) maxU = p[0];
          if (p[1] < minV) minV = p[1];
          if (p[1] > maxV) maxV = p[1];
        }
      }
    }
    const textW = Math.max(0, maxU - minU);
    const textH = Math.max(0, maxV - minV);
    const halfFaceW = faceW * 0.5;
    const halfFaceH = faceH * 0.5;
    if (
      minU < -halfFaceW - 1e-3 ||
      maxU > halfFaceW + 1e-3 ||
      minV < -halfFaceH - 1e-3 ||
      maxV > halfFaceH + 1e-3
    ) {
      const scaleW = textW > 1e-6 ? (faceW * 0.9) / textW : 1;
      const scaleH = textH > 1e-6 ? (faceH * 0.9) / textH : 1;
      const rawSuggested = Math.floor(size * Math.min(scaleW, scaleH) * 10) / 10;
      const suggestedSize = Math.max(0.1, rawSuggested);
      const canReduceSize = rawSuggested > 0 && suggestedSize < size - 1e-6;
      if (textW > faceW + 1e-3 || textH > faceH + 1e-3) {
        const sizeHint = canReduceSize ? `reduce size<=${suggestedSize.toFixed(1)} or ` : '';
        ctx.warnings.push(
          `${op} text "${label}" (${textW.toFixed(1)}×${textH.toFixed(1)} mm at size=${size}) overflows "${targetId}" ${faceRaw} face (${faceW.toFixed(1)}×${faceH.toFixed(1)} mm); ${sizeHint}choose a wider face (front/back=+X/-X, left/right=+Y/-Y, top/bottom=+Z/-Z)`,
        );
      } else {
        const sizeHint = canReduceSize ? ` or reduce size<=${suggestedSize.toFixed(1)}` : '';
        ctx.warnings.push(
          `${op} text "${label}" at=[${offset2D[0]}, ${offset2D[1]}] (${textW.toFixed(1)}×${textH.toFixed(1)} mm) extends past "${targetId}" ${faceRaw} face bounds (±${halfFaceW.toFixed(1)}×±${halfFaceH.toFixed(1)} mm); shift at=[u,v] toward face center${sizeHint}`,
        );
      }
    }
    const normalAxisIdx: 0 | 1 | 2 =
      faceRaw === 'front' || faceRaw === 'back' ? 0 : faceRaw === 'left' || faceRaw === 'right' ? 1 : 2;
    const faceSpan = Math.max(1e-6, bounds.max[normalAxisIdx] - bounds.min[normalAxisIdx]);
    if (op === 'engrave' && depth >= faceSpan - 1e-6) {
      throw new Error(
        `engrave depth (${depth} mm) must be strictly less than body thickness along ${faceRaw} (${faceSpan.toFixed(2)} mm) to avoid through-cut`,
      );
    }
    const isDecal = op === 'emboss' && modeRaw === 'decal';
    const baseMargin = Math.min(0.2, Math.max(0.05, depth * 0.5));
    const margin = op === 'emboss' ? Math.min(baseMargin, faceSpan * 0.45) : baseMargin;
    const plane = isDecal
      ? buildFacePlane(bounds, faceRaw, 0.02)
      : op === 'emboss'
        ? buildFacePlane(bounds, faceRaw, -margin)
        : buildFacePlane(bounds, faceRaw, -depth);
    const extHeight = isDecal ? depth : depth + margin;

    const strokeBodyIndices: number[] = [];
    for (const stroke of strokes) {
      const skNode: Extract<ModelNode, { kind: 'sketch' }> =
        stroke.kind === 'rect'
          ? {
              kind: 'sketch',
              profile: 'rectangle',
              min: [stroke.min[0], stroke.min[1]],
              max: [stroke.max[0], stroke.max[1]],
              plane,
            }
          : {
              kind: 'sketch',
              profile: 'polygon',
              points: stroke.points.map((p) => [p[0], p[1]] as [number, number]),
              plane,
            };
      const skIdx = ctx.pushNode(skNode);
      strokeBodyIndices.push(ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: extHeight }));
    }
    const combinedStrokeToolIdx = reduceBalancedUnion(ctx, strokeBodyIndices);
    if (isDecal) {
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
        nodeIdx: combinedStrokeToolIdx,
        rootIdx: combinedStrokeToolIdx,
        color: look.color,
        material: look.material,
        decalOf: fullTargetId,
        decalTargetNodeIdx: target.nodeIdx,
        decalText: {
          text: label,
          depth,
          size,
          face: faceRaw,
          ...(Math.abs(offset2D[0]) > 1e-6 || Math.abs(offset2D[1]) > 1e-6 ? { at: [offset2D[0], offset2D[1]] as const } : {}),
          ...(kv.color !== undefined && look.color ? { color: look.color } : {}),
          ...(rawMatName ? { materialName: rawMatName } : {}),
        },
      });
      return true;
    }
    const nextIdx = op === 'emboss'
      ? ctx.pushNode({
          kind: 'union',
          left: { node: target.nodeIdx, side: 'solid' },
          right: { node: combinedStrokeToolIdx, side: 'solid' },
        })
      : ctx.pushNode({
          kind: 'difference',
          parent: { node: target.nodeIdx, side: 'solid' },
          tool: { node: combinedStrokeToolIdx, side: 'solid' },
        });
    localBodies.set(targetId, { ...target, nodeIdx: nextIdx, loftMeta: undefined });
    return true;
  }

  return false;
}
