import { equationCurveParameters, renameEquationCurveFormula } from '@barocss/cad';
import { bindSketchLengthNode, unbindSketchLengthNode } from '../sketch/driven';
// A part's named parameters (H1 = 20 …) as core functions, verb(doc, …) → doc (O21; api-conventions §3): added, given
// new values, renamed everywhere they are used, removed with their uses keeping the value, and bound to a feature's
// value. The studio's Parameters panel, the agent's features.parameters action and the facade's withParameters call
// these. Pure: the document is evaluated by whoever uses it. The codes and texts are the facade's
// (packages/barocss-cad/src/api/part.ts): PARAMETER_UNKNOWN, PARAMETER_NAME, VALUE, PARAMETER_UNBINDABLE.
import {
  dimUsesParameter, isDimExpr, isDimObject, isValidDimExpr, renameDimParameter,
  type DrivenDimensionSpec, type ModelNode, type StudioDoc,
} from '../doc/types';
import { featureId, nodeIndexOf } from '../doc/ids';
import { refusal, type CadModelCode } from './refusal';
import { editFields, type BindableField } from '../app/editFields';
import { collectDrivenEntries, parameterUsages, type ParameterUsage } from './drivenDimensions';
import { rewriteDesignFormsParameter } from './designFormsValidate';
import {
  buildParameterUsedByIndex,
  evaluateParameterExpressions,
  expressionParameterNames,
  filterParametersByQuery,
  findParameterUsages,
  rewriteExpressionParameter,
  syncParameterDrivenExpressions,
  usedByIndex,
  type ParameterFilterMatch,
  type ParameterReader,
  type ParameterReaderKind,
  type ParameterUsageReport,
  type ParameterUsedByIndex,
} from './parameterUsages';

export {
  parameterUsages,
  type ParameterUsage,
  findParameterUsages,
  buildParameterUsedByIndex,
  usedByIndex,
  filterParametersByQuery,
  evaluateParameterExpressions,
  syncParameterDrivenExpressions,
  expressionParameterNames,
  rewriteExpressionParameter,
  type ParameterReader,
  type ParameterReaderKind,
  type ParameterUsageReport,
  type ParameterUsedByIndex,
  type ParameterFilterMatch,
};

/** What the parameter functions refuse with. */
export const PARAMETER_CODES: readonly CadModelCode[] = ['PARAMETER_UNKNOWN', 'PARAMETER_NAME', 'PARAMETER_EXISTS', 'PARAMETER_UNBINDABLE', 'PARAMETER_CYCLE', 'VALUE', 'NO_FEATURE'];

/** A parameter's name, as the Parameters panel takes one: a letter, then letters, digits and _, up to 32. */
export const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

const listed = (parameters: Readonly<Record<string, number>>) => Object.keys(parameters).join(', ') || 'none';
function checkName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !PARAMETER_NAME.test(name)) throw refusal('PARAMETER_NAME', `a parameter's name starts with a letter and has letters, digits and _ (up to 32), not ${JSON.stringify(name)}`);
}
function checkValue(name: string, v: unknown): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw refusal('VALUE', `${name} takes a number, not ${String(v)}`);
}
function checkKnown(doc: StudioDoc, names: readonly string[]): void {
  const unknown = names.filter(k => !Object.hasOwn(doc.parameters, k));
  if (unknown.length) throw refusal('PARAMETER_UNKNOWN', `no parameter ${unknown.join(', ')}; the parameters are ${listed(doc.parameters)}`);
}

function rewriteExprMap(
  map: Readonly<Record<string, string>> | undefined,
  from: string,
  to: string | number,
  keyMode: 'keep' | 'rename' | 'drop' = 'keep',
): { map: Record<string, string> | undefined; changed: boolean } {
  if (!map) return { map: undefined, changed: false };
  const next: Record<string, string> = {};
  let changed = false;
  for (const [k, rawExpr] of Object.entries(map)) {
    if (keyMode === 'drop' && k === from) {
      changed = true;
      continue;
    }
    const nextKey = keyMode === 'rename' && k === from ? String(to) : k;
    if (nextKey !== k) changed = true;
    const rewritten = rewriteExpressionParameter(rawExpr, from, to);
    if (rewritten.changed) changed = true;
    if (typeof rewritten.next === 'number') {
      // Constant folded expression (e.g. removing parameter substituted its numeric value).
      changed = true;
      continue;
    }
    next[nextKey] = rewritten.next;
  }
  const hasEntries = Object.keys(next).length > 0;
  return { map: hasEntries ? next : undefined, changed };
}

