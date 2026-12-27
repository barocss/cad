import type { SweepCurvePath } from '@barocss/cad-model/doc';
import { solveFlexPipeCenterline, splitCubicBezierMid, type FlexPipeCubicBezier } from '../flexPipeSolver.js';
import type { BarocadFlexPipeSpec } from '../types.js';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  parseKvArgs,
  parseScalarVec3,
  parseVec3,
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
): { part?: string; pt: [number, number, number] } {
  if (!raw) throw new Error(`${label} requires [x,y,z] or partName[x,y,z]`);
  const trimmed = raw.trim();
  const boundMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*(\[[\s\S]*\])$/);
  if (boundMatch) {
    const [, part, vecRaw] = boundMatch;
    const pt = parseVec3(vecRaw, env, [0, 0, 0], 'length', label);
    return { part, pt };
  }
  const pt = parseVec3(trimmed, env, [0, 0, 0], 'length', label);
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
): boolean {
  const m = text.match(/^flex_pipe\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (!m) return false;
  const [, id, rest] = m;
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

  const fromAnchor = parseFlexAnchor(kv.from, env, 'flex_pipe from');
  const toAnchor = parseFlexAnchor(kv.to, env, 'flex_pipe to');
  const dirFrom = kv.dir_from !== undefined
    ? parseScalarVec3(kv.dir_from, env, [0, 0, 1], 'flex_pipe dir_from')
    : undefined;
  const dirTo = kv.dir_to !== undefined
    ? parseScalarVec3(kv.dir_to, env, [0, 0, -1], 'flex_pipe dir_to')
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
  flexPipesList.push({
    id: fullId,
    nodeIndex: sweepIdx,
    ...(fromAnchor.part ? { partA: fromAnchor.part } : {}),
    anchorA: fromAnchor.pt,
    dirFrom: solved.dirFrom,
    ...(toAnchor.part ? { partB: toAnchor.part } : {}),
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
