import type {
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationRow,
  ConfigurationDesignTable,
  PartInstance,
  StudioDoc,
} from '../../doc/types';
import type {
  ConfigurationTableValidationIssue,
  ConfigurationTableValidationResult,
  ResolvedConfigurationRow,
} from './types';
import {
  cfgTableResolveEffective,
  cfgTableFindFeatureIdx,
  findConfigurationRow,
  evaluateRowParameterExpressions,
  collectInheritedParameterContext,
  cfgTableHasCycle,
} from './helpers';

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
