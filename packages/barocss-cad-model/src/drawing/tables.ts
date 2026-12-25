// Table sources (O49): a named source fills a drawing table from the part at each build, so it stays current. `bends`
// is R12's bend table: one row per bend of every sheet body with a flat pattern — its name, which way it folds in the
// flat, angle, inner radius, K, and BA and BD by the kernel's own formulas (bendAllowance, bendDeduction) on its T —
// and the bend-table rows its K came from. The kernel lane's FR4b cut list is one more entry ('cut-list').
import { bendAllowance, bendDeduction, includedBendAngle } from '@barocss/cad-sheet';
import type { StudioDoc } from '../doc/types';
import { evaluatePart, type BodyResult } from '../engine/evaluate';
import type { DrawingTable } from './types';
import type { TableContent } from './table';
import { cutListSource } from '../app/cutList';
import { weldListSource } from '../frames/welds';
import { elementsSource, glandsSource, springsSource } from './elementTables';
import type { Bom } from '../bom/core';
import { fitDimensionTable, type FitListContext } from './fitList';
import { csvGeneralTableSource, familyTableSource } from './familyTable';

export interface BomTableSummaryContext {
  readonly totalQty: number;
  readonly elementQty: number;
  readonly hasSubAssembly: boolean;
}

export interface BomTableLabels {
  readonly title: string;
  readonly columns: {
    readonly no: string;
    readonly item: string;
    readonly qty: string;
    readonly material: string;
    readonly row: string;
    readonly source: string;
    readonly bought: string;
    readonly mass: string;
  };
  readonly cells: {
    readonly estimate: string;
    readonly made: string;
    readonly bought: string;
    readonly boughtSet: string;
    readonly boughtLibrary: string;
  };
  readonly notes: {
    readonly summary: string | ((ctx: BomTableSummaryContext) => string);
    readonly disclaimer: string;
  };
  readonly errors: {
    readonly notComputed: string;
    readonly empty: string;
  };
}

export interface BomTableLabelOverrides {
  readonly title?: string;
  readonly columns?: Partial<BomTableLabels['columns']>;
  readonly cells?: Partial<BomTableLabels['cells']>;
  readonly notes?: Partial<BomTableLabels['notes']>;
  readonly errors?: Partial<BomTableLabels['errors']>;
}

export const DEFAULT_BOM_TABLE_LABELS: Readonly<Record<'en' | 'ko', BomTableLabels>> = {
  en: {
    title: 'BILL OF MATERIALS',
    columns: { no: 'NO.', item: 'ITEM', qty: 'QTY', material: 'MATERIAL', row: 'ROW', source: 'SOURCE', bought: 'BOUGHT', mass: 'MASS' },
    cells: { estimate: 'estimate', made: 'made', bought: 'bought', boughtSet: 'bought (set)', boughtLibrary: 'bought (library part)' },
    notes: {
      summary: ({ totalQty, elementQty, hasSubAssembly }) =>
        `${totalQty} part${totalQty === 1 ? '' : 's'}${elementQty ? `, ${elementQty} bought element${elementQty === 1 ? '' : 's'}` : ''}; the mass is each line's whole (an element's is in its part's${hasSubAssembly ? '; a sub-assembly\'s includes the parts under it, whose rows (marked ›) are not added again' : ''})`,
      disclaimer: 'Rows and sources are yours (none built in); not validated for manufacturing',
    },
    errors: {
      notComputed: 'the BOM was not worked out for this sheet',
      empty: 'the BOM has no lines',
    },
  },
  ko: {
    title: '부품표 (BOM)',
    columns: { no: '번호', item: '품목', qty: '수량', material: '재질', row: '규격', source: '출처', bought: '구분', mass: '질량' },
    cells: { estimate: '추정치', made: '제작품', bought: '구매품', boughtSet: '구매품 (지정)', boughtLibrary: '구매품 (라이브러리)' },
    notes: {
      summary: ({ totalQty, elementQty, hasSubAssembly }) =>
        `총 부품 ${totalQty}개${elementQty ? `, 구매 요소 ${elementQty}개` : ''}; 질량은 각 항목의 전체 질량입니다 (요소 질량은 소속 부품에 포함${hasSubAssembly ? '; 하위 어셈블리는 하위 부품(› 표시) 질량을 포함하며 중복 합산하지 않음' : ''})`,
      disclaimer: '규격과 출처는 사용자 지정 값이며(내장 표준 없음) 제조 적합성은 검증되지 않았습니다',
    },
    errors: {
      notComputed: '이 시트의 부품표(BOM)가 계산되지 않았습니다',
      empty: '부품표(BOM)에 항목이 없습니다',
    },
  },
};

