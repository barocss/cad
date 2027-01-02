import { parseCommandHead, parseFromBracketListTail, type ParsedCommandHead } from './astDispatch.js';
import { buildFaceSigMap } from './builderSharedHelpers.js';
import { bodyKey, type BandSide, type ModelNode, type Side } from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { SHELL_OPEN_DIRS, type BodyRecord, type GeometryScopeSpec, type SketchRecord, type SliceBody, type SliceEvaluatorContext } from './types.js';
import {
  formatRefCandidatesSuffix,
  resolvePersistentEdgeToken,
  resolvePersistentFaceToken,
} from './edgeKeyMatching.js';
import { parseCurveSpec3D } from './sculptingHelpers.js';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BAND_MAX_EDGES = 32;
const MAX_SEW_TARGETS = 256;

const VALID_SEW_KEYS: ReadonlySet<string> = new Set([
  'tol', 'tolerance', 'open', 'at', 'rot', 'color', 'material',
]);
const VALID_OFFSET_SURFACE_KEYS: ReadonlySet<string> = new Set([
  'd', 'distance', 'face', 'faces', 'flip', 'as', 'color', 'material',
]);
const VALID_TRIM_SURFACE_KEYS: ReadonlySet<string> = new Set([
  'plane', 'axis', 'normal', 'at', 'origin', 'tool', 'keep', 'as', 'color', 'material',
]);
const VALID_BLEND_SURFACE_KEYS: ReadonlySet<string> = new Set([
  'a', 'b', 'edges_a', 'edges_b', 'continuity', 'bulge1', 'bulge2',
  'flip_a', 'flip_b', 'reverse', 'at', 'rot', 'color', 'material',
]);
const VALID_NETWORK_SURFACE_KEYS: ReadonlySet<string> = new Set([
  'width', 'depth', 'u_crown', 'v_crown', 'center_h', 'twist',
  'u_sides', 'v_sides', 'u_curves', 'v_curves', 'tol', 'intersection_tol',
  'mode', 'u_samples', 'v_samples', 'flip', 'at', 'rot', 'color', 'material',
]);

function unquote(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

function splitTrailingAsClause(targetId: string, restRaw: string): { aliasId: string; rest: string } {
  let aliasId: string | undefined;
  let rest = '';
  let quote: '"' | "'" | null = null;
  let bracket = 0;
  let paren = 0;
  let i = 0;
  while (i < restRaw.length) {
    const ch = restRaw[i];
    if (quote !== null) {
      rest += ch;
      if (ch === '\\' && i + 1 < restRaw.length) {
        rest += restRaw[++i];
      } else if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      rest += ch;
      i++;
      continue;
    }
    if (ch === '[') { bracket++; rest += ch; i++; continue; }
    if (ch === ']') { if (bracket > 0) bracket--; rest += ch; i++; continue; }
    if (ch === '(') { paren++; rest += ch; i++; continue; }
    if (ch === ')') { if (paren > 0) paren--; rest += ch; i++; continue; }
    if (bracket === 0 && paren === 0) {
      const prev = i === 0 ? ' ' : restRaw[i - 1];
      if (/\s/.test(prev)) {
        const m = restRaw.slice(i).match(/^as\s+([A-Za-z_][A-Za-z0-9_]*)(?!\s*=)(?=\s|$)/i);
        if (m) {
          if (aliasId !== undefined) {
            throw new Error('Specify alias "as <id>" only once');
          }
          aliasId = m[1];
          i += m[0].length;
          rest += ' ';
          continue;
        }
      }
    }
    rest += ch;
    i++;
  }
  return { aliasId: aliasId ?? targetId, rest: rest.trim() };
}

function parseOptionalAsId(
  kv: Record<string, string>,
  fallbackAlias: string,
  targetId: string,
  construct: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && fallbackAlias !== targetId) {
    throw new Error(`Specify ${construct} alias either with trailing "as <id>" or "as=<id>", not both`);
  }
  const rawAs = kv.as !== undefined ? unquote(kv.as) : fallbackAlias;
  if (!IDENT_RE.test(rawAs)) throw new Error(`Invalid ${construct} alias identifier "${rawAs}"`);
  if (rawAs !== targetId && localBodies.has(rawAs)) {
    throw new Error(`Duplicate body identifier "${rawAs}" in the same scope`);
  }
  return rawAs;
}

function parseBracketList(raw: string, label: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`${label} must be a bracketed list [...], got "${raw}"`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) throw new Error(`${label} must not be empty`);
  return splitTopLevelCommas(inner).map((s) => s.trim()).filter(Boolean);
}

function parseStrictIntRange(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  min: number,
  max: number,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const v = evalScalarExpr(raw, env, label);
  if (!Number.isFinite(v) || !Number.isInteger(v) || v < min || v > max) {
    throw new Error(`${label} must be an integer in [${min}..${max}], got "${raw}"`);
  }
  return v;
}

