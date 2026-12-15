// Named Display States, Temporary Isolation Layer Stack, Assembly Positions, and Exploded View Specs (#3890).
// Pure immutable helpers + fail-closed Safe Save / Open validators + non-crashing runtime diagnostics.
import type {
  AssemblyPositionOccurrenceOverride,
  AssemblyPositionState,
  DisplayState,
  DisplayStateEntry,
  DisplayStateIsolationLayer,
  DisplayStateIsolationStack,
  ExplodedViewSpec,
  PartInstance,
  StudioDoc,
} from '../doc/types';
import { findConfigurationRow, migrateLegacyConfigurations, resolveConfigurationRow } from './configurations';
import { problem, type Problem } from './refusal';
import { isFiniteNum as finite, isObj as record, isVec3 } from '../util/guards';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ITEMS = 128;
const MAX_ID_LENGTH = 80;
const MAX_NAME_LENGTH = 120;
const MAX_DESC_LENGTH = 400;

export type DisplayStateDiagnosticCode =
  | 'UNKNOWN_DISPLAY_STATE'
  | 'UNKNOWN_BODY_ID'
  | 'UNKNOWN_OCCURRENCE_ID'
  | 'INVALID_DISPLAY_STATE_ENTRY'
  | 'UNKNOWN_CONFIGURATION'
  | 'UNKNOWN_ASSEMBLY_POSITION'
  | 'UNKNOWN_EXPLODED_VIEW';

export interface DisplayStateDiagnostic {
  readonly severity: 'warning';
  readonly code: DisplayStateDiagnosticCode;
  readonly targetId?: string;
  readonly message: string;
}

export interface ResolvedBodyDisplay {
  readonly bodyId: string;
  readonly hidden: boolean;
  readonly color?: string;
  readonly opacity?: number;
  readonly ghost?: boolean;
}

export interface ResolvedOccurrenceDisplay {
  readonly occurrenceId: string;
  readonly hidden: boolean;
  readonly color?: string;
  readonly opacity?: number;
  readonly ghost?: boolean;
}

export interface EffectiveDisplayStateResult {
  readonly activeDisplayStateId: string | null;
  readonly isolationDepth: number;
  readonly bodies: Readonly<Record<string, ResolvedBodyDisplay>>;
  readonly occurrences: Readonly<Record<string, ResolvedOccurrenceDisplay>>;
  readonly diagnostics: readonly DisplayStateDiagnostic[];
}

export interface ResolveDisplayStateOptions {
  readonly displayStateId?: string;
  readonly configRowId?: string;
  readonly isolationStack?: DisplayStateIsolationStack;
}

const DISPLAY_STATE_FIELDS = new Set(['id', 'name', 'description', 'bodies', 'occurrences']);
const DISPLAY_ENTRY_FIELDS = new Set(['hidden', 'color', 'opacity', 'ghost']);
const POSITION_FIELDS = new Set(['id', 'name', 'description', 'mateValues', 'occurrences']);
const POSITION_OCC_FIELDS = new Set(['position', 'rotation', 'joints']);
const EXPLODED_VIEW_FIELDS = new Set(['id', 'name', 'description', 'explodeFactor', 'occurrenceOffsets', 'center', 'showTrails']);

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH && value === value.trim() && !/[\r\n\t]/.test(value) && !FORBIDDEN_KEYS.has(value);
}

function validRecordKey(key: string): boolean {
  return key.trim().length > 0 && !FORBIDDEN_KEYS.has(key);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_NAME_LENGTH && !/[\r\n\t]/.test(value);
}

function checkDisplayEntry(value: unknown, where: string): Problem[] {
  const bad = (reason: string) => [problem('VALUE', `${where}: ${reason}`)];
  if (!record(value)) return bad('expected a display state entry object');
  const extra = Object.keys(value).find(k => !DISPLAY_ENTRY_FIELDS.has(k));
  if (extra !== undefined) return bad(`unknown field ${extra}`);
  if (value.hidden !== undefined && typeof value.hidden !== 'boolean') return bad('hidden must be a boolean');
  if (value.ghost !== undefined && typeof value.ghost !== 'boolean') return bad('ghost must be a boolean');
  if (value.color !== undefined && (typeof value.color !== 'string' || !HEX_COLOR.test(value.color))) {
    return bad('color must be a 6-digit hex string (#RRGGBB)');
  }
  if (value.opacity !== undefined && (!finite(value.opacity) || value.opacity <= 0 || value.opacity > 1)) {
    return bad('opacity must be a finite number in (0, 1]');
  }
  return [];
}

