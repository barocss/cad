import type { ModelNode } from '@barocss/cad-model/doc';
import { evaluateBarocadExpr } from '../expr.js';
import { layoutVectorTextStrokes } from '../glyphs.js';
import type { BarocadFaceDirection } from '../types.js';
import {
  assertAllowedKvKeys,
  buildFacePlane,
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

/**
 * Computes exact O(1) analytic world AABB for upright axis-aligned box/cylinder primitives
 * composed with translations and interior holes, avoiding unnecessary intermediate `evaluateDoc` calls (#5553).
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
      const h = node.height;
      if (
        sk.profile === 'rectangle' &&
        Math.abs(nz - 1) <= 1e-6 &&
        Math.abs(nx) <= 1e-6 &&
        Math.abs(ny) <= 1e-6 &&
        Math.abs(xx - 1) <= 1e-6 &&
        Math.abs(xy) <= 1e-6 &&
        Math.abs(xz) <= 1e-6
      ) {
        const [x0, y0] = sk.min;
        const [x1, y1] = sk.max;
        if (typeof x0 !== 'number' || typeof y0 !== 'number' || typeof x1 !== 'number' || typeof y1 !== 'number') {
          return null;
        }
        const minX = Math.min(x0, x1) + plane.origin[0] + tx;
        const maxX = Math.max(x0, x1) + plane.origin[0] + tx;
        const minY = Math.min(y0, y1) + plane.origin[1] + ty;
        const maxY = Math.max(y0, y1) + plane.origin[1] + ty;
        const minZ = plane.origin[2] + tz;
        const maxZ = minZ + h;
        return {
          min: [minX, minY, minZ],
          max: [maxX, maxY, maxZ],
          isAxisAlignedBox: true,
          prevHoles,
        };
      }
      if (sk.profile === 'circle' && prevHoles.length === 0) {
        const [cx, cy] = sk.center;
        const r = sk.radius;
        if (typeof cx !== 'number' || typeof cy !== 'number' || typeof r !== 'number') return null;
        if (Math.abs(Math.abs(nz) - 1) <= 1e-6 && Math.abs(xx - 1) <= 1e-6) {
          const z0 = plane.origin[2] + tz;
          const z1 = z0 + (nz >= 0 ? h : -h);
          const wx = plane.origin[0] + cx + tx;
          const wy = plane.origin[1] + cy + ty;
          return {
            min: [wx - r, wy - r, Math.min(z0, z1)],
            max: [wx + r, wy + r, Math.max(z0, z1)],
            isAxisAlignedBox: false,
            prevHoles,
          };
        }
        if (Math.abs(Math.abs(nx) - 1) <= 1e-6 && Math.abs(xy - 1) <= 1e-6) {
          const x0 = plane.origin[0] + tx;
          const x1 = x0 + (nx >= 0 ? h : -h);
          const wy = plane.origin[1] + cx + ty;
          const wz = plane.origin[2] + cy + tz;
          return {
            min: [Math.min(x0, x1), wy - r, wz - r],
            max: [Math.max(x0, x1), wy + r, wz + r],
            isAxisAlignedBox: false,
            prevHoles,
          };
        }
        if (Math.abs(Math.abs(ny) - 1) <= 1e-6 && Math.abs(xx - 1) <= 1e-6) {
          const y0 = plane.origin[1] + ty;
          const y1 = y0 + (ny >= 0 ? h : -h);
          const wx = plane.origin[0] + cx + tx;
          const wz = plane.origin[2] + (-cy) + tz;
          return {
            min: [wx - r, Math.min(y0, y1), wz - r],
            max: [wx + r, Math.max(y0, y1), wz + r],
            isAxisAlignedBox: false,
            prevHoles,
          };
        }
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
    const d = evaluateBarocadExpr(kv.d ?? kv.diameter ?? '', env);
    const pitch = evaluateBarocadExpr(kv.pitch ?? kv.p ?? '', env);
    const length = evaluateBarocadExpr(kv.length ?? kv.len ?? kv.l ?? '', env);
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
      ? parseVec3(kv.at, env, [0, 0, 0])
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
    const depth = evaluateBarocadExpr(kv.depth ?? kv.d ?? '', env);
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error(`${op} requires positive finite depth`);
    }
    const size = kv.size !== undefined ? evaluateBarocadExpr(kv.size, env) : 6;
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`${op} requires positive finite size`);
    }
    const faceRaw = (kv.face ? kv.face.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'top') as BarocadFaceDirection;
    if (!VALID_FACE_DIRECTIONS.has(faceRaw)) {
      throw new Error(`Invalid ${op} face "${kv.face}" (expected top | bottom | front | back | left | right)`);
    }
    const offset2D: [number, number] = kv.at !== undefined ? parseVec2(kv.at, env) : [0, 0];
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
    const normalAxisIdx: 0 | 1 | 2 =
      faceRaw === 'front' || faceRaw === 'back' ? 0 : faceRaw === 'left' || faceRaw === 'right' ? 1 : 2;
    const faceSpan = Math.max(1e-6, bounds.max[normalAxisIdx] - bounds.min[normalAxisIdx]);
    const baseMargin = Math.min(0.2, Math.max(0.05, depth * 0.5));
    const margin = op === 'emboss' ? Math.min(baseMargin, faceSpan * 0.45) : baseMargin;
    const plane = op === 'emboss'
      ? buildFacePlane(bounds, faceRaw, -margin)
      : buildFacePlane(bounds, faceRaw, -depth);
    const extHeight = depth + margin;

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
