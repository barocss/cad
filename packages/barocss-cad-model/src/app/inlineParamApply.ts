// Atomic single-Undo application of inline parameter definitions (`name = expr`)
// across feature fields, sketch dimensions, drag handles, and CommandStack transactions (#3889).
import { nodeIndexOf } from '../doc/ids';
import {
  dimFromExpression,
  isDimObject,
  singleParameterOfDim,
  type SketchNode,
  type SketchOutline,
  type StudioDoc,
} from '../doc/types';
import {
  applyInlineParamDefinition,
  parseInlineParamDefinition,
  type DimensionUnitKind,
  type InlineInputErrorCode,
  type InlineParamDefinitionContext,
  type InlineParamDefinitionResult,
} from '../engine/inlineParameter';
import { expressionParameterNames, findParameterUsages } from '../engine/parameters';
import {
  beginTransaction,
  commitTransaction,
  currentDoc,
  pushSnapshot,
  rollbackTransaction,
  type CommandStackState,
} from '../history/commandStack';
import { outlineOf } from '../sketch/loops';
import { openOutlineSegments, outlineSegments, slotSegments, type P2 } from '../sketch/profile';
import { resolveSketchDims } from '../sketch/reopen';
import { commitDimension, type Polygon } from '../sketch/rules';
import { editFields, type BindableField } from './editFields';

export interface InlineParamApplySuccess {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly parsed: Exclude<InlineParamDefinitionResult, { kind: 'empty' } | { kind: 'error' }>;
  readonly action: 'create' | 'rename' | 'update-self' | 'update' | 'expr' | 'number';
  readonly parameterName?: string;
  readonly renamedFrom?: string;
  readonly boundExpression: string | null;
  readonly label: string;
}

export interface InlineParamApplyRefusal {
  readonly ok: false;
  readonly doc: StudioDoc;
  readonly code: InlineInputErrorCode | 'NO_FEATURE' | 'PARAMETER_UNBINDABLE';
  readonly error: string;
}

export type InlineParamApplyResult = InlineParamApplySuccess | InlineParamApplyRefusal;

export interface ApplyInlineParamFeatureOptions
  extends Omit<InlineParamDefinitionContext, 'doc' | 'ownedParameterName' | 'targetParameterName'> {
  readonly ownedParameterName?: string | null;
  readonly drivenValues?: Readonly<Record<string, number>>;
}

function unitKindFromEditField(unit: string | undefined): DimensionUnitKind {
  if (unit === '°' || unit === 'deg' || unit === 'rad') return 'angle';
  if (unit === 'mm' || unit === 'cm' || unit === 'm' || unit === 'in') return 'linear';
  return 'unitless';
}

const AUTO_DIM_SYMBOL_RE = /^d\d+$/;

function countBareNodeParameterBindings(doc: StudioDoc, paramName: string): number {
  let count = 0;
  const walk = (v: unknown): void => {
    if (isDimObject(v)) {
      if (singleParameterOfDim(v) === paramName) count++;
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item);
      return;
    }
    if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) {
      for (const [k, child] of Object.entries(v)) {
        if (k === 'expressions' && child && typeof child === 'object' && !Array.isArray(child)) {
          for (const exprVal of Object.values(child as Record<string, unknown>)) {
            if (typeof exprVal === 'string' && singleParameterOfDim(dimFromExpression(exprVal)) === paramName) {
              count++;
            }
          }
        } else {
          walk(child);
        }
      }
    }
  };
  for (const node of doc.nodes) walk(node);
  return count;
}

function countNonNodeParameterReferences(doc: StudioDoc, paramName: string): number {
  let count = 0;
  if (doc.designTable) {
    for (const row of doc.designTable.rows ?? []) {
      if (row.parameters && Object.hasOwn(row.parameters, paramName)) count++;
    }
  }
  if (doc.configurations) {
    for (const cfg of Object.values(doc.configurations)) {
      if (cfg && typeof cfg === 'object' && Object.hasOwn(cfg, paramName)) count++;
    }
  }
  if (doc.designForms) {
    for (const form of doc.designForms) {
      for (const field of form.fields) {
        if (field.binding.kind === 'parameter' && field.binding.parameter === paramName) count++;
        if (field.visibleWhen && expressionParameterNames(field.visibleWhen).includes(paramName)) count++;
      }
      for (const sec of form.layout ?? []) {
        if (sec.visibleWhen && expressionParameterNames(sec.visibleWhen).includes(paramName)) count++;
      }
    }
  }
  return count;
}

