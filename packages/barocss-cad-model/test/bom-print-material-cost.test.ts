import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { withLook } from '../src/util/bodyLook';
import { commands, type Ctx } from '../src/app/commands';
import { bomPanelDataOf, purchaseCsv } from '../src/bom/bom';
import { withFastenerInstance } from '../src/app/fasteners';
import { withSampleRows } from './person-file';
import { isRefusal } from '../src/engine/refusal';
import {
  DEFAULT_PRINT_MATERIAL_ASSUMPTIONS,
  normalizeMaterialPriceTable,
  estimatePrintedPartMaterialUsage,
  attachPrintMaterialCostsToBom,
  computeBomPrintMaterialCostsOf,
  computeBomPrintMaterialCosts,
  purchaseCsvWithPrintMaterialCosts,
  formatBomPrintMaterialCostCsv,
  queryBomPrintMaterialCosts,
  type MaterialPriceTableInput,
} from '../src/api';
import { computeBomPrintMaterialCostsOf as appComputeBomPrintMaterialCostsOf } from '../src/app';

const syncEval = (d: StudioDoc) => evaluateDoc(d, 2);
const asyncEval = async (d: StudioDoc) => evaluateDoc(d, 2);

function makeBoxPart(width: number, depth: number, height: number, materialId: string | null): StudioDoc {
  let doc = rectanglePart(width, depth, height);
  const res = syncEval(doc);
  assert.ok(res.ok && res.bodies.length === 1);
  if (materialId !== null) {
    doc = withLook(doc, res.bodies[0], { material: materialId });
  }
  return doc;
}

function makeBoughtFastenerPart(): StudioDoc {
  const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const shaftCmd = commands.find(c => c.id === 'shaft')!;
  const keyCmd = commands.find(c => c.id === 'key')!;
  const doc = shaftCmd.build!(blank, shaftCmd.defaults!(blank));
  const evalRes = syncEval(doc);
  assert.ok(evalRes.ok);
  const ctx: Ctx = {
    doc,
    bodies: evalRes.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
  return keyCmd.build!(ctx, { ...keyCmd.defaults!(ctx), h: 6 });
}

function addBoughtSocketScrew(doc: StudioDoc, x: number, y: number): StudioDoc {
  return withFastenerInstance(doc, {
    kind: 'socket-screw',
    size: 'M6',
    length: '20',
    joint: 'free',
    grip: 10,
    holeD: 0,
    holeDepth: 0,
    through: '0',
    insert: 'instance',
    model: 'cosmetic',
    x,
    y,
    z: 0,
    up: '+z',
  });
}

/** Minimal RFC-4180 CSV parser for verifying exported cell equality. */
function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"' && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

test('estimatePrintedPartMaterialUsage: exact closed-form shell/core/support/infill math & explicit assumptions', () => {
  // 20x20x20 mm cube: V = 8000 mm^3, A = 2400 mm^2, hydraulic half-thickness r_h = 3V/A = 10 mm.
  // With wallThickness = 1.2 mm: core = (20 - 2.4)^3 = 17.6^3 = 5451.776 mm^3, shell = 2548.224 mm^3.
  const solid = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 1.0, wallThicknessMm: 1.2, includeSupports: false },
  });
  assert.equal(solid.source, 'estimated');
  assert.equal(solid.assumptions.shellVolumeMethod, 'surface_area_hydraulic');
  assert.equal(solid.assumptions.densitySource, 'builtin_material');
  assert.equal(solid.assumptions.materialDensityGPerCm3, 1.24);
  assert.equal(solid.massGrams, 9.92); // exact 8000 * 1.24 * 1e-3
  assert.equal(solid.estimatedMassGrams, 9.92);
  assert.equal(solid.actualMassGrams, null);
  assert.equal(solid.actualVsEstimatedDeltaGrams, null);

  const infill20 = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 0.2, wallThicknessMm: 1.2, includeSupports: false },
  });
  const expectedCore = Math.pow(17.6, 3);
  const expectedShell = 8000 - expectedCore;
  const expectedEff20 = expectedShell + expectedCore * 0.2;
  assert.ok(Math.abs(infill20.assumptions.coreVolumeMm3 - expectedCore) < 1e-5);
  assert.ok(Math.abs(infill20.assumptions.shellVolumeMm3 - expectedShell) < 1e-5);
  assert.ok(Math.abs(infill20.massGrams - expectedEff20 * 1.24 * 1e-3) < 1e-5);
  assert.match(infill20.assumptionSummary, /infill 20%/);
  assert.match(infill20.assumptionSummary, /wall 1\.2mm/);
  assert.match(infill20.assumptionSummary, /supports no/);
  assert.match(infill20.assumptionSummary, /density 1\.24g\/cm³/);

  const infill50 = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 0.5, wallThicknessMm: 1.2, includeSupports: false },
  });
  const infill0 = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 0.0, wallThicknessMm: 1.2, includeSupports: false },
  });
  assert.ok(infill0.massGrams < infill20.massGrams);
  assert.ok(infill20.massGrams < infill50.massGrams);
  assert.ok(infill50.massGrams < solid.massGrams);

  const withSupports = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 0.2, wallThicknessMm: 1.2, includeSupports: true, supportOverheadRatio: 0.15 },
  });
  assert.ok(Math.abs(withSupports.massGrams - infill20.massGrams * 1.15) < 1e-5);
  assert.equal(withSupports.assumptions.includeSupports, true);
  assert.equal(withSupports.assumptions.supportOverheadRatio, 0.15);
  assert.match(withSupports.assumptionSummary, /supports yes \(\+15%\)/);

  // Thin wall clamping: wallThicknessMm >= r_h -> 100% shell, 0 core.
  const thin = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 0.1, wallThicknessMm: 12 },
  });
  assert.equal(thin.assumptions.coreVolumeMm3, 0);
  assert.equal(thin.assumptions.shellVolumeMm3, 8000);
  assert.equal(thin.massGrams, 9.92);

  // Volume-only estimation (equivalent sphere method) & zero volume edge case.
  const volOnly = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    materialId: 'petg',
  });
  assert.equal(volOnly.assumptions.shellVolumeMethod, 'equivalent_sphere');
  assert.equal(volOnly.assumptions.infillRatio, DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.infillRatio);
  assert.equal(volOnly.assumptions.materialDensityGPerCm3, 1.27);
  assert.ok(volOnly.massGrams > 0 && volOnly.massGrams < 8000 * 1.27 * 1e-3);

  const zeroVol = estimatePrintedPartMaterialUsage({
    volumeMm3: 0,
    materialId: 'pla',
  });
  assert.equal(zeroVol.massGrams, 0);
  assert.equal(zeroVol.assumptions.shellVolumeMethod, 'zero_volume');
});