/** Resolve BOM table labels for a BCP-47 locale (e.g. `'ko'`, `'ko-KR'`, `'en'`) with optional caller overrides. */
export function resolveBomTableLabels(locale?: string, overrides?: BomTableLabelOverrides): BomTableLabels {
  const base = locale?.trim().toLowerCase().startsWith('ko') ? DEFAULT_BOM_TABLE_LABELS.ko : DEFAULT_BOM_TABLE_LABELS.en;
  if (!overrides) return base;
  return {
    title: overrides.title ?? base.title,
    columns: { ...base.columns, ...overrides.columns },
    cells: { ...base.cells, ...overrides.cells },
    notes: { ...base.notes, ...overrides.notes },
    errors: { ...base.errors, ...overrides.errors },
  };
}

/** `bom` (O147 B2): the BOM, worked out by the caller (the studio through its engine worker), for the 'bom' source. */
export interface TableSourceContext {
  doc: StudioDoc;
  bodies?: readonly BodyResult[];
  bom?: Bom;
  /** Unscoped doc and the same build's resolved sheet, with whole settings. */
  drawing?: FitListContext;
  /** Optional BCP-47 locale (e.g. `'ko'`, `'en'`) for localized drawing table headers, cell labels, and notes. */
  locale?: string;
  /** Optional label overrides for BOM tables. */
  bomLabels?: BomTableLabelOverrides;
}
export type TableSource = (ctx: TableSourceContext) => TableContent | { error: string };

const label = (name: string, short: boolean) => (short ? name.slice(name.lastIndexOf('.') + 1) : name);
export interface BendTableOptions {
  /** When true, separates bend angle (rotated from flat) and included angle (180° − bend angle) into distinct columns. */
  includeIncludedAngle?: boolean;
}

/** R12's bend table: every sheet body's bends, from its flat pattern. */
export function bendTable(ctx: TableSourceContext, options?: BendTableOptions): TableContent | { error: string } {
  const e = ctx.bodies ? null : evaluatePart(ctx.doc, 0), bodies = ctx.bodies ?? (e?.ok ? e.bodies : []);
  const sheets = bodies.filter(b => b.flat && b.flat.bends.length);
  if (!sheets.length) return { error: 'no sheet-metal body with a flat pattern' + (bodies.some(b => b.flatRefused) ? ` (${bodies.find(b => b.flatRefused)!.flatRefused})` : '') };
  const includeIncluded = options?.includeIncludedAngle === true;
  const rows: TableContent['rows'] = [], notes: string[] = [], many = sheets.length > 1;
  for (const b of sheets) {
    const f = b.flat!, T = f.thickness, feature = (n: string) => n.slice(0, Math.max(0, n.lastIndexOf('.'))), short = !many && f.bends.every(x => feature(x.name) === feature(f.bends[0].name));
    for (const x of f.bends) {
      const th = x.angle * Math.PI / 180;
      const ba = typeof x.allowance === 'number' && Number.isFinite(x.allowance) ? x.allowance : bendAllowance(th, x.radius, T, x.kFactor);
      const rawBd = typeof x.deduction === 'number' && Number.isFinite(x.deduction) ? x.deduction : bendDeduction(th, x.radius, T, x.kFactor);
      const bd = Number.isFinite(rawBd) ? rawBd : null;
      const incl = x.angle <= 180 + 1e-6 ? (typeof x.includedAngle === 'number' ? x.includedAngle : includedBendAngle(x.angle)) : null;
      const tableText = x.table ? `${x.table.table} ${x.table.how === 'exact' ? 'row' : 'rows'} ${x.table.rows.join(', ')}${x.table.how === 'interpolated' ? ', interpolated' : ''}${x.table.estimate ? ' (estimate)' : ''}` : null;
      rows.push(includeIncluded
        ? [`${many ? `${b.key} ` : ''}${label(x.name, short)}`, x.direction === 'up' ? 'UP' : 'DOWN', x.angle, incl, x.radius, x.kFactor, ba, bd, tableText]
        : [`${many ? `${b.key} ` : ''}${label(x.name, short)}`, x.direction === 'up' ? 'UP' : 'DOWN', x.angle, x.radius, x.kFactor, ba, bd, tableText]);
    }
    notes.push(`${many ? `${b.key}: ` : ''}T ${+T.toFixed(3)} mm; K ${f.kFactor !== undefined ? `${f.kFactor} for every bend${f.kFactor === 0.5 ? ' (an estimate: use your shop’s value)' : ''}` : 'from the bend table, by bend'}`);
  }
  return {
    title: 'BEND TABLE',
    columns: includeIncluded
      ? [{ key: 'bend', label: 'BEND' }, { key: 'dir', label: 'DIR' }, { key: 'angle', label: 'BEND ANGLE', unit: '°', digits: 1 }, { key: 'included', label: 'INCLUDED', unit: '°', digits: 1 }, { key: 'r', label: 'R', unit: 'mm', digits: 2 },
        { key: 'k', label: 'K', digits: 3 }, { key: 'ba', label: 'BA', unit: 'mm', digits: 3 }, { key: 'bd', label: 'BD', unit: 'mm', digits: 3 }, { key: 'table', label: 'TABLE ROWS' }]
      : [{ key: 'bend', label: 'BEND' }, { key: 'dir', label: 'DIR' }, { key: 'angle', label: 'ANGLE', unit: '°', digits: 1 }, { key: 'r', label: 'R', unit: 'mm', digits: 2 },
        { key: 'k', label: 'K', digits: 3 }, { key: 'ba', label: 'BA', unit: 'mm', digits: 3 }, { key: 'bd', label: 'BD', unit: 'mm', digits: 3 }, { key: 'table', label: 'TABLE ROWS' }],
    rows, notes,
  };
}