function rewriteExpressionsAcrossDoc(
  doc: StudioDoc,
  from: string,
  to: string | number,
  keyMode: 'rename' | 'drop',
): Partial<StudioDoc> {
  const patch: Partial<StudioDoc> = {};
  if (doc.parameterExpressions) {
    const res = rewriteExprMap(doc.parameterExpressions, from, to, keyMode);
    if (res.changed) {
      patch.parameterExpressions = res.map;
    }
  }
  if (doc.instances?.length) {
    let changed = false;
    const instances = doc.instances.map(inst => {
      const je = rewriteExprMap(inst.jointExpressions, from, to, 'keep');
      const ie = rewriteExprMap(inst.expressions, from, to, 'keep');
      const joints = inst.joints ? renamedChecked(inst.joints, from, to, `instance ${inst.id} joints`) : inst.joints;
      const position = renamedChecked(inst.position, from, to, `instance ${inst.id} position`);
      const rotation = renamedChecked(inst.rotation, from, to, `instance ${inst.id} rotation`);
      if (!je.changed && !ie.changed && joints === inst.joints && position === inst.position && rotation === inst.rotation) {
        return inst;
      }
      changed = true;
      const next = { ...inst, position, rotation, ...(joints !== undefined ? { joints } : {}) };
      if (je.changed) {
        if (je.map) next.jointExpressions = je.map;
        else delete next.jointExpressions;
      }
      if (ie.changed) {
        if (ie.map) next.expressions = ie.map;
        else delete next.expressions;
      }
      return next;
    });
    if (changed) patch.instances = instances;
  }
  if (doc.mates?.length) {
    let changed = false;
    const mates = doc.mates.map(mate => {
      const me = rewriteExprMap(mate.expressions, from, to, 'keep');
      const renamedMate = renamedChecked(mate, from, to, `mate ${mate.id}`);
      if (!me.changed && renamedMate === mate) return mate;
      changed = true;
      const next = { ...renamedMate };
      if (me.changed) {
        if (me.map) next.expressions = me.map;
        else delete next.expressions;
      }
      return next;
    });
    if (changed) patch.mates = mates;
  }
  if (doc.assemblyCuts?.length) {
    let changed = false;
    const cuts = doc.assemblyCuts.map(cut => {
      const ce = rewriteExprMap(cut.expressions, from, to, 'keep');
      const renamedCut = renamedChecked(cut, from, to, `assemblyCut ${cut.id}`);
      if (!ce.changed && renamedCut === cut) return cut;
      changed = true;
      const next = { ...renamedCut };
      if (ce.changed) {
        if (ce.map) next.expressions = ce.map;
        else delete next.expressions;
      }
      return next;
    });
    if (changed) patch.assemblyCuts = cuts;
  }
  if (doc.instancePatterns?.length) {
    let changed = false;
    const patterns = doc.instancePatterns.map(pat => {
      const pe = rewriteExprMap(pat.expressions, from, to, 'keep');
      const renamedPat = renamedChecked(pat, from, to, `instancePattern ${pat.id}`);
      if (!pe.changed && renamedPat === pat) return pat;
      changed = true;
      const next = { ...renamedPat };
      if (pe.changed) {
        if (pe.map) next.expressions = pe.map;
        else delete next.expressions;
      }
      return next;
    });
    if (changed) patch.instancePatterns = patterns;
  }
  if (doc.robot) {
    let robotChanged = false;
    let nextRobot = doc.robot;
    if (doc.robot.joints) {
      let jChanged = false;
      const joints = { ...doc.robot.joints };
      for (const [jName, cfg] of Object.entries(doc.robot.joints)) {
        const je = rewriteExprMap(cfg.expressions, from, to, 'keep');
        const renamedCfg = renamedChecked(cfg, from, to, `robot.joints.${jName}`);
        if (je.changed || renamedCfg !== cfg) {
          jChanged = true;
          const nextCfg = { ...renamedCfg };
          if (je.changed) {
            if (je.map) nextCfg.expressions = je.map;
            else delete nextCfg.expressions;
          }
          joints[jName] = nextCfg;
        }
      }
      if (jChanged) {
        nextRobot = { ...nextRobot, joints };
        robotChanged = true;
      }
    }
    if (doc.robot.frames) {
      let fChanged = false;
      const frames = { ...doc.robot.frames };
      for (const [fName, cfg] of Object.entries(doc.robot.frames)) {
        const fe = rewriteExprMap(cfg.expressions, from, to, 'keep');
        const renamedCfg = renamedChecked(cfg, from, to, `robot.frames.${fName}`);
        if (fe.changed || renamedCfg !== cfg) {
          fChanged = true;
          const nextCfg = { ...renamedCfg };
          if (fe.changed) {
            if (fe.map) nextCfg.expressions = fe.map;
            else delete nextCfg.expressions;
          }
          frames[fName] = nextCfg;
        }
      }
      if (fChanged) {
        nextRobot = { ...nextRobot, frames };
        robotChanged = true;
      }
    }
    if (doc.robot.motions?.length) {
      let mChanged = false;
      const motions = doc.robot.motions.map(m => {
        const me = rewriteExprMap(m.expressions, from, to, 'keep');
        const renamedM = renamedChecked(m, from, to, `robot.motions.${m.name}`);
        if (!me.changed && renamedM === m) return m;
        mChanged = true;
        const nextM = { ...renamedM };
        if (me.changed) {
          if (me.map) nextM.expressions = me.map;
          else delete nextM.expressions;
        }
        return nextM;
      });
      if (mChanged) {
        nextRobot = { ...nextRobot, motions };
        robotChanged = true;
      }
    }
    if (robotChanged) patch.robot = nextRobot;
  }
  return patch;
}