/** Validate persisted `doc.displayStates` (missing/deleted body/occurrence keys remain allowed and are diagnosed at runtime). */
export function checkDisplayStates(value: unknown, where = 'displayStates'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('VALUE', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of display states');
  if (value.length > MAX_ITEMS) return bad(`at most ${MAX_ITEMS} display states are supported`);
  const ids = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    const at = `${where}[${i}]`;
    if (!record(item)) return [problem('VALUE', `${at}: expected a display state object`)];
    const extra = Object.keys(item).find(k => !DISPLAY_STATE_FIELDS.has(k));
    if (extra !== undefined) return [problem('VALUE', `${at}: unknown field ${extra}`)];
    if (!validId(item.id)) return [problem('VALUE', `${at}.id: must be a trimmed non-empty string up to ${MAX_ID_LENGTH} characters`)];
    if (ids.has(item.id)) return [problem('VALUE', `${at}: duplicate display state id "${item.id}"`)];
    ids.add(item.id);
    if (!validName(item.name)) return [problem('VALUE', `${at}.name: must be a non-empty string up to ${MAX_NAME_LENGTH} characters`)];
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > MAX_DESC_LENGTH)) {
      return [problem('VALUE', `${at}.description: must be a string up to ${MAX_DESC_LENGTH} characters`)];
    }
    for (const bucket of ['bodies', 'occurrences'] as const) {
      const map = item[bucket];
      if (map === undefined) continue;
      if (!record(map)) return [problem('VALUE', `${at}.${bucket}: expected a record of entries`)];
      for (const [k, entry] of Object.entries(map)) {
        if (!validRecordKey(k)) return [problem('VALUE', `${at}.${bucket}: invalid or forbidden entry key ${JSON.stringify(k)}`)];
        const problems = checkDisplayEntry(entry, `${at}.${bucket}[${JSON.stringify(k)}]`);
        if (problems.length) return problems;
      }
    }
  }
  return [];
}

/** Validate persisted `doc.assemblyPositions`. */
export function checkAssemblyPositions(value: unknown, where = 'assemblyPositions'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('VALUE', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of assembly positions');
  if (value.length > MAX_ITEMS) return bad(`at most ${MAX_ITEMS} assembly positions are supported`);
  const ids = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    const at = `${where}[${i}]`;
    if (!record(item)) return [problem('VALUE', `${at}: expected an assembly position object`)];
    const extra = Object.keys(item).find(k => !POSITION_FIELDS.has(k));
    if (extra !== undefined) return [problem('VALUE', `${at}: unknown field ${extra}`)];
    if (!validId(item.id)) return [problem('VALUE', `${at}.id: must be a trimmed non-empty string up to ${MAX_ID_LENGTH} characters`)];
    if (ids.has(item.id)) return [problem('VALUE', `${at}: duplicate assembly position id "${item.id}"`)];
    ids.add(item.id);
    if (!validName(item.name)) return [problem('VALUE', `${at}.name: must be a non-empty string up to ${MAX_NAME_LENGTH} characters`)];
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > MAX_DESC_LENGTH)) {
      return [problem('VALUE', `${at}.description: must be a string up to ${MAX_DESC_LENGTH} characters`)];
    }
    if (item.mateValues !== undefined) {
      if (!record(item.mateValues)) return [problem('VALUE', `${at}.mateValues: expected a record of finite numbers`)];
      for (const [mk, mv] of Object.entries(item.mateValues)) {
        if (!validRecordKey(mk) || !finite(mv)) return [problem('VALUE', `${at}.mateValues[${JSON.stringify(mk)}]: must use a valid key and finite number`)];
      }
    }
    if (item.occurrences !== undefined) {
      if (!record(item.occurrences)) return [problem('VALUE', `${at}.occurrences: expected a record of occurrence overrides`)];
      for (const [oid, ov] of Object.entries(item.occurrences)) {
        const occAt = `${at}.occurrences[${JSON.stringify(oid)}]`;
        if (!validRecordKey(oid) || !record(ov)) return [problem('VALUE', `${occAt}: expected a valid key and occurrence override object`)];
        const ovExtra = Object.keys(ov).find(k => !POSITION_OCC_FIELDS.has(k));
        if (ovExtra !== undefined) return [problem('VALUE', `${occAt}: unknown field ${ovExtra}`)];
        if (ov.position !== undefined && !isVec3(ov.position)) return [problem('VALUE', `${occAt}.position: must be [x, y, z] of finite numbers`)];
        if (ov.rotation !== undefined && !isVec3(ov.rotation)) return [problem('VALUE', `${occAt}.rotation: must be [rx, ry, rz] of finite numbers`)];
        if (ov.joints !== undefined) {
          if (!record(ov.joints)) return [problem('VALUE', `${occAt}.joints: expected a record of finite numbers`)];
          for (const [jk, jv] of Object.entries(ov.joints)) {
            if (!validRecordKey(jk) || !finite(jv)) return [problem('VALUE', `${occAt}.joints[${JSON.stringify(jk)}]: must use a valid key and finite number`)];
          }
        }
      }
    }
  }
  return [];
}