function detectOwnedParamFromExpr(
  doc: StudioDoc,
  expr: string | null | undefined,
): string | null {
  if (!expr) return null;
  const dim = dimFromExpression(expr);
  const single = singleParameterOfDim(dim);
  if (!single || !Object.hasOwn(doc.parameters, single)) return null;

  const usageReport = findParameterUsages(doc, single);
  let directUsageCount = 0;
  for (const reader of usageReport.direct) {
    directUsageCount += Math.max(1, reader.fields.length);
  }
  const extraRefs = countNonNodeParameterReferences(doc, single);
  const totalRefs = directUsageCount + extraRefs;

  // Exclusively referenced by this single edited target in the entire document.
  if (totalRefs <= 1) return single;

  // Auto-generated dimension symbol (e.g. `d7`) owned by a single bare dimension while downstream
  // formulas (`d7 * 2`, `parameterExpressions`, `designForms`) read it (#3889 AC2).
  if (AUTO_DIM_SYMBOL_RE.test(single) && countBareNodeParameterBindings(doc, single) <= 1) {
    return single;
  }

  // Shared user parameter (e.g. `width` referenced by sketch + extrude): NEVER auto-rename globally (#4013).
  return null;
}

function outlineToPolygon(o: SketchOutline, closed: boolean): Polygon {
  return {
    kind: 'polygon',
    closed,
    points: o.points.map(p => [p[0], p[1]] as [number, number]),
    bulges: o.bulges ? [...o.bulges] : o.points.map(() => 0),
    ...(o.beziers ? { beziers: o.beziers.map(b => (b ? { cp1: [b.cp1[0], b.cp1[1]] as [number, number], cp2: [b.cp2[0], b.cp2[1]] as [number, number] } : null)) } : {}),
    ...(o.lengths ? { lengths: { ...o.lengths } } : {}),
    ...(o.radii ? { radii: { ...o.radii } } : {}),
    ...(o.tangents ? { tangents: [...o.tangents] } : {}),
    ...(o.equalRadii ? { equalRadii: o.equalRadii.map(p => [p[0], p[1]] as [number, number]) } : {}),
    ...(o.concentric ? { concentric: o.concentric.map(p => [p[0], p[1]] as [number, number]) } : {}),
    ...(o.hv ? { hv: { h: [...o.hv.h], v: [...o.hv.v] } } : {}),
    ...(o.rules ? { rules: o.rules.map(r => ({ ...r })) } : {}),
    ...(o.expressions && Object.keys(o.expressions).length ? { expressions: { ...o.expressions } } : {}),
    ...(o.references?.length ? { references: o.references.map(r => ({ ...r })) } : {}),
    ...(o.circles ? { circles: o.circles.map(c => ({ c: [c.c[0], c.c[1]] as [number, number], r: c.r })) } : {}),
    ...(o.patterns?.length ? { patterns: o.patterns.map(p => ({ ...p })) } : {}),
    ...(o.patternSeq ? { patternSeq: o.patternSeq } : {}),
  };
}

/**
 * Parse and atomically apply an inline parameter input (`wall = 2.5 mm`, `inner_w = width - wall * 2`,
 * `flange_h = 15 mm` renaming owned `d7`, formula, or plain number) to a feature edit field.
 *
 * Returns a single immutable `StudioDoc` transition ready for 1-step Undo/Redo, or a structured
 * refusal leaving `doc` untouched.
 */
