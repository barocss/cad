// Drawing Family Table (`from: 'family'`) & CSV-linked General Table (`from: 'csv'`) sources (#3872).
// Both emit canonical `TableContent` laid out by `tableLayout` so SVG, PDF, and DXF writers render them identically.
import type { CsvTableSource, FamilyTableConfig } from '../doc/drawingTypes';
import type { TableCell, TableColumn, TableContent } from '../doc/tableTypes';
import { withConfigurationRowIds } from '../doc/ids';
import {
  findConfigurationRow,
  migrateLegacyConfigurations,
  resolveConfigurationRow,
} from '../engine/configurations';
import { evaluateParameterExpressions } from '../engine/parameterUsages';
import type { TableSourceContext } from './tables';

const MAX_CSV_COLS = 20;
const MAX_CSV_ROWS = 200;
const MAX_CELL_LEN = 120;

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (
    typeof err === 'object'
    && err !== null
    && 'message' in err
    && typeof (err as { message: unknown }).message === 'string'
  ) {
    return (err as { message: string }).message;
  }
  return String(err);
}

function minimalDigitsForValues(values: readonly (number | null)[], fallbackMax = 6): number {
  let maxDecimals = 0;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    const rounded = Number(v.toFixed(fallbackMax));
    const text = rounded.toFixed(fallbackMax).replace(/\.?0+$/, '');
    const dot = text.indexOf('.');
    if (dot >= 0) {
      maxDecimals = Math.max(maxDecimals, text.length - dot - 1);
    }
  }
  return Math.min(fallbackMax, maxDecimals);
}

/**
 * Builds an auto-synchronized Drawing Family Table (`TableContent`) from `ctx.doc.designTable`
 * (or legacy `ctx.doc.configurations`). Configuration names, evaluated parameter values (within `1e-6 mm`),
 * and feature suppression states (`S` / `U`) stay synchronized with the model across SVG, PDF, and DXF outputs.
 */
