import { assertCommandSpecKeys } from './commandSpec.js';
import { buildFaceSigMap, splitTargetAndAlias } from './builderSharedHelpers.js';
import { bodyKey, type Axis, type ModelNode, type Side } from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec2,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import {
  formatRefCandidatesSuffix,
  resolvePersistentEdgeToken,
  resolvePersistentFaceToken,
} from './edgeKeyMatching.js';
import { resolveBrepCylinderFaceName, resolveSemanticCurvedOrFilletFaces } from './semanticRefHelpers.js';
import { evaluateFaceSelectorDsl, isFaceSelectorDsl } from './selectorDsl.js';
import { parseCurveSpec3D } from './sculptingHelpers.js';
import { buildFilletedOpenPathLoopNode } from './sketchBuilders.js';
import { emitSketchCylindricalWrap } from './cylindricalWrapSketchHelper.js';
import {
  SHELL_OPEN_DIRS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SketchRecord,
  type SliceBody,
  type SliceEvaluatorContext,
} from './types.js';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const VALID_RULED_KEYS = new Set(['from', 'edges', 'ref_face', 'curves', 'ref_normal', 'mode', 'length', 'draft', 'dir', 'flip', 'corner', 'at', 'rot', 'color', 'material']);
const VALID_EXTEND_KEYS = new Set(['d', 'distance', 'edges', 'side', 'mode', 'as']);
const VALID_REPLACE_KEYS = new Set(['face', 'sheet', 'consume', 'as']);
const VALID_UNTRIM_KEYS = new Set(['face', 'faces', 'mode', 'keep_parent', 'as']);
const VALID_UNSTITCH_KEYS = new Set(['face', 'faces', 'as']);
const VALID_REVERSE_KEYS = new Set(['as']);
const VALID_BOUNDARY_KEYS = new Set(['tools', 'select', 'indices', 'seeds', 'consume', 'at', 'rot', 'color', 'material']);
const VALID_BOUNDARY_PLANE_KEYS = new Set(['normal', 'origin']);
const VALID_DOME_KEYS = new Set(['face', 'h', 'height', 'shape', 'dir', 'inset', 'continuous', 'as']);
const VALID_FACE_FILLET_KEYS = new Set(['faces', 'r', 'radius', 'as']);
const VALID_FULL_ROUND_KEYS = new Set(['face', 'faces', 'along', 'as']);
const VALID_TRANSFORM_FACE_KEYS = new Set(['face', 'faces', 'mode', 'd', 'distance', 'offset', 'pivot', 'axis', 'angle', 'r', 'radius', 'as']);
const VALID_RAIL_REVOLVE_KEYS = new Set(['profile', 'rail', 'axis', 'origin', 'scale_mode', 'ref_r', 'cap_ends', 'solid', 'at', 'rot', 'color', 'material']);
const VALID_CYL_WRAP_KEYS = new Set([
  'face', 'u', 'v', 'h', 'height', 'as',
  'sketch', 'r', 'radius', 'offset', 'depth', 't', 'axis', 'angle', 'material', 'color',
]);

const unquote = (raw: string): string => (parseQuotedString(raw) ?? raw).trim();

function parseChoice<T extends string>(raw: string | undefined, allowed: readonly T[], label: string): T | undefined {
  if (raw === undefined) return undefined;
  const v = unquote(raw).toLowerCase() as T;
  if (!allowed.includes(v)) {
    throw new Error(`Invalid ${label} "${raw}" (expected ${allowed.join(' | ')})`);
  }
  return v;
}

function parseBracketList(raw: string, label: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`${label} must be a bracketed list [...], got "${raw}"`);
  }
  const inner = trimmed.slice(1, -1).trim();
  return inner ? splitTopLevelCommas(inner).map((s) => s.trim()).filter(Boolean) : [];
}

function resolveAlias(kv: Record<string, string>, trailingAlias: string, targetId: string, construct: string, localBodies: ReadonlyMap<string, BodyRecord>): string {
  if (kv.as !== undefined && trailingAlias !== targetId) {
    throw new Error(`Specify ${construct} alias either with trailing "as <id>" or "as=<id>", not both`);
  }
  const outId = kv.as !== undefined ? unquote(kv.as) : trailingAlias;
  if (!IDENT_RE.test(outId)) throw new Error(`Invalid ${construct} alias identifier "${outId}"`);
  if (outId !== targetId && localBodies.has(outId)) throw new Error(`Duplicate body identifier "${outId}" in the same scope`);
  return outId;
}

function getBrepForBody(ctx: SliceEvaluatorContext, rec: BodyRecord, bodyId: string, label: string): Brep {
  const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([rec.nodeIdx]);
  const key = bodyKey({ node: targetIdx, side: (rec.side ?? 'solid') as Side }, subDoc.nodes);
  const entries = partBreps(subDoc);
  const match = entries.find((e) => e.key === key) ?? (entries.length === 1 ? entries[0] : undefined);
  if (!match) throw new Error(`${label} could not extract B-Rep topology for "${bodyId}"`);
  return match.brep;
}

function resolveFaceNameOnBody(body: SliceBody, rawToken: string, targetId: string, construct: string): string {
  const cleaned = unquote(rawToken);
  if (isFaceSelectorDsl(cleaned)) {
    return evaluateFaceSelectorDsl(body.mesh, cleaned, targetId, construct)[0];
  }
  const dirVec = SHELL_OPEN_DIRS[cleaned.toLowerCase()];
  if (dirVec) {
    let bestName: string | undefined;
    let bestProj = -Infinity;
    for (const f of body.mesh.faces) {
      if (!f.name || !f.normal || !f.centroid || dot3(f.normal, dirVec) <= 0.85) continue;
      const proj = dot3(f.centroid, dirVec);
      if (proj > bestProj) { bestProj = proj; bestName = f.name; }
    }
    if (!bestName) throw new Error(`${construct} could not find a "${cleaned.toLowerCase()}" face on "${targetId}"`);
    return bestName;
  }
  const semanticCurved = resolveSemanticCurvedOrFilletFaces(body, cleaned, targetId, construct);
  if (semanticCurved.matched) return semanticCurved.names[0];
  const availableFaces = body.mesh.faces.map((f) => f.name).filter((n): n is string => Boolean(n));
  const faceRes = resolvePersistentFaceToken(cleaned, availableFaces);
  if (faceRes.match) return faceRes.match;
  const reqSuffix = cleaned.replace(/\bn\d+\./g, '');
  for (const f of body.mesh.faces) {
    const nf = f.nativeFaces?.find((item) => item.name === cleaned || item.name?.replace(/\bn\d+\./g, '') === reqSuffix);
    if (nf?.name) return nf.name;
  }
  throw new Error(`${construct} could not find face "${cleaned}" on "${targetId}"${formatRefCandidatesSuffix(faceRes)}`);
}

