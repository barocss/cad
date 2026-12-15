import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withDesignForms } from '@barocss/cad-model/engine/designForms';
import type { DesignFormDefinition, StudioDoc } from '@barocss/cad-model/doc/types';
import { createMcpDispatcher } from '../src/mcp.ts';
import { runCli } from '../src/cli.ts';
import { CORE_MCP_TOOL_NAMES } from '../src/mcpHardening.ts';
import { loadBcadDocument, saveBcadDocument } from '../src/refusal.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';

function makeFormDoc(): StudioDoc {
  const base: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { width: 40, height: 20 },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 30], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: { parameter: 'height' }, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const form: DesignFormDefinition = {
    id: 'box-config',
    title: 'Box Configuration Form',
    version: 1,
    fields: [
      {
        id: 'width',
        label: 'Width',
        type: 'length',
        min: 10,
        max: 100,
        step: 5,
        unit: 'mm',
        required: true,
        binding: { kind: 'parameter', parameter: 'width' },
      },
      {
        id: 'height',
        label: 'Height',
        type: 'length',
        min: 5,
        max: 80,
        unit: 'mm',
        required: true,
        binding: { kind: 'parameter', parameter: 'height' },
      },
      {
        id: 'finish',
        label: 'Finish',
        type: 'enum',
        options: [
          { value: 'matte', label: 'Matte' },
          { value: 'anodized', label: 'Anodized' },
        ],
        defaultValue: 'matte',
        binding: { kind: 'pluginCommand', arg: 'finish' },
      },
      {
        id: 'topFace',
        label: 'Top Face',
        type: 'selection',
        targetKind: 'face',
        defaultValue: 'n1.top',
        binding: { kind: 'pluginCommand', arg: 'topFace' },
      },
    ],
  };
  return withDesignForms(base, [form]);
}

async function callMcpTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(res && res.result);
  return res.result as { isError?: boolean; structuredContent: Record<string, unknown> };
}

