// Native Part & Assembly Configurations + Design Tables (#3445):
// - Per-configuration parameter/dimension overrides, feature suppression states, material/appearance swaps
// - Assembly occurrence configuration selection, suppression, pose, and BOM part-number propagation
// - Deterministic evaluation and fingerprint-keyed caching across configurations
// - Clean .bcad JSON serialization and Design Table CSV round-trip
import type {
  BodyLook,
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationRow,
  ConfigurationDesignTable,
  InstanceLook,
  ModelNode,
  PartInstance,
  StudioDoc,
} from '../doc/types';
import {
  allocateConfigurationRowId,
  featureId,
  nextConfigurationRowSerial,
  withConfigurationRowIds,
} from '../doc/ids';
import { dimParameterNames, isValidDimExpr, resolveDim } from '../doc/dim';
import { evaluatePart, type EvalResult } from './evaluate';
import { syncParameterDrivenExpressions } from './parameterUsages';

export interface ConfigurationTableValidationIssue {
  readonly code:
    | 'CONFIG_DUPLICATE_ID'
    | 'CONFIG_EMPTY_ID'
    | 'CONFIG_DUPLICATE_ROW_ID'
    | 'CONFIG_RETIRED_ROW_ID'
    | 'CONFIG_UNKNOWN_PARENT'
    | 'CONFIG_INHERITANCE_CYCLE'
    | 'CONFIG_UNKNOWN_DEFAULT'
    | 'CONFIG_UNKNOWN_ACTIVE'
    | 'CONFIG_INVALID_PARAMETER'
    | 'CONFIG_INVALID_EXPRESSION'
    | 'CONFIG_UNKNOWN_FEATURE'
    | 'CONFIG_UNKNOWN_OCCURRENCE'
    | 'CONFIG_UNKNOWN_CHILD_CONFIG';
  readonly configurationId?: string;
  readonly field?: string;
  readonly message: string;
}

export interface ConfigurationTableValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ConfigurationTableValidationIssue[];
}

export interface ResolvedConfigurationRow {
  readonly rowId?: string;
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly partNumber?: string;
  readonly inheritanceChain: readonly string[];
  readonly parameters: Readonly<Record<string, number>>;
  readonly parameterExpressions: Readonly<Record<string, string>>;
  readonly suppressedFeatures: Readonly<Record<string, boolean>>;
  readonly bodyLooks: Readonly<Record<string, ConfigurationAppearanceOverride>>;
  readonly occurrences: Readonly<Record<string, ConfigurationOccurrenceOverride>>;
  readonly displayStateId?: string;
  readonly displayStateIds?: readonly string[];
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

export interface ConfigurationBomLine {
  readonly partNumber: string;
  readonly name: string;
  readonly configurationId: string | null;
  readonly material: string | null;
  readonly qty: number;
  readonly occurrenceIds: readonly string[];
  readonly properties: Readonly<Record<string, string | number | boolean>>;
}

export interface ConfigurationBomSummary {
  readonly rootConfigurationId: string | null;
  readonly rootPartNumber: string | null;
  readonly totalInstances: number;
  readonly lines: readonly ConfigurationBomLine[];
}

export interface ConfigurationEvaluationResult {
  readonly configurationId: string | null;
  readonly fingerprint: string;
  readonly cached: boolean;
  readonly resolvedRow: ResolvedConfigurationRow | null;
  readonly doc: StudioDoc;
  readonly evaluation: EvalResult;
  readonly occurrenceEvaluations: Readonly<Record<string, EvalResult>>;
  readonly bom: ConfigurationBomSummary;
}

export interface EvaluateConfigurationOptions {
  readonly cache?: ConfigurationEvaluationCache;
  readonly evaluate?: (doc: StudioDoc) => EvalResult;
  readonly includeOccurrences?: boolean;
  readonly rootName?: string;
}

export interface ConfigurationCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}

/**
 * Converts legacy parameter-only `doc.configurations` into a first-class `ConfigurationDesignTable`.
 * If `doc.designTable` already exists, returns a shallow clone of it.
 */
export function migrateLegacyConfigurations(doc: StudioDoc): ConfigurationDesignTable {
  if (doc.designTable) {
    return {
      version: 1,
      ...(doc.designTable.nextRowId !== undefined ? { nextRowId: doc.designTable.nextRowId } : {}),
      ...(doc.designTable.retiredRowIds?.length ? { retiredRowIds: [...doc.designTable.retiredRowIds] } : {}),
      ...(doc.designTable.defaultConfigurationId ? { defaultConfigurationId: doc.designTable.defaultConfigurationId } : {}),
      ...(doc.designTable.activeConfigurationId ? { activeConfigurationId: doc.designTable.activeConfigurationId } : {}),
      rows: doc.designTable.rows.map(cfgTableCloneRow),
    };
  }
  const rows: ConfigurationRow[] = [];
  const legacy = doc.configurations ?? {};
  const keys = Object.keys(legacy).sort();
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i];
    rows.push({
      rowId: `cfg_${i + 1}`,
      id,
      name: id,
      parameters: { ...legacy[id] },
    });
  }
  return {
    version: 1,
    nextRowId: rows.length + 1,
    ...(rows.length > 0 ? { defaultConfigurationId: rows[0].id } : {}),
    rows,
  };
}

function cfgTableCloneRow(row: ConfigurationRow): ConfigurationRow {
  const copy: ConfigurationRow = {
    ...(row.rowId !== undefined ? { rowId: row.rowId } : {}),
    id: row.id,
    name: row.name,
  };
  if (row.parentId !== undefined) copy.parentId = row.parentId;
  if (row.description !== undefined) copy.description = row.description;
  if (row.partNumber !== undefined) copy.partNumber = row.partNumber;
  if (row.parameters !== undefined) copy.parameters = { ...row.parameters };
  if (row.parameterExpressions !== undefined) copy.parameterExpressions = { ...row.parameterExpressions };
  if (row.suppressedFeatures !== undefined) copy.suppressedFeatures = { ...row.suppressedFeatures };
  if (row.bodyLooks !== undefined) {
    const looks: Record<string, ConfigurationAppearanceOverride> = {};
    const keys = Object.keys(row.bodyLooks);
    for (let i = 0; i < keys.length; i++) looks[keys[i]] = { ...row.bodyLooks[keys[i]] };
    copy.bodyLooks = looks;
  }
  if (row.occurrences !== undefined) {
    const occs: Record<string, ConfigurationOccurrenceOverride> = {};
    const keys = Object.keys(row.occurrences);
    for (let i = 0; i < keys.length; i++) {
      const o = row.occurrences[keys[i]];
      occs[keys[i]] = {
        ...o,
        ...(o.position ? { position: [o.position[0], o.position[1], o.position[2]] } : {}),
        ...(o.rotation ? { rotation: [o.rotation[0], o.rotation[1], o.rotation[2]] } : {}),
      };
    }
    copy.occurrences = occs;
  }
  if (row.displayStateId !== undefined) copy.displayStateId = row.displayStateId;
  if (row.displayStateIds !== undefined) copy.displayStateIds = [...row.displayStateIds];
  if (row.properties !== undefined) copy.properties = { ...row.properties };
  return copy;
}

function cfgTableResolveEffective(doc: StudioDoc): ConfigurationDesignTable | null {
  if (doc.designTable) return doc.designTable;
  if (doc.configurations && Object.keys(doc.configurations).length > 0) {
    return migrateLegacyConfigurations(doc);
  }
  return null;
}

function cfgTableFindFeatureIdx(nodes: readonly ModelNode[], featureKey: string): number {
  for (let i = 0; i < nodes.length; i++) {
    if (featureId(nodes, i) === featureKey || nodes[i].id === featureKey || String(i) === featureKey) {
      return i;
    }
  }
  return -1;
}

/**
 * Finds a configuration row by immutable `rowId` (priority 1), `id` (priority 2), or `name` (priority 3).
 * Preserves rename stability whenever callers reference `rowId` (#3872).
 */
export function findConfigurationRow(
  table: Pick<ConfigurationDesignTable, 'rows'> | null | undefined,
  selector: string | undefined,
): ConfigurationRow | null {
  if (!table || !selector) return null;
  for (let i = 0; i < table.rows.length; i++) {
    if (table.rows[i].rowId === selector) return table.rows[i];
  }
  for (let i = 0; i < table.rows.length; i++) {
    if (table.rows[i].id === selector) return table.rows[i];
  }
  for (let i = 0; i < table.rows.length; i++) {
    if (table.rows[i].name === selector) return table.rows[i];
  }
  return null;
}

/**
 * Evaluates row-scoped numeric formula expressions (`parameterExpressions`) over `baseScope` using the
 * safe, zero-`eval` `resolveDim` expression engine, supporting cross-parameter dependencies in topological order.
 */