/** Validate persisted `doc.explodedViews`. */
export function checkExplodedViews(value: unknown, where = 'explodedViews'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('VALUE', `${where}: ${reason}`)];
  if (!Array.isArray(value)) return bad('expected an array of exploded views');
  if (value.length > MAX_ITEMS) return bad(`at most ${MAX_ITEMS} exploded views are supported`);
  const ids = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    const at = `${where}[${i}]`;
    if (!record(item)) return [problem('VALUE', `${at}: expected an exploded view object`)];
    const extra = Object.keys(item).find(k => !EXPLODED_VIEW_FIELDS.has(k));
    if (extra !== undefined) return [problem('VALUE', `${at}: unknown field ${extra}`)];
    if (!validId(item.id)) return [problem('VALUE', `${at}.id: must be a trimmed non-empty string up to ${MAX_ID_LENGTH} characters`)];
    if (ids.has(item.id)) return [problem('VALUE', `${at}: duplicate exploded view id "${item.id}"`)];
    ids.add(item.id);
    if (!validName(item.name)) return [problem('VALUE', `${at}.name: must be a non-empty string up to ${MAX_NAME_LENGTH} characters`)];
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > MAX_DESC_LENGTH)) {
      return [problem('VALUE', `${at}.description: must be a string up to ${MAX_DESC_LENGTH} characters`)];
    }
    if (item.explodeFactor !== undefined && (!finite(item.explodeFactor) || item.explodeFactor < 0)) {
      return [problem('VALUE', `${at}.explodeFactor: must be a finite non-negative number`)];
    }
    if (item.center !== undefined && !isVec3(item.center)) {
      return [problem('VALUE', `${at}.center: must be [x, y, z] of finite numbers`)];
    }
    if (item.showTrails !== undefined && typeof item.showTrails !== 'boolean') {
      return [problem('VALUE', `${at}.showTrails: must be a boolean`)];
    }
    if (item.occurrenceOffsets !== undefined) {
      if (!record(item.occurrenceOffsets)) return [problem('VALUE', `${at}.occurrenceOffsets: expected a record of [dx, dy, dz] vectors`)];
      for (const [oid, vec] of Object.entries(item.occurrenceOffsets)) {
        if (!validRecordKey(oid) || !isVec3(vec)) return [problem('VALUE', `${at}.occurrenceOffsets[${JSON.stringify(oid)}]: must use a valid key and [dx, dy, dz] of finite numbers`)];
      }
    }
  }
  return [];
}

/** Validate display states, assembly positions, and exploded views recursively across a document tree (Safe Save + Open). */
export function checkDocumentDisplayAndPositionStates(doc: unknown, where = '', seen = new Set<object>()): Problem[] {
  if (!record(doc) || seen.has(doc)) return [];
  seen.add(doc);
  const dsProblems = checkDisplayStates(doc.displayStates, `${where}displayStates`);
  if (dsProblems.length) return dsProblems;
  if (doc.activeDisplayStateId !== undefined && !validId(doc.activeDisplayStateId)) {
    return [problem('VALUE', `${where}activeDisplayStateId: must be a trimmed non-empty string up to ${MAX_ID_LENGTH} characters`)];
  }
  const posProblems = checkAssemblyPositions(doc.assemblyPositions, `${where}assemblyPositions`);
  if (posProblems.length) return posProblems;
  if (doc.activeAssemblyPositionId !== undefined && !validId(doc.activeAssemblyPositionId)) {
    return [problem('VALUE', `${where}activeAssemblyPositionId: must be a trimmed non-empty string up to ${MAX_ID_LENGTH} characters`)];
  }
  const expProblems = checkExplodedViews(doc.explodedViews, `${where}explodedViews`);
  if (expProblems.length) return expProblems;

  for (const [index, inst] of (Array.isArray(doc.instances) ? doc.instances : []).entries()) {
    if (!record(inst)) continue;
    const nested = checkDocumentDisplayAndPositionStates(inst.doc, `${where}instances[${index}].doc.`, seen);
    if (nested.length) return nested;
  }
  if (record(doc.pendingParts)) {
    for (const [id, pending] of Object.entries(doc.pendingParts)) {
      if (!record(pending)) continue;
      const nested = checkDocumentDisplayAndPositionStates(pending.doc, `${where}pendingParts[${JSON.stringify(id)}].doc.`, seen);
      if (nested.length) return nested;
    }
  }
  return [];
}

function cloneEntry(entry: DisplayStateEntry): DisplayStateEntry {
  return {
    ...(entry.hidden !== undefined ? { hidden: entry.hidden } : {}),
    ...(entry.color !== undefined ? { color: entry.color } : {}),
    ...(entry.opacity !== undefined ? { opacity: entry.opacity } : {}),
    ...(entry.ghost !== undefined ? { ghost: entry.ghost } : {}),
  };
}

