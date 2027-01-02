import type { ModelNode, SweepCurvePath } from '@barocss/cad-model/doc';
import { parseCommandHead, type ParsedCommandHead } from './astDispatch.js';
import { solveFlexPipeCenterline, splitCubicBezierMid, type FlexPipeCubicBezier } from '../flexPipeSolver.js';
import type { BarocadFlexPipeSpec } from '../types.js';
import { resolveFlexDirRefOrVec3, resolvePointRefOrVec3 } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  composeAffine,
  evalLengthExpr,
  normalize3,
  parseKvArgs,
  parseVec3,
  rodriguesRotate3,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

const VALID_FLEX_PIPE_KEYS: ReadonlySet<string> = new Set([
  'from', 'to', 'r', 'radius', 'wall', 't', 'thickness', 'length', 'len', 'l',
  'sag', 'dir_from', 'dir_to', 'min_bend_r', 'color', 'material',
]);

function parseFlexAnchor(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
  scope?: GeometryScopeSpec,
): { part?: string; pt: [number, number, number] } {
  if (!raw) throw new Error(`${label} requires [x,y,z], partName[x,y,z], or anchor reference`);
  const trimmed = raw.trim();
  const boundMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*(\[[\s\S]*\])$/);
  if (boundMatch) {
    const [, part, vecRaw] = boundMatch;
    const pt = parseVec3(vecRaw, env, [0, 0, 0], 'length', label);
    return { part, pt };
  }
  const pt = resolvePointRefOrVec3(trimmed, env, [0, 0, 0], 'length', label, scope);
  return { pt };
}

function buildSweepCurvePathFromBezier(bezier: FlexPipeCubicBezier): SweepCurvePath {
  const [left, right] = splitCubicBezierMid(bezier);
  const [l0, l1] = splitCubicBezierMid(left);
  const [r0, r1] = splitCubicBezierMid(right);
  const spans = [l0, l1, r0, r1];
  const controlPoints: [number, number, number][] = [
    [spans[0].p0[0], spans[0].p0[1], spans[0].p0[2]],
  ];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    controlPoints.push(
      [sp.p1[0], sp.p1[1], sp.p1[2]],
      [sp.p2[0], sp.p2[1], sp.p2[2]],
      [sp.p3[0], sp.p3[1], sp.p3[2]],
    );
    weights.push(1, 1, 1);
    if (i === spans.length - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = (i + 1) / spans.length;
      knots.push(u, u, u);
    }
  }
  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