function evaluateRowParameterExpressions(
  baseScope: Readonly<Record<string, number>>,
  expressions: Readonly<Record<string, string>>,
): { readonly ok: true; readonly values: Record<string, number> } | { readonly ok: false; readonly key: string; readonly message: string } {
  const keys = Object.keys(expressions);
  if (keys.length === 0) return { ok: true, values: {} };
  const scope: Record<string, number> = { ...baseScope };
  const resolved: Record<string, number> = {};
  const remaining = new Map<string, string>();
  for (const k of keys) {
    const rawExpr = expressions[k];
    const expr = typeof rawExpr === 'string' ? rawExpr.trim() : '';
    if (!expr || !isValidDimExpr(expr)) {
      return { ok: false, key: k, message: `Invalid formula expression '${String(rawExpr)}' for parameter '${k}'.` };
    }
    remaining.set(k, expr);
  }
  // Iterative topological evaluation so dependent formulas resolve cleanly while cycles fail deterministically
  for (let pass = 0; pass <= keys.length && remaining.size > 0; pass++) {
    let progressed = false;
    for (const [k, expr] of Array.from(remaining.entries())) {
      const deps = dimParameterNames({ expr });
      if (deps.some(d => remaining.has(d))) continue;
      const val = resolveDim({ expr }, scope);
      if (val === null || !Number.isFinite(val)) {
        return { ok: false, key: k, message: `Formula '${expr}' for parameter '${k}' did not evaluate to a finite number.` };
      }
      scope[k] = val;
      resolved[k] = val;
      remaining.delete(k);
      progressed = true;
    }
    if (!progressed) break;
  }
  if (remaining.size > 0) {
    const stuck = Array.from(remaining.keys())[0];
    return {
      ok: false,
      key: stuck,
      message: `Formula '${remaining.get(stuck)}' for parameter '${stuck}' contains a cyclic or unresolved dependency.`,
    };
  }
  return { ok: true, values: resolved };
}

function collectInheritedParameterContext(
  target: ConfigurationRow,
  table: Pick<ConfigurationDesignTable, 'rows'>,
  baseParameters?: Readonly<Record<string, number>>,
): { readonly cycle: boolean; readonly params: Record<string, number>; readonly exprs: Record<string, string> } {
  const chain: ConfigurationRow[] = [];
  const visited = new Set<ConfigurationRow>();
  let curr: ConfigurationRow | null = target;
  while (curr !== null) {
    if (visited.has(curr)) {
      return { cycle: true, params: {}, exprs: {} };
    }
    visited.add(curr);
    chain.push(curr);
    curr = curr.parentId ? findConfigurationRow(table, curr.parentId) : null;
  }
  chain.reverse();
  const params: Record<string, number> = { ...(baseParameters ?? {}) };
  const exprs: Record<string, string> = {};
  for (const r of chain) {
    if (r.parameters) {
      for (const [k, v] of Object.entries(r.parameters)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          params[k] = v;
          delete exprs[k];
        }
      }
    }
    if (r.parameterExpressions) {
      for (const [k, v] of Object.entries(r.parameterExpressions)) {
        exprs[k] = v;
      }
    }
  }
  return { cycle: false, params, exprs };
}

function cfgTableHasCycle(
  startRow: ConfigurationRow,
  table: Pick<ConfigurationDesignTable, 'rows'>,
): boolean {
  const visited = new Set<ConfigurationRow>();
  let curr: ConfigurationRow | null = startRow;
  while (curr !== null) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    curr = curr.parentId ? findConfigurationRow(table, curr.parentId) : null;
  }
  return false;
}

/**
 * Validates a document's `ConfigurationDesignTable` for duplicate IDs / rowIds, retired rowId reuse,
 * inheritance cycles, invalid parameter values / formula expressions, unknown feature keys, and
 * unknown assembly occurrence or child configuration references.
 */
