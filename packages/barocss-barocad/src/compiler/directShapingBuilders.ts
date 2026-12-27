import { type ModelNode, type Side } from '@barocss/cad-model/doc';
import { signaturesOf, toSig, type Sig } from '@barocss/cad-model/engine';
import {
  assertAllowedKvKeys,
  dot3,
  evalLengthExpr,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { SHELL_OPEN_DIRS, type BodyRecord, type SliceBody, type SliceEvaluatorContext } from './types.js';

const VALID_SPLIT_KEYS: ReadonlySet<string> = new Set([
  'plane', 'axis', 'normal', 'at', 'keep', 'as',
]);
const VALID_OFFSET_FACE_KEYS: ReadonlySet<string> = new Set([
  'face', 'd', 'distance', 'as',
]);
const VALID_DELETE_FACE_KEYS: ReadonlySet<string> = new Set([
  'face', 'faces', 'generalized', 'expand_coaxial', 'as',
]);

function unquote(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

function splitTargetAndAlias(rawHeader: string, construct: string): { targetId: string; trailingAlias: string; rest: string } {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error(`${construct} requires a target body identifier`);
  const targetId = m[1];
  let rest = m[2].trim();
  let trailingAlias = targetId;
  const asTrailing = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) {
    trailingAlias = asTrailing[1];
    rest = rest.slice(0, asTrailing.index).trim();
  }
  return { targetId, trailingAlias, rest };
}

function resolveAlias(
  kv: Record<string, string>,
  trailingAlias: string,
  targetId: string,
  construct: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && trailingAlias !== targetId) {
    throw new Error(`Specify ${construct} alias either with trailing "as <id>" or "as=<id>", not both`);
  }
  const outId = kv.as !== undefined ? unquote(kv.as) : trailingAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(outId)) {
    throw new Error(`Invalid ${construct} alias identifier "${outId}"`);
  }
  if (outId !== targetId && localBodies.has(outId)) {
    throw new Error(`Duplicate body identifier "${outId}" in the same scope`);
  }
  return outId;
}