function resolveModifierAppearance(
  kv: Record<string, string>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
): { color?: string; material?: BodyRecord['material'] } {
  const explicit = ctx.resolveAppearance(kv, { defaultColor: undefined, defaultMaterial: undefined });
  return {
    color: explicit.color ?? target.color ?? scope.defaultColor,
    material: explicit.material ?? target.material ?? scope.defaultMaterial,
  };
}

function getBrepForBody(ctx: SliceEvaluatorContext, rec: BodyRecord, targetId: string, construct: string): Brep {
  const cached = ctx.getTargetBrep?.(rec.nodeIdx, (rec.side ?? 'solid') as Side);
  if (cached) return cached;
  const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([rec.nodeIdx]);
  const key = bodyKey({ node: targetIdx, side: (rec.side ?? 'solid') as Side }, subDoc.nodes);
  const entries = partBreps(subDoc);
  const match = entries.find((e) => e.key === key) ?? (entries.length === 1 ? entries[0] : undefined);
  if (!match) {
    throw new Error(`${construct} could not extract B-Rep topology for "${targetId}"`);
  }
  return match.brep;
}

function expandFaceEntryToNativeNames(f: SliceBody['mesh']['faces'][number]): string[] {
  if (f.nativeFaces?.length) {
    const names = f.nativeFaces.map((nf) => nf.name).filter((n): n is string => Boolean(n) && !n.includes('+'));
    if (names.length > 0) return names;
  }
  if (!f.name) return [];
  if (f.name.includes('+')) return f.name.split('+').map((s) => s.trim()).filter(Boolean);
  return [f.name];
}

function expandNativeFaceSelection(body: SliceBody, rawToken: string, targetId: string, construct: string): string[] {
  const cleaned = unquote(rawToken);
  const lower = cleaned.toLowerCase();
  const dirVec = SHELL_OPEN_DIRS[lower];
  if (dirVec) {
    let bestFace: SliceBody['mesh']['faces'][number] | undefined;
    let bestProj = -Infinity;
    for (const f of body.mesh.faces) {
      if (!f.name || !f.normal || !f.centroid) continue;
      if (dot3(f.normal, dirVec) > 0.85) {
        const proj = dot3(f.centroid, dirVec);
        if (proj > bestProj) {
          bestProj = proj;
          bestFace = f;
        }
      }
    }
    if (!bestFace) throw new Error(`${construct} could not find a "${lower}" face on "${targetId}"`);
    return expandFaceEntryToNativeNames(bestFace);
  }
  // Exact match on a merged display face expands to its constituent native B-Rep faces.
  const exactDisplay = body.mesh.faces.find((f) => f.name === cleaned);
  if (exactDisplay) {
    const expanded = expandFaceEntryToNativeNames(exactDisplay);
    if (expanded.length > 0) return expanded;
  }
  // Exact match on an individual native sub-face hidden inside a G1-merged display face (e.g. n1.face1 inside n1.face1+n2.ext0).
  for (const f of body.mesh.faces) {
    if (f.nativeFaces?.some((nf) => nf.name === cleaned)) return [cleaned];
    if (f.name?.includes('+') && f.name.split('+').some((part) => part === cleaned)) return [cleaned];
  }
  // Fall back to persistent face resolution across both display names and expanded native sub-face names.
  const allCandidates: string[] = [];
  for (const f of body.mesh.faces) {
    for (const nm of expandFaceEntryToNativeNames(f)) {
      if (!allCandidates.includes(nm)) allCandidates.push(nm);
    }
  }
  const faceRes = resolvePersistentFaceToken(cleaned, allCandidates);
  if (faceRes.match) return [faceRes.match];
  throw new Error(`${construct} could not find face "${cleaned}" on "${targetId}"${formatRefCandidatesSuffix(faceRes)}`);
}

function openBoundaryEdgesOnDirection(brep: Brep, dirVec: readonly [number, number, number]): string[] {
  const coedgeUses = new Map<string, number>();
  for (const ce of brep.coedges) {
    coedgeUses.set(ce.edge, (coedgeUses.get(ce.edge) ?? 0) + 1);
  }
  const vertById = new Map(brep.vertices.map((v) => [v.id, v.point]));
  const openEdges: { name: string; proj: number; span: number }[] = [];
  let maxProj = -Infinity;
  let minProj = Infinity;
  for (const e of brep.edges) {
    if (!e.name || (coedgeUses.get(e.id) ?? 0) !== 1) continue;
    const p0 = vertById.get(e.vertices[0]);
    const p1 = vertById.get(e.vertices[1]);
    if (!p0 || !p1) continue;
    const q0 = dot3(p0, dirVec);
    const q1 = dot3(p1, dirVec);
    const mid = 0.5 * (q0 + q1);
    const span = Math.abs(q1 - q0);
    if (mid > maxProj) maxProj = mid;
    if (mid < minProj) minProj = mid;
    openEdges.push({ name: e.name, proj: mid, span });
  }
  if (openEdges.length === 0) return [];
  const tol = Math.max(1e-3, (maxProj - minProj) * 1e-3);
  return openEdges
    .filter((oe) => Math.abs(oe.proj - maxProj) <= tol && oe.span <= Math.max(1e-2, tol * 4))
    .map((oe) => oe.name);
}