export function validateConfigurationTable(
  doc: StudioDoc,
  table: ConfigurationDesignTable | undefined = doc.designTable,
): ConfigurationTableValidationResult {
  if (!table) return { valid: true, issues: [] };
  const issues: ConfigurationTableValidationIssue[] = [];
  const rowById = new Map<string, ConfigurationRow>();
  const rowByRowId = new Map<string, ConfigurationRow>();
  const retiredSet = new Set<string>(table.retiredRowIds ?? []);

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    if (!row.id || !row.id.trim()) {
      issues.push({ code: 'CONFIG_EMPTY_ID', message: `Configuration row at index ${i} has an empty id.` });
      continue;
    }
    if (rowById.has(row.id)) {
      issues.push({
        code: 'CONFIG_DUPLICATE_ID',
        configurationId: row.id,
        message: `Duplicate configuration id '${row.id}'.`,
      });
      continue;
    }
    rowById.set(row.id, row);

    if (row.rowId !== undefined) {
      if (!row.rowId.trim()) {
        issues.push({
          code: 'CONFIG_EMPTY_ID',
          configurationId: row.id,
          field: 'rowId',
          message: `Configuration '${row.id}' has an empty rowId.`,
        });
      } else if (retiredSet.has(row.rowId)) {
        issues.push({
          code: 'CONFIG_RETIRED_ROW_ID',
          configurationId: row.id,
          field: 'rowId',
          message: `Configuration '${row.id}' reuses retired rowId '${row.rowId}'.`,
        });
      } else if (rowByRowId.has(row.rowId)) {
        issues.push({
          code: 'CONFIG_DUPLICATE_ROW_ID',
          configurationId: row.id,
          field: 'rowId',
          message: `Duplicate configuration rowId '${row.rowId}'.`,
        });
      } else {
        rowByRowId.set(row.rowId, row);
      }
    }
  }

  if (table.defaultConfigurationId && !findConfigurationRow(table, table.defaultConfigurationId)) {
    issues.push({
      code: 'CONFIG_UNKNOWN_DEFAULT',
      configurationId: table.defaultConfigurationId,
      message: `Default configuration '${table.defaultConfigurationId}' does not exist in design table.`,
    });
  }
  if (table.activeConfigurationId && !findConfigurationRow(table, table.activeConfigurationId)) {
    issues.push({
      code: 'CONFIG_UNKNOWN_ACTIVE',
      configurationId: table.activeConfigurationId,
      message: `Active configuration '${table.activeConfigurationId}' does not exist in design table.`,
    });
  }

  const instanceById = new Map<string, PartInstance>();
  const instances = doc.instances ?? [];
  for (let i = 0; i < instances.length; i++) {
    instanceById.set(instances[i].id, instances[i]);
  }

  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    if (row.parentId !== undefined) {
      if (!findConfigurationRow(table, row.parentId)) {
        issues.push({
          code: 'CONFIG_UNKNOWN_PARENT',
          configurationId: row.id,
          field: 'parentId',
          message: `Configuration '${row.id}' references unknown parent '${row.parentId}'.`,
        });
      } else if (cfgTableHasCycle(row, table)) {
        issues.push({
          code: 'CONFIG_INHERITANCE_CYCLE',
          configurationId: row.id,
          field: 'parentId',
          message: `Configuration '${row.id}' participates in a parentId inheritance cycle.`,
        });
      }
    }

    if (row.parameters) {
      const pKeys = Object.keys(row.parameters);
      for (let j = 0; j < pKeys.length; j++) {
        const k = pKeys[j];
        const val = row.parameters[k];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          issues.push({
            code: 'CONFIG_INVALID_PARAMETER',
            configurationId: row.id,
            field: `parameters.${k}`,
            message: `Parameter override '${k}' in configuration '${row.id}' must be a finite number.`,
          });
        }
      }
    }

    if ((row.parameterExpressions && Object.keys(row.parameterExpressions).length > 0) || row.parentId !== undefined) {
      const inherited = collectInheritedParameterContext(row, table, doc.parameters);
      if (!inherited.cycle && Object.keys(inherited.exprs).length > 0) {
        const evalRes = evaluateRowParameterExpressions(inherited.params, inherited.exprs);
        if (!evalRes.ok) {
          issues.push({
            code: 'CONFIG_INVALID_EXPRESSION',
            configurationId: row.id,
            field: `parameterExpressions.${evalRes.key}`,
            message: `Configuration '${row.id}': ${evalRes.message}`,
          });
        }
      }
    }

    if (row.suppressedFeatures) {
      const fKeys = Object.keys(row.suppressedFeatures);
      for (let j = 0; j < fKeys.length; j++) {
        const fk = fKeys[j];
        if (cfgTableFindFeatureIdx(doc.nodes, fk) < 0) {
          issues.push({
            code: 'CONFIG_UNKNOWN_FEATURE',
            configurationId: row.id,
            field: `suppressedFeatures.${fk}`,
            message: `Configuration '${row.id}' targets unknown feature '${fk}'.`,
          });
        }
      }
    }

    if (row.occurrences) {
      const occKeys = Object.keys(row.occurrences);
      for (let j = 0; j < occKeys.length; j++) {
        const oid = occKeys[j];
        const inst = instanceById.get(oid);
        if (!inst) {
          issues.push({
            code: 'CONFIG_UNKNOWN_OCCURRENCE',
            configurationId: row.id,
            field: `occurrences.${oid}`,
            message: `Configuration '${row.id}' targets unknown assembly occurrence '${oid}'.`,
          });
          continue;
        }
        const occ = row.occurrences[oid];
        const childSelector = occ.configurationRowId ?? occ.configuration;
        if (childSelector !== undefined) {
          const childTable = cfgTableResolveEffective(inst.doc);
          const found = findConfigurationRow(childTable, childSelector) !== null;
          if (!found) {
            issues.push({
              code: 'CONFIG_UNKNOWN_CHILD_CONFIG',
              configurationId: row.id,
              field: occ.configurationRowId !== undefined ? `occurrences.${oid}.configurationRowId` : `occurrences.${oid}.configuration`,
              message: `Occurrence '${oid}' selects unknown configuration '${childSelector}'.`,
            });
          }
        }
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Resolves a configuration row by immutable `rowId`, `id`, or `name`, merging all inherited parent rows
 * from root ancestor down to child and evaluating any `parameterExpressions` against `baseParameters`.
 */
export function resolveConfigurationRow(
  table: ConfigurationDesignTable,
  configId: string,
  baseParameters?: Readonly<Record<string, number>>,
): ResolvedConfigurationRow | null {
  const target = findConfigurationRow(table, configId);
  if (!target) return null;

  const chain: ConfigurationRow[] = [];
  const visited = new Set<ConfigurationRow>();
  let curr: ConfigurationRow | null = target;
  while (curr) {
    if (visited.has(curr)) {
      throw new Error(`Configuration inheritance cycle detected at '${curr.id}'.`);
    }
    visited.add(curr);
    chain.push(curr);
    curr = curr.parentId ? findConfigurationRow(table, curr.parentId) : null;
  }
  chain.reverse();

  const parameters: Record<string, number> = {};
  const parameterExpressions: Record<string, string> = {};
  const suppressedFeatures: Record<string, boolean> = {};
  const bodyLooks: Record<string, ConfigurationAppearanceOverride> = {};
  const occurrences: Record<string, ConfigurationOccurrenceOverride> = {};
  const properties: Record<string, string | number | boolean> = {};
  let description: string | undefined;
  let partNumber: string | undefined;
  let displayStateId: string | undefined;
  let displayStateIds: string[] | undefined;

  for (let i = 0; i < chain.length; i++) {
    const row = chain[i];
    if (row.description !== undefined) description = row.description;
    if (row.partNumber !== undefined) partNumber = row.partNumber;
    if (row.displayStateId !== undefined) displayStateId = row.displayStateId;
    if (row.displayStateIds !== undefined) displayStateIds = [...row.displayStateIds];
    if (row.parameters) {
      const pKeys = Object.keys(row.parameters);
      for (let j = 0; j < pKeys.length; j++) {
        const pk = pKeys[j];
        parameters[pk] = row.parameters[pk];
        delete parameterExpressions[pk];
      }
    }
    if (row.parameterExpressions) Object.assign(parameterExpressions, row.parameterExpressions);
    if (row.suppressedFeatures) Object.assign(suppressedFeatures, row.suppressedFeatures);
    if (row.bodyLooks) {
      const wildcard = row.bodyLooks['*'];
      if (wildcard) {
        const existingKeys = Object.keys(bodyLooks);
        for (let j = 0; j < existingKeys.length; j++) {
          const ek = existingKeys[j];
          bodyLooks[ek] = { ...bodyLooks[ek], ...wildcard };
        }
      }
      const bKeys = Object.keys(row.bodyLooks);
      for (let j = 0; j < bKeys.length; j++) {
        const bk = bKeys[j];
        bodyLooks[bk] = { ...(bodyLooks[bk] ?? {}), ...row.bodyLooks[bk] };
      }
    }
    if (row.occurrences) {
      const oKeys = Object.keys(row.occurrences);
      for (let j = 0; j < oKeys.length; j++) {
        const ok = oKeys[j];
        occurrences[ok] = { ...(occurrences[ok] ?? {}), ...row.occurrences[ok] };
      }
    }
    if (row.properties) Object.assign(properties, row.properties);
  }

  if (Object.keys(parameterExpressions).length > 0) {
    const evaluated = evaluateRowParameterExpressions(
      { ...(baseParameters ?? {}), ...parameters },
      parameterExpressions,
    );
    if (!evaluated.ok) {
      throw new Error(`Configuration '${target.id}': ${evaluated.message}`);
    }
    Object.assign(parameters, evaluated.values);
  }

  return {
    ...(target.rowId !== undefined ? { rowId: target.rowId } : {}),
    id: target.id,
    name: target.name,
    ...(description !== undefined ? { description } : {}),
    ...(partNumber !== undefined ? { partNumber } : {}),
    inheritanceChain: chain.map(r => r.id),
    parameters,
    parameterExpressions,
    suppressedFeatures,
    bodyLooks,
    occurrences,
    ...(displayStateId !== undefined ? { displayStateId } : {}),
    ...(displayStateIds !== undefined ? { displayStateIds } : {}),
    properties,
  };
}

function cfgTableApplyBodyLook(
  base: BodyLook | undefined,
  override: ConfigurationAppearanceOverride,
): BodyLook {
  const next: BodyLook = { ...(base ?? {}) };
  if (override.material !== undefined) next.material = override.material;
  if (override.color !== undefined) next.color = override.color;
  if (override.opacity !== undefined) next.opacity = override.opacity;
  if (override.hidden !== undefined) next.hidden = override.hidden;
  if (override.ghost !== undefined) next.ghost = override.ghost;
  return next;
}

function cfgTableApplyInstanceLook(
  base: InstanceLook | undefined,
  material: string | undefined,
  color: string | undefined,
): InstanceLook {
  const next: InstanceLook = { ...(base ?? {}) };
  if (material !== undefined) next.material = material;
  if (color !== undefined) next.color = color;
  return next;
}

function cfgTableActiveId(doc: StudioDoc, explicitConfigId?: string): string | null {
  if (explicitConfigId !== undefined) return explicitConfigId;
  const table = cfgTableResolveEffective(doc);
  if (!table) return null;
  return table.activeConfigurationId ?? table.defaultConfigurationId ?? null;
}

/**
 * Purely materializes a `StudioDoc` for a given configuration ID without mutating the master document.
 * Applies dimension/parameter overrides, feature suppression states, body material/appearance swaps,
 * and recursively resolves per-occurrence assembly configurations and part numbers.
 */
export function applyConfigurationToDoc(
  master: StudioDoc,
  configId?: string,
): { readonly doc: StudioDoc; readonly resolvedRow: ResolvedConfigurationRow | null } {
  const table = cfgTableResolveEffective(master);
  const targetId = cfgTableActiveId(master, configId);
  if (!table || !targetId) {
    if (!master.instances?.length) {
      return { doc: master, resolvedRow: null };
    }
    const nextInstances: PartInstance[] = [];
    let changed = false;
    for (let i = 0; i < master.instances.length; i++) {
      const inst = master.instances[i];
      const instSelector = inst.configurationRowId ?? inst.configuration;
      if (instSelector) {
        const child = applyConfigurationToDoc(inst.doc, instSelector);
        nextInstances.push({
          ...inst,
          doc: child.doc,
          ...(child.resolvedRow?.rowId ? { configurationRowId: child.resolvedRow.rowId } : {}),
          ...(child.resolvedRow?.partNumber && !inst.partNumber ? { partNumber: child.resolvedRow.partNumber } : {}),
        });
        changed = true;
      } else {
        nextInstances.push(inst);
      }
    }
    return {
      doc: changed ? { ...master, instances: nextInstances } : master,
      resolvedRow: null,
    };
  }

  const resolved = resolveConfigurationRow(table, targetId, master.parameters);
  if (!resolved) {
    throw new Error(`Unknown configuration '${targetId}'. Available: ${table.rows.map(r => r.id).join(', ')}`);
  }

  const nextParameters: Record<string, number> = { ...master.parameters, ...resolved.parameters };

  const suppressedByIndex = new Map<number, boolean>();
  const fKeys = Object.keys(resolved.suppressedFeatures);
  for (let i = 0; i < fKeys.length; i++) {
    const idx = cfgTableFindFeatureIdx(master.nodes, fKeys[i]);
    if (idx >= 0) suppressedByIndex.set(idx, resolved.suppressedFeatures[fKeys[i]]);
  }
  const nextNodes: ModelNode[] = master.nodes.map((node, index) => {
    if (!suppressedByIndex.has(index)) return node;
    const shouldSuppress = suppressedByIndex.get(index)!;
    const copy: ModelNode = { ...node };
    if (shouldSuppress) copy.suppressed = true;
    else delete copy.suppressed;
    return copy;
  });

  let nextBodies: Record<string, BodyLook> | undefined = master.bodies ? { ...master.bodies } : undefined;
  const lookKeys = Object.keys(resolved.bodyLooks);
  if (lookKeys.length > 0) {
    if (!nextBodies) nextBodies = {};
    const wildcard = resolved.bodyLooks['*'];
    if (wildcard) {
      const existingKeys = new Set<string>([...Object.keys(nextBodies), ...Object.keys(master.outputs)]);
      if (existingKeys.size === 0) existingKeys.add('default');
      for (const bk of existingKeys) {
        nextBodies[bk] = cfgTableApplyBodyLook(nextBodies[bk], wildcard);
      }
    }
    for (let i = 0; i < lookKeys.length; i++) {
      const bk = lookKeys[i];
      if (bk === '*') continue;
      nextBodies[bk] = cfgTableApplyBodyLook(nextBodies[bk], resolved.bodyLooks[bk]);
    }
  }

  let nextInstances: PartInstance[] | undefined;
  if (master.instances) {
    nextInstances = [];
    for (let i = 0; i < master.instances.length; i++) {
      const inst: PartInstance = master.instances[i];
      const occOverride: ConfigurationOccurrenceOverride | undefined = resolved.occurrences[inst.id];
      if (occOverride?.suppressed) continue;

      const selectedChildConfig: string | undefined =
        occOverride?.configurationRowId ?? occOverride?.configuration ?? inst.configurationRowId ?? inst.configuration;
      const childApplied: { readonly doc: StudioDoc; readonly resolvedRow: ResolvedConfigurationRow | null } = selectedChildConfig
        ? applyConfigurationToDoc(inst.doc, selectedChildConfig)
        : { doc: inst.doc, resolvedRow: null };

      let nextLooks = inst.looks ? { ...inst.looks } : undefined;
      if (occOverride?.material !== undefined || occOverride?.color !== undefined) {
        if (!nextLooks) nextLooks = {};
        const targetKeys: string[] = Object.keys(childApplied.doc.outputs);
        const bodyKey = targetKeys.length > 0 ? targetKeys[0] : 'default';
        nextLooks[bodyKey] = cfgTableApplyInstanceLook(
          nextLooks[bodyKey],
          occOverride.material,
          occOverride.color,
        );
      }

      const resolvedPartNumber = occOverride?.partNumber ?? inst.partNumber ?? childApplied.resolvedRow?.partNumber;
      const resolvedChildRowId = childApplied.resolvedRow?.rowId ?? occOverride?.configurationRowId ?? inst.configurationRowId;
      const resolvedChildConfigId = childApplied.resolvedRow?.id ?? occOverride?.configuration ?? inst.configuration;

      nextInstances.push({
        ...inst,
        doc: childApplied.doc,
        ...(resolvedChildRowId !== undefined ? { configurationRowId: resolvedChildRowId } : {}),
        ...(resolvedChildConfigId !== undefined ? { configuration: resolvedChildConfigId } : {}),
        ...(resolvedPartNumber !== undefined ? { partNumber: resolvedPartNumber } : {}),
        ...(occOverride?.hidden !== undefined ? { hidden: occOverride.hidden } : {}),
        ...(occOverride?.position ? { position: [occOverride.position[0], occOverride.position[1], occOverride.position[2]] } : {}),
        ...(occOverride?.rotation ? { rotation: [occOverride.rotation[0], occOverride.rotation[1], occOverride.rotation[2]] } : {}),
        ...(nextLooks ? { looks: nextLooks } : {}),
      });
    }
  }

  const nextOutputs: Record<string, { node: number; side: StudioDoc['outputs'][string]['side'] }> = {};
  const outKeys = Object.keys(master.outputs);
  for (let i = 0; i < outKeys.length; i++) {
    const ok = outKeys[i];
    let ref = master.outputs[ok];
    let guard = 0;
    while (guard < nextNodes.length && nextNodes[ref.node]?.suppressed) {
      const candidate = nextNodes[ref.node] as { parent?: { node: number; side: StudioDoc['outputs'][string]['side'] } };
      if (!candidate.parent) break;
      ref = candidate.parent;
      guard++;
    }
    nextOutputs[ok] = ref;
  }

  const nextDesignTable: ConfigurationDesignTable = {
    ...table,
    activeConfigurationId: resolved.id,
  };

  const materialized: StudioDoc = syncParameterDrivenExpressions({
    ...master,
    parameters: nextParameters,
    nodes: nextNodes,
    outputs: nextOutputs,
    designTable: nextDesignTable,
    ...(nextBodies ? { bodies: nextBodies } : {}),
    ...(nextInstances ? { instances: nextInstances } : {}),
  });

  return { doc: materialized, resolvedRow: resolved };
}

function cfgTableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) parts.push(cfgTableCanonicalJson(value[i]));
    return `[${parts.join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (obj[k] === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${cfgTableCanonicalJson(obj[k])}`);
  }
  return `{${parts.join(',')}}`;
}

function cfgTableFnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Computes a deterministic canonical fingerprint for a document and target configuration ID.
 */
export function configurationFingerprint(doc: StudioDoc, configId?: string): string {
  const effectiveId = cfgTableActiveId(doc, configId);
  const payload = {
    configId: effectiveId,
    parameters: doc.parameters,
    parameterExpressions: doc.parameterExpressions,
    nodes: doc.nodes,
    outputs: doc.outputs,
    bodies: doc.bodies,
    designTable: doc.designTable,
    configurations: doc.configurations,
    instances: doc.instances?.map(i => ({
      id: i.id,
      name: i.name,
      configuration: i.configuration,
      partNumber: i.partNumber,
      position: i.position,
      rotation: i.rotation,
      hidden: i.hidden,
      doc: {
        parameters: i.doc.parameters,
        nodes: i.doc.nodes,
        outputs: i.doc.outputs,
        bodies: i.doc.bodies,
        designTable: i.doc.designTable,
      },
    })),
  };
  return `cfg_${cfgTableFnv1aHex(cfgTableCanonicalJson(payload))}`;
}

function cfgTableDocMaterial(doc: StudioDoc): string | null {
  if (!doc.bodies) return null;
  const keys = Object.keys(doc.bodies).sort();
  for (let i = 0; i < keys.length; i++) {
    const mat = doc.bodies[keys[i]]?.material;
    if (mat) return mat;
  }
  return null;
}

function cfgTableInstMaterial(inst: PartInstance): string | null {
  if (inst.looks) {
    const keys = Object.keys(inst.looks).sort();
    for (let i = 0; i < keys.length; i++) {
      const mat = inst.looks[keys[i]]?.material;
      if (mat) return mat;
    }
  }
  return cfgTableDocMaterial(inst.doc);
}

interface MutableBomAccum {
  partNumber: string;
  name: string;
  configurationId: string | null;
  material: string | null;
  qty: number;
  occurrenceIds: string[];
  properties: Record<string, string | number | boolean>;
}

function cfgTableCollectBom(
  instances: readonly PartInstance[],
  prefix: string,
  bucket: Map<string, MutableBomAccum>,
): number {
  let count = 0;
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    if (inst.hidden) continue;
    const occPath = prefix ? `${prefix}/${inst.id}` : inst.id;
    count++;

    const childTable = cfgTableResolveEffective(inst.doc);
    const childConfigSelector = inst.configurationRowId ?? inst.configuration ?? childTable?.activeConfigurationId ?? childTable?.defaultConfigurationId ?? null;
    const childRow = childTable && childConfigSelector ? resolveConfigurationRow(childTable, childConfigSelector, inst.doc.parameters) : null;
    const childConfigId = childRow?.id ?? childConfigSelector;
    const partNumber = inst.partNumber ?? childRow?.partNumber ?? `${inst.name}${childConfigId ? `-${childConfigId}` : ''}`;
    const material = cfgTableInstMaterial(inst);
    const props: Record<string, string | number | boolean> = { ...(childRow?.properties ?? {}) };
    const key = `${partNumber}|${inst.name}|${childConfigId ?? ''}|${material ?? ''}`;

    const existing = bucket.get(key);
    if (existing) {
      existing.qty++;
      existing.occurrenceIds.push(occPath);
    } else {
      bucket.set(key, {
        partNumber,
        name: inst.name,
        configurationId: childConfigId,
        material,
        qty: 1,
        occurrenceIds: [occPath],
        properties: props,
      });
    }

    if (inst.doc.instances?.length) {
      count += cfgTableCollectBom(inst.doc.instances, occPath, bucket);
    }
  }
  return count;
}

/**
 * Builds a deterministic configuration-aware BOM with part-number propagation and quantity roll-up
 * across the root part and all active assembly occurrences.
 */