export function familyTableSource(
  ctx: TableSourceContext,
  config?: FamilyTableConfig,
): TableContent | { error: string } {
  const baseTable = ctx.doc.designTable
    ? withConfigurationRowIds(ctx.doc.designTable)
    : ctx.doc.configurations && Object.keys(ctx.doc.configurations).length > 0
      ? withConfigurationRowIds(migrateLegacyConfigurations(ctx.doc))
      : null;

  if (!baseTable || baseTable.rows.length === 0) {
    return { error: 'document has no configuration rows for a family table' };
  }

  // Resolve requested subset of rows (by rowId, id, or name) or all rows in table order
  const selectedRows = config?.rowIds && config.rowIds.length > 0
    ? config.rowIds
        .map(sel => findConfigurationRow(baseTable, sel))
        .filter((r): r is NonNullable<typeof r> => r !== null)
    : baseTable.rows;

  if (selectedRows.length === 0) {
    return { error: 'no matching configuration rows found for family table' };
  }

  const resolvedRows: NonNullable<ReturnType<typeof resolveConfigurationRow>>[] = [];
  const syncedParamsByRow: Record<string, number>[] = [];
  const hasDocExpressions =
    ctx.doc.parameterExpressions !== undefined && Object.keys(ctx.doc.parameterExpressions).length > 0;
  for (const row of selectedRows) {
    const selector = row.rowId ?? row.id;
    try {
      const resolved = resolveConfigurationRow(baseTable, selector, ctx.doc.parameters);
      if (!resolved) {
        return { error: `configuration row '${selector}' could not be resolved for family table` };
      }
      const mergedParams: Record<string, number> = { ...ctx.doc.parameters, ...resolved.parameters };
      const syncedParams = hasDocExpressions
        ? evaluateParameterExpressions(mergedParams, ctx.doc.parameterExpressions)
        : mergedParams;
      resolvedRows.push(resolved);
      syncedParamsByRow.push(syncedParams);
    } catch (err) {
      return { error: errorMessageOf(err) };
    }
  }
  const validResolvedRows = resolvedRows;

  // Parameter columns: explicit selection or sorted union of all row parameter overrides
  let paramKeys: string[];
  if (config?.parameters && config.parameters.length > 0) {
    paramKeys = [...config.parameters];
  } else {
    const paramSet = new Set<string>();
    for (const r of validResolvedRows) {
      for (const k of Object.keys(r.parameters)) paramSet.add(k);
    }
    paramKeys = Array.from(paramSet).sort();
  }

  // Suppression columns: explicit selection or sorted union of overridden features
  let suppressKeys: string[];
  if (config?.suppressedFeatures !== undefined) {
    suppressKeys = [...config.suppressedFeatures];
  } else {
    const supSet = new Set<string>();
    for (const r of validResolvedRows) {
      for (const k of Object.keys(r.suppressedFeatures)) supSet.add(k);
    }
    suppressKeys = Array.from(supSet).sort();
  }

  const includeRowId = config?.includeRowId === true;
  const includePartNumber =
    config?.includePartNumber ?? validResolvedRows.some(r => r.partNumber !== undefined && r.partNumber.trim().length > 0);
  const includeDescription =
    config?.includeDescription ?? false;
  const unit = config?.unit ?? 'mm';

  const columns: TableColumn[] = [];
  if (includeRowId) {
    columns.push({ key: 'rowId', label: 'ROW ID', align: 'start' });
  }
  columns.push({ key: 'configuration', label: 'CONFIGURATION', align: 'start' });
  if (includePartNumber) {
    columns.push({ key: 'partNumber', label: 'PART NO.', align: 'start' });
  }
  if (includeDescription) {
    columns.push({ key: 'description', label: 'DESCRIPTION', align: 'start' });
  }

  // Compute exact numeric values per parameter column so cell precision meets <= 1e-6 mm accuracy
  // and document-level `doc.parameterExpressions` stay synchronized with `applyConfigurationToDoc`.
  const paramColumnValues = paramKeys.map((pk) =>
    syncedParamsByRow.map((synced) => {
      const v = Object.hasOwn(synced, pk) ? synced[pk] : null;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }),
  );

  for (let pi = 0; pi < paramKeys.length; pi++) {
    const pk = paramKeys[pi];
    const digits =
      config?.digits !== undefined && Number.isInteger(config.digits) && config.digits >= 0 && config.digits <= 6
        ? config.digits
        : minimalDigitsForValues(paramColumnValues[pi], 6);
    columns.push({
      key: `param:${pk}`,
      label: pk,
      ...(unit ? { unit } : {}),
      align: 'end',
      digits,
    });
  }

  for (const fk of suppressKeys) {
    columns.push({
      key: `suppress:${fk}`,
      label: `STATE:${fk}`,
      align: 'middle',
    });
  }

  const rows: TableCell[][] = validResolvedRows.map((r, ri) => {
    const cells: TableCell[] = [];
    if (includeRowId) cells.push(r.rowId ?? null);
    cells.push(r.name);
    if (includePartNumber) cells.push(r.partNumber ?? null);
    if (includeDescription) cells.push(r.description ?? null);
    for (let pi = 0; pi < paramKeys.length; pi++) {
      cells.push(paramColumnValues[pi][ri]);
    }
    for (const fk of suppressKeys) {
      if (Object.hasOwn(r.suppressedFeatures, fk)) {
        cells.push(r.suppressedFeatures[fk] ? 'S' : 'U');
      } else {
        cells.push('U');
      }
    }
    return cells;
  });

  const notes: string[] = [
    `${validResolvedRows.length} configuration${validResolvedRows.length === 1 ? '' : 's'} synchronized with model design table`,
  ];
  if (suppressKeys.length > 0) {
    notes.push('Feature states: U = Unsuppressed, S = Suppressed');
  }

  return {
    title: 'FAMILY TABLE',
    columns,
    rows,
    notes,
  };
}

function parseRfc4180Records(
  content: string,
  delimiter: string,
): { readonly ok: true; readonly records: string[][] } | { readonly ok: false; readonly error: string } {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let fieldJustEndedQuote = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < normalized.length && normalized[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
          fieldJustEndedQuote = true;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      if (cell.length > 0 || fieldJustEndedQuote) {
        return { ok: false, error: 'CSV general table has an unexpected quote inside an unquoted field' };
      }
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
      fieldJustEndedQuote = false;
    } else if (ch === '\n') {
      row.push(cell);
      cell = '';
      fieldJustEndedQuote = false;
      if (row.some(c => c.trim().length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      if (fieldJustEndedQuote && ch !== ' ' && ch !== '\t') {
        return { ok: false, error: 'CSV general table has unexpected trailing characters after closing quote' };
      }
      if (!fieldJustEndedQuote) cell += ch;
    }
  }
  if (inQuotes) {
    return { ok: false, error: 'CSV general table has an unterminated quoted field' };
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some(c => c.trim().length > 0)) {
      records.push(row);
    }
  }
  return { ok: true, records };
}