test('estimatePrintedPartMaterialUsage: external slicer actuals override estimates and preserve provenance', () => {
  const actual = estimatePrintedPartMaterialUsage({
    volumeMm3: 8000,
    surfaceAreaMm2: 2400,
    materialId: 'pla',
    assumptions: { infillRatio: 0.2, wallThicknessMm: 1.2 },
    slicerActual: {
      actualGrams: 5.4,
      slicerName: 'external-fdm-slicer',
      profileName: '0.20mm-structural',
      recordedAt: '2026-12-29',
      sourceNote: 'bench-run-42',
    },
  });
  assert.equal(actual.source, 'slicer_actual');
  assert.equal(actual.massGrams, 5.4);
  assert.ok(actual.estimatedMassGrams !== null && Math.abs(actual.estimatedMassGrams - 4.511838) < 1e-5);
  assert.ok(actual.actualVsEstimatedDeltaGrams !== null && Math.abs(actual.actualVsEstimatedDeltaGrams - (5.4 - actual.estimatedMassGrams!)) < 1e-5);
  assert.equal(actual.slicerActual?.slicerName, 'external-fdm-slicer');
  assert.match(actual.assumptionSummary, /slicer actual 5\.4g \(external-fdm-slicer \/ 0\.20mm-structural\)/);

  // Slicer actual works even for custom material with no density table entry.
  const actualNoDensity = estimatePrintedPartMaterialUsage({
    volumeMm3: 5000,
    materialId: 'custom-composite',
    actualGrams: 7.25,
  });
  assert.equal(actualNoDensity.source, 'slicer_actual');
  assert.equal(actualNoDensity.massGrams, 7.25);
  assert.equal(actualNoDensity.estimatedMassGrams, null);
  assert.equal(actualNoDensity.assumptions.densitySource, 'slicer_actual_only');
});

