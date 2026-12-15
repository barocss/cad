// Declarative JSON Design Forms runtime engine (#3889):
// - Schema inspection & conditional `visibleWhen` evaluation
// - Strict `min`/`max`/`step`/`enum`/`boolean`/`text`/`selection` (TopoKey) validation
// - Plugin / custom feature re-edit prefill (preserving untouched parameters & TopoKey selections)
// - Atomic batch apply & single-Undo CommandStack transaction support
import {
  type DesignFormDefinition,
  type DesignFormField,
  type DesignFormFieldValue,
  type DesignFormLayoutSection,
  type DesignFormSelectionField,
} from '../doc/designFormTypes';
import { isSafeDesignFormPattern, MAX_DESIGN_FORM_TEXT_LENGTH } from '../doc/designFormPatternSafety';
import { featureId, nodeIndexOf } from '../doc/ids';
import { isDimExpr, isDimObject, resolveDim, type ModelNode, type StudioDoc } from '../doc/types';
import {
  beginTransaction,
  commitTransaction,
  currentDoc,
  pushSnapshot,
  rollbackTransaction,
  type CommandStackState,
} from '../history/commandStack';
import { isFiniteNum, isObj as record } from '../util/guards';
import { applyConfigurationToDoc, migrateLegacyConfigurations } from './configurations';
import {
  checkDesignForms,
  checkDocumentDesignForms,
  evaluateVisibleWhen,
  FORBIDDEN_PLUGIN_NODE_ARGS,
  isValidVisibleWhenExpr,
  rewriteDesignFormsParameter,
} from './designFormsValidate';
import { evaluateDoc, partBreps, type BodyResult } from './evaluate';
import { evaluateInlineExpression, type DimensionUnitKind } from './inlineParameter';
import { addParameters, withParameters } from './parameters';
import { refused } from './refusal';

export {
  checkDesignForms,
  checkDocumentDesignForms,
  evaluateVisibleWhen,
  isValidVisibleWhenExpr,
  rewriteDesignFormsParameter,
};

export type DesignFormValidationCode =
  | 'DESIGN_FORM_NOT_FOUND'
  | 'DESIGN_FORM_UNKNOWN_FIELD'
  | 'DESIGN_FORM_READONLY_FIELD'
  | 'DESIGN_FORM_REQUIRED'
  | 'DESIGN_FORM_TYPE'
  | 'DESIGN_FORM_RANGE'
  | 'DESIGN_FORM_STEP'
  | 'DESIGN_FORM_ENUM'
  | 'DESIGN_FORM_TEXT'
  | 'DESIGN_FORM_SELECTION'
  | 'DESIGN_FORM_CONFIGURATION'
  | 'DESIGN_FORM_FEATURE_NOT_FOUND'
  | 'DESIGN_FORM_EVALUATION';

export interface DesignFormValidationIssue {
  readonly code: DesignFormValidationCode;
  readonly fieldId?: string;
  readonly message: string;
}

export interface DesignFormVisibilityMap {
  readonly fields: Readonly<Record<string, boolean>>;
  readonly sections: Readonly<Record<string, boolean>>;
}

export interface DesignFormPrefillState {
  readonly formId: string;
  readonly title: string;
  readonly featureIndex?: number;
  readonly featureId?: string;
  readonly values: Readonly<Record<string, DesignFormFieldValue>>;
  readonly expressions: Readonly<Record<string, string>>;
  readonly visibility: DesignFormVisibilityMap;
  readonly missingTargets: readonly string[];
}

export interface DesignFormInspectionEntry {
  readonly form: DesignFormDefinition;
  readonly prefill: DesignFormPrefillState;
}

export interface ValidateDesignFormOptions {
  /** Require all visible `required: true` fields to be populated (default: `true`). */
  readonly requireAllVisible?: boolean;
  /** Validate `selection` TopoKeys against evaluated document topology (default: `true`). */
  readonly validateTopology?: boolean;
  /** Optional pre-evaluated bodies to avoid redundant evaluation during topology checks. */
  readonly evaluatedBodies?: readonly BodyResult[];
  /** Target feature index or id for plugin-feature forms. */
  readonly feature?: number | string;
  /** Optional set of explicitly edited field IDs so hidden untouched prefill fields do not block submission. */
  readonly editedFieldIds?: ReadonlySet<string>;
}

export type DesignFormValidationResult =
  | {
      readonly ok: true;
      readonly normalizedValues: Readonly<Record<string, DesignFormFieldValue>>;
      readonly visibility: DesignFormVisibilityMap;
    }
  | {
      readonly ok: false;
      readonly issues: readonly DesignFormValidationIssue[];
      readonly visibility: DesignFormVisibilityMap;
    };

export interface ApplyDesignFormOptions extends ValidateDesignFormOptions {
  /** Whether to evaluate the updated document and fail atomically if B-Rep evaluation fails (default: `true`). */
  readonly evaluate?: boolean;
  /** Optional custom handler invoked when a form targets a plugin command (`binding.kind === 'pluginCommand'`). */
  readonly onPluginCommand?: (ctx: {
    readonly doc: StudioDoc;
    readonly form: DesignFormDefinition;
    readonly featureIndex?: number;
    readonly featureId?: string;
    readonly commandId?: string;
    readonly pluginId?: string;
    readonly args: Readonly<Record<string, DesignFormFieldValue>>;
  }) => StudioDoc;
}