/** A document's parameters given new values — each one it has, each value a finite number — the order kept. */
export function withParameters(
  doc: StudioDoc,
  edits: Readonly<Record<string, number>>,
  options?: { drivenValues?: Readonly<Record<string, number>> },
): StudioDoc {
  checkKnown(doc, Object.keys(edits));
  for (const [k, v] of Object.entries(edits)) checkValue(k, v);
  let nextExprs = doc.parameterExpressions;
  if (nextExprs) {
    let removed = false;
    const copy = { ...nextExprs };
    for (const k of Object.keys(edits)) {
      if (Object.hasOwn(copy, k)) {
        delete copy[k];
        removed = true;
      }
    }
    if (removed) nextExprs = Object.keys(copy).length ? copy : undefined;
  }
  const updated: StudioDoc = {
    ...doc,
    parameters: { ...doc.parameters, ...edits },
  };
  if (nextExprs !== doc.parameterExpressions) {
    if (nextExprs) updated.parameterExpressions = nextExprs;
    else delete updated.parameterExpressions;
  }
  return syncParameterDrivenExpressions(updated, options?.drivenValues);
}

/** Set or clear a symbolic formula expression for a parameter and re-evaluate derived values in topological order. */
export function setParameterExpression(
  doc: StudioDoc,
  name: string,
  expr: string | null,
  options?: { drivenValues?: Readonly<Record<string, number>> },
): StudioDoc {
  checkName(name);
  if (expr === null) {
    checkKnown(doc, [name]);
    if (!doc.parameterExpressions || !Object.hasOwn(doc.parameterExpressions, name)) return doc;
    const copy = { ...doc.parameterExpressions };
    delete copy[name];
    const next: StudioDoc = { ...doc };
    if (Object.keys(copy).length) next.parameterExpressions = copy;
    else delete next.parameterExpressions;
    return syncParameterDrivenExpressions(next, options?.drivenValues);
  }
  if (!Object.hasOwn(doc.parameters, name)) {
    const drivenNames = new Set(collectDrivenEntries({ ...doc, parameters: {} }).map(e => e.name));
    if (drivenNames.has(name)) throw refusal('PARAMETER_EXISTS', `there is a driven dimension ${name} already; rename it first`);
  }
  const trimmed = typeof expr === 'string' ? expr.trim() : '';
  const parameters = Object.hasOwn(doc.parameters, name) ? doc.parameters : { ...doc.parameters, [name]: 0 };
  const parameterExpressions = { ...(doc.parameterExpressions ?? {}), [name]: trimmed };
  return syncParameterDrivenExpressions({ ...doc, parameters, parameterExpressions }, options?.drivenValues);
}

