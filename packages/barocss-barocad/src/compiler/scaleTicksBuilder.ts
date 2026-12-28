import { type DocPlane } from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  evalScalarExpr,
  parseKvArgs,
} from './parseHelpers.js';
import {
  VALID_SCALE_TICKS_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceEvaluatorContext,
} from './types.js';

type BrepFace = Brep['faces'][number];

function unquote(raw: string): string {
  const s = raw.trim();
  return (s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) ? s.slice(1, -1) : s;
}

function parsePrincipalAxisOpt(raw: string, construct: string): 'x' | 'y' | 'z' {
  const ax = unquote(raw).toLowerCase();
  if (ax === 'x' || ax === 'y' || ax === 'z') return ax;
  throw new Error(`${construct} axis must be x | y | z (got ${raw})`);
}

const MAX_CIRCULAR_COPIES = 64;
const MAX_ENGRAVE_TICKS = 72;
const MIN_TICK_COUNT = 4;
const MAX_TICK_COUNT = 360;

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface CylinderSpec {
  readonly center: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly outerRadius: number;
  readonly innerRadius?: number;
  readonly tMin: number;
  readonly tMax: number;
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len <= 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function buildOrthonormalBasis(u: readonly [number, number, number]): { e1: Vec3; e2: Vec3 } {
  const axis: Vec3 = { x: u[0], y: u[1], z: u[2] };
  const ref: Vec3 = Math.abs(axis.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const e1 = normalize3(cross3(ref, axis));
  const e2 = normalize3(cross3(axis, e1));
  return { e1, e2 };
}

function factorCopiesWithinLimit(n: number, maxFactor = MAX_CIRCULAR_COPIES): number[] | null {
  if (!Number.isInteger(n) || n < 1) return null;
  if (n === 1) return [];
  if (n <= maxFactor) return [n];
  for (let d = maxFactor; d >= 2; d--) {
    if (n % d === 0) {
      const rest = factorCopiesWithinLimit(n / d, maxFactor);
      if (rest !== null) return [d, ...rest];
    }
  }
  return null;
}

function extractTargetBrep(ctx: SliceEvaluatorContext, targetNodeIdx: number): Brep | null {
  if (targetNodeIdx < 0 || targetNodeIdx >= ctx.nodes.length) return null;
  const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
  const breps = partBreps(subDoc);
  return breps.find((b) => b.key === targetKey)?.brep ?? breps[0]?.brep ?? null;
}

function collectFaceAxialSpan(
  brep: Brep,
  face: BrepFace,
  origin: Vec3,
  axis: Vec3,
): { tMin: number; tMax: number } | null {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    if (!loop) continue;
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      const edge = ce ? edgeById.get(ce.edge) : undefined;
      if (!edge) continue;
      for (const vid of edge.vertices) {
        const v = vertexById.get(vid);
        if (!v) continue;
        const t = (v.point[0] - origin.x) * axis.x
          + (v.point[1] - origin.y) * axis.y
          + (v.point[2] - origin.z) * axis.z;
        if (Number.isFinite(t)) {
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
      }
    }
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin <= 1e-6) return null;
  return { tMin, tMax };
}

function principalAxisVec(axis: 'x' | 'y' | 'z'): Vec3 {
  return axis === 'x' ? { x: 1, y: 0, z: 0 } : axis === 'y' ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
}

function areAxesCoaxial(aOrigin: Vec3, aAxis: Vec3, bOrigin: Vec3, bAxis: Vec3): boolean {
  if (Math.abs(dot3(aAxis, bAxis)) < 0.999) return false;
  const d: Vec3 = { x: bOrigin.x - aOrigin.x, y: bOrigin.y - aOrigin.y, z: bOrigin.z - aOrigin.z };
  const perp = cross3(d, aAxis);
  return Math.hypot(perp.x, perp.y, perp.z) <= 1e-2;
}

interface CylinderGroup {
  origin: Vec3;
  axis: Vec3;
  radius: number;
  outward: 1 | -1;
  tMin: number;
  tMax: number;
  approxArea: number;
}

function extractTargetCylinder(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  targetId: string,
  explicitAxis?: 'x' | 'y' | 'z',
): CylinderSpec {
  const brep = extractTargetBrep(ctx, targetNodeIdx);
  if (!brep) {
    throw new Error(`scale_ticks could not evaluate cylindrical target "${targetId}"`);
  }
  const outerGroups: CylinderGroup[] = [];
  const innerGroups: CylinderGroup[] = [];
  const wantedVec = explicitAxis ? principalAxisVec(explicitAxis) : undefined;

  for (const face of brep.faces) {
    const a = face.analytic;
    if (!a || a.kind !== 'cylinder') continue;
    if (!Number.isFinite(a.radius) || a.radius <= 0) continue;
    const rawAxis = normalize3({ x: a.axis[0], y: a.axis[1], z: a.axis[2] });
    // Canonicalize sign along explicit axis or first dominant component for deterministic grouping.
    let sign = 1;
    if (wantedVec) {
      const dp = dot3(rawAxis, wantedVec);
      if (Math.abs(dp) < 0.999) continue;
      if (dp < 0) sign = -1;
    } else if (
      rawAxis.z < -1e-6
      || (Math.abs(rawAxis.z) <= 1e-6 && rawAxis.y < -1e-6)
      || (Math.abs(rawAxis.z) <= 1e-6 && Math.abs(rawAxis.y) <= 1e-6 && rawAxis.x < 0)
    ) {
      sign = -1;
    }
    const axis: Vec3 = { x: rawAxis.x * sign, y: rawAxis.y * sign, z: rawAxis.z * sign };
    const origin: Vec3 = { x: a.origin[0], y: a.origin[1], z: a.origin[2] };
    const span = collectFaceAxialSpan(brep, face, origin, axis);
    if (!span) continue;
    const list = a.outward === -1 ? innerGroups : outerGroups;
    const existing = list.find(
      (g) => Math.abs(g.radius - a.radius) <= 1e-3 && areAxesCoaxial(g.origin, g.axis, origin, axis),
    );
    const height = span.tMax - span.tMin;
    if (existing) {
      existing.tMin = Math.min(existing.tMin, span.tMin);
      existing.tMax = Math.max(existing.tMax, span.tMax);
      existing.approxArea = 2 * Math.PI * existing.radius * (existing.tMax - existing.tMin);
    } else {
      list.push({
        origin,
        axis,
        radius: a.radius,
        outward: a.outward,
        tMin: span.tMin,
        tMax: span.tMax,
        approxArea: 2 * Math.PI * a.radius * height,
      });
    }
  }

  if (outerGroups.length === 0) {
    throw new Error(
      explicitAxis
        ? `scale_ticks found no external cylindrical face aligned with axis=${explicitAxis} on "${targetId}"`
        : `scale_ticks requires an external cylindrical face on "${targetId}"`,
    );
  }
  outerGroups.sort((x, y) => y.approxArea - x.approxArea || y.radius - x.radius);
  const chosen = outerGroups[0];
  let innerRadius: number | undefined;
  for (const inner of innerGroups) {
    if (
      inner.radius < chosen.radius - 1e-4
      && areAxesCoaxial(chosen.origin, chosen.axis, inner.origin, inner.axis)
      && inner.tMax > chosen.tMin + 1e-4
      && inner.tMin < chosen.tMax - 1e-4
    ) {
      if (innerRadius === undefined || inner.radius > innerRadius) {
        innerRadius = inner.radius;
      }
    }
  }
  return {
    center: [chosen.origin.x, chosen.origin.y, chosen.origin.z],
    axis: [chosen.axis.x, chosen.axis.y, chosen.axis.z],
    outerRadius: chosen.radius,
    ...(innerRadius !== undefined ? { innerRadius } : {}),
    tMin: chosen.tMin,
    tMax: chosen.tMax,
  };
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

function buildTickToolIdx(
  ctx: SliceEvaluatorContext,
  cyl: CylinderSpec,
  count: number,
  majorEvery: number,
  h: number,
  width: number,
  depth: number,
  mode: 'decal' | 'engrave',
  explicitAxis?: 'x' | 'y' | 'z',
): number {
  const { e1, e2 } = buildOrthonormalBasis(cyl.axis);
  const u = cyl.axis;
  const c = cyl.center;
  const cylH = cyl.tMax - cyl.tMin;
  const tBase = cyl.tMin + 0.5 * (cylH - h);
  const r0 = mode === 'decal' ? cyl.outerRadius + 0.02 : cyl.outerRadius - depth;
  const r1 = mode === 'decal' ? cyl.outerRadius + 0.02 + depth : cyl.outerRadius + Math.max(0.05, depth * 0.5);
  const rMid = 0.5 * (r0 + r1);
  const rSpan = r1 - r0;

  const pushTickAt = (i: number): number => {
    const theta = (2 * Math.PI * i) / count;
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    const rx = cs * e1.x + sn * e2.x;
    const ry = cs * e1.y + sn * e2.y;
    const rz = cs * e1.z + sn * e2.z;
    const tx = -sn * e1.x + cs * e2.x;
    const ty = -sn * e1.y + cs * e2.y;
    const tz = -sn * e1.z + cs * e2.z;
    const isMajor = majorEvery === 0 || i % majorEvery === 0;
    const tickH = isMajor ? h : 0.55 * h;
    const plane: DocPlane = {
      origin: [
        c[0] + u[0] * tBase + rx * rMid,
        c[1] + u[1] * tBase + ry * rMid,
        c[2] + u[2] * tBase + rz * rMid,
      ],
      normal: [u[0], u[1], u[2]],
      xAxis: [tx, ty, tz],
    };
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'rectangle',
      min: [-width / 2, -rSpan / 2],
      max: [width / 2, rSpan / 2],
      plane,
    });
    return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: tickH });
  };

  const patternAxisFields = explicitAxis
    ? { axis: explicitAxis, pivot: [c[0], c[1], c[2]] as [number, number, number] }
    : { axis: 'z' as const, axisVector: [u[0], u[1], u[2]] as [number, number, number], pivot: [c[0], c[1], c[2]] as [number, number, number] };

  const applyNestedCircularPattern = (clusterIdx: number, groups: number): number | null => {
    const factors = factorCopiesWithinLimit(groups, MAX_CIRCULAR_COPIES);
    if (!factors) return null;
    let cur = clusterIdx;
    let stepAngle = 360 / groups;
    for (const f of factors) {
      cur = ctx.pushNode({
        kind: 'circular-pattern',
        parent: { node: cur, side: 'solid' },
        ...patternAxisFields,
        angle: stepAngle,
        count: f,
        result: 'one',
      });
      stepAngle *= f;
    }
    return cur;
  };

  if (majorEvery === 0 || majorEvery === 1) {
    const patterned = applyNestedCircularPattern(pushTickAt(0), count);
    if (patterned !== null) return patterned;
  } else if (count % majorEvery === 0) {
    const groups = count / majorEvery;
    const factors = factorCopiesWithinLimit(groups, MAX_CIRCULAR_COPIES);
    if (factors) {
      const cluster = reduceBalancedUnion(ctx, Array.from({ length: majorEvery }, (_, i) => pushTickAt(i)));
      let cur = cluster;
      let stepAngle = 360 / groups;
      for (const f of factors) {
        cur = ctx.pushNode({
          kind: 'circular-pattern',
          parent: { node: cur, side: 'solid' },
          ...patternAxisFields,
          angle: stepAngle,
          count: f,
          result: 'one',
        });
        stepAngle *= f;
      }
      return cur;
    }
  }

  return reduceBalancedUnion(ctx, Array.from({ length: count }, (_, i) => pushTickAt(i)));
}