function resolveIndividualFaceName(body: SliceBody, rawToken: string, targetId: string, construct: string): string {
  const cleaned = unquote(rawToken);
  const name = resolveFaceNameOnBody(body, cleaned, targetId, construct);
  const df = body.mesh.faces.find((f) => f.name === name);
  if (df?.nativeFaces?.length) {
    if (/#\d+$/.test(cleaned)) {
      const reqSuffix = cleaned.replace(/\bn\d+\./g, '');
      const exactNf = df.nativeFaces.find((nf) => nf.name === cleaned || nf.name?.replace(/\bn\d+\./g, '') === reqSuffix);
      if (exactNf?.name) return exactNf.name;
    }
    const single = df.nativeFaces.find((nf) => nf.name && !nf.name.includes('+'));
    if (single?.name) return single.name;
  }
  return name;
}

function resolveEdgesOnBrep(brep: Brep, rawTokens: readonly string[], bodyId: string, label: string): string[] {
  const allNames = brep.edges.map((e) => e.name).filter((n): n is string => Boolean(n));
  if (allNames.length === 0) throw new Error(`${label}: "${bodyId}" has no named edges`);
  const vertById = new Map(brep.vertices.map((v) => [v.id, v.point]));
  const rankContext = rawTokens.map(unquote);
  const out: string[] = [];
  for (const raw of rawTokens) {
    const tok = unquote(raw);
    const lower = tok.toLowerCase();
    if (lower === 'all') {
      for (const n of allNames) if (!out.includes(n)) out.push(n);
      continue;
    }
    const byId = brep.edges.find((e) => e.id === tok);
    if (byId?.name) { if (!out.includes(byId.name)) out.push(byId.name); continue; }
    const edgeRes = resolvePersistentEdgeToken(tok, allNames, rankContext);
    if (edgeRes.match) {
      if (!out.includes(edgeRes.match)) out.push(edgeRes.match);
      continue;
    }
    const dir = SHELL_OPEN_DIRS[lower];
    if (dir) {
      let best: { name: string; proj: number } | null = null;
      for (const e of brep.edges) {
        if (!e.name) continue;
        const a = vertById.get(e.vertices[0]) ?? [0, 0, 0];
        const b = vertById.get(e.vertices[1]) ?? a;
        const proj = dot3([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5], dir);
        if (!best || proj > best.proj) best = { name: e.name, proj };
      }
      if (best && !out.includes(best.name)) { out.push(best.name); continue; }
    }
    throw new Error(`${label}: could not find edge "${tok}" on "${bodyId}"${formatRefCandidatesSuffix(edgeRes)}`);
  }
  return out;
}

function preserveUnstitchedSiblings(
  targetRec: BodyRecord,
  targetId: string,
  localBodies: Map<string, BodyRecord>,
): void {
  if (!targetRec.detachedSide || !targetRec.partCount || targetRec.partCount <= 1) return;
  const origNodeIdx = targetRec.nodeIdx;
  const count = targetRec.partCount;
  for (let k = 0; k < count; k++) {
    const s = `part${k}` as const;
    if (s === targetRec.detachedSide) continue;
    let remId = count > 2 ? `${targetId}_rem_${k}` : `${targetId}_rem`;
    let suffix = 2;
    while (localBodies.has(remId)) remId = `${targetId}_rem_${suffix++}`;
    localBodies.set(remId, {
      nodeIdx: origNodeIdx,
      rootIdx: origNodeIdx,
      side: s,
      consumed: false,
      color: targetRec.color,
      material: targetRec.material,
    });
  }
}

function applyModifierOutput(
  targetRec: BodyRecord,
  outId: string,
  targetId: string,
  nodeIdx: number,
  localBodies: Map<string, BodyRecord>,
  extra?: Partial<BodyRecord>,
): void {
  preserveUnstitchedSiblings(targetRec, targetId, localBodies);
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.detachedSide = extra?.detachedSide;
    targetRec.partCount = extra?.partCount;
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: targetRec.color, material: targetRec.material, ...(extra ?? {}) });
  }
}

function parseOptionalFaceList(kv: Record<string, string>, sliceBody: SliceBody, targetId: string, construct: string): string[] | undefined {
  if (kv.face !== undefined && kv.faces !== undefined) throw new Error(`${construct}: specify face= or faces=[...], not both`);
  const rawItems = kv.face !== undefined
    ? [kv.face]
    : kv.faces !== undefined
      ? parseBracketList(kv.faces, `${construct} faces`)
      : undefined;
  if (!rawItems) return undefined;
  if (rawItems.length === 0) throw new Error(`${construct} faces list must not be empty`);
  const out: string[] = [];
  for (const item of rawItems) {
    const cleanedItem = unquote(item);
    if (isFaceSelectorDsl(cleanedItem)) {
      for (const nm of evaluateFaceSelectorDsl(sliceBody.mesh, cleanedItem, targetId, construct)) {
        if (!out.includes(nm)) out.push(nm);
      }
      continue;
    }
    const sem = resolveSemanticCurvedOrFilletFaces(sliceBody, item, targetId, construct, { allowMultiple: true });
    const names = sem.matched ? sem.names : [resolveFaceNameOnBody(sliceBody, item, targetId, construct)];
    for (const nm of names) {
      if (!out.includes(nm)) out.push(nm);
    }
  }
  return out;
}

function requireBody(localBodies: ReadonlyMap<string, BodyRecord>, id: string, construct: string): BodyRecord {
  const rec = localBodies.get(id);
  if (!rec || rec.consumed) {
    const grp = rec?.splitGroup;
    if (grp) {
      throw new Error(`Unknown body "${id}" in ${construct} (split keep=both created halves: ${grp.posId}, ${grp.negId}; candidates: ${grp.posId}, ${grp.negId})`);
    }
    throw new Error(`Unknown body "${id}" in ${construct}`);
  }
  return rec;
}