export type ApplyDesignFormResult =
  | {
      readonly ok: true;
      readonly doc: StudioDoc;
      readonly formId: string;
      readonly appliedFields: readonly string[];
      readonly changedParameters: Readonly<Record<string, number>>;
      readonly activeConfigurationId?: string;
      readonly updatedFeatureIndex?: number;
      readonly updatedFeatureId?: string;
      readonly values: Readonly<Record<string, DesignFormFieldValue>>;
      readonly visibility: DesignFormVisibilityMap;
      readonly bodyCount?: number;
      readonly label: string;
    }
  | {
      readonly ok: false;
      readonly doc: StudioDoc;
      readonly formId: string;
      readonly code: DesignFormValidationCode;
      readonly message: string;
      readonly issues: readonly DesignFormValidationIssue[];
    };

function cloneForm(form: DesignFormDefinition): DesignFormDefinition {
  return structuredClone(form);
}

/** Return an immutable copy of `doc` with validated declarative `designForms` (omitting when empty). */
export function withDesignForms(doc: StudioDoc, forms: readonly DesignFormDefinition[]): StudioDoc {
  const [problemFound] = checkDesignForms(forms);
  if (problemFound) throw refused(problemFound);
  const next: StudioDoc = { ...doc };
  if (forms.length === 0) delete next.designForms;
  else next.designForms = forms.map(cloneForm);
  return next;
}

/** Retrieve a single design form definition by `formId`, or `undefined`. */
export function getDesignForm(doc: StudioDoc, formId: string): DesignFormDefinition | undefined {
  return doc.designForms?.find(f => f.id === formId);
}

function resolveTargetFeatureIndex(
  doc: StudioDoc,
  form: DesignFormDefinition,
  override?: number | string,
): number | undefined {
  if (override !== undefined) {
    const idx = typeof override === 'number' ? override : nodeIndexOf(doc.nodes, override);
    return Number.isInteger(idx) && idx >= 0 && idx < doc.nodes.length ? idx : -1;
  }
  const targetId = form.target?.featureId;
  if (targetId) {
    const idx = nodeIndexOf(doc.nodes, targetId);
    return Number.isInteger(idx) && idx >= 0 && idx < doc.nodes.length ? idx : -1;
  }
  const firstBoundFeatureId = form.fields.find(
    f => f.binding.kind === 'pluginCommand' && f.binding.featureId,
  );
  if (firstBoundFeatureId && firstBoundFeatureId.binding.kind === 'pluginCommand' && firstBoundFeatureId.binding.featureId) {
    const idx = nodeIndexOf(doc.nodes, firstBoundFeatureId.binding.featureId);
    return Number.isInteger(idx) && idx >= 0 && idx < doc.nodes.length ? idx : -1;
  }
  if (form.target?.kind === 'plugin-feature' && form.target.featureKind) {
    const idx = doc.nodes.findIndex(n => n.kind === form.target!.featureKind);
    return idx >= 0 ? idx : -1;
  }
  return undefined;
}

function readPluginNodeArg(
  node: ModelNode | undefined,
  arg: string,
  parameters: Readonly<Record<string, number>>,
): { value: DesignFormFieldValue | undefined; expr?: string } {
  if (!node || !record(node)) return { value: undefined };
  const rec = node as unknown as Record<string, unknown>;
  let raw: unknown;
  if (Object.hasOwn(rec, arg)) {
    raw = rec[arg];
  } else if (record(rec.params) && Object.hasOwn(rec.params, arg)) {
    raw = rec.params[arg];
  } else if (record(rec.selections) && Object.hasOwn(rec.selections, arg)) {
    raw = rec.selections[arg];
  } else {
    return { value: undefined };
  }

  if (isDimObject(raw)) {
    const resolved = resolveDim(raw, parameters);
    const expr = isDimExpr(raw) ? raw.expr : raw.parameter;
    return {
      value: resolved !== null ? resolved : undefined,
      ...(expr ? { expr } : {}),
    };
  }
  if (typeof raw === 'number' || typeof raw === 'string' || typeof raw === 'boolean') {
    return { value: raw };
  }
  if (Array.isArray(raw) && raw.every(v => typeof v === 'string')) {
    return { value: [...raw] };
  }
  return { value: undefined };
}

function writePluginNodeArgs(
  node: ModelNode,
  updates: Readonly<Record<string, DesignFormFieldValue>>,
): ModelNode {
  const rec = node as unknown as Record<string, unknown>;
  const next: Record<string, unknown> = { ...rec };
  let nextParams: Record<string, unknown> | null = null;
  let nextSelections: Record<string, unknown> | null = null;

  for (const [arg, val] of Object.entries(updates)) {
    if (FORBIDDEN_PLUGIN_NODE_ARGS.has(arg)) continue;
    const clonedVal = Array.isArray(val) ? [...val] : val;
    if (record(rec.selections) && Object.hasOwn(rec.selections, arg)) {
      nextSelections ??= { ...rec.selections };
      nextSelections[arg] = clonedVal;
    } else if (record(rec.params) && Object.hasOwn(rec.params, arg)) {
      nextParams ??= { ...rec.params };
      nextParams[arg] = clonedVal;
    } else {
      next[arg] = clonedVal;
    }
  }
  if (nextParams) next.params = nextParams;
  if (nextSelections) next.selections = nextSelections;
  return next as unknown as ModelNode;
}