test('#3889 MCP inspect_design_forms, apply_design_form, and inline parameter_set keep core tier lean and enforce bounds', async () => {
  // Keep CORE_MCP_TOOL_NAMES at 10 tools (no core prompt bloat)
  assert.equal(CORE_MCP_TOOL_NAMES.has('inspect_design_forms'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('apply_design_form'), false);
  assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === 'inspect_design_forms'));
  assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === 'apply_design_form'));

  const dir = mkdtempSync(join(tmpdir(), 'barocss-3889-mcp-'));
  try {
    const file = join(dir, 'box.bcad');
    saveBcadDocument(file, makeFormDoc());

    const dispatcher = await createMcpDispatcher({
      docPath: file,
      workspaceDir: dir,
      toolExposure: 'full',
      paramCheck: 'strict',
    });

    try {
      // 1. Inline parameter_set: wall = 2.5 mm, inner_w = width - wall * 2
      const inlineOk = await callMcpTool(dispatcher, 'parameter_set', {
        inline: ['wall = 2.5 mm', 'inner_w = width - wall * 2'],
      });
      assert.notEqual(inlineOk.isError, true);
      assert.equal(inlineOk.structuredContent.ok, true);
      const params = inlineOk.structuredContent.parameters as Record<string, number>;
      assert.equal(params.wall, 2.5);
      assert.equal(params.inner_w, 35);

      // 2. Inline parameter_set refusals (duplicate, unit name, builtin, self-cycle)
      const dupErr = await callMcpTool(dispatcher, 'parameter_set', { inline: 'width = 99 mm' });
      assert.equal(dupErr.isError, true);
      assert.equal((dupErr.structuredContent.refusal as { code: string }).code, 'PARAMETER_EXISTS');

      const unitErr = await callMcpTool(dispatcher, 'parameter_set', { inline: 'mm = 5' });
      assert.equal(unitErr.isError, true);
      assert.equal((unitErr.structuredContent.refusal as { code: string }).code, 'RESERVED_NAME');

      const fnErr = await callMcpTool(dispatcher, 'parameter_set', { inline: 'sin = 1' });
      assert.equal(fnErr.isError, true);
      assert.equal((fnErr.structuredContent.refusal as { code: string }).code, 'RESERVED_NAME');

      const cycleErr = await callMcpTool(dispatcher, 'parameter_set', { inline: 'a = a + 1' });
      assert.equal(cycleErr.isError, true);
      assert.equal((cycleErr.structuredContent.refusal as { code: string }).code, 'PARAMETER_CYCLE');

      // 3. inspect_design_forms returns embedded form schema + prefill
      const inspected = await callMcpTool(dispatcher, 'inspect_design_forms', {});
      assert.notEqual(inspected.isError, true);
      assert.equal(inspected.structuredContent.ok, true);
      assert.equal(inspected.structuredContent.count, 1);

      // 4. apply_design_form refuses out-of-range width and bad TopoKey selection atomically
      const badRange = await callMcpTool(dispatcher, 'apply_design_form', {
        formId: 'box-config',
        values: { width: 250 },
      });
      assert.equal(badRange.isError, true);
      assert.equal((badRange.structuredContent.refusal as { code: string }).code, 'DESIGN_FORM_RANGE');

      const badFace = await callMcpTool(dispatcher, 'apply_design_form', {
        formId: 'box-config',
        values: { topFace: 'n99.missing' },
      });
      assert.equal(badFace.isError, true);
      assert.equal((badFace.structuredContent.refusal as { code: string }).code, 'DESIGN_FORM_SELECTION');

      // 5. apply_design_form valid batch edit updates parameters, cascades inner_w, and rebuilds solid
      const applied = await callMcpTool(dispatcher, 'apply_design_form', {
        formId: 'box-config',
        values: { width: 60, height: 30, finish: 'anodized', topFace: 'n1.top' },
      });
      assert.notEqual(applied.isError, true);
      assert.equal(applied.structuredContent.ok, true);
      const nextParams = applied.structuredContent.parameters as Record<string, number>;
      assert.equal(nextParams.width, 60);
      assert.equal(nextParams.height, 30);
      assert.equal(nextParams.inner_w, 55); // cascaded from width - wall * 2 = 60 - 5
      assert.equal(applied.structuredContent.bodyCount, 1);
    } finally {
      dispatcher.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3889 CLI design-forms and apply-design-form inspect, validate, and Safe Save updated .bcad files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-3889-cli-'));
  try {
    const file = join(dir, 'part.bcad');
    const outFile = join(dir, 'part-updated.bcad');
    saveBcadDocument(file, makeFormDoc());

    const origWrite = process.stdout.write.bind(process.stdout);
    let captured = '';
    const runCaptured = async (argv: string[]) => {
      captured = '';
      process.stdout.write = ((chunk: string | Uint8Array) => {
        captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stdout.write;
      try {
        const code = await runCli(argv);
        return { code, json: JSON.parse(captured) as Record<string, unknown> };
      } finally {
        process.stdout.write = origWrite;
      }
    };

    const inspect = await runCaptured(['design-forms', file, '--form', 'box-config']);
    assert.equal(inspect.code, 0);
    assert.equal(inspect.json.ok, true);
    assert.equal(inspect.json.count, 1);

    const bad = await runCaptured([
      'apply-design-form',
      file,
      '--form',
      'box-config',
      '--values',
      JSON.stringify({ width: 5 }),
      '-o',
      outFile,
    ]);
    assert.equal(bad.code, 1);
    assert.equal(bad.json.ok, false);
    assert.equal((bad.json.refusal as { code: string }).code, 'DESIGN_FORM_RANGE');

    const ok = await runCaptured([
      'apply-design-form',
      file,
      '--form',
      'box-config',
      '--values',
      JSON.stringify({ width: 75, height: 35, topFace: 'n1.top' }),
      '-o',
      outFile,
    ]);
    assert.equal(ok.code, 0);
    assert.equal(ok.json.ok, true);
    const reloaded = await loadBcadDocument(outFile);
    assert.equal(reloaded.ok, true);
    if (reloaded.ok) {
      assert.equal(reloaded.doc.parameters.width, 75);
      assert.equal(reloaded.doc.parameters.height, 35);
      assert.equal(reloaded.doc.designForms?.length, 1);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