function emitRuledSurface(
  rawHeader: string, env: Readonly<Record<string, number>>, scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>, failedSketches: ReadonlySet<string>,
): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error('ruled_surface requires syntax: ruled_surface <id> {from <bodyId> edges=[...] | curves=[...]} length=<e>');
  const [, id, restRaw] = m;
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const fromMatch = restRaw.trim().match(/^from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  const kv = parseKvArgs(fromMatch ? fromMatch[2] : restRaw);
  assertAllowedKvKeys(kv, VALID_RULED_KEYS, 'ruled_surface');
  const fromBody = fromMatch ? fromMatch[1] : kv.from ? parseIdent(kv.from) : undefined;
  if ((fromBody !== undefined) === (kv.curves !== undefined)) {
    throw new Error('ruled_surface requires either from <bodyId> edges=[...] or curves=[...], not both');
  }
  if (kv.length === undefined) throw new Error('ruled_surface requires length=<mm>');
  const length = evalLengthExpr(kv.length, env, 'ruled_surface length');
  if (!Number.isFinite(length) || length <= 0) throw new Error(`ruled_surface length must be finite and > 0, got "${kv.length}"`);
  const directionMode = parseChoice(kv.mode, ['normal', 'tangent', 'direction'] as const, 'ruled_surface mode');
  const cornerMode = parseChoice(kv.corner, ['miter', 'split'] as const, 'ruled_surface corner');
  const draftAngle = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'ruled_surface draft') : undefined;
  if (draftAngle !== undefined && (!Number.isFinite(draftAngle) || Math.abs(draftAngle) >= 89)) {
    throw new Error(`ruled_surface draft must be finite in (-89..89) deg, got "${kv.draft}"`);
  }
  let direction: [number, number, number] | undefined;
  if (kv.dir !== undefined) {
    direction = parseVec3(kv.dir, env, [0, 0, 1], 'scalar', 'ruled_surface dir');
    if (Math.hypot(direction[0], direction[1], direction[2]) <= 1e-9) throw new Error('ruled_surface dir must be a finite non-zero vector');
  }
  if (directionMode === 'direction' && !direction) throw new Error('ruled_surface mode=direction requires dir=[dx,dy,dz]');
  const flip = parseStrictBool(kv.flip, 'flip', false);
  const common = {
    version: 1 as const, length,
    ...(directionMode ? { directionMode } : {}),
    ...(draftAngle !== undefined ? { draftAngle } : {}),
    ...(direction ? { direction } : {}),
    ...(flip ? { flip: true } : {}),
    ...(cornerMode ? { cornerMode } : {}),
  };
  let node: Extract<ModelNode, { kind: 'ruled-surface' }>;
  if (fromBody !== undefined) {
    const rec = requireBody(localBodies, fromBody, 'ruled_surface');
    if (kv.edges === undefined) throw new Error('ruled_surface from <bodyId> requires edges=[...]');
    const edgeTokens = parseBracketList(kv.edges, 'ruled_surface edges');
    if (edgeTokens.length === 0) throw new Error('ruled_surface edges list must not be empty');
    const edges = resolveEdgesOnBrep(getBrepForBody(ctx, rec, fromBody, 'ruled_surface'), edgeTokens, fromBody, 'ruled_surface');
    let referenceFace: string | undefined;
    if (kv.ref_face !== undefined) {
      const slice = ctx.evaluateTargetSlice(rec.nodeIdx);
      if (!slice.ok) throw new Error(`ruled_surface cannot inspect "${fromBody}": ${slice.errorMessage}`);
      referenceFace = resolveFaceNameOnBody(slice.body, kv.ref_face, fromBody, 'ruled_surface');
    }
    node = { kind: 'ruled-surface', parent: { node: rec.nodeIdx, side: rec.side ?? 'solid' }, edges, ...(referenceFace ? { referenceFace } : {}), ...common };
  } else {
    const items = parseBracketList(kv.curves, 'ruled_surface curves');
    if (items.length === 0) throw new Error('ruled_surface curves list must not be empty');
    const curves = [];
    for (let idx = 0; idx < items.length; idx++) {
      const parsed = parseCurveSpec3D(items[idx], env, sketches, failedSketches, `ruled_surface curves[${idx}]`);
      if (parsed === 'skip') return;
      curves.push({ kind: 'curve' as const, id: `r${idx}`, ...parsed });
    }
    let referenceNormal: [number, number, number] | undefined;
    if (kv.ref_normal !== undefined) {
      referenceNormal = parseVec3(kv.ref_normal, env, [0, 0, 1], 'scalar', 'ruled_surface ref_normal');
      if (Math.hypot(referenceNormal[0], referenceNormal[1], referenceNormal[2]) <= 1e-9) {
        throw new Error('ruled_surface ref_normal must be a finite non-zero vector');
      }
    }
    node = { kind: 'ruled-surface', curves, ...(referenceNormal ? { referenceNormal } : {}), ...common };
  }
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`ruled_surface failed for "${id}": ${probe.errorMessage}`);
  const rootIdx = ctx.pushNode(node);
  const finalIdx = ctx.applyTransforms(rootIdx, parseAngleVec3(kv.rot, env, [0, 0, 0], 'ruled_surface rot'), parseVec3(kv.at, env, [0, 0, 0], 'length', 'ruled_surface at'));
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, consumed: false, color: look.color, material: look.material });
}

function emitExtendSurface(rawHeader: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'extend_surface');
  const targetRec = requireBody(localBodies, targetId, 'extend_surface');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_EXTEND_KEYS, 'extend_surface');
  const dRaw = kv.d ?? kv.distance;
  if (dRaw === undefined) throw new Error('extend_surface requires d=<mm>');
  const distance = evalLengthExpr(dRaw, env, 'extend_surface d');
  if (!Number.isFinite(distance) || distance <= 0) throw new Error(`extend_surface d must be finite and > 0, got "${dRaw}"`);
  if (kv.edges !== undefined && kv.side !== undefined) throw new Error('extend_surface: specify edges=[...] or side=..., not both');
  const side = parseChoice(kv.side, ['u-min', 'u-max', 'v-min', 'v-max'] as const, 'extend_surface side');
  const mode = parseChoice(kv.mode, ['linear', 'natural'] as const, 'extend_surface mode');
  let edges: string[] | undefined;
  if (kv.edges !== undefined) {
    const tokens = parseBracketList(kv.edges, 'extend_surface edges');
    if (tokens.length === 0) throw new Error('extend_surface edges list must not be empty');
    edges = resolveEdgesOnBrep(getBrepForBody(ctx, targetRec, targetId, 'extend_surface'), tokens, targetId, 'extend_surface');
  }
  const outId = resolveAlias(kv, trailingAlias, targetId, 'extend_surface', localBodies);
  const parentSide = targetRec.detachedSide ?? targetRec.side ?? 'solid';
  const node: Extract<ModelNode, { kind: 'extend-surface' }> = {
    kind: 'extend-surface', version: 1, parent: { node: targetRec.nodeIdx, side: parentSide },
    ...(edges ? { edges } : {}), ...(side ? { side } : {}), distance, ...(mode ? { mode } : {}),
  };
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`extend_surface failed on "${targetId}": ${probe.errorMessage}`);
  applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
}

