// Structural validator, safe `visibleWhen` expression engine, and parameter-rename helper
// for declarative JSON Design Forms persisted inside `.bcad` documents (#3889).
import {
  evaluateVisibleWhen,
  isValidVisibleWhenExpr,
  MAX_VISIBLE_WHEN_DEPTH,
  MAX_VISIBLE_WHEN_LENGTH,
  MAX_VISIBLE_WHEN_TOKENS,
  rewriteVisibleWhenIdentifier,
  type DesignFormDefinition,
  type DesignFormField,
  type DesignFormFieldBinding,
  type DesignFormLayoutSection,
} from '../doc/designFormTypes';
import { isSafeDesignFormPattern } from '../doc/designFormPatternSafety';
import { problem, type Problem } from './refusal';
import { isFiniteNum, isObj as record } from '../util/guards';

export {
  evaluateVisibleWhen,
  isValidVisibleWhenExpr,
  MAX_VISIBLE_WHEN_DEPTH,
  MAX_VISIBLE_WHEN_LENGTH,
  MAX_VISIBLE_WHEN_TOKENS,
};

export const MAX_DESIGN_FORMS = 32;
export const MAX_DESIGN_FORM_FIELDS = 128;
export const MAX_DESIGN_FORM_SECTIONS = 32;
export const MAX_DESIGN_FORM_ID_LENGTH = 80;
export const MAX_DESIGN_FORM_TITLE_LENGTH = 120;

const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const FIELD_TYPES = new Set(['length', 'angle', 'number', 'enum', 'boolean', 'text', 'selection']);
const SELECTION_TARGETS = new Set(['body', 'face', 'edge', 'vertex', 'sketch']);
const SECTION_KINDS = new Set(['group', 'section']);
const TARGET_KINDS = new Set(['document', 'plugin-feature']);
export const FORBIDDEN_DESIGN_FORM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const FORBIDDEN_PLUGIN_NODE_ARGS = new Set(['__proto__', 'constructor', 'prototype', 'kind', 'id', 'params', 'selections']);

function isSafeIdentifier(v: unknown, maxLen: number): v is string {
  return isTrimmedNonEmpty(v, maxLen) && !FORBIDDEN_DESIGN_FORM_KEYS.has(v);
}

// ---------------------------------------------------------------------------
// Structural Validation for `.bcad` Read & Safe Save
// ---------------------------------------------------------------------------

function isTrimmedNonEmpty(v: unknown, maxLen: number): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v === v.trim() && v.length <= maxLen;
}

function checkBinding(raw: unknown, where: string): Problem[] {
  const bad = (msg: string) => [problem('VALUE', `${where}.binding: ${msg}`)];
  if (!record(raw)) return bad('expected a binding object');
  if (raw.kind === 'parameter') {
    if (typeof raw.parameter !== 'string' || !PARAM_NAME_RE.test(raw.parameter)) {
      return bad(`invalid parameter name ${JSON.stringify(raw.parameter)}`);
    }
    return [];
  }
  if (raw.kind === 'configuration') {
    return [];
  }
  if (raw.kind === 'pluginCommand') {
    if (!isTrimmedNonEmpty(raw.arg, MAX_DESIGN_FORM_ID_LENGTH) || FORBIDDEN_PLUGIN_NODE_ARGS.has(raw.arg)) {
      return bad('pluginCommand binding requires a safe non-empty trimmed arg name (cannot be __proto__, constructor, prototype, kind, id, params, or selections)');
    }
    if (raw.commandId !== undefined && !isTrimmedNonEmpty(raw.commandId, MAX_DESIGN_FORM_ID_LENGTH)) {
      return bad('pluginCommand.commandId must be a trimmed non-empty string');
    }
    if (raw.pluginId !== undefined && !isTrimmedNonEmpty(raw.pluginId, MAX_DESIGN_FORM_ID_LENGTH)) {
      return bad('pluginCommand.pluginId must be a trimmed non-empty string');
    }
    if (raw.featureId !== undefined && !isTrimmedNonEmpty(raw.featureId, MAX_DESIGN_FORM_ID_LENGTH)) {
      return bad('pluginCommand.featureId must be a trimmed non-empty string');
    }
    return [];
  }
  return bad(`unknown binding kind ${JSON.stringify(raw.kind)} (expected "parameter", "configuration", or "pluginCommand")`);
}

