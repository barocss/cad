#!/usr/bin/env node
/**
 * Demo 2 CLI — Instant DXF-to-3D CNC Sheet/Plate Quoter.
 * Usage:
 *   node cli.mjs sample-bracket.dxf --thickness 6 --material al6061 --qty 10 [--out ./quote-out]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { MATERIALS, quoteDxfPart } from './quoter.js';

const args = process.argv.slice(2);
const dxfPath = args.find(arg => !arg.startsWith('--')) ?? 'sample-bracket.dxf';
const readFlag = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const thicknessMm = Number(readFlag('--thickness', '6'));
const material = readFlag('--material', 'al6061');
const quantity = Number(readFlag('--qty', '1'));
const outDir = readFlag('--out', '');

if (!(material in MATERIALS)) {
  console.error(`Unknown material "${material}". Supported: ${Object.keys(MATERIALS).join(', ')}`);
  process.exit(1);
}

const dxfText = readFileSync(resolve(process.cwd(), dxfPath), 'utf8');
const quote = quoteDxfPart(dxfText, {
  thicknessMm,
  material,
  quantity,
  partName: basename(dxfPath, '.dxf'),
});

console.log(
  JSON.stringify(
    {
      partName: quote.partName,
      material: quote.material.label,
      stockSizeMm: quote.stockSizeMm,
      holeCount: quote.holeCount,
      cutPerimeterMm: quote.cutPerimeterMm,
      volumeMm3: quote.volumeMm3,
      massGrams: quote.massGrams,
      stockRemovalPct: Number((quote.stockRemovalRatio * 100).toFixed(1)),
      unitPriceUsd: quote.unitPriceUsd,
      totalPriceUsd: quote.totalPriceUsd,
      brepValid: quote.brepValid,
      dfmChecks: quote.dfmChecks,
      elapsedMs: quote.elapsedMs,
    },
    null,
    2,
  ),
);

if (outDir) {
  const absOut = resolve(process.cwd(), outDir);
  mkdirSync(absOut, { recursive: true });
  writeFileSync(resolve(absOut, `${quote.partName}.step`), quote.step, 'utf8');
  writeFileSync(resolve(absOut, `${quote.partName}-4view.svg`), quote.svg, 'utf8');
  console.log(`Wrote STEP & 4-view HLR SVG to ${absOut}`);
}