function emitReplaceFace(rawHeader: string, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'replace_face');
  const targetRec = requireBody(localBodies, targetId, 'replace_face');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_REPLACE_KEYS, 'replace_face');
  if (!kv.face) throw new Error('replace_face requires face=<name|dir>');
  if (!kv.sheet) throw new Error('replace_face requires sheet=<bodyId>');
  const sheetId = parseIdent(kv.sheet);
  if (!sheetId) throw new Error(`Invalid replace_face sheet identifier "${kv.sheet}"`);
  const sheetRec = requireBody(localBodies, sheetId, 'replace_face');
  if (sheetId === targetId) throw new Error('replace_face sheet cannot be the same body as target');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'replace_face', localBodies);
  const consume = parseStrictBool(kv.consume, 'consume', true);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`replace_face cannot inspect "${targetId}": ${slice.errorMessage}`);
  const faceName = resolveIndividualFaceName(slice.body, kv.face, targetId, 'replace_face');
  const sigs = buildFaceSigMap(slice.body, [faceName]);
  const node: ModelNode = {
    kind: 'replace-face', parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
    faces: [faceName] as [string], sheet: { node: sheetRec.nodeIdx, side: sheetRec.side ?? 'solid' },
    ...(Object.keys(sigs).length > 0 ? { sigs } : {}),
  } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`replace_face failed on "${targetId}": ${probe.errorMessage}`);
  applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
  if (consume) sheetRec.consumed = true;
}

function emitUntrimOrUnstitch(kind: 'untrim-surface' | 'unstitch-surface', rawHeader: string, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const construct = kind === 'untrim-surface' ? 'untrim_surface' : 'unstitch_surface';
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, construct);
  const targetRec = requireBody(localBodies, targetId, construct);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, kind === 'untrim-surface' ? VALID_UNTRIM_KEYS : VALID_UNSTITCH_KEYS, construct);
  const outId = resolveAlias(kv, trailingAlias, targetId, construct, localBodies);
  const parentSide = targetRec.detachedSide ?? targetRec.side ?? 'solid';
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx, parentSide);
  if (!slice.ok) throw new Error(`${construct} cannot inspect "${targetId}": ${slice.errorMessage}`);
  const faces = parseOptionalFaceList(kv, slice.body, targetId, construct);
  if (kind === 'untrim-surface') {
    const mode = parseChoice(kv.mode, ['internal', 'all'] as const, 'untrim_surface mode');
    const keepParent = parseStrictBool(kv.keep_parent, 'keep_parent', false);
    if (keepParent && outId === targetId) throw new Error('untrim_surface keep_parent=true requires an alias "as <id>"');
    const node: Extract<ModelNode, { kind: 'untrim-surface' }> = {
      kind: 'untrim-surface', version: 1, parent: { node: targetRec.nodeIdx, side: parentSide },
      ...(faces ? { faces } : {}), ...(mode ? { mode } : {}), ...(keepParent ? { keepParent: true } : {}),
    };
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) throw new Error(`untrim_surface failed on "${targetId}": ${probe.errorMessage}`);
    const idx = ctx.pushNode(node);
    if (keepParent) localBodies.set(outId, { nodeIdx: idx, rootIdx: idx, consumed: false, color: targetRec.color, material: targetRec.material });
    else applyModifierOutput(targetRec, outId, targetId, idx, localBodies);
    return;
  }
  const node: Extract<ModelNode, { kind: 'unstitch-surface' }> = {
    kind: 'unstitch-surface', version: 1, parent: { node: targetRec.nodeIdx, side: parentSide },
    ...(faces ? { faces } : {}),
  };
  const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetRec.nodeIdx], node);
  const entries = partBreps(subDoc);
  const matching = entries.filter((e) => e.key === targetKey || e.key.startsWith(`${targetKey}_part`));
  if (matching.length === 0) throw new Error(`unstitch_surface failed on "${targetId}": produced 0 pieces`);
  if (matching.length > 1) node.pieces = matching.length;
  const detachedSide = faces?.length === 1 && matching.length >= 2 ? (`part${matching.length - 1}` as const) : undefined;
  applyModifierOutput(
    targetRec,
    outId,
    targetId,
    ctx.pushNode(node),
    localBodies,
    matching.length > 1
      ? { partCount: matching.length, ...(detachedSide ? { detachedSide } : {}) }
      : undefined,
  );
}

function emitReverseSurface(rawHeader: string, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'reverse_surface');
  const targetRec = requireBody(localBodies, targetId, 'reverse_surface');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_REVERSE_KEYS, 'reverse_surface');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'reverse_surface', localBodies);
  const parentSide = targetRec.detachedSide ?? targetRec.side ?? 'solid';
  const node: Extract<ModelNode, { kind: 'reverse-surface' }> = { kind: 'reverse-surface', version: 1, parent: { node: targetRec.nodeIdx, side: parentSide } };
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`reverse_surface failed on "${targetId}": ${probe.errorMessage}`);
  applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
}