test('mixed assembly (bought + priced printed + slicer actual + unpriced): BOM subtotal, unpriced separation, infill sensitivity, qty scaling, CSV & agent parity', async () => {
  const plaHousing = makeBoxPart(20, 20, 20, 'pla');
  const petgBracket = makeBoxPart(40, 20, 10, 'petg');
  const tpuCover = makeBoxPart(30, 20, 6, 'tpu-95a');

  const makeAssembly = (plaQty: number): StudioDoc => {
    const instances: PartInstance[] = [];
    for (let i = 0; i < plaQty; i++) {
      instances.push({
        id: `pla_${i}`,
        name: 'PLA Housing',
        doc: plaHousing,
        position: [i * 30, 0, 0],
        rotation: [0, 0, 0],
      });
    }
    instances.push(
      { id: 'petg_0', name: 'PETG Bracket', doc: petgBracket, position: [0, 40, 0], rotation: [0, 0, 0] },
      { id: 'tpu_0', name: 'TPU Cover', doc: tpuCover, position: [60, 40, 0], rotation: [0, 0, 0] },
    );
    let asm: StudioDoc = withSampleRows({ ...emptyDoc(), instances });
    asm = addBoughtSocketScrew(asm, 100, 0);
    asm = addBoughtSocketScrew(asm, 120, 0);
    return asm;
  };

  const doc = makeAssembly(2);
  const snapshotBefore = JSON.stringify(doc);

  const materialPrices: MaterialPriceTableInput = {
    pla: { pricePerKg: 25, currency: 'USD', source: 'spool-invoice-2026', asOfDate: '2026-12-20' },
    petg: { pricePerGram: 0.032, currency: 'USD', source: 'vendor-catalog', asOfDate: '2026-12-21' },
    // Notice: 'tpu-95a' is intentionally NOT priced!
  };

  const opts20 = {
    materialPrices,
    materialDensities: { 'tpu-95a': 1.21 },
    defaultAssumptions: { infillRatio: 0.2, wallThicknessMm: 1.2, includeSupports: false },
    slicerActuals: {
      'PETG Bracket': { actualGrams: 11.5, slicerName: 'barocss-slicer', profileName: '0.2mm-petg' },
    },
  };

  const syncReport = computeBomPrintMaterialCostsOf(doc, syncEval, opts20);
  const asyncReport = await computeBomPrintMaterialCosts(doc, asyncEval, opts20);
  const appReport = appComputeBomPrintMaterialCostsOf(doc, syncEval, opts20);
  assert.deepEqual(asyncReport, syncReport);
  assert.deepEqual(appReport, syncReport);
  assert.equal(JSON.stringify(doc), snapshotBefore, 'computeBomPrintMaterialCosts must not mutate StudioDoc');

  // Verify bought line separation (2x M6x20 socket screws merged into 1 bought fastener line).
  assert.equal(syncReport.boughtLines.length, 1);
  assert.equal(syncReport.boughtLines[0].kind, 'fastener');
  assert.equal(syncReport.boughtLines[0].qty, 2);
  assert.equal(syncReport.boughtLines[0].pricingStatus, 'not_applicable');
  assert.equal(syncReport.boughtLines[0].unitMaterialCost, null);

  // Verify fabrication rows.
  assert.equal(syncReport.fabricationLines.length, 3);
  const plaRow = syncReport.fabricationLines.find(l => l.item === 'PLA Housing')!;
  const petgRow = syncReport.fabricationLines.find(l => l.item === 'PETG Bracket')!;
  const tpuRow = syncReport.fabricationLines.find(l => l.item === 'TPU Cover')!;

  // PLA Housing (qty = 2, estimated, priced at $25/kg = $0.025/g).
  assert.equal(plaRow.qty, 2);
  assert.equal(plaRow.usageSource, 'estimated');
  assert.equal(plaRow.pricingStatus, 'priced');
  assert.ok(Math.abs(plaRow.unitMassGrams! - 4.511838) < 1e-5);
  assert.ok(Math.abs(plaRow.totalMassGrams! - plaRow.unitMassGrams! * 2) < 1e-5);
  assert.ok(Math.abs(plaRow.unitMaterialCost! - plaRow.unitMassGrams! * 0.025) < 1e-5);
  assert.ok(Math.abs(plaRow.totalMaterialCost! - plaRow.totalMassGrams! * 0.025) < 1e-5);
  assert.equal(plaRow.currency, 'USD');

  // PETG Bracket (qty = 1, slicer_actual 11.5g overrides estimate, priced at $0.032/g).
  assert.equal(petgRow.qty, 1);
  assert.equal(petgRow.usageSource, 'slicer_actual');
  assert.equal(petgRow.unitMassGrams, 11.5);
  assert.equal(petgRow.totalMassGrams, 11.5);
  assert.equal(petgRow.unitMaterialCost, 0.368); // exact 11.5 * 0.032
  assert.equal(petgRow.totalMaterialCost, 0.368);
  assert.ok(petgRow.usage!.estimatedMassGrams !== null && petgRow.usage!.estimatedMassGrams !== 11.5);

  // TPU Cover (unpriced -> MUST NOT be 0!).
  assert.equal(tpuRow.pricingStatus, 'unpriced');
  assert.equal(tpuRow.unitMaterialCost, null);
  assert.equal(tpuRow.totalMaterialCost, null);
  assert.equal(tpuRow.currency, null);
  assert.ok(tpuRow.unitMassGrams! > 0);
  assert.match(tpuRow.unpricedReason!, /tpu-95a/);
  assert.equal(syncReport.unpricedParts.length, 1);
  assert.equal(syncReport.unpricedParts[0].item, 'TPU Cover');
  assert.equal(syncReport.unpricedParts[0].totalMassGrams, tpuRow.totalMassGrams);

  // Summary subtotal & provenance split.
  const expectedSubtotal = Number((plaRow.totalMaterialCost! + petgRow.totalMaterialCost!).toFixed(6));
  assert.equal(syncReport.summary.fabricationMaterialSubtotal, expectedSubtotal);
  assert.equal(syncReport.summary.currency, 'USD');
  assert.equal(syncReport.summary.hasUnpricedParts, true);
  assert.equal(syncReport.summary.subtotalComplete, false);
  assert.equal(syncReport.summary.pricedLineCount, 2);
  assert.equal(syncReport.summary.unpricedLineCount, 1);
  assert.equal(syncReport.summary.estimatedLineCount, 2);
  assert.equal(syncReport.summary.slicerActualLineCount, 1);
  assert.equal(syncReport.summary.totalSlicerActualGrams, 11.5);
  assert.ok(Math.abs(syncReport.summary.totalEstimatedGrams - (plaRow.totalMassGrams! + tpuRow.totalMassGrams!)) < 1e-5);

  // Changing infillRatio (0.2 -> 0.6) deterministically updates PLA usage & cost, while slicer_actual PETG stays fixed!
  const report60 = computeBomPrintMaterialCostsOf(doc, syncEval, {
    ...opts20,
    defaultAssumptions: { infillRatio: 0.6, wallThicknessMm: 1.2, includeSupports: false },
  });
  const plaRow60 = report60.fabricationLines.find(l => l.item === 'PLA Housing')!;
  const petgRow60 = report60.fabricationLines.find(l => l.item === 'PETG Bracket')!;
  assert.ok(plaRow60.unitMassGrams! > plaRow.unitMassGrams!);
  assert.ok(plaRow60.totalMaterialCost! > plaRow.totalMaterialCost!);
  assert.equal(petgRow60.unitMassGrams, 11.5, 'slicer_actual overrides infill assumption changes');
  assert.equal(petgRow60.totalMaterialCost, 0.368);
  assert.ok(report60.summary.fabricationMaterialSubtotal! > syncReport.summary.fabricationMaterialSubtotal!);

  // Quantity scaling (qty 2 -> 4): total mass & cost scale by exact 2x!
  const docQty4 = makeAssembly(4);
  const reportQty4 = computeBomPrintMaterialCostsOf(docQty4, syncEval, opts20);
  const plaRowQty4 = reportQty4.fabricationLines.find(l => l.item === 'PLA Housing')!;
  assert.equal(plaRowQty4.qty, 4);
  assert.equal(plaRowQty4.unitMassGrams, plaRow.unitMassGrams);
  assert.ok(Math.abs(plaRowQty4.totalMassGrams! - plaRow.totalMassGrams! * 2) < 1e-5);
  assert.ok(Math.abs(plaRowQty4.totalMaterialCost! - plaRow.totalMaterialCost! * 2) < 1e-5);

  // CSV export and agent query parity!
  const csv = purchaseCsvWithPrintMaterialCosts(report60);
  assert.equal(formatBomPrintMaterialCostCsv(report60), csv);
  const parsed = parseCsv(csv);
  const header = parsed[0];
  const col = (name: string) => header.indexOf(name);
  const agentAll = queryBomPrintMaterialCosts(report60, { includeBought: true });
  assert.equal(agentAll.fabricationMaterialSubtotal, report60.summary.fabricationMaterialSubtotal);
  assert.equal(agentAll.unpricedParts.length, 1);

  for (const agentRow of agentAll.rows) {
    const csvRow = parsed.slice(1).find(r => Number(r[col('item no.')]) === agentRow.itemNo);
    assert.ok(csvRow, `CSV row missing for itemNo=${agentRow.itemNo}`);
    assert.equal(csvRow[col('item')], agentRow.item);
    assert.equal(Number(csvRow[col('qty')]), agentRow.qty);
    assert.equal(csvRow[col('pricing status')], agentRow.pricingStatus);
    assert.equal(csvRow[col('usage source')], agentRow.usageSource ?? '');
    assert.equal(csvRow[col('unit mass (g)')], agentRow.unitMassGrams === null ? '' : String(agentRow.unitMassGrams));
    assert.equal(csvRow[col('total mass (g)')], agentRow.totalMassGrams === null ? '' : String(agentRow.totalMassGrams));
    assert.equal(csvRow[col('unit material cost')], agentRow.unitMaterialCost === null ? '' : String(agentRow.unitMaterialCost));
    assert.equal(csvRow[col('total material cost')], agentRow.totalMaterialCost === null ? '' : String(agentRow.totalMaterialCost));
    assert.equal(csvRow[col('assumption summary')], agentRow.assumptionSummary ?? '');
  }
  // Explicitly confirm unpriced TPU row has blank cost cells in CSV (never '0').
  const tpuCsvRow = parsed.slice(1).find(r => r[col('item')] === 'TPU Cover')!;
  assert.equal(tpuCsvRow[col('pricing status')], 'unpriced');
  assert.equal(tpuCsvRow[col('unit material cost')], '');
  assert.equal(tpuCsvRow[col('total material cost')], '');

  // Filtered agent queries.
  const onlyUnpriced = queryBomPrintMaterialCosts(report60, { pricingStatus: 'unpriced' });
  assert.deepEqual(onlyUnpriced.rows.map(r => r.item), ['TPU Cover']);
  const onlyActual = queryBomPrintMaterialCosts(report60, { usageSource: 'slicer_actual' });
  assert.deepEqual(onlyActual.rows.map(r => r.item), ['PETG Bracket']);

  // Existing purchaseCsv stays unchanged.
  const rawPanel = bomPanelDataOf(doc, syncEval);
  const rawCsvLines = purchaseCsv(rawPanel, true).trim().split('\n');
  assert.equal(rawCsvLines[0], 'item no.,item,qty,kind,size,row,catalogue,source,estimate');
});