function buildVisibilityScope(
  form: DesignFormDefinition,
  values: Readonly<Record<string, unknown>>,
  parameters: Readonly<Record<string, number>>,
): Record<string, unknown> {
  const scope = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(parameters)) {
    scope[k] = v;
  }
  for (const field of form.fields) {
    if (Object.hasOwn(values, field.id)) {
      scope[field.id] = values[field.id];
    } else if (field.defaultValue !== undefined) {
      scope[field.id] = field.defaultValue;
    }
    if (field.binding.kind === 'parameter' && Object.hasOwn(values, field.id)) {
      scope[field.binding.parameter] = values[field.id];
    }
  }
  return scope;
}

/** Evaluate `visibleWhen` expressions for all fields and layout sections in a design form. */
export function evaluateDesignFormVisibility(
  form: DesignFormDefinition,
  values: Readonly<Record<string, unknown>>,
  docParameters: Readonly<Record<string, number>> = {},
): DesignFormVisibilityMap {
  const scope = buildVisibilityScope(form, values, docParameters);
  const sections: Record<string, boolean> = {};
  const fieldSectionMap = new Map<string, DesignFormLayoutSection>();

  for (const sec of form.layout ?? []) {
    const visible = evaluateVisibleWhen(sec.visibleWhen, scope);
    sections[sec.id] = visible;
    for (const fid of sec.fields) {
      fieldSectionMap.set(fid, sec);
    }
  }

  const fields: Record<string, boolean> = {};
  for (const field of form.fields) {
    const parentSec = fieldSectionMap.get(field.id)
      ?? (field.section ? form.layout?.find(s => s.id === field.section) : undefined)
      ?? (field.group ? form.layout?.find(s => s.id === field.group) : undefined);
    const parentVisible = parentSec ? (sections[parentSec.id] ?? true) : true;
    fields[field.id] = parentVisible && evaluateVisibleWhen(field.visibleWhen, scope);
  }

  return { fields, sections };
}

/**
 * Prefill a design form with current document parameter values, active configuration, and stored
 * plugin/custom feature parameters & `TopoKey` selections (#3889).
 */
export function prefillDesignForm(
  doc: StudioDoc,
  formOrId: string | DesignFormDefinition,
  options?: { readonly feature?: number | string },
): DesignFormPrefillState | null {
  const form = typeof formOrId === 'string' ? getDesignForm(doc, formOrId) : formOrId;
  if (!form) return null;

  const targetIdx = resolveTargetFeatureIndex(doc, form, options?.feature);
  const validIdx = targetIdx !== undefined && targetIdx >= 0 ? targetIdx : undefined;
  const targetNode = validIdx !== undefined ? doc.nodes[validIdx] : undefined;
  const values: Record<string, DesignFormFieldValue> = {};
  const expressions: Record<string, string> = {};
  const missingTargets: string[] = [];

  if (targetIdx === -1) {
    missingTargets.push(String(options?.feature ?? form.target?.featureId ?? form.target?.featureKind ?? 'feature'));
  }

  const configTable = doc.designTable ?? (doc.configurations && Object.keys(doc.configurations).length ? migrateLegacyConfigurations(doc) : null);

  for (const field of form.fields) {
    if (field.binding.kind === 'parameter') {
      const pName = field.binding.parameter;
      if (Object.hasOwn(doc.parameters, pName)) {
        values[field.id] = doc.parameters[pName];
        if (doc.parameterExpressions && Object.hasOwn(doc.parameterExpressions, pName)) {
          expressions[field.id] = doc.parameterExpressions[pName];
        }
      } else if (field.defaultValue !== undefined) {
        values[field.id] = field.defaultValue;
      } else {
        missingTargets.push(`parameter:${pName}`);
      }
      continue;
    }

    if (field.binding.kind === 'configuration') {
      const activeId = configTable?.activeConfigurationId ?? configTable?.defaultConfigurationId ?? configTable?.rows[0]?.id;
      if (activeId !== undefined) {
        values[field.id] = activeId;
      } else if (field.defaultValue !== undefined) {
        values[field.id] = field.defaultValue;
      }
      continue;
    }

    // binding.kind === 'pluginCommand'
    const fieldFeatureIdx = field.binding.featureId
      ? nodeIndexOf(doc.nodes, field.binding.featureId)
      : validIdx;
    const node = fieldFeatureIdx !== undefined && fieldFeatureIdx >= 0 ? doc.nodes[fieldFeatureIdx] : targetNode;
    const read = readPluginNodeArg(node, field.binding.arg, doc.parameters);
    if (read.value !== undefined) {
      values[field.id] = read.value;
      if (read.expr) expressions[field.id] = read.expr;
    } else if (field.defaultValue !== undefined) {
      values[field.id] = Array.isArray(field.defaultValue) ? [...field.defaultValue] : field.defaultValue;
    }
  }

  const visibility = evaluateDesignFormVisibility(form, values, doc.parameters);
  return {
    formId: form.id,
    title: form.title,
    ...(validIdx !== undefined ? { featureIndex: validIdx, featureId: featureId(doc.nodes, validIdx) } : {}),
    values,
    expressions,
    visibility,
    missingTargets,
  };
}