/** Apply multiple numeric value edits and/or expression edits atomically in one rebuild step. */
export function applyParameterBatch(
  doc: StudioDoc,
  edits: {
    values?: Readonly<Record<string, number>>;
    expressions?: Readonly<Record<string, string | null>>;
  },
  options?: { drivenValues?: Readonly<Record<string, number>> },
): StudioDoc {
  const values = edits.values ?? {};
  const expressions = edits.expressions ?? {};
  checkKnown(doc, Object.keys(values));
  for (const [k, v] of Object.entries(values)) checkValue(k, v);
  const drivenNames = new Set(collectDrivenEntries({ ...doc, parameters: {} }).map(e => e.name));
  for (const [k, expr] of Object.entries(expressions)) {
    checkName(k);
    if (expr === null) {
      checkKnown(doc, [k]);
    } else if (!Object.hasOwn(doc.parameters, k) && drivenNames.has(k)) {
      throw refusal('PARAMETER_EXISTS', `there is a driven dimension ${k} already; rename it first`);
    }
  }
  const nextParams: Record<string, number> = { ...doc.parameters, ...values };
  const nextExprs: Record<string, string> = { ...(doc.parameterExpressions ?? {}) };
  for (const k of Object.keys(values)) {
    if (!Object.hasOwn(expressions, k) && Object.hasOwn(nextExprs, k)) {
      delete nextExprs[k];
    }
  }
  for (const [k, rawExpr] of Object.entries(expressions)) {
    if (rawExpr === null) {
      delete nextExprs[k];
    } else {
      if (!Object.hasOwn(nextParams, k)) nextParams[k] = 0;
      nextExprs[k] = rawExpr.trim();
    }
  }
  const next: StudioDoc = { ...doc, parameters: nextParams };
  if (Object.keys(nextExprs).length) next.parameterExpressions = nextExprs;
  else delete next.parameterExpressions;
  return syncParameterDrivenExpressions(next, options?.drivenValues);
}

/** New parameters with their values, after the ones there (a name there already is refused, PARAMETER_EXISTS). */
export function addParameters(doc: StudioDoc, values: Readonly<Record<string, number>>): StudioDoc {
  const drivenNames = new Set(collectDrivenEntries({ ...doc, parameters: {} }).map(e => e.name));
  for (const [k, v] of Object.entries(values)) {
    checkName(k); checkValue(k, v);
    if (Object.hasOwn(doc.parameters, k)) throw refusal('PARAMETER_EXISTS', `there is a parameter ${k} already; set its value instead`);
    if (drivenNames.has(k)) throw refusal('PARAMETER_EXISTS', `there is a driven dimension ${k} already; rename it first`);
  }
  return { ...doc, parameters: { ...doc.parameters, ...values } };
}

/** A parameter renamed in place (its order kept), every reference to it in the features and the configurations too. */
export function renameParameter(doc: StudioDoc, from: string, to: string): StudioDoc {
  checkKnown(doc, [from]); checkName(to);
  if (to === from) return doc;
  if (Object.hasOwn(doc.parameters, to)) throw refusal('PARAMETER_EXISTS', `there is a parameter ${to} already`);
  const drivenNames = new Set(collectDrivenEntries({ ...doc, parameters: {} }).map(e => e.name));
  if (drivenNames.has(to)) throw refusal('PARAMETER_EXISTS', `there is a driven dimension ${to} already`);
  const collision = Object.entries(doc.configurations ?? {}).find(([, values]) => Object.hasOwn(values, to));
  if (collision) throw refusal('PARAMETER_EXISTS', `configuration ${JSON.stringify(collision[0])} already contains parameter ${to}`);
  const parameters = Object.fromEntries(
    Object.entries(doc.parameters).map(([k, v]) => [
      k === from ? to : k,
      isDimObject(v) ? (renamedChecked(v, from, to, `parameter ${k}`) as number) : v,
    ]),
  );
  const configurations = doc.configurations && Object.fromEntries(
    Object.entries(doc.configurations).map(([c, vs]) => [
      c,
      Object.fromEntries(
        Object.entries(vs).map(([k, v]) => [
          k === from ? to : k,
          isDimObject(v) ? (renamedChecked(v, from, to, `configuration ${JSON.stringify(c)} parameter ${k}`) as number) : v,
        ]),
      ),
    ]),
  );
  const nodes = referencesRenamed(doc.nodes, from, to);
  const sections = doc.frames?.sections;
  const nextSections = sections ? renamedChecked(sections, from, to, 'frame sections') : undefined;
  const frames = doc.frames && nextSections && nextSections !== sections ? { ...doc.frames, sections: nextSections } : doc.frames;
  const exprPatch = rewriteExpressionsAcrossDoc(doc, from, to, 'rename');
  const designFormsPatch = rewriteDesignFormsParameter(doc.designForms, from, to);
  let designTable = doc.designTable;
  if (doc.designTable?.rows?.length) {
    let dtChanged = false;
    const rows = doc.designTable.rows.map(row => {
      if (!row.parameters || !Object.hasOwn(row.parameters, from)) return row;
      dtChanged = true;
      const nextParams = Object.fromEntries(
        Object.entries(row.parameters).map(([k, v]) => [k === from ? to : k, v]),
      );
      return { ...row, parameters: nextParams };
    });
    if (dtChanged) designTable = { ...doc.designTable, rows };
  }
  const nextDoc: StudioDoc = {
    ...doc,
    parameters,
    nodes,
    ...(configurations ? { configurations } : {}),
    ...(designTable !== doc.designTable && designTable ? { designTable } : {}),
    ...(designFormsPatch.changed && designFormsPatch.forms ? { designForms: designFormsPatch.forms } : {}),
    ...(frames !== undefined && frames !== doc.frames ? { frames } : {}),
    ...exprPatch,
  };
  if (Object.hasOwn(exprPatch, 'parameterExpressions') && !exprPatch.parameterExpressions) {
    delete nextDoc.parameterExpressions;
  }
  return nextDoc;
}

