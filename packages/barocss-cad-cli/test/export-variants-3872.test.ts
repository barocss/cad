import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { readDrawing } from '@barocss/cad-model/drawing/types';
import {
  CORE_MCP_TOOL_NAMES,
  createMcpDispatcher,
  exportVariants,
  runCli,
} from '../src/index.ts';

function makeVariantSeriesDoc(includeBrokenRow = false): StudioDoc {
  const rows = [
    {
      rowId: 'cfg_1',
      id: 'Small',
      name: 'Small',
      partNumber: 'SER-01',
      parameters: { length: 30, width: 20, height: 10 },
    },
    {
      rowId: 'cfg_2',
      id: 'Medium',
      name: 'Medium',
      partNumber: 'SER-02',
      parameters: { length: 50, width: 25, height: 12 },
    },
    {
      rowId: 'cfg_3',
      id: 'Large',
      name: 'Large',
      partNumber: 'SER-03',
      parameters: { length: 70, width: 35, height: 16 },
    },
    ...(includeBrokenRow
      ? [{
          rowId: 'cfg_4',
          id: 'Broken',
          name: 'Broken',
          partNumber: 'SER-BAD',
          parameters: { length: 40, width: 20, height: 0 },
        }]
      : [{
          rowId: 'cfg_4',
          id: 'XL',
          name: 'XL',
          partNumber: 'SER-04',
          parameters: { length: 90, width: 40, height: 20 },
        }]),
  ];
  return {
    ...emptyDoc(),
    parameters: { length: 30, width: 20, height: 10 },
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
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    designTable: {
      version: 1,
      nextRowId: 5,
      defaultConfigurationId: 'Small',
      activeConfigurationId: 'Small',
      rows,
    },
    drawing: {
      ...readDrawing(undefined),
      title: 'PlateSeries',
      tables: [
        {
          id: 'fam',
          from: 'family',
          family: { parameters: ['length', 'width', 'height'], includeRowId: true },
          at: [10, 10],
          corner: 'top-left',
        },
      ],
    },
  };
}