/** Inspect all embedded `designForms` in `doc` along with their prefilled current state and visibility. */
export function listDesignForms(
  doc: StudioDoc,
  options?: { readonly formId?: string; readonly feature?: number | string },
): readonly DesignFormInspectionEntry[] {
  const forms = doc.designForms ?? [];
  const filtered = options?.formId ? forms.filter(f => f.id === options.formId) : forms;
  const out: DesignFormInspectionEntry[] = [];
  for (const form of filtered) {
    const prefill = prefillDesignForm(doc, form, { feature: options?.feature });
    if (prefill) out.push({ form, prefill });
  }
  return out;
}

interface TopologyKeyIndex {
  readonly bodies: ReadonlySet<string>;
  readonly faces: ReadonlySet<string>;
  readonly edges: ReadonlySet<string>;
  readonly vertices: ReadonlySet<string>;
  readonly sketches: ReadonlySet<string>;
}

function buildTopologyKeyIndex(doc: StudioDoc, preEvaluated?: readonly BodyResult[]): TopologyKeyIndex {
  const bodies = new Set<string>(Object.keys(doc.outputs ?? {}));
  const faces = new Set<string>();
  const edges = new Set<string>();
  const vertices = new Set<string>();
  const sketches = new Set<string>();

  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i];
    if (n.kind === 'sketch' || n.kind === 'driven-sketch') {
      sketches.add(featureId(doc.nodes, i));
      if (n.id) sketches.add(n.id);
      sketches.add(String(i));
    }
  }

  let evalBodies = preEvaluated;
  if (!evalBodies && doc.nodes.length > 0) {
    const ev = evaluateDoc(doc, 0, 8, false);
    if (ev.ok) evalBodies = ev.bodies;
  }
  for (const body of evalBodies ?? []) {
    bodies.add(body.key);
    for (const f of body.mesh.faces) {
      if (typeof f.name === 'string' && f.name) {
        faces.add(f.name);
        faces.add(`${body.key}:${f.name}`);
      }
    }
    for (const e of body.mesh.edges) {
      const edgeNames: string[] = [];
      if (Array.isArray(e.names)) {
        for (const n of e.names) if (typeof n === 'string' && n) edgeNames.push(n);
      }
      if (Array.isArray(e.faces) && e.faces.length === 2 && e.faces[0] && e.faces[1]) {
        edgeNames.push(`${e.faces[0]}|${e.faces[1]}`, `${e.faces[1]}|${e.faces[0]}`);
      }
      for (const name of edgeNames) {
        edges.add(name);
        edges.add(`${body.key}:${name}`);
        const parts = name.split('|');
        if (parts.length === 2) {
          const rev = `${parts[1]}|${parts[0]}`;
          edges.add(rev);
          edges.add(`${body.key}:${rev}`);
        }
      }
    }
  }

  // Collect exact B-Rep vertex IDs & canonical incident-face vertex keys when solids exist.
  if (doc.nodes.length > 0) {
    try {
      for (const { key: bodyKey, brep } of partBreps(doc)) {
        bodies.add(bodyKey);
        const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
        const faceNameById = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
        const edgeFaceNames = new Map<string, Set<string>>();
        for (const co of brep.coedges) {
          const fid = loopFace.get(co.loop);
          if (!fid) continue;
          const fname = faceNameById.get(fid);
          if (!fname) continue;
          let set = edgeFaceNames.get(co.edge);
          if (!set) { set = new Set(); edgeFaceNames.set(co.edge, set); }
          set.add(fname);
        }
        const vertFaceNames = new Map<string, Set<string>>();
        for (const edge of brep.edges) {
          const fnames = edgeFaceNames.get(edge.id);
          if (!fnames) continue;
          for (const vid of edge.vertices) {
            let set = vertFaceNames.get(vid);
            if (!set) { set = new Set(); vertFaceNames.set(vid, set); }
            for (const fn of fnames) set.add(fn);
          }
        }
        for (const v of brep.vertices) {
          if (typeof v.id === 'string' && v.id) {
            vertices.add(v.id);
            vertices.add(`${bodyKey}:${v.id}`);
          }
          const fset = vertFaceNames.get(v.id);
          if (fset && fset.size >= 2) {
            const canonical = [...fset].sort().join('|');
            vertices.add(canonical);
            vertices.add(`${bodyKey}:${canonical}`);
          }
        }
      }
    } catch {
      // If part evaluation fails, keep any keys gathered from mesh / sketch nodes.
    }
  }

  return { bodies, faces, edges, vertices, sketches };
}

