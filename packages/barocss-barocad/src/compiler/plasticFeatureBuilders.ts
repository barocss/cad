import { unprojectEnclosureUVToWorld } from '../sharedHelpers.js';
import { finalizeModifierBody as finalizePlasticModifier, pushDifference, pushUnion } from './builderSharedHelpers.js';
import type { ModelNode } from '@barocss/cad-model/doc';
import { assertCommandSpecKeys } from './commandSpec.js';
import { emitHollowFillStatement } from './hollowFillBuilder.js';
import {
  assertAllowedKvKeys,
  cross3,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  parseKvArgs,
  parseQuotedString,
  parseScalarVec3,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceBody, SliceEvaluatorContext } from './types.js';

const DIR_VECTORS: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  floor: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

const VALID_VENT_KEYS: ReadonlySet<string> = new Set([
  'pattern', 'w', 'width', 'h', 'height', 'count', 'rib_w', 'spar_w', 'slot_w', 'rim', 'depth', 'angle', 'at', 'face', 'as',
]);

function splitTargetAndAsAlias(
  rawHeader: string,
  construct: string,
): { targetId: string; aliasId: string; rest: string } {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) {
    throw new Error(`${construct} requires a target body identifier`);
  }
  const targetId = m[1];
  let rest = m[2].trim();
  let aliasId = targetId;
  const asTrailing = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) {
    aliasId = asTrailing[1];
    rest = rest.slice(0, asTrailing.index).trim();
  }
  return { targetId, aliasId, rest };
}

function parseOptionalAsId(
  kv: Record<string, string>,
  fallbackAlias: string,
  targetId: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && fallbackAlias !== targetId) {
    throw new Error('Specify alias either with trailing "as <id>" or "as=<id>", not both');
  }
  const rawAs = kv.as !== undefined ? (parseQuotedString(kv.as) ?? kv.as).trim() : fallbackAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawAs)) {
    throw new Error(`Invalid alias identifier "${rawAs}"`);
  }
  if (rawAs !== targetId && localBodies.has(rawAs)) {
    throw new Error(`Duplicate body identifier "${rawAs}" in the same scope`);
  }
  return rawAs;
}