function emitBoundaryFill(rawHeader: string, env: Readonly<Record<string, number>>, scope: GeometryScopeSpec, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error('boundary_fill requires syntax: boundary_fill <id> tools=[<bodyId|plane(...)>, ...]');
  const [, id, rest] = m;
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BOUNDARY_KEYS, 'boundary_fill');
  if (!kv.tools) throw new Error('boundary_fill requires tools=[...]');
  const toolItems = parseBracketList(kv.tools, 'boundary_fill tools');
  if (toolItems.length < 2) throw new Error('boundary_fill requires at least 2 tools');
  const tools: Extract<ModelNode, { kind: 'boundary-fill' }>['tools'] = [];
  const toolRecs: BodyRecord[] = [];
  for (const item of toolItems) {
    const pm = item.match(/^plane\(([\s\S]+)\)$/i);
    if (pm) {
      const pkv = parseKvArgs(splitTopLevelCommas(pm[1]).join(' '));
      assertAllowedKvKeys(pkv, VALID_BOUNDARY_PLANE_KEYS, 'boundary_fill plane');
      if (!pkv.normal) throw new Error(`boundary_fill plane(...) requires normal=[nx,ny,nz], got "${item}"`);
      const normal = parseVec3(pkv.normal, env, [0, 0, 1], 'scalar', 'boundary_fill plane normal');
      if (Math.hypot(normal[0], normal[1], normal[2]) <= 1e-9) throw new Error('boundary_fill plane normal must be a finite non-zero vector');
      const origin = pkv.origin ? parseVec3(pkv.origin, env, [0, 0, 0], 'length', 'boundary_fill plane origin') : [0, 0, 0] as [number, number, number];
      tools.push({ kind: 'plane', origin, normal });
      continue;
    }
    const tid = parseIdent(item);
    if (!tid) throw new Error(`Invalid boundary_fill tool "${item}" (expected body identifier or plane(...))`);
    const rec = requireBody(localBodies, tid, 'boundary_fill');
    tools.push({ kind: 'body', target: { node: rec.nodeIdx, side: rec.side ?? 'solid' } });
    toolRecs.push(rec);
  }
  if (Number(kv.select !== undefined) + Number(kv.indices !== undefined) + Number(kv.seeds !== undefined) > 1) {
    throw new Error('boundary_fill: specify at most one of select=, indices=[...], or seeds=[[...]]');
  }
  let select: Extract<ModelNode, { kind: 'boundary-fill' }>['select'];
  if (kv.select !== undefined) {
    select = parseChoice(kv.select, ['largest', 'all', 'outer-added'] as const, 'boundary_fill select');
  } else if (kv.indices !== undefined) {
    const rawIdx = parseBracketList(kv.indices, 'boundary_fill indices');
    if (rawIdx.length === 0) throw new Error('boundary_fill indices must not be empty');
    select = {
      indices: rawIdx.map((tok) => {
        const v = Number(tok);
        if (!Number.isInteger(v) || v < 0) throw new Error(`Invalid boundary_fill cell index "${tok}"`);
        return v;
      }),
    };
  } else if (kv.seeds !== undefined) {
    const rawSeeds = parseBracketList(kv.seeds, 'boundary_fill seeds');
    if (rawSeeds.length === 0) throw new Error('boundary_fill seeds must not be empty');
    select = { seedPoints: rawSeeds.map((s) => parseVec3(s, env, [0, 0, 0], 'length', 'boundary_fill seed')) };
  }
  const consume = parseStrictBool(kv.consume, 'consume', false);
  const node: Extract<ModelNode, { kind: 'boundary-fill' }> = {
    kind: 'boundary-fill', version: 1, tools,
    ...(select !== undefined ? { select } : {}), ...(consume ? { consume: true } : {}),
  };
  const rootIndices = tools.filter((t): t is { kind: 'body'; target: { node: number; side: Side } } => t.kind === 'body').map((t) => t.target.node);
  const { subDoc, targetKey } = ctx.buildNodeSliceDoc(rootIndices, node);
  const entries = partBreps(subDoc);
  const matching = entries.filter((e) => e.key === targetKey || e.key.startsWith(`${targetKey}_part`));
  if (matching.length === 0) throw new Error(`boundary_fill failed for "${id}": no closed cell found`);
  const partCount = matching.length > 1 ? matching.length : undefined;
  const rootIdx = ctx.pushNode(node);
  if (consume) for (const r of toolRecs) r.consumed = true;
  const finalIdx = ctx.applyTransforms(rootIdx, parseAngleVec3(kv.rot, env, [0, 0, 0], 'boundary_fill rot'), parseVec3(kv.at, env, [0, 0, 0], 'length', 'boundary_fill at'));
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, consumed: false, color: look.color, material: look.material, ...(partCount ? { partCount } : {}) });
}

function emitFaceDome(rawHeader: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'face_dome');
  const targetRec = requireBody(localBodies, targetId, 'face_dome');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_DOME_KEYS, 'face_dome');
  if (!kv.face) throw new Error('face_dome requires face=<name|dir>');
  const hRaw = kv.h ?? kv.height;
  if (hRaw === undefined) throw new Error('face_dome requires h=<mm>');
  const height = evalLengthExpr(hRaw, env, 'face_dome h');
  if (!Number.isFinite(height) || height <= 0) throw new Error(`face_dome h must be finite and > 0, got "${hRaw}"`);
  const shape = parseChoice(kv.shape, ['elliptical', 'spherical'] as const, 'face_dome shape');
  const direction = parseChoice(kv.dir, ['convex', 'concave'] as const, 'face_dome dir');
  const inset = kv.inset !== undefined ? evalLengthExpr(kv.inset, env, 'face_dome inset') : undefined;
  if (inset !== undefined && (!Number.isFinite(inset) || inset < 0)) throw new Error(`face_dome inset must be finite and >= 0, got "${kv.inset}"`);
  const continuous = kv.continuous !== undefined ? parseStrictBool(kv.continuous, 'continuous', true) : undefined;
  const outId = resolveAlias(kv, trailingAlias, targetId, 'face_dome', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`face_dome cannot inspect "${targetId}": ${slice.errorMessage}`);
  const rawFaceTok = unquote(kv.face);
  const domeFaces = isFaceSelectorDsl(rawFaceTok)
    ? evaluateFaceSelectorDsl(slice.body.mesh, rawFaceTok, targetId, 'face_dome')
    : [resolveIndividualFaceName(slice.body, kv.face, targetId, 'face_dome')];
  let curNodeIdx = targetRec.nodeIdx;
  let curSide: Side = targetRec.side ?? 'solid';
  for (const face of domeFaces) {
    const node: Extract<ModelNode, { kind: 'face-dome' }> = {
      kind: 'face-dome', parent: { node: curNodeIdx, side: curSide }, face, height,
      ...(shape ? { shape } : {}), ...(direction ? { direction } : {}),
      ...(inset !== undefined ? { inset } : {}), ...(continuous === false ? { continuous: false } : {}),
    };
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) throw new Error(`face_dome failed on "${targetId}": ${probe.errorMessage}`);
    curNodeIdx = ctx.pushNode(node);
    curSide = 'solid';
  }
  applyModifierOutput(targetRec, outId, targetId, curNodeIdx, localBodies);
}