test('all-unpriced BOM returns fabricationMaterialSubtotal: null (never 0) and bought shaft elements stay excluded', () => {
  const doc = makeBoughtFastenerPart();
  const report = computeBomPrintMaterialCostsOf(doc, syncEval, {
    defaultAssumptions: { infillRatio: 0.25, materialDensityGPerCm3: 1.24 },
  }, 'printed-shaft');
  assert.equal(report.boughtLines.length, 1); // bought key
  assert.equal(report.fabricationLines.length, 1);
  assert.equal(report.unpricedParts.length, 1);
  assert.equal(report.summary.fabricationMaterialSubtotal, null);
  assert.equal(report.summary.currency, null);
  assert.equal(report.summary.hasUnpricedParts, true);
  assert.equal(report.summary.subtotalComplete, false);
});

test('processScope additive_only excludes CNC metal parts and nested sub-assembly avoids double-counting', () => {
  const plaPart = makeBoxPart(20, 20, 20, 'pla');
  const alPlate = makeBoxPart(40, 40, 5, 'al6061');
  const subAsm: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'c1', name: 'PLA Clip', doc: plaPart, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'c2', name: 'PLA Clip', doc: plaPart, position: [30, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  const top: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'sub1', name: 'Clip Subassembly', doc: subAsm, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'plate1', name: 'CNC Plate', doc: alPlate, position: [0, 60, 0], rotation: [0, 0, 0] },
    ],
  };

  const report = computeBomPrintMaterialCostsOf(top, syncEval, {
    processScope: 'additive_only',
    materialPrices: [
      { materialId: 'pla', pricePerKg: 20, currency: 'USD', source: 'catalog', asOfDate: '2026-12-29' },
    ],
    defaultAssumptions: { infillRatio: 0.2, wallThicknessMm: 1.2 },
  });

  // Subassembly header line is 'assembly' (not double-counted), CNC plate is 'non_printed_fabrication', only leaf PLA Clip ×2 is printed!
  assert.equal(report.lines.find(l => l.item === 'Clip Subassembly')!.lineKind, 'assembly');
  assert.equal(report.lines.find(l => l.item === 'CNC Plate')!.lineKind, 'non_printed_fabrication');
  assert.equal(report.fabricationLines.length, 1);
  assert.equal(report.fabricationLines[0].item, 'PLA Clip');
  assert.equal(report.fabricationLines[0].qty, 2);
  assert.equal(report.summary.subtotalComplete, true);
  assert.equal(report.summary.hasUnpricedParts, false);
  assert.equal(report.summary.printedTotalQty, 2);
});

