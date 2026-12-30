import type {
  ConfigurationAppearanceOverride,
  ConfigurationOccurrenceOverride,
  ConfigurationRow,
  ConfigurationDesignTable,
} from '../../doc/types';
import { withConfigurationRowIds } from '../../doc/ids';
import { isValidDimExpr } from '../../doc/dim';
import { evaluateRowParameterExpressions, collectInheritedParameterContext } from './helpers';
import { serializeConfigurationTableBcad, parseConfigurationTableBcad } from './mutations';

export function cfgTableEscapeCsv(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function cfgTableParseCsvLine(line: string): string[] {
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

export function cfgTableParseSuppress(raw: string): boolean {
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