function cloneDisplayState(state: DisplayState): DisplayState {
  const bodies = state.bodies
    ? Object.fromEntries(Object.entries(state.bodies).map(([k, v]) => [k, cloneEntry(v)]))
    : undefined;
  const occurrences = state.occurrences
    ? Object.fromEntries(Object.entries(state.occurrences).map(([k, v]) => [k, cloneEntry(v)]))
    : undefined;
  return {
    id: state.id,
    name: state.name,
    ...(state.description !== undefined ? { description: state.description } : {}),
    ...(bodies && Object.keys(bodies).length ? { bodies } : {}),
    ...(occurrences && Object.keys(occurrences).length ? { occurrences } : {}),
  };
}

/** Add or replace a named Display State immutably on `doc`. */
export function upsertDisplayState(doc: StudioDoc, state: DisplayState): StudioDoc {
  const existing = doc.displayStates ?? [];
  const next = existing.some(s => s.id === state.id)
    ? existing.map(s => (s.id === state.id ? cloneDisplayState(state) : s))
    : [...existing, cloneDisplayState(state)];
  return { ...doc, displayStates: next };
}

/** Delete a named Display State immutably (clearing `activeDisplayStateId` if it pointed to it). */
export function deleteDisplayState(doc: StudioDoc, id: string): StudioDoc {
  const existing = doc.displayStates ?? [];
  const nextList = existing.filter(s => s.id !== id);
  const next: StudioDoc = { ...doc };
  if (nextList.length) next.displayStates = nextList;
  else delete next.displayStates;
  if (next.activeDisplayStateId === id) delete next.activeDisplayStateId;
  return next;
}

/**
 * Switch the document's active Display State without crashing on nonexistent IDs.
 * Unknown IDs keep `doc` unchanged and return a structured diagnostic warning.
 */
export function switchDisplayState(
  doc: StudioDoc,
  displayStateId: string | null | undefined,
): { readonly doc: StudioDoc; readonly diagnostics: readonly DisplayStateDiagnostic[] } {
  if (!displayStateId) {
    if (doc.activeDisplayStateId === undefined) return { doc, diagnostics: [] };
    const next: StudioDoc = { ...doc };
    delete next.activeDisplayStateId;
    return { doc: next, diagnostics: [] };
  }
  const found = (doc.displayStates ?? []).find(s => s.id === displayStateId);
  if (!found) {
    return {
      doc,
      diagnostics: [{
        severity: 'warning',
        code: 'UNKNOWN_DISPLAY_STATE',
        targetId: displayStateId,
        message: `Display state "${displayStateId}" does not exist on this document.`,
      }],
    };
  }
  return {
    doc: { ...doc, activeDisplayStateId: found.id },
    diagnostics: [],
  };
}

/**
 * Bind a named Display State to a specific Configuration Row (`rowId`, `id`, or `name`) so each
 * configuration can maintain its own independent Display State bundle (#3890).
 */
export function bindDisplayStateToConfiguration(
  doc: StudioDoc,
  configSelector: string,
  displayStateId: string,
): { readonly doc: StudioDoc; readonly diagnostics: readonly DisplayStateDiagnostic[] } {
  const diagnostics: DisplayStateDiagnostic[] = [];
  const table = doc.designTable ?? (doc.configurations && Object.keys(doc.configurations).length ? migrateLegacyConfigurations(doc) : null);
  const row = findConfigurationRow(table, configSelector);
  if (!table || !row) {
    diagnostics.push({
      severity: 'warning',
      code: 'UNKNOWN_CONFIGURATION',
      targetId: configSelector,
      message: `Configuration "${configSelector}" does not exist on this document.`,
    });
  }
  const ds = (doc.displayStates ?? []).find(s => s.id === displayStateId);
  if (!ds) {
    diagnostics.push({
      severity: 'warning',
      code: 'UNKNOWN_DISPLAY_STATE',
      targetId: displayStateId,
      message: `Display state "${displayStateId}" does not exist on this document.`,
    });
  }
  if (diagnostics.length > 0 || !table || !row || !ds) {
    return { doc, diagnostics };
  }
  const nextRows = table.rows.map(r => {
    if (r !== row) return r;
    const prevIds = r.displayStateIds ?? [];
    const nextIds = prevIds.includes(ds.id) ? prevIds : [...prevIds, ds.id];
    return {
      ...r,
      displayStateId: ds.id,
      displayStateIds: nextIds,
    };
  });
  return {
    doc: {
      ...doc,
      designTable: {
        ...table,
        rows: nextRows,
      },
    },
    diagnostics: [],
  };
}