test('CSV export neutralizes spreadsheet formula injection in item names and price provenance', () => {
  const pla = makeBoxPart(20, 20, 20, 'pla');
  const doc: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'p1', name: '=CMD("calc")', doc: pla, position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  const report = computeBomPrintMaterialCostsOf(doc, syncEval, {
    materialPrices: {
      pla: { pricePerKg: 20, currency: 'USD', source: '+HYPERLINK("bad")', asOfDate: '2026-12-29' },
    },
  });
  const csv = purchaseCsvWithPrintMaterialCosts(report);
  const rows = parseCsv(csv);
  assert.equal(rows[1][1], `'=CMD("calc")`);
  assert.equal(rows[1][17], `'+HYPERLINK("bad")`);
});

test('strict input guards: refuse negative/NaN/Infinity prices, <=0 density, out-of-range infill, mixed currency, conflicting overrides & bad qty', () => {
  // 1. Price table guards
  for (const badTable of [
    { pla: { pricePerKg: -1, currency: 'USD', source: 's', asOfDate: '2026-12-29' } },
    { pla: { pricePerKg: Number.NaN, currency: 'USD', source: 's', asOfDate: '2026-12-29' } },
    { pla: { pricePerKg: Number.POSITIVE_INFINITY, currency: 'USD', source: 's', asOfDate: '2026-12-29' } },
    { pla: { pricePerGram: -0.01, currency: 'USD', source: 's', asOfDate: '2026-12-29' } },
    { pla: { currency: 'USD', source: 's', asOfDate: '2026-12-29' } }, // missing price
    { pla: { pricePerKg: 25, pricePerGram: 0.05, currency: 'USD', source: 's', asOfDate: '2026-12-29' } }, // conflicting
    { pla: { pricePerKg: 25, currency: 'US', source: 's', asOfDate: '2026-12-29' } }, // bad currency
    { pla: { pricePerKg: 25, currency: 'USD', source: '   ', asOfDate: '2026-12-29' } }, // empty source
    { pla: { pricePerKg: 25, currency: 'USD', source: 's', asOfDate: '2026-02-30' } }, // invalid calendar date
    { pla: { pricePerKg: 25, currency: 'USD', source: 's', asOfDate: 'yesterday' } },
    [
      { materialId: 'PLA', pricePerKg: 25, currency: 'USD', source: 's', asOfDate: '2026-12-29' },
      { materialId: 'pla', pricePerKg: 26, currency: 'USD', source: 's', asOfDate: '2026-12-29' },
    ],
  ] as MaterialPriceTableInput[]) {
    assert.throws(
      () => normalizeMaterialPriceTable(badTable),
      err => isRefusal(err, 'PRINT_COST_INVALID_PRICE'),
      `Expected PRINT_COST_INVALID_PRICE for ${JSON.stringify(badTable)}`,
    );
  }

  // 2. Density <= 0 / NaN / Infinity / missing
  for (const badDensity of [0, -1.24, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => estimatePrintedPartMaterialUsage({ volumeMm3: 1000, materialId: 'pla', assumptions: { materialDensityGPerCm3: badDensity } }),
      err => isRefusal(err, 'PRINT_COST_INVALID_DENSITY'),
    );
  }
  assert.throws(
    () => estimatePrintedPartMaterialUsage({ volumeMm3: 1000, materialId: 'unknown-polymer' }),
    err => isRefusal(err, 'PRINT_COST_DENSITY_MISSING'),
  );

  // 3. Out-of-range infill
  for (const badInfill of [-0.001, 1.001, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => estimatePrintedPartMaterialUsage({ volumeMm3: 1000, materialId: 'pla', assumptions: { infillRatio: badInfill } }),
      err => isRefusal(err, 'PRINT_COST_INVALID_INFILL'),
    );
  }

  // 4. Negative / NaN / impossible geometry or slicer actuals
  for (const badInput of [
    { volumeMm3: -1, materialId: 'pla' },
    { volumeMm3: Number.NaN, materialId: 'pla' },
    { volumeMm3: 1000, surfaceAreaMm2: 0, materialId: 'pla' },
    { volumeMm3: 1000, surfaceAreaMm2: -5, materialId: 'pla' },
    { volumeMm3: 1000, materialId: 'pla', assumptions: { wallThicknessMm: -0.4 } },
    { volumeMm3: 1000, materialId: 'pla', assumptions: { includeSupports: true, supportOverheadRatio: -0.1 } },
    { volumeMm3: 1000, materialId: 'pla', actualGrams: -2 },
    { volumeMm3: 1000, materialId: 'pla', actualGrams: 5, slicerActual: { actualGrams: 6 } },
  ]) {
    assert.throws(
      () => estimatePrintedPartMaterialUsage(badInput),
      err => isRefusal(err, 'PRINT_COST_INVALID_INPUT'),
    );
  }

  // 5. Mixed currency silent-summing refusal
  const pla = makeBoxPart(20, 20, 20, 'pla');
  const petg = makeBoxPart(20, 20, 20, 'petg');
  const mixedDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'p1', name: 'Part A', doc: pla, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'p2', name: 'Part B', doc: petg, position: [30, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  assert.throws(
    () => computeBomPrintMaterialCostsOf(mixedDoc, syncEval, {
      materialPrices: {
        pla: { pricePerKg: 25, currency: 'USD', source: 'us-vendor', asOfDate: '2026-12-29' },
        petg: { pricePerKg: 35000, currency: 'KRW', source: 'kr-vendor', asOfDate: '2026-12-29' },
      },
    }),
    err => isRefusal(err, 'PRINT_COST_CURRENCY_MISMATCH'),
  );
  assert.throws(
    () => computeBomPrintMaterialCostsOf(mixedDoc, syncEval, {
      targetCurrency: 'EUR',
      materialPrices: {
        pla: { pricePerKg: 25, currency: 'USD', source: 'us-vendor', asOfDate: '2026-12-29' },
      },
    }),
    err => isRefusal(err, 'PRINT_COST_CURRENCY_MISMATCH'),
  );

  // 6. Conflicting or partial occurrence overrides on a grouped BOM line
  const groupedDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'g1', name: 'Bracket', doc: pla, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'g2', name: 'Bracket', doc: pla, position: [30, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  assert.throws(
    () => computeBomPrintMaterialCostsOf(groupedDoc, syncEval, {
      slicerActuals: { g1: 6.0 }, // missing g2 on grouped line!
    }),
    err => isRefusal(err, 'PRINT_COST_INVALID_INPUT'),
  );
  assert.throws(
    () => computeBomPrintMaterialCostsOf(groupedDoc, syncEval, {
      slicerActuals: { g1: 6.0, g2: 7.5 }, // conflicting values on grouped line!
    }),
    err => isRefusal(err, 'PRINT_COST_INVALID_INPUT'),
  );

  // 7. Invalid qty & conflicting manual geometry in attachPrintMaterialCostsToBom
  const panel = bomPanelDataOf(groupedDoc, syncEval);
  assert.throws(
    () => attachPrintMaterialCostsToBom(
      { ...panel, bom: { ...panel.bom, lines: panel.bom.lines.map(l => ({ ...l, qty: 0 })) } },
      { g1: { volumeMm3: 8000 } },
    ),
    err => isRefusal(err, 'PRINT_COST_INVALID_INPUT'),
  );
  assert.throws(
    () => attachPrintMaterialCostsToBom(
      panel,
      { g1: { volumeMm3: 8000 }, g2: { volumeMm3: 9000 } },
    ),
    err => isRefusal(err, 'PRINT_COST_INVALID_INPUT'),
  );
});