/** Add or replace one named 3D driven dimension measurement (face distance or edge length). */
export function setDrivenDimension(doc: StudioDoc, name: string, spec: DrivenDimensionSpec): StudioDoc {
  checkName(name);
  if (Object.hasOwn(doc.parameters, name)) throw refusal('PARAMETER_EXISTS', `there is a parameter ${name} already`);
  const existing = collectDrivenEntries(doc).filter(e => e.name === name);
  if (existing.some(e => e.kind === 'sketch-reference')) {
    throw refusal('PARAMETER_EXISTS', `there is a sketch reference dimension named ${name} already`);
  }
  return { ...doc, drivenDimensions: { ...(doc.drivenDimensions ?? {}), [name]: spec } };
}

/** Remove a named driven dimension, substituting `resolvedValue` into downstream references when given. */
export function removeDrivenDimension(doc: StudioDoc, name: string, resolvedValue?: number): StudioDoc {
  const hasModel = Boolean(doc.drivenDimensions && Object.hasOwn(doc.drivenDimensions, name));
  let hasSketchRef = false;
  let nodes = doc.nodes.map(node => {
    if (node.kind !== 'sketch') return node;
    const topMatch = node.references?.some(r => r.name === name);
    const outMatch = node.outline?.references?.some(r => r.name === name);
    if (!topMatch && !outMatch) return node;
    hasSketchRef = true;
    const strip = (refs: NonNullable<typeof node.references>) => refs.map(r => {
      if (r.name !== name) return r;
      const copy = { ...r };
      delete copy.name;
      return copy;
    });
    return {
      ...node,
      ...(topMatch && node.references ? { references: strip(node.references) } : {}),
      ...(outMatch && node.outline?.references ? { outline: { ...node.outline, references: strip(node.outline.references) } } : {}),
    } as ModelNode;
  });
  if (!hasModel && !hasSketchRef) throw refusal('PARAMETER_UNKNOWN', `no driven dimension ${name}`);
  if (resolvedValue !== undefined && Number.isFinite(resolvedValue)) {
    nodes = referencesRenamed(nodes, name, resolvedValue);
  }
  const next: StudioDoc = { ...doc, nodes };
  if (hasModel) {
    const rest = { ...doc.drivenDimensions! };
    delete rest[name];
    if (Object.keys(rest).length) next.drivenDimensions = rest;
    else delete next.drivenDimensions;
  }
  return next;
}

/** Rename a driven dimension (model-level or sketch reference) and update downstream expressions cleanly. */
export function renameDrivenDimension(doc: StudioDoc, from: string, to: string): StudioDoc {
  checkName(to);
  if (to === from) return doc;
  if (Object.hasOwn(doc.parameters, to)) throw refusal('PARAMETER_EXISTS', `there is a parameter ${to} already`);
  const allNames = new Set(collectDrivenEntries(doc).map(e => e.name));
  if (!allNames.has(from)) throw refusal('PARAMETER_UNKNOWN', `no driven dimension ${from}`);
  if (allNames.has(to)) throw refusal('PARAMETER_EXISTS', `there is a driven dimension ${to} already`);
  let drivenDimensions = doc.drivenDimensions;
  if (drivenDimensions && Object.hasOwn(drivenDimensions, from)) {
    drivenDimensions = Object.fromEntries(Object.entries(drivenDimensions).map(([k, v]) => [k === from ? to : k, v]));
  }
  const updatedNodes = doc.nodes.map(node => {
    if (node.kind !== 'sketch') return node;
    const topMatch = node.references?.some(r => r.name === from);
    const outMatch = node.outline?.references?.some(r => r.name === from);
    if (!topMatch && !outMatch) return node;
    const re = (refs: NonNullable<typeof node.references>) => refs.map(r => r.name === from ? { ...r, name: to } : r);
    return {
      ...node,
      ...(topMatch && node.references ? { references: re(node.references) } : {}),
      ...(outMatch && node.outline?.references ? { outline: { ...node.outline, references: re(node.outline.references) } } : {}),
    } as ModelNode;
  });
  return {
    ...doc,
    ...(drivenDimensions ? { drivenDimensions } : {}),
    nodes: referencesRenamed(updatedNodes, from, to),
  };
}

