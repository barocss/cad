export interface BomItemInput {
  /** Stable part identifier used as the aggregation key. */
  partNumber: string;
  /** Human-readable part name. */
  name: string;
  /** Positive integer quantity. */
  quantity: number;
  /** Optional material label. */
  material?: string;
  /** Optional mass per unit in kilograms (>= 0). */
  unitMassKg?: number;
  /** Optional unit cost in currency units (>= 0). */
  unitCost?: number;
}

export interface AggregatedBomRow {
  partNumber: string;
  name: string;
  quantity: number;
  material: string;
  unitMassKg: number | null;
  totalMassKg: number | null;
  unitCost: number | null;
  totalCost: number | null;
}

function assertNonEmpty(name: string, value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new RangeError(`${name} must be a non-empty string`);
  }
  return trimmed;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer, received ${value}`);
  }
}

function assertOptionalNonNegative(name: string, value: number | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${value}`);
  }
  return value;
}

function escapeCsvCell(value: string): string {
  if (value.includes('"') || value.includes(',') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Aggregates BOM entries by `partNumber` and returns rows sorted deterministically by `partNumber`.
 */
export function aggregateBomItems(items: readonly BomItemInput[]): AggregatedBomRow[] {
  const grouped = new Map<string, AggregatedBomRow>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const partNumber = assertNonEmpty(`items[${i}].partNumber`, item.partNumber);
    const name = assertNonEmpty(`items[${i}].name`, item.name);
    assertPositiveInteger(`items[${i}].quantity`, item.quantity);
    const unitMassKg = assertOptionalNonNegative(`items[${i}].unitMassKg`, item.unitMassKg);
    const unitCost = assertOptionalNonNegative(`items[${i}].unitCost`, item.unitCost);
    const material = (item.material ?? '').trim();

    const existing = grouped.get(partNumber);
    if (!existing) {
      grouped.set(partNumber, {
        partNumber,
        name,
        quantity: item.quantity,
        material,
        unitMassKg,
        totalMassKg: unitMassKg !== null ? unitMassKg * item.quantity : null,
        unitCost,
        totalCost: unitCost !== null ? unitCost * item.quantity : null,
      });
    } else {
      const nextQty = existing.quantity + item.quantity;
      existing.quantity = nextQty;
      if (existing.material.length === 0 && material.length > 0) {
        existing.material = material;
      }
      if (existing.unitMassKg === null && unitMassKg !== null) {
        existing.unitMassKg = unitMassKg;
      }
      if (existing.unitCost === null && unitCost !== null) {
        existing.unitCost = unitCost;
      }
      existing.totalMassKg = existing.unitMassKg !== null ? existing.unitMassKg * nextQty : null;
      existing.totalCost = existing.unitCost !== null ? existing.unitCost * nextQty : null;
    }
  }

  return Array.from(grouped.values()).sort((a, b) => a.partNumber.localeCompare(b.partNumber));
}

/**
 * Formats aggregated BOM rows as an RFC 4180 CSV string.
 */
export function formatBomCsv(rows: readonly AggregatedBomRow[]): string {
  const header = [
    'Part Number',
    'Name',
    'Qty',
    'Material',
    'Unit Mass (kg)',
    'Total Mass (kg)',
    'Unit Cost',
    'Total Cost',
  ].join(',');

  const lines = rows.map((row) =>
    [
      escapeCsvCell(row.partNumber),
      escapeCsvCell(row.name),
      String(row.quantity),
      escapeCsvCell(row.material),
      row.unitMassKg !== null ? row.unitMassKg.toFixed(4) : '',
      row.totalMassKg !== null ? row.totalMassKg.toFixed(4) : '',
      row.unitCost !== null ? row.unitCost.toFixed(2) : '',
      row.totalCost !== null ? row.totalCost.toFixed(2) : '',
    ].join(','),
  );

  return [header, ...lines].join('\n');
}

/**
 * Formats aggregated BOM rows as a Markdown table with optional mass/cost totals.
 */
export function formatBomMarkdown(rows: readonly AggregatedBomRow[]): string {
  const lines = [
    '| Part Number | Name | Qty | Material | Unit Mass (kg) | Total Mass (kg) | Unit Cost | Total Cost |',
    '| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |',
  ];

  let totalMass = 0;
  let hasMass = false;
  let totalCost = 0;
  let hasCost = false;

  for (const row of rows) {
    if (row.totalMassKg !== null) {
      totalMass += row.totalMassKg;
      hasMass = true;
    }
    if (row.totalCost !== null) {
      totalCost += row.totalCost;
      hasCost = true;
    }
    lines.push(
      `| ${escapeMarkdownCell(row.partNumber)} | ${escapeMarkdownCell(row.name)} | ${row.quantity} | ${escapeMarkdownCell(row.material || '-')} | ${row.unitMassKg !== null ? row.unitMassKg.toFixed(3) : '-'} | ${row.totalMassKg !== null ? row.totalMassKg.toFixed(3) : '-'} | ${row.unitCost !== null ? row.unitCost.toFixed(2) : '-'} | ${row.totalCost !== null ? row.totalCost.toFixed(2) : '-'} |`,
    );
  }

  if (hasMass || hasCost) {
    const summaryParts: string[] = [];
    if (hasMass) {
      summaryParts.push(`Total Mass: ${totalMass.toFixed(3)} kg`);
    }
    if (hasCost) {
      summaryParts.push(`Total Cost: ${totalCost.toFixed(2)}`);
    }
    lines.push('', summaryParts.join(' | '));
  }

  return lines.join('\n');
}