function emitFaceFilletOrFullRound(kind: 'face-fillet' | 'full-round', rawHeader: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const construct = kind === 'face-fillet' ? 'face_fillet' : 'full_round';
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, construct);
  const targetRec = requireBody(localBodies, targetId, construct);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, kind === 'face-fillet' ? VALID_FACE_FILLET_KEYS : VALID_FULL_ROUND_KEYS, construct);
  if (kind === 'face-fillet') {
    if (!kv.faces) throw new Error('face_fillet requires faces=[<f1>, <f2>]');
    const items = parseBracketList(kv.faces, 'face_fillet faces');
    const hasDsl = items.some((it) => isFaceSelectorDsl(unquote(it)));
    if (!hasDsl && items.length !== 2) throw new Error(`face_fillet requires exactly 2 faces (got ${items.length})`);
    const outId = resolveAlias(kv, trailingAlias, targetId, construct, localBodies);
    const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
    if (!slice.ok) throw new Error(`face_fillet cannot inspect "${targetId}": ${slice.errorMessage}`);
    const resolved: string[] = [];
    for (const item of items) {
      const tok = unquote(item);
      const names = isFaceSelectorDsl(tok)
        ? evaluateFaceSelectorDsl(slice.body.mesh, tok, targetId, construct)
        : [resolveIndividualFaceName(slice.body, item, targetId, construct)];
      for (const nm of names) if (!resolved.includes(nm)) resolved.push(nm);
    }
    if (resolved.length !== 2) throw new Error(`face_fillet requires 2 distinct faces (got ${resolved.length})`);
    const sigs = buildFaceSigMap(slice.body, resolved);
    const rRaw = kv.r ?? kv.radius;
    if (rRaw === undefined) throw new Error('face_fillet requires r=<mm>');
    const radius = evalLengthExpr(rRaw, env, 'face_fillet r');
    if (!Number.isFinite(radius) || radius <= 0) throw new Error(`face_fillet r must be finite and > 0, got "${rRaw}"`);
    const node: ModelNode = { kind: 'face-fillet', parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' }, faces: [resolved[0], resolved[1]] as [string, string], radius, ...(Object.keys(sigs).length > 0 ? { sigs } : {}) } as ModelNode;
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) throw new Error(`face_fillet failed on "${targetId}": ${probe.errorMessage}`);
    applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
    return;
  }
  const outId = resolveAlias(kv, trailingAlias, targetId, construct, localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`full_round cannot inspect "${targetId}": ${slice.errorMessage}`);
  if ((kv.face === undefined) === (kv.faces === undefined)) {
    throw new Error('full_round requires exactly one of face=<name|dir> or faces=[<f1>, ...]');
  }
  const items = kv.face !== undefined ? [kv.face] : parseBracketList(kv.faces, 'full_round faces');
  if (items.length === 0) throw new Error('full_round faces list must not be empty');
  const resolved: string[] = [];
  for (const item of items) {
    const tok = unquote(item);
    const names = isFaceSelectorDsl(tok)
      ? evaluateFaceSelectorDsl(slice.body.mesh, tok, targetId, construct)
      : [resolveIndividualFaceName(slice.body, item, targetId, construct)];
    for (const nm of names) {
      if (!resolved.includes(nm)) resolved.push(nm);
    }
  }
  const sigs = buildFaceSigMap(slice.body, resolved);
  const along = parseChoice(kv.along, ['x', 'y'] as const, 'full_round along');
  const node: ModelNode = { kind: 'full-round', parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' }, faces: resolved, ...(along ? { along } : {}), ...(Object.keys(sigs).length > 0 ? { sigs } : {}) } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`full_round failed on "${targetId}": ${probe.errorMessage}`);
  applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
}

function emitTransformFace(rawHeader: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'transform_face');
  const targetRec = requireBody(localBodies, targetId, 'transform_face');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_TRANSFORM_FACE_KEYS, 'transform_face');
  const mode = parseChoice(kv.mode, ['translate', 'rotate', 'normal-offset', 'resize-cylinder'] as const, 'transform_face mode');
  if (!mode) throw new Error('transform_face requires mode=translate|rotate|normal-offset|resize-cylinder');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'transform_face', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`transform_face cannot inspect "${targetId}": ${slice.errorMessage}`);
  const faces = parseOptionalFaceList(kv, slice.body, targetId, 'transform_face');
  if (!faces || faces.length === 0) throw new Error('transform_face requires face=<name|dir> or faces=[...]');
  const sigs = buildFaceSigMap(slice.body, faces);
  const node: Extract<ModelNode, { kind: 'transform-face' }> = {
    kind: 'transform-face', parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' }, faces, mode,
    ...(Object.keys(sigs).length > 0 ? { sigs } : {}),
  } as Extract<ModelNode, { kind: 'transform-face' }>;
  if (mode === 'normal-offset') {
    const dRaw = kv.d ?? kv.distance;
    if (dRaw === undefined) throw new Error('transform_face mode=normal-offset requires d=<mm>');
    const d = evalLengthExpr(dRaw, env, 'transform_face d');
    if (!Number.isFinite(d) || Math.abs(d) <= 1e-9) throw new Error('transform_face d must be finite and non-zero');
    node.distance = d;
  } else if (mode === 'translate') {
    if (!kv.offset) throw new Error('transform_face mode=translate requires offset=[dx,dy,dz]');
    const off = parseVec3(kv.offset, env, [0, 0, 0], 'length', 'transform_face offset');
    if (Math.hypot(off[0], off[1], off[2]) <= 1e-9) throw new Error('transform_face offset must be non-zero');
    node.offset = off;
  } else if (mode === 'rotate') {
    if (kv.angle === undefined) throw new Error('transform_face mode=rotate requires angle=<deg>');
    const angle = evalAngleExpr(kv.angle, env, 'transform_face angle');
    if (!Number.isFinite(angle) || Math.abs(angle) <= 1e-9) throw new Error('transform_face angle must be finite and non-zero');
    node.angle = angle;
    if (kv.pivot !== undefined) node.pivot = parseVec3(kv.pivot, env, [0, 0, 0], 'length', 'transform_face pivot');
    if (kv.axis !== undefined) {
      const aLow = unquote(kv.axis).toLowerCase();
      if (aLow === 'x' || aLow === 'y' || aLow === 'z') node.axis = aLow;
      else {
        const av = parseVec3(kv.axis, env, [0, 0, 1], 'scalar', 'transform_face axis');
        if (Math.hypot(av[0], av[1], av[2]) <= 1e-9) throw new Error('transform_face axis must be non-zero');
        node.axis = av;
      }
    } else node.axis = 'z';
  } else {
    const rRaw = kv.r ?? kv.radius;
    if (rRaw === undefined) throw new Error('transform_face mode=resize-cylinder requires r=<mm>');
    const r = evalLengthExpr(rRaw, env, 'transform_face r');
    if (!Number.isFinite(r) || r <= 0) throw new Error('transform_face r must be finite and > 0');
    node.radius = r;
  }
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`transform_face failed on "${targetId}": ${probe.errorMessage}`);
  applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
}