/** Return the Display States linked to a given configuration row, with non-crashing diagnostics for missing refs. */
export function getConfigurationDisplayStates(
  doc: StudioDoc,
  configSelector: string,
): {
  readonly displayStates: readonly DisplayState[];
  readonly activeId: string | null;
  readonly diagnostics: readonly DisplayStateDiagnostic[];
} {
  const diagnostics: DisplayStateDiagnostic[] = [];
  const table = doc.designTable ?? (doc.configurations && Object.keys(doc.configurations).length ? migrateLegacyConfigurations(doc) : null);
  const row = findConfigurationRow(table, configSelector);
  if (!row || !table) {
    return {
      displayStates: [],
      activeId: null,
      diagnostics: [{
        severity: 'warning',
        code: 'UNKNOWN_CONFIGURATION',
        targetId: configSelector,
        message: `Configuration "${configSelector}" does not exist on this document.`,
      }],
    };
  }
  let effectiveDisplayStateId = row.displayStateId;
  let effectiveDisplayStateIds: readonly string[] | undefined = row.displayStateIds;
  try {
    const resolvedRow = resolveConfigurationRow(table, row.rowId ?? row.id);
    if (resolvedRow) {
      effectiveDisplayStateId = resolvedRow.displayStateId;
      effectiveDisplayStateIds = resolvedRow.displayStateIds;
    }
  } catch (cause) {
    diagnostics.push({
      severity: 'warning',
      code: 'UNKNOWN_CONFIGURATION',
      targetId: configSelector,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
  const allById = new Map((doc.displayStates ?? []).map(s => [s.id, s]));
  const ids = new Set<string>();
  if (effectiveDisplayStateId) ids.add(effectiveDisplayStateId);
  for (const id of effectiveDisplayStateIds ?? []) ids.add(id);
  const resolved: DisplayState[] = [];
  for (const id of ids) {
    const found = allById.get(id);
    if (!found) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNKNOWN_DISPLAY_STATE',
        targetId: id,
        message: `Configuration "${row.id}" references missing display state "${id}".`,
      });
      continue;
    }
    resolved.push(found);
  }
  const activeId = effectiveDisplayStateId && allById.has(effectiveDisplayStateId)
    ? effectiveDisplayStateId
    : (resolved[0]?.id ?? null);
  return { displayStates: resolved, activeId, diagnostics };
}

/** Add or replace a named Assembly Position immutably on `doc`. */
export function upsertAssemblyPosition(doc: StudioDoc, position: AssemblyPositionState): StudioDoc {
  const existing = doc.assemblyPositions ?? [];
  const cloneOccs = position.occurrences
    ? Object.fromEntries(
        Object.entries(position.occurrences).map(([k, v]): [string, AssemblyPositionOccurrenceOverride] => [
          k,
          {
            ...(v.position ? { position: [v.position[0], v.position[1], v.position[2]] } : {}),
            ...(v.rotation ? { rotation: [v.rotation[0], v.rotation[1], v.rotation[2]] } : {}),
            ...(v.joints ? { joints: { ...v.joints } } : {}),
          },
        ]),
      )
    : undefined;
  const copy: AssemblyPositionState = {
    id: position.id,
    name: position.name,
    ...(position.description !== undefined ? { description: position.description } : {}),
    ...(position.mateValues ? { mateValues: { ...position.mateValues } } : {}),
    ...(cloneOccs ? { occurrences: cloneOccs } : {}),
  };
  const next = existing.some(p => p.id === copy.id)
    ? existing.map(p => (p.id === copy.id ? copy : p))
    : [...existing, copy];
  return { ...doc, assemblyPositions: next };
}

/** Add or replace a named Exploded View specification immutably on `doc`. */
export function upsertExplodedView(doc: StudioDoc, spec: ExplodedViewSpec): StudioDoc {
  const existing = doc.explodedViews ?? [];
  const copy: ExplodedViewSpec = {
    id: spec.id,
    name: spec.name,
    ...(spec.description !== undefined ? { description: spec.description } : {}),
    ...(spec.explodeFactor !== undefined ? { explodeFactor: spec.explodeFactor } : {}),
    ...(spec.center ? { center: [spec.center[0], spec.center[1], spec.center[2]] } : {}),
    ...(spec.showTrails !== undefined ? { showTrails: spec.showTrails } : {}),
    ...(spec.occurrenceOffsets
      ? {
          occurrenceOffsets: Object.fromEntries(
            Object.entries(spec.occurrenceOffsets).map(([k, v]) => [k, [v[0], v[1], v[2]] as [number, number, number]]),
          ),
        }
      : {}),
  };
  const next = existing.some(e => e.id === copy.id)
    ? existing.map(e => (e.id === copy.id ? copy : e))
    : [...existing, copy];
  return { ...doc, explodedViews: next };
}

// ---------------------------------------------------------------------------
// Temporary Isolation Layer Stack (pure immutable push / hide / pop / exit)
// ---------------------------------------------------------------------------