function validateSelectionField(
  field: DesignFormSelectionField,
  raw: unknown,
  topoIndex: TopologyKeyIndex | null,
  issues: DesignFormValidationIssue[],
): string | string[] | null {
  const keys: string[] = [];
  if (field.multiple) {
    if (!Array.isArray(raw)) {
      issues.push({
        code: 'DESIGN_FORM_TYPE',
        fieldId: field.id,
        message: `Field "${field.id}" expects an array of ${field.targetKind} TopoKey strings.`,
      });
      return null;
    }
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (typeof item !== 'string' || !item.trim() || item.includes('\0')) {
        issues.push({
          code: 'DESIGN_FORM_SELECTION',
          fieldId: field.id,
          message: `Field "${field.id}[${i}]" must be a non-empty TopoKey string.`,
        });
        return null;
      }
      keys.push(item.trim());
    }
  } else {
    if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) {
      issues.push({
        code: 'DESIGN_FORM_SELECTION',
        fieldId: field.id,
        message: `Field "${field.id}" expects a non-empty ${field.targetKind} TopoKey string.`,
      });
      return null;
    }
    keys.push(raw.trim());
  }

  if (field.minCount !== undefined && keys.length < field.minCount) {
    issues.push({
      code: 'DESIGN_FORM_SELECTION',
      fieldId: field.id,
      message: `Field "${field.id}" requires at least ${field.minCount} ${field.targetKind} selection(s), got ${keys.length}.`,
    });
    return null;
  }
  if (field.maxCount !== undefined && keys.length > field.maxCount) {
    issues.push({
      code: 'DESIGN_FORM_SELECTION',
      fieldId: field.id,
      message: `Field "${field.id}" accepts at most ${field.maxCount} ${field.targetKind} selection(s), got ${keys.length}.`,
    });
    return null;
  }

  if (topoIndex) {
    const validSet = field.targetKind === 'body'
      ? topoIndex.bodies
      : field.targetKind === 'face'
        ? topoIndex.faces
        : field.targetKind === 'edge'
          ? topoIndex.edges
          : field.targetKind === 'vertex'
            ? topoIndex.vertices
            : field.targetKind === 'sketch'
              ? topoIndex.sketches
              : null;
    if (validSet) {
      for (const key of keys) {
        if (!validSet.has(key)) {
          issues.push({
            code: 'DESIGN_FORM_SELECTION',
            fieldId: field.id,
            message: `Field "${field.id}" selection "${key}" does not match any ${field.targetKind} TopoKey in the document.`,
          });
          return null;
        }
      }
    }
  }

  return field.multiple ? keys : keys[0];
}

function numericUnitKind(field: Extract<DesignFormField, { type: 'length' | 'angle' | 'number' }>): DimensionUnitKind {
  if (field.type === 'length') return 'linear';
  if (field.type === 'angle') return 'angle';
  return 'unitless';
}

/**
 * Validate candidate form values against a `DesignFormDefinition`'s `min`/`max`/`step`/`enum`/
 * `boolean`/`text`/`selection` (TopoKey) constraints and `visibleWhen` rules.
 */
