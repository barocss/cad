import type { ModelNode } from '@barocss/cad-model/doc';
import { filterTargetEdges } from './edgeFilterClassification.js';
import {
  assertAllowedKvKeys,
  cross3,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  parseIdent,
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

const VALID_RIB_KEYS: ReadonlySet<string> = new Set([
  'from', 'to', 't', 'thickness', 'h', 'height', 'at_z', 'face', 'dir', 'as',
]);
const VALID_BOSS_KEYS: ReadonlySet<string> = new Set([
  'od', 'id', 'h', 'height', 'at', 'face', 'draft', 'ribs', 'hole_depth', 'rib_t', 'rib_h', 'rib_len', 'as',
]);
const VALID_SNAP_FIT_KEYS: ReadonlySet<string> = new Set([
  'at', 'len', 'length', 'w', 'width', 't', 'tip_t', 'hook', 'dir', 'entry', 'retention', 'face', 'as',
]);
const VALID_LIP_GROOVE_KEYS: ReadonlySet<string> = new Set([
  'kind', 'mode', 'h', 'height', 't', 'thickness', 'clearance', 'side', 'face', 'as',
]);
const VALID_VENT_KEYS: ReadonlySet<string> = new Set([
  'pattern', 'w', 'width', 'h', 'height', 'count', 'rib_w', 'spar_w', 'slot_w', 'rim', 'depth', 'angle', 'at', 'face', 'as',
]);
const VALID_HOLLOW_FILL_KEYS: ReadonlySet<string> = new Set([
  'tank', 'wall', 'fill_ratio', 'clearance', 'corner_r', 'color', 'material',
]);

interface TankFilletInfo {
  readonly radius: number;
  readonly hasBottom: boolean;
  readonly hasVertical: boolean;
}

function resolveDimNumber(dim: unknown, paramEnv: Readonly<Record<string, number>>): number {
  if (typeof dim === 'number') return Number.isFinite(dim) ? dim : 0;
  if (dim && typeof dim === 'object' && 'parameter' in dim) {
    const p = (dim as { parameter?: unknown }).parameter;
    if (typeof p === 'string' && Number.isFinite(paramEnv[p])) return paramEnv[p];
  }
  return 0;
}

interface TankFrameInfo {
  readonly rootIdx: number;
  readonly root: ModelNode;
  readonly rotZDeg: number;
  readonly offset: readonly [number, number, number];
  readonly isVerticalCylinder: boolean;
}

function rotateZVec(v: readonly [number, number, number], deg: number): [number, number, number] {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
}

function analyzeTankFrame(nodes: readonly ModelNode[], startIdx: number, tankId: string): TankFrameInfo {
  const visited = new Set<number>();
  let cur = startIdx;
  let rotZDeg = 0;
  let ox = 0;
  let oy = 0;
  let oz = 0;
  while (cur >= 0 && cur < nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = nodes[cur];
    if (n.kind === 'shell' || n.kind === 'fillet' || n.kind === 'chamfer') {
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'translate') {
      const off: [number, number, number] = [
        resolveDimNumber(n.offset[0], {}),
        resolveDimNumber(n.offset[1], {}),
        resolveDimNumber(n.offset[2], {}),
      ];
      const rOff = rotateZVec(off, rotZDeg);
      ox += rOff[0];
      oy += rOff[1];
      oz += rOff[2];
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'rotate') {
      const angle = n.angle;
      const modAngle = Math.abs(angle % 360);
      if (modAngle > 1e-4 && Math.abs(modAngle - 360) > 1e-4) {
        if (n.axisVector !== undefined || n.axis !== 'z') {
          throw new Error(
            `hollow_fill requires an upright Z-aligned tank; "${tankId}" has non-Z rotation (${n.axisVector ? 'custom axis' : `${n.axis}-axis`} ${angle}°)`,
          );
        }
        const piv: [number, number, number] = n.pivot
          ? [resolveDimNumber(n.pivot[0], {}), resolveDimNumber(n.pivot[1], {}), resolveDimNumber(n.pivot[2], {})]
          : [0, 0, 0];
        const rPiv = rotateZVec(piv, angle);
        const rDp = rotateZVec([piv[0] - rPiv[0], piv[1] - rPiv[1], piv[2] - rPiv[2]], rotZDeg);
        ox += rDp[0];
        oy += rDp[1];
        oz += rDp[2];
        rotZDeg += angle;
      }
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'extrude') {
      const sk = nodes[n.sketch];
      if (!sk || sk.kind !== 'sketch') {
        throw new Error(`hollow_fill cannot inspect extrusion sketch for tank "${tankId}"`);
      }
      const normal = sk.plane?.normal ?? [0, 0, 1];
      if (Math.abs(normal[2]) <= 0.99) {
        throw new Error(
          `hollow_fill requires an upright Z-aligned tank; "${tankId}" is extruded along [${normal.map((v) => v.toFixed(2)).join(', ')}]`,
        );
      }
      return { rootIdx: cur, root: n, rotZDeg, offset: [ox, oy, oz], isVerticalCylinder: sk.profile === 'circle' };
    }
    if (Math.abs(rotZDeg % 360) > 1e-4 && Math.abs(Math.abs(rotZDeg % 360) - 360) > 1e-4) {
      throw new Error(
        `hollow_fill does not support Z-rotated non-extruded tank "${tankId}" (rotZ=${rotZDeg.toFixed(2)}°); keep it axis-aligned`,
      );
    }
    return { rootIdx: cur, root: n, rotZDeg: 0, offset: [0, 0, 0], isVerticalCylinder: false };
  }
  throw new Error(`hollow_fill could not resolve geometry frame for tank "${tankId}"`);
}

function detectTankFilletInfo(ctx: SliceEvaluatorContext, tankNodeIdx: number): TankFilletInfo | null {
  const visited = new Set<number>();
  let cur = tankNodeIdx;
  while (cur >= 0 && cur < ctx.nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = ctx.nodes[cur];
    if (n.kind === 'fillet') {
      const radius = resolveDimNumber(n.radius, ctx.paramEnv);
      if (radius <= 0) return null;
      if (!n.edges || n.edges.length === 0) {
        return { radius, hasBottom: true, hasVertical: true };
      }
      const parentSlice = ctx.evaluateTargetSlice(n.parent.node);
      if (!parentSlice.ok) {
        return { radius, hasBottom: true, hasVertical: false };
      }
      const mesh = parentSlice.body.mesh;
      const wanted = new Set(n.edges);
      const hasBottom = filterTargetEdges(mesh, 'bottom').some((name) => wanted.has(name));
      const hasVertical = filterTargetEdges(mesh, 'vertical').some((name) => wanted.has(name));
      return { radius, hasBottom, hasVertical };
    }
    if (n.kind === 'shell' || n.kind === 'translate' || n.kind === 'rotate') {
      cur = n.parent.node;
      continue;
    }
    break;
  }
  return null;
}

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

function unprojectEnclosureUVToWorld(
  uv: readonly [number, number],
  normal: readonly [number, number, number],
  centroid: readonly [number, number, number],
): [number, number, number] {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (az >= 1 - 1e-6) return [uv[0], uv[1], centroid[2]];
  if (ax >= 1 - 1e-6) return [centroid[0], uv[0], uv[1]];
  if (ay >= 1 - 1e-6) return [uv[0], centroid[1], uv[1]];
  const h = Math.hypot(normal[0], normal[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
  const vAxis = cross3(normal, uAxis);
  const d = dot3(centroid, normal);
  return [
    uv[0] * uAxis[0] + uv[1] * vAxis[0] + d * normal[0],
    uv[0] * uAxis[1] + uv[1] * vAxis[1] + d * normal[1],
    uv[0] * uAxis[2] + uv[1] * vAxis[2] + d * normal[2],
  ];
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

function finalizePlasticModifier(
  localBodies: Map<string, BodyRecord>,
  targetId: string,
  aliasId: string,
  target: BodyRecord,
  newNodeIdx: number,
): void {
  if (aliasId === targetId) {
    localBodies.set(targetId, { ...target, nodeIdx: newNodeIdx, loftMeta: undefined });
  } else {
    target.consumed = true;
    localBodies.set(aliasId, { ...target, nodeIdx: newNodeIdx, rootIdx: newNodeIdx, consumed: false, loftMeta: undefined });
  }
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
    const [, id, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_HOLLOW_FILL_KEYS, 'hollow_fill');
    const tankId = parseIdent(kv.tank);
    if (!tankId) {
      throw new Error('hollow_fill requires tank=<tankId>');
    }
    const tankRec = localBodies.get(tankId);
    if (!tankRec) {
      throw new Error(`Unknown tank body "${tankId}" in hollow_fill`);
    }
    if (tankRec.consumed) {
      throw new Error(`Tank body "${tankId}" was already consumed before hollow_fill`);
    }
    const wall = kv.wall !== undefined ? evalLengthExpr(kv.wall, env, 'hollow_fill wall') : 2.5;
    if (!Number.isFinite(wall) || wall <= 0) {
      throw new Error(`hollow_fill wall must be a finite number > 0 (got ${wall})`);
    }
    const fillRatio = kv.fill_ratio !== undefined ? evalScalarExpr(kv.fill_ratio, env, 'hollow_fill fill_ratio') : 0.6;
    if (!Number.isFinite(fillRatio) || fillRatio <= 0 || fillRatio >= 1) {
      throw new Error(`hollow_fill fill_ratio must be strictly between 0 and 1 (got ${fillRatio})`);
    }
    const clearance = kv.clearance !== undefined ? evalLengthExpr(kv.clearance, env, 'hollow_fill clearance') : 0.4;
    if (!Number.isFinite(clearance) || clearance < 0) {
      throw new Error(`hollow_fill clearance must be a finite number >= 0 (got ${clearance})`);
    }
    const explicitCornerR = kv.corner_r !== undefined ? evalLengthExpr(kv.corner_r, env, 'hollow_fill corner_r') : undefined;
    if (explicitCornerR !== undefined && (!Number.isFinite(explicitCornerR) || explicitCornerR < 0)) {
      throw new Error(`hollow_fill corner_r must be a finite number >= 0 (got ${explicitCornerR})`);
    }

    const frame = analyzeTankFrame(ctx.nodes, tankRec.nodeIdx, tankId);
    const isCyl = frame.isVerticalCylinder;
    const useLocalFrame = frame.root.kind === 'extrude';
    const tankSlice = ctx.evaluateTargetSlice(useLocalFrame ? frame.rootIdx : tankRec.nodeIdx);
    if (!tankSlice.ok) {
      throw new Error(`Could not evaluate tank "${tankId}" for hollow_fill: ${tankSlice.errorMessage}`);
    }
    const [minX, minY, minZ] = tankSlice.body.mesh.bounds.min;
    const [maxX, maxY, maxZ] = tankSlice.body.mesh.bounds.max;
    if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) {
      throw new Error(`Tank "${tankId}" produced non-finite bounds in hollow_fill`);
    }
    const inset = wall + clearance;
    const inW = maxX - minX - 2 * inset;
    const inD = maxY - minY - 2 * inset;
    const inH = maxZ - minZ - 2 * inset;
    if (inW <= 0.2 || inD <= 0.2 || inH <= 0.2) {
      throw new Error(
        `hollow_fill inset (${inset.toFixed(2)} mm per side from wall=${wall} + clearance=${clearance}) leaves insufficient cavity in "${tankId}" (${inW.toFixed(2)} x ${inD.toFixed(2)} x ${inH.toFixed(2)} mm; each must be > 0.2 mm)`,
      );
    }
    const fluidH = inH * fillRatio;
    if (fluidH <= 0.2) {
      throw new Error(`hollow_fill fill_ratio=${fillRatio} leaves fluid height ${fluidH.toFixed(2)} mm (must be > 0.2 mm)`);
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = minZ + inset + fluidH * 0.5;
    const tankFillet = detectTankFilletInfo(ctx, tankRec.nodeIdx);

    let skIdx: number;
    if (isCyl) {
      const rIn = Math.min(inW, inD) * 0.5;
      skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: rIn,
        plane: { origin: [0, 0, -fluidH / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
    } else {
      skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'rectangle',
        min: [-inW / 2, -inD / 2],
        max: [inW / 2, inD / 2],
        plane: { origin: [0, 0, -fluidH / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
    }
    const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: fluidH });
    const baseIdx = ctx.applyTransforms(extIdx, [0, 0, 0], [cx, cy, cz]);

    let fluidCornerR = 0;
    let filletBottom = false;
    let filletVertical = false;
    const maxCornerR = (isCyl ? Math.min(inW, inD) * 0.5 : Math.min(inW * 0.5, inD * 0.5)) - 0.05;
    if (explicitCornerR !== undefined) {
      if (explicitCornerR > 0) {
        if (explicitCornerR >= Math.min(maxCornerR + 0.05, fluidH) - 1e-3) {
          throw new Error(`hollow_fill corner_r=${explicitCornerR} exceeds fluid solid bounds (${(isCyl ? Math.min(inW, inD) * 0.5 : Math.min(inW * 0.5, inD * 0.5)).toFixed(2)} x ${fluidH.toFixed(2)} mm)`);
        }
        fluidCornerR = explicitCornerR;
        filletBottom = true;
        filletVertical = !isCyl && Boolean(tankFillet?.hasVertical);
      }
    } else if (tankFillet && tankFillet.radius > inset + 0.05 && (tankFillet.hasBottom || (!isCyl && tankFillet.hasVertical))) {
      const concentric = tankFillet.radius - inset;
      const safeCap = Math.min(maxCornerR, fluidH * 0.9);
      if (safeCap >= 0.05) {
        fluidCornerR = Math.min(concentric, safeCap);
        filletBottom = tankFillet.hasBottom;
        filletVertical = !isCyl && tankFillet.hasVertical;
      }
    }

    let localFinalIdx = baseIdx;
    if (fluidCornerR > 0 && (filletBottom || filletVertical)) {
      const fluidSlice = ctx.evaluateTargetSlice(baseIdx);
      if (!fluidSlice.ok) {
        throw new Error(`Could not evaluate hollow_fill solid "${id}" for corner fillet: ${fluidSlice.errorMessage}`);
      }
      const edges: string[] = [];
      if (filletBottom) edges.push(...filterTargetEdges(fluidSlice.body.mesh, 'bottom'));
      if (filletVertical) {
        for (const e of filterTargetEdges(fluidSlice.body.mesh, 'vertical')) {
          if (!edges.includes(e)) edges.push(e);
        }
      }
      if (edges.length > 0) {
        localFinalIdx = ctx.pushNode({ kind: 'fillet', parent: { node: baseIdx, side: 'solid' }, radius: fluidCornerR, edges });
      }
    }

    const finalIdx = useLocalFrame
      ? ctx.applyTransforms(localFinalIdx, [0, 0, frame.rotZDeg], [frame.offset[0], frame.offset[1], frame.offset[2]])
      : localFinalIdx;
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
    return true;
  }

  if ((m = text.match(/^rib\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'rib');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in rib`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_RIB_KEYS, 'rib');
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
    const embed = Math.min(0.5, Math.max(0.1, t * 0.25));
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
    assertAllowedKvKeys(kv, VALID_BOSS_KEYS, 'boss');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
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
    const bossNode: Extract<ModelNode, { kind: 'mounting-boss' }> = {
      kind: 'mounting-boss',
      parent: { node: target.nodeIdx, side: 'solid' },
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
    };
    const bossIdx = ctx.pushNode(bossNode);
    finalizePlasticModifier(localBodies, targetId, aliasId, target, bossIdx);
    return true;
  }

  if ((m = text.match(/^snap_fit\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'snap_fit');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in snap_fit`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SNAP_FIT_KEYS, 'snap_fit');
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
    assertAllowedKvKeys(kv, VALID_LIP_GROOVE_KEYS, 'lip_groove');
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