/** Create an empty temporary Isolation Stack anchored over an optional base Display State ID. */
export function createIsolationStack(baseDisplayStateId?: string): DisplayStateIsolationStack {
  return {
    ...(baseDisplayStateId ? { baseDisplayStateId } : {}),
    layers: [],
  };
}

/** Push a new temporary Isolation layer onto the stack without modifying the underlying Display State. */
export function pushIsolationLayer(
  stack: DisplayStateIsolationStack,
  layer: {
    readonly id?: string;
    readonly label?: string;
    readonly isolatedBodyIds?: readonly string[];
    readonly isolatedOccurrenceIds?: readonly string[];
  },
): DisplayStateIsolationStack {
  const nextLayer: DisplayStateIsolationLayer = {
    id: layer.id ?? `iso_${stack.layers.length + 1}`,
    ...(layer.label !== undefined ? { label: layer.label } : {}),
    ...(layer.isolatedBodyIds !== undefined ? { isolatedBodyIds: [...new Set(layer.isolatedBodyIds)] } : {}),
    ...(layer.isolatedOccurrenceIds !== undefined ? { isolatedOccurrenceIds: [...new Set(layer.isolatedOccurrenceIds)] } : {}),
  };
  return {
    ...stack,
    layers: [...stack.layers, nextLayer],
  };
}

/**
 * Record manual hide operations strictly inside the topmost active Isolation layer.
 * When that layer is popped, these manual hides vanish and the prior visibility state is restored losslessly.
 */
export function hideInIsolationLayer(
  stack: DisplayStateIsolationStack,
  targets: { readonly bodyIds?: readonly string[]; readonly occurrenceIds?: readonly string[] },
): DisplayStateIsolationStack {
  if (!stack.layers.length) return stack;
  const top = stack.layers[stack.layers.length - 1];
  const hiddenBodies = new Set(top.manuallyHiddenBodyIds ?? []);
  for (const id of targets.bodyIds ?? []) hiddenBodies.add(id);
  const hiddenOccs = new Set(top.manuallyHiddenOccurrenceIds ?? []);
  for (const id of targets.occurrenceIds ?? []) hiddenOccs.add(id);
  const updatedTop: DisplayStateIsolationLayer = {
    ...top,
    ...(hiddenBodies.size ? { manuallyHiddenBodyIds: [...hiddenBodies] } : {}),
    ...(hiddenOccs.size ? { manuallyHiddenOccurrenceIds: [...hiddenOccs] } : {}),
  };
  return {
    ...stack,
    layers: [...stack.layers.slice(0, -1), updatedTop],
  };
}

/** Pop the topmost Isolation layer, restoring the exact visibility & appearance of the layer beneath (or base Display State). */
export function popIsolationLayer(stack: DisplayStateIsolationStack): DisplayStateIsolationStack {
  if (!stack.layers.length) return stack;
  return {
    ...stack,
    layers: stack.layers.slice(0, -1),
  };
}

/** Exit all active Isolation layers immediately, returning to the exact base Display State. */
export function exitAllIsolation(stack: DisplayStateIsolationStack): DisplayStateIsolationStack {
  if (!stack.layers.length) return stack;
  return {
    ...stack,
    layers: [],
  };
}

// ---------------------------------------------------------------------------
// Effective Display State Resolution (stable IDs, rename-safe, non-crashing)
// ---------------------------------------------------------------------------

function collectOccurrenceMap(
  instances: readonly PartInstance[] | undefined,
  prefix = '',
  out = new Map<string, PartInstance>(),
  depth = 0,
): Map<string, PartInstance> {
  if (!Array.isArray(instances) || depth > 8) return out;
  for (const inst of instances) {
    if (!inst || typeof inst.id !== 'string' || !inst.id) continue;
    const key = prefix ? `${prefix}/${inst.id}` : inst.id;
    out.set(key, inst);
    if (inst.doc?.instances?.length) {
      collectOccurrenceMap(inst.doc.instances, key, out, depth + 1);
    }
  }
  return out;
}

function collectStableBodyIds(doc: StudioDoc): string[] {
  const ids = new Set<string>();
  for (const key of Object.keys(doc.outputs ?? {})) ids.add(key);
  for (const key of Object.keys(doc.bodies ?? {})) ids.add(key);
  return [...ids];
}

