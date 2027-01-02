/**
 * Pure AST-based builder for the `split_line` face-splitting modifier:
 *   `split_line <targetId> {face=<sel>|faces=[<sel1>, ...]}
 *     [mode=intersection|silhouette|projection]
 *     [axis=x|y|z] [offset=<len>] [pull=x|y|z] [sketch=<skId>] [as <id>]`
 */
import type { SplitLineNode } from '@barocss/cad-model/doc';
import { assertCommandSpecKeys } from './commandSpec.js';
import { resolveFaceNameOnBody } from './directShapingBuilders.js';
import { evalLengthExpr, parseIdent } from './parseHelpers.js';
import { evaluateFaceSelectorDsl, isFaceSelectorDsl } from './selectorDsl.js';
import { resolveSemanticCurvedOrFilletFaces } from './semanticRefHelpers.js';
import { pushSketchNodeForRef } from './wave7dPatternsPlanesBuilders.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceBody, SliceEvaluatorContext } from './types.js';

const SPLIT_LINE_ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SPLIT_LINE_MODES = new Set(['intersection', 'silhouette', 'projection']);

function parseSplitLineAxis(raw: string | undefined, label: string): 'x' | 'y' | 'z' {
  const cleaned = (raw ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (cleaned === 'x' || cleaned === 'y' || cleaned === 'z') return cleaned;
  throw new Error(`${label} must be x, y, or z, got "${raw ?? ''}"`);
}

function resolveExactBrepSubFace(body: SliceBody, rawTok: string): string | undefined {
  const cleaned = rawTok.trim().replace(/^["']|["']$/g, '');
  if (!/#\d+$/.test(cleaned)) return undefined;
  const suffix = cleaned.replace(/\bn\d+\./g, '');
  const exactMatches: string[] = [];
  const suffixMatches: string[] = [];
  for (const mf of body.mesh.faces) {
    const candidates: string[] = [];
    if (mf.brepFaceNames?.length) candidates.push(...mf.brepFaceNames);
    if (mf.nativeFaces?.length) {
      for (const nf of mf.nativeFaces) if (nf.name) candidates.push(nf.name);
    }
    if (mf.name && /#\d+$/.test(mf.name)) candidates.push(mf.name);
    for (const c of candidates) {
      if (c === cleaned && !exactMatches.includes(c)) exactMatches.push(c);
      else if (c.replace(/\bn\d+\./g, '') === suffix && !suffixMatches.includes(c)) suffixMatches.push(c);
    }
  }
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length === 0 && suffixMatches.length === 1) return suffixMatches[0];
  return undefined;
}

function expandResolvedFaceNames(body: SliceBody, resolved: readonly string[], out: string[]): void {
  for (const nm of resolved) {
    const cleanNm = nm.replace(/#\d+$/, '');
    const matchingFaces = body.mesh.faces.filter((f) => f.name === nm || f.name?.replace(/#\d+$/, '') === cleanNm);
    if (matchingFaces.length === 0) {
      const piece = cleanNm.split('+')[0];
      if (piece && !out.includes(piece)) out.push(piece);
      continue;
    }
    for (const meshFace of matchingFaces) {
      const expanded = meshFace.brepFaceNames?.length
        ? meshFace.brepFaceNames
        : meshFace.nativeFaces?.length
          ? meshFace.nativeFaces.map((nf) => nf.name?.replace(/#\d+$/, '')).filter((n): n is string => Boolean(n))
          : [meshFace.nativePlaneName ?? cleanNm.split('+')[0]];
      for (const piece of expanded) {
        if (piece && !out.includes(piece)) out.push(piece);
      }
    }
  }
}

export function tryEmitSplitLineModifier(
  lineNo: number,
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
): boolean {
  if (!/^split_line\b/i.test(text)) return false;

  const stmt = parseStatement(text, lineNo);
  if (stmt.hasBlockColon || stmt.hasTopLevelComma) {
    throw new Error(`Invalid split_line syntax "${text}"`);
  }
  const isAs =
    stmt.positional.length === 3 &&
    stmt.positional[1].kind === 'ident' &&
    stmt.positional[1].name.toLowerCase() === 'as';
  if (stmt.positional.length !== 1 && !isAs) {
    throw new Error(
      `Invalid split_line syntax "${text}" (expected split_line <targetId> face=<sel>|faces=[...] [mode=intersection|silhouette|projection] [axis=x|y|z] [offset=<len>] [pull=x|y|z] [sketch=<skId>] [as <id>])`,
    );
  }

  const targetId = valueExprToRaw(stmt.positional[0]);
  const outId = isAs ? valueExprToRaw(stmt.positional[2]) : targetId;
  if (isAs && !SPLIT_LINE_ALIAS_RE.test(outId)) {
    throw new Error(`Invalid split_line alias "${outId}" (must match [A-Za-z_][A-Za-z0-9_]*)`);
  }

  const target = localBodies.get(targetId);
  if (!target || target.consumed) {
    throw new Error(`Unknown body "${targetId}" in split_line`);
  }
  if (outId !== targetId) {
    const existing = localBodies.get(outId);
    if (existing && !existing.consumed) {
      throw new Error(`Duplicate body id "${outId}" in split_line as ${outId}`);
    }
  }

  const kv = statementKvToStrings(stmt);
  assertCommandSpecKeys(kv, 'split_line');

  if ((kv.face === undefined) === (kv.faces === undefined)) {
    throw new Error('split_line requires exactly one of face=<sel> or faces=[...]');
  }
  const rawFaceTokens: string[] = [];
  if (kv.face !== undefined) {
    const faceExpr = stmt.kv.face!;
    rawFaceTokens.push(faceExpr.kind === 'string' ? faceExpr.value : valueExprToRaw(faceExpr));
  } else {
    const facesExpr = stmt.kv.faces!;
    if (facesExpr.kind !== 'array' || facesExpr.items.length === 0) {
      throw new Error(`split_line faces must be a non-empty bracketed list [face1, ...], got "${kv.faces}"`);
    }
    for (const item of facesExpr.items) {
      rawFaceTokens.push(item.kind === 'string' ? item.value : valueExprToRaw(item));
    }
  }

  let mode: 'intersection' | 'silhouette' | 'projection';
  if (kv.mode !== undefined) {
    const mLower = kv.mode.trim().replace(/^["']|["']$/g, '').toLowerCase();
    if (!SPLIT_LINE_MODES.has(mLower)) {
      throw new Error(`Invalid split_line mode "${kv.mode}" (expected intersection | silhouette | projection)`);
    }
    mode = mLower as 'intersection' | 'silhouette' | 'projection';
  } else if (kv.sketch !== undefined) {
    mode = 'projection';
  } else if (kv.pull !== undefined && kv.axis === undefined) {
    mode = 'silhouette';
  } else {
    mode = 'intersection';
  }

  const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
  if (!slice.ok) {
    throw new Error(`split_line cannot inspect "${targetId}": ${slice.errorMessage}`);
  }
  const resolvedFaces: string[] = [];
  for (const tok of rawFaceTokens) {
    const exactSub = resolveExactBrepSubFace(slice.body, tok);
    if (exactSub) {
      if (!resolvedFaces.includes(exactSub)) resolvedFaces.push(exactSub);
      continue;
    }
    if (isFaceSelectorDsl(tok)) {
      const names = evaluateFaceSelectorDsl(slice.body.mesh, tok, targetId, 'split_line');
      expandResolvedFaceNames(slice.body, names, resolvedFaces);
      continue;
    }
    const sem = resolveSemanticCurvedOrFilletFaces(slice.body, tok, targetId, 'split_line', { allowMultiple: true });
    const names = sem.matched ? sem.names : [resolveFaceNameOnBody(slice.body, tok, targetId, 'split_line')];
    expandResolvedFaceNames(slice.body, names, resolvedFaces);
  }
  if (resolvedFaces.length === 0) {
    throw new Error(`split_line found no valid faces on "${targetId}"`);
  }

  let node: SplitLineNode;
  let pushedSketch = false;
  if (mode === 'intersection') {
    if (kv.sketch !== undefined || kv.pull !== undefined) {
      throw new Error('split_line mode=intersection does not accept sketch= or pull= (use axis= and optional offset=)');
    }
    const planeAxis = parseSplitLineAxis(kv.axis, 'split_line axis');
    const planeOffset = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'split_line offset') : 0;
    if (!Number.isFinite(planeOffset)) {
      throw new Error(`split_line offset must be a finite length, got "${kv.offset}"`);
    }
    node = {
      kind: 'split-line',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      faces: resolvedFaces,
      mode: 'intersection',
      planeAxis,
      planeOffset,
    };
  } else if (mode === 'silhouette') {
    if (kv.axis !== undefined || kv.offset !== undefined || kv.sketch !== undefined) {
      throw new Error('split_line mode=silhouette does not accept axis=, offset=, or sketch= (use pull=x|y|z)');
    }
    const pullAxis = kv.pull !== undefined ? parseSplitLineAxis(kv.pull, 'split_line pull') : 'z';
    node = {
      kind: 'split-line',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      faces: resolvedFaces,
      mode: 'silhouette',
      pullAxis,
    };
  } else {
    if (kv.axis !== undefined || kv.offset !== undefined) {
      throw new Error('split_line mode=projection does not accept axis= or offset= (use sketch= and optional pull=)');
    }
    const skName = parseIdent(kv.sketch);
    if (!skName) {
      throw new Error('split_line mode=projection requires sketch=<sketchId>');
    }
    if (failedSketches.has(skName)) {
      throw new Error(`split_line references failed sketch "${skName}"`);
    }
    const sk = sketches.get(skName);
    if (!sk) {
      throw new Error(`Unknown sketch "${skName}" in split_line`);
    }
    const pullAxis = kv.pull !== undefined ? parseSplitLineAxis(kv.pull, 'split_line pull') : undefined;
    const sketchIdx = pushSketchNodeForRef(ctx, sk);
    pushedSketch = true;
    node = {
      kind: 'split-line',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      faces: resolvedFaces,
      mode: 'projection',
      sketch: sketchIdx,
      ...(pullAxis ? { pullAxis } : {}),
    };
  }

  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) {
    if (pushedSketch) {
      ctx.nodes.pop();
      (ctx.nodeOrigins as Map<number, unknown> | undefined)?.delete(ctx.nodes.length);
    }
    throw new Error(`split_line failed on "${targetId}": ${probe.errorMessage}`);
  }
  const nodeIdx = ctx.pushNode(node);

  if (outId === targetId) {
    localBodies.set(targetId, {
      ...target,
      nodeIdx,
      side: 'solid',
      loftMeta: undefined,
    });
  } else {
    target.consumed = true;
    localBodies.set(outId, {
      nodeIdx,
      rootIdx: nodeIdx,
      consumed: false,
      color: target.color,
      material: target.material,
    });
  }

  const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
  const fullOutId = scope.prefix ? `${scope.prefix}.${outId}` : outId;
  for (const [depId, depRec] of localBodies) {
    if (depId === targetId || depId === outId || depRec.decalOf !== fullTargetId) continue;
    localBodies.set(depId, {
      ...depRec,
      decalOf: fullOutId,
      decalTargetNodeIdx: nodeIdx,
    });
  }

  return true;
}