export function tryEmitFlexPipeStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  flexPipesList: BarocadFlexPipeSpec[],
  head: ParsedCommandHead = parseCommandHead(text),
): boolean {
  if (head.verb !== 'flex_pipe' || head.id === undefined) return false;
  const id = head.id;
  const rest = head.afterId ?? '';
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_FLEX_PIPE_KEYS, 'flex_pipe');

  const rRaw = kv.r ?? kv.radius;
  if (rRaw === undefined) throw new Error('flex_pipe requires positive finite outer radius r=<mm>');
  const outerR = evalLengthExpr(rRaw, env, 'flex_pipe r');
  if (!Number.isFinite(outerR) || outerR <= 0) {
    throw new Error('flex_pipe requires positive finite outer radius r=<mm>');
  }

  const wallRaw = kv.wall ?? kv.t ?? kv.thickness;
  let wall: number | undefined;
  if (wallRaw !== undefined) {
    wall = evalLengthExpr(wallRaw, env, 'flex_pipe wall');
    if (!Number.isFinite(wall) || wall <= 0 || wall >= outerR - 0.1) {
      throw new Error(
        `flex_pipe wall (${wall} mm) must satisfy 0 < wall < r - 0.1 (${(outerR - 0.1).toFixed(2)} mm)`,
      );
    }
  }

  const fromAnchor = parseFlexAnchor(kv.from, env, 'flex_pipe from', scope);
  const toAnchor = parseFlexAnchor(kv.to, env, 'flex_pipe to', scope);
  const dirFrom = kv.dir_from !== undefined
    ? resolveFlexDirRefOrVec3(kv.dir_from, env, [0, 0, 1], 'flex_pipe dir_from', scope)
    : undefined;
  const dirTo = kv.dir_to !== undefined
    ? resolveFlexDirRefOrVec3(kv.dir_to, env, [0, 0, -1], 'flex_pipe dir_to', scope)
    : undefined;
  const lenRaw = kv.length ?? kv.len ?? kv.l;
  const length = lenRaw !== undefined ? evalLengthExpr(lenRaw, env, 'flex_pipe length') : undefined;
  const sag = kv.sag !== undefined ? evalLengthExpr(kv.sag, env, 'flex_pipe sag') : 0;
  const minBendR = kv.min_bend_r !== undefined
    ? evalLengthExpr(kv.min_bend_r, env, 'flex_pipe min_bend_r')
    : undefined;
  if (minBendR !== undefined && (!Number.isFinite(minBendR) || minBendR <= 0)) {
    throw new Error('flex_pipe min_bend_r must be > 0 mm');
  }

  const solved = solveFlexPipeCenterline({
    from: fromAnchor.pt,
    to: toAnchor.pt,
    dirFrom,
    dirTo,
    length,
    sag,
  });

  if (minBendR !== undefined && solved.minBendRadiusMm < minBendR - 1e-6) {
    throw new Error(
      `flex_pipe "${id}" violates min_bend_r (${solved.minBendRadiusMm.toFixed(2)} mm < ${minBendR.toFixed(2)} mm); increase length or adjust anchor directions`,
    );
  }
  if (minBendR === undefined && solved.minBendRadiusMm <= outerR + 1e-3) {
    ctx.warnings.push(
      `flex_pipe "${id}" minimum bend radius (${solved.minBendRadiusMm.toFixed(2)} mm) is <= outer radius r (${outerR.toFixed(2)} mm); tube may self-intersect`,
    );
  }

  const curvePath = buildSweepCurvePathFromBezier(solved.bezier);
  const innerR = wall !== undefined ? outerR - wall : undefined;
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: outerR,
    ...(innerR !== undefined
      ? { holes: [[{ kind: 'arc', start: [innerR, 0], center: [0, 0], direction: 'ccw' }]] }
      : {}),
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const sweepIdx = ctx.pushNode({
    kind: 'sweep-curve',
    sketch: skIdx,
    name: id,
    path: curvePath,
  });
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: sweepIdx, rootIdx: sweepIdx, color: look.color, material: look.material });

  const fullId = scope.prefix ? `${scope.prefix}.${id}` : id;
  const prefixPart = (rawPart: string | undefined): string | undefined => {
    if (!rawPart) return undefined;
    if (!scope.prefix || rawPart.includes('.')) return rawPart;
    return `${scope.prefix}.${rawPart}`;
  };
  const partA = prefixPart(fromAnchor.part);
  const partB = prefixPart(toAnchor.part);
  flexPipesList.push({
    id: fullId,
    nodeIndex: sweepIdx,
    ...(partA ? { partA } : {}),
    anchorA: fromAnchor.pt,
    dirFrom: solved.dirFrom,
    ...(partB ? { partB } : {}),
    anchorB: toAnchor.pt,
    dirTo: solved.dirTo,
    r: outerR,
    ...(wall !== undefined ? { wall } : {}),
    ...(length !== undefined ? { length } : {}),
    sag,
    ...(minBendR !== undefined ? { minBendR } : {}),
    resolvedArcLength: solved.arcLengthMm,
    resolvedMinBendR: solved.minBendRadiusMm,
    ...(look.color ? { color: look.color } : {}),
    ...(look.material?.name ? { material: look.material.name } : {}),
  });
  return true;
}

/**
 * Replays emitted `translate`/`rotate` wrapper chains (from `place`, `repeat`, `subassembly`, and
 * `transform`) onto each `flex_pipe` metadata record so `anchorA`/`anchorB`/`dirFrom`/`dirTo` and
 * `nodeIndex` reflect the exact final world-space body in `doc.nodes`.
 */