export function buildConfigurationBom(
  master: StudioDoc,
  configId?: string,
  rootName = 'Part',
): ConfigurationBomSummary {
  const { doc, resolvedRow } = applyConfigurationToDoc(master, configId);
  const rootConfigurationId = resolvedRow?.id ?? cfgTableActiveId(master, configId);
  const rootPartNumber = resolvedRow?.partNumber ?? (rootConfigurationId ? `${rootName}-${rootConfigurationId}` : null);

  const bucket = new Map<string, MutableBomAccum>();
  let totalInstances = 0;

  if (doc.instances && doc.instances.length > 0) {
    totalInstances = cfgTableCollectBom(doc.instances, '', bucket);
  } else {
    totalInstances = 1;
    const mat = cfgTableDocMaterial(doc);
    const pn = rootPartNumber ?? rootName;
    bucket.set(pn, {
      partNumber: pn,
      name: rootName,
      configurationId: rootConfigurationId,
      material: mat,
      qty: 1,
      occurrenceIds: ['base'],
      properties: { ...(resolvedRow?.properties ?? {}) },
    });
  }

  const lines: ConfigurationBomLine[] = Array.from(bucket.values())
    .sort((a, b) => a.partNumber.localeCompare(b.partNumber) || a.name.localeCompare(b.name))
    .map(item => ({
      partNumber: item.partNumber,
      name: item.name,
      configurationId: item.configurationId,
      material: item.material,
      qty: item.qty,
      occurrenceIds: item.occurrenceIds,
      properties: item.properties,
    }));

  return {
    rootConfigurationId,
    rootPartNumber,
    totalInstances,
    lines,
  };
}

/**
 * Deterministic fingerprint-keyed evaluation cache across part and assembly configurations.
 */
export class ConfigurationEvaluationCache {
  private readonly entries = new Map<string, ConfigurationEvaluationResult>();
  private readonly maxEntries: number;
  private hits = 0;
  private misses = 0;

  constructor(maxEntries = 128) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  has(fingerprint: string): boolean {
    return this.entries.has(fingerprint);
  }

  get(fingerprint: string): ConfigurationEvaluationResult | undefined {
    const found = this.entries.get(fingerprint);
    if (!found) return undefined;
    this.entries.delete(fingerprint);
    this.entries.set(fingerprint, found);
    this.hits++;
    return { ...found, cached: true };
  }

  set(fingerprint: string, result: ConfigurationEvaluationResult): void {
    if (this.entries.has(fingerprint)) {
      this.entries.delete(fingerprint);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(fingerprint, { ...result, cached: false });
  }

  recordMiss(): void {
    this.misses++;
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }

  stats(): ConfigurationCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.entries.size,
    };
  }
}

/**
 * Deterministically evaluates a document for a specific configuration ID (and optionally its
 * assembly occurrences), using the provided `ConfigurationEvaluationCache` when supplied.
 */
export function evaluateConfiguration(
  master: StudioDoc,
  configId?: string,
  options: EvaluateConfigurationOptions = {},
): ConfigurationEvaluationResult {
  const fingerprint = configurationFingerprint(master, configId);
  if (options.cache) {
    const hit = options.cache.get(fingerprint);
    if (hit) return hit;
    options.cache.recordMiss();
  }

  const evalFn = options.evaluate ?? ((d: StudioDoc) => evaluatePart(d, 0));
  const { doc, resolvedRow } = applyConfigurationToDoc(master, configId);
  const evaluation = evalFn(doc);
  const occurrenceEvaluations: Record<string, EvalResult> = {};
  if (options.includeOccurrences !== false && doc.instances) {
    for (let i = 0; i < doc.instances.length; i++) {
      const inst = doc.instances[i];
      if (inst.hidden) continue;
      occurrenceEvaluations[inst.id] = evalFn(inst.doc);
    }
  }
  const bom = buildConfigurationBom(master, configId, options.rootName ?? 'Part');

  const result: ConfigurationEvaluationResult = {
    configurationId: resolvedRow?.id ?? cfgTableActiveId(master, configId),
    fingerprint,
    cached: false,
    resolvedRow,
    doc,
    evaluation,
    occurrenceEvaluations,
    bom,
  };

  if (options.cache) {
    options.cache.set(fingerprint, result);
  }
  return result;
}

/**
 * Evaluates every configuration row in a document's Design Table deterministically.
 */
export function evaluateAllConfigurations(
  master: StudioDoc,
  options: EvaluateConfigurationOptions = {},
): readonly ConfigurationEvaluationResult[] {
  const table = cfgTableResolveEffective(master);
  if (!table || table.rows.length === 0) {
    return [evaluateConfiguration(master, undefined, options)];
  }
  const results: ConfigurationEvaluationResult[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    results.push(evaluateConfiguration(master, table.rows[i].id, options));
  }
  return results;
}

/**
 * Clean canonical `.bcad` JSON serialization for a `ConfigurationDesignTable`.
 */
export function serializeConfigurationTableBcad(table: ConfigurationDesignTable): string {
  const normalized: ConfigurationDesignTable = {
    version: 1,
    ...(table.nextRowId !== undefined ? { nextRowId: table.nextRowId } : {}),
    ...(table.retiredRowIds?.length ? { retiredRowIds: [...table.retiredRowIds] } : {}),
    ...(table.defaultConfigurationId ? { defaultConfigurationId: table.defaultConfigurationId } : {}),
    ...(table.activeConfigurationId ? { activeConfigurationId: table.activeConfigurationId } : {}),
    rows: table.rows.map(cfgTableCloneRow),
  };
  return JSON.stringify(normalized, null, 2);
}

/**
 * Parses and validates a `.bcad` JSON `ConfigurationDesignTable` payload.
 */
export function parseConfigurationTableBcad(raw: string): ConfigurationDesignTable {
  const parsed = JSON.parse(raw) as Partial<ConfigurationDesignTable> | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1 || !Array.isArray(parsed.rows)) {
    throw new Error('Invalid .bcad ConfigurationDesignTable payload: expected { version: 1, rows: [...] }.');
  }
  const rows: ConfigurationRow[] = [];
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i] as unknown as Record<string, unknown> | null;
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.id !== 'string' || !r.id.trim()) {
      throw new Error(`Invalid ConfigurationDesignTable row at index ${i}: missing non-empty string 'id'.`);
    }
    if (r.rowId !== undefined && (typeof r.rowId !== 'string' || !r.rowId.trim())) {
      throw new Error(`Invalid ConfigurationDesignTable row '${r.id}' at index ${i}: 'rowId' must be a non-empty string.`);
    }
    if (r.parameters !== undefined) {
      if (!r.parameters || typeof r.parameters !== 'object' || Array.isArray(r.parameters)) {
        throw new Error(`Invalid ConfigurationDesignTable row '${r.id}': 'parameters' must be a record of finite numbers.`);
      }
      for (const [k, v] of Object.entries(r.parameters as Record<string, unknown>)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new Error(`Invalid ConfigurationDesignTable row '${r.id}': parameter '${k}' must be a finite number.`);
        }
      }
    }
    if (r.parameterExpressions !== undefined) {
      if (!r.parameterExpressions || typeof r.parameterExpressions !== 'object' || Array.isArray(r.parameterExpressions)) {
        throw new Error(`Invalid ConfigurationDesignTable row '${r.id}': 'parameterExpressions' must be a record of strings.`);
      }
      for (const [k, v] of Object.entries(r.parameterExpressions as Record<string, unknown>)) {
        if (typeof v !== 'string' || !v.trim()) {
          throw new Error(`Invalid ConfigurationDesignTable row '${r.id}': parameterExpression '${k}' must be a non-empty string.`);
        }
      }
    }
    if (r.suppressedFeatures !== undefined) {
      if (!r.suppressedFeatures || typeof r.suppressedFeatures !== 'object' || Array.isArray(r.suppressedFeatures)) {
        throw new Error(`Invalid ConfigurationDesignTable row '${r.id}': 'suppressedFeatures' must be a record of booleans.`);
      }
      for (const [k, v] of Object.entries(r.suppressedFeatures as Record<string, unknown>)) {
        if (typeof v !== 'boolean') {
          throw new Error(`Invalid ConfigurationDesignTable row '${r.id}': suppressedFeatures['${k}'] must be a boolean.`);
        }
      }
    }
    const typed = r as unknown as ConfigurationRow;
    rows.push(cfgTableCloneRow({ ...typed, name: typeof typed.name === 'string' && typed.name.trim() ? typed.name : typed.id }));
  }
  const retiredRowIds = Array.isArray(parsed.retiredRowIds)
    ? parsed.retiredRowIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : undefined;
  return {
    version: 1,
    ...(typeof parsed.nextRowId === 'number' && Number.isInteger(parsed.nextRowId) && parsed.nextRowId >= 1
      ? { nextRowId: parsed.nextRowId }
      : {}),
    ...(retiredRowIds && retiredRowIds.length > 0 ? { retiredRowIds } : {}),
    ...(typeof parsed.defaultConfigurationId === 'string' ? { defaultConfigurationId: parsed.defaultConfigurationId } : {}),
    ...(typeof parsed.activeConfigurationId === 'string' ? { activeConfigurationId: parsed.activeConfigurationId } : {}),
    rows,
  };
}