export function validateDesignFormValues(
  doc: StudioDoc,
  form: DesignFormDefinition,
  values: Readonly<Record<string, unknown>>,
  options?: ValidateDesignFormOptions,
): DesignFormValidationResult {
  const issues: DesignFormValidationIssue[] = [];
  const fieldById = new Map<string, DesignFormField>();
  for (const f of form.fields) fieldById.set(f.id, f);

  for (const key of Object.keys(values)) {
    if (!fieldById.has(key)) {
      issues.push({
        code: 'DESIGN_FORM_UNKNOWN_FIELD',
        fieldId: key,
        message: `Unknown field "${key}" in design form "${form.id}". Valid fields: ${form.fields.map(f => f.id).join(', ')}.`,
      });
    }
  }

  const visibility = evaluateDesignFormVisibility(form, values, doc.parameters);
  const normalizedValues: Record<string, DesignFormFieldValue> = {};
  const needsTopology = options?.validateTopology !== false && form.fields.some(f => f.type === 'selection' && Object.hasOwn(values, f.id));
  const topoIndex = needsTopology ? buildTopologyKeyIndex(doc, options?.evaluatedBodies) : null;
  const configTable = doc.designTable ?? (doc.configurations && Object.keys(doc.configurations).length ? migrateLegacyConfigurations(doc) : null);
  const configRowIds = new Set((configTable?.rows ?? []).map(r => r.id));

  for (const field of form.fields) {
    const isVisible = visibility.fields[field.id] ?? true;
    const hasVal = Object.hasOwn(values, field.id) && values[field.id] !== undefined;

    if (!hasVal) {
      if (isVisible && field.required && options?.requireAllVisible !== false) {
        issues.push({
          code: 'DESIGN_FORM_REQUIRED',
          fieldId: field.id,
          message: `Required field "${field.id}" (${field.label}) is missing.`,
        });
      }
      continue;
    }

    // Hidden fields carried solely from prefill (not explicitly edited in patchValues) should not block submission.
    if (!isVisible && options?.editedFieldIds && !options.editedFieldIds.has(field.id)) {
      continue;
    }

    const raw = values[field.id];
    if (field.type === 'length' || field.type === 'angle' || field.type === 'number') {
      let num: number;
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) {
          issues.push({
            code: 'DESIGN_FORM_TYPE',
            fieldId: field.id,
            message: `Field "${field.id}" must be a finite number.`,
          });
          continue;
        }
        num = raw;
      } else if (typeof raw === 'string') {
        const evalRes = evaluateInlineExpression(raw, doc.parameters, {
          unitKind: numericUnitKind(field),
          allowZero: field.min === undefined || field.min <= 0,
          allowNegative: field.min === undefined || field.min < 0,
        });
        if (!evalRes.ok) {
          issues.push({
            code: 'DESIGN_FORM_TYPE',
            fieldId: field.id,
            message: `Field "${field.id}" invalid expression: ${evalRes.error}`,
          });
          continue;
        }
        num = evalRes.value;
      } else {
        issues.push({
          code: 'DESIGN_FORM_TYPE',
          fieldId: field.id,
          message: `Field "${field.id}" expects a numeric value.`,
        });
        continue;
      }

      if (field.min !== undefined && num < field.min - 1e-12) {
        issues.push({
          code: 'DESIGN_FORM_RANGE',
          fieldId: field.id,
          message: `Field "${field.id}" value ${num} is below minimum ${field.min}.`,
        });
        continue;
      }
      if (field.max !== undefined && num > field.max + 1e-12) {
        issues.push({
          code: 'DESIGN_FORM_RANGE',
          fieldId: field.id,
          message: `Field "${field.id}" value ${num} exceeds maximum ${field.max}.`,
        });
        continue;
      }
      if (field.step !== undefined && field.step > 0) {
        const anchor = field.min ?? 0;
        const steps = (num - anchor) / field.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-6) {
          issues.push({
            code: 'DESIGN_FORM_STEP',
            fieldId: field.id,
            message: `Field "${field.id}" value ${num} must align to step ${field.step} from ${anchor}.`,
          });
          continue;
        }
      }
      normalizedValues[field.id] = num;
      continue;
    }

    if (field.type === 'enum') {
      if (typeof raw !== 'string') {
        issues.push({
          code: 'DESIGN_FORM_TYPE',
          fieldId: field.id,
          message: `Field "${field.id}" expects a string enum option.`,
        });
        continue;
      }
      if (!field.options.some(o => o.value === raw)) {
        issues.push({
          code: 'DESIGN_FORM_ENUM',
          fieldId: field.id,
          message: `Field "${field.id}" value ${JSON.stringify(raw)} is not in allowed options (${field.options.map(o => o.value).join(', ')}).`,
        });
        continue;
      }
      if (field.binding.kind === 'configuration' && configRowIds.size > 0 && !configRowIds.has(raw)) {
        issues.push({
          code: 'DESIGN_FORM_CONFIGURATION',
          fieldId: field.id,
          message: `Field "${field.id}" references unknown configuration "${raw}".`,
        });
        continue;
      }
      normalizedValues[field.id] = raw;
      continue;
    }

    if (field.type === 'boolean') {
      if (typeof raw !== 'boolean') {
        issues.push({
          code: 'DESIGN_FORM_TYPE',
          fieldId: field.id,
          message: `Field "${field.id}" expects a boolean.`,
        });
        continue;
      }
      normalizedValues[field.id] = raw;
      continue;
    }

    if (field.type === 'text') {
      if (typeof raw !== 'string') {
        issues.push({
          code: 'DESIGN_FORM_TYPE',
          fieldId: field.id,
          message: `Field "${field.id}" expects a string.`,
        });
        continue;
      }
      if (field.minLength !== undefined && raw.length < field.minLength) {
        issues.push({
          code: 'DESIGN_FORM_TEXT',
          fieldId: field.id,
          message: `Field "${field.id}" must be at least ${field.minLength} characters.`,
        });
        continue;
      }
      const effectiveMaxLength = field.maxLength !== undefined
        ? Math.min(field.maxLength, MAX_DESIGN_FORM_TEXT_LENGTH)
        : MAX_DESIGN_FORM_TEXT_LENGTH;
      if (raw.length > effectiveMaxLength) {
        issues.push({
          code: 'DESIGN_FORM_TEXT',
          fieldId: field.id,
          message: `Field "${field.id}" must be at most ${effectiveMaxLength} characters.`,
        });
        continue;
      }
      if (field.pattern !== undefined) {
        if (!isSafeDesignFormPattern(field.pattern)) {
          issues.push({
            code: 'DESIGN_FORM_TEXT',
            fieldId: field.id,
            message: `Field "${field.id}" has an unsafe or invalid regex pattern ${JSON.stringify(field.pattern)}.`,
          });
          continue;
        }
        let re: RegExp;
        try {
          re = new RegExp(field.pattern);
        } catch {
          issues.push({
            code: 'DESIGN_FORM_TEXT',
            fieldId: field.id,
            message: `Field "${field.id}" has an invalid regex pattern ${JSON.stringify(field.pattern)}.`,
          });
          continue;
        }
        if (!re.test(raw)) {
          issues.push({
            code: 'DESIGN_FORM_TEXT',
            fieldId: field.id,
            message: `Field "${field.id}" value does not match pattern ${field.pattern}.`,
          });
          continue;
        }
      }
      if (field.binding.kind === 'configuration' && configRowIds.size > 0 && !configRowIds.has(raw)) {
        issues.push({
          code: 'DESIGN_FORM_CONFIGURATION',
          fieldId: field.id,
          message: `Field "${field.id}" references unknown configuration "${raw}".`,
        });
        continue;
      }
      normalizedValues[field.id] = raw;
      continue;
    }

    if (field.type === 'selection') {
      const validSel = validateSelectionField(field, raw, topoIndex, issues);
      if (validSel !== null) {
        normalizedValues[field.id] = validSel;
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues, visibility };
  }
  return { ok: true, normalizedValues, visibility };
}

/**
 * Validate and batch-apply partial or complete design form values to `doc` in a single atomic step:
 * - Merges `patchValues` onto `prefillDesignForm` (preserving untouched stored parameters & TopoKey selections)
 * - Refuses readOnly edits, unknown fields, min/max/step/enum/selection violations, or failed B-Rep rebuilds atomically
 * - Updates configuration selection, document user parameters (cascading derived formulas), and plugin/custom feature nodes
 */
