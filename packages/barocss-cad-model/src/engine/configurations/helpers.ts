import type {
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationRow,
  ConfigurationDesignTable,
  ModelNode,
  StudioDoc,
} from '../../doc/types';
import { featureId } from '../../doc/ids';
import { dimParameterNames, isValidDimExpr, resolveDim } from '../../doc/dim';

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

export function cfgTableCloneRow(row: ConfigurationRow): ConfigurationRow {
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

export function cfgTableResolveEffective(doc: StudioDoc): ConfigurationDesignTable | null {
  if (doc.designTable) return doc.designTable;
  if (doc.configurations && Object.keys(doc.configurations).length > 0) {
    return migrateLegacyConfigurations(doc);
  }
  return null;
}

export function cfgTableFindFeatureIdx(nodes: readonly ModelNode[], featureKey: string): number {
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
export function evaluateRowParameterExpressions(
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

export function collectInheritedParameterContext(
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

export function cfgTableHasCycle(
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