function applyEntrySafe(
  target: { hidden: boolean; color?: string; opacity?: number; ghost?: boolean },
  entry: unknown,
  targetId: string,
  diagnostics: DisplayStateDiagnostic[],
): void {
  if (!record(entry)) {
    diagnostics.push({
      severity: 'warning',
      code: 'INVALID_DISPLAY_STATE_ENTRY',
      targetId,
      message: `Display state entry for "${targetId}" is malformed and was ignored.`,
    });
    return;
  }
  if (entry.hidden !== undefined) {
    if (typeof entry.hidden === 'boolean') target.hidden = entry.hidden;
    else diagnostics.push({ severity: 'warning', code: 'INVALID_DISPLAY_STATE_ENTRY', targetId, message: `Invalid hidden flag on "${targetId}".` });
  }
  if (entry.color !== undefined) {
    if (typeof entry.color === 'string' && HEX_COLOR.test(entry.color)) target.color = entry.color;
    else diagnostics.push({ severity: 'warning', code: 'INVALID_DISPLAY_STATE_ENTRY', targetId, message: `Invalid color "${String(entry.color)}" on "${targetId}".` });
  }
  if (entry.opacity !== undefined) {
    if (finite(entry.opacity) && entry.opacity > 0 && entry.opacity <= 1) target.opacity = entry.opacity;
    else diagnostics.push({ severity: 'warning', code: 'INVALID_DISPLAY_STATE_ENTRY', targetId, message: `Invalid opacity "${String(entry.opacity)}" on "${targetId}".` });
  }
  if (entry.ghost !== undefined) {
    if (typeof entry.ghost === 'boolean') target.ghost = entry.ghost;
    else diagnostics.push({ severity: 'warning', code: 'INVALID_DISPLAY_STATE_ENTRY', targetId, message: `Invalid ghost flag on "${targetId}".` });
  }
}

/**
 * Resolve effective per-body and per-occurrence visibility & appearance from a document's Display States
 * and optional temporary Isolation Stack without mutating `doc`.
 *
 * Guarantees:
 * - Tracked by stable `bodyId` / `occurrenceId` (survives display-name renames)
 * - Newly added bodies/occurrences default to visible (`hidden: false`)
 * - Deleted / nonexistent IDs and malformed refs produce non-crashing diagnostic warnings
 * - Pushing/hiding/popping isolation layers restores the exact prior visibility & appearance state
 */