export function applyDesignForm(
  doc: StudioDoc,
  formId: string,
  patchValues: Readonly<Record<string, unknown>>,
  options?: ApplyDesignFormOptions,
): ApplyDesignFormResult {
  const form = getDesignForm(doc, formId);
  if (!form) {
    const msg = `Design form "${formId}" not found in document.`;
    return {
      ok: false,
      doc,
      formId,
      code: 'DESIGN_FORM_NOT_FOUND',
      message: msg,
      issues: [{ code: 'DESIGN_FORM_NOT_FOUND', message: msg }],
    };
  }

  const prefill = prefillDesignForm(doc, form, { feature: options?.feature });
  if (!prefill) {
    const msg = `Could not prefill design form "${formId}".`;
    return {
      ok: false,
      doc,
      formId,
      code: 'DESIGN_FORM_NOT_FOUND',
      message: msg,
      issues: [{ code: 'DESIGN_FORM_NOT_FOUND', message: msg }],
    };
  }

  // Reject attempts to modify readOnly fields with a different value.
  const fieldById = new Map<string, DesignFormField>(form.fields.map(f => [f.id, f]));
  const readOnlyIssues: DesignFormValidationIssue[] = [];
  for (const [key, val] of Object.entries(patchValues)) {
    const field = fieldById.get(key);
    if (field?.readOnly && JSON.stringify(prefill.values[key]) !== JSON.stringify(val)) {
      readOnlyIssues.push({
        code: 'DESIGN_FORM_READONLY_FIELD',
        fieldId: key,
        message: `Field "${key}" is read-only and cannot be modified.`,
      });
    }
  }
  if (readOnlyIssues.length > 0) {
    return {
      ok: false,
      doc,
      formId,
      code: 'DESIGN_FORM_READONLY_FIELD',
      message: readOnlyIssues[0].message,
      issues: readOnlyIssues,
    };
  }

  // Merge partial edits onto prefilled state so untouched params & TopoKey selections stay intact.
  const mergedInput: Record<string, unknown> = { ...prefill.values, ...patchValues };
  const editedFieldIds = new Set<string>(Object.keys(patchValues));
  const validation = validateDesignFormValues(doc, form, mergedInput, {
    requireAllVisible: options?.requireAllVisible ?? true,
    validateTopology: options?.validateTopology ?? true,
    evaluatedBodies: options?.evaluatedBodies,
    feature: options?.feature,
    editedFieldIds,
  });

  if (!validation.ok) {
    return {
      ok: false,
      doc,
      formId,
      code: validation.issues[0].code,
      message: validation.issues[0].message,
      issues: validation.issues,
    };
  }

  let nextDoc = doc;
  const appliedFields = Object.keys(patchValues).filter(k => fieldById.has(k));
  const changedParameters: Record<string, number> = {};
  let activeConfigurationId: string | undefined;

  // 1. Apply configuration binding first (if provided in patchValues).
  for (const field of form.fields) {
    if (field.binding.kind !== 'configuration') continue;
    if (!Object.hasOwn(patchValues, field.id)) continue;
    const cfgId = validation.normalizedValues[field.id];
    if (typeof cfgId !== 'string') continue;
    try {
      const applied = applyConfigurationToDoc(nextDoc, cfgId);
      nextDoc = applied.doc;
      activeConfigurationId = cfgId;
      if (nextDoc.designTable) {
        nextDoc = {
          ...nextDoc,
          designTable: { ...nextDoc.designTable, activeConfigurationId: cfgId },
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        doc,
        formId,
        code: 'DESIGN_FORM_CONFIGURATION',
        message: msg,
        issues: [{ code: 'DESIGN_FORM_CONFIGURATION', fieldId: field.id, message: msg }],
      };
    }
  }

  // 2. Apply parameter bindings atomically (new parameters added, existing updated with expression cascade).
  const toAdd: Record<string, number> = {};
  const toUpdate: Record<string, number> = {};
  for (const field of form.fields) {
    if (field.binding.kind !== 'parameter') continue;
    if (!Object.hasOwn(patchValues, field.id)) continue;
    const val = validation.normalizedValues[field.id];
    if (!isFiniteNum(val)) continue;
    const pName = field.binding.parameter;
    if (Object.hasOwn(nextDoc.parameters, pName)) {
      toUpdate[pName] = val;
    } else {
      toAdd[pName] = val;
    }
    changedParameters[pName] = val;
  }

  try {
    if (Object.keys(toAdd).length > 0) {
      nextDoc = addParameters(nextDoc, toAdd);
    }
    if (Object.keys(toUpdate).length > 0) {
      nextDoc = withParameters(nextDoc, toUpdate);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      doc,
      formId,
      code: 'DESIGN_FORM_EVALUATION',
      message: msg,
      issues: [{ code: 'DESIGN_FORM_EVALUATION', message: msg }],
    };
  }

  // 3. Apply plugin/custom feature command argument updates (preserving untouched params & TopoKey selections).
  const pluginArgsAll: Record<string, DesignFormFieldValue> = {};
  const perFeatureUpdates = new Map<number, Record<string, DesignFormFieldValue>>();
  const defaultFeatureIdx = resolveTargetFeatureIndex(nextDoc, form, options?.feature);
  let updatedFeatureIndex: number | undefined;
  let updatedFeatureId: string | undefined;

  const hasPluginField = form.fields.some(f => f.binding.kind === 'pluginCommand');
  if (hasPluginField) {
    if (defaultFeatureIdx === -1 && !options?.onPluginCommand) {
      const msg = `Target feature for design form "${formId}" was not found in document.`;
      return {
        ok: false,
        doc,
        formId,
        code: 'DESIGN_FORM_FEATURE_NOT_FOUND',
        message: msg,
        issues: [{ code: 'DESIGN_FORM_FEATURE_NOT_FOUND', message: msg }],
      };
    }

    for (const field of form.fields) {
      if (field.binding.kind !== 'pluginCommand') continue;
      if (!Object.hasOwn(validation.normalizedValues, field.id)) continue;
      const val = validation.normalizedValues[field.id];
      pluginArgsAll[field.binding.arg] = val;

      // Only write node updates when the field was edited or present in merged prefill on a valid node.
      const fIdx = field.binding.featureId
        ? nodeIndexOf(nextDoc.nodes, field.binding.featureId)
        : defaultFeatureIdx;
      if (fIdx !== undefined && fIdx >= 0 && fIdx < nextDoc.nodes.length) {
        let bucket = perFeatureUpdates.get(fIdx);
        if (!bucket) {
          bucket = {};
          perFeatureUpdates.set(fIdx, bucket);
        }
        bucket[field.binding.arg] = val;
      }
    }

    if (options?.onPluginCommand) {
      try {
        nextDoc = options.onPluginCommand({
          doc: nextDoc,
          form,
          ...(defaultFeatureIdx !== undefined && defaultFeatureIdx >= 0
            ? { featureIndex: defaultFeatureIdx, featureId: featureId(nextDoc.nodes, defaultFeatureIdx) }
            : {}),
          ...(form.target?.commandId ? { commandId: form.target.commandId } : {}),
          ...(form.target?.pluginId ? { pluginId: form.target.pluginId } : {}),
          args: pluginArgsAll,
        });
        if (defaultFeatureIdx !== undefined && defaultFeatureIdx >= 0 && defaultFeatureIdx < nextDoc.nodes.length) {
          updatedFeatureIndex = defaultFeatureIdx;
          updatedFeatureId = featureId(nextDoc.nodes, defaultFeatureIdx);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          doc,
          formId,
          code: 'DESIGN_FORM_EVALUATION',
          message: msg,
          issues: [{ code: 'DESIGN_FORM_EVALUATION', message: msg }],
        };
      }
    } else if (perFeatureUpdates.size > 0) {
      const nextNodes = nextDoc.nodes.map((node, idx) => {
        const bucket = perFeatureUpdates.get(idx);
        if (!bucket) return node;
        updatedFeatureIndex = idx;
        updatedFeatureId = featureId(nextDoc.nodes, idx);
        return writePluginNodeArgs(node, bucket);
      });
      nextDoc = { ...nextDoc, nodes: nextNodes };
    }
  }

  // 4. Optional strict evaluation gate (rolls back atomically if geometry rebuild fails).
  let bodyCount: number | undefined;
  if (options?.evaluate !== false && nextDoc.nodes.length > 0) {
    const ev = evaluateDoc(nextDoc, 0, 8, false);
    if (!ev.ok) {
      const msg = ev.error.hint ? `${ev.error.title} (${ev.error.hint})` : ev.error.title;
      return {
        ok: false,
        doc,
        formId,
        code: 'DESIGN_FORM_EVALUATION',
        message: msg,
        issues: [{ code: 'DESIGN_FORM_EVALUATION', message: msg }],
      };
    }
    bodyCount = ev.bodies.length;
  }

  return {
    ok: true,
    doc: nextDoc,
    formId,
    appliedFields,
    changedParameters,
    ...(activeConfigurationId ? { activeConfigurationId } : {}),
    ...(updatedFeatureIndex !== undefined ? { updatedFeatureIndex } : {}),
    ...(updatedFeatureId ? { updatedFeatureId } : {}),
    values: validation.normalizedValues,
    visibility: validation.visibility,
    ...(bodyCount !== undefined ? { bodyCount } : {}),
    label: `Apply design form "${form.title}"`,
  };
}

/**
 * Apply a design form (including plugin/custom feature re-edit rebuilds) inside a single atomic
 * `CommandStack` Undo/Redo transaction. 1 Undo restores the exact pre-submit document.
 */
export function applyDesignFormWithStack(
  stack: CommandStackState<StudioDoc>,
  formId: string,
  patchValues: Readonly<Record<string, unknown>>,
  options?: ApplyDesignFormOptions,
): { readonly stack: CommandStackState<StudioDoc>; readonly result: ApplyDesignFormResult } {
  const baseDoc = currentDoc(stack);
  let tx = beginTransaction(stack, `Apply design form "${formId}"`);
  try {
    const result = applyDesignForm(baseDoc, formId, patchValues, options);
    if (!result.ok) {
      return { stack: rollbackTransaction(tx), result };
    }
    tx = pushSnapshot(tx, result.doc, result.label);
    return { stack: commitTransaction(tx, result.label), result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      stack: rollbackTransaction(tx),
      result: {
        ok: false,
        doc: baseDoc,
        formId,
        code: 'DESIGN_FORM_EVALUATION',
        message: msg,
        issues: [{ code: 'DESIGN_FORM_EVALUATION', message: msg }],
      },
    };
  }
}