/**
 * Adds a new configuration row to `doc.designTable`, allocating a fresh, never-reused immutable `rowId` (`cfg_<k>`).
 */
export function addConfigurationRow(
  doc: StudioDoc,
  row: Omit<ConfigurationRow, 'rowId'>,
): { readonly doc: StudioDoc; readonly rowId: string; readonly row: ConfigurationRow } {
  const trimmedId = row.id.trim();
  if (!trimmedId) {
    throw new Error('Configuration row id must be a non-empty string.');
  }
  const baseTable = withConfigurationRowIds(doc.designTable ?? migrateLegacyConfigurations(doc));
  if (baseTable.rows.some(r => r.id === trimmedId)) {
    throw new Error(`Configuration row with id '${trimmedId}' already exists.`);
  }
  const { rowId, nextRowId } = allocateConfigurationRowId(baseTable);
  const created: ConfigurationRow = cfgTableCloneRow({
    ...row,
    rowId,
    id: trimmedId,
    name: row.name.trim() || trimmedId,
  });
  const nextTable: ConfigurationDesignTable = {
    ...baseTable,
    nextRowId,
    rows: [...baseTable.rows, created],
    ...(baseTable.defaultConfigurationId ? {} : { defaultConfigurationId: created.id }),
  };
  return { doc: { ...doc, designTable: nextTable }, rowId, row: created };
}

function materializeDeletedParentIntoChild(
  parent: ConfigurationRow,
  child: ConfigurationRow,
  promotedParentId: string | undefined,
): ConfigurationRow {
  const mergedParameters: Record<string, number> = { ...(parent.parameters ?? {}) };
  const mergedExpressions: Record<string, string> = { ...(parent.parameterExpressions ?? {}) };
  if (child.parameters) {
    for (const [k, v] of Object.entries(child.parameters)) {
      mergedParameters[k] = v;
      delete mergedExpressions[k];
    }
  }
  if (child.parameterExpressions) {
    for (const [k, v] of Object.entries(child.parameterExpressions)) {
      mergedExpressions[k] = v;
      if (!child.parameters || !Object.hasOwn(child.parameters, k)) {
        delete mergedParameters[k];
      }
    }
  }

  const mergedSuppressed: Record<string, boolean> = {
    ...(parent.suppressedFeatures ?? {}),
    ...(child.suppressedFeatures ?? {}),
  };

  let mergedBodyLooks: Record<string, ConfigurationAppearanceOverride> | undefined;
  if (parent.bodyLooks || child.bodyLooks) {
    const looks: Record<string, ConfigurationAppearanceOverride> = {};
    if (parent.bodyLooks) {
      for (const [bk, ov] of Object.entries(parent.bodyLooks)) {
        looks[bk] = { ...ov };
      }
    }
    if (child.bodyLooks) {
      const wildcard = child.bodyLooks['*'];
      if (wildcard) {
        for (const ek of Object.keys(looks)) {
          looks[ek] = { ...looks[ek], ...wildcard };
        }
      }
      for (const [bk, ov] of Object.entries(child.bodyLooks)) {
        looks[bk] = { ...(looks[bk] ?? {}), ...ov };
      }
    }
    if (Object.keys(looks).length > 0) mergedBodyLooks = looks;
  }

  let mergedOccurrences: Record<string, ConfigurationOccurrenceOverride> | undefined;
  if (parent.occurrences || child.occurrences) {
    const occs: Record<string, ConfigurationOccurrenceOverride> = {};
    if (parent.occurrences) {
      for (const [ok, ov] of Object.entries(parent.occurrences)) {
        occs[ok] = { ...ov };
      }
    }
    if (child.occurrences) {
      for (const [ok, ov] of Object.entries(child.occurrences)) {
        occs[ok] = { ...(occs[ok] ?? {}), ...ov };
      }
    }
    if (Object.keys(occs).length > 0) mergedOccurrences = occs;
  }

  const mergedProperties: Record<string, string | number | boolean> = {
    ...(parent.properties ?? {}),
    ...(child.properties ?? {}),
  };
  const description = child.description ?? parent.description;
  const partNumber = child.partNumber ?? parent.partNumber;

  return {
    ...(child.rowId !== undefined ? { rowId: child.rowId } : {}),
    id: child.id,
    name: child.name,
    ...(description !== undefined ? { description } : {}),
    ...(partNumber !== undefined ? { partNumber } : {}),
    ...(promotedParentId !== undefined ? { parentId: promotedParentId } : {}),
    ...(Object.keys(mergedParameters).length > 0 ? { parameters: mergedParameters } : {}),
    ...(Object.keys(mergedExpressions).length > 0 ? { parameterExpressions: mergedExpressions } : {}),
    ...(Object.keys(mergedSuppressed).length > 0 ? { suppressedFeatures: mergedSuppressed } : {}),
    ...(mergedBodyLooks ? { bodyLooks: mergedBodyLooks } : {}),
    ...(mergedOccurrences ? { occurrences: mergedOccurrences } : {}),
    ...(Object.keys(mergedProperties).length > 0 ? { properties: mergedProperties } : {}),
  };
}

/**
 * Deletes a configuration row (by `rowId`, `id`, or `name`) and retires its `rowId` permanently so
 * future additions never recycle the deleted row's identity (#3872).
 * Direct child rows referencing the deleted row via `parentId` have the deleted parent's overrides
 * materialized onto them and are cleanly re-parented to `target.parentId` (or promoted to root).
 */
export function deleteConfigurationRow(
  doc: StudioDoc,
  selector: string,
): { readonly doc: StudioDoc; readonly deletedRowId: string; readonly deletedId: string } {
  if (!doc.designTable) {
    throw new Error(`Configuration '${selector}' not found: document has no designTable.`);
  }
  const baseTable = withConfigurationRowIds(doc.designTable);
  const target = findConfigurationRow(baseTable, selector);
  if (!target || !target.rowId) {
    throw new Error(`Configuration '${selector}' not found in designTable.`);
  }
  const matchesTarget = (ref: string | undefined): boolean =>
    ref === target.rowId || ref === target.id || ref === target.name;
  const promotedParentId =
    target.parentId !== undefined && findConfigurationRow(baseTable, target.parentId) !== target
      ? target.parentId
      : undefined;
  const remaining = baseTable.rows
    .filter(r => r !== target)
    .map(r => {
      if (r.parentId === undefined || findConfigurationRow(baseTable, r.parentId) !== target) {
        return r;
      }
      const safePromotedParentId =
        promotedParentId !== undefined && findConfigurationRow(baseTable, promotedParentId) !== r
          ? promotedParentId
          : undefined;
      return materializeDeletedParentIntoChild(target, r, safePromotedParentId);
    });
  const retired = Array.from(new Set([...(baseTable.retiredRowIds ?? []), target.rowId]));
  const nextRowId = Math.max(
    baseTable.nextRowId ?? 1,
    nextConfigurationRowSerial({ rows: remaining, nextRowId: baseTable.nextRowId, retiredRowIds: retired }),
  );
  const nextTable: ConfigurationDesignTable = {
    version: 1,
    nextRowId,
    retiredRowIds: retired,
    ...(baseTable.defaultConfigurationId && !matchesTarget(baseTable.defaultConfigurationId)
      ? { defaultConfigurationId: baseTable.defaultConfigurationId }
      : remaining.length > 0
        ? { defaultConfigurationId: remaining[0].id }
        : {}),
    ...(baseTable.activeConfigurationId && !matchesTarget(baseTable.activeConfigurationId)
      ? { activeConfigurationId: baseTable.activeConfigurationId }
      : {}),
    rows: remaining,
  };
  return {
    doc: { ...doc, designTable: nextTable },
    deletedRowId: target.rowId,
    deletedId: target.id,
  };
}

export interface RenameConfigurationRowOptions {
  /** Also update `row.id` to `newName` and rewrite legacy `id` references (default: `false`; `rowId` NEVER changes). */
  readonly updateId?: boolean;
}

/**
 * Renames a configuration row while preserving its immutable `rowId` so drawing views, family tables,
 * and assembly occurrence bindings referencing `rowId` never break and immediately reflect the new name (#3872).
 */