function escapeDelimitedCell(value: string, delimiter: string): string {
  if (value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Parses an RFC-4180 CSV specification into a drawing `TableContent` suitable for SVG, PDF, and DXF output (#3872).
 */
export function parseCsvToTableContent(source: CsvTableSource): TableContent | { error: string } {
  if (!source || typeof source.content !== 'string' || !source.content.trim()) {
    return { error: 'CSV general table requires non-empty CSV content' };
  }
  const delimiter = source.delimiter ?? ',';
  if (delimiter !== ',' && delimiter !== ';' && delimiter !== '\t') {
    return { error: `unsupported CSV delimiter "${String(delimiter)}"` };
  }
  const parsed = parseRfc4180Records(source.content, delimiter);
  if (!parsed.ok) {
    return { error: parsed.error };
  }
  const parsedRows = parsed.records;
  if (parsedRows.length === 0) {
    return { error: 'CSV general table has no rows' };
  }
  const hasHeader = source.hasHeader !== false;
  const headerCells = hasHeader
    ? parsedRows[0].map((h, i) => (h.trim() || `COL ${i + 1}`).slice(0, MAX_CELL_LEN))
    : parsedRows[0].map((_, i) => `COL ${i + 1}`);
  const dataLines = hasHeader ? parsedRows.slice(1) : parsedRows;

  if (headerCells.length === 0 || headerCells.length > MAX_CSV_COLS) {
    return { error: `CSV general table must have between 1 and ${MAX_CSV_COLS} columns (got ${headerCells.length})` };
  }
  if (dataLines.length > MAX_CSV_ROWS) {
    return { error: `CSV general table exceeds maximum ${MAX_CSV_ROWS} rows (got ${dataLines.length})` };
  }

  const units = source.units;
  const numericByCol: (number | null)[][] = headerCells.map(() => []);
  const rows: TableCell[][] = dataLines.map((cells) =>
    headerCells.map((_, ci) => {
      const raw = (cells[ci] ?? '').trim();
      if (!raw) {
        numericByCol[ci].push(null);
        return null;
      }
      const n = Number(raw);
      if (Number.isFinite(n) && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw)) {
        numericByCol[ci].push(n);
        return n;
      }
      numericByCol[ci].push(null);
      return raw.slice(0, MAX_CELL_LEN);
    }),
  );

  const columns: TableColumn[] = headerCells.map((label, ci) => {
    const hasNumbers = numericByCol[ci].some(v => v !== null);
    const hasStrings = rows.some(r => typeof r[ci] === 'string');
    const unit = units && Object.hasOwn(units, label) ? units[label] : undefined;
    const digits =
      hasNumbers && !hasStrings
        ? source.digits !== undefined && Number.isInteger(source.digits) && source.digits >= 0 && source.digits <= 6
          ? source.digits
          : minimalDigitsForValues(numericByCol[ci], 6)
        : undefined;
    return {
      key: `col_${ci}`,
      label,
      ...(unit ? { unit } : {}),
      align: hasNumbers && !hasStrings ? 'end' : 'start',
      ...(digits !== undefined ? { digits } : {}),
    };
  });

  const notes: string[] = [];
  if (source.sourceName && source.sourceName.trim()) {
    notes.push(`Linked CSV: ${source.sourceName.trim()}`);
  }

  return {
    title: 'GENERAL TABLE',
    columns,
    rows,
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/** Drawing table source for CSV-linked General Tables (`from: 'csv'`, #3872). */
export function csvGeneralTableSource(
  _ctx: TableSourceContext,
  source?: CsvTableSource,
): TableContent | { error: string } {
  if (!source) {
    return { error: 'CSV general table requires a `csv` source specification' };
  }
  return parseCsvToTableContent(source);
}

/** Exports any `TableContent` cleanly to RFC-4180 CSV text (#3872). */
export function exportTableContentToCsv(
  content: TableContent,
  delimiter: ',' | ';' | '\t' = ',',
): string {
  const headerLine = content.columns
    .map(c => escapeDelimitedCell(c.unit ? `${c.label} [${c.unit}]` : c.label, delimiter))
    .join(delimiter);
  const bodyLines = content.rows.map(r =>
    content.columns
      .map((_, i) => {
        const cell = r[i];
        return escapeDelimitedCell(cell === null || cell === undefined ? '' : String(cell), delimiter);
      })
      .join(delimiter),
  );
  return `${[headerLine, ...bodyLines].join('\n')}\n`;
}