function resolveEdgesOnBrep(
  brep: Brep,
  tokens: readonly string[],
  targetId: string,
  construct: string,
): string[] {
  const resolved: string[] = [];
  const rankContext = tokens.map(unquote);
  for (const rawTok of tokens) {
    const cleaned = unquote(rawTok);
    const lower = cleaned.toLowerCase();
    const dirVec = SHELL_OPEN_DIRS[lower];
    if (dirVec) {
      const matched = openBoundaryEdgesOnDirection(brep, dirVec);
      if (matched.length === 0) {
        throw new Error(`${construct} could not find open boundary edge(s) on "${lower}" side of "${targetId}"`);
      }
      for (const nm of matched) if (!resolved.includes(nm)) resolved.push(nm);
      continue;
    }
    const byId = brep.edges.find((e) => e.id === cleaned);
    if (byId?.name) {
      if (!resolved.includes(byId.name)) resolved.push(byId.name);
      continue;
    }
    const allNames = brep.edges.map((e) => e.name).filter((n): n is string => Boolean(n));
    const edgeRes = resolvePersistentEdgeToken(cleaned, allNames, rankContext);
    if (edgeRes.match) {
      if (!resolved.includes(edgeRes.match)) resolved.push(edgeRes.match);
      continue;
    }
    throw new Error(`${construct} could not find edge "${cleaned}" on "${targetId}"${formatRefCandidatesSuffix(edgeRes)}`);
  }
  return resolved;
}

function parseEdgeSelectorTokens(raw: string | undefined, label: string): string[] {
  if (!raw) throw new Error(`${label} is required`);
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    return parseBracketList(trimmed, label);
  }
  return [trimmed];
}

function emitSew(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  head: ParsedCommandHead,
): void {
  const tail = head.id !== undefined ? parseFromBracketListTail(head.afterId ?? '') : null;
  if (!tail || head.id === undefined) {
    throw new Error('sew requires syntax: sew <id> from [<b1>, <b2>, ...] [tol=<mm>] [open=true|false]');
  }
  const id = head.id;
  const listRaw = `[${tail.listText}]`;
  const rest = tail.rest;
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SEW_KEYS, 'sew');
  if (kv.tol !== undefined && kv.tolerance !== undefined) {
    throw new Error('sew: specify tol or tolerance, not both');
  }
  const tolRaw = kv.tol ?? kv.tolerance;
  let tolerance: number | undefined;
  if (tolRaw !== undefined) {
    const tVal = evalLengthExpr(tolRaw, env, 'sew tol');
    if (!Number.isFinite(tVal) || tVal <= 0 || tVal > 1) {
      throw new Error(`sew tol must be a finite distance in (0..1] mm, got "${tolRaw}"`);
    }
    tolerance = tVal;
  }
  const allowOpenShell = parseStrictBool(kv.open, 'open', false);
  const rawIds = parseBracketList(listRaw, 'sew from');
  if (rawIds.length < 2 || rawIds.length > MAX_SEW_TARGETS) {
    throw new Error(`sew requires 2 to ${MAX_SEW_TARGETS} target bodies, got ${rawIds.length}`);
  }
  const seen = new Set<string>();
  const targetRecs: { id: string; rec: BodyRecord }[] = [];
  for (const rawId of rawIds) {
    const tid = unquote(rawId);
    if (!IDENT_RE.test(tid)) throw new Error(`Invalid body identifier "${rawId}" in sew`);
    if (seen.has(tid)) throw new Error(`Duplicate target body "${tid}" in sew`);
    seen.add(tid);
    const rec = localBodies.get(tid);
    if (!rec || rec.consumed) throw new Error(`Unknown body "${tid}" in sew`);
    targetRecs.push({ id: tid, rec });
  }
  const sewNode: Extract<ModelNode, { kind: 'sew' }> = {
    kind: 'sew',
    names: targetRecs.map((t) => t.id),
    targets: targetRecs.map((t) => ({ node: t.rec.nodeIdx, side: t.rec.detachedSide ?? t.rec.side ?? 'solid' })),
    ...(tolerance !== undefined ? { tolerance } : {}),
    ...(allowOpenShell ? { allowOpenShell: true } : {}),
  };
  const probe = ctx.tryExtraNodeSlice(sewNode);
  if (!probe.ok) throw new Error(`sew failed for "${id}": ${probe.errorMessage}`);
  const sewIdx = ctx.pushNode(sewNode);
  const finalIdx = ctx.applyTransforms(
    sewIdx,
    parseAngleVec3(kv.rot, env, [0, 0, 0], 'sew rot'),
    parseVec3(kv.at, env, [0, 0, 0], 'length', 'sew at'),
  );
  for (const { rec } of targetRecs) rec.consumed = true;
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sewIdx, consumed: false, color: look.color, material: look.material });
}

