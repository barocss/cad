import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  PCB_LIFECYCLE_TOOL_NAMES,
  PCB_REFUSAL_CODES,
  buildCommandsSchemas,
  createMcpDispatcher,
  runCli,
} from '../src/index.ts';

const SAMPLE_KICAD_PCB = `(kicad_pcb (version 20221018) (generator pcbnew)
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.15))
  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu")
    (at 4 4)
    (property "Reference" "H1" (at 0 0) (layer "F.SilkS"))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "Package_QFP:LQFP-32" (layer "F.Cu")
    (at 20 15)
    (property "Reference" "U1" (at 0 0) (layer "F.SilkS"))
    (fp_text value "MCU" (at 0 2) (layer "F.Fab"))
  )
)`;

const SAMPLE_FIT_SPEC = {
  version: 1,
  specimen: {
    id: 'sample-enclosure-1',
    name: 'sample-enclosure',
  },
  datum: {
    name: 'sample-datum',
  },
  mountingHoles: [
    {
      id: 'H1',
      enclosureDatumCenterMM: [4, 4],
      expectedBoardDiameterMM: 3.2,
    },
  ],
  lidClearance: {
    minClearanceMM: 1,
    expectedLidInnerZMM: 12,
  },
  connectorPorts: [],
};

async function runCliJson(argv: string[]): Promise<{ code: number; payload?: Record<string, unknown>; err: string }> {
  const chunks: string[] = [];
  let err = '';
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runCli(argv);
    const raw = chunks.join('').trim();
    const payload = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    return { code, payload, err };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

async function callMcpTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
) {
  const resp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(resp && resp.result, `expected MCP result for ${name}`);
  return resp.result as {
    isError: boolean;
    content: Array<{ type: string; text?: string }>;
    structuredContent: Record<string, unknown>;
  };
}

test('#4890 structured MCP tools/list and commands --schemas expose pcb_import, pcb_fit_check, pcb_revision_diff without bloating core 10-tool tier', async () => {
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  for (const name of PCB_LIFECYCLE_TOOL_NAMES) {
    assert.equal(CORE_MCP_TOOL_NAMES.has(name), false, `${name} must remain in full tier`);
  }

  const catalog = buildCommandsSchemas();
  for (const name of PCB_LIFECYCLE_TOOL_NAMES) {
    const spec = catalog.mcpStructuredTools.find(t => t.name === name);
    assert.ok(spec, `commands --schemas must expose ${name}`);
    assert.equal(spec.inputSchema.type, 'object');
  }
  assert.ok(catalog.cliCommands.some(c => c.name === 'pcb'), 'cliCommands catalog must list pcb command');

  const cliSchemas = await runCliJson(['commands', '--schemas', '--id', 'pcb_fit_check']);
  assert.equal(cliSchemas.code, 0);
  const mcpMatches = (cliSchemas.payload?.mcpStructuredTools as Array<{ name: string }>) ?? [];
  assert.equal(mcpMatches.length, 1);
  assert.equal(mcpMatches[0].name, 'pcb_fit_check');

  const dispatcher = await createMcpDispatcher({ toolExposure: 'full', paramCheck: 'strict' });
  try {
    const listResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    const tools = ((listResp?.result as { tools?: Array<{ name: string; inputSchema: Record<string, unknown> }> })?.tools) ?? [];
    for (const name of PCB_LIFECYCLE_TOOL_NAMES) {
      const listed = tools.find(t => t.name === name);
      const schemaSpec = catalog.mcpStructuredTools.find(t => t.name === name)!;
      assert.ok(listed, `tools/list must include ${name}`);
      assert.deepEqual(listed.inputSchema, schemaSpec.inputSchema);
    }
  } finally {
    dispatcher.dispose();
  }
});

