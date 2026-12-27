import type { ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseKvArgs,
  parseQuotedString,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BodyRecord, SliceBody, SliceEvaluatorContext } from './types.js';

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
  'from', 'to', 't', 'thickness', 'h', 'height', 'at_z', 'face', 'as',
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

function parsePoint2(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number] {
  if (!raw) throw new Error(`${label} requires [x, y]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [x, y])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 2) throw new Error(`Invalid ${label} "${raw}" (expected [x, y])`);
  const x = evalLengthExpr(parts[0].trim(), env, `${label} x`);
  const y = evalLengthExpr(parts[1].trim(), env, `${label} y`);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`${label} must be finite`);
  return [x, y];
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
    const exactIdx = body.mesh.faces.findIndex((f) => f.kind === 'plane' && f.normal && f.name === rawToken);
    if (exactIdx < 0) {
      throw new Error(`${construct} could not find planar face "${rawToken}" on target solid`);
    }
    const exact = body.mesh.faces[exactIdx];
    return {
      name: exact.name!,
      normal: exact.normal!,
      centroid: faceCentroid(body, exactIdx),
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
): boolean {
  let m: RegExpMatchArray | null;

  if ((m = text.match(/^rib\s+(.+)$/i))) {
    const { targetId, aliasId: rawAlias, rest } = splitTargetAndAsAlias(m[1], 'rib');
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in rib`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_RIB_KEYS, 'rib');
    const aliasId = parseOptionalAsId(kv, rawAlias, targetId, localBodies);
    const p1 = parsePoint2(kv.from, env, 'rib from');
    const p2 = parsePoint2(kv.to, env, 'rib to');
    const tRaw = kv.t ?? kv.thickness;
    if (tRaw === undefined) throw new Error('rib requires thickness t=<mm>');
    const t = evalLengthExpr(tRaw, env, 'rib t');
    if (!Number.isFinite(t) || t <= 0) throw new Error('rib requires positive thickness t=<mm>');
    const alongX = Math.abs(p2[1] - p1[1]) < 1e-6;
    const alongY = Math.abs(p2[0] - p1[0]) < 1e-6;
    if (alongX === alongY) {
      throw new Error('rib currently requires an axis-aligned segment (either x1 == x2 or y1 == y2) because native @barocss/cad-model rib nodes are axis-aligned [min, max] slabs');
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for rib: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'floor', 'inner', undefined, 'rib');
    if (Math.abs(face.normal[2]) < 0.99) {
      throw new Error('rib face must be horizontal (floor | top | bottom) because native @barocss/cad-model rib nodes extend vertically along +Z');
    }
    const zBase = kv.at_z !== undefined ? evalLengthExpr(kv.at_z, env, 'rib at_z') : face.centroid[2];
    const maxZ = slice.body.mesh.bounds.max[2];
    const hRaw = kv.h ?? kv.height;
    const h = hRaw !== undefined ? evalLengthExpr(hRaw, env, 'rib h') : Math.max(1, (maxZ - zBase) * 0.5);
    if (!Number.isFinite(h) || h <= 0) throw new Error('rib requires positive height h=<mm>');
    const embed = Math.min(0.5, Math.max(0.1, t * 0.25));
    const minX = alongX ? Math.min(p1[0], p2[0]) : p1[0] - t / 2;
    const maxX = alongX ? Math.max(p1[0], p2[0]) : p1[0] + t / 2;
    const minY = alongY ? Math.min(p1[1], p2[1]) : p1[1] - t / 2;
    const maxY = alongY ? Math.max(p1[1], p2[1]) : p1[1] + t / 2;
    const ribIdx = ctx.pushNode({
      kind: 'rib',
      parent: { node: target.nodeIdx, side: 'solid' },
      min: [minX, minY, zBase - embed],
      max: [maxX, maxY, zBase + h],
    });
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
    const ribHeight = kv.rib_h !== undefined ? evalLengthExpr(kv.rib_h, env, 'boss rib_h') : undefined;
    const ribLength = kv.rib_len !== undefined ? evalLengthExpr(kv.rib_len, env, 'boss rib_len') : undefined;
    const parsedAt = kv.at !== undefined ? parsePoint2Or3(kv.at, env, 'boss at') : { pt: [0, 0, 0] as [number, number, number], hasZ: false };

    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`Could not evaluate "${targetId}" for boss: ${slice.errorMessage}`);
    const face = resolvePlanarFace(slice.body, kv.face, 'floor', 'inner', parsedAt.hasZ ? parsedAt.pt : undefined, 'boss');
    const uv = projectWorldToEnclosureUV(parsedAt.pt, face.normal);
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
    const uv = projectWorldToEnclosureUV(parsedAt.pt, face.normal);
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
    let pattern: 'linear' | 'honeycomb' | 'radial';
    if (patRaw === 'slots' || patRaw === 'linear') pattern = 'linear';
    else if (patRaw === 'honeycomb') pattern = 'honeycomb';
    else if (patRaw === 'radial') pattern = 'radial';
    else if (patRaw === 'grid') {
      throw new Error('vent pattern="grid" is not supported by native @barocss/cad vent nodes (expected slots | linear | honeycomb | radial)');
    } else {
      throw new Error(`Invalid vent pattern "${patRaw}" (expected slots | honeycomb | radial)`);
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
    if (kv.slot_w !== undefined) {
      slotWidth = evalLengthExpr(kv.slot_w, env, 'vent slot_w');
    } else if (kv.count !== undefined && pattern === 'radial') {
      const cnt = evalScalarExpr(kv.count, env, 'vent count');
      spokeCount = Math.round(cnt);
      if (!Number.isFinite(cnt) || Math.abs(cnt - spokeCount) > 1e-6 || spokeCount < 3 || spokeCount > 16) {
        throw new Error('radial vent count must be an integer in [3, 16]');
      }
      slotWidth = 2.0;
    } else if (kv.count !== undefined && pattern === 'linear') {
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
    const uv = projectWorldToEnclosureUV(parsedAt.pt, face.normal);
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
