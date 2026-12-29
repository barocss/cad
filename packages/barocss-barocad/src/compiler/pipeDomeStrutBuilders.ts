import type { DocPlane, LoopSegment, SweepCurvePath } from '@barocss/cad-model/doc';
import { parsePointListWithAnchors, resolvePointRefOrVec3 } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  axisPlane,
  buildStrutXAxis,
  eulerXYZToMat3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  mat3ToEulerXYZ,
  mulMat3,
  parseAngleVec3,
  parseKvArgs,
  parseStrictBool,
  parseVec2,
  revolvePlaneForAxis,
} from './parseHelpers.js';
import {
  buildFilletedPolylineSweepCurvePath,
  buildHelixSweepCurvePath,
  buildPolylineSweepCurvePath,
  buildSmoothSweepCurvePath,
  resolveImplicitOpenSpline,
} from './pathAndSweepBuilders.js';
import { buildOpenLoopSweepCurvePath } from './sketchCurveChain.js';
import {
  VALID_ARC_COLLAR_KEYS,
  VALID_BELLOWS_KEYS,
  VALID_DOME_KEYS,
  VALID_PIPE_KEYS,
  VALID_STRUT_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SketchRecord,
  type SliceEvaluatorContext,
} from './types.js';

const VALID_BOX_KEYS: ReadonlySet<string> = new Set(['size', 'anchor', 'at', 'rot', 'color', 'material']);
const VALID_CYLINDER_KEYS: ReadonlySet<string> = new Set([
  'r', 'radius', 'd', 'h', 'height', 'depth', 'axis', 'anchor', 'at', 'rot', 'color', 'material',
]);
const VALID_SPHERE_KEYS: ReadonlySet<string> = new Set(['r', 'radius', 'at', 'rot', 'color', 'material']);
const VALID_CONE_KEYS: ReadonlySet<string> = new Set([
  'r1', 'r', 'r2', 'h', 'height', 'axis', 'anchor', 'at', 'rot', 'color', 'material',
]);
const VALID_TORUS_KEYS: ReadonlySet<string> = new Set([
  'R', 'major', 'r', 'minor', 'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_HELIX_KEYS: ReadonlySet<string> = new Set([
  'r', 'R', 'radius', 'pitch', 'p', 'turns', 'n', 'wire', 'wire_r', 'left', 'at', 'rot', 'color', 'material',
]);

function parsePrincipalAxisOpt(raw: string | undefined, construct: string): 'x' | 'y' | 'z' {
  if (raw === undefined) return 'z';
  const cleaned = raw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned === 'x' || cleaned === 'y' || cleaned === 'z') return cleaned;
  throw new Error(`Invalid ${construct} axis "${raw}" (expected x | y | z)`);
}

function parseAnchorOpt(raw: string | undefined, construct: string): 'center' | 'base' {
  if (raw === undefined) return 'center';
  const cleaned = raw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned === 'center' || cleaned === 'base') return cleaned;
  throw new Error(`Invalid ${construct} anchor "${raw}" (expected center | base)`);
}

function assertUniqueBodyId(localBodies: ReadonlyMap<string, BodyRecord>, id: string): void {
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
}

function approxSweepPathLength(path: SweepCurvePath): number {
  const pts = path.controlPoints;
  if (pts.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(
      pts[i][0] - pts[i - 1][0],
      pts[i][1] - pts[i - 1][1],
      pts[i][2] - pts[i - 1][2],
    );
  }
  return total;
}