function emitOffsetSurface(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  head: ParsedCommandHead,
): void {
  if (head.id === undefined) {
    throw new Error('offset_surface requires syntax: offset_surface <targetId> d=<mm> [face=<sel>|faces=[...]] [flip=true] as <id>');
  }
  const targetId = head.id;
  const restRaw = head.afterId ?? '';
  const targetRec = localBodies.get(targetId);
  if (!targetRec || targetRec.consumed) throw new Error(`Unknown body "${targetId}" in offset_surface`);
  const { aliasId: trailingAlias, rest } = splitTrailingAsClause(targetId, restRaw);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_OFFSET_SURFACE_KEYS, 'offset_surface');
  const outId = parseOptionalAsId(kv, trailingAlias, targetId, 'offset_surface', localBodies);
  if (outId === targetId) {
    throw new Error('offset_surface is non-consuming and requires a distinct output alias: offset_surface <targetId> d=<mm> [face=<sel>|faces=[...]] as <id>');
  }
  if (kv.d !== undefined && kv.distance !== undefined) {
    throw new Error('offset_surface: specify d or distance, not both');
  }
  const dRaw = kv.d ?? kv.distance;
  if (dRaw === undefined) throw new Error('offset_surface requires d=<mm>');
  const distance = evalLengthExpr(dRaw, env, 'offset_surface d');
  if (!Number.isFinite(distance)) {
    throw new Error(`offset_surface d must be a finite length in mm, got "${dRaw}"`);
  }
  if (kv.face !== undefined && kv.faces !== undefined) {
    throw new Error('offset_surface: specify face or faces, not both');
  }
  const flip = parseStrictBool(kv.flip, 'flip', false);
  const parentSide = targetRec.detachedSide ?? targetRec.side ?? 'solid';
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx, parentSide);
  if (!slice.ok) throw new Error(`offset_surface cannot inspect "${targetId}": ${slice.errorMessage}`);

  let faceNames: string[];
  if (kv.face !== undefined) {
    faceNames = expandNativeFaceSelection(slice.body, kv.face, targetId, 'offset_surface');
  } else if (kv.faces !== undefined) {
    const items = parseBracketList(kv.faces, 'offset_surface faces');
    faceNames = [];
    for (const item of items) {
      for (const nm of expandNativeFaceSelection(slice.body, item, targetId, 'offset_surface')) {
        if (!faceNames.includes(nm)) faceNames.push(nm);
      }
    }
  } else {
    faceNames = [];
    for (const f of slice.body.mesh.faces) {
      for (const nm of expandFaceEntryToNativeNames(f)) {
        if (!faceNames.includes(nm)) faceNames.push(nm);
      }
    }
    if (faceNames.length === 0) {
      throw new Error(`offset_surface could not find named faces on "${targetId}"`);
    }
  }
  const sigs = buildFaceSigMap(slice.body, faceNames);
  const node: ModelNode = {
    kind: 'offset-surface',
    version: 1,
    parent: { node: targetRec.nodeIdx, side: parentSide },
    faces: faceNames,
    distance,
    ...(flip ? { flip: true } : {}),
    ...(Object.keys(sigs).length === faceNames.length ? { sigs } : {}),
  } as ModelNode;
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`offset_surface failed on "${targetId}": ${probe.errorMessage}`);
  const nodeIdx = ctx.pushNode(node);
  const look = resolveModifierAppearance(kv, scope, ctx, targetRec);
  // offset-surface is non-consuming in the kernel: keep source live for downstream blend/sew/transform.
  localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: look.color, material: look.material });
}

