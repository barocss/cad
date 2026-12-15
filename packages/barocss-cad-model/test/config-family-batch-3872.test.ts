import assert from 'node:assert/strict';
import test from 'node:test';
import { withConfigurationRowIds } from '../src/doc/ids';
import type { ConfigurationDesignTable, StudioDoc } from '../src/doc/types';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import {
  addConfigurationRow,
  applyConfigurationToDoc,
  buildConfigurationBom,
  deleteConfigurationRow,
  exportConfigurationTableCsv,
  exportConfigurationTableJson,
  importConfigurationTableCsv,
  importConfigurationTableJson,
  renameConfigurationRow,
  validateConfigurationTable,
} from '../src/engine/configurations';
import {
  csvGeneralTableSource,
  exportTableContentToCsv,
  familyTableSource,
  parseCsvToTableContent,
} from '../src/drawing/familyTable';
import { checkSheetsInput } from '../src/drawing/sheets';
import { drawingInputs } from '../src/drawing/inputs';
import { buildSheets } from '../src/drawing/sheetSet';
import { readDrawing } from '../src/drawing/types';
import { sheetDxf } from '../src/io/dxf';
import { sheetsPdf } from '../src/io/pdf';
import { sheetSvg } from '../src/io/svg';
import {
  evaluateVariantRow,
  formatVariantFilename,
  formatVariantsCsv,
  selectVariantRows,
} from '../src/api/batchVariants';

function makeFourRowBracketDoc(): StudioDoc {
  const base = emptyDoc();
  return {
    ...base,
    parameters: { length: 40, width: 30, height: 15, holeR: 4 },
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'length' }, { parameter: 'width' }],
      },
      {
        id: 'n1',
        kind: 'extrude',
        sketch: 0,
        height: { parameter: 'height' },
      },
      {
        id: 'n2',
        kind: 'hole',
        parent: { node: 1, side: 'solid' },
        center: [20, 12],
        radius: { parameter: 'holeR' },
        axis: 'z',
        side: 'max',
      },
    ],
    outputs: { body: { node: 2, side: 'solid' } },
    designTable: {
      version: 1,
      defaultConfigurationId: 'Small',
      activeConfigurationId: 'Small',
      rows: [
        {
          id: 'Small',
          name: 'Small',
          partNumber: 'BRK-100',
          parameters: { length: 40.123456, width: 25, height: 12, holeR: 3 },
          suppressedFeatures: { n2: false },
        },
        {
          id: 'Medium',
          name: 'Medium',
          partNumber: 'BRK-200',
          parameters: { length: 60.25, width: 30, height: 15, holeR: 4 },
          suppressedFeatures: { n2: false },
        },
        {
          id: 'Large',
          name: 'Large',
          partNumber: 'BRK-300',
          parameters: { length: 80.5, width: 40, height: 20, holeR: 5 },
          suppressedFeatures: { n2: true },
        },
        {
          id: 'Heavy',
          name: 'Heavy',
          partNumber: 'BRK-400',
          parameters: { length: 100, width: 50, height: 25, holeR: 6 },
          parameterExpressions: { width: 'length * 0.5' },
          suppressedFeatures: { n2: false },
        },
      ],
    },
  };
}