export function tryEmitPrimitiveOrPipeDomeStrut(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches?: ReadonlyMap<string, SketchRecord>,
): boolean {
  const boxMatch = text.match(/^box\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (boxMatch) {
    const [, id, rest] = boxMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_BOX_KEYS, 'box');
    const [w, d, h] = resolvePointRefOrVec3(kv.size, env, [0, 0, 0], 'length', 'box size');
    if (!Number.isFinite(w) || !Number.isFinite(d) || !Number.isFinite(h) || w <= 0 || d <= 0 || h <= 0) {
      throw new Error('box requires positive size=[w,d,h]');
    }
    const anchor = parseAnchorOpt(kv.anchor, 'box');
    const zStart = anchor === 'base' ? 0 : -h / 2;
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'rectangle',
      min: [-w / 2, -d / 2],
      max: [w / 2, d / 2],
      plane: { origin: [0, 0, zStart], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: h });
    const finalIdx = ctx.applyTransforms(
      extIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'box rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'box at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
    return true;
  }

  const cylMatch = text.match(/^cylinder\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (cylMatch) {
    const [, id, rest] = cylMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CYLINDER_KEYS, 'cylinder');
    const r = kv.r ?? kv.radius
      ? evalLengthExpr((kv.r ?? kv.radius)!, env, 'cylinder radius')
      : kv.d
        ? evalLengthExpr(kv.d, env, 'cylinder diameter') / 2
        : NaN;
    const hRaw = kv.h ?? kv.height ?? kv.depth;
    if (hRaw === undefined) throw new Error('cylinder requires positive r and h');
    const h = evalLengthExpr(hRaw, env, 'cylinder height');
    if (!Number.isFinite(r) || !Number.isFinite(h) || r <= 0 || h <= 0) {
      throw new Error('cylinder requires positive r and h');
    }
    const axis = parsePrincipalAxisOpt(kv.axis, 'cylinder');
    const anchor = parseAnchorOpt(kv.anchor, 'cylinder');
    const origin: [number, number, number] = anchor === 'base'
      ? [0, 0, 0]
      : axis === 'x' ? [-h / 2, 0, 0] : axis === 'y' ? [0, -h / 2, 0] : [0, 0, -h / 2];
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: r,
      plane: axisPlane(axis, origin),
    });
    const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: h });
    const finalIdx = ctx.applyTransforms(
      extIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'cylinder rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'cylinder at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
    return true;
  }

  const sphereMatch = text.match(/^sphere\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (sphereMatch) {
    const [, id, rest] = sphereMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SPHERE_KEYS, 'sphere');
    const rRaw = kv.r ?? kv.radius;
    if (rRaw === undefined) throw new Error('sphere requires positive r');
    const r = evalLengthExpr(rRaw, env, 'sphere radius');
    if (!Number.isFinite(r) || r <= 0) throw new Error('sphere requires positive r');
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [0, r] },
      ],
      plane: revolvePlaneForAxis('z'),
    });
    const revIdx = ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
    const finalIdx = ctx.applyTransforms(
      revIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'sphere rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'sphere at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  const coneMatch = text.match(/^cone\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (coneMatch) {
    const [, id, rest] = coneMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CONE_KEYS, 'cone');
    const r1Raw = kv.r1 ?? kv.r;
    const hRaw = kv.h ?? kv.height;
    if (r1Raw === undefined || hRaw === undefined) {
      throw new Error('cone requires positive r1, h and non-negative r2');
    }
    const r1 = evalLengthExpr(r1Raw, env, 'cone r1');
    const r2 = kv.r2 ? evalLengthExpr(kv.r2, env, 'cone r2') : 0;
    const h = evalLengthExpr(hRaw, env, 'cone height');
    if (!Number.isFinite(r1) || !Number.isFinite(r2) || !Number.isFinite(h) || r1 <= 0 || r2 < 0 || h <= 0) {
      throw new Error('cone requires positive r1, h and non-negative r2');
    }
    const axis = parsePrincipalAxisOpt(kv.axis, 'cone');
    const anchor = parseAnchorOpt(kv.anchor, 'cone');
    const y0 = anchor === 'base' ? 0 : -h / 2;
    const y1 = anchor === 'base' ? h : h / 2;
    const pts: [number, number][] = r2 > 1e-4
      ? [[0, y0], [r1, y0], [r2, y1], [0, y1]]
      : [[0, y0], [r1, y0], [0, y1]];
    const skIdx = ctx.pushNode({ kind: 'sketch', profile: 'polygon', points: pts, plane: revolvePlaneForAxis(axis) });
    const revIdx = ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
    const finalIdx = ctx.applyTransforms(
      revIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'cone rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'cone at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  const torusMatch = text.match(/^torus\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (torusMatch) {
    const [, id, rest] = torusMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_TORUS_KEYS, 'torus');
    const majorRaw = kv.R ?? kv.major;
    const minorRaw = kv.r ?? kv.minor;
    if (majorRaw === undefined || minorRaw === undefined) throw new Error('torus requires 0 < r < R');
    const majorR = evalLengthExpr(majorRaw, env, 'torus R');
    const minorR = evalLengthExpr(minorRaw, env, 'torus r');
    if (!Number.isFinite(majorR) || !Number.isFinite(minorR) || majorR <= 0 || minorR <= 0 || minorR >= majorR) {
      throw new Error('torus requires 0 < r < R');
    }
    const axis = parsePrincipalAxisOpt(kv.axis, 'torus');
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'circle',
      center: [majorR, 0],
      radius: minorR,
      plane: revolvePlaneForAxis(axis),
    });
    const revIdx = ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle: 360 });
    const finalIdx = ctx.applyTransforms(
      revIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'torus rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'torus at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  const strutMatch = text.match(/^strut\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (strutMatch) {
    const [, id, rest] = strutMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_STRUT_KEYS, 'strut');
    if (!kv.from || !kv.to) {
      throw new Error('strut requires from=[x1,y1,z1] and to=[x2,y2,z2]');
    }
    const fromPt = resolvePointRefOrVec3(kv.from, env, [0, 0, 0], 'length', 'strut from', scope);
    const toPt = resolvePointRefOrVec3(kv.to, env, [0, 0, 0], 'length', 'strut to', scope);
    if (
      !Number.isFinite(fromPt[0]) || !Number.isFinite(fromPt[1]) || !Number.isFinite(fromPt[2]) ||
      !Number.isFinite(toPt[0]) || !Number.isFinite(toPt[1]) || !Number.isFinite(toPt[2])
    ) {
      throw new Error('strut from and to coordinates must be finite');
    }
    const dx = toPt[0] - fromPt[0];
    const dy = toPt[1] - fromPt[1];
    const dz = toPt[2] - fromPt[2];
    const length = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(length) || length < 1e-3) {
      throw new Error(`strut length |to - from| must be >= 0.001 mm, got ${length}`);
    }
    const hasR = kv.r !== undefined || kv.radius !== undefined;
    const hasSize = kv.size !== undefined;
    if ((hasR && hasSize) || (!hasR && !hasSize)) {
      throw new Error('strut requires either r=<outerR> or size=[w,h] (not both)');
    }
    const wallRaw = kv.wall ?? kv.t ?? kv.thickness;
    let wall: number | undefined;
    if (wallRaw !== undefined) {
      wall = evalLengthExpr(wallRaw, env, 'strut wall');
      if (!Number.isFinite(wall) || wall <= 0) {
        throw new Error('strut wall must be a positive finite thickness');
      }
    }
    const u: [number, number, number] = [dx / length, dy / length, dz / length];
    const xAxis = buildStrutXAxis(u);
    const strutPlane: DocPlane = { origin: fromPt, normal: u, xAxis };
    let skIdx: number;
    if (hasR) {
      const outerR = evalLengthExpr(kv.r ?? kv.radius ?? '', env, 'strut radius');
      if (!Number.isFinite(outerR) || outerR <= 0) {
        throw new Error('strut requires positive finite outer radius r');
      }
      if (wall !== undefined && wall >= outerR - 0.1) {
        throw new Error(
          `strut wall (${wall} mm) must satisfy 0 < wall < r - 0.1 (${(outerR - 0.1).toFixed(2)} mm)`,
        );
      }
      skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: outerR,
        ...(wall !== undefined
          ? { holes: [[{ kind: 'arc', start: [outerR - wall, 0], center: [0, 0], direction: 'ccw' }]] }
          : {}),
        plane: strutPlane,
      });
    } else {
      const [w, h] = parseVec2(kv.size!, env, 'length', 'strut size');
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        throw new Error('strut size=[w,h] requires positive finite w and h');
      }
      const maxWall = 0.5 * Math.min(w, h) - 0.1;
      if (wall !== undefined && wall >= maxWall) {
        throw new Error(
          `strut wall (${wall} mm) must satisfy 0 < wall < 0.5 * min(w, h) - 0.1 (${maxWall.toFixed(2)} mm)`,
        );
      }
      const hw = w / 2;
      const hh = h / 2;
      skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'rectangle',
        min: [-hw, -hh],
        max: [hw, hh],
        ...(wall !== undefined
          ? {
              holes: [[
                { kind: 'line', start: [-(hw - wall), -(hh - wall)] },
                { kind: 'line', start: [hw - wall, -(hh - wall)] },
                { kind: 'line', start: [hw - wall, hh - wall] },
                { kind: 'line', start: [-(hw - wall), hh - wall] },
              ]],
            }
          : {}),
        plane: strutPlane,
      });
    }
    const extIdx = ctx.pushNode({
      kind: 'extrude',
      sketch: skIdx,
      height: length,
      made: { command: 'strut', values: {} },
    });
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: extIdx, rootIdx: extIdx, color: look.color, material: look.material });
    return true;
  }

  const pipeMatch = text.match(/^pipe\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (pipeMatch) {
    const [, id, rest] = pipeMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_PIPE_KEYS, 'pipe');
    const rRaw = kv.r ?? kv.radius;
    if (rRaw === undefined) throw new Error('pipe requires positive finite outer radius r');
    const outerR = evalLengthExpr(rRaw, env, 'pipe radius');
    if (!Number.isFinite(outerR) || outerR <= 0) {
      throw new Error('pipe requires positive finite outer radius r');
    }
    const pipeWallRaw = kv.wall ?? kv.t ?? kv.thickness;
    let wall: number | undefined;
    if (pipeWallRaw !== undefined) {
      wall = evalLengthExpr(pipeWallRaw, env, 'pipe wall');
      if (!Number.isFinite(wall) || wall <= 0 || wall >= outerR - 0.1) {
        throw new Error(
          `pipe wall (${wall} mm) must satisfy 0 < wall < r - 0.1 (${(outerR - 0.1).toFixed(2)} mm)`,
        );
      }
    }
    const smooth = parseStrictBool(kv.smooth, 'smooth', false);
    const hasCornerR = kv.corner_r !== undefined;
    const hasBendR = kv.bend_r !== undefined;
    if (hasCornerR && hasBendR) {
      throw new Error('pipe cannot specify both corner_r and bend_r');
    }
    let explicitCornerR: number | undefined;
    let explicitBendR: number | undefined;
    if (hasCornerR || hasBendR) {
      const label = hasCornerR ? 'corner_r' : 'bend_r';
      const raw = (hasCornerR ? kv.corner_r : kv.bend_r)!;
      const val = evalLengthExpr(raw, env, `pipe ${label}`);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`pipe ${label} must be a positive finite number, got "${raw}"`);
      }
      if (smooth) {
        throw new Error(`pipe cannot combine smooth=true with ${label}`);
      }
      if (val <= outerR + 1e-3) {
        throw new Error(
          `pipe ${label} (${val} mm) must exceed outer radius r (${outerR} mm) to prevent elbow self-intersection`,
        );
      }
      if (hasCornerR) explicitCornerR = val;
      else explicitBendR = val;
    }
    const { points: points3D } = parsePointListWithAnchors(kv.path, env, 'pipe', true, scope);
    if ((hasCornerR || hasBendR) && points3D.length < 3) {
      throw new Error(`pipe path with ${hasCornerR ? 'corner_r' : 'bend_r'} requires at least 3 points`);
    }
    for (let i = 1; i < points3D.length; i++) {
      const d = Math.hypot(
        points3D[i][0] - points3D[i - 1][0],
        points3D[i][1] - points3D[i - 1][1],
        points3D[i][2] - points3D[i - 1][2],
      );
      if (d <= 1e-6) {
        throw new Error('pipe path requires distinct consecutive points');
      }
    }
    const curvePath: SweepCurvePath = explicitCornerR !== undefined
      ? buildFilletedPolylineSweepCurvePath(points3D, explicitCornerR)
      : explicitBendR !== undefined
        ? buildFilletedPolylineSweepCurvePath(points3D, explicitBendR, {
            clampToSegments: true,
            minBendRadius: outerR + 1e-3,
            label: 'bend_r',
            onCornerClamped: ({ vertexIndex, requestedRadius, appliedRadius }) => {
              ctx.warnings.push(
                `pipe "${id}" bend_r (${requestedRadius} mm) exceeds segment limit at vertex ${vertexIndex}; clamped to ${appliedRadius.toFixed(2)} mm`,
              );
            },
          })
        : smooth
          ? buildSmoothSweepCurvePath(points3D)
          : points3D.length >= 3
            ? buildFilletedPolylineSweepCurvePath(points3D, Number((outerR * 2.2).toPrecision(12)), {
                clampToSegments: true,
                minBendRadius: outerR + 1e-3,
                label: 'bend_r',
              })
            : buildPolylineSweepCurvePath(points3D);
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
    const finalIdx = ctx.applyTransforms(
      sweepIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'pipe rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'pipe at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
    return true;
  }

  const domeMatch = text.match(/^dome\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (domeMatch) {
    const [, id, rest] = domeMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_DOME_KEYS, 'dome');
    const rRaw = kv.r ?? kv.radius;
    if (rRaw === undefined) throw new Error('dome requires positive finite radius r');
    const r = evalLengthExpr(rRaw, env, 'dome radius');
    if (!Number.isFinite(r) || r <= 0) {
      throw new Error('dome requires positive finite radius r');
    }
    const hRaw = kv.h ?? kv.height ?? kv.cap_height ?? kv.rise;
    let h = r;
    if (hRaw !== undefined) {
      h = evalLengthExpr(hRaw, env, 'dome cap height h');
      if (!Number.isFinite(h) || h <= 0 || h > r + 1e-6) {
        throw new Error(`dome h (${h} mm) must satisfy 0 < h <= r (${r.toFixed(2)} mm)`);
      }
      h = Math.min(h, r);
    }
    const isShallowCap = Math.abs(h - r) > 1e-6;
    const sphereR = isShallowCap ? (r * r + h * h) / (2 * h) : r;
    const centerZ = isShallowCap ? h - sphereR : 0;
    const wallRaw = kv.wall ?? kv.t ?? kv.thickness;
    let wall: number | undefined;
    if (wallRaw !== undefined) {
      wall = evalLengthExpr(wallRaw, env, 'dome wall');
      if (!Number.isFinite(wall) || wall <= 0 || wall >= h - 0.1 || wall >= r - 0.2) {
        const limit = Math.min(h - 0.1, r - 0.2);
        throw new Error(
          `dome wall (${wall} mm) must satisfy 0 < wall < ${limit.toFixed(2)} mm`,
        );
      }
      const rInSq = (sphereR - wall) * (sphereR - wall) - centerZ * centerZ;
      if (!(rInSq > 0.04)) {
        throw new Error(`dome wall (${wall} mm) leaves degenerate inner opening at base`);
      }
    }
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'dome angle') : 360;
    if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
      throw new Error('dome angle must be in (0, 360] degrees');
    }
    const domePlane = revolvePlaneForAxis('z');
    const rInBase = wall !== undefined
      ? (isShallowCap ? Math.sqrt((sphereR - wall) * (sphereR - wall) - centerZ * centerZ) : r - wall)
      : 0;
    const segments: LoopSegment[] = wall !== undefined
      ? [
          { kind: 'line', start: [rInBase, 0] },
          { kind: 'arc', start: [r, 0], center: [0, centerZ], direction: 'ccw' },
          { kind: 'line', start: [0, h] },
          { kind: 'arc', start: [0, h - wall], center: [0, centerZ], direction: 'cw' },
        ]
      : [
          { kind: 'line', start: [0, 0] },
          { kind: 'arc', start: [r, 0], center: [0, centerZ], direction: 'ccw' },
          { kind: 'line', start: [0, h] },
        ];
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'loop',
      segments,
      plane: domePlane,
    });
    const revIdx = ctx.pushNode({ kind: 'revolve', sketch: skIdx, axis: 'y', angle });
    const finalIdx = ctx.applyTransforms(
      revIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'dome rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'dome at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  const arcCollarMatch = text.match(/^arc_collar\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (arcCollarMatch) {
    const [, id, rest] = arcCollarMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_ARC_COLLAR_KEYS, 'arc_collar');
    if (kv.r_in === undefined) throw new Error('arc_collar requires r_in=<mm>');
    if (kv.r_out === undefined) throw new Error('arc_collar requires r_out=<mm>');
    const hRaw = kv.h ?? kv.height;
    if (hRaw === undefined) throw new Error('arc_collar requires h=<mm>');
    if (kv.span === undefined) throw new Error('arc_collar requires span=<deg> in (0, 360)');
    const rIn = evalLengthExpr(kv.r_in, env, 'arc_collar r_in');
    const rOut = evalLengthExpr(kv.r_out, env, 'arc_collar r_out');
    const h = evalLengthExpr(hRaw, env, 'arc_collar h');
    const span = evalAngleExpr(kv.span, env, 'arc_collar span');
    const start = kv.start !== undefined ? evalAngleExpr(kv.start, env, 'arc_collar start') : 0;
    if (!Number.isFinite(rIn) || rIn <= 0) {
      throw new Error(`arc_collar r_in must be > 0 mm (got ${kv.r_in})`);
    }
    if (!Number.isFinite(rOut) || rOut <= rIn) {
      throw new Error(`arc_collar r_out (${rOut} mm) must be strictly greater than r_in (${rIn} mm)`);
    }
    if (!Number.isFinite(h) || h <= 0) {
      throw new Error(`arc_collar h must be > 0 mm (got ${hRaw})`);
    }
    if (!Number.isFinite(span) || span <= 0 || span >= 360) {
      throw new Error(`arc_collar span must be strictly in (0, 360) degrees (got ${kv.span})`);
    }
    if (!Number.isFinite(start)) {
      throw new Error(`arc_collar start must be finite degrees (got ${kv.start})`);
    }
    const axis = parsePrincipalAxisOpt(kv.axis, 'arc_collar');
    const userRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'arc_collar rot');
    const userAt = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'arc_collar at', scope);
    const axisRot: [number, number, number] = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
    const baseMat = mulMat3(eulerXYZToMat3(axisRot), eulerXYZToMat3([0, 0, start]));
    const totalRot = mat3ToEulerXYZ(mulMat3(eulerXYZToMat3(userRot), baseMat));
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'rectangle',
      min: [rIn, -h / 2],
      max: [rOut, h / 2],
      plane: revolvePlaneForAxis('z'),
    });
    const revIdx = ctx.pushNode({
      kind: 'revolve',
      sketch: skIdx,
      axis: 'y',
      angle: span,
      made: {
        command: 'arc-collar',
        values: { rIn, rOut, h, span, start, axis },
      },
    });
    const finalIdx = ctx.applyTransforms(revIdx, totalRot, userAt);
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  const bellowsMatch = text.match(/^bellows\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (bellowsMatch) {
    const [, id, rest] = bellowsMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_BELLOWS_KEYS, 'bellows');
    if (kv.r_base === undefined) throw new Error('bellows requires r_base=<mm>');
    if (kv.r_tip === undefined) throw new Error('bellows requires r_tip=<mm>');
    if (kv.ribs === undefined) throw new Error('bellows requires integer ribs in [1, 32]');
    const hasPath = kv.path !== undefined;
    if (!hasPath && kv.length === undefined) throw new Error('bellows requires length=<mm> or path=<sketchId>');
    if (hasPath && kv.length !== undefined) {
      throw new Error('bellows cannot combine path=<sketchId> with length= (length follows the path)');
    }
    if (hasPath && kv.axis !== undefined) {
      throw new Error('bellows cannot combine path=<sketchId> with axis= (orientation follows the path)');
    }
    const rBase = evalLengthExpr(kv.r_base, env, 'bellows r_base');
    const rTip = evalLengthExpr(kv.r_tip, env, 'bellows r_tip');
    const ribsRaw = evalScalarExpr(kv.ribs, env, 'bellows ribs');
    if (!Number.isFinite(rBase) || rBase <= 0) {
      throw new Error(`bellows r_base must be > 0 mm (got ${kv.r_base})`);
    }
    if (!Number.isFinite(rTip) || rTip <= 0) {
      throw new Error(`bellows r_tip must be > 0 mm (got ${kv.r_tip})`);
    }
    if (!Number.isFinite(ribsRaw) || !Number.isInteger(ribsRaw) || ribsRaw < 1 || ribsRaw > 32) {
      throw new Error(`bellows ribs must be an integer in [1, 32] (got ${kv.ribs})`);
    }
    const ribs = ribsRaw;

    let curvedPath: SweepCurvePath | undefined;
    if (hasPath) {
      const pathId = kv.path.trim().replace(/^["']|["']$/g, '');
      const pathSk = sketches?.get(pathId);
      if (!pathSk) throw new Error(`Unknown path sketch "${pathId}" in bellows`);
      const implicitOpenSpline = !pathSk.splineSweepPath ? resolveImplicitOpenSpline(pathSk) : null;
      const effectiveSplinePath = pathSk.splineSweepPath ?? implicitOpenSpline?.openSweepPath;
      const openLoopProfile =
        !effectiveSplinePath
        && pathSk.profileNode.profile === 'loop'
        && pathSk.profileNode.closed === false
        && pathSk.profileNode.segments.length >= 1
          ? pathSk.profileNode
          : undefined;
      if (!openLoopProfile && !effectiveSplinePath && (!pathSk.isPath || !pathSk.pathPoints3D || pathSk.pathPoints3D.length < 2)) {
        throw new Error(`bellows path "${pathId}" must be a sketch containing a path or open spline/curve chain`);
      }
      const maxOuterR = Math.max(rBase, rTip);
      if (openLoopProfile) {
        curvedPath = buildOpenLoopSweepCurvePath(openLoopProfile, pathSk.plane);
      } else if (effectiveSplinePath) {
        curvedPath = effectiveSplinePath;
      } else if (pathSk.pathCornerR !== undefined) {
        if (pathSk.pathCornerR > maxOuterR + 1e-3) {
          curvedPath = buildFilletedPolylineSweepCurvePath(pathSk.pathPoints3D!, pathSk.pathCornerR);
        } else {
          // Requested corner_r <= outer radius would self-intersect on the inside of the bend;
          // expand corner_r gently along the same polyline legs (or fall back to smooth centerline).
          const targetR = Math.max(pathSk.pathCornerR, maxOuterR * 1.25);
          let minAppliedR = targetR;
          let expanded: SweepCurvePath | undefined;
          try {
            expanded = buildFilletedPolylineSweepCurvePath(pathSk.pathPoints3D!, targetR, {
              clampToSegments: true,
              onCornerClamped: ({ appliedRadius }) => {
                if (appliedRadius < minAppliedR) minAppliedR = appliedRadius;
              },
            });
          } catch {
            expanded = undefined;
          }
          if (expanded && minAppliedR > maxOuterR + 0.05) {
            curvedPath = expanded;
            ctx.warnings.push(
              `bellows "${id}": path corner_r (${pathSk.pathCornerR} mm) clamped to ${Number(minAppliedR.toFixed(2))} mm to clear outer radius (${maxOuterR} mm)`,
            );
          } else {
            curvedPath = buildSmoothSweepCurvePath(pathSk.pathPoints3D!);
            ctx.warnings.push(
              `bellows "${id}": path corner_r (${pathSk.pathCornerR} mm) clamped to smooth centerline to clear outer radius (${maxOuterR} mm)`,
            );
          }
        }
      } else {
        curvedPath = pathSk.pathPoints3D!.length === 2
          ? buildPolylineSweepCurvePath(pathSk.pathPoints3D!)
          : buildSmoothSweepCurvePath(pathSk.pathPoints3D!);
      }
    }

    const length = curvedPath
      ? approxSweepPathLength(curvedPath)
      : evalLengthExpr(kv.length!, env, 'bellows length');
    if (!Number.isFinite(length) || length <= 0) {
      throw new Error(`bellows length must be > 0 mm (got ${kv.length ?? length})`);
    }
    let wall: number | undefined;
    if (kv.wall !== undefined) {
      wall = evalLengthExpr(kv.wall, env, 'bellows wall');
      if (!Number.isFinite(wall) || wall <= 0) {
        throw new Error(`bellows wall must be > 0 mm (got ${kv.wall})`);
      }
    }
    const minR = Math.min(rBase, rTip);
    const cuff = Math.min(length * 0.1, (length / (ribs + 2)) * 0.6);
    const pleatLen = length - 2 * cuff;
    const pitch = pleatLen / ribs;
    let amplitude: number;
    if (kv.amplitude !== undefined) {
      amplitude = evalLengthExpr(kv.amplitude, env, 'bellows amplitude');
      if (!Number.isFinite(amplitude) || amplitude < 0) {
        throw new Error(`bellows amplitude must be >= 0 mm (got ${kv.amplitude})`);
      }
    } else {
      const rawDefault = Math.min(0.18 * minR, 0.35 * pitch);
      const safeCap = wall !== undefined ? Math.max(0, (minR - wall) * 0.45) : minR * 0.45;
      amplitude = Math.min(rawDefault, safeCap);
    }
    const minInnerR = minR - amplitude - (wall ?? 0);
    if (!Number.isFinite(minInnerR) || minInnerR <= 0) {
      throw new Error(
        wall !== undefined
          ? `bellows wall (${wall} mm) and amplitude (${amplitude} mm) cross the spin axis (min inner radius ${minInnerR.toFixed(3)} mm <= 0)`
          : `bellows amplitude (${amplitude} mm) crosses the spin axis (min valley radius ${minInnerR.toFixed(3)} mm <= 0)`,
      );
    }
    const profileRaw = kv.profile !== undefined
      ? kv.profile.trim().replace(/^["']|["']$/g, '').toLowerCase()
      : 'sharp';
    if (profileRaw !== 'sharp' && profileRaw !== 'round') {
      throw new Error(`bellows profile must be sharp | round (got ${kv.profile})`);
    }
    const profile: 'sharp' | 'round' = profileRaw;
    const userRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'bellows rot');
    const userAt = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'bellows at', scope);

    if (curvedPath) {
      const innerR = wall !== undefined ? rBase - wall : undefined;
      const skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: rBase,
        ...(innerR !== undefined
          ? { holes: [[{ kind: 'arc', start: [innerR, 0], center: [0, 0], direction: 'ccw' }]] }
          : {}),
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      const sweepIdx = ctx.pushNode({
        kind: 'sweep-curve',
        sketch: skIdx,
        name: id,
        path: curvedPath,
        corrugation: {
          rBase,
          rTip,
          ribs,
          amplitude,
          ...(wall !== undefined ? { wall } : {}),
          ...(profile === 'round' ? { profile } : {}),
        },
        made: {
          command: 'bellows',
          values: {
            rBase,
            rTip,
            ribs,
            ...(wall !== undefined ? { wall } : {}),
            amplitude,
            ...(profile === 'round' ? { profile } : {}),
          },
        },
      });
      const finalIdx = ctx.applyTransforms(sweepIdx, userRot, userAt);
      const look = ctx.resolveAppearance(kv, scope);
      localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
      return true;
    }

    const axis = parsePrincipalAxisOpt(kv.axis, 'bellows');
    const axisRot: [number, number, number] = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
    const totalRot = mat3ToEulerXYZ(mulMat3(eulerXYZToMat3(userRot), eulerXYZToMat3(axisRot)));

    const outer: [number, number][] = [[rBase, 0], [rBase, cuff]];
    if (profile === 'round' && amplitude > 0) {
      // Bold rounded-crest accordion ribs peaking on the taper envelope with deep V-valleys between ribs.
      const segsPerRib = ribs <= 12 ? 8 : 6;
      const totalSegs = ribs * segsPerRib;
      for (let step = 1; step < totalSegs; step++) {
        const ribPos = (step % segsPerRib) / segsPerRib;
        const s = 1 - 2 * Math.abs(ribPos - 0.5);
        const t = step / totalSegs;
        const rEnv = rBase + (rTip - rBase) * t;
        const r = rEnv - amplitude * (1 - Math.cos(s * Math.PI * 0.5));
        outer.push([r, cuff + t * pleatLen]);
      }
    } else if (amplitude > 0) {
      for (let i = 0; i < ribs; i++) {
        const tV = (i + 0.5) / ribs;
        const rV = rBase + (rTip - rBase) * tV - amplitude;
        outer.push([rV, cuff + (i + 0.5) * pitch]);
        if (i < ribs - 1) {
          const tC = (i + 1) / ribs;
          const rC = rBase + (rTip - rBase) * tC;
          outer.push([rC, cuff + (i + 1) * pitch]);
        }
      }
    }
    outer.push([rTip, length - cuff], [rTip, length]);

    const points: [number, number][] = wall !== undefined
      ? [...outer, ...[...outer].reverse().map(([r, z]): [number, number] => [r - wall!, z])]
      : [[0, 0], ...outer, [0, length]];

    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'polygon',
      points,
      plane: revolvePlaneForAxis('z'),
    });
    const revIdx = ctx.pushNode({
      kind: 'revolve',
      sketch: skIdx,
      axis: 'y',
      angle: 360,
      made: {
        command: 'bellows',
        values: {
          rBase,
          rTip,
          ribs,
          length,
          ...(wall !== undefined ? { wall } : {}),
          amplitude,
          ...(profile === 'round' ? { profile } : {}),
          axis,
        },
      },
    });
    const finalIdx = ctx.applyTransforms(revIdx, totalRot, userAt);
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  const helixMatch = text.match(/^helix\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (helixMatch) {
    const [, id, rest] = helixMatch;
    assertUniqueBodyId(localBodies, id);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_HELIX_KEYS, 'helix');
    const majorRaw = kv.r ?? kv.R ?? kv.radius;
    const pitchRaw = kv.pitch ?? kv.p;
    const turnsRaw = kv.turns ?? kv.n;
    const wireRaw = kv.wire ?? kv.wire_r;
    if (majorRaw === undefined || pitchRaw === undefined || turnsRaw === undefined || wireRaw === undefined) {
      throw new Error('helix requires finite r, pitch, turns, and wire');
    }
    const majorR = evalLengthExpr(majorRaw, env, 'helix radius');
    const pitch = evalLengthExpr(pitchRaw, env, 'helix pitch');
    const turns = evalScalarExpr(turnsRaw, env, 'helix turns');
    const wireR = evalLengthExpr(wireRaw, env, 'helix wire');
    if (
      !Number.isFinite(majorR) ||
      !Number.isFinite(pitch) ||
      !Number.isFinite(turns) ||
      !Number.isFinite(wireR)
    ) {
      throw new Error('helix requires finite r, pitch, turns, and wire');
    }
    if (wireR <= 0) throw new Error('helix requires positive wire radius');
    if (turns <= 0) throw new Error('helix requires positive turns');
    if (turns > 50) {
      throw new Error(
        `helix turns must not exceed 50 (requested ${turns}, limit 50; split into shorter helix segments or reduce turns)`,
      );
    }
    if (majorR <= wireR) {
      throw new Error(`helix major radius r (${majorR}) must be strictly greater than wire radius (${wireR})`);
    }
    if (pitch <= wireR * 2 * 1.02) {
      throw new Error(
        `helix pitch (${pitch}) must exceed 2.04 * wire (${(wireR * 2.04).toFixed(3)}) to prevent adjacent coil self-intersection`,
      );
    }
    const left = parseStrictBool(kv.left, 'left', false);
    const helixPath = buildHelixSweepCurvePath(majorR, pitch, turns, left, 6);
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: wireR,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const sweepIdx = ctx.pushNode({
      kind: 'sweep-curve',
      sketch: skIdx,
      name: id,
      path: helixPath,
    });
    const finalIdx = ctx.applyTransforms(
      sweepIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'helix rot'),
      resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'helix at', scope),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
    return true;
  }

  return false;
}