test('#3872 AC4: exportVariants deterministically generates STEP/STL/3MF/DXF/PDF files + manifest.json + variants.csv', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-variants-3872-'));
  try {
    const doc = makeVariantSeriesDoc(false);
    const out1 = join(dir, 'run1');
    const out2 = join(dir, 'run2');
    const formats = ['step', 'stl', '3mf', 'dxf', 'pdf'] as const;

    const m1 = await exportVariants(doc, {
      outDir: out1,
      formats,
      design: 'plate',
      template: '{design}_{configName}_{rowId}.{ext}',
    });
    assert.equal(m1.schema, 'barocss-cad-variant-manifest');
    assert.equal(m1.totalCount, 4);
    assert.equal(m1.passedCount, 4);
    assert.equal(m1.failedCount, 0);
    assert.equal(m1.allPassed, true);
    assert.ok(m1.manifestPath && existsSync(m1.manifestPath));
    assert.ok(m1.csvPath && existsSync(m1.csvPath));

    // Check expected volumes & generated artifacts for all 4 rows x 5 formats = 20 files
    const expectedVolumes = [6000, 15000, 39200, 72000];
    for (let i = 0; i < 4; i++) {
      const v = m1.variants[i];
      assert.equal(v.ok, true);
      assert.equal(v.status, 'passed');
      assert.ok(Math.abs((v.volumeMM3 ?? 0) - expectedVolumes[i]) < 1e-2);
      assert.ok((v.massG ?? 0) > 0);
      assert.equal(v.artifacts.length, 5);
      for (const art of v.artifacts) {
        assert.ok(existsSync(art.path), `missing exported artifact ${art.path}`);
        assert.ok(art.bytes > 0);
        const raw = readFileSync(art.path);
        if (art.format === 'step') assert.ok(raw.toString('utf8').startsWith('ISO-10303-21;'));
        if (art.format === '3mf') assert.equal(raw[0], 0x50); // ZIP 'P'
        if (art.format === 'pdf') assert.ok(raw.subarray(0, 5).toString('latin1') === '%PDF-');
        if (art.format === 'dxf') assert.ok(raw.toString('utf8').includes('SECTION'));
        if (art.format === 'stl') assert.ok(raw.byteLength >= 84);
      }
    }

    // Second run must produce bit-identical SHA-256 hashes & identical variants.csv!
    const m2 = await exportVariants(doc, {
      outDir: out2,
      formats,
      design: 'plate',
      template: '{design}_{configName}_{rowId}.{ext}',
    });
    assert.deepEqual(
      m1.variants.map(v => v.artifacts.map(a => ({ format: a.format, filename: a.filename, sha256: a.sha256 }))),
      m2.variants.map(v => v.artifacts.map(a => ({ format: a.format, filename: a.filename, sha256: a.sha256 }))),
    );
    assert.equal(readFileSync(m1.csvPath!, 'utf8'), readFileSync(m2.csvPath!, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3872 AC4: partial failure isolation, CLI export-variants subcommand, and MCP export_variants tool', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-variants-cli-3872-'));
  try {
    // 1. Partial failure isolation (3 valid + 1 invalid row)
    const mixedDoc = makeVariantSeriesDoc(true);
    const mixedOut = join(dir, 'mixed');
    const mixedManifest = await exportVariants(mixedDoc, {
      outDir: mixedOut,
      formats: ['step', 'stl'],
      design: 'mixed',
    });
    assert.equal(mixedManifest.totalCount, 4);
    assert.equal(mixedManifest.passedCount, 3);
    assert.equal(mixedManifest.failedCount, 1);
    assert.equal(mixedManifest.allPassed, false);
    assert.equal(mixedManifest.variants[3].ok, false);
    assert.equal(mixedManifest.variants[3].status, 'failed');
    assert.ok(mixedManifest.variants[3].failedFeatures.length >= 1);

    // 2. CLI `export-variants` subcommand end-to-end
    const bcadPath = join(dir, 'series.bcad');
    writeFileSync(bcadPath, JSON.stringify(makeVariantSeriesDoc(false)), 'utf8');
    const cliOutDir = join(dir, 'cli-out');
    const prevWrite = process.stdout.write.bind(process.stdout);
    let stdout = '';
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    let code: number;
    try {
      code = await runCli([
        'export-variants',
        bcadPath,
        '--out-dir',
        cliOutDir,
        '--formats',
        'step,stl',
        '--rows',
        'cfg_1,cfg_3',
        '--design',
        'cliplate',
      ]);
    } finally {
      process.stdout.write = prevWrite;
    }
    assert.equal(code, 0, `CLI export-variants failed: ${stdout}`);
    const cliJson = JSON.parse(stdout) as { ok: boolean; totalCount: number; passedCount: number; variants: { rowId: string }[] };
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.totalCount, 2);
    assert.equal(cliJson.passedCount, 2);
    assert.deepEqual(cliJson.variants.map(v => v.rowId), ['cfg_1', 'cfg_3']);

    // 3. MCP `export_variants` tool (full tier; core tier remains exact 10)
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    const dispatcher = await createMcpDispatcher({
      toolExposure: 'full',
      workspaceDir: dir,
      docPath: bcadPath,
    });
    const mcpResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'export_variants',
        arguments: {
          outDir: 'mcp-out',
          formats: ['step', '3mf'],
          rowIds: ['cfg_2', 'cfg_4'],
          design: 'mcpplate',
        },
      },
    });
    const mcpResult = (mcpResp as { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } }).result;
    assert.equal(mcpResult?.isError, false);
    assert.equal(mcpResult?.structuredContent?.allPassed, true);
    assert.equal(mcpResult?.structuredContent?.totalCount, 2);
    assert.ok(existsSync(join(dir, 'mcp-out', 'manifest.json')));
    assert.ok(existsSync(join(dir, 'mcp-out', 'variants.csv')));

    // Traversal outside workspace must be refused by MCP file scope!
    const badScopeResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'export_variants',
        arguments: {
          outDir: '../escape-dir',
          formats: ['step'],
        },
      },
    });
    const badScopeResult = (badScopeResp as { result?: { isError?: boolean } }).result;
    assert.equal(badScopeResult?.isError, true);

    // 4. Adversarial filename collision dedup: 3 rows colliding under '{configName}.{ext}' must produce 3 unique files (no overwrite!)
    const collisionDoc: StudioDoc = {
      ...makeVariantSeriesDoc(false),
      designTable: {
        version: 1,
        nextRowId: 4,
        rows: [
          { rowId: 'cfg_1', id: 'R1', name: 'A_cfg_3', parameters: { length: 20, width: 20, height: 10 } },
          { rowId: 'cfg_2', id: 'R2', name: 'A', parameters: { length: 30, width: 20, height: 10 } },
          { rowId: 'cfg_3', id: 'R3', name: 'A', parameters: { length: 40, width: 20, height: 10 } },
        ],
      },
    };
    const collisionOut = join(dir, 'collision-out');
    const colManifest = await exportVariants(collisionDoc, {
      outDir: collisionOut,
      formats: ['step'],
      template: '{configName}.{ext}',
    });
    assert.equal(colManifest.allPassed, true);
    const filenames = colManifest.variants.map(v => v.artifacts[0]?.filename);
    assert.equal(new Set(filenames).size, 3, `expected 3 distinct filenames, got ${JSON.stringify(filenames)}`);
    for (const v of colManifest.variants) {
      assert.ok(existsSync(v.artifacts[0].path));
    }

    // 5. #4024: MCP & CLI refuse invalid verifyMode and empty/whitespace rowIds/--rows instead of silently exporting all rows
    const badVerifyResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'export_variants',
        arguments: {
          outDir: 'mcp-bad-verify',
          formats: ['step'],
          verifyMode: 'ignore',
        },
      },
    });
    const badVerifyRes = (badVerifyResp as { result?: { isError?: boolean; structuredContent?: { refusal?: { code?: string } } } }).result;
    assert.equal(badVerifyRes?.isError, true, 'MCP export_variants must refuse invalid verifyMode');
    assert.equal(badVerifyRes?.structuredContent?.refusal?.code, 'VALUE');

    for (const badRows of [[], ['', '  ']]) {
      const badRowsResp = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'export_variants',
          arguments: {
            outDir: 'mcp-empty-rows',
            formats: ['step'],
            rowIds: badRows,
          },
        },
      });
      const badRowsRes = (badRowsResp as { result?: { isError?: boolean; structuredContent?: { refusal?: { code?: string } } } }).result;
      assert.equal(badRowsRes?.isError, true, `MCP export_variants must refuse empty rowIds=${JSON.stringify(badRows)}`);
      assert.equal(badRowsRes?.structuredContent?.refusal?.code, 'VALUE');
    }

    const cliEmptyRowsOut = join(dir, 'cli-empty-rows');
    let cliEmptyRowsStdout = '';
    const prevWrite2 = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      cliEmptyRowsStdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    let cliEmptyRowsCode = 0;
    try {
      cliEmptyRowsCode = await runCli(
        ['export-variants', bcadPath, '--out-dir', cliEmptyRowsOut, '--format', 'step', '--rows', ' , '],
      );
    } finally {
      process.stdout.write = prevWrite2;
    }
    assert.equal(cliEmptyRowsCode, 1, 'CLI export-variants --rows " , " must exit 1');
    const cliEmptyRowsJson = JSON.parse(cliEmptyRowsStdout) as { ok?: boolean; refusal?: { code?: string } };
    assert.equal(cliEmptyRowsJson.ok, false);
    assert.equal(cliEmptyRowsJson.refusal?.code, 'VALUE');
    assert.equal(existsSync(join(cliEmptyRowsOut, 'manifest.json')), false, 'CLI must not write manifest when --rows is empty');

    await assert.rejects(
      () => exportVariants(collisionDoc, { outDir: join(dir, 'direct-empty-rows'), formats: ['step'], rowIds: ['', ' '] }),
      /at least one non-empty/,
    );
    await assert.rejects(
      () => exportVariants(collisionDoc, { outDir: join(dir, 'direct-bad-verify'), formats: ['step'], verifyMode: 'ignore' as 'refuse' }),
      /verifyMode/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