test('#3872 AC1: immutable configuration rowId migration, never-reused deletion, and rename resilience across drawing views, family tables & assembly occurrences', () => {
  const legacyDoc = makeFourRowBracketDoc();
  // 1. Legacy saved document without rowIds gets deterministic cfg_1..cfg_4 on load
  const loaded = readStudioDoc(JSON.stringify(legacyDoc));
  assert.ok('doc' in loaded, `readStudioDoc failed: ${'error' in loaded ? loaded.error : ''}`);
  const migrated = loaded.doc;
  assert.deepEqual(
    migrated.designTable?.rows.map(r => r.rowId),
    ['cfg_1', 'cfg_2', 'cfg_3', 'cfg_4'],
  );
  assert.equal(migrated.designTable?.nextRowId, 5);

  // 2. Delete cfg_2 -> retired forever; next added row gets cfg_5 (never cfg_2)
  const delRes = deleteConfigurationRow(migrated, 'cfg_2');
  assert.equal(delRes.deletedRowId, 'cfg_2');
  assert.deepEqual(delRes.doc.designTable?.retiredRowIds, ['cfg_2']);
  const addRes = addConfigurationRow(delRes.doc, {
    id: 'Compact',
    name: 'Compact',
    partNumber: 'BRK-150',
    parameters: { length: 45, width: 28, height: 14, holeR: 3.5 },
  });
  assert.equal(addRes.rowId, 'cfg_5');
  assert.equal(addRes.doc.designTable?.nextRowId, 6);

  // 3. Validation catches retired rowId reuse and duplicate rowId
  const badReuse: ConfigurationDesignTable = {
    version: 1,
    nextRowId: 6,
    retiredRowIds: ['cfg_2'],
    rows: [
      { rowId: 'cfg_2', id: 'Reused', name: 'Reused' },
      { rowId: 'cfg_1', id: 'DupA', name: 'DupA' },
      { rowId: 'cfg_1', id: 'DupB', name: 'DupB' },
    ],
  };
  const badVal = validateConfigurationTable(migrated, badReuse);
  assert.equal(badVal.valid, false);
  const badCodes = new Set(badVal.issues.map(i => i.code));
  assert.ok(badCodes.has('CONFIG_RETIRED_ROW_ID'));
  assert.ok(badCodes.has('CONFIG_DUPLICATE_ROW_ID'));

  // 4. Bind drawing view + family table + assembly occurrence to cfg_3 ('Large'), then rename -> 'XL-Reinforced'
  const withDrawing: StudioDoc = {
    ...migrated,
    drawing: {
      ...readDrawing(undefined),
      title: 'Bracket Series',
      configurationRowId: 'cfg_3',
      tables: [
        {
          id: 'fam1',
          from: 'family',
          family: {
            parameters: ['length', 'width', 'height'],
            suppressedFeatures: ['n2'],
            includeRowId: true,
          },
          at: [10, 10],
          corner: 'top-left',
        },
      ],
    },
  };

  const beforeDrawingInputs = drawingInputs(withDrawing);
  assert.ok(typeof beforeDrawingInputs !== 'string', `drawingInputs before rename failed: ${String(beforeDrawingInputs)}`);
  const renamed = renameConfigurationRow(withDrawing, 'cfg_3', 'XL-Reinforced', { updateId: true });
  assert.equal(renamed.rowId, 'cfg_3');
  assert.equal(renamed.name, 'XL-Reinforced');

  // Drawing view bound to cfg_3 still builds cleanly after rename!
  const afterDrawingInputs = drawingInputs(renamed.doc);
  assert.ok(typeof afterDrawingInputs !== 'string', `drawingInputs after rename failed: ${String(afterDrawingInputs)}`);

  // Family table automatically reflects the renamed configuration name while preserving cfg_3
  const famAfter = familyTableSource(
    { doc: renamed.doc },
    renamed.doc.drawing?.tables?.[0]?.family,
  );
  assert.ok(!('error' in famAfter), `familyTableSource failed: ${'error' in famAfter ? famAfter.error : ''}`);
  const row3 = famAfter.rows.find(r => r[0] === 'cfg_3');
  assert.ok(row3, 'expected cfg_3 row in family table');
  assert.equal(row3[1], 'XL-Reinforced');

  // Assembly occurrence bound by configurationRowId='cfg_3' resolves cleanly even after child doc renames 'Large' -> 'XL-Reinforced'
  const childRenamed = renameConfigurationRow(migrated, 'cfg_3', 'XL-Reinforced', { updateId: true }).doc;
  const assemblyDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'inst_bracket',
        name: 'Bracket',
        doc: childRenamed,
        configurationRowId: 'cfg_3',
      },
    ],
  };
  const appliedAsm = applyConfigurationToDoc(assemblyDoc);
  assert.equal(appliedAsm.doc.instances?.[0]?.configurationRowId, 'cfg_3');
  assert.equal(appliedAsm.doc.instances?.[0]?.doc.parameters.length, 80.5);
  assert.equal(appliedAsm.doc.instances?.[0]?.doc.nodes[2]?.suppressed, true);
  const bom = buildConfigurationBom(assemblyDoc, undefined, 'TopAsm');
  assert.equal(bom.lines[0]?.partNumber, 'BRK-300');
  assert.equal(bom.lines[0]?.configurationId, 'XL-Reinforced');
});

