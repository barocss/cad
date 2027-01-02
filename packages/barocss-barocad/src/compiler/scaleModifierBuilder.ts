/**
 * Pure AST-based builder for the `scale` solid body modifier:
 *   `scale <targetId> [factor=<e>] [x=<e>] [y=<e>] [z=<e>] [pivot=origin|center|[px,py,pz]] [color=...] [material=...] [as <id>]`
 */
import { assertCommandSpecKeys } from './commandSpec.js';
import { evalScalarExpr, parseVec3 } from './parseHelpers.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

const SCALE_ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function evalStrictScaleFactor(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const v = evalScalarExpr(raw, env, `scale ${label}`);
  if (!Number.isFinite(v) || v <= 0 || v > 1000) {
    throw new Error(`scale ${label} must be finite in (0, 1000], got "${raw}"`);
  }
  return v;
}

export function tryEmitScaleModifier(
  lineNo: number,
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  if (!/^scale\b/i.test(text) || /^scale_ticks\b/i.test(text)) return false;

  const stmt = parseStatement(text, lineNo);
  if (stmt.hasBlockColon || stmt.hasTopLevelComma) {
    throw new Error(`Invalid scale syntax "${text}"`);
  }
  const isAs =
    stmt.positional.length === 3 &&
    stmt.positional[1].kind === 'ident' &&
    stmt.positional[1].name.toLowerCase() === 'as';
  if (stmt.positional.length !== 1 && !isAs) {
    throw new Error(
      `Invalid scale syntax "${text}" (expected scale <targetId> factor=<e> [x= y= z=] [pivot=...] [as <id>])`,
    );
  }

  const targetId = valueExprToRaw(stmt.positional[0]);
  const outId = isAs ? valueExprToRaw(stmt.positional[2]) : targetId;
  if (isAs && !SCALE_ALIAS_RE.test(outId)) {
    throw new Error(`Invalid scale alias "${outId}" (must match [A-Za-z_][A-Za-z0-9_]*)`);
  }
  const target = localBodies.get(targetId);
  if (!target || target.consumed) {
    throw new Error(`Unknown body "${targetId}" in scale`);
  }
  if (outId !== targetId) {
    const existing = localBodies.get(outId);
    if (existing && !existing.consumed) {
      throw new Error(`Duplicate body id "${outId}" in scale as ${outId}`);
    }
  }

  const kv = statementKvToStrings(stmt);
  assertCommandSpecKeys(kv, 'scale');
  if (kv.factor === undefined && kv.x === undefined && kv.y === undefined && kv.z === undefined) {
    throw new Error('scale requires at least one of factor=, x=, y=, or z=');
  }

  const factor = evalStrictScaleFactor(kv.factor, env, 'factor') ?? 1;
  const scaleX = evalStrictScaleFactor(kv.x, env, 'x');
  const scaleY = evalStrictScaleFactor(kv.y, env, 'y');
  const scaleZ = evalStrictScaleFactor(kv.z, env, 'z');

  let pivot: [number, number, number] | undefined;
  if (kv.pivot !== undefined) {
    const rawPivot = kv.pivot.trim().replace(/^["']|["']$/g, '');
    const pl = rawPivot.toLowerCase();
    if (pl === 'center') {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
      if (!slice.ok) {
        throw new Error(`scale pivot=center cannot inspect "${targetId}": ${slice.errorMessage}`);
      }
      const { min, max } = slice.body.mesh.bounds;
      pivot = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
    } else if (pl !== 'origin') {
      if (!rawPivot.startsWith('[')) {
        throw new Error(`Invalid scale pivot "${kv.pivot}" (expected origin | center | [px,py,pz])`);
      }
      pivot = parseVec3(rawPivot, env, [0, 0, 0], 'length', 'scale pivot');
    }
    if (pivot && Math.abs(pivot[0]) <= 1e-9 && Math.abs(pivot[1]) <= 1e-9 && Math.abs(pivot[2]) <= 1e-9) {
      pivot = undefined;
    }
  }

  const scaleIdx = ctx.pushNode({
    kind: 'scale',
    parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
    factor,
    ...(scaleX !== undefined ? { scaleX } : {}),
    ...(scaleY !== undefined ? { scaleY } : {}),
    ...(scaleZ !== undefined ? { scaleZ } : {}),
    ...(pivot ? { pivot } : {}),
  });
  const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
  if (outId === targetId) {
    localBodies.set(targetId, {
      ...target,
      nodeIdx: scaleIdx,
      side: 'solid',
      color: look.color,
      material: look.material,
      loftMeta: undefined,
    });
  } else {
    target.consumed = true;
    localBodies.set(outId, {
      nodeIdx: scaleIdx,
      rootIdx: scaleIdx,
      consumed: false,
      color: look.color,
      material: look.material,
    });
  }
  const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
  const fullOutId = scope.prefix ? `${scope.prefix}.${outId}` : outId;
  for (const [depId, depRec] of localBodies) {
    if (depId === targetId || depId === outId || depRec.decalOf !== fullTargetId) continue;
    const depScaleIdx = ctx.pushNode({
      kind: 'scale',
      parent: { node: depRec.nodeIdx, side: depRec.side ?? 'solid' },
      factor,
      ...(scaleX !== undefined ? { scaleX } : {}),
      ...(scaleY !== undefined ? { scaleY } : {}),
      ...(scaleZ !== undefined ? { scaleZ } : {}),
      ...(pivot ? { pivot } : {}),
    });
    localBodies.set(depId, {
      ...depRec,
      nodeIdx: depScaleIdx,
      side: 'solid',
      decalOf: fullOutId,
      decalTargetNodeIdx: scaleIdx,
      decalScaleTicks: undefined,
      decalText: undefined,
    });
  }
  return true;
}
