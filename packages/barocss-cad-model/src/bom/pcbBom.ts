/**
 * #4482 — Merge PCB components into an assembly BOM grouped by refdes/value/footprint/MPN.
 */
import type { KicadPcbComponentState, KicadPcbDocState } from '../doc/kicadPcbTypes';
import type { Bom, BomLine } from './core';

export interface PcbBomMergeOptions {
  /** Exclude components flagged `dnp: true` from the merged BOM (default: true). */
  readonly excludeDnp?: boolean;
}

export interface PcbBomLine {
  readonly item: string;
  readonly value: string;
  readonly footprint: string;
  readonly mpn: string | null;
  readonly dnp: boolean;
  readonly qty: number;
  readonly refdes: readonly string[];
}

export interface MergedAssemblyBomLine extends BomLine {
  readonly refdes?: readonly string[];
  readonly mpn?: string | null;
  readonly dnp?: boolean;
}

export interface MergedAssemblyBom {
  readonly lines: readonly MergedAssemblyBomLine[];
  readonly pcbLines: readonly PcbBomLine[];
  readonly totalMechanicalLines: number;
  readonly totalPcbLines: number;
  readonly totalPcbComponents: number;
  readonly excludedDnpCount: number;
}

function normalizeText(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function compareRefdes(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function groupKey(c: KicadPcbComponentState, mpn: string | null, dnp: boolean): string {
  return JSON.stringify([normalizeText(c.value), normalizeText(c.footprint), mpn ?? '', dnp]);
}

/**
 * Aggregate PCB components into BOM lines with sorted `refdes` lists and optional DNP exclusion.
 */
export function buildPcbBomLines(
  pcb: KicadPcbDocState | undefined,
  options: PcbBomMergeOptions = {},
): { readonly lines: readonly PcbBomLine[]; readonly totalComponents: number; readonly excludedDnpCount: number } {
  if (!pcb || !Array.isArray(pcb.components) || pcb.components.length === 0) {
    return { lines: [], totalComponents: 0, excludedDnpCount: 0 };
  }

  const excludeDnp = options.excludeDnp !== false;
  const groups = new Map<string, { value: string; footprint: string; mpn: string | null; dnp: boolean; refdes: string[] }>();
  let excludedDnpCount = 0;
  let totalComponents = 0;

  for (const comp of pcb.components) {
    const isDnp = comp.dnp === true;
    if (isDnp && excludeDnp) {
      excludedDnpCount++;
      continue;
    }
    const mpnRaw = normalizeText(comp.mpn);
    const mpn = mpnRaw.length > 0 ? mpnRaw : null;
    const value = normalizeText(comp.value);
    const footprint = normalizeText(comp.footprint);
    const refdes = normalizeText(comp.refdes) || comp.id;
    const key = groupKey(comp, mpn, isDnp);

    const existing = groups.get(key);
    if (existing) {
      existing.refdes.push(refdes);
    } else {
      groups.set(key, { value, footprint, mpn, dnp: isDnp, refdes: [refdes] });
    }
    totalComponents++;
  }

  const lines: PcbBomLine[] = [];
  for (const g of groups.values()) {
    g.refdes.sort(compareRefdes);
    lines.push({
      item: g.value || g.footprint || g.refdes[0] || 'component',
      value: g.value,
      footprint: g.footprint,
      mpn: g.mpn,
      dnp: g.dnp,
      qty: g.refdes.length,
      refdes: g.refdes,
    });
  }

  lines.sort((a, b) => compareRefdes(a.refdes[0] ?? '', b.refdes[0] ?? ''));
  return { lines, totalComponents, excludedDnpCount };
}

/**
 * Merge aggregated PCB BOM lines into a mechanical assembly BOM without mutating the input BOM.
 */
export function mergePcbIntoBom(
  bom: Bom,
  pcb: KicadPcbDocState | undefined,
  options: PcbBomMergeOptions = {},
): MergedAssemblyBom {
  const { lines: pcbLines, totalComponents, excludedDnpCount } = buildPcbBomLines(pcb, options);

  const mechanicalLines: MergedAssemblyBomLine[] = bom.lines.map((line) => ({ ...line }));
  const appendedPcbLines: MergedAssemblyBomLine[] = pcbLines.map((line) => ({
    item: line.item,
    parts: [...line.refdes],
    qty: line.qty,
    kind: 'pcb-component',
    size: line.footprint,
    row: line.mpn,
    material: null,
    mass: 0,
    source: pcb?.fileName ?? null,
    estimate: false,
    ...(line.mpn ? { partNumber: line.mpn } : {}),
    refdes: line.refdes,
    mpn: line.mpn,
    dnp: line.dnp,
  }));

  return {
    lines: [...mechanicalLines, ...appendedPcbLines],
    pcbLines,
    totalMechanicalLines: mechanicalLines.length,
    totalPcbLines: pcbLines.length,
    totalPcbComponents: totalComponents,
    excludedDnpCount,
  };
}