export function renameConfigurationRow(
  doc: StudioDoc,
  selector: string,
  newName: string,
  options: RenameConfigurationRowOptions = {},
): { readonly doc: StudioDoc; readonly rowId: string; readonly previousName: string; readonly name: string } {
  const trimmedName = newName.trim();
  if (!trimmedName) {
    throw new Error('New configuration name must be a non-empty string.');
  }
  if (!doc.designTable) {
    throw new Error(`Configuration '${selector}' not found: document has no designTable.`);
  }
  const baseTable = withConfigurationRowIds(doc.designTable);
  const target = findConfigurationRow(baseTable, selector);
  if (!target || !target.rowId) {
    throw new Error(`Configuration '${selector}' not found in designTable.`);
  }
  const updateId = options.updateId === true;
  if (updateId && baseTable.rows.some(r => r !== target && r.id === trimmedName)) {
    throw new Error(`Cannot rename configuration id to '${trimmedName}': another row already uses that id.`);
  }
  const oldId = target.id;
  const nextId = updateId ? trimmedName : oldId;
  const rows = baseTable.rows.map((r) => {
    if (r === target) {
      return { ...r, id: nextId, name: trimmedName };
    }
    if (updateId && r.parentId === oldId) {
      return { ...r, parentId: nextId };
    }
    return r;
  });
  const nextTable: ConfigurationDesignTable = {
    ...baseTable,
    ...(updateId && baseTable.defaultConfigurationId === oldId ? { defaultConfigurationId: nextId } : {}),
    ...(updateId && baseTable.activeConfigurationId === oldId ? { activeConfigurationId: nextId } : {}),
    rows,
  };
  let nextDrawing = doc.drawing;
  if (updateId && doc.drawing) {
    const drawingChanged =
      doc.drawing.configuration === oldId
      || (doc.drawing.sheets?.some(s => s.configuration === oldId) ?? false);
    if (drawingChanged) {
      nextDrawing = {
        ...doc.drawing,
        ...(doc.drawing.configuration === oldId ? { configuration: nextId } : {}),
        ...(doc.drawing.sheets
          ? {
              sheets: doc.drawing.sheets.map(s =>
                s.configuration === oldId ? { ...s, configuration: nextId } : s,
              ),
            }
          : {}),
      };
    }
  }
  return {
    doc: {
      ...doc,
      designTable: nextTable,
      ...(nextDrawing !== doc.drawing ? { drawing: nextDrawing } : {}),
    },
    rowId: target.rowId,
    previousName: target.name,
    name: trimmedName,
  };
}

function cfgTableEscapeCsv(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function cfgTableParseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let curr = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          curr += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        curr += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(curr);
      curr = '';
    } else {
      curr += ch;
    }
  }
  cells.push(curr);
  return cells;
}

export interface ImportConfigurationTableCsvOptions {
  /** Base document parameters used to evaluate `=expr` formula cells during import (#3872). */
  readonly baseParameters?: Readonly<Record<string, number>>;
  /** Optional existing design table whose `nextRowId` & `retiredRowIds` monotonic guards are preserved. */
  readonly existingTable?: Pick<ConfigurationDesignTable, 'rows' | 'nextRowId' | 'retiredRowIds'>;
}

/**
 * Exports a `ConfigurationDesignTable` to spreadsheet-compatible CSV with structured column headers:
 * `rowId`, `id`, `name`, `partNumber`, `parentId`, `description`, `$param:<name>` (plain numbers or `=expr` formulas),
 * `$suppress:<featureId>`, `$material:<bodyKey>`, `$color:<bodyKey>`, `$config:<instanceId>`,
 * `$occSuppress:<instanceId>`, `$prop:<key>`.
 */
export function exportConfigurationTableCsv(table: ConfigurationDesignTable): string {
  const normalized = withConfigurationRowIds(table);
  const paramCols = new Set<string>();
  const suppressCols = new Set<string>();
  const materialCols = new Set<string>();
  const colorCols = new Set<string>();
  const occConfigCols = new Set<string>();
  const occSuppressCols = new Set<string>();
  const propCols = new Set<string>();

  for (let i = 0; i < normalized.rows.length; i++) {
    const r = normalized.rows[i];
    if (r.parameters) for (const k of Object.keys(r.parameters)) paramCols.add(k);
    if (r.parameterExpressions) for (const k of Object.keys(r.parameterExpressions)) paramCols.add(k);
    if (r.suppressedFeatures) for (const k of Object.keys(r.suppressedFeatures)) suppressCols.add(k);
    if (r.bodyLooks) {
      for (const k of Object.keys(r.bodyLooks)) {
        if (r.bodyLooks[k].material !== undefined) materialCols.add(k);
        if (r.bodyLooks[k].color !== undefined) colorCols.add(k);
      }
    }
    if (r.occurrences) {
      for (const k of Object.keys(r.occurrences)) {
        if (r.occurrences[k].configurationRowId !== undefined || r.occurrences[k].configuration !== undefined) {
          occConfigCols.add(k);
        }
        if (r.occurrences[k].suppressed !== undefined) occSuppressCols.add(k);
      }
    }
    if (r.properties) for (const k of Object.keys(r.properties)) propCols.add(k);
  }

  const headers: string[] = [
    'rowId',
    'id',
    'name',
    'partNumber',
    'parentId',
    'description',
    ...Array.from(paramCols).sort().map(k => `$param:${k}`),
    ...Array.from(suppressCols).sort().map(k => `$suppress:${k}`),
    ...Array.from(materialCols).sort().map(k => `$material:${k}`),
    ...Array.from(colorCols).sort().map(k => `$color:${k}`),
    ...Array.from(occConfigCols).sort().map(k => `$config:${k}`),
    ...Array.from(occSuppressCols).sort().map(k => `$occSuppress:${k}`),
    ...Array.from(propCols).sort().map(k => `$prop:${k}`),
  ];

  const lines: string[] = [headers.map(cfgTableEscapeCsv).join(',')];
  for (let i = 0; i < normalized.rows.length; i++) {
    const r = normalized.rows[i];
    const rowCells: string[] = [];
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      let val = '';
      if (h === 'rowId') val = r.rowId ?? '';
      else if (h === 'id') val = r.id;
      else if (h === 'name') val = r.name;
      else if (h === 'partNumber') val = r.partNumber ?? '';
      else if (h === 'parentId') val = r.parentId ?? '';
      else if (h === 'description') val = r.description ?? '';
      else if (h.startsWith('$param:')) {
        const k = h.slice(7);
        if (r.parameterExpressions && Object.hasOwn(r.parameterExpressions, k)) {
          const expr = r.parameterExpressions[k].trim();
          val = expr.startsWith('=') ? expr : `=${expr}`;
        } else if (r.parameters && Object.hasOwn(r.parameters, k)) {
          val = String(r.parameters[k]);
        }
      } else if (h.startsWith('$suppress:')) {
        const k = h.slice(10);
        if (r.suppressedFeatures && Object.hasOwn(r.suppressedFeatures, k)) {
          val = r.suppressedFeatures[k] ? 'S' : 'U';
        }
      } else if (h.startsWith('$material:')) {
        const k = h.slice(10);
        val = r.bodyLooks?.[k]?.material ?? '';
      } else if (h.startsWith('$color:')) {
        const k = h.slice(7);
        val = r.bodyLooks?.[k]?.color ?? '';
      } else if (h.startsWith('$config:')) {
        const k = h.slice(8);
        val = r.occurrences?.[k]?.configurationRowId ?? r.occurrences?.[k]?.configuration ?? '';
      } else if (h.startsWith('$occSuppress:')) {
        const k = h.slice(13);
        const occ = r.occurrences?.[k];
        if (occ && occ.suppressed !== undefined) val = occ.suppressed ? 'S' : 'U';
      } else if (h.startsWith('$prop:')) {
        const k = h.slice(6);
        if (r.properties && Object.hasOwn(r.properties, k)) val = String(r.properties[k]);
      }
      rowCells.push(cfgTableEscapeCsv(val));
    }
    lines.push(rowCells.join(','));
  }
  return `${lines.join('\n')}\n`;
}

function cfgTableParseSuppress(raw: string): boolean {
  const norm = raw.trim().toLowerCase();
  if (norm === 's' || norm === 'suppressed' || norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'u' || norm === 'unsuppressed' || norm === 'false' || norm === '0' || norm === 'no') return false;
  throw new Error(`Invalid suppression cell value '${raw}'. Expected S/U or true/false.`);
}

/**
 * Imports a spreadsheet CSV Design Table back into a structured `.bcad` `ConfigurationDesignTable`,
 * preserving immutable `rowId` values, formula cells (`=expr` evaluated without `eval`), and `$suppress:`/`$STATE@` states (#3872).
 */
