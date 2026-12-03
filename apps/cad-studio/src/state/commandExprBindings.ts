import { patchValues, type Values } from '@barocss/cad-model/app';
import {
  dimFromExpression,
  applyInlineParameterBatch,
  singleParameterOfDim,
} from '@barocss/cad-model/engine';
import { dimToExprString, isDimObject, makeLinearDim, type Dim, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import type { Active } from '../app/commandState';
import { evaluateNumericExpressionDetailed } from '../app/mathExpression';

function collectChangedLinearLeaves(
  a: unknown,
  b: unknown,
  path: (string | number)[],
  out: (string | number)[][],
): void {
  if (a === b) return;
  if (typeof b === 'number' && (typeof a === 'number' || (a !== null && typeof a === 'object'))) {
    out.push(path);
    return;
  }
  if (!b || typeof b !== 'object' || !a || typeof a !== 'object') return;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'id' || k === 'kind' || k === 'made') continue;
    collectChangedLinearLeaves(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
      [...path, Array.isArray(b) ? Number(k) : k],
      out,
    );
  }
}

function getAtPath(root: unknown, path: readonly (string | number)[]): unknown {
  let cur = root;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

function setAtPath(root: unknown, path: readonly (string | number)[], value: unknown): unknown {
  if (!path.length) return value;
  const [k, ...rest] = path;
  const copy = (Array.isArray(root) ? [...root] : { ...(root as object) }) as Record<string | number, unknown>;
  copy[k] = setAtPath(copy[k], rest, value);
  return copy;
}

function sameNumberOrExpr(scale: number, offset: number, exprStr: string, params: Readonly<Record<string, number>>): Dim {
  const trimmed = exprStr.trim();
  const single = singleParameterOfDim({ expr: trimmed });
  if (single && Object.hasOwn(params, single)) {
    return makeLinearDim(single, scale, offset);
  }
  if (scale === 1 && offset === 0) return dimFromExpression(trimmed);
  const scaled = scale === 1 ? trimmed : `(${trimmed}) * ${scale}`;
  return { expr: offset === 0 ? scaled : `${scaled} + ${offset}` };
}

/**
 * Resolve pending inline parameter assignments (`name = expr`), promoted clicked dimensions,
 * and symbolic field bindings onto the document produced by `active.cmd.build(...)` in one atomic step.
 */
export function buildCommandDocWithInlineBindings(
  active: Active,
  baseResultDoc: StudioDoc,
): { ok: true; doc: StudioDoc } | { ok: false; error: string } {
  const hasParams = active.pendingParameters && Object.keys(active.pendingParameters).length > 0;
  const hasExprs = active.fieldExprBindings && Object.keys(active.fieldExprBindings).length > 0;
  const hasPromos = (active.pendingPromotions?.length ?? 0) > 0;
  if (!hasParams && !hasExprs && !hasPromos) {
    return { ok: true, doc: baseResultDoc };
  }

  let paramDoc = active.ctx.doc;
  const batch: { name: string; value: number; expr: string | null }[] = [];
  for (const promo of active.pendingPromotions ?? []) {
    batch.push({ name: promo.symbol, value: promo.value, expr: null });
  }
  for (const [name, entry] of Object.entries(active.pendingParameters ?? {})) {
    batch.push({ name, value: entry.value, expr: entry.expr });
  }

  if (batch.length > 0) {
    try {
      paramDoc = applyInlineParameterBatch(paramDoc, batch);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not apply inline parameters.' };
    }
  }

  const params = paramDoc.parameters ?? {};
  // Re-evaluate field numeric values from final evaluated parameters (in case an expression references another newly updated parameter).
  let nextValues: Values = { ...active.values };
  for (const [fieldKey, exprStr] of Object.entries(active.fieldExprBindings ?? {})) {
    const ev = evaluateNumericExpressionDetailed(exprStr, params);
    if (ev.ok && Number.isFinite(ev.value)) {
      nextValues = patchValues(active.cmd, { ...active.ctx, doc: paramDoc }, nextValues, { [fieldKey]: ev.value });
    }
  }

  const probeCtx = { ...active.ctx, doc: paramDoc };
  const built = active.cmd.build ? active.cmd.build(probeCtx, nextValues) : baseResultDoc;
  let nodes = built.nodes.slice();

  if (active.cmd.build && active.fieldExprBindings) {
    for (const [fieldKey, exprStr] of Object.entries(active.fieldExprBindings)) {
      const v0 = Number(nextValues[fieldKey]);
      if (!Number.isFinite(v0)) continue;
      const delta = v0 < 0 ? -1 : 1;
      const v1 = v0 + delta;
      const v2 = v0 + 2 * delta;
      let built1: StudioDoc;
      let built2: StudioDoc;
      try {
        built1 = active.cmd.build(probeCtx, patchValues(active.cmd, probeCtx, nextValues, { [fieldKey]: v1 }));
        built2 = active.cmd.build(probeCtx, patchValues(active.cmd, probeCtx, nextValues, { [fieldKey]: v2 }));
      } catch {
        continue;
      }
      if (built1.nodes.length !== built.nodes.length || built2.nodes.length !== built.nodes.length) continue;

      const paths1: (string | number)[][] = [];
      for (let ni = 0; ni < built.nodes.length; ni++) {
        if (built.nodes[ni] === built1.nodes[ni]) continue;
        const localPaths: (string | number)[][] = [];
        collectChangedLinearLeaves(built.nodes[ni], built1.nodes[ni], [ni], localPaths);
        for (const p of localPaths) paths1.push(p);
      }

      for (const p of paths1) {
        if (p.length > 4) continue;
        const y0 = getAtPath(built.nodes, p);
        const y1 = getAtPath(built1.nodes, p);
        const y2 = getAtPath(built2.nodes, p);
        if (typeof y0 !== 'number' || typeof y1 !== 'number' || typeof y2 !== 'number') continue;
        if (!Number.isFinite(y0) || !Number.isFinite(y1) || !Number.isFinite(y2)) continue;
        const scale = (y1 - y0) / delta;
        if (!Number.isFinite(scale) || Math.abs(scale) <= 1e-12) continue;
        const offset = y0 - scale * v0;
        if (!Number.isFinite(offset)) continue;
        if (Math.abs((scale * v2 + offset) - y2) > 1e-9 * Math.max(1, Math.abs(y2))) continue;

        let dim = sameNumberOrExpr(scale, offset, exprStr, params);
        // Handle rectangle max[k] referencing parameterized min[k] cleanly
        if (p.length === 3 && typeof p[0] === 'number' && p[1] === 'max' && (p[2] === 0 || p[2] === 1)) {
          const sk = nodes[p[0]];
          if (sk?.kind === 'sketch' && sk.profile === 'rectangle') {
            const minDim = sk.min[p[2]];
            if (isDimObject(minDim)) {
              const rhs = sameNumberOrExpr(scale, 0, exprStr, params);
              dim = { expr: `${dimToExprString(minDim)} + ${dimToExprString(rhs)}` };
            }
          }
        }
        nodes = setAtPath(nodes, p, dim) as ModelNode[];
      }
    }
  }

  const finalDoc: StudioDoc = {
    ...built,
    nodes,
    parameters: paramDoc.parameters,
    ...(paramDoc.parameterExpressions ? { parameterExpressions: paramDoc.parameterExpressions } : {}),
  };
  if (!paramDoc.parameterExpressions && 'parameterExpressions' in finalDoc) {
    delete finalDoc.parameterExpressions;
  }
  return { ok: true, doc: finalDoc };
}