function parsePoint2Or3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): { pt: [number, number, number]; hasZ: boolean } {
  if (!raw) throw new Error(`${label} requires [x, y] or [x, y, z]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [x, y] or [x, y, z])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length === 2) {
    const x = evalLengthExpr(parts[0].trim(), env, `${label} x`);
    const y = evalLengthExpr(parts[1].trim(), env, `${label} y`);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`${label} must be finite`);
    return { pt: [x, y, 0], hasZ: false };
  }
  if (parts.length === 3) {
    const v = parseVec3(raw, env, [0, 0, 0], 'length', label);
    return { pt: v, hasZ: true };
  }
  throw new Error(`Invalid ${label} "${raw}" (expected 2 or 3 coordinates)`);
}

function faceCentroid(body: SliceBody, faceIdx: number): [number, number, number] {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (let v = 0; v < fids.length; v++) {
    if (fids[v] !== faceIdx) continue;
    sx += pos[v * 3];
    sy += pos[v * 3 + 1];
    sz += pos[v * 3 + 2];
    count++;
  }
  if (count === 0) return [0, 0, 0];
  return [sx / count, sy / count, sz / count];
}

interface ResolvedPlanarFace {
  readonly name: string;
  readonly normal: readonly [number, number, number];
  readonly centroid: readonly [number, number, number];
}

function resolvePlanarFace(
  body: SliceBody,
  faceOptRaw: string | undefined,
  defaultDir: string,
  preferExtreme: 'outer' | 'inner',
  worldAt: readonly [number, number, number] | undefined,
  construct: string,
): ResolvedPlanarFace {
  const rawToken = (parseQuotedString(faceOptRaw) ?? faceOptRaw ?? defaultDir).trim();
  const tokenLower = rawToken.toLowerCase();
  const dirVec = DIR_VECTORS[tokenLower];

  if (!dirVec) {
    let matchIdx = body.mesh.faces.findIndex((f) => f.kind === 'plane' && f.normal && f.name === rawToken);
    if (matchIdx < 0) {
      const structKey = (nm: string): string => nm.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
      const targetKey = structKey(rawToken);
      const uniqueBases = new Map<string, number>();
      for (let idx = 0; idx < body.mesh.faces.length; idx++) {
        const f = body.mesh.faces[idx];
        if (f.kind !== 'plane' || !f.normal || !f.name) continue;
        if (structKey(f.name) === targetKey) {
          const base = f.name.replace(/#\d+$/, '');
          if (!uniqueBases.has(base)) uniqueBases.set(base, idx);
        }
      }
      if (uniqueBases.size === 1) matchIdx = [...uniqueBases.values()][0];
    }
    if (matchIdx < 0) {
      throw new Error(`${construct} could not find planar face "${rawToken}" on target solid`);
    }
    const exact = body.mesh.faces[matchIdx];
    return {
      name: exact.name!,
      normal: exact.normal!,
      centroid: faceCentroid(body, matchIdx),
    };
  }

  const effectiveExtreme = tokenLower === 'floor' ? 'inner' : preferExtreme;
  const candidates: { name: string; normal: readonly [number, number, number]; centroid: [number, number, number]; proj: number }[] = [];
  for (let idx = 0; idx < body.mesh.faces.length; idx++) {
    const f = body.mesh.faces[idx];
    if (f.kind !== 'plane' || !f.name || !f.normal) continue;
    if (dot3(f.normal, dirVec) < 0.99) continue;
    const centroid = faceCentroid(body, idx);
    candidates.push({ name: f.name, normal: f.normal, centroid, proj: dot3(centroid, dirVec) });
  }
  if (candidates.length === 0) {
    throw new Error(`${construct} could not find a planar "${tokenLower}" face on target solid`);
  }

  if (worldAt && candidates.length > 1) {
    const targetProj = dot3(worldAt, dirVec);
    let best = candidates[0];
    let bestDist = Math.abs(best.proj - targetProj);
    for (let i = 1; i < candidates.length; i++) {
      const d = Math.abs(candidates[i].proj - targetProj);
      if (d < bestDist - 1e-5) {
        best = candidates[i];
        bestDist = d;
      }
    }
    return best;
  }

  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (effectiveExtreme === 'outer' ? candidates[i].proj > best.proj : candidates[i].proj < best.proj) {
      best = candidates[i];
    }
  }
  return best;
}

/** Projects a world 3D point onto the exact `resolveEnclosureFaceFrame` 2D `(u, v)` basis. */
function projectWorldToEnclosureUV(
  world: readonly [number, number, number],
  normal: readonly [number, number, number],
): [number, number] {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (az >= 1 - 1e-6) return [world[0], world[1]];
  if (ax >= 1 - 1e-6) return [world[1], world[2]];
  if (ay >= 1 - 1e-6) return [world[0], world[2]];
  const h = Math.hypot(normal[0], normal[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
  const vAxis: [number, number, number] = [
    normal[1] * uAxis[2] - normal[2] * uAxis[1],
    normal[2] * uAxis[0] - normal[0] * uAxis[2],
    normal[0] * uAxis[1] - normal[1] * uAxis[0],
  ];
  return [dot3(world, uAxis), dot3(world, vAxis)];
}

function computeEnclosureFaceBasis(normal: readonly [number, number, number]): {
  uAxis: [number, number, number];
  vAxis: [number, number, number];
  vSign: 1 | -1;
} {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  let uAxis: [number, number, number];
  let vAxis: [number, number, number];
  if (az >= 1 - 1e-6) {
    uAxis = [1, 0, 0];
    vAxis = [0, 1, 0];
  } else if (ax >= 1 - 1e-6) {
    uAxis = [0, 1, 0];
    vAxis = [0, 0, 1];
  } else if (ay >= 1 - 1e-6) {
    uAxis = [1, 0, 0];
    vAxis = [0, 0, 1];
  } else {
    const h = Math.hypot(normal[0], normal[1]);
    uAxis = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
    vAxis = normalize3(cross3(normal, uAxis));
  }
  const basisY = cross3(normal, uAxis);
  const vSign: 1 | -1 = dot3(vAxis, basisY) >= 0 ? 1 : -1;
  return { uAxis, vAxis, vSign };
}

function computeFaceAndBodyUVBounds(
  body: SliceBody,
  face: ResolvedPlanarFace,
): {
  minU: number; maxU: number;
  minV: number; maxV: number;
  bodyMinU: number; bodyMaxU: number;
  bodyMinV: number; bodyMaxV: number;
  bodyMinN: number; bodyMaxN: number;
} {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  const baseName = face.name.split('#')[0];
  const matchedFaces = new Set<number>();
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const f = body.mesh.faces[i];
    if (f.kind === 'plane' && f.name && (f.name === face.name || f.name.split('#')[0] === baseName)) {
      if (!f.normal || dot3(f.normal, face.normal) > 1 - 1e-6) {
        matchedFaces.add(i);
      }
    }
  }
  let minU = Infinity; let maxU = -Infinity;
  let minV = Infinity; let maxV = -Infinity;
  let bodyMinU = Infinity; let bodyMaxU = -Infinity;
  let bodyMinV = Infinity; let bodyMaxV = -Infinity;
  let bodyMinN = Infinity; let bodyMaxN = -Infinity;
  const vertCount = Math.floor(pos.length / 3);
  for (let v = 0; v < vertCount; v++) {
    const wp: [number, number, number] = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
    const [u, vv] = projectWorldToEnclosureUV(wp, face.normal);
    const pn = dot3(wp, face.normal);
    if (u < bodyMinU) bodyMinU = u; if (u > bodyMaxU) bodyMaxU = u;
    if (vv < bodyMinV) bodyMinV = vv; if (vv > bodyMaxV) bodyMaxV = vv;
    if (pn < bodyMinN) bodyMinN = pn; if (pn > bodyMaxN) bodyMaxN = pn;
    if (matchedFaces.has(fids[v])) {
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (vv < minV) minV = vv; if (vv > maxV) maxV = vv;
    }
  }
  return { minU, maxU, minV, maxV, bodyMinU, bodyMaxU, bodyMinV, bodyMaxV, bodyMinN, bodyMaxN };
}

function ensureCCW2D(pts: [number, number][]): [number, number][] {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    area2 += x0 * y1 - x1 * y0;
  }
  return area2 < 0 ? [...pts].reverse() : pts;
}

type CornerLoopSegment = Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>['segments'][number];

function emitCornerBossBridgesAndBore(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  makeBossNode: (parentNodeIdx: number) => Extract<ModelNode, { kind: 'mounting-boss' }>,
  ribCount: number,
  body: SliceBody,
  face: ResolvedPlanarFace,
  uv: readonly [number, number],
  outerRadius: number,
  height: number,
  holeD: number,
  holeDepth: number | undefined,
): number {
  const [bx, by] = uv;
  const bounds = computeFaceAndBodyUVBounds(body, face);
  if (
    !Number.isFinite(bounds.minU) || !Number.isFinite(bounds.maxU) ||
    !Number.isFinite(bounds.minV) || !Number.isFinite(bounds.maxV)
  ) {
    throw new Error(`boss style=corner could not determine host face bounds on "${face.name}"`);
  }
  if (
    bx < bounds.minU - 1e-3 || bx > bounds.maxU + 1e-3 ||
    by < bounds.minV - 1e-3 || by > bounds.maxV + 1e-3
  ) {
    throw new Error(`boss style=corner at=[${bx}, ${by}] lies outside host face bounds`);
  }

  const wallU = (bx - bounds.minU) <= (bounds.maxU - bx) ? bounds.minU : bounds.maxU;
  const dirU: 1 | -1 = wallU === bounds.minU ? -1 : 1;
  const wallV = (by - bounds.minV) <= (bounds.maxV - by) ? bounds.minV : bounds.maxV;
  const dirV: 1 | -1 = wallV === bounds.minV ? -1 : 1;

  const wallGapU = dirU > 0 ? bounds.bodyMaxU - wallU : wallU - bounds.bodyMinU;
  const wallGapV = dirV > 0 ? bounds.bodyMaxV - wallV : wallV - bounds.bodyMinV;
  const overlapU = wallGapU > 1e-3 ? Math.min(0.25, wallGapU * 0.25) : 0;
  const overlapV = wallGapV > 1e-3 ? Math.min(0.25, wallGapV * 0.25) : 0;
  const endU = wallU + dirU * overlapU;
  const endV = wallV + dirV * overlapV;
  const endDu = dirU * (endU - bx);
  const endDv = dirV * (endV - by);
  const wallDu = dirU * (wallU - bx);
  const wallDv = dirV * (wallV - by);

  const n = face.normal;
  const faceN = dot3(face.centroid, n);
  const floorThickness = faceN - bounds.bodyMinN;
  const embed = floorThickness > 1e-3 ? Math.min(0.25, floorThickness * 0.25) : 0;
  const baseN = faceN - embed;
  const totalH = height + embed;
  const { uAxis, vSign } = computeEnclosureFaceBasis(n);
  const bridgePlane = {
    origin: [n[0] * baseN, n[1] * baseN, n[2] * baseN] as [number, number, number],
    normal: [n[0], n[1], n[2]] as [number, number, number],
    xAxis: [uAxis[0], uAxis[1], uAxis[2]] as [number, number, number],
  };

  const toSk = (u: number, v: number): [number, number] => [u, v * vSign];
  const pushExtrudedPoly = (ptsUV: [number, number][]): number => {
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'polygon',
      points: ensureCCW2D(ptsUV.map(([u, v]) => toSk(u, v))),
      plane: bridgePlane,
    });
    return ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: totalH });
  };

  const effEndU = endDu >= outerRadius
    ? endU
    : (dirU > 0
        ? Math.min(bounds.bodyMaxU - Math.min(0.05, Math.max(0, wallGapU * 0.5)), bx + outerRadius)
        : Math.max(bounds.bodyMinU + Math.min(0.05, Math.max(0, wallGapU * 0.5)), bx - outerRadius));
  const effEndV = endDv >= outerRadius
    ? endV
    : (dirV > 0
        ? Math.min(bounds.bodyMaxV - Math.min(0.05, Math.max(0, wallGapV * 0.5)), by + outerRadius)
        : Math.max(bounds.bodyMinV + Math.min(0.05, Math.max(0, wallGapV * 0.5)), by - outerRadius));
  const effEndDu = dirU * (effEndU - bx);
  const effEndDv = dirV * (effEndV - by);

  let currentIdx: number;
  // #6462: When ribCount === 0 and the corner web covers the full boss radius toward both walls,
  // emit a single unified 2D loop (exact 90° quarter-circle outer arc + embedded wall webs) so no
  // standalone cylinder ever touches an inner wall or bridge along a non-manifold tangent line.
  if (ribCount === 0 && effEndDu >= outerRadius - 1e-6 && effEndDv >= outerRadius - 1e-6) {
    const hasOpenCornerNotch = wallDu > outerRadius + 1e-3 && wallDv > outerRadius + 1e-3;
    const rawPolyUV: [number, number][] = hasOpenCornerNotch
      ? [
          [bx - dirU * outerRadius, by],
          [bx - dirU * outerRadius, effEndV],
          [bx + dirU * outerRadius, effEndV],
          [bx + dirU * outerRadius, by + dirV * outerRadius],
          [effEndU, by + dirV * outerRadius],
          [effEndU, by - dirV * outerRadius],
          [bx, by - dirV * outerRadius],
        ]
      : [
          [bx - dirU * outerRadius, by],
          [bx - dirU * outerRadius, effEndV],
          [effEndU, effEndV],
          [effEndU, by - dirV * outerRadius],
          [bx, by - dirV * outerRadius],
        ];
    const cSk = toSk(bx, by);
    const midSk = toSk(
      bx - dirU * outerRadius * Math.SQRT1_2,
      by - dirV * outerRadius * Math.SQRT1_2,
    );
    let polySk = rawPolyUV.map(([u, v]) => toSk(u, v));
    const lastSk = polySk[polySk.length - 1];
    const arcCross = (lastSk[0] - cSk[0]) * (midSk[1] - cSk[1]) - (lastSk[1] - cSk[1]) * (midSk[0] - cSk[0]);
    if (arcCross < 0) {
      polySk = [...polySk].reverse();
    }
    const segments: CornerLoopSegment[] = [];
    for (let k = 0; k < polySk.length - 1; k++) {
      segments.push({ kind: 'line', start: polySk[k], end: polySk[k + 1] });
    }
    segments.push({
      kind: 'arc',
      start: polySk[polySk.length - 1],
      end: polySk[0],
      center: cSk,
      direction: 'ccw',
    });
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'loop',
      segments,
      plane: bridgePlane,
    });
    const cornerBossSolidIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: totalH });
    currentIdx = pushUnion(ctx, targetNodeIdx, cornerBossSolidIdx);
  } else {
    // Detached/ribbed or narrow-wall fallback: union wall bridge(s) BEFORE mounting-boss when tangent to walls.
    const tangentToWall = wallDu <= outerRadius + 1e-3 || wallDv <= outerRadius + 1e-3;
    const pushBridgesOnto = (baseIdx: number): number => {
      let accIdx = baseIdx;
      if (endDu > outerRadius + 1e-4 && endDv > outerRadius + 1e-4) {
        const lPolyUV: [number, number][] = tangentToWall
          ? [
              [bx - dirU * outerRadius, by],
              [bx - dirU * outerRadius, endV],
              [endU, endV],
              [endU, by - dirV * outerRadius],
              [bx, by - dirV * outerRadius],
              [bx, by],
            ]
          : [
              [bx - dirU * outerRadius, by],
              [bx - dirU * outerRadius, endV],
              [bx + dirU * outerRadius, endV],
              [bx + dirU * outerRadius, by + dirV * outerRadius],
              [endU, by + dirV * outerRadius],
              [endU, by - dirV * outerRadius],
              [bx, by - dirV * outerRadius],
              [bx, by],
            ];
        accIdx = pushUnion(ctx, accIdx, pushExtrudedPoly(lPolyUV));
      } else {
        if (endDu > 1e-4) {
          const uMin = Math.min(bx, endU);
          const uMax = Math.max(bx, endU);
          accIdx = pushUnion(ctx, accIdx, pushExtrudedPoly([
            [uMin, by - outerRadius],
            [uMax, by - outerRadius],
            [uMax, by + outerRadius],
            [uMin, by + outerRadius],
          ]));
        }
        if (endDv > 1e-4) {
          const vMin = Math.min(by, endV);
          const vMax = Math.max(by, endV);
          accIdx = pushUnion(ctx, accIdx, pushExtrudedPoly([
            [bx - outerRadius, vMin],
            [bx + outerRadius, vMin],
            [bx + outerRadius, vMax],
            [bx - outerRadius, vMax],
          ]));
        }
      }
      return accIdx;
    };
    if (tangentToWall) {
      const bridgedTargetIdx = pushBridgesOnto(targetNodeIdx);
      currentIdx = ctx.pushNode(makeBossNode(bridgedTargetIdx));
    } else {
      const bossIdx = ctx.pushNode(makeBossNode(targetNodeIdx));
      currentIdx = pushBridgesOnto(bossIdx);
    }
  }

  if (holeD > 0) {
    const boreDepth = holeDepth !== undefined ? holeDepth : height;
    const boreStartN = faceN + height - boreDepth;
    const boreSkIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'circle',
      center: toSk(bx, by),
      radius: holeD / 2,
      plane: {
        origin: [n[0] * boreStartN, n[1] * boreStartN, n[2] * boreStartN],
        normal: [n[0], n[1], n[2]],
        xAxis: [uAxis[0], uAxis[1], uAxis[2]],
      },
    });
    const boreIdx = ctx.pushNode({ kind: 'extrude', sketch: boreSkIdx, height: boreDepth + 0.05 });
    currentIdx = pushDifference(ctx, currentIdx, boreIdx);
  }

  return currentIdx;
}

function orientedRibAabb(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  t: number,
  h: number,
  normal: readonly [number, number, number],
): { min: [number, number, number]; max: [number, number, number] } {
  const seg: [number, number, number] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const u = normalize3(seg);
  const v = cross3(normal, u);
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  for (const base of [from, to]) {
    for (const sv of [-t / 2, t / 2]) {
      for (const sh of [0, h]) {
        const px = base[0] + sv * v[0] + sh * normal[0];
        const py = base[1] + sv * v[1] + sh * normal[1];
        const pz = base[2] + sv * v[2] + sh * normal[2];
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      }
    }
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

export function tryEmitPlasticFeatureStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  scope: GeometryScopeSpec = { instanceAt: [0, 0, 0], instanceRot: [0, 0, 0] },
): boolean {
  let m: RegExpMatchArray | null;

  if ((m = text.match(/^hollow_fill\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    emitHollowFillStatement(m[1], m[2], env, ctx, localBodies, scope);
    return true;
  }

  if ((m = text.match(/^rib\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'rib');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in rib`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'rib');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const p1 = parsePoint2Or3(kv.from, env, 'rib from');
    const p2 = parsePoint2Or3(kv.to, env, 'rib to');
    if (p1.hasZ !== p2.hasZ) {
      throw new Error('rib from and to must both be 2D [x, y] or both be 3D [x, y, z]');
    }
    const tRaw = kv.t ?? kv.thickness;
    if (tRaw === undefined) throw new Error('rib requires thickness t=<mm>');
    const t = evalLengthExpr(tRaw, env, 'rib t');
    if (!Number.isFinite(t) || t <= 0) throw new Error('rib requires positive thickness t=<mm>');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for rib: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'floor', 'inner', p1.hasZ ? p1.pt : undefined, 'rib');
    let normal: [number, number, number];
    if (kv.dir !== undefined) {
      const rawDir = parseScalarVec3(kv.dir, env, [0, 0, 1], 'rib dir');
      const dLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
      if (!Number.isFinite(dLen) || dLen < 1e-9) {
        throw new Error('rib dir must be a non-zero finite 3D vector');
      }
      normal = normalize3(rawDir);
    } else {
      normal = [face.normal[0], face.normal[1], face.normal[2]];
    }
    const isHorizontal = Math.abs(normal[2]) >= 0.99;
    if (kv.at_z !== undefined && (!isHorizontal || p1.hasZ)) {
      throw new Error('rib at_z is only valid for 2D horizontal ribs');
    }
    let worldFrom: [number, number, number];
    let worldTo: [number, number, number];
    if (p1.hasZ) {
      worldFrom = [p1.pt[0], p1.pt[1], p1.pt[2]];
      worldTo = [p2.pt[0], p2.pt[1], p2.pt[2]];
    } else if (isHorizontal) {
      const zBase = kv.at_z !== undefined ? evalLengthExpr(kv.at_z, env, 'rib at_z') : face.centroid[2];
      worldFrom = [p1.pt[0], p1.pt[1], zBase];
      worldTo = [p2.pt[0], p2.pt[1], zBase];
    } else {
      worldFrom = unprojectEnclosureUVToWorld([p1.pt[0], p1.pt[1]], normal, face.centroid);
      worldTo = unprojectEnclosureUVToWorld([p2.pt[0], p2.pt[1]], normal, face.centroid);
    }
    const segDx = worldTo[0] - worldFrom[0];
    const segDy = worldTo[1] - worldFrom[1];
    const segDz = worldTo[2] - worldFrom[2];
    const segLen = Math.hypot(segDx, segDy, segDz);
    if (!Number.isFinite(segLen) || segLen < 1e-3) {
      throw new Error('rib from and to must define a non-degenerate segment (length >= 0.001 mm)');
    }
    const perpDot = segDx * normal[0] + segDy * normal[1] + segDz * normal[2];
    if (Math.abs(perpDot) > 1e-3) {
      throw new Error('rib from/to segment must lie perpendicular to extrusion normal');
    }
    const maxZ = slice.body.mesh.bounds.max[2];
    const hRaw = kv.h ?? kv.height;
    const h = hRaw !== undefined
      ? evalLengthExpr(hRaw, env, 'rib h')
      : isHorizontal
        ? Math.max(1, (maxZ - worldFrom[2]) * 0.5)
        : 5;
    if (!Number.isFinite(h) || h <= 0) throw new Error('rib requires positive height h=<mm>');
    const draft = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'rib draft') : 0;
    if (!Number.isFinite(draft) || draft < 0 || draft >= 45) {
      throw new Error('rib draft must be a finite angle in [0, 45) degrees');
    }
    const embed = Math.min(0.5, Math.max(0.1, t * 0.25));
    if (draft > 1e-9) {
      const tanD = Math.tan((draft * Math.PI) / 180);
      const tTop = t - 2 * h * tanD;
      const tBot = t + 2 * embed * tanD;
      if (!(tTop > 1e-3)) {
        throw new Error(
          `rib draft=${draft}° pinches thickness t=${t} mm to ${tTop.toFixed(3)} mm at height h=${h} mm (top thickness must be > 0)`,
        );
      }
      const uUnit = normalize3([segDx, segDy, segDz]);
      const vUnit = normalize3(cross3(normal, uUnit));
      // Plane normal = uUnit, xAxis = vUnit (thickness), yAxis = uUnit x vUnit = normal (height).
      // Extruding this exact analytic trapezoid along uUnit tapers the two side walls by draft°
      // while keeping both end faces vertical against adjoining enclosure walls.
      const skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'polygon',
        points: ensureCCW2D([
          [-tBot / 2, -embed],
          [tBot / 2, -embed],
          [tTop / 2, h],
          [-tTop / 2, h],
        ]),
        plane: {
          origin: [worldFrom[0], worldFrom[1], worldFrom[2]],
          normal: [uUnit[0], uUnit[1], uUnit[2]],
          xAxis: [vUnit[0], vUnit[1], vUnit[2]],
        },
      });
      const ribExtIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: segLen });
      const joinedIdx = pushUnion(ctx, target.nodeIdx, ribExtIdx);
      finalizePlasticModifier(localBodies, targetId, aliasId, target, joinedIdx);
      return true;
    }
    const alongX = Math.abs(p2.pt[1] - p1.pt[1]) < 1e-6;
    const alongY = Math.abs(p2.pt[0] - p1.pt[0]) < 1e-6;
    const isLegacyAxisAligned = !p1.hasZ && kv.dir === undefined && isHorizontal && normal[2] > 0 && (alongX !== alongY);
    let ribNode: Extract<ModelNode, { kind: 'rib' }>;
    if (isLegacyAxisAligned) {
      const zBase = worldFrom[2];
      const minX = alongX ? Math.min(p1.pt[0], p2.pt[0]) : p1.pt[0] - t / 2;
      const maxX = alongX ? Math.max(p1.pt[0], p2.pt[0]) : p1.pt[0] + t / 2;
      const minY = alongY ? Math.min(p1.pt[1], p2.pt[1]) : p1.pt[1] - t / 2;
      const maxY = alongY ? Math.max(p1.pt[1], p2.pt[1]) : p1.pt[1] + t / 2;
      ribNode = {
        kind: 'rib',
        parent: { node: target.nodeIdx, side: 'solid' },
        min: [minX, minY, zBase - embed],
        max: [maxX, maxY, zBase + h],
      };
    } else {
      const embFrom: [number, number, number] = [
        worldFrom[0] - normal[0] * embed,
        worldFrom[1] - normal[1] * embed,
        worldFrom[2] - normal[2] * embed,
      ];
      const embTo: [number, number, number] = [
        worldTo[0] - normal[0] * embed,
        worldTo[1] - normal[1] * embed,
        worldTo[2] - normal[2] * embed,
      ];
      const totalH = h + embed;
      const aabb = orientedRibAabb(embFrom, embTo, t, totalH, normal);
      ribNode = {
        kind: 'rib',
        parent: { node: target.nodeIdx, side: 'solid' },
        min: aabb.min,
        max: aabb.max,
        from: embFrom,
        to: embTo,
        thickness: t,
        height: totalH,
        normal,
      };
    }
    const ribIdx = ctx.pushNode(ribNode);
    finalizePlasticModifier(localBodies, targetId, aliasId, target, ribIdx);
    return true;
  }

  if ((m = text.match(/^boss\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'boss');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in boss`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'boss');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const styleRaw = (parseQuotedString(kv.style) ?? kv.style ?? 'cylinder').trim().toLowerCase();
    if (styleRaw !== 'cylinder' && styleRaw !== 'corner') {
      throw new Error(`Invalid boss style "${styleRaw}" (expected cylinder | corner)`);
    }
    if (kv.od === undefined) throw new Error('boss requires od=<mm>');
    const hRaw = kv.h ?? kv.height;
    if (hRaw === undefined) throw new Error('boss requires h=<mm>');
    const od = evalLengthExpr(kv.od, env, 'boss od');
    const h = evalLengthExpr(hRaw, env, 'boss h');
    if (!Number.isFinite(od) || od < 0.4) throw new Error('boss od must be >= 0.4 mm');
    if (!Number.isFinite(h) || h < 0.1) throw new Error('boss h must be >= 0.1 mm');
    const holeD = kv.id !== undefined ? evalLengthExpr(kv.id, env, 'boss id') : 0;
    if (!Number.isFinite(holeD) || holeD < 0) throw new Error('boss id must be >= 0 mm');
    if (holeD >= od) throw new Error('boss id must be strictly smaller than od');
    const holeDepth = kv.hole_depth !== undefined ? evalLengthExpr(kv.hole_depth, env, 'boss hole_depth') : undefined;
    if (holeDepth !== undefined && (!Number.isFinite(holeDepth) || holeDepth < 0.1)) {
      throw new Error('boss hole_depth must be >= 0.1 mm');
    }
    const draft = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'boss draft') : 0;
    if (!Number.isFinite(draft) || draft < 0 || draft >= 30) {
      throw new Error('boss draft must be in [0, 30) degrees');
    }
    if (styleRaw === 'corner' && draft > 0) {
      throw new Error('boss style=corner does not currently support draft > 0');
    }
    const ribsRaw = kv.ribs !== undefined ? evalScalarExpr(kv.ribs, env, 'boss ribs') : 0;
    const ribCount = Math.round(ribsRaw);
    if (!Number.isFinite(ribsRaw) || Math.abs(ribsRaw - ribCount) > 1e-6 || ribCount < 0 || ribCount > 12) {
      throw new Error('boss ribs must be an integer in [0, 12]');
    }
    const ribThickness = kv.rib_t !== undefined ? evalLengthExpr(kv.rib_t, env, 'boss rib_t') : undefined;
    if (ribThickness !== undefined && (!Number.isFinite(ribThickness) || ribThickness <= 0)) {
      throw new Error('boss rib_t must be a finite number > 0 mm');
    }
    const ribHeight = kv.rib_h !== undefined ? evalLengthExpr(kv.rib_h, env, 'boss rib_h') : undefined;
    if (ribHeight !== undefined && (!Number.isFinite(ribHeight) || ribHeight <= 0)) {
      throw new Error('boss rib_h must be a finite number > 0 mm');
    }
    const ribLength = kv.rib_len !== undefined ? evalLengthExpr(kv.rib_len, env, 'boss rib_len') : undefined;
    if (ribLength !== undefined && (!Number.isFinite(ribLength) || ribLength <= 0)) {
      throw new Error('boss rib_len must be a finite number > 0 mm');
    }
    if (ribCount === 0 && (ribThickness !== undefined || ribHeight !== undefined || ribLength !== undefined)) {
      ctx.warnings.push('boss rib_t/rib_h/rib_len are ignored when ribs=0');
    }
    if (holeD > 0 && holeDepth !== undefined && holeDepth > h) {
      ctx.warnings.push(
        `boss hole_depth (${holeDepth} mm) exceeds boss height h (${h} mm); bore will extend into parent wall`,
      );
    }
    const parsedAt = kv.at !== undefined ? parsePoint2Or3(kv.at, env, 'boss at') : { pt: [0, 0, 0] as [number, number, number], hasZ: false };

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for boss: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'floor', 'inner', parsedAt.hasZ ? parsedAt.pt : undefined, 'boss');
    const uv: [number, number] = !parsedAt.hasZ && Math.abs(face.normal[2]) < 0.99
      ? [parsedAt.pt[0], parsedAt.pt[1]]
      : projectWorldToEnclosureUV(parsedAt.pt, face.normal);
    const makeBossNode = (parentNodeIdx: number): Extract<ModelNode, { kind: 'mounting-boss' }> => ({
      kind: 'mounting-boss',
      parent: { node: parentNodeIdx, side: 'solid' },
      face: face.name,
      center: uv,
      outerDiameter: od,
      height: h,
      ...(holeD > 0 ? { holeDiameter: holeD } : {}),
      ...(holeD > 0 && holeDepth !== undefined ? { holeDepth } : {}),
      ...(draft > 0 ? { draft } : {}),
      ...(ribCount > 0 ? { ribCount } : {}),
      ...(ribCount > 0 && ribThickness !== undefined ? { ribThickness } : {}),
      ...(ribCount > 0 && ribHeight !== undefined ? { ribHeight } : {}),
      ...(ribCount > 0 && ribLength !== undefined ? { ribLength } : {}),
    });
    const finalIdx = styleRaw === 'corner'
      ? emitCornerBossBridgesAndBore(ctx, target.nodeIdx, makeBossNode, ribCount, slice.body, face, uv, od / 2, h, holeD, holeDepth)
      : ctx.pushNode(makeBossNode(target.nodeIdx));
    finalizePlasticModifier(localBodies, targetId, aliasId, target, finalIdx);
    return true;
  }

  if ((m = text.match(/^snap_fit\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'snap_fit');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in snap_fit`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'snap_fit');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const parsedAt = parsePoint2Or3(kv.at, env, 'snap_fit at');
    const beamLength = (kv.len ?? kv.length) !== undefined ? evalLengthExpr((kv.len ?? kv.length)!, env, 'snap_fit len') : 8;
    const width = (kv.w ?? kv.width) !== undefined ? evalLengthExpr((kv.w ?? kv.width)!, env, 'snap_fit w') : 5;
    const baseThickness = kv.t !== undefined ? evalLengthExpr(kv.t, env, 'snap_fit t') : 1.6;
    const tipThickness = kv.tip_t !== undefined ? evalLengthExpr(kv.tip_t, env, 'snap_fit tip_t') : Math.max(0.5, baseThickness * 0.7);
    const hookUndercut = kv.hook !== undefined ? evalLengthExpr(kv.hook, env, 'snap_fit hook') : 1.0;
    const direction = kv.dir !== undefined ? evalAngleExpr(kv.dir, env, 'snap_fit dir') : 0;
    const entryAngle = kv.entry !== undefined ? evalAngleExpr(kv.entry, env, 'snap_fit entry') : 30;
    const retentionAngle = kv.retention !== undefined ? evalAngleExpr(kv.retention, env, 'snap_fit retention') : 85;
    if (!Number.isFinite(baseThickness) || baseThickness < 0.2) throw new Error('snap_fit t must be >= 0.2 mm');
    if (!Number.isFinite(tipThickness) || tipThickness < 0.15) throw new Error('snap_fit tip_t must be >= 0.15 mm');
    if (!Number.isFinite(beamLength) || beamLength < 0.5) throw new Error('snap_fit len must be >= 0.5 mm');
    if (!Number.isFinite(width) || width < 0.3) throw new Error('snap_fit w must be >= 0.3 mm');
    if (!Number.isFinite(hookUndercut) || hookUndercut < 0.1 || hookUndercut > beamLength) {
      throw new Error('snap_fit hook must be in [0.1, len] mm');
    }
    if (!Number.isFinite(entryAngle) || entryAngle < 5 || entryAngle > 85) {
      throw new Error('snap_fit entry must be in [5, 85] degrees');
    }
    if (!Number.isFinite(retentionAngle) || retentionAngle < 15 || retentionAngle > 90) {
      throw new Error('snap_fit retention must be in [15, 90] degrees');
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for snap_fit: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'top', 'outer', parsedAt.hasZ ? parsedAt.pt : undefined, 'snap_fit');
    const uv: [number, number] = !parsedAt.hasZ && Math.abs(face.normal[2]) < 0.99
      ? [parsedAt.pt[0], parsedAt.pt[1]]
      : projectWorldToEnclosureUV(parsedAt.pt, face.normal);
    const sfIdx = ctx.pushNode({
      kind: 'snap-fit',
      parent: { node: target.nodeIdx, side: 'solid' },
      face: face.name,
      position: uv,
      ...(Math.abs(direction) > 1e-9 ? { direction } : {}),
      baseThickness,
      tipThickness,
      beamLength,
      width,
      hookUndercut,
      entryAngle,
      retentionAngle,
    });
    finalizePlasticModifier(localBodies, targetId, aliasId, target, sfIdx);
    return true;
  }

  if ((m = text.match(/^lip_groove\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'lip_groove');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in lip_groove`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'lip_groove');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const modeRaw = (parseQuotedString(kv.kind ?? kv.mode) ?? (kv.kind ?? kv.mode) ?? 'lip').trim().toLowerCase();
    if (modeRaw !== 'lip' && modeRaw !== 'groove') {
      throw new Error(`Invalid lip_groove kind "${modeRaw}" (expected lip | groove)`);
    }
    const sideRaw = (parseQuotedString(kv.side) ?? kv.side ?? 'inner').trim().toLowerCase();
    if (sideRaw !== 'inner' && sideRaw !== 'outer') {
      throw new Error(`Invalid lip_groove side "${sideRaw}" (expected inner | outer)`);
    }
    const hRaw = kv.h ?? kv.height;
    const tRaw = kv.t ?? kv.thickness;
    if (hRaw === undefined || tRaw === undefined) throw new Error('lip_groove requires h=<mm> and t=<mm>');
    const lipHeight = evalLengthExpr(hRaw, env, 'lip_groove h');
    const lipThickness = evalLengthExpr(tRaw, env, 'lip_groove t');
    const clearance = kv.clearance !== undefined ? evalLengthExpr(kv.clearance, env, 'lip_groove clearance') : 0;
    if (!Number.isFinite(lipHeight) || lipHeight < 0.1) throw new Error('lip_groove h must be >= 0.1 mm');
    if (!Number.isFinite(lipThickness) || lipThickness < 0.1) throw new Error('lip_groove t must be >= 0.1 mm');
    if (!Number.isFinite(clearance) || clearance < 0) throw new Error('lip_groove clearance must be >= 0 mm');
    if (modeRaw === 'lip' && lipThickness - clearance < 0.05) {
      throw new Error(`lip_groove clearance (${clearance} mm) must leave >= 0.05 mm on lip thickness (${lipThickness} mm)`);
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for lip_groove: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'top', 'outer', undefined, 'lip_groove');
    const lgIdx = ctx.pushNode({
      kind: 'lip-groove',
      parent: { node: target.nodeIdx, side: 'solid' },
      face: face.name,
      lipHeight,
      lipThickness,
      ...(clearance > 0 ? { clearance } : {}),
      side: sideRaw,
      mode: modeRaw,
    });
    finalizePlasticModifier(localBodies, targetId, aliasId, target, lgIdx);
    return true;
  }

  if ((m = text.match(/^vent\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'vent');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in vent`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_VENT_KEYS, 'vent');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const patRaw = (parseQuotedString(kv.pattern) ?? kv.pattern ?? 'slots').trim().toLowerCase();
    let pattern: 'linear' | 'honeycomb' | 'radial' | 'grid';
    if (patRaw === 'slots' || patRaw === 'linear') pattern = 'linear';
    else if (patRaw === 'honeycomb') pattern = 'honeycomb';
    else if (patRaw === 'radial') pattern = 'radial';
    else if (patRaw === 'grid') pattern = 'grid';
    else {
      throw new Error(`Invalid vent pattern "${patRaw}" (expected slots | grid | honeycomb | radial)`);
    }
    const wRaw = kv.w ?? kv.width;
    if (wRaw === undefined) throw new Error('vent requires w=<mm>');
    const width = evalLengthExpr(wRaw, env, 'vent w');
    if (!Number.isFinite(width) || width < 1) throw new Error('vent w must be >= 1 mm');
    const hRaw = kv.h ?? kv.height;
    const height = hRaw !== undefined ? evalLengthExpr(hRaw, env, 'vent h') : width;
    if (!Number.isFinite(height) || height < 1) throw new Error('vent h must be >= 1 mm');
    const rimWidth = kv.rim !== undefined ? evalLengthExpr(kv.rim, env, 'vent rim') : 1.5;
    if (!Number.isFinite(rimWidth) || rimWidth < 0) throw new Error('vent rim must be >= 0 mm');
    const sparWidth = (kv.rib_w ?? kv.spar_w) !== undefined
      ? evalLengthExpr((kv.rib_w ?? kv.spar_w)!, env, 'vent rib_w')
      : 1.5;
    if (!Number.isFinite(sparWidth) || sparWidth < 0.2) throw new Error('vent rib_w must be >= 0.2 mm');
    let spokeCount: number | undefined;
    let slotWidth: number;
    if (pattern === 'honeycomb') {
      if (kv.count !== undefined) {
        throw new Error('vent pattern=honeycomb does not support count; use slot_w instead');
      }
      slotWidth = kv.slot_w !== undefined ? evalLengthExpr(kv.slot_w, env, 'vent slot_w') : 2.0;
    } else if (pattern === 'radial') {
      slotWidth = kv.slot_w !== undefined ? evalLengthExpr(kv.slot_w, env, 'vent slot_w') : 2.0;
      if (kv.count !== undefined) {
        const cnt = evalScalarExpr(kv.count, env, 'vent count');
        spokeCount = Math.round(cnt);
        if (!Number.isFinite(cnt) || Math.abs(cnt - spokeCount) > 1e-6 || spokeCount < 3 || spokeCount > 16) {
          throw new Error('radial vent count must be an integer in [3, 16]');
        }
      }
    } else {
      if (kv.slot_w !== undefined && kv.count !== undefined) {
        throw new Error('vent: specify slot_w or count, not both');
      }
      if (kv.slot_w !== undefined) {
        slotWidth = evalLengthExpr(kv.slot_w, env, 'vent slot_w');
      } else if (kv.count !== undefined) {
        const cnt = evalScalarExpr(kv.count, env, 'vent count');
        const n = Math.round(cnt);
        if (!Number.isFinite(cnt) || Math.abs(cnt - n) > 1e-6 || n < 1 || n > 64) {
          throw new Error('vent count must be an integer in [1, 64]');
        }
        slotWidth = (height - 2 * rimWidth - (n - 1) * sparWidth) / n;
        if (!Number.isFinite(slotWidth) || slotWidth < 0.3) {
          throw new Error(`vent count=${n} leaves insufficient slot width (${slotWidth.toFixed(2)} mm < 0.3 mm) for h=${height}, rim=${rimWidth}, rib_w=${sparWidth}`);
        }
      } else {
        slotWidth = 2.0;
      }
    }
    if (!Number.isFinite(slotWidth) || slotWidth < 0.3) throw new Error('vent slot_w must be >= 0.3 mm');
    const depth = kv.depth !== undefined ? evalLengthExpr(kv.depth, env, 'vent depth') : undefined;
    if (depth !== undefined && (!Number.isFinite(depth) || depth < 0.1)) {
      throw new Error('vent depth must be >= 0.1 mm');
    }
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'vent angle') : 0;
    const parsedAt = kv.at !== undefined ? parsePoint2Or3(kv.at, env, 'vent at') : { pt: [0, 0, 0] as [number, number, number], hasZ: false };

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for vent: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'top', 'outer', parsedAt.hasZ ? parsedAt.pt : undefined, 'vent');
    const uv: [number, number] = !parsedAt.hasZ && Math.abs(face.normal[2]) < 0.99
      ? [parsedAt.pt[0], parsedAt.pt[1]]
      : projectWorldToEnclosureUV(parsedAt.pt, face.normal);
    const vIdx = ctx.pushNode({
      kind: 'vent',
      parent: { node: target.nodeIdx, side: 'solid' },
      face: face.name,
      boundary: pattern === 'radial' && hRaw === undefined ? 'circle' : 'rectangle',
      center: uv,
      width,
      height,
      pattern,
      rimWidth,
      sparWidth,
      slotWidth,
      ...(depth !== undefined ? { depth } : {}),
      ...(Math.abs(angle) > 1e-9 ? { angle } : {}),
      ...(spokeCount !== undefined ? { spokeCount } : {}),
    });
    finalizePlasticModifier(localBodies, targetId, aliasId, target, vIdx);
    return true;
  }

  return false;
}