/** A parameter removed: each feature using it keeps its value in place (the configurations as they are, as the panel's). */
export function removeParameter(doc: StudioDoc, name: string): StudioDoc {
  checkKnown(doc, [name]);
  const { [name]: value, ...parameters } = doc.parameters;
  const exprPatch = rewriteExpressionsAcrossDoc(doc, name, value, 'drop');
  const nextDoc: StudioDoc = {
    ...doc,
    parameters,
    nodes: referencesRenamed(doc.nodes.map(n => n.kind === 'driven-sketch' && n.bindings.some(b => b.value.parameter === name) ? unbindSketchLengthNode(n, doc.parameters) : n), name, value),
    ...exprPatch,
  };
  if (Object.hasOwn(exprPatch, 'parameterExpressions') && !exprPatch.parameterExpressions) {
    delete nextDoc.parameterExpressions;
  }
  return nextDoc;
}

/** Where a parameter goes: a feature (its index, or its stable id) and its value's key, as edit_feature names them. */
export interface Binding { feature: number | string; value: string; parameter: string; scale?: number }
/**
 * A feature's value bound to a parameter (the feature editor's ƒ): the value becomes the parameter's, held by
 * reference (or a linear affine expression when the stored leaf is scaled/offset, such as diameter → radius or
 * rectangle width at non-zero origin) at the one place the value is written. A value written to more than one place
 * can't take one (PARAMETER_UNBINDABLE). A supported mixed-outline LINE length uses an explicit driven-sketch recipe
 * and solves its numeric seed at document evaluation.
 */
export function bindParameter(doc: StudioDoc, b: Binding): StudioDoc {
  checkKnown(doc, [b.parameter]);
  const i = typeof b.feature === 'number' ? b.feature : nodeIndexOf(doc.nodes, b.feature);
  if (!Number.isInteger(i) || i < 0 || i >= doc.nodes.length) throw refusal('NO_FEATURE', `no feature ${JSON.stringify(b.feature)} (features 0–${doc.nodes.length - 1})`);
  const fields = editFields(doc.nodes, i, doc.parameters), f = fields.find(x => x.key === b.value);
  if (!f || f.kind !== 'number' || !('bind' in f)) throw refusal('PARAMETER_UNBINDABLE', `feature ${i}'s ${b.value} can't take a parameter (its values that can are ${fields.filter(x => x.kind === 'number' && 'bind' in x).map(x => x.key).join(', ') || 'none'})`);
  const nodes = (f as BindableField).bind(doc.nodes, b.parameter, b.scale);
  if (!nodes) throw refusal('PARAMETER_UNBINDABLE', `feature ${i}'s ${b.value} doesn't land as it is in one place, so it can't take ${b.parameter}`);
  return { ...doc, nodes };
}

/** How many features use a parameter (a walk of each node: no JSON of a mesh's or a file's data). */
export const parameterUses = (nodes: readonly ModelNode[], name: string) => nodes.filter(n => uses(n, name)).length;

/** Maximum `{ expr }` length accepted by `doc/dim.ts` and the kernel expression parser. */
const MAX_DIM_EXPR_LENGTH = 256;

class DimExprValidationError extends Error {
  constructor(readonly expr: string, readonly from: string, readonly to: string | number) {
    super('Invalid substituted dimension expression');
  }
}

function isInvalidSubstitutedExpr(v: unknown, next: unknown): next is { expr: string } {
  return next !== v && isDimExpr(next) && (next.expr.length > MAX_DIM_EXPR_LENGTH || !isValidDimExpr(next.expr));
}

function exprValidationRefusal(expr: string, from: string, to: string | number, where?: string) {
  const action = typeof to === 'string'
    ? `renaming ${from} to ${to}`
    : `substituting ${from} = ${to}`;
  const at = where ? ` in ${where}` : '';
  if (expr.length > MAX_DIM_EXPR_LENGTH) {
    const fix = typeof to === 'string'
      ? 'use a shorter parameter name or simplify the expression'
      : 'simplify the expression first';
    return refusal(
      'VALUE',
      `${action} would expand expression${at} to ${expr.length} characters, exceeding the ${MAX_DIM_EXPR_LENGTH}-character limit; ${fix}`,
    );
  }
  return refusal(
    'VALUE',
    `${action} would produce an invalid expression${at} (exceeding parser syntax, token, or nesting limits)`,
  );
}