test('#3872 AC2: 4-row Family Table & CSV-linked General Table synchronize within 1e-6 mm across SVG, PDF, and DXF outputs', () => {
  const base = makeFourRowBracketDoc();
  const doc: StudioDoc = {
    ...base,
    designTable: withConfigurationRowIds(base.designTable!),
    drawing: {
      ...readDrawing(undefined),
      title: 'Bracket Family Drawing',
      sheet: 'A3',
      tables: [
        {
          id: 'family_tbl',
          title: 'BRACKET FAMILY',
          from: 'family',
          family: {
            parameters: ['length', 'width', 'height'],
            suppressedFeatures: ['n2'],
            includeRowId: true,
          },
          at: [10, 12],
          corner: 'top-left',
        },
        {
          id: 'spec_csv_tbl',
          title: 'TORQUE & FINISH SPEC',
          from: 'csv',
          csv: {
            sourceName: 'bracket-spec.csv',
            content: 'Grade,Finish,Torque,Notes\n304,"Bead Blast, Matte",12.5,"ISO 4762"\n316L,"Passivated",14.25,"Marine"\n',
            units: { Torque: 'N·m' },
          },
          at: [200, 12],
          corner: 'top-left',
        },
      ],
    },
  };

  // Verify model-to-family-table synchronization within 1e-6 mm for all 4 rows
  const famContent = familyTableSource({ doc }, doc.drawing!.tables![0].family);
  assert.ok(!('error' in famContent));
  assert.equal(famContent.rows.length, 4);
  const expectedRows = doc.designTable!.rows;
  for (let i = 0; i < 4; i++) {
    const applied = applyConfigurationToDoc(doc, expectedRows[i].rowId!);
    const evalRes = evaluateDoc(applied.doc, 0, 8, false);
    assert.equal(evalRes.ok, true);
    const tableRow = famContent.rows[i];
    assert.equal(tableRow[0], expectedRows[i].rowId);
    assert.equal(tableRow[1], expectedRows[i].name);
    assert.ok(Math.abs((tableRow[3] as number) - applied.doc.parameters.length) <= 1e-6);
    assert.ok(Math.abs((tableRow[4] as number) - applied.doc.parameters.width) <= 1e-6);
    assert.ok(Math.abs((tableRow[5] as number) - applied.doc.parameters.height) <= 1e-6);
    const expectedState = expectedRows[i].suppressedFeatures?.n2 ? 'S' : 'U';
    assert.equal(tableRow[6], expectedState);
  }

  // Verify CSV General Table parses quoted commas and numeric cells cleanly
  const csvContent = csvGeneralTableSource({ doc }, doc.drawing!.tables![1].csv);
  assert.ok(!('error' in csvContent));
  assert.equal(csvContent.rows.length, 2);
  assert.equal(csvContent.rows[0][1], 'Bead Blast, Matte');
  assert.equal(csvContent.rows[0][2], 12.5);
  assert.match(exportTableContentToCsv(csvContent), /"Bead Blast, Matte"/);

  // Render full drawing sheet to SVG, PDF, and DXF and confirm both tables appear cleanly
  const settings = readDrawing(doc.drawing);
  assert.equal(settings.tables?.length, 2);
  const inputs = drawingInputs(doc, settings);
  assert.ok(typeof inputs !== 'string', `drawingInputs failed: ${String(inputs)}`);
  const built = buildSheets(inputs.views, settings, inputs.meta, inputs.sections);
  assert.equal(built.length, 1);

  const svg = sheetSvg(built[0].sheet, 'Bracket Family Drawing');
  assert.ok(svg.includes('BRACKET FAMILY'));
  assert.ok(svg.includes('40.123456'), 'SVG must preserve <= 1e-6 mm precision for length=40.123456');
  assert.ok(svg.includes('BRK-300'));
  assert.ok(svg.includes('TORQUE &amp; FINISH SPEC') || svg.includes('TORQUE & FINISH SPEC'));
  assert.ok(svg.includes('Bead Blast, Matte'));

  const pdfBytes = sheetsPdf(built.map(b => b.sheet), 'Bracket Family Drawing');
  const pdfText = new TextDecoder('latin1').decode(pdfBytes);
  assert.ok(pdfText.startsWith('%PDF-'));
  assert.ok(pdfText.includes('BRACKET FAMILY'));
  assert.ok(pdfText.includes('40.123456'));
  assert.ok(pdfText.includes('Bead Blast, Matte'));

  const dxf = sheetDxf(built[0].sheet, built[0].layout);
  assert.ok(dxf.text.includes('BRACKET FAMILY'));
  assert.ok(dxf.text.includes('40.123456'));
  assert.ok(dxf.text.includes('Bead Blast, Matte'));
});

