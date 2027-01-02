/**
 * Pure AST-based builder for the `defeature` B-Rep simplification modifier:
 *   `defeature <targetId> [holes=true|false|<maxD>] [fillets=true|false|<maxR>]
 *     [chamfers=true|false|<maxW>] [pockets=true|false|<maxDepth>]
 *     [bosses=true|false|<maxD>] [keep_faces=[...]] [as <id>]`
 */
import type { DefeatureNode } from '@barocss/cad-model/doc';
import { assertCommandSpecKeys } from './commandSpec.js';
import { resolveFaceNameOnBody } from './directShapingBuilders.js';
import { evalLengthExpr } from './parseHelpers.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

const DEFEATURE_ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parseDefeatureToggleOrLimit<K extends string>(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
  limitKey: K,
): boolean | Record<K, number> | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  const lower = cleaned.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  const val = evalLengthExpr(cleaned, env, `defeature ${label}`);
  if (!Number.isFinite(val) || val <= 0) {
    throw new Error(`defeature ${label} must be true, false, or a positive finite length, got "${raw}"`);
  }
  return { [limitKey]: val } as Record<K, number>;
}

export function tryEmitDefeatureModifier(
  lineNo: number,
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  if (!/^defeature\b/i.test(text)) return false;

  const stmt = parseStatement(text, lineNo);
  if (stmt.hasBlockColon || stmt.hasTopLevelComma) {
    throw new Error(`Invalid defeature syntax "${text}"`);
  }
  const isAs =
    stmt.positional.length === 3 &&
    stmt.positional[1].kind === 'ident' &&
    stmt.positional[1].name.toLowerCase() === 'as';
  if (stmt.positional.length !== 1 && !isAs) {
    throw new Error(
      `Invalid defeature syntax "${text}" (expected defeature <targetId> [holes=...] [fillets=...] [chamfers=...] [pockets=...] [bosses=...] [keep_faces=[...]] [as <id>])`,
    );
  }

  const targetId = valueExprToRaw(stmt.positional[0]);
  const outId = isAs ? valueExprToRaw(stmt.positional[2]) : targetId;
  if (isAs && !DEFEATURE_ALIAS_RE.test(outId)) {
    throw new Error(`Invalid defeature alias "${outId}" (must match [A-Za-z_][A-Za-z0-9_]*)`);
  }

  const target = localBodies.get(targetId);
  if (!target || target.consumed) {
    throw new Error(`Unknown body "${targetId}" in defeature`);
  }
  if (outId !== targetId) {
    const existing = localBodies.get(outId);
    if (existing && !existing.consumed) {
      throw new Error(`Duplicate body id "${outId}" in defeature as ${outId}`);
    }
  }

  const kv = statementKvToStrings(stmt);
  assertCommandSpecKeys(kv, 'defeature');

  const removeHoles = parseDefeatureToggleOrLimit(kv.holes, env, 'holes', 'maxDiameter');
  const removeFillets = parseDefeatureToggleOrLimit(kv.fillets, env, 'fillets', 'maxRadius');
  const removeChamfers = parseDefeatureToggleOrLimit(kv.chamfers, env, 'chamfers', 'maxWidth');
  const removePockets = parseDefeatureToggleOrLimit(kv.pockets, env, 'pockets', 'maxDepth');
  const removeBosses = parseDefeatureToggleOrLimit(kv.bosses, env, 'bosses', 'maxDiameter');

  const hasEnabled = [removeHoles, removeFillets, removeChamfers, removePockets, removeBosses].some(
    (v) => v !== undefined && v !== false,
  );
  if (!hasEnabled) {
    throw new Error('defeature requires at least one enabled filter (holes=, fillets=, chamfers=, pockets=, or bosses=)');
  }

  let keepFaces: string[] | undefined;
  const keepExpr = stmt.kv.keep_faces;
  if (keepExpr !== undefined) {
    if (keepExpr.kind !== 'array') {
      throw new Error(`defeature keep_faces must be a bracketed list [face1, ...], got "${kv.keep_faces}"`);
    }
    if (keepExpr.items.length > 0) {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
      if (!slice.ok) {
        throw new Error(`defeature keep_faces cannot inspect "${targetId}": ${slice.errorMessage}`);
      }
      keepFaces = [];
      for (const item of keepExpr.items) {
        const rawFace = item.kind === 'string' ? item.value : valueExprToRaw(item);
        const resolved = resolveFaceNameOnBody(slice.body, rawFace, targetId, 'defeature keep_faces');
        if (!keepFaces.includes(resolved)) keepFaces.push(resolved);
      }
    }
  }

  const node: DefeatureNode = {
    kind: 'defeature',
    parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
    ...(removeHoles !== undefined ? { removeHoles } : {}),
    ...(removeFillets !== undefined ? { removeFillets } : {}),
    ...(removeChamfers !== undefined ? { removeChamfers } : {}),
    ...(removePockets !== undefined ? { removePockets } : {}),
    ...(removeBosses !== undefined ? { removeBosses } : {}),
    ...(keepFaces && keepFaces.length > 0 ? { keepFaces } : {}),
  };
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