function emitTrimSurface(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  head: ParsedCommandHead,
): void {
  if (head.id === undefined) {
    throw new Error('trim_surface requires syntax: trim_surface <targetId> {plane=xy|xz|yz|axis=x|y|z|normal=[nx,ny,nz]|tool=<id>} [at=<e>|origin=[x,y,z]] [keep=positive|negative|inside|outside|both] [as <id>]');
  }
  const targetId = head.id;
  const restRaw = head.afterId ?? '';
  const targetRec = localBodies.get(targetId);
  if (!targetRec || targetRec.consumed) throw new Error(`Unknown body "${targetId}" in trim_surface`);
  const { aliasId: trailingAlias, rest } = splitTrailingAsClause(targetId, restRaw);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_TRIM_SURFACE_KEYS, 'trim_surface');
  const outId = parseOptionalAsId(kv, trailingAlias, targetId, 'trim_surface', localBodies);
  const toolSpecCount = Number(kv.plane !== undefined) + Number(kv.axis !== undefined)
    + Number(kv.normal !== undefined) + Number(kv.tool !== undefined);
  if (toolSpecCount !== 1) {
    throw new Error('trim_surface requires exactly one of plane=xy|xz|yz, axis=x|y|z, normal=[nx,ny,nz], or tool=<bodyId>');
  }
  const keepRaw = (parseIdent(kv.keep) ?? unquote(kv.keep ?? 'positive')).toLowerCase();
  if (keepRaw !== 'positive' && keepRaw !== 'negative' && keepRaw !== 'inside' && keepRaw !== 'outside' && keepRaw !== 'both') {
    throw new Error(`Invalid trim_surface keep "${kv.keep}" (expected positive | negative | inside | outside | both)`);
  }

  let tool: Extract<ModelNode, { kind: 'trim-surface' }>['tool'];
  if (kv.tool !== undefined) {
    if (kv.at !== undefined || kv.origin !== undefined) {
      throw new Error('trim_surface: at/origin cannot be combined with tool=<bodyId>');
    }
    const toolId = unquote(kv.tool);
    if (!IDENT_RE.test(toolId)) throw new Error(`Invalid trim_surface tool body identifier "${kv.tool}"`);
    if (toolId === targetId) throw new Error('trim_surface tool body must be distinct from target body');
    const toolRec = localBodies.get(toolId);
    if (!toolRec || toolRec.consumed) throw new Error(`Unknown tool body "${toolId}" in trim_surface`);
    tool = { kind: 'body', target: { node: toolRec.nodeIdx, side: toolRec.side ?? 'solid' } };
  } else {
    if (kv.at !== undefined && kv.origin !== undefined) {
      throw new Error('trim_surface: specify at or origin, not both');
    }
    let normal: [number, number, number];
    if (kv.plane !== undefined) {
      // Half-space trim normals intentionally point along +Z/+Y/+X (unlike sketch planeFor('xz')'s -Y front-view normal)
      // so `at=<d> keep=positive` consistently keeps z>=d / y>=d / x>=d and round-trips via fmtTrimPlaneArgs.
      const p = unquote(kv.plane).toLowerCase();
      if (p === 'xy') normal = [0, 0, 1];
      else if (p === 'xz') normal = [0, 1, 0];
      else if (p === 'yz') normal = [1, 0, 0];
      else throw new Error(`Invalid trim_surface plane "${kv.plane}" (expected xy | xz | yz)`);
    } else if (kv.axis !== undefined) {
      const a = unquote(kv.axis).toLowerCase();
      if (a === 'x') normal = [1, 0, 0];
      else if (a === 'y') normal = [0, 1, 0];
      else if (a === 'z') normal = [0, 0, 1];
      else throw new Error(`Invalid trim_surface axis "${kv.axis}" (expected x | y | z)`);
    } else {
      const rawN = parseVec3(kv.normal, env, [0, 0, 1], 'scalar', 'trim_surface normal');
      const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]);
      if (!Number.isFinite(nLen) || nLen <= 1e-9) {
        throw new Error('trim_surface normal must be a finite non-zero vector');
      }
      normal = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
    }
    let origin: [number, number, number];
    if (kv.origin !== undefined) {
      origin = parseVec3(kv.origin, env, [0, 0, 0], 'length', 'trim_surface origin');
    } else if (kv.at !== undefined) {
      const offset = evalLengthExpr(kv.at, env, 'trim_surface at');
      if (!Number.isFinite(offset)) throw new Error(`Invalid trim_surface at "${kv.at}"`);
      origin = [normal[0] * offset, normal[1] * offset, normal[2] * offset];
    } else {
      origin = [0, 0, 0];
    }
    tool = { kind: 'plane', origin, normal };
  }

  const node: Extract<ModelNode, { kind: 'trim-surface' }> = {
    kind: 'trim-surface',
    version: 1,
    parent: { node: targetRec.nodeIdx, side: targetRec.detachedSide ?? targetRec.side ?? 'solid' },
    tool,
    ...(keepRaw !== 'positive' ? { keep: keepRaw } : {}),
  };
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`trim_surface failed on "${targetId}": ${probe.errorMessage}`);
  const nodeIdx = ctx.pushNode(node);
  const look = resolveModifierAppearance(kv, scope, ctx, targetRec);
  if (targetRec.detachedSide && targetRec.partCount && targetRec.partCount > 1) {
    for (let k = 0; k < targetRec.partCount; k++) {
      const s = `part${k}` as const;
      if (s === targetRec.detachedSide) continue;
      let remId = targetRec.partCount > 2 ? `${targetId}_rem_${k}` : `${targetId}_rem`;
      let suffix = 2;
      while (localBodies.has(remId)) remId = `${targetId}_rem_${suffix++}`;
      localBodies.set(remId, { nodeIdx: targetRec.nodeIdx, rootIdx: targetRec.nodeIdx, side: s, consumed: false, color: targetRec.color, material: targetRec.material });
    }
  }
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.detachedSide = undefined;
    targetRec.partCount = undefined;
    targetRec.loftMeta = undefined;
    if (look.color !== undefined) targetRec.color = look.color;
    if (look.material !== undefined) targetRec.material = look.material;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, { nodeIdx, rootIdx: nodeIdx, consumed: false, color: look.color, material: look.material });
  }
}