export function applyInlineParamToFeatureField(
  doc: StudioDoc,
  target: { readonly feature: number | string; readonly field: string },
  rawInput: string,
  options?: ApplyInlineParamFeatureOptions,
): InlineParamApplyResult {
  const idx = typeof target.feature === 'number' ? target.feature : nodeIndexOf(doc.nodes, target.feature);
  if (!Number.isInteger(idx) || idx < 0 || idx >= doc.nodes.length) {
    return {
      ok: false,
      doc,
      code: 'NO_FEATURE',
      error: `No feature ${JSON.stringify(target.feature)} in document.`,
    };
  }
  const fields = editFields(doc.nodes, idx, doc.parameters);
  const field = fields.find(f => f.key === target.field);
  if (!field || field.kind !== 'number') {
    return {
      ok: false,
      doc,
      code: 'PARAMETER_UNBINDABLE',
      error: `Feature ${idx} has no numeric field "${target.field}".`,
    };
  }

  const bindable = field as BindableField;
  const existingExpr = bindable.expr?.(doc.nodes) ?? null;
  const ownedParam = options?.ownedParameterName !== undefined
    ? options.ownedParameterName
    : detectOwnedParamFromExpr(doc, existingExpr);
  const unitKind = options?.unitKind ?? unitKindFromEditField(field.unit);

  const parsed = parseInlineParamDefinition(rawInput, {
    ...options,
    doc,
    unitKind,
    ownedParameterName: ownedParam,
  });

  if (parsed.kind === 'empty') {
    return { ok: false, doc, code: 'SYNTAX', error: parsed.error };
  }
  if (parsed.kind === 'error') {
    return { ok: false, doc, code: parsed.code, error: parsed.error };
  }

  if (parsed.kind === 'assign') {
    if (!('bind' in field) && !bindable.bindExpr) {
      return {
        ok: false,
        doc,
        code: 'PARAMETER_UNBINDABLE',
        error: `Feature ${idx}'s field "${target.field}" cannot be bound to a parameter.`,
      };
    }
    const nextDocAfterParam = applyInlineParamDefinition(doc, parsed, {
      drivenValues: options?.drivenValues,
    });
    // If we renamed the already-bound owned parameter, renameParameter already rewrote the field binding.
    let nextNodes = nextDocAfterParam.nodes;
    if (parsed.action !== 'rename') {
      const refreshedFields = editFields(nextNodes, idx, nextDocAfterParam.parameters);
      const refreshed = refreshedFields.find(f => f.key === target.field) as BindableField | undefined;
      if (!refreshed || (!refreshed.bind && !refreshed.bindExpr)) {
        return {
          ok: false,
          doc,
          code: 'PARAMETER_UNBINDABLE',
          error: `Feature ${idx}'s field "${target.field}" cannot be bound to "${parsed.name}".`,
        };
      }
      const boundNodes = refreshed.bind
        ? refreshed.bind(nextNodes, parsed.name)
        : refreshed.bindExpr!(nextNodes, parsed.name);
      if (!boundNodes) {
        return {
          ok: false,
          doc,
          code: 'PARAMETER_UNBINDABLE',
          error: `Feature ${idx}'s field "${target.field}" cannot bind directly to "${parsed.name}".`,
        };
      }
      nextNodes = boundNodes;
    }
    const finalDoc: StudioDoc = { ...nextDocAfterParam, nodes: nextNodes };
    const label = parsed.action === 'rename' && parsed.renameFrom
      ? `Rename ${parsed.renameFrom} to ${parsed.name}`
      : `Define ${parsed.name} on ${target.field}`;
    return {
      ok: true,
      doc: finalDoc,
      parsed,
      action: parsed.action,
      parameterName: parsed.name,
      ...(parsed.renameFrom ? { renamedFrom: parsed.renameFrom } : {}),
      boundExpression: parsed.name,
      label,
    };
  }

  if (parsed.kind === 'expr') {
    if (!bindable.bindExpr) {
      return {
        ok: false,
        doc,
        code: 'PARAMETER_UNBINDABLE',
        error: `Feature ${idx}'s field "${target.field}" does not support symbolic expressions.`,
      };
    }
    const boundNodes = bindable.bindExpr(doc.nodes, parsed.expr);
    if (!boundNodes) {
      return {
        ok: false,
        doc,
        code: 'PARAMETER_UNBINDABLE',
        error: `Feature ${idx}'s field "${target.field}" could not bind expression "${parsed.expr}".`,
      };
    }
    return {
      ok: true,
      doc: { ...doc, nodes: boundNodes },
      parsed,
      action: 'expr',
      boundExpression: parsed.expr,
      label: `Set ${target.field} = ${parsed.expr}`,
    };
  }

  // Plain numeric literal
  const nextNodes = field.set(doc.nodes, parsed.value);
  return {
    ok: true,
    doc: { ...doc, nodes: nextNodes },
    parsed,
    action: 'number',
    boundExpression: null,
    label: `Set ${target.field} = ${parsed.value}`,
  };
}