export function resolveEffectiveDisplayState(
  doc: StudioDoc,
  options: ResolveDisplayStateOptions = {},
): EffectiveDisplayStateResult {
  const diagnostics: DisplayStateDiagnostic[] = [];
  const bodyIds = collectStableBodyIds(doc);
  const occMap = collectOccurrenceMap(doc.instances);

  const bodies: Record<string, { bodyId: string; hidden: boolean; color?: string; opacity?: number; ghost?: boolean }> = {};
  for (const bodyId of bodyIds) {
    const look = doc.bodies?.[bodyId];
    bodies[bodyId] = {
      bodyId,
      hidden: look?.hidden === true,
      ...(look?.color !== undefined ? { color: look.color } : {}),
      ...(look?.opacity !== undefined ? { opacity: look.opacity } : {}),
      ...(look?.ghost !== undefined ? { ghost: look.ghost } : {}),
    };
  }

  const occurrences: Record<string, { occurrenceId: string; hidden: boolean; color?: string; opacity?: number; ghost?: boolean }> = {};
  for (const [occId, inst] of occMap.entries()) {
    occurrences[occId] = {
      occurrenceId: occId,
      hidden: inst.hidden === true,
      ...(inst.opacity !== undefined ? { opacity: inst.opacity } : {}),
      ...(inst.ghost !== undefined ? { ghost: inst.ghost } : {}),
    };
  }

  // Choose target display state ID: explicit option > isolationStack base > config row binding > doc active
  let requestedId: string | undefined = options.displayStateId ?? options.isolationStack?.baseDisplayStateId;
  if (!requestedId && options.configRowId) {
    const table = doc.designTable ?? (doc.configurations && Object.keys(doc.configurations).length ? migrateLegacyConfigurations(doc) : null);
    const row = findConfigurationRow(table, options.configRowId);
    if (!row || !table) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNKNOWN_CONFIGURATION',
        targetId: options.configRowId,
        message: `Configuration "${options.configRowId}" was not found while resolving display state.`,
      });
    } else {
      let inheritedDisplayStateId = row.displayStateId;
      try {
        const resolvedRow = resolveConfigurationRow(table, row.rowId ?? row.id);
        if (resolvedRow) inheritedDisplayStateId = resolvedRow.displayStateId;
      } catch (cause) {
        diagnostics.push({
          severity: 'warning',
          code: 'UNKNOWN_CONFIGURATION',
          targetId: options.configRowId,
          message: cause instanceof Error ? cause.message : String(cause),
        });
      }
      if (inheritedDisplayStateId) {
        requestedId = inheritedDisplayStateId;
      }
    }
  }
  if (!requestedId) requestedId = doc.activeDisplayStateId;

  let activeDisplayStateId: string | null = null;
  if (requestedId) {
    const ds = (doc.displayStates ?? []).find(s => s.id === requestedId);
    if (!ds) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNKNOWN_DISPLAY_STATE',
        targetId: requestedId,
        message: `Display state "${requestedId}" does not exist on this document; using base visibility.`,
      });
    } else {
      activeDisplayStateId = ds.id;
      if (ds.bodies && record(ds.bodies)) {
        for (const [bodyId, entry] of Object.entries(ds.bodies)) {
          if (!Object.hasOwn(bodies, bodyId)) {
            diagnostics.push({
              severity: 'warning',
              code: 'UNKNOWN_BODY_ID',
              targetId: bodyId,
              message: `Display state "${ds.id}" references body "${bodyId}" which no longer exists; ignored safely.`,
            });
            continue;
          }
          applyEntrySafe(bodies[bodyId], entry, bodyId, diagnostics);
        }
      }
      if (ds.occurrences && record(ds.occurrences)) {
        for (const [occId, entry] of Object.entries(ds.occurrences)) {
          if (!Object.hasOwn(occurrences, occId)) {
            diagnostics.push({
              severity: 'warning',
              code: 'UNKNOWN_OCCURRENCE_ID',
              targetId: occId,
              message: `Display state "${ds.id}" references occurrence "${occId}" which no longer exists; ignored safely.`,
            });
            continue;
          }
          applyEntrySafe(occurrences[occId], entry, occId, diagnostics);
        }
      }
    }
  }

  // Apply temporary isolation layers (bottom-to-top) without mutating underlying DisplayState
  const layers = options.isolationStack?.layers ?? [];
  if (layers.length > 0) {
    // Preserve base Display State visibility when a layer has no explicit isolation scope (manual-hide-only layer).
    // The first layer with an explicit isolation scope isolates its listed targets; nested scoped layers intersect.
    let activeVisibleBodies = new Set<string>(Object.keys(bodies).filter(bid => !bodies[bid].hidden));
    let activeVisibleOccs = new Set<string>(Object.keys(occurrences).filter(oid => !occurrences[oid].hidden));
    let hasScopedLayer = false;
    const manuallyHiddenBodies = new Set<string>();
    const manuallyHiddenOccs = new Set<string>();

    for (const layer of layers) {
      const hasExplicitScope = layer.isolatedBodyIds !== undefined || layer.isolatedOccurrenceIds !== undefined;
      if (hasExplicitScope) {
        const nextBodies = new Set<string>();
        for (const bid of layer.isolatedBodyIds ?? []) {
          if (!Object.hasOwn(bodies, bid)) {
            diagnostics.push({
              severity: 'warning',
              code: 'UNKNOWN_BODY_ID',
              targetId: bid,
              message: `Isolation layer "${layer.id}" references unknown body "${bid}"; ignored safely.`,
            });
            continue;
          }
          if ((!hasScopedLayer && !manuallyHiddenBodies.has(bid)) || activeVisibleBodies.has(bid)) nextBodies.add(bid);
        }
        const nextOccs = new Set<string>();
        for (const oid of layer.isolatedOccurrenceIds ?? []) {
          if (!Object.hasOwn(occurrences, oid)) {
            diagnostics.push({
              severity: 'warning',
              code: 'UNKNOWN_OCCURRENCE_ID',
              targetId: oid,
              message: `Isolation layer "${layer.id}" references unknown occurrence "${oid}"; ignored safely.`,
            });
            continue;
          }
          if ((!hasScopedLayer && !manuallyHiddenOccs.has(oid)) || activeVisibleOccs.has(oid)) nextOccs.add(oid);
        }
        activeVisibleBodies = nextBodies;
        activeVisibleOccs = nextOccs;
        hasScopedLayer = true;
      }
      for (const hid of layer.manuallyHiddenBodyIds ?? []) {
        if (!Object.hasOwn(bodies, hid)) {
          diagnostics.push({
            severity: 'warning',
            code: 'UNKNOWN_BODY_ID',
            targetId: hid,
            message: `Isolation layer "${layer.id}" hides unknown body "${hid}"; ignored safely.`,
          });
          continue;
        }
        activeVisibleBodies.delete(hid);
        manuallyHiddenBodies.add(hid);
      }
      for (const hid of layer.manuallyHiddenOccurrenceIds ?? []) {
        if (!Object.hasOwn(occurrences, hid)) {
          diagnostics.push({
            severity: 'warning',
            code: 'UNKNOWN_OCCURRENCE_ID',
            targetId: hid,
            message: `Isolation layer "${layer.id}" hides unknown occurrence "${hid}"; ignored safely.`,
          });
          continue;
        }
        activeVisibleOccs.delete(hid);
        manuallyHiddenOccs.add(hid);
      }
    }

    for (const bid of Object.keys(bodies)) {
      bodies[bid].hidden = !activeVisibleBodies.has(bid);
    }
    for (const oid of Object.keys(occurrences)) {
      occurrences[oid].hidden = !activeVisibleOccs.has(oid);
    }
  }

  return {
    activeDisplayStateId,
    isolationDepth: layers.length,
    bodies,
    occurrences,
    diagnostics,
  };
}