function emitThinExtrude(
  rawHeader: string, env: Readonly<Record<string, number>>, scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>, failedSketches: ReadonlySet<string>,
): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (!m) throw new Error('thin_extrude requires syntax: thin_extrude <id> from <sketchId> t=<e> depth=<e>');
  const [, id, skId, rest] = m;
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const sk = sketches.get(skId);
  if (!sk) { if (failedSketches.has(skId)) return; throw new Error(`Unknown sketch "${skId}" in thin_extrude`); }
  const kv = parseKvArgs(rest);
  assertCommandSpecKeys(kv, 'thin_extrude');
  const tRaw = kv.t ?? kv.wall;
  const dRaw = kv.depth ?? kv.height;
  if (tRaw === undefined) throw new Error('thin_extrude requires t=<mm>');
  if (dRaw === undefined) throw new Error('thin_extrude requires depth=<mm>');
  const wallThickness = evalLengthExpr(tRaw, env, 'thin_extrude t');
  const height = evalLengthExpr(dRaw, env, 'thin_extrude depth');
  if (!Number.isFinite(wallThickness) || wallThickness <= 0) throw new Error('thin_extrude t must be finite and > 0');
  if (!Number.isFinite(height) || height <= 0) throw new Error('thin_extrude depth must be finite and > 0');
  const wallSide = parseChoice(kv.wall_side, ['one-side', 'other-side', 'symmetric'] as const, 'thin_extrude wall_side');
  const endCap = parseChoice(kv.end_cap, ['miter', 'round', 'square'] as const, 'thin_extrude end_cap');
  const extent = parseChoice(kv.extent, ['blind', 'symmetric', 'two-sided'] as const, 'thin_extrude extent');
  const height2 = kv.depth2 !== undefined ? evalLengthExpr(kv.depth2, env, 'thin_extrude depth2') : undefined;
  if (extent === 'two-sided' && (height2 === undefined || !Number.isFinite(height2) || height2 <= 0)) {
    throw new Error('thin_extrude extent=two-sided requires depth2 > 0');
  }
  const from = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'thin_extrude offset') : undefined;
  const draft = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'thin_extrude draft') : undefined;
  const draft2 = kv.draft2 !== undefined ? evalAngleExpr(kv.draft2, env, 'thin_extrude draft2') : undefined;
  let thinProfileNode = sk.profileNode;
  if (sk.pathCornerR !== undefined && sk.profileNode.profile === 'polygon') {
    if (sk.pathPoints3D) {
      const o = sk.plane.origin;
      const n = sk.plane.normal;
      for (const p of sk.pathPoints3D) {
        const d = dot3([p[0] - Number(o[0]), p[1] - Number(o[1]), p[2] - Number(o[2])], n);
        if (!Number.isFinite(d) || Math.abs(d) > 1e-4) {
          throw new Error(`thin_extrude path "${skId}" with corner_r must lie on the sketch plane`);
        }
      }
    }
    const pts2 = sk.profileNode.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
    thinProfileNode = buildFilletedOpenPathLoopNode(pts2, sk.pathCornerR, sk.plane);
  } else if (sk.profileNode.profile !== 'curve' && sk.splineSweepPath && sk.isPath) {
    thinProfileNode = { kind: 'sketch', profile: 'curve', curves: [sk.splineSweepPath], closed: false, plane: sk.plane };
  }
  const skIdx = ctx.pushNode(thinProfileNode);
  const node: Extract<ModelNode, { kind: 'thin-extrude' }> = {
    kind: 'thin-extrude', sketch: skIdx, wallThickness, height,
    ...(wallSide ? { wallSide } : {}), ...(endCap ? { endCap } : {}), ...(extent ? { extent } : {}),
    ...(height2 !== undefined ? { height2 } : {}), ...(from !== undefined ? { from } : {}),
    ...(draft !== undefined ? { draft } : {}), ...(draft2 !== undefined ? { draft2 } : {}),
  };
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) {
    if (skIdx === ctx.nodes.length - 1) ctx.nodes.pop();
    throw new Error(`thin_extrude failed for "${id}": ${probe.errorMessage}`);
  }
  const rootIdx = ctx.pushNode(node);
  const finalIdx = ctx.applyTransforms(rootIdx, parseAngleVec3(kv.rot, env, [0, 0, 0], 'thin_extrude rot'), parseVec3(kv.at, env, [0, 0, 0], 'length', 'thin_extrude at'));
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, consumed: false, color: look.color, material: look.material });
}

function emitRailRevolve(
  rawHeader: string, env: Readonly<Record<string, number>>, scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>, failedSketches: ReadonlySet<string>,
): void {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error('rail_revolve requires syntax: rail_revolve <id> profile=<sketchId> rail=<sketchId>');
  const [, id, rest] = m;
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_RAIL_REVOLVE_KEYS, 'rail_revolve');
  if (!kv.profile || !kv.rail) throw new Error('rail_revolve requires both profile=<sketchId> and rail=<sketchId>');
  const profId = parseIdent(kv.profile);
  const railId = parseIdent(kv.rail);
  if (!profId || !railId) throw new Error('rail_revolve profile and rail must be valid sketch identifiers');
  const profSk = sketches.get(profId);
  const railSk = sketches.get(railId);
  if (!profSk) { if (failedSketches.has(profId)) return; throw new Error(`Unknown profile sketch "${profId}" in rail_revolve`); }
  if (!railSk) { if (failedSketches.has(railId)) return; throw new Error(`Unknown rail sketch "${railId}" in rail_revolve`); }
  let axisSpec: Extract<ModelNode, { kind: 'rail-revolve' }>['axis'];
  if (kv.axis !== undefined || kv.origin !== undefined) {
    const aRaw = parseChoice(kv.axis ?? 'z', ['x', 'y', 'z'] as const, 'rail_revolve axis')!;
    if (aRaw === 'z') {
      axisSpec = { origin: kv.origin ? parseVec3(kv.origin, env, [0, 0, 0], 'length', 'rail_revolve origin') : [0, 0, 0], direction: [0, 0, 1] };
    } else {
      axisSpec = { origin: kv.origin ? parseVec2(kv.origin, env, 'length', 'rail_revolve origin') : [0, 0], direction: aRaw as Extract<Axis, 'x' | 'y'> };
    }
  }
  const scaleMode = parseChoice(kv.scale_mode, ['radial-proportional', 'rigid-offset'] as const, 'rail_revolve scale_mode');
  const refR = kv.ref_r !== undefined ? evalLengthExpr(kv.ref_r, env, 'rail_revolve ref_r') : undefined;
  if (refR !== undefined && (!Number.isFinite(refR) || refR <= 0)) throw new Error(`rail_revolve ref_r must be finite and > 0, got "${kv.ref_r}"`);
  const capEnds = kv.cap_ends !== undefined ? parseStrictBool(kv.cap_ends, 'cap_ends', true) : undefined;
  const solid = kv.solid !== undefined ? parseStrictBool(kv.solid, 'solid', true) : undefined;
  const baseLen = ctx.nodes.length;
  const profileIdx = ctx.pushNode(profSk.profileNode);
  const railIdx = ctx.pushNode(railSk.profileNode);
  const node: Extract<ModelNode, { kind: 'rail-revolve' }> = {
    kind: 'rail-revolve', version: 1, profile: profileIdx, rail: railIdx,
    ...(axisSpec ? { axis: axisSpec } : {}), ...(scaleMode ? { scaleMode } : {}),
    ...(refR !== undefined ? { referenceRadius: refR } : {}),
    ...(capEnds === false ? { capEnds: false } : {}), ...(solid === false ? { solid: false } : {}),
  };
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) {
    ctx.nodes.length = baseLen;
    throw new Error(`rail_revolve failed for "${id}": ${probe.errorMessage}`);
  }
  const rootIdx = ctx.pushNode(node);
  const finalIdx = ctx.applyTransforms(rootIdx, parseAngleVec3(kv.rot, env, [0, 0, 0], 'rail_revolve rot'), parseVec3(kv.at, env, [0, 0, 0], 'length', 'rail_revolve at'));
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx, consumed: false, color: look.color, material: look.material });
}