function resolveFaceNameOnBody(body: SliceBody, rawToken: string, targetId: string, construct: string): string {
  const cleaned = unquote(rawToken);
  const lower = cleaned.toLowerCase();
  const dirVec = SHELL_OPEN_DIRS[lower];
  if (dirVec) {
    let bestName: string | undefined;
    let bestProj = -Infinity;
    for (const f of body.mesh.faces) {
      if (!f.name || !f.normal || !f.centroid) continue;
      if (dot3(f.normal, dirVec) > 0.85) {
        const proj = dot3(f.centroid, dirVec);
        if (proj > bestProj) {
          bestProj = proj;
          bestName = f.name;
        }
      }
    }
    if (!bestName) {
      throw new Error(`${construct} could not find a "${lower}" face on "${targetId}"`);
    }
    return bestName;
  }
  const exact = body.mesh.faces.find((f) => f.name === cleaned) ?? body.mesh.faces.find((f) => f.name?.replace(/#\d+$/, '') === cleaned);
  if (exact?.name) return exact.name;
  const reqSuffix = cleaned.replace(/^n\d+\./, '');
  const reqBase = reqSuffix.replace(/#\d+$/, '');
  const matches = body.mesh.faces.filter((f) => {
    if (!f.name) return false;
    const s = f.name.replace(/^n\d+\./, '');
    return s === reqSuffix || s.replace(/#\d+$/, '') === reqBase;
  });
  const uniqueBases = new Set(matches.map((f) => f.name!.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) return matches[0].name!;
  throw new Error(`${construct} could not find face "${cleaned}" on "${targetId}"`);
}

function buildFaceSigMap(body: SliceBody, faceNames: readonly string[]): Record<string, Sig> {
  const { faces: sigMap } = signaturesOf(body, 'individual');
  const out: Record<string, Sig> = {};
  for (const name of faceNames) {
    const sig = sigMap.get(name) ?? sigMap.get(name.replace(/#\d+$/, ''));
    if (sig) {
      out[name] = toSig(sig);
    }
  }
  return out;
}

function emitSplit(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'split');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SPLIT_KEYS, 'split');
  const targetRec = localBodies.get(targetId);
  if (!targetRec) throw new Error(`Unknown body "${targetId}" in split`);
  const specCount = Number(kv.plane !== undefined) + Number(kv.axis !== undefined) + Number(kv.normal !== undefined);
  if (specCount !== 1) {
    throw new Error('split requires exactly one of plane=xy|xz|yz, axis=x|y|z, or normal=[nx,ny,nz]');
  }
  let axis: 'x' | 'y' | 'z' = 'z';
  let normal: [number, number, number] | undefined;
  if (kv.plane !== undefined) {
    const p = unquote(kv.plane).toLowerCase();
    if (p === 'xy') axis = 'z';
    else if (p === 'xz') axis = 'y';
    else if (p === 'yz') axis = 'x';
    else throw new Error(`Invalid split plane "${kv.plane}" (expected xy | xz | yz)`);
  } else if (kv.axis !== undefined) {
    const a = unquote(kv.axis).toLowerCase();
    if (a === 'x' || a === 'y' || a === 'z') axis = a;
    else throw new Error(`Invalid split axis "${kv.axis}" (expected x | y | z)`);
  } else if (kv.normal !== undefined) {
    normal = parseVec3(kv.normal, env, [0, 0, 1], 'scalar', 'split normal');
    const len = Math.hypot(normal[0], normal[1], normal[2]);
    if (!Number.isFinite(len) || len <= 1e-9) {
      throw new Error('split normal must be a non-zero vector');
    }
    axis = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2])
      ? 'x'
      : Math.abs(normal[1]) >= Math.abs(normal[2])
        ? 'y'
        : 'z';
  }
  const at = kv.at !== undefined ? evalLengthExpr(kv.at, env, 'split at') : 0;
  if (!Number.isFinite(at)) throw new Error(`Invalid split at "${kv.at}"`);
  const keepRaw = kv.keep !== undefined ? unquote(kv.keep).toLowerCase() : 'positive';
  if (keepRaw !== 'both' && keepRaw !== 'positive' && keepRaw !== 'negative') {
    throw new Error(`Invalid split keep "${keepRaw}" (expected both | positive | negative)`);
  }
  const outId = resolveAlias(kv, trailingAlias, targetId, 'split', localBodies);
  const splitNode: ModelNode = {
    kind: 'split',
    parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
    axis,
    ...(normal ? { normal } : {}),
    at,
    ...(keepRaw === 'both' ? {} : { outputSide: keepRaw }),
  };
  const probe = ctx.tryExtraNodeSlice(splitNode);
  if (!probe.ok) {
    throw new Error(`split failed on "${targetId}": ${probe.errorMessage}`);
  }
  const splitIdx = ctx.pushNode(splitNode);
  if (keepRaw === 'both') {
    const negId = `${outId}_neg`;
    const posId = `${outId}_pos`;
    if (localBodies.has(negId) || localBodies.has(posId)) {
      throw new Error(`Duplicate body identifier "${negId}" or "${posId}" from split keep=both`);
    }
    targetRec.consumed = true;
    localBodies.set(negId, { nodeIdx: splitIdx, rootIdx: splitIdx, side: 'negative', consumed: false, color: targetRec.color, material: targetRec.material });
    localBodies.set(posId, { nodeIdx: splitIdx, rootIdx: splitIdx, side: 'positive', consumed: false, color: targetRec.color, material: targetRec.material });
    return;
  }
  const side: Side = keepRaw;
  if (outId === targetId) {
    targetRec.nodeIdx = splitIdx;
    targetRec.side = side;
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx: splitIdx, rootIdx: splitIdx, side, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

function emitOffsetFace(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'offset_face');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_OFFSET_FACE_KEYS, 'offset_face');
  const targetRec = localBodies.get(targetId);
  if (!targetRec) throw new Error(`Unknown body "${targetId}" in offset_face`);
  if (kv.face === undefined) throw new Error('offset_face requires face=<name|top|bottom|front|back|left|right>');
  const dRaw = kv.d ?? kv.distance;
  if (dRaw === undefined) throw new Error('offset_face requires d=<mm>');
  const distance = evalLengthExpr(dRaw, env, 'offset_face d');
  if (!Number.isFinite(distance) || Math.abs(distance) <= 1e-9) {
    throw new Error('offset_face requires a non-zero finite distance d');
  }
  const outId = resolveAlias(kv, trailingAlias, targetId, 'offset_face', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`offset_face cannot inspect "${targetId}": ${slice.errorMessage}`);
  const targetBody = slice.body;
  const faceName = resolveFaceNameOnBody(targetBody, kv.face, targetId, 'offset_face');
  const sigs = buildFaceSigMap(targetBody, [faceName]);
  if (!Object.prototype.hasOwnProperty.call(sigs, faceName)) {
    throw new Error(`offset_face could not capture an individual signature for face "${faceName}" on "${targetId}"`);
  }
  const node: ModelNode = {
    kind: 'offset-face',
    parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
    faces: [faceName],
    distance,
    sigs,
  } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) {
    throw new Error(`offset_face failed on "${targetId}": ${probe.errorMessage}`);
  }
  const nodeIdx = ctx.pushNode(node);
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

function emitDeleteFace(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): void {
  void env;
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'delete_face');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_DELETE_FACE_KEYS, 'delete_face');
  const targetRec = localBodies.get(targetId);
  if (!targetRec) throw new Error(`Unknown body "${targetId}" in delete_face`);
  if ((kv.face === undefined) === (kv.faces === undefined)) {
    throw new Error('delete_face requires exactly one of face=<name> or faces=["<k1>", ...]');
  }
  const generalized = parseStrictBool(kv.generalized, 'generalized', false);
  const expandCoaxial = kv.expand_coaxial !== undefined
    ? parseStrictBool(kv.expand_coaxial, 'expand_coaxial', false)
    : undefined;
  const rawList: string[] = kv.face !== undefined
    ? [kv.face]
    : (() => {
        const trimmed = kv.faces.trim();
        if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
          throw new Error(`Invalid delete_face faces "${kv.faces}" (expected ["<k1>", ...])`);
        }
        const items = splitTopLevelCommas(trimmed.slice(1, -1)).map((s) => s.trim()).filter(Boolean);
        if (items.length === 0) throw new Error('delete_face faces list must contain at least one face');
        return items;
      })();
  const outId = resolveAlias(kv, trailingAlias, targetId, 'delete_face', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`delete_face cannot inspect "${targetId}": ${slice.errorMessage}`);
  const resolvedFaces: string[] = [];
  for (const item of rawList) {
    const nm = resolveFaceNameOnBody(slice.body, item, targetId, 'delete_face');
    if (!resolvedFaces.includes(nm)) resolvedFaces.push(nm);
  }
  const useGeneralized = generalized || resolvedFaces.length > 1;
  const sigs = useGeneralized ? undefined : buildFaceSigMap(slice.body, resolvedFaces);
  const node: ModelNode = {
    kind: 'delete-face',
    parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
    faces: resolvedFaces as [string, ...string[]],
    ...(useGeneralized ? { generalized: true } : {}),
    ...(expandCoaxial !== undefined ? { expandCoaxial } : {}),
    ...(sigs && Object.keys(sigs).length > 0 ? { sigs } : {}),
  } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) {
    throw new Error(`delete_face failed on "${targetId}": ${probe.errorMessage}`);
  }
  const nodeIdx = ctx.pushNode(node);
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: targetRec.color, material: targetRec.material });
  }
}

export function tryEmitDirectShapingStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^split\s+(.+)$/i))) {
    emitSplit(m[1], env, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^offset_face\s+(.+)$/i))) {
    emitOffsetFace(m[1], env, ctx, localBodies);
    return true;
  }
  if ((m = text.match(/^delete_face\s+(.+)$/i))) {
    emitDeleteFace(m[1], env, ctx, localBodies);
    return true;
  }
  return false;
}