function emitBlendSurface(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  head: ParsedCommandHead,
): void {
  if (head.id === undefined) {
    throw new Error('blend_surface requires syntax: blend_surface <id> a=<bA> edges_a=[...] b=<bB> edges_b=[...] [continuity=g0|g1|g2] [bulge1=<e>] [bulge2=<e>]');
  }
  const id = head.id;
  const rest = head.afterId ?? '';
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_BLEND_SURFACE_KEYS, 'blend_surface');
  if (!kv.a || !kv.b) throw new Error('blend_surface requires a=<bodyA> and b=<bodyB>');
  const idA = unquote(kv.a);
  const idB = unquote(kv.b);
  const recA = localBodies.get(idA);
  const recB = localBodies.get(idB);
  if (!recA || recA.consumed) throw new Error(`Unknown body "${idA}" in blend_surface`);
  if (!recB || recB.consumed) throw new Error(`Unknown body "${idB}" in blend_surface`);
  const continuityRaw = (parseIdent(kv.continuity) ?? unquote(kv.continuity ?? 'g1')).toLowerCase();
  if (continuityRaw !== 'g0' && continuityRaw !== 'g1' && continuityRaw !== 'g2') {
    throw new Error(`Invalid blend_surface continuity "${kv.continuity}" (expected g0 | g1 | g2)`);
  }
  const bulge1 = kv.bulge1 !== undefined ? evalScalarExpr(kv.bulge1, env, 'blend_surface bulge1') : undefined;
  if (bulge1 !== undefined && (!Number.isFinite(bulge1) || bulge1 < 0.05 || bulge1 > 4)) {
    throw new Error(`blend_surface bulge1 must be a finite number in [0.05..4], got "${kv.bulge1}"`);
  }
  const bulge2 = kv.bulge2 !== undefined ? evalScalarExpr(kv.bulge2, env, 'blend_surface bulge2') : undefined;
  if (bulge2 !== undefined && (!Number.isFinite(bulge2) || bulge2 < 0.05 || bulge2 > 4)) {
    throw new Error(`blend_surface bulge2 must be a finite number in [0.05..4], got "${kv.bulge2}"`);
  }
  const flipA = parseStrictBool(kv.flip_a, 'flip_a', false);
  const flipB = parseStrictBool(kv.flip_b, 'flip_b', false);
  const reverse = parseStrictBool(kv.reverse, 'reverse', false);

  const brepA = getBrepForBody(ctx, recA, idA, 'blend_surface');
  const brepB = idB === idA ? brepA : getBrepForBody(ctx, recB, idB, 'blend_surface');
  const edgesA = resolveEdgesOnBrep(brepA, parseEdgeSelectorTokens(kv.edges_a, 'blend_surface edges_a'), idA, 'blend_surface');
  const edgesB = resolveEdgesOnBrep(brepB, parseEdgeSelectorTokens(kv.edges_b, 'blend_surface edges_b'), idB, 'blend_surface');
  if (edgesA.length === 0 || edgesA.length > BAND_MAX_EDGES || edgesB.length === 0 || edgesB.length > BAND_MAX_EDGES) {
    throw new Error(`blend_surface edges_a and edges_b must each contain 1 to ${BAND_MAX_EDGES} edges`);
  }
  const setA = new Set(edgesA);
  for (const en of edgesB) {
    if (setA.has(en)) throw new Error(`blend_surface edge "${en}" appears on both sides`);
  }

  const node: Extract<ModelNode, { kind: 'blend-surface' }> = {
    kind: 'blend-surface',
    version: 1,
    a: { parent: { node: recA.nodeIdx, side: recA.side ?? 'solid' }, edges: edgesA },
    b: { parent: { node: recB.nodeIdx, side: recB.side ?? 'solid' }, edges: edgesB },
    ...(continuityRaw !== 'g1' ? { continuity: continuityRaw } : {}),
    ...(bulge1 !== undefined && Math.abs(bulge1 - 1) > 1e-6 ? { bulge1 } : {}),
    ...(bulge2 !== undefined && Math.abs(bulge2 - 1) > 1e-6 ? { bulge2 } : {}),
    ...(flipA ? { flipA: true } : {}),
    ...(flipB ? { flipB: true } : {}),
    ...(reverse ? { reverse: true } : {}),
  };
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`blend_surface failed for "${id}": ${probe.errorMessage}`);
  const blendIdx = ctx.pushNode(node);
  const finalIdx = ctx.applyTransforms(
    blendIdx,
    parseAngleVec3(kv.rot, env, [0, 0, 0], 'blend_surface rot'),
    parseVec3(kv.at, env, [0, 0, 0], 'length', 'blend_surface at'),
  );
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: blendIdx, consumed: false, color: look.color, material: look.material });
}

