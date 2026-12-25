import type { CutList } from './frame-cutlist.js';

export interface NestedStockBar {
  readonly barIndex: number;
  readonly stockLengthMm: number;
  readonly cutsMm: readonly number[];
  readonly usedLengthMm: number;
  readonly kerfLossMm: number;
  readonly wasteLengthMm: number;
}

export interface LinearNestingResult {
  readonly stockLengthMm: number;
  readonly kerfMm: number;
  readonly bars: readonly NestedStockBar[];
  readonly totalStockMm: number;
  readonly totalCutMm: number;
  readonly totalKerfMm: number;
  readonly totalWasteMm: number;
  readonly utilization: number;
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Packs 1D member cut lengths into fixed-length stock bars using First-Fit Decreasing (FFD)
 * accounting for saw kerf between adjacent cuts on the same bar.
 */
export function nestCutLengths1D(
  lengthsMm: readonly number[],
  stockLengthMm: number,
  kerfMm: number = 0,
): LinearNestingResult {
  assertPositiveFinite(stockLengthMm, 'stockLengthMm');
  if (!Number.isFinite(kerfMm) || kerfMm < 0) {
    throw new Error('kerfMm must be a non-negative finite number');
  }

  const sorted = [...lengthsMm].sort((a, b) => b - a);
  for (const len of sorted) {
    assertPositiveFinite(len, 'cut length');
    if (len > stockLengthMm) {
      throw new Error(`Cut length ${len} mm exceeds stock length ${stockLengthMm} mm`);
    }
  }

  const bars: { cuts: number[]; used: number }[] = [];
  for (const len of sorted) {
    let placed = false;
    for (const bar of bars) {
      const added = bar.cuts.length > 0 ? kerfMm + len : len;
      if (bar.used + added <= stockLengthMm + 1e-9) {
        bar.cuts.push(len);
        bar.used += added;
        placed = true;
        break;
      }
    }
    if (!placed) {
      bars.push({ cuts: [len], used: len });
    }
  }

  const outBars: NestedStockBar[] = bars.map((b, i) => ({
    barIndex: i + 1,
    stockLengthMm,
    cutsMm: b.cuts,
    usedLengthMm: b.used,
    kerfLossMm: Math.max(0, b.cuts.length - 1) * kerfMm,
    wasteLengthMm: Math.max(0, stockLengthMm - b.used),
  }));

  const totalStockMm = outBars.length * stockLengthMm;
  const totalCutMm = sorted.reduce((acc, v) => acc + v, 0);
  const totalKerfMm = outBars.reduce((acc, b) => acc + b.kerfLossMm, 0);
  const totalWasteMm = outBars.reduce((acc, b) => acc + b.wasteLengthMm, 0);
  const utilization = totalStockMm > 0 ? totalCutMm / totalStockMm : 0;

  return {
    stockLengthMm,
    kerfMm,
    bars: outBars,
    totalStockMm,
    totalCutMm,
    totalKerfMm,
    totalWasteMm,
    utilization,
  };
}

/**
 * Formats a frame cut list as a compact Markdown BOM table for shop drawings and PR reports.
 */
export function formatCutListMarkdown(list: CutList): string {
  const lines: string[] = [
    '| Item | Section | Qty | Axis Length (mm) | Long Point (mm) | Unit Mass (g) | Total Mass (g) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const r of list.rows) {
    lines.push(
      `| ${r.item} | ${r.section} | ${r.quantity} | ${r.axisLength.toFixed(1)} | ${r.longPoint.toFixed(1)} | ${r.mass.toFixed(1)} | ${r.totalMass.toFixed(1)} |`,
    );
  }

  lines.push(
    `| **Total** | — | **${list.totals.quantity}** | **${list.totals.axisLength.toFixed(1)}** | — | — | **${list.totals.mass.toFixed(1)}** |`,
  );

  return lines.join('\n');
}