function emitCylindricalWrap(
  rawHeader: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(rawHeader, 'cylindrical_wrap');
  const explicitTrailingAs = /\bas\s+[A-Za-z_][A-Za-z0-9_]*\s*$/i.test(rawHeader) ? trailingAlias : undefined;
  const targetRec = requireBody(localBodies, targetId, 'cylindrical_wrap');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CYL_WRAP_KEYS, 'cylindrical_wrap');
  if (kv.sketch !== undefined) {
    emitSketchCylindricalWrap(targetId, targetRec, explicitTrailingAs, kv, env, scope, ctx, localBodies, sketches, failedSketches);
    return;
  }
  if (!kv.face) throw new Error('cylindrical_wrap requires face=<name> or sketch=<sketchId>');
  if (!kv.u || !kv.v) throw new Error('cylindrical_wrap requires u=[u0,u1] and v=[v0,v1]');
  const hRaw = kv.h ?? kv.height;
  if (hRaw === undefined) throw new Error('cylindrical_wrap requires h=<mm>');
  const u = parseVec2(kv.u, env, 'scalar', 'cylindrical_wrap u');
  const v = parseVec2(kv.v, env, 'scalar', 'cylindrical_wrap v');
  if (!(u[1] > u[0])) throw new Error('cylindrical_wrap u must satisfy u1 > u0');
  if (!(v[1] > v[0])) throw new Error('cylindrical_wrap v must satisfy v1 > v0');
  const height = evalLengthExpr(hRaw, env, 'cylindrical_wrap h');
  if (!Number.isFinite(height) || Math.abs(height) <= 1e-9) throw new Error('cylindrical_wrap h must be finite and non-zero');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'cylindrical_wrap', localBodies);
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`cylindrical_wrap cannot inspect "${targetId}": ${slice.errorMessage}`);
  const brep = getBrepForBody(ctx, targetRec, targetId, 'cylindrical_wrap');
  const faceName =
    resolveBrepCylinderFaceName(brep, kv.face, targetId, 'cylindrical_wrap', { preferInner: false }) ??
    resolveIndividualFaceName(slice.body, kv.face, targetId, 'cylindrical_wrap');
  const sigs = buildFaceSigMap(slice.body, [faceName]);
  const node: ModelNode = {
    kind: 'cylindrical-wrap', parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
    faces: [faceName] as [string], rectangle: { u, v }, height,
    ...(Object.keys(sigs).length > 0 ? { sigs } : {}),
  } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`cylindrical_wrap failed on "${targetId}": ${probe.errorMessage}`);
  applyModifierOutput(targetRec, outId, targetId, ctx.pushNode(node), localBodies);
}

/**
 * Emits BaroCAD Wave-7A Class-A surfacing & direct-shaping statements backed by native `@barocss/cad-model` nodes.
 */
export function tryEmitWave7AStatement(
  text: string, env: Readonly<Record<string, number>>, scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord> = new Map(), failedSketches: ReadonlySet<string> = new Set(),
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^ruled_surface\s+(.+)$/i))) { emitRuledSurface(m[1], env, scope, ctx, localBodies, sketches, failedSketches); return true; }
  if ((m = text.match(/^extend_surface\s+(.+)$/i))) { emitExtendSurface(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^replace_face\s+(.+)$/i))) { emitReplaceFace(m[1], ctx, localBodies); return true; }
  if ((m = text.match(/^untrim_surface\s+(.+)$/i))) { emitUntrimOrUnstitch('untrim-surface', m[1], ctx, localBodies); return true; }
  if ((m = text.match(/^unstitch_surface\s+(.+)$/i))) { emitUntrimOrUnstitch('unstitch-surface', m[1], ctx, localBodies); return true; }
  if ((m = text.match(/^reverse_surface\s+(.+)$/i))) { emitReverseSurface(m[1], ctx, localBodies); return true; }
  if ((m = text.match(/^boundary_fill\s+(.+)$/i))) { emitBoundaryFill(m[1], env, scope, ctx, localBodies); return true; }
  if ((m = text.match(/^face_dome\s+(.+)$/i))) { emitFaceDome(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^face_fillet\s+(.+)$/i))) { emitFaceFilletOrFullRound('face-fillet', m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^full_round\s+(.+)$/i))) { emitFaceFilletOrFullRound('full-round', m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^transform_face\s+(.+)$/i))) { emitTransformFace(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^thin_extrude\s+(.+)$/i))) { emitThinExtrude(m[1], env, scope, ctx, localBodies, sketches, failedSketches); return true; }
  if ((m = text.match(/^rail_revolve\s+(.+)$/i))) { emitRailRevolve(m[1], env, scope, ctx, localBodies, sketches, failedSketches); return true; }
  if ((m = text.match(/^cylindrical_wrap\s+(.+)$/i))) { emitCylindricalWrap(m[1], env, scope, ctx, localBodies, sketches, failedSketches); return true; }
  return false;
}