function checkField(raw: unknown, where: string): Problem[] {
  const bad = (msg: string) => [problem('VALUE', `${where}: ${msg}`)];
  if (!record(raw)) return bad('expected a field object');
  if (!isSafeIdentifier(raw.id, MAX_DESIGN_FORM_ID_LENGTH)) {
    return bad(`id must be a safe trimmed non-empty string up to ${MAX_DESIGN_FORM_ID_LENGTH} characters (cannot be __proto__, constructor, or prototype)`);
  }
  if (!isTrimmedNonEmpty(raw.label, MAX_DESIGN_FORM_TITLE_LENGTH)) {
    return bad(`label must be a trimmed non-empty string up to ${MAX_DESIGN_FORM_TITLE_LENGTH} characters`);
  }
  if (typeof raw.type !== 'string' || !FIELD_TYPES.has(raw.type)) {
    return bad(`unsupported field type ${JSON.stringify(raw.type)}`);
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') return bad('description must be a string');
  if (raw.required !== undefined && typeof raw.required !== 'boolean') return bad('required must be boolean');
  if (raw.readOnly !== undefined && typeof raw.readOnly !== 'boolean') return bad('readOnly must be boolean');
  if (raw.group !== undefined && !isTrimmedNonEmpty(raw.group, MAX_DESIGN_FORM_ID_LENGTH)) return bad('group must be a trimmed non-empty string');
  if (raw.section !== undefined && !isTrimmedNonEmpty(raw.section, MAX_DESIGN_FORM_ID_LENGTH)) return bad('section must be a trimmed non-empty string');
  if (raw.visibleWhen !== undefined) {
    if (typeof raw.visibleWhen !== 'string' || !isValidVisibleWhenExpr(raw.visibleWhen)) {
      return bad(`invalid visibleWhen expression ${JSON.stringify(raw.visibleWhen)}`);
    }
  }
  const bindingProblems = checkBinding(raw.binding, where);
  if (bindingProblems.length) return bindingProblems;

  if (raw.type === 'length' || raw.type === 'angle' || raw.type === 'number') {
    if (raw.min !== undefined && !isFiniteNum(raw.min)) return bad('min must be a finite number');
    if (raw.max !== undefined && !isFiniteNum(raw.max)) return bad('max must be a finite number');
    if (isFiniteNum(raw.min) && isFiniteNum(raw.max) && raw.min > raw.max) {
      return bad(`min (${raw.min}) must not exceed max (${raw.max})`);
    }
    if (raw.step !== undefined && (!isFiniteNum(raw.step) || raw.step <= 0)) {
      return bad('step must be a positive finite number');
    }
    if (raw.unit !== undefined && !isTrimmedNonEmpty(raw.unit, 24)) return bad('unit must be a trimmed non-empty string');
    if (raw.defaultValue !== undefined) {
      if (!isFiniteNum(raw.defaultValue)) return bad('defaultValue must be a finite number');
      if (isFiniteNum(raw.min) && raw.defaultValue < raw.min) return bad(`defaultValue (${raw.defaultValue}) is below min (${raw.min})`);
      if (isFiniteNum(raw.max) && raw.defaultValue > raw.max) return bad(`defaultValue (${raw.defaultValue}) exceeds max (${raw.max})`);
    }
    return [];
  }

  if (raw.type === 'enum') {
    if (!Array.isArray(raw.options) || raw.options.length === 0) {
      return bad('enum field requires a non-empty options array');
    }
    const seenVals = new Set<string>();
    for (let i = 0; i < raw.options.length; i++) {
      const opt = raw.options[i];
      if (!record(opt) || !isTrimmedNonEmpty(opt.value, MAX_DESIGN_FORM_ID_LENGTH) || !isTrimmedNonEmpty(opt.label, MAX_DESIGN_FORM_TITLE_LENGTH)) {
        return bad(`options[${i}] must have trimmed non-empty value and label strings`);
      }
      if (seenVals.has(opt.value)) return bad(`duplicate enum option value "${opt.value}"`);
      seenVals.add(opt.value);
    }
    if (raw.defaultValue !== undefined) {
      if (typeof raw.defaultValue !== 'string' || !seenVals.has(raw.defaultValue)) {
        return bad(`enum defaultValue ${JSON.stringify(raw.defaultValue)} must match one of the declared options`);
      }
    }
    return [];
  }

  if (raw.type === 'boolean') {
    if (raw.defaultValue !== undefined && typeof raw.defaultValue !== 'boolean') {
      return bad('boolean defaultValue must be a boolean');
    }
    return [];
  }

  if (raw.type === 'text') {
    if (raw.minLength !== undefined && (typeof raw.minLength !== 'number' || !Number.isInteger(raw.minLength) || raw.minLength < 0)) {
      return bad('minLength must be a non-negative integer');
    }
    if (raw.maxLength !== undefined && (typeof raw.maxLength !== 'number' || !Number.isInteger(raw.maxLength) || raw.maxLength < 0)) {
      return bad('maxLength must be a non-negative integer');
    }
    if (typeof raw.minLength === 'number' && typeof raw.maxLength === 'number' && raw.minLength > raw.maxLength) {
      return bad('minLength must not exceed maxLength');
    }
    if (raw.pattern !== undefined) {
      if (typeof raw.pattern !== 'string' || raw.pattern.length > 256) {
        return bad('pattern must be a string up to 256 characters');
      }
      if (!isSafeDesignFormPattern(raw.pattern)) {
        return bad(`unsafe or invalid regex pattern ${JSON.stringify(raw.pattern)}`);
      }
    }
    if (raw.defaultValue !== undefined && typeof raw.defaultValue !== 'string') {
      return bad('text defaultValue must be a string');
    }
    return [];
  }

  if (raw.type === 'selection') {
    if (typeof raw.targetKind !== 'string' || !SELECTION_TARGETS.has(raw.targetKind)) {
      return bad(`selection targetKind must be one of body, face, edge, vertex, sketch`);
    }
    if (raw.multiple !== undefined && typeof raw.multiple !== 'boolean') return bad('selection multiple must be boolean');
    if (raw.minCount !== undefined && (typeof raw.minCount !== 'number' || !Number.isInteger(raw.minCount) || raw.minCount < 0)) {
      return bad('selection minCount must be a non-negative integer');
    }
    if (raw.maxCount !== undefined && (typeof raw.maxCount !== 'number' || !Number.isInteger(raw.maxCount) || raw.maxCount < 1)) {
      return bad('selection maxCount must be a positive integer');
    }
    if (typeof raw.minCount === 'number' && typeof raw.maxCount === 'number' && raw.minCount > raw.maxCount) {
      return bad('selection minCount must not exceed maxCount');
    }
    if (raw.defaultValue !== undefined) {
      if (raw.multiple) {
        if (!Array.isArray(raw.defaultValue) || raw.defaultValue.some(v => typeof v !== 'string' || !v.trim())) {
          return bad('multi-selection defaultValue must be an array of non-empty TopoKey strings');
        }
      } else if (typeof raw.defaultValue !== 'string' || !raw.defaultValue.trim()) {
        return bad('selection defaultValue must be a non-empty TopoKey string');
      }
    }
    return [];
  }

  return [];
}

function checkLayoutSection(raw: unknown, fieldIds: ReadonlySet<string>, where: string): Problem[] {
  const bad = (msg: string) => [problem('VALUE', `${where}: ${msg}`)];
  if (!record(raw)) return bad('expected a layout section object');
  if (!isSafeIdentifier(raw.id, MAX_DESIGN_FORM_ID_LENGTH)) {
    return bad('section id must be a safe trimmed non-empty string (cannot be __proto__, constructor, or prototype)');
  }
  if (typeof raw.kind !== 'string' || !SECTION_KINDS.has(raw.kind)) {
    return bad('section kind must be "group" or "section"');
  }
  if (!isTrimmedNonEmpty(raw.title, MAX_DESIGN_FORM_TITLE_LENGTH)) {
    return bad('section title must be a trimmed non-empty string');
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') return bad('description must be a string');
  if (raw.collapsible !== undefined && typeof raw.collapsible !== 'boolean') return bad('collapsible must be boolean');
  if (raw.collapsed !== undefined && typeof raw.collapsed !== 'boolean') return bad('collapsed must be boolean');
  if (raw.visibleWhen !== undefined && (typeof raw.visibleWhen !== 'string' || !isValidVisibleWhenExpr(raw.visibleWhen))) {
    return bad(`invalid visibleWhen expression ${JSON.stringify(raw.visibleWhen)}`);
  }
  if (!Array.isArray(raw.fields)) return bad('fields must be an array of field IDs');
  for (const fid of raw.fields) {
    if (typeof fid !== 'string' || !fieldIds.has(fid)) {
      return bad(`references unknown field id ${JSON.stringify(fid)}`);
    }
  }
  return [];
}

/** Validate a `designForms` array structurally; empty array when valid or absent. */
export function checkDesignForms(value: unknown, where = 'designForms'): Problem[] {
  if (value === undefined) return [];
  const bad = (msg: string) => [problem('VALUE', `${where}: ${msg}`)];
  if (!Array.isArray(value)) return bad('expected an array of design form definitions');
  if (value.length > MAX_DESIGN_FORMS) {
    return bad(`at most ${MAX_DESIGN_FORMS} design forms are supported per document`);
  }

  const formIds = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const form = value[i];
    const at = `${where}[${i}]`;
    const formBad = (msg: string) => [problem('VALUE', `${at}: ${msg}`)];
    if (!record(form)) return formBad('expected a design form object');
    if (!isSafeIdentifier(form.id, MAX_DESIGN_FORM_ID_LENGTH)) {
      return formBad(`id must be a safe trimmed non-empty string up to ${MAX_DESIGN_FORM_ID_LENGTH} characters (cannot be __proto__, constructor, or prototype)`);
    }
    if (formIds.has(form.id)) return formBad(`duplicate design form id "${form.id}"`);
    formIds.add(form.id);
    if (!isTrimmedNonEmpty(form.title, MAX_DESIGN_FORM_TITLE_LENGTH)) {
      return formBad(`title must be a trimmed non-empty string up to ${MAX_DESIGN_FORM_TITLE_LENGTH} characters`);
    }
    if (form.version !== 1) return formBad(`version must be 1 (got ${JSON.stringify(form.version)})`);
    if (form.description !== undefined && typeof form.description !== 'string') return formBad('description must be a string');

    if (form.target !== undefined) {
      if (!record(form.target) || typeof form.target.kind !== 'string' || !TARGET_KINDS.has(form.target.kind)) {
        return formBad('target.kind must be "document" or "plugin-feature"');
      }
      for (const k of ['pluginId', 'featureKind', 'featureId', 'commandId'] as const) {
        if (form.target[k] !== undefined && !isTrimmedNonEmpty(form.target[k], MAX_DESIGN_FORM_ID_LENGTH)) {
          return formBad(`target.${k} must be a trimmed non-empty string`);
        }
      }
    }

    if (!Array.isArray(form.fields) || form.fields.length === 0) {
      return formBad('fields must be a non-empty array');
    }
    if (form.fields.length > MAX_DESIGN_FORM_FIELDS) {
      return formBad(`at most ${MAX_DESIGN_FORM_FIELDS} fields are supported per design form`);
    }

    const fieldIds = new Set<string>();
    for (let j = 0; j < form.fields.length; j++) {
      const f = form.fields[j];
      const fProblems = checkField(f, `${at}.fields[${j}]`);
      if (fProblems.length) return fProblems;
      const fid = (f as DesignFormField).id;
      if (fieldIds.has(fid)) return formBad(`duplicate field id "${fid}"`);
      fieldIds.add(fid);
    }

    if (form.layout !== undefined) {
      if (!Array.isArray(form.layout)) return formBad('layout must be an array of group/section entries');
      if (form.layout.length > MAX_DESIGN_FORM_SECTIONS) {
        return formBad(`at most ${MAX_DESIGN_FORM_SECTIONS} layout sections are supported per design form`);
      }
      const sectionIds = new Set<string>();
      for (let s = 0; s < form.layout.length; s++) {
        const sec = form.layout[s];
        const sProblems = checkLayoutSection(sec, fieldIds, `${at}.layout[${s}]`);
        if (sProblems.length) return sProblems;
        const sid = (sec as DesignFormLayoutSection).id;
        if (sectionIds.has(sid)) return formBad(`duplicate layout section id "${sid}"`);
        sectionIds.add(sid);
      }
    }
  }
  return [];
}

/** Validate `designForms` across the document tree, including placed instances and pending revisions. */
export function checkDocumentDesignForms(doc: unknown, where = '', seen = new Set<object>()): Problem[] {
  if (!record(doc) || seen.has(doc)) return [];
  seen.add(doc);
  const own = checkDesignForms(doc.designForms, `${where}designForms`);
  if (own.length) return own;
  for (const [index, instance] of (Array.isArray(doc.instances) ? doc.instances : []).entries()) {
    if (!record(instance)) continue;
    const problems = checkDocumentDesignForms(instance.doc, `${where}instances[${index}].doc.`, seen);
    if (problems.length) return problems;
  }
  if (record(doc.pendingParts)) {
    for (const [id, pending] of Object.entries(doc.pendingParts)) {
      if (!record(pending)) continue;
      const problems = checkDocumentDesignForms(pending.doc, `${where}pendingParts[${JSON.stringify(id)}].doc.`, seen);
      if (problems.length) return problems;
    }
  }
  return [];
}

/** Rewrite parameter bindings and `visibleWhen` references inside `designForms` when a parameter is renamed. */
export function rewriteDesignFormsParameter(
  forms: readonly DesignFormDefinition[] | undefined,
  from: string,
  to: string,
): { readonly forms: DesignFormDefinition[] | undefined; readonly changed: boolean } {
  if (!forms || forms.length === 0) return { forms: undefined, changed: false };
  let changed = false;
  const nextForms = forms.map(form => {
    let formChanged = false;
    const nextFields = form.fields.map(field => {
      let nextBinding: DesignFormFieldBinding = field.binding;
      if (field.binding.kind === 'parameter' && field.binding.parameter === from) {
        nextBinding = { kind: 'parameter', parameter: to };
        formChanged = true;
      }
      let nextVisible = field.visibleWhen;
      if (typeof field.visibleWhen === 'string') {
        const rewritten = rewriteVisibleWhenIdentifier(field.visibleWhen, from, to);
        if (rewritten !== field.visibleWhen) {
          nextVisible = rewritten;
          formChanged = true;
        }
      }
      if (nextBinding === field.binding && nextVisible === field.visibleWhen) return field;
      return {
        ...field,
        binding: nextBinding,
        ...(nextVisible !== undefined ? { visibleWhen: nextVisible } : {}),
      } as DesignFormField;
    });

    let nextLayout = form.layout;
    if (form.layout) {
      let layoutChanged = false;
      const mappedLayout = form.layout.map(sec => {
        if (typeof sec.visibleWhen !== 'string') return sec;
        const rewritten = rewriteVisibleWhenIdentifier(sec.visibleWhen, from, to);
        if (rewritten === sec.visibleWhen) return sec;
        layoutChanged = true;
        formChanged = true;
        return { ...sec, visibleWhen: rewritten };
      });
      if (layoutChanged) nextLayout = mappedLayout;
    }

    if (!formChanged) return form;
    changed = true;
    return {
      ...form,
      fields: nextFields,
      ...(nextLayout !== undefined ? { layout: nextLayout } : {}),
    };
  });
  return { forms: changed ? nextForms : undefined, changed };
}