test('#4890 structured MCP & CLI complete full KiCad PCB import -> enclosure fit check -> revision diff flow and return standardized refusals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-pcb-mcp-4890-'));
  try {
    const boardRevAPath = join(dir, 'sample-revA.kicad_pcb');
    const boardRevBPath = join(dir, 'sample-revB.kicad_pcb');
    const specPath = join(dir, 'fit-spec.json');
    const importedDocPath = join(dir, 'imported-revA.bcad');
    const candDocPath = join(dir, 'imported-revB.bcad');

    writeFileSync(boardRevAPath, SAMPLE_KICAD_PCB, 'utf8');
    writeFileSync(boardRevBPath, SAMPLE_KICAD_PCB.replace('(at 20 15)', '(at 22 15)'), 'utf8');
    writeFileSync(specPath, JSON.stringify(SAMPLE_FIT_SPEC, null, 2), 'utf8');

    const dispatcher = await createMcpDispatcher({
      workspaceDir: dir,
      toolExposure: 'full',
      paramCheck: 'strict',
    });
    try {
      // 1. Standardized refusal checks via MCP
      const emptyImport = await callMcpTool(dispatcher, 10, 'pcb_import', { source: '   ' });
      assert.equal(emptyImport.isError, true);
      assert.equal((emptyImport.structuredContent.refusal as { code: string }).code, PCB_REFUSAL_CODES.IMPORT_EMPTY_SOURCE);

      // 2. Import sample board file on disk via structured MCP -> persist .bcad
      const importedA = await callMcpTool(dispatcher, 11, 'pcb_import', {
        path: boardRevAPath,
        name: 'sample-revA',
        out: importedDocPath,
      });
      assert.equal(importedA.isError, false);
      assert.equal(importedA.structuredContent.ok, true);
      assert.equal(existsSync(importedDocPath), true);
      const summaryA = importedA.structuredContent.summary as { boardName: string; hasPcbState: boolean };
      assert.equal(summaryA.boardName, 'sample-revA');
      assert.equal(summaryA.hasPcbState, true);

      // 3. Invalid fitSpec refusal
      const badFit = await callMcpTool(dispatcher, 12, 'pcb_fit_check', {
        docPath: importedDocPath,
        fitSpec: { invalid: true },
      });
      assert.equal(badFit.isError, true);
      assert.equal((badFit.structuredContent.refusal as { code: string }).code, PCB_REFUSAL_CODES.FIT_INVALID_SPEC);

      // 4. Fit check on board-only doc keeps untested items distinct from pass
      const untestedFit = await callMcpTool(dispatcher, 13, 'pcb_fit_check', {
        docPath: importedDocPath,
        fitSpecPath: specPath,
      });
      assert.equal(untestedFit.isError, false);
      assert.notEqual(untestedFit.structuredContent.status, 'pass');
      assert.equal((untestedFit.structuredContent.untested as { neverReportedAsPass: boolean }).neverReportedAsPass, true);

      // 5. Fit check with evaluated reference enclosure + PCB assembly returns numeric pass/fail/untested metrics
      const refEnclosureSrc = resolve(import.meta.dirname, '../../barocss-cad-model/test/fixtures/pcb-enclosure-fit/enclosure-ref-v1.bcad');
      const refFitSpecSrc = resolve(import.meta.dirname, '../../barocss-cad-model/test/fixtures/pcb-enclosure-fit/enclosure-fit-passage.fit.json');
      const refManifestSrc = resolve(import.meta.dirname, '../../barocss-cad-model/test/fixtures/kicad-step-reference/ref-board-v1.manifest.json');
      const refEnclosurePath = join(dir, 'enclosure-ref-v1.bcad');
      const refFitSpecPath = join(dir, 'enclosure-fit-passage.fit.json');
      const refManifestPath = join(dir, 'ref-board-v1.manifest.json');
      copyFileSync(refEnclosureSrc, refEnclosurePath);
      copyFileSync(refFitSpecSrc, refFitSpecPath);
      copyFileSync(refManifestSrc, refManifestPath);

      const evalFit = await callMcpTool(dispatcher, 14, 'pcb_fit_check', {
        docPath: refEnclosurePath,
        fitSpecPath: refFitSpecPath,
        manifestPath: refManifestPath,
        evaluateBodies: true,
      });
      assert.equal(evalFit.isError, false);
      assert.equal(evalFit.structuredContent.status, 'pass');
      const counts = evalFit.structuredContent.counts as { pass: number; fail: number; untested: number };
      assert.equal(counts.fail, 0);
      assert.equal(counts.untested, 0);
      assert.ok(counts.pass >= 4, `expected >=4 numeric pass checks on enclosure assembly, got ${JSON.stringify(counts)}`);

      const cliEvalFit = await runCliJson(['pcb', 'fit-check', refEnclosurePath, refFitSpecPath, '--manifest', refManifestPath, '--evaluate']);
      assert.equal(cliEvalFit.code, 0);
      assert.equal(cliEvalFit.payload?.status, 'pass');

      // 6. Import Rev B via CLI and run pcb fit-check & pcb diff via CLI + MCP
      const cliImpB = await runCliJson(['pcb', 'import', boardRevBPath, '--name', 'sample-revB', '--out', candDocPath]);
      assert.equal(cliImpB.code, 0);
      assert.equal(cliImpB.payload?.ok, true);
      assert.equal(existsSync(candDocPath), true);

      const cliFit = await runCliJson(['pcb', 'fit-check', importedDocPath, specPath]);
      assert.equal(cliFit.code, 0);
      assert.equal(cliFit.payload?.ok, true);
      assert.notEqual(cliFit.payload?.status, 'pass');

      const mcpDiff = await callMcpTool(dispatcher, 15, 'pcb_revision_diff', {
        currentPath: importedDocPath,
        candidatePath: candDocPath,
        currentRevision: 'A',
        candidateRevision: 'B',
      });
      assert.equal(mcpDiff.isError, false);
      const diffSummary = mcpDiff.structuredContent.summary as { componentChanges: number; holeChanges: number };
      assert.equal(typeof diffSummary.componentChanges, 'number');

      const cliDiff = await runCliJson(['pcb', 'diff', importedDocPath, candDocPath, '--current-rev', 'A', '--candidate-rev', 'B']);
      assert.equal(cliDiff.code, 0);
      assert.equal(cliDiff.payload?.ok, true);
    } finally {
      dispatcher.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