test('#3872 AC3: lossless CSV & JSON round-trip preserves rowId, formula cells (=expr), and suppression states while rejecting malformed formulas', () => {
  const base = makeFourRowBracketDoc();
  const tableWithIds = withConfigurationRowIds({
    ...base.designTable!,
    rows: base.designTable!.rows.map((r, i) =>
      i === 1
        ? { ...r, parameterExpressions: { width: 'length * 0.5', height: 'width / 2' } }
        : r,
    ),
  });

  // 1. CSV round-trip
  const csv = exportConfigurationTableCsv(tableWithIds);
  assert.match(csv, /^rowId,id,name,/);
  assert.match(csv, /=length \* 0\.5/);
  assert.match(csv, /=width \/ 2/);
  assert.match(csv, /\$suppress:n2/);

  const importedCsv = importConfigurationTableCsv(csv, { baseParameters: base.parameters });
  assert.equal(importedCsv.rows.length, 4);
  assert.deepEqual(
    importedCsv.rows.map(r => r.rowId),
    ['cfg_1', 'cfg_2', 'cfg_3', 'cfg_4'],
  );
  assert.equal(importedCsv.rows[1].parameterExpressions?.width, 'length * 0.5');
  assert.equal(importedCsv.rows[1].parameterExpressions?.height, 'width / 2');
  assert.ok(Math.abs((importedCsv.rows[1].parameters?.width ?? 0) - 30.125) <= 1e-9);
  assert.ok(Math.abs((importedCsv.rows[1].parameters?.height ?? 0) - 15.0625) <= 1e-9);
  assert.equal(importedCsv.rows[2].suppressedFeatures?.n2, true);
  assert.equal(importedCsv.rows[0].suppressedFeatures?.n2, false);

  // 2. JSON round-trip
  const json = exportConfigurationTableJson(tableWithIds);
  const importedJson = importConfigurationTableJson(json, { baseParameters: base.parameters });
  assert.deepEqual(
    importedJson.rows.map(r => r.rowId),
    ['cfg_1', 'cfg_2', 'cfg_3', 'cfg_4'],
  );
  assert.equal(importedJson.rows[1].parameterExpressions?.width, 'length * 0.5');
  assert.equal(importedJson.rows[2].suppressedFeatures?.n2, true);

  // 3. Reject invalid formula syntax, cyclic formula, and retired rowId reuse
  assert.throws(
    () => importConfigurationTableCsv('rowId,id,name,$param:width\ncfg_1,A,A,=width +\n'),
    /Invalid formula expression/,
  );
  assert.throws(
    () => importConfigurationTableCsv('rowId,id,name,$param:a,$param:b\ncfg_1,A,A,=b + 1,=a + 1\n'),
    /cyclic or unresolved/,
  );
  assert.throws(
    () =>
      importConfigurationTableCsv('rowId,id,name,$param:width\ncfg_2,A,A,30\n', {
        existingTable: { rows: [], nextRowId: 5, retiredRowIds: ['cfg_2'] },
      }),
    /retired rowId/,
  );
});