export function resolveCompiledFlexPipes(
  flexPipes: readonly BarocadFlexPipeSpec[],
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  nodes: readonly ModelNode[],
): BarocadFlexPipeSpec[] {
  const numCoord = (v: unknown, fallback = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return flexPipes.map((fp) => {
    const rec = emittedBodies.get(fp.id);
    if (!rec || rec.nodeIdx === fp.nodeIndex) return fp;
    const chain: ModelNode[] = [];
    let cur = rec.nodeIdx;
    const seen = new Set<number>();
    while (cur >= 0 && cur !== fp.nodeIndex && !seen.has(cur)) {
      seen.add(cur);
      const n = nodes[cur];
      if (!n) break;
      if (n.kind === 'translate' || n.kind === 'rotate') {
        chain.push(n);
        cur = n.parent.node;
      } else {
        break;
      }
    }
    if (cur !== fp.nodeIndex) {
      return { ...fp, nodeIndex: rec.nodeIdx };
    }
    let anchorA: [number, number, number] = [fp.anchorA[0], fp.anchorA[1], fp.anchorA[2]];
    let anchorB: [number, number, number] = [fp.anchorB[0], fp.anchorB[1], fp.anchorB[2]];
    let dirFrom: [number, number, number] = [fp.dirFrom[0], fp.dirFrom[1], fp.dirFrom[2]];
    let dirTo: [number, number, number] = [fp.dirTo[0], fp.dirTo[1], fp.dirTo[2]];
    let sagDir: [number, number, number] = [0, 0, -1];
    let worldRot: [number, number, number] = [0, 0, 0];
    let worldAt: [number, number, number] = [0, 0, 0];
    for (let i = chain.length - 1; i >= 0; i--) {
      const op = chain[i];
      if (op.kind === 'translate') {
        const dx = numCoord(op.offset[0]);
        const dy = numCoord(op.offset[1]);
        const dz = numCoord(op.offset[2]);
        anchorA = [anchorA[0] + dx, anchorA[1] + dy, anchorA[2] + dz];
        anchorB = [anchorB[0] + dx, anchorB[1] + dy, anchorB[2] + dz];
        worldAt = [worldAt[0] + dx, worldAt[1] + dy, worldAt[2] + dz];
      } else if (op.kind === 'rotate') {
        const axisVec: [number, number, number] = op.axisVector
          ? normalize3(op.axisVector)
          : op.axis === 'x'
            ? [1, 0, 0]
            : op.axis === 'y'
              ? [0, 1, 0]
              : [0, 0, 1];
        const piv: [number, number, number] = op.pivot
          ? [numCoord(op.pivot[0]), numCoord(op.pivot[1]), numCoord(op.pivot[2])]
          : [0, 0, 0];
        const rotPt = (p: readonly [number, number, number]): [number, number, number] => {
          const r = rodriguesRotate3([p[0] - piv[0], p[1] - piv[1], p[2] - piv[2]], axisVec, op.angle);
          return [r[0] + piv[0], r[1] + piv[1], r[2] + piv[2]];
        };
        anchorA = rotPt(anchorA);
        anchorB = rotPt(anchorB);
        dirFrom = rodriguesRotate3(dirFrom, axisVec, op.angle);
        dirTo = rodriguesRotate3(dirTo, axisVec, op.angle);
        sagDir = rodriguesRotate3(sagDir, axisVec, op.angle);
        if (!op.axisVector && piv[0] === 0 && piv[1] === 0 && piv[2] === 0) {
          const stepRot: [number, number, number] = op.axis === 'x' ? [op.angle, 0, 0] : op.axis === 'y' ? [0, op.angle, 0] : [0, 0, op.angle];
          const comp = composeAffine(stepRot, [0, 0, 0], worldRot, worldAt);
          worldRot = comp.rot;
          worldAt = comp.at;
        }
      }
    }
    const sagRotated = fp.sag > 0 && Math.hypot(sagDir[0], sagDir[1], sagDir[2] + 1) > 1e-5;
    return {
      ...fp,
      nodeIndex: rec.nodeIdx,
      anchorA,
      anchorB,
      dirFrom,
      dirTo,
      ...(sagRotated ? {
        localAnchorA: fp.anchorA,
        localDirFrom: fp.dirFrom,
        localAnchorB: fp.anchorB,
        localDirTo: fp.dirTo,
        sagDir,
        worldRot,
        worldAt,
      } : {}),
    };
  });
}
