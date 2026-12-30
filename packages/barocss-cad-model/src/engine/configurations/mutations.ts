import type {
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationRow,
  ConfigurationDesignTable,
  StudioDoc,
} from '../../doc/types';
import { allocateConfigurationRowId, nextConfigurationRowSerial, withConfigurationRowIds } from '../../doc/ids';
import { migrateLegacyConfigurations, cfgTableCloneRow, findConfigurationRow } from './helpers';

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

export function materializeDeletedParentIntoChild(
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