test('#3872 model batch planner: selectVariantRows, formatVariantFilename traversal guards, evaluateVariantRow, and formatVariantsCsv', () => {
  const doc = makeFourRowBracketDoc();
  const all = selectVariantRows(doc);
  assert.equal(all.length, 4);
  assert.deepEqual(all.map(r => r.rowId), ['cfg_1', 'cfg_2', 'cfg_3', 'cfg_4']);

  const filtered = selectVariantRows(doc, { filter: 'BRK-300' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].rowId, 'cfg_3');

  const name = formatVariantFilename('{design}_{configName}_{rowId}.{ext}', {
    design: 'Mounting Bracket',
    configName: 'Large / HD',
    configId: 'Large',
    rowId: 'cfg_3',
    ext: 'step',
    index: 2,
  });
  assert.equal(name, 'Mounting_Bracket_Large_HD_cfg_3.step');

  assert.throws(
    () => formatVariantFilename('../{rowId}.{ext}', { design: 'a', configName: 'b', configId: 'b', rowId: 'cfg_1', ext: 'step', index: 0 }),
    /Invalid variant filename template/,
  );

  const evalRow = evaluateVariantRow(doc, all[2]);
  assert.equal(evalRow.metrics.ok, true);
  assert.equal(evalRow.metrics.rowId, 'cfg_3');
  // Large suppresses hole n2, so exact solid volume = 80.5 * 40 * 20 = 64,400 mm^3
  assert.ok(Math.abs((evalRow.metrics.volumeMM3 ?? 0) - 64_400) < 1e-2);
  assert.ok((evalRow.metrics.massG ?? 0) > 0);

  const csvSummary = formatVariantsCsv({
    schema: 'barocss-cad-variant-manifest',
    version: 1,
    design: 'bracket',
    formats: ['step'],
    template: '{design}_{configName}_{rowId}.{ext}',
    totalCount: 1,
    passedCount: 1,
    failedCount: 0,
    allPassed: true,
    variants: [{ ...evalRow.metrics, artifacts: [] }],
  });
  assert.match(csvSummary, /^rowId,id,name,partNumber,status,bodyCount,volumeMM3/);
  assert.match(csvSummary, /cfg_3,Large,Large,BRK-300,passed,1,64400/);
});