function parseBandSidesList(
  raw: string,
  label: string,
  ctx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
): BandSide[] {
  const items = parseBracketList(raw, label);
  if (items.length < 2) throw new Error(`${label} requires at least 2 boundary curve entries`);
  const brepCache = new Map<string, Brep>();
  const sides: BandSide[] = [];
  for (const item of items) {
    const colonIdx = item.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`${label} entries must have syntax <bodyId>:"<edgeName>" (got "${item}")`);
    }
    const bodyId = item.slice(0, colonIdx).trim();
    const edgeTok = item.slice(colonIdx + 1).trim();
    if (!IDENT_RE.test(bodyId)) throw new Error(`Invalid body identifier "${bodyId}" in ${label}`);
    const rec = localBodies.get(bodyId);
    if (!rec || rec.consumed) throw new Error(`Unknown body "${bodyId}" in ${label}`);
    let brep = brepCache.get(bodyId);
    if (!brep) {
      brep = getBrepForBody(ctx, rec, bodyId, 'network_surface');
      brepCache.set(bodyId, brep);
    }
    const edges = resolveEdgesOnBrep(brep, [edgeTok], bodyId, 'network_surface');
    sides.push({ parent: { node: rec.nodeIdx, side: rec.side ?? 'solid' }, edges });
  }
  return sides;
}