/**
 * Parse and atomically apply an inline parameter input (`wall = 2.5 mm`, `flange_h = 15 mm` renaming `d7`,
 * formula, or plain numeric value) to a sketch dimension (`outline.expressions[dimKey]`, `slot.expressions`,
 * or rectangle/circle edit fields).
 */
export function applyInlineParamToSketchDimension(
  doc: StudioDoc,
  target: { readonly sketch: number | string; readonly dimKey: string },
  rawInput: string,
  options?: ApplyInlineParamFeatureOptions,
): InlineParamApplyResult {
  const idx = typeof target.sketch === 'number' ? target.sketch : nodeIndexOf(doc.nodes, target.sketch);
  if (!Number.isInteger(idx) || idx < 0 || idx >= doc.nodes.length) {
    return {
      ok: false,
      doc,
      code: 'NO_FEATURE',
      error: `No sketch ${JSON.stringify(target.sketch)} in document.`,
    };
  }
  const node = doc.nodes[idx];
  if (node.kind !== 'sketch') {
    return {
      ok: false,
      doc,
      code: 'PARAMETER_UNBINDABLE',
      error: `Node ${idx} is "${node.kind}", not a sketch.`,
    };
  }

  const sketch = node as SketchNode;
  const isSlotKey = sketch.profile === 'loop' && sketch.slot !== undefined
    && (target.dimKey === 'length' || target.dimKey === 'width');
  const hasOutline = sketch.outline !== undefined;

  // Delegate simple rectangle/circle standard edit fields when no outline expression map is targeted.
  if (!isSlotKey && !hasOutline && (sketch.profile === 'rectangle' || sketch.profile === 'circle')) {
    return applyInlineParamToFeatureField(doc, { feature: idx, field: target.dimKey }, rawInput, options);
  }

  const existingExpr = isSlotKey
    ? sketch.slot?.expressions?.[target.dimKey as 'length' | 'width']
    : sketch.outline?.expressions?.[target.dimKey];
  const ownedParam = options?.ownedParameterName !== undefined
    ? options.ownedParameterName
    : detectOwnedParamFromExpr(doc, existingExpr);
  const unitKind: DimensionUnitKind | 'auto' = options?.unitKind
    ?? (target.dimKey.startsWith('ang') ? 'angle' : 'linear');

  const parsed = parseInlineParamDefinition(rawInput, {
    ...options,
    doc,
    unitKind,
    ownedParameterName: ownedParam,
  });

  if (parsed.kind === 'empty') {
    return { ok: false, doc, code: 'SYNTAX', error: parsed.error };
  }
  if (parsed.kind === 'error') {
    return { ok: false, doc, code: parsed.code, error: parsed.error };
  }

  let workingDoc = doc;
  let boundExpression: string | null = null;
  let action: InlineParamApplySuccess['action'];
  let parameterName: string | undefined;
  let renamedFrom: string | undefined;
  let label: string;

  if (parsed.kind === 'assign') {
    workingDoc = applyInlineParamDefinition(doc, parsed, { drivenValues: options?.drivenValues });
    boundExpression = parsed.name;
    action = parsed.action;
    parameterName = parsed.name;
    renamedFrom = parsed.renameFrom;
    label = parsed.action === 'rename' && parsed.renameFrom
      ? `Rename ${parsed.renameFrom} to ${parsed.name}`
      : `Define ${parsed.name} on sketch ${target.dimKey}`;
  } else if (parsed.kind === 'expr') {
    boundExpression = parsed.expr;
    action = 'expr';
    label = `Set sketch ${target.dimKey} = ${parsed.expr}`;
  } else {
    boundExpression = null;
    action = 'number';
    label = `Set sketch ${target.dimKey} = ${parsed.value}`;
  }

  const updatedSketchBase = workingDoc.nodes[idx] as SketchNode;
  let updatedSketch: SketchNode = updatedSketchBase;

  if (isSlotKey && updatedSketchBase.profile === 'loop' && updatedSketchBase.slot) {
    const nextSlotExprs = { ...(updatedSketchBase.slot.expressions ?? {}) };
    const slotKey = target.dimKey as 'length' | 'width';
    if (boundExpression !== null) nextSlotExprs[slotKey] = boundExpression;
    else delete nextSlotExprs[slotKey];
    const hasSlotExprs = Object.keys(nextSlotExprs).length > 0;
    const nextSlot = { ...updatedSketchBase.slot };
    if (hasSlotExprs) nextSlot.expressions = nextSlotExprs;
    else delete nextSlot.expressions;
    if (parsed.kind === 'number') {
      if (!(parsed.value > 0)) {
        return {
          ok: false,
          doc,
          code: 'SYNTAX',
          error: `Slot ${slotKey} must be greater than zero (got ${parsed.value}).`,
        };
      }
      if (slotKey === 'width') {
        nextSlot.r = parsed.value / 2;
      } else {
        const curLen = Math.hypot(nextSlot.b[0] - nextSlot.a[0], nextSlot.b[1] - nextSlot.a[1]);
        const ux = curLen > 0 ? (nextSlot.b[0] - nextSlot.a[0]) / curLen : 1;
        const uy = curLen > 0 ? (nextSlot.b[1] - nextSlot.a[1]) / curLen : 0;
        const mx = (nextSlot.a[0] + nextSlot.b[0]) * 0.5;
        const my = (nextSlot.a[1] + nextSlot.b[1]) * 0.5;
        nextSlot.a = [mx - ux * parsed.value * 0.5, my - uy * parsed.value * 0.5];
        nextSlot.b = [mx + ux * parsed.value * 0.5, my + uy * parsed.value * 0.5];
      }
      updatedSketch = {
        ...updatedSketchBase,
        segments: slotSegments(nextSlot.a, nextSlot.b, nextSlot.r),
        slot: nextSlot,
      };
    } else {
      updatedSketch = { ...updatedSketchBase, slot: nextSlot };
    }
  } else if (updatedSketchBase.outline) {
    const nextExprs = { ...(updatedSketchBase.outline.expressions ?? {}) };
    if (boundExpression !== null) nextExprs[target.dimKey] = boundExpression;
    else delete nextExprs[target.dimKey];
    const nextOutline: SketchOutline = { ...updatedSketchBase.outline };
    if (Object.keys(nextExprs).length > 0) nextOutline.expressions = nextExprs;
    else delete nextOutline.expressions;
    if (parsed.kind === 'number') {
      const isClosed = (updatedSketchBase.profile === 'polygon' || updatedSketchBase.profile === 'loop')
        ? updatedSketchBase.closed !== false
        : true;
      const poly = outlineToPolygon(nextOutline, isClosed);
      const edited = commitDimension(poly, target.dimKey, parsed.value);
      if (!edited.ok) {
        return {
          ok: false,
          doc,
          code: 'PARAMETER_UNBINDABLE',
          error: `Cannot set sketch dimension "${target.dimKey}" = ${parsed.value}: ${edited.reason}`,
        };
      }
      const committedOutline = outlineOf(edited.shape);
      if (!committedOutline) {
        return {
          ok: false,
          doc,
          code: 'PARAMETER_UNBINDABLE',
          error: `Sketch dimension "${target.dimKey}" could not update outline geometry.`,
        };
      }
      if (Object.keys(nextExprs).length > 0) committedOutline.expressions = nextExprs;
      else delete committedOutline.expressions;

      if (updatedSketchBase.profile === 'rectangle') {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const pt of edited.shape.points) {
          if (pt[0] < minX) minX = pt[0];
          if (pt[0] > maxX) maxX = pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[1] > maxY) maxY = pt[1];
        }
        updatedSketch = { ...updatedSketchBase, min: [minX, minY], max: [maxX, maxY], outline: committedOutline };
      } else if (updatedSketchBase.profile === 'polygon') {
        updatedSketch = {
          ...updatedSketchBase,
          points: edited.shape.points.map(p => [p[0], p[1]]),
          outline: committedOutline,
        };
      } else if (updatedSketchBase.profile === 'loop') {
        const segs = isClosed
          ? outlineSegments(edited.shape.points as P2[], edited.shape.bulges, edited.shape.beziers)
          : openOutlineSegments(edited.shape.points as P2[], edited.shape.bulges, edited.shape.beziers);
        updatedSketch = {
          ...updatedSketchBase,
          segments: segs,
          ...(!isClosed && edited.shape.points.length >= 2
            ? { end: [edited.shape.points[edited.shape.points.length - 1][0], edited.shape.points[edited.shape.points.length - 1][1]] as [number, number] }
            : {}),
          outline: committedOutline,
        };
      } else {
        updatedSketch = { ...updatedSketchBase, outline: committedOutline };
      }
    } else {
      updatedSketch = { ...updatedSketchBase, outline: nextOutline };
    }
  } else {
    return {
      ok: false,
      doc,
      code: 'PARAMETER_UNBINDABLE',
      error: `Sketch ${idx} does not have an outline or slot expression map for "${target.dimKey}".`,
    };
  }

  // Re-solve sketch geometry cleanly against the updated parameters & expressions.
  try {
    const solved = resolveSketchDims(updatedSketch, workingDoc.parameters);
    // Preserve outline.expressions / slot.expressions and any Dim refs on the node while keeping solved geometry.
    if (updatedSketch.outline && solved.outline) {
      updatedSketch = {
        ...solved,
        outline: {
          ...solved.outline,
          ...(updatedSketch.outline.expressions ? { expressions: updatedSketch.outline.expressions } : {}),
        },
      };
    } else {
      updatedSketch = solved;
    }
  } catch (err) {
    return {
      ok: false,
      doc,
      code: 'VALUE',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const finalNodes = workingDoc.nodes.map((n, i) => (i === idx ? updatedSketch : n));
  return {
    ok: true,
    doc: { ...workingDoc, nodes: finalNodes },
    parsed,
    action,
    ...(parameterName ? { parameterName } : {}),
    ...(renamedFrom ? { renamedFrom } : {}),
    boundExpression,
    label,
  };
}

/**
 * Commit any inline-parameter mutation into a `CommandStackState<StudioDoc>` as a single atomic
 * Undo/Redo transaction (1 Undo reverts both parameter create/rename and target binding; 1 Redo restores both).
 */
export function commitInlineParamTransaction(
  stack: CommandStackState<StudioDoc>,
  applyFn: (doc: StudioDoc) => InlineParamApplyResult,
): { readonly stack: CommandStackState<StudioDoc>; readonly result: InlineParamApplyResult } {
  const baseDoc = currentDoc(stack);
  let tx = beginTransaction(stack, 'Inline parameter edit');
  try {
    const result = applyFn(baseDoc);
    if (!result.ok) {
      return { stack: rollbackTransaction(tx), result };
    }
    tx = pushSnapshot(tx, result.doc, result.label);
    const committed = commitTransaction(tx, result.label);
    return { stack: committed, result };
  } catch (err) {
    return {
      stack: rollbackTransaction(tx),
      result: {
        ok: false,
        doc: baseDoc,
        code: 'EVALUATION',
        error: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/** Convenience helper: apply an inline parameter input to a feature field inside one Undo/Redo step. */
export function applyInlineParamToFeatureWithStack(
  stack: CommandStackState<StudioDoc>,
  target: { readonly feature: number | string; readonly field: string },
  rawInput: string,
  options?: ApplyInlineParamFeatureOptions,
): { readonly stack: CommandStackState<StudioDoc>; readonly result: InlineParamApplyResult } {
  return commitInlineParamTransaction(stack, doc =>
    applyInlineParamToFeatureField(doc, target, rawInput, options),
  );
}

/** Convenience helper: apply an inline parameter input to a sketch dimension inside one Undo/Redo step. */
export function applyInlineParamToSketchWithStack(
  stack: CommandStackState<StudioDoc>,
  target: { readonly sketch: number | string; readonly dimKey: string },
  rawInput: string,
  options?: ApplyInlineParamFeatureOptions,
): { readonly stack: CommandStackState<StudioDoc>; readonly result: InlineParamApplyResult } {
  return commitInlineParamTransaction(stack, doc =>
    applyInlineParamToSketchDimension(doc, target, rawInput, options),
  );
}