test('#3872 review hardening: derived-row formula inheritance, untrusted JSON/CSV guards, post-interpolation "..", multiline/unterminated CSV, family error-contract & checkSheetsInput', () => {
  // 1. Post-interpolation '..' collapse & OS-invalid literal rejection
  const collapsed = formatVariantFilename('{design}.{unknown}.{ext}', {
    design: 'part',
    configName: 'Small',
    configId: 'Small',
    rowId: 'cfg_1',
    ext: 'step',
    index: 0,
  });
  assert.equal(collapsed, 'part.step');
  assert.equal(collapsed.includes('..'), false);
  assert.throws(
    () => formatVariantFilename('{design}:bad.{ext}', { design: 'a', configName: 'b', configId: 'b', rowId: 'cfg_1', ext: 'step', index: 0 }),
    /Invalid variant filename template/,
  );

  // 2. Derived child row referencing parent-defined parameter in formula validates & round-trips through CSV and JSON
  const baseDoc = makeFourRowBracketDoc();
  const inheritedTable: ConfigurationDesignTable = {
    version: 1,
    nextRowId: 3,
    rows: [
      { rowId: 'cfg_1', id: 'Base', name: 'Base', parameters: { parentSpan: 50 } },
      { rowId: 'cfg_2', id: 'Child', name: 'Child', parentId: 'Base', parameterExpressions: { childSpan: 'parentSpan * 2' } },
    ],
  };
  const valRes = validateConfigurationTable(baseDoc, inheritedTable);
  assert.equal(valRes.valid, true, `derived child formula should be valid: ${JSON.stringify(valRes.issues)}`);

  const csvText = exportConfigurationTableCsv(inheritedTable);
  const reCsv = importConfigurationTableCsv(csvText, { baseParameters: baseDoc.parameters });
  assert.equal(reCsv.rows[1].parameters?.childSpan, 100);

  const jsonText = exportConfigurationTableJson(inheritedTable);
  const reJson = importConfigurationTableJson(jsonText, { baseParameters: baseDoc.parameters });
  assert.equal(reJson.rows[1].parameters?.childSpan, 100);

  // Untrusted JSON/CSV validation: non-string rowId, non-finite parameter, non-string expression, duplicate ids
  assert.throws(
    () => importConfigurationTableJson(JSON.stringify({ version: 1, rows: [{ id: 'A', name: 'A', rowId: 42 }] })),
    /'rowId' must be a non-empty string/,
  );
  assert.throws(
    () => importConfigurationTableJson(JSON.stringify({ version: 1, rows: [{ id: 'A', name: 'A', parameters: { x: 'bad' } }] })),
    /must be a finite number/,
  );
  assert.throws(
    () => importConfigurationTableJson(JSON.stringify({ version: 1, rows: [{ id: 'A', name: 'A', parameterExpressions: { x: 123 } }] })),
    /must be a non-empty string/,
  );
  assert.throws(
    () => importConfigurationTableJson(JSON.stringify({ version: 1, rows: [{ id: 'Dup', name: 'Dup' }, { id: 'Dup', name: 'Dup2' }] })),
    /duplicate configuration id/,
  );
  assert.throws(
    () => importConfigurationTableCsv('rowId,id,name,$param:width\ncfg_1,Dup,A,10\ncfg_2,Dup,B,20\n'),
    /duplicate configuration id/,
  );

  // 3a. familyTableSource returns { error } instead of throwing on cyclic formula
  const cyclicDoc: StudioDoc = {
    ...baseDoc,
    designTable: {
      version: 1,
      rows: [
        { rowId: 'cfg_1', id: 'Bad', name: 'Bad', parameterExpressions: { a: 'b + 1', b: 'a + 1' } },
      ],
    },
  };
  const famErr = familyTableSource({ doc: cyclicDoc });
  assert.ok('error' in famErr, 'familyTableSource must return { error } instead of throwing');

  // 3b. parseCsvToTableContent handles RFC-4180 multiline quoted cells & rejects unterminated quotes
  const multiLine = parseCsvToTableContent({
    content: 'Item,Note,Qty\nA,"Line 1\nLine 2",3\n',
  });
  assert.ok(!('error' in multiLine), `multiline quoted CSV failed: ${'error' in multiLine ? multiLine.error : ''}`);
  assert.equal(multiLine.rows.length, 1);
  assert.equal(multiLine.rows[0][1], 'Line 1\nLine 2');
  assert.equal(multiLine.rows[0][2], 3);

  const unterminated = parseCsvToTableContent({
    content: 'Item,Note\nA,"unterminated\n',
  });
  assert.ok('error' in unterminated && /unterminated/.test(unterminated.error));

  // 3c. checkSheetsInput strictly validates configurationRowId & configuration types
  assert.ok(checkSheetsInput([{ id: 'S2', views: ['front'], configurationRowId: 123 }]).length > 0);
  assert.ok(checkSheetsInput([{ id: 'S2', views: ['front'], configuration: '' }]).length > 0);
  assert.equal(checkSheetsInput([{ id: 'S2', views: ['front'], configurationRowId: 'cfg_3', configuration: 'Large' }]).length, 0);
});