function isEquationCurveFormulaOwner(v: unknown): v is { mode: 'parametric' | 'explicit'; xExpr?: string; yExpr: string } {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const isNode = r.kind === 'sketch' && r.profile === 'equation-curve';
  const isShape = r.kind === 'equation-curve';
  return (isNode || isShape) && (r.mode === 'parametric' || r.mode === 'explicit') && typeof r.yExpr === 'string';
}

function firstFailingDimFieldPath(v: unknown, from: string, to: string | number, prefix = ''): string | undefined {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return undefined;
  if (isDimObject(v)) {
    const next = renameDimParameter(v, from, to);
    return isInvalidSubstitutedExpr(v, next) ? (prefix || 'value') : undefined;
  }
  if (isEquationCurveFormulaOwner(v)) {
    if (v.mode === 'parametric' && typeof v.xExpr === 'string') {
      const nextX = renameEquationCurveFormula(v.xExpr, 'parametric', from, to);
      if (nextX !== v.xExpr && (nextX.length > MAX_DIM_EXPR_LENGTH || !isValidDimExpr(nextX))) {
        return prefix ? `${prefix}.xExpr` : 'xExpr';
      }
    }
    const nextY = renameEquationCurveFormula(v.yExpr, v.mode, from, to);
    if (nextY !== v.yExpr && (nextY.length > MAX_DIM_EXPR_LENGTH || !isValidDimExpr(nextY))) {
      return prefix ? `${prefix}.yExpr` : 'yExpr';
    }
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const child = v[i];
      if (!child || typeof child !== 'object') continue;
      const hit = firstFailingDimFieldPath(child, from, to, prefix ? `${prefix}[${i}]` : `[${i}]`);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if ((v as { kind?: unknown }).kind === 'mesh' || (v as { kind?: unknown }).kind === 'point-cloud') return undefined;
  for (const [k, child] of Object.entries(v)) {
    if (k === 'id' || k === 'kind' || k === 'sigs' || k === 'rematched') continue;
    if (!child || typeof child !== 'object') continue;
    const hit = firstFailingDimFieldPath(child, from, to, prefix ? `${prefix}.${k}` : k);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function renamedChecked<T>(v: T, from: string, to: string | number, where?: string): T {
  try {
    return renamed(v, from, to) as T;
  } catch (err) {
    if (err instanceof DimExprValidationError) {
      throw exprValidationRefusal(err.expr, err.from, err.to, where);
    }
    throw err;
  }
}

/**
 * The nodes with every reference to `from` made `to` (a name, or a number: the reference dropped). Copied only
 * along the way to a reference (PERF3 B13): a node without one is the same object, so undo, the worker's wire and
 * the evaluation memo still see it unchanged — and a mesh's or a STEP file's data is not written out and read back.
 */
export function referencesRenamed(nodes: readonly ModelNode[], from: string, to: string | number): ModelNode[] {
  return nodes.map((n, i) => {
    try {
      return renamed(n, from, to) as ModelNode;
    } catch (err) {
      if (err instanceof DimExprValidationError) {
        const field = firstFailingDimFieldPath(n, from, to);
        const owner = `${featureId(nodes, i)} (${n.kind})`;
        throw exprValidationRefusal(err.expr, err.from, err.to, field ? `${owner}.${field}` : owner);
      }
      throw err;
    }
  });
}
function renamed(v: unknown, from: string, to: string | number): unknown {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
  if (isDimObject(v)) {
    const next = renameDimParameter(v, from, to);
    if (isInvalidSubstitutedExpr(v, next)) throw new DimExprValidationError(next.expr, from, to);
    return next;
  }
  if (Array.isArray(v)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < v.length; i++) { const x = v[i]; if (!x || typeof x !== 'object') continue; const y = renamed(x, from, to); if (y !== x) (out ??= v.slice())[i] = y; }
    return out ?? v;
  }
  if ((v as { kind?: unknown }).kind === 'mesh' || (v as { kind?: unknown }).kind === 'point-cloud') return v;
  let out: Record<string, unknown> | null = null;
  for (const [k, x] of Object.entries(v)) {
    if (!x || typeof x !== 'object') continue;
    if (k === 'expressions' && !Array.isArray(x)) {
      const exprs = x as Record<string, unknown>;
      let nextExprs: Record<string, string> | null = null;
      let removedAll = false;
      for (const [ek, ev] of Object.entries(exprs)) {
        if (typeof ev !== 'string') continue;
        const nextDim = renameDimParameter({ expr: ev }, from, to);
        if (typeof nextDim === 'number') {
          if (!nextExprs) {
            nextExprs = {};
            for (const [pk, pv] of Object.entries(exprs)) {
              if (pk !== ek && typeof pv === 'string') nextExprs[pk] = pv;
            }
          } else {
            delete nextExprs[ek];
          }
          removedAll = true;
          continue;
        }
        if (!isDimExpr(nextDim)) continue;
        const rewritten = nextDim.expr;
        if (rewritten !== ev) {
          if (rewritten.length > MAX_DIM_EXPR_LENGTH || !isValidDimExpr(rewritten)) {
            throw new DimExprValidationError(rewritten, from, to);
          }
          if (!nextExprs) {
            nextExprs = {};
            for (const [pk, pv] of Object.entries(exprs)) {
              if (typeof pv === 'string') nextExprs[pk] = pv;
            }
          }
          nextExprs[ek] = rewritten;
        }
      }
      if (nextExprs || removedAll) {
        const copy = (out ??= { ...(v as Record<string, unknown>) });
        if (nextExprs && Object.keys(nextExprs).length) copy[k] = nextExprs;
        else delete copy[k];
      }
      continue;
    }
    const y = renamed(x, from, to);
    if (y !== x) (out ??= { ...(v as Record<string, unknown>) })[k] = y;
  }
  if (isEquationCurveFormulaOwner(v)) {
    if (v.mode === 'parametric' && typeof v.xExpr === 'string') {
      const nextX = renameEquationCurveFormula(v.xExpr, 'parametric', from, to);
      if (nextX !== v.xExpr) {
        if (nextX.length > MAX_DIM_EXPR_LENGTH || !isValidDimExpr(nextX)) throw new DimExprValidationError(nextX, from, to);
        (out ??= { ...(v as Record<string, unknown>) }).xExpr = nextX;
      }
    }
    const nextY = renameEquationCurveFormula(v.yExpr, v.mode, from, to);
    if (nextY !== v.yExpr) {
      if (nextY.length > MAX_DIM_EXPR_LENGTH || !isValidDimExpr(nextY)) throw new DimExprValidationError(nextY, from, to);
      (out ??= { ...(v as Record<string, unknown>) }).yExpr = nextY;
    }
  }
  return out ?? v;
}
function uses(v: unknown, name: string): boolean {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return false;
  if (isDimObject(v)) return dimUsesParameter(v, name);
  if (isEquationCurveFormulaOwner(v) && equationCurveParameters({ mode: v.mode, xExpr: v.xExpr, yExpr: v.yExpr }).includes(name)) return true;
  if (Array.isArray(v)) { for (const x of v) if (x && typeof x === 'object' && uses(x, name)) return true; return false; }
  if ((v as { kind?: unknown }).kind === 'mesh' || (v as { kind?: unknown }).kind === 'point-cloud') return false;
  for (const [k, x] of Object.entries(v)) {
    if (!x || typeof x !== 'object') continue;
    if (k === 'expressions' && !Array.isArray(x)) {
      for (const expr of Object.values(x as Record<string, unknown>)) {
        if (typeof expr === 'string' && dimUsesParameter({ expr }, name)) return true;
      }
      continue;
    }
    if (uses(x, name)) return true;
  }
  return false;
}

/** Bind one existing driving LINE dimension, identified by its stable outer side ID. */
export function bindSketchLength(doc: StudioDoc, feature: number | string, entity: string, parameter: string): StudioDoc {
  checkKnown(doc, [parameter]);
  const i = typeof feature === 'number' ? feature : nodeIndexOf(doc.nodes, feature);
  if (!Number.isInteger(i) || i < 0 || i >= doc.nodes.length) throw refusal('NO_FEATURE', `no feature ${JSON.stringify(feature)}`);
  const node = bindSketchLengthNode(doc.nodes[i], entity, parameter, doc.parameters);
  return { ...doc, nodes: doc.nodes.map((n, k) => k === i ? node : n) };
}
/** Keep the current solved numeric profile and remove its named driving recipe. */
export function unbindSketchLength(doc: StudioDoc, feature: number | string): StudioDoc {
  const i = typeof feature === 'number' ? feature : nodeIndexOf(doc.nodes, feature);
  if (!Number.isInteger(i) || i < 0 || i >= doc.nodes.length) throw refusal('NO_FEATURE', `no feature ${JSON.stringify(feature)}`);
  const node = doc.nodes[i];
  if (node.kind !== 'driven-sketch') throw refusal('PARAMETER_UNBINDABLE', 'This feature has no named sketch length binding.');
  return { ...doc, nodes: doc.nodes.map((n, k) => k === i ? unbindSketchLengthNode(node, doc.parameters) : n) };
}