/**
 * O147 B2: the BOM table — a row a BOM line, numbered as the BOM panel, the purchase list and the balloons number them:
 * the placed parts (merged by their parts), then the bought elements (merged by kind, size and row over copies).
 */
export function bomSource(ctx: TableSourceContext): TableContent | { error: string } {
  const labels = resolveBomTableLabels(ctx.locale, ctx.bomLabels);
  if (!ctx.bom) return { error: labels.errors.notComputed };
  if (!ctx.bom.lines.length) return { error: labels.errors.empty };
  const lines = ctx.bom.lines;
  const hasSubAssembly = lines.some(l => l.assembly);
  const summaryNote = typeof labels.notes.summary === 'function'
    ? labels.notes.summary({ totalQty: ctx.bom.totalQty, elementQty: ctx.bom.elementQty ?? 0, hasSubAssembly })
    : labels.notes.summary;
  const cols = labels.columns, cells = labels.cells;
  return {
    title: labels.title,
    columns: [
      { key: 'no', label: cols.no, digits: 0 },
      { key: 'item', label: cols.item },
      { key: 'qty', label: cols.qty, digits: 0 },
      { key: 'material', label: cols.material },
      { key: 'row', label: cols.row },
      { key: 'source', label: cols.source },
      { key: 'bought', label: cols.bought },
      { key: 'mass', label: cols.mass, unit: 'g', digits: 1 },
    ],
    rows: lines.map((l, k) => [
      k + 1,
      l.level && l.parent ? `${lines.find(x => x.parts.includes(l.parent!))?.item ?? l.parent} › ${l.item}` : l.item,
      l.qty,
      l.material,
      [l.row, l.catalogue].filter(Boolean).join(' · ') || null,
      l.estimate ? cells.estimate : l.source,
      l.kind !== undefined ? (l.override ? cells.boughtSet : cells.bought) : l.source !== null ? cells.boughtLibrary : cells.made,
      l.mass,
    ]),
    notes: [summaryNote, labels.notes.disclaimer],
  };
}

/** The sources by name. A cut list (FR4b, the kernel lane's) is registered here as 'cut-list'; the weld list (FRd1) as 'weld-list'. */
export const TABLE_SOURCES: Record<string, TableSource> = { bends: bendTable, 'cut-list': cutListSource, 'weld-list': weldListSource, elements: elementsSource, springs: springsSource, glands: glandsSource, bom: bomSource, fits: ctx => fitDimensionTable(ctx.doc, ctx.drawing), family: ctx => familyTableSource(ctx), csv: ctx => csvGeneralTableSource(ctx) };

/** A table's content: given, or its source's; an unknown or refusing source as its error. */
export function tableContent(t: DrawingTable, ctx: TableSourceContext): TableContent | { error: string } {
  if (!t.from) return { ...(t.title ? { title: t.title } : {}), columns: t.columns ?? [], rows: t.rows ?? [] };
  if (t.from === 'family') {
    const c = familyTableSource(ctx, t.family);
    return 'error' in c ? c : t.title ? { ...c, title: t.title } : c;
  }
  if (t.from === 'csv') {
    const c = csvGeneralTableSource(ctx, t.csv);
    return 'error' in c ? c : t.title ? { ...c, title: t.title } : c;
  }
  const s = TABLE_SOURCES[t.from];
  if (!s) return { error: `no table source "${t.from}" (sources: ${Object.keys(TABLE_SOURCES).join(', ')})` };
  const c = s(ctx);
  return 'error' in c ? c : t.title ? { ...c, title: t.title } : c;
}