function emitNetworkSurface(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord> = new Map(),
  failedSketches: ReadonlySet<string> = new Set(),
  head: ParsedCommandHead = parseCommandHead(text),
): void {
  if (head.id === undefined) {
    throw new Error('network_surface requires syntax: network_surface <id> [width=<e> depth=<e> u_crown=<e> v_crown=<e> center_h=<e> twist=<deg>] | u_sides=[...] v_sides=[...] | u_curves=[...] v_curves=[...] [mode=smooth|ruled]');
  }
  const id = head.id;
  const rest = head.afterId ?? '';
  if (localBodies.has(id)) throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_NETWORK_SURFACE_KEYS, 'network_surface');
  const hasSides = kv.u_sides !== undefined || kv.v_sides !== undefined;
  const hasCurves = kv.u_curves !== undefined || kv.v_curves !== undefined;
  const hasParametric = kv.width !== undefined || kv.depth !== undefined
    || kv.u_crown !== undefined || kv.v_crown !== undefined
    || kv.center_h !== undefined || kv.twist !== undefined;
  if ([hasSides, hasCurves, hasParametric].filter(Boolean).length > 1) {
    throw new Error('network_surface: specify only one of u_curves/v_curves, u_sides/v_sides, or parametric width/depth/crown parameters');
  }
  const modeRaw = (parseIdent(kv.mode) ?? unquote(kv.mode ?? 'smooth')).toLowerCase();
  if (modeRaw !== 'smooth' && modeRaw !== 'ruled') {
    throw new Error(`Invalid network_surface mode "${kv.mode}" (expected smooth | ruled)`);
  }
  const uSamples = parseStrictIntRange(kv.u_samples, env, 5, 25, 'network_surface u_samples');
  const vSamples = parseStrictIntRange(kv.v_samples, env, 5, 25, 'network_surface v_samples');
  const flip = parseStrictBool(kv.flip, 'flip', false);
  if (kv.tol !== undefined && kv.intersection_tol !== undefined) {
    throw new Error('network_surface: specify tol or intersection_tol, not both');
  }
  const tolRaw = kv.tol ?? kv.intersection_tol;
  const intersectionTolerance = tolRaw !== undefined ? evalLengthExpr(tolRaw, env, 'network_surface tol') : undefined;
  if (intersectionTolerance !== undefined && (!Number.isFinite(intersectionTolerance) || intersectionTolerance < 0)) {
    throw new Error(`network_surface tol must be a non-negative finite number, got "${tolRaw}"`);
  }

  let node: Extract<ModelNode, { kind: 'network-surface' }>;
  if (hasCurves) {
    if (!kv.u_curves || !kv.v_curves) {
      throw new Error('network_surface curve-network mode requires both u_curves=[...] and v_curves=[...]');
    }
    const parseCurveFamily = (rawList: string, prefix: 'u' | 'v') => {
      const items = parseBracketList(rawList, `network_surface ${prefix}_curves`);
      if (items.length < 2 || items.length > 32) {
        throw new Error(`network_surface ${prefix}_curves requires 2 to 32 open 3D curves (got ${items.length})`);
      }
      const curves = [];
      for (let idx = 0; idx < items.length; idx++) {
        const parsed = parseCurveSpec3D(items[idx], env, sketches, failedSketches, `network_surface ${prefix}_curves[${idx}]`);
        if (parsed === 'skip') return 'skip' as const;
        curves.push({
          kind: 'curve' as const,
          id: `${prefix}${idx}`,
          degree: parsed.degree,
          knots: parsed.knots,
          controlPoints: parsed.controlPoints,
          weights: parsed.weights,
        });
      }
      return curves;
    };
    const uCurves = parseCurveFamily(kv.u_curves, 'u');
    if (uCurves === 'skip') return;
    const vCurves = parseCurveFamily(kv.v_curves, 'v');
    if (vCurves === 'skip') return;
    node = {
      kind: 'network-surface',
      version: 1,
      uCurves,
      vCurves,
      ...(intersectionTolerance !== undefined ? { intersectionTolerance } : {}),
      ...(modeRaw !== 'smooth' ? { mode: modeRaw } : {}),
      ...(uSamples !== undefined ? { uSamples } : {}),
      ...(vSamples !== undefined ? { vSamples } : {}),
      ...(flip ? { flip: true } : {}),
    };
  } else if (hasSides) {
    if (!kv.u_sides || !kv.v_sides) {
      throw new Error('network_surface boundary mode requires both u_sides=[...] and v_sides=[...]');
    }
    const uSides = parseBandSidesList(kv.u_sides, 'network_surface u_sides', ctx, localBodies);
    const vSides = parseBandSidesList(kv.v_sides, 'network_surface v_sides', ctx, localBodies);
    node = {
      kind: 'network-surface',
      version: 1,
      uSides,
      vSides,
      ...(intersectionTolerance !== undefined ? { intersectionTolerance } : {}),
      ...(modeRaw !== 'smooth' ? { mode: modeRaw } : {}),
      ...(uSamples !== undefined ? { uSamples } : {}),
      ...(vSamples !== undefined ? { vSamples } : {}),
      ...(flip ? { flip: true } : {}),
    };
  } else {
    const optLen = (key: string, positive: boolean, lo: number, hi: number): number | undefined => {
      if (kv[key] === undefined) return undefined;
      const v = evalLengthExpr(kv[key], env, `network_surface ${key}`);
      if (!Number.isFinite(v) || (positive ? v <= 0 || v > hi : v < lo || v > hi)) {
        throw new Error(`network_surface ${key} must be finite in ${positive ? `(0..${hi}]` : `[${lo}..${hi}]`} mm, got "${kv[key]}"`);
      }
      return v;
    };
    const width = optLen('width', true, 0, 10000);
    const depth = optLen('depth', true, 0, 10000);
    const uCrown = optLen('u_crown', false, -5000, 5000);
    const vCrown = optLen('v_crown', false, -5000, 5000);
    const centerHeight = optLen('center_h', false, -5000, 5000);
    const twist = kv.twist !== undefined ? evalAngleExpr(kv.twist, env, 'network_surface twist') : undefined;
    if (twist !== undefined && (!Number.isFinite(twist) || twist < -45 || twist > 45)) {
      throw new Error(`network_surface twist must be a finite angle in [-45..45] degrees, got "${kv.twist}"`);
    }
    node = {
      kind: 'network-surface',
      version: 1,
      ...(width !== undefined ? { width } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(uCrown !== undefined ? { uCrown } : {}),
      ...(vCrown !== undefined ? { vCrown } : {}),
      ...(centerHeight !== undefined ? { centerHeight } : {}),
      ...(twist !== undefined && Math.abs(twist) > 1e-6 ? { twist } : {}),
      ...(modeRaw !== 'smooth' ? { mode: modeRaw } : {}),
      ...(uSamples !== undefined ? { uSamples } : {}),
      ...(vSamples !== undefined ? { vSamples } : {}),
      ...(flip ? { flip: true } : {}),
    };
  }
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`network_surface failed for "${id}": ${probe.errorMessage}`);
  const netIdx = ctx.pushNode(node);
  const finalIdx = ctx.applyTransforms(
    netIdx,
    parseAngleVec3(kv.rot, env, [0, 0, 0], 'network_surface rot'),
    parseVec3(kv.at, env, [0, 0, 0], 'length', 'network_surface at'),
  );
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: netIdx, consumed: false, color: look.color, material: look.material });
}

/**
 * Emits BaroCAD Class-A surfacing statements using native `@barocss/cad-model` nodes:
 * `sew`, `offset_surface`, `trim_surface`, `blend_surface`, `network_surface`.
 */
export function tryEmitClassASurfacingStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord> = new Map(),
  failedSketches: ReadonlySet<string> = new Set(),
  head: ParsedCommandHead = parseCommandHead(text),
): boolean {
  switch (head.verb) {
    case 'sew': emitSew(text, env, scope, ctx, localBodies, head); return true;
    case 'offset_surface': emitOffsetSurface(text, env, scope, ctx, localBodies, head); return true;
    case 'trim_surface': emitTrimSurface(text, env, scope, ctx, localBodies, head); return true;
    case 'blend_surface': emitBlendSurface(text, env, scope, ctx, localBodies, head); return true;
    case 'network_surface': emitNetworkSurface(text, env, scope, ctx, localBodies, sketches, failedSketches, head); return true;
    default: return false;
  }
}