function allocateUniqueTickId(localBodies: ReadonlyMap<string, BodyRecord>, targetId: string): string {
  const base = `${targetId}_ticks`;
  if (!localBodies.has(base)) return base;
  let k = 2;
  while (localBodies.has(`${base}_${k}`)) k++;
  return `${base}_${k}`;
}

export function tryEmitScaleTicksStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  const m = text.match(/^scale_ticks\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (!m) return false;
  const [, targetId, rest] = m;
  const targetRec = localBodies.get(targetId);
  if (!targetRec) {
    throw new Error(`scale_ticks target "${targetId}" is not defined`);
  }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SCALE_TICKS_KEYS, 'scale_ticks');
  if (kv.face !== undefined && unquote(kv.face).toLowerCase() !== 'curved') {
    throw new Error(`scale_ticks face must be "curved" (got ${kv.face})`);
  }
  if (kv.count === undefined) {
    throw new Error('scale_ticks requires count=<4..360>');
  }
  const countRaw = evalScalarExpr(kv.count, env, 'scale_ticks count');
  if (!Number.isFinite(countRaw) || !Number.isInteger(countRaw) || countRaw < MIN_TICK_COUNT || countRaw > MAX_TICK_COUNT) {
    throw new Error(`scale_ticks count must be an integer in [${MIN_TICK_COUNT}, ${MAX_TICK_COUNT}] (got ${kv.count})`);
  }
  const count = countRaw;

  let majorEvery = 5;
  if (kv.major_every !== undefined) {
    const meRaw = evalScalarExpr(kv.major_every, env, 'scale_ticks major_every');
    if (!Number.isFinite(meRaw) || !Number.isInteger(meRaw) || meRaw < 0) {
      throw new Error(`scale_ticks major_every must be an integer >= 0 (got ${kv.major_every})`);
    }
    majorEvery = meRaw;
  }

  const modeRaw = kv.mode !== undefined ? unquote(kv.mode).toLowerCase() : 'decal';
  if (modeRaw !== 'decal' && modeRaw !== 'engrave') {
    throw new Error(`scale_ticks mode must be "decal" or "engrave" (got ${kv.mode})`);
  }
  const mode: 'decal' | 'engrave' = modeRaw;
  if (mode === 'engrave' && count > MAX_ENGRAVE_TICKS) {
    throw new Error(`scale_ticks mode=engrave supports count <= ${MAX_ENGRAVE_TICKS} (got ${count}); use mode=decal for denser scales`);
  }

  const explicitAxis = kv.axis !== undefined ? parsePrincipalAxisOpt(kv.axis, 'scale_ticks') : undefined;
  const cyl = extractTargetCylinder(ctx, targetRec.nodeIdx, targetId, explicitAxis);
  const cylH = cyl.tMax - cyl.tMin;
  if (!Number.isFinite(cylH) || cylH <= 1e-4) {
    throw new Error(`scale_ticks cylinder "${targetId}" has degenerate axial span (${cylH} mm)`);
  }

  let h: number;
  if (kv.h !== undefined) {
    h = evalLengthExpr(kv.h, env, 'scale_ticks h');
    if (!Number.isFinite(h) || h <= 0 || h > cylH + 1e-6) {
      throw new Error(`scale_ticks h must be in (0, ${cylH.toFixed(3)}] mm (got ${kv.h})`);
    }
    h = Math.min(h, cylH);
  } else {
    h = Math.min(cylH * 0.85, Math.max(1.0, 0.45 * cylH));
  }

  const circumference = 2 * Math.PI * cyl.outerRadius;
  let width: number;
  if (kv.width !== undefined) {
    width = evalLengthExpr(kv.width, env, 'scale_ticks width');
    if (!Number.isFinite(width) || width <= 0) {
      throw new Error(`scale_ticks width must be > 0 mm (got ${kv.width})`);
    }
  } else {
    width = Math.min(0.45, (0.28 * circumference) / count);
  }
  if (width * count >= 0.85 * circumference) {
    throw new Error(
      `scale_ticks width (${width.toFixed(3)} mm) × count (${count}) overlaps circumference (${circumference.toFixed(2)} mm)`,
    );
  }

  let depth: number;
  if (kv.depth !== undefined) {
    depth = evalLengthExpr(kv.depth, env, 'scale_ticks depth');
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error(`scale_ticks depth must be > 0 mm (got ${kv.depth})`);
    }
  } else {
    depth = mode === 'decal' ? 0.12 : 0.25;
  }
  if (mode === 'engrave') {
    if (depth >= cyl.outerRadius) {
      throw new Error(`scale_ticks engrave depth (${depth} mm) must be < cylinder radius (${cyl.outerRadius.toFixed(3)} mm)`);
    }
    if (cyl.innerRadius !== undefined && depth >= cyl.outerRadius - cyl.innerRadius - 1e-4) {
      throw new Error(
        `scale_ticks engrave depth (${depth} mm) exceeds collar wall thickness (${(cyl.outerRadius - cyl.innerRadius).toFixed(3)} mm)`,
      );
    }
  }

  const ticksIdx = buildTickToolIdx(ctx, cyl, count, majorEvery, h, width, depth, mode, explicitAxis);

  if (mode === 'decal') {
    const look = ctx.resolveAppearance(kv, scope);
    const tickId = allocateUniqueTickId(localBodies, targetId);
    const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
    const rawMatName = kv.material !== undefined ? unquote(kv.material) : undefined;
    localBodies.set(tickId, {
      nodeIdx: ticksIdx,
      rootIdx: ticksIdx,
      color: look.color,
      material: look.material,
      decalOf: fullTargetId,
      decalTargetNodeIdx: targetRec.nodeIdx,
      decalScaleTicks: {
        count,
        majorEvery,
        h,
        width,
        depth,
        ...(explicitAxis ? { axis: explicitAxis } : {}),
        ...(kv.color !== undefined && look.color ? { color: look.color } : {}),
        ...(rawMatName ? { materialName: rawMatName } : {}),
      },
    });
    return true;
  }

  if (kv.color !== undefined || kv.material !== undefined) {
    ctx.warnings.push(`scale_ticks mode=engrave on "${targetId}" ignores color/material (host appearance preserved)`);
  }
  const diffIdx = ctx.pushNode({
    kind: 'difference',
    parent: { node: targetRec.nodeIdx, side: 'solid' },
    tool: { node: ticksIdx, side: 'solid' },
    made: {
      command: 'scale_ticks',
      values: {
        count,
        majorEvery,
        h,
        width,
        depth,
        mode: 'engrave',
        ...(explicitAxis ? { axis: explicitAxis } : {}),
      },
    },
  });
  localBodies.set(targetId, { ...targetRec, nodeIdx: diffIdx, loftMeta: undefined });
  return true;
}