export function importConfigurationTableCsv(
  csv: string,
  options: ImportConfigurationTableCsvOptions = {},
): ConfigurationDesignTable {
  const rawLines = csv
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter(l => l.trim().length > 0);
  if (rawLines.length < 2) {
    throw new Error('Design Table CSV must contain a header row and at least one configuration row.');
  }
  const headers = cfgTableParseCsvLine(rawLines[0]).map(h => h.trim());
  if (!headers.includes('id') && !headers.includes('name')) {
    throw new Error("Design Table CSV must include an 'id' (or 'name') column.");
  }

  const retiredSet = new Set<string>(options.existingTable?.retiredRowIds ?? []);
  const seenRowIds = new Set<string>();
  const seenIds = new Set<string>();
  const rows: ConfigurationRow[] = [];
  for (let i = 1; i < rawLines.length; i++) {
    const cells = cfgTableParseCsvLine(rawLines[i]);
    let rowId: string | undefined;
    let id = '';
    let name = '';
    let partNumber: string | undefined;
    let parentId: string | undefined;
    let description: string | undefined;
    const parameters: Record<string, number> = {};
    const parameterExpressions: Record<string, string> = {};
    const suppressedFeatures: Record<string, boolean> = {};
    const bodyLooks: Record<string, ConfigurationAppearanceOverride> = {};
    const occurrences: Record<string, ConfigurationOccurrenceOverride> = {};
    const properties: Record<string, string | number | boolean> = {};

    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      const cell = (cells[c] ?? '').trim();
      if (!cell) continue;
      if (h === 'rowId') rowId = cell;
      else if (h === 'id') id = cell;
      else if (h === 'name') name = cell;
      else if (h === 'partNumber') partNumber = cell;
      else if (h === 'parentId') parentId = cell;
      else if (h === 'description') description = cell;
      else if (h.startsWith('$param:')) {
        const paramKey = h.slice(7);
        if (cell.startsWith('=')) {
          const expr = cell.slice(1).trim();
          if (!expr || !isValidDimExpr(expr)) {
            throw new Error(`Invalid formula expression '${cell}' for column '${h}' on row ${i + 1}.`);
          }
          parameterExpressions[paramKey] = expr;
        } else {
          const num = Number(cell);
          if (!Number.isFinite(num)) {
            throw new Error(`Invalid numeric value '${cell}' for column '${h}' on row ${i + 1}.`);
          }
          parameters[paramKey] = num;
        }
      } else if (h.startsWith('$suppress:')) {
        suppressedFeatures[h.slice(10)] = cfgTableParseSuppress(cell);
      } else if (h.startsWith('$STATE@')) {
        suppressedFeatures[h.slice(7)] = cfgTableParseSuppress(cell);
      } else if (h.startsWith('$material:')) {
        const bk = h.slice(10);
        bodyLooks[bk] = { ...(bodyLooks[bk] ?? {}), material: cell };
      } else if (h.startsWith('$color:')) {
        const bk = h.slice(7);
        bodyLooks[bk] = { ...(bodyLooks[bk] ?? {}), color: cell };
      } else if (h.startsWith('$config:')) {
        const oid = h.slice(8);
        occurrences[oid] = {
          ...(occurrences[oid] ?? {}),
          ...(/^cfg_[1-9]\d*$/.test(cell) ? { configurationRowId: cell } : { configuration: cell }),
        };
      } else if (h.startsWith('$occSuppress:')) {
        const oid = h.slice(13);
        occurrences[oid] = { ...(occurrences[oid] ?? {}), suppressed: cfgTableParseSuppress(cell) };
      } else if (h.startsWith('$prop:')) {
        const pk = h.slice(6);
        if (cell === 'true') properties[pk] = true;
        else if (cell === 'false') properties[pk] = false;
        else if (Number.isFinite(Number(cell))) properties[pk] = Number(cell);
        else properties[pk] = cell;
      }
    }

    if (!id && name) id = name;
    if (!id) {
      throw new Error(`Design Table CSV row ${i + 1} is missing required 'id' value.`);
    }
    if (seenIds.has(id)) {
      throw new Error(`Design Table CSV row ${i + 1} has duplicate configuration id '${id}'.`);
    }
    seenIds.add(id);
    if (rowId !== undefined) {
      if (retiredSet.has(rowId)) {
        throw new Error(`Design Table CSV row ${i + 1} reuses retired rowId '${rowId}'.`);
      }
      if (seenRowIds.has(rowId)) {
        throw new Error(`Design Table CSV row ${i + 1} has duplicate rowId '${rowId}'.`);
      }
      seenRowIds.add(rowId);
    }

    const row: ConfigurationRow = {
      ...(rowId !== undefined ? { rowId } : {}),
      id,
      name: name || id,
      ...(partNumber !== undefined ? { partNumber } : {}),
      ...(parentId !== undefined ? { parentId } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(Object.keys(parameterExpressions).length > 0 ? { parameterExpressions } : {}),
      ...(Object.keys(suppressedFeatures).length > 0 ? { suppressedFeatures } : {}),
      ...(Object.keys(bodyLooks).length > 0 ? { bodyLooks } : {}),
      ...(Object.keys(occurrences).length > 0 ? { occurrences } : {}),
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    };
    rows.push(row);
  }

  // Second pass: evaluate formula cells against full inherited parentId scope so derived rows see parent params
  const evaluatedRows: ConfigurationRow[] = rows.map((row, idx) => {
    if (!row.parameterExpressions || Object.keys(row.parameterExpressions).length === 0) return row;
    const inherited = collectInheritedParameterContext(row, { rows }, options.baseParameters);
    if (inherited.cycle) {
      throw new Error(`Design Table CSV row ${idx + 2} ('${row.id}') participates in a parentId inheritance cycle.`);
    }
    const evaluated = evaluateRowParameterExpressions(inherited.params, inherited.exprs);
    if (!evaluated.ok) {
      throw new Error(`Design Table CSV row ${idx + 2}: ${evaluated.message}`);
    }
    const nextParams: Record<string, number> = { ...(row.parameters ?? {}) };
    for (const key of Object.keys(row.parameterExpressions)) {
      if (Object.hasOwn(evaluated.values, key)) {
        nextParams[key] = evaluated.values[key];
      }
    }
    return {
      ...row,
      ...(Object.keys(nextParams).length > 0 ? { parameters: nextParams } : {}),
    };
  });

  const imported: ConfigurationDesignTable = {
    version: 1,
    ...(options.existingTable?.nextRowId !== undefined ? { nextRowId: options.existingTable.nextRowId } : {}),
    ...(options.existingTable?.retiredRowIds?.length ? { retiredRowIds: [...options.existingTable.retiredRowIds] } : {}),
    ...(evaluatedRows.length > 0 ? { defaultConfigurationId: evaluatedRows[0].id } : {}),
    rows: evaluatedRows,
  };
  return withConfigurationRowIds(imported);
}

/**
 * Exports a `ConfigurationDesignTable` to canonical JSON with guaranteed immutable `rowId` metadata (#3872).
 */
export function exportConfigurationTableJson(table: ConfigurationDesignTable): string {
  return serializeConfigurationTableBcad(withConfigurationRowIds(table));
}

/**
 * Imports a JSON `ConfigurationDesignTable`, validating formula expressions (including inherited parentId scope)
 * and ensuring unique ids & immutable `rowId`s (#3872).
 */
export function importConfigurationTableJson(
  raw: string,
  options: ImportConfigurationTableCsvOptions = {},
): ConfigurationDesignTable {
  const parsed = parseConfigurationTableBcad(raw);
  const retiredSet = new Set<string>([
    ...(options.existingTable?.retiredRowIds ?? []),
    ...(parsed.retiredRowIds ?? []),
  ]);
  const seenRowIds = new Set<string>();
  const seenIds = new Set<string>();
  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    if (seenIds.has(r.id)) {
      throw new Error(`Design Table JSON row ${i + 1} has duplicate configuration id '${r.id}'.`);
    }
    seenIds.add(r.id);
    if (r.rowId !== undefined) {
      if (retiredSet.has(r.rowId)) {
        throw new Error(`Design Table JSON row ${i + 1} reuses retired rowId '${r.rowId}'.`);
      }
      if (seenRowIds.has(r.rowId)) {
        throw new Error(`Design Table JSON row ${i + 1} has duplicate rowId '${r.rowId}'.`);
      }
      seenRowIds.add(r.rowId);
    }
  }
  const rows: ConfigurationRow[] = parsed.rows.map((r, i) => {
    const nextParams: Record<string, number> = { ...(r.parameters ?? {}) };
    if (r.parameterExpressions && Object.keys(r.parameterExpressions).length > 0) {
      const inherited = collectInheritedParameterContext(r, parsed, options.baseParameters);
      if (inherited.cycle) {
        throw new Error(`Design Table JSON row ${i + 1} ('${r.id}') participates in a parentId inheritance cycle.`);
      }
      const evaluated = evaluateRowParameterExpressions(inherited.params, inherited.exprs);
      if (!evaluated.ok) {
        throw new Error(`Design Table JSON row ${i + 1}: ${evaluated.message}`);
      }
      for (const key of Object.keys(r.parameterExpressions)) {
        if (Object.hasOwn(evaluated.values, key)) {
          nextParams[key] = evaluated.values[key];
        }
      }
    }
    return {
      ...r,
      ...(Object.keys(nextParams).length > 0 ? { parameters: nextParams } : {}),
    };
  });
  const mergedNext = Math.max(
    parsed.nextRowId ?? 1,
    options.existingTable?.nextRowId ?? 1,
  );
  return withConfigurationRowIds({
    ...parsed,
    nextRowId: mergedNext,
    ...(retiredSet.size > 0 ? { retiredRowIds: Array.from(retiredSet) } : {}),
    rows,
  });
}
