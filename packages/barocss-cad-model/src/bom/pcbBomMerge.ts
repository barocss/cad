// Unified mechanical + PCB component BOM merge by reference designator (`refdes`) (#4482).
//
// Aggregates PCB component entries by `(value, footprint, mpn, dnp)` while preserving natural-sorted
// `refdes` lists, optional DNP filtering, optional manufacturer part number (`mpn`), and CSV export.
import { purchaseCell } from './csvCell';
import type { BomPanelData } from './bom';
import { isBoughtLine } from './bom';
import type { KicadPcbComponentState } from '../doc/kicadPcbTypes';
import type { StudioDoc } from '../doc/types';

export interface PcbComponentBomInput {
  readonly refdes: string;
  readonly value: string;
  readonly footprint: string;
  readonly side?: string;
  readonly mpn?: string;
  readonly dnp?: boolean;
}

export interface PcbBomLine {
  readonly item: string;
  readonly qty: number;
  readonly kind: 'pcb-component';
  readonly value: string;
  readonly footprint: string;
  readonly refdes: readonly string[];
  readonly mpn?: string;
  readonly dnp?: boolean;
  readonly side?: string;
}

export interface MergePcbBomOptions {
  /** Exclude components flagged `dnp: true` (default: `false` so every board component is accounted for unless opted out). */
  readonly excludeDnp?: boolean;
  /** Optional refdes -> MPN lookup overriding or filling missing `component.mpn`. */
  readonly mpnByRefdes?: Readonly<Record<string, string>>;
}

export interface MergedAssemblyBom {
  readonly mechanical: BomPanelData;
  readonly pcbLines: readonly PcbBomLine[];
  readonly totalPcbComponents: number;
  readonly excludedDnpCount: number;
}

const REFDES_COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function compareRefdes(a: string, b: string): number {
  return REFDES_COLLATOR.compare(a, b);
}

/** Extracts PCB component BOM rows from a `StudioDoc` carrying `doc.pcb?.components`. */
export function extractPcbComponentsFromDoc(doc: StudioDoc): PcbComponentBomInput[] {
  const comps: readonly KicadPcbComponentState[] | undefined = doc.pcb?.components;
  if (!comps || comps.length === 0) return [];
  return comps.map(c => ({
    refdes: c.refdes,
    value: c.value,
    footprint: c.footprint,
    side: c.side,
    ...(c.mpn !== undefined ? { mpn: c.mpn } : {}),
    ...(c.dnp !== undefined ? { dnp: c.dnp } : {}),
  }));
}

/**
 * Merges PCB components into an assembly `BomPanelData` by `refdes`, aggregating quantities
 * across identical `(value, footprint, mpn, dnp)` groups.
 */
export function mergePcbBomIntoAssemblyBom(
  mechanical: BomPanelData,
  components: readonly PcbComponentBomInput[],
  options: MergePcbBomOptions = {},
): MergedAssemblyBom {
  const excludeDnp = options.excludeDnp === true;
  const mpnByRefdes = options.mpnByRefdes;

  let excludedDnpCount = 0;
  let totalPcbComponents = 0;
  const groups = new Map<string, {
    value: string;
    footprint: string;
    mpn?: string;
    dnp: boolean;
    sides: Set<string>;
    refdes: Set<string>;
  }>();

  for (const c of components) {
    const ref = c.refdes.trim();
    if (!ref) continue;
    const isDnp = c.dnp === true;
    if (isDnp && excludeDnp) {
      excludedDnpCount++;
      continue;
    }

    const value = c.value.trim();
    const footprint = c.footprint.trim();
    const mpnRaw = mpnByRefdes?.[ref] ?? c.mpn;
    const mpn = mpnRaw && mpnRaw.trim().length > 0 ? mpnRaw.trim() : undefined;

    const key = JSON.stringify([value, footprint, mpn ?? '', isDnp]);
    let group = groups.get(key);
    if (!group) {
      group = {
        value,
        footprint,
        ...(mpn !== undefined ? { mpn } : {}),
        dnp: isDnp,
        sides: new Set<string>(),
        refdes: new Set<string>(),
      };
      groups.set(key, group);
    }
    if (!group.refdes.has(ref)) {
      group.refdes.add(ref);
      totalPcbComponents++;
    }
    if (c.side && c.side.trim().length > 0) {
      group.sides.add(c.side.trim());
    }
  }

  const pcbLines: PcbBomLine[] = [];
  for (const g of groups.values()) {
    const sortedRefdes = [...g.refdes].sort(compareRefdes);
    const sideLabel =
      g.sides.size === 0 ? undefined : [...g.sides].sort().join('/');
    const baseItem = [g.value, g.footprint].filter(Boolean).join(' ').trim() || sortedRefdes[0];
    pcbLines.push({
      item: g.dnp ? `${baseItem} (DNP)` : baseItem,
      qty: sortedRefdes.length,
      kind: 'pcb-component',
      value: g.value,
      footprint: g.footprint,
      refdes: sortedRefdes,
      ...(g.mpn !== undefined ? { mpn: g.mpn } : {}),
      ...(g.dnp ? { dnp: true } : {}),
      ...(sideLabel !== undefined ? { side: sideLabel } : {}),
    });
  }

  pcbLines.sort((a, b) => compareRefdes(a.refdes[0] ?? '', b.refdes[0] ?? ''));

  return {
    mechanical,
    pcbLines,
    totalPcbComponents,
    excludedDnpCount,
  };
}

/**
 * Exports a unified mechanical + PCB BOM to CSV with `refdes` and `mpn` columns.
 * Formula-like text is escaped via `purchaseCell`.
 */
export function mergedBomCsv(merged: MergedAssemblyBom, withMade = false): string {
  const rows: (string | number | null)[][] = [
    ['item no.', 'item', 'qty', 'kind', 'size', 'row', 'catalogue', 'source', 'estimate', 'refdes', 'mpn'],
  ];
  let seq = 1;
  for (const l of merged.mechanical.bom.lines) {
    if (!isBoughtLine(l) && !withMade) continue;
    rows.push([
      seq++,
      l.item,
      l.qty,
      l.kind ?? (l.plate ? l.plate.kind : 'part'),
      l.size ?? '',
      l.row ?? '',
      l.catalogue ?? '',
      l.source ?? '',
      l.estimate ? 'estimate' : '',
      '',
      '',
    ]);
  }
  if (withMade) {
    for (const m of merged.mechanical.made) {
      rows.push([seq++, m.item, m.qty, m.kind, m.size, m.row ?? '', '', '', '', '', '']);
    }
  }
  for (const p of merged.pcbLines) {
    rows.push([
      seq++,
      p.item,
      p.qty,
      p.kind,
      p.footprint,
      p.value,
      '',
      p.side ?? '',
      p.dnp ? 'DNP' : '',
      p.refdes.join(' '),
      p.mpn ?? '',
    ]);
  }
  return rows.map(r => r.map(purchaseCell).join(',')).join('\n') + '\n';
}
