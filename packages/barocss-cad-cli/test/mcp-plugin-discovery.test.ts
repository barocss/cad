import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  brepFromPrismatic,
  defineCadPlugin,
  prismaticFromProfile,
} from '@barocss/cad/plugin';
import {
  createMcpDispatcher,
  initCadPlugin,
  parsePluginSpecifiersFromEnv,
} from '../src/index.ts';

function makeDemoPlugin(id: string, kind: string, toolName: string) {
  return defineCadPlugin({
    manifest: {
      spiVersion: 2,
      id,
      name: `Demo ${id}`,
      version: '1.0.0',
      license: 'MIT',
      permissions: ['brep:read', 'brep:write'],
    },
    operations: [
      {
        kind,
        ui: { label: 'Demo Block', ribbonTab: 'Plugins' },
        mcp: {
          toolName,
          description: 'Create a parametric demo block solid via MCP plugin discovery',
        },
        params: {
          width: { kind: 'length', label: 'Width', defaultMm: 30, minMm: 5, maxMm: 200 },
          depth: { kind: 'length', label: 'Depth', defaultMm: 20, minMm: 5, maxMm: 200 },
          height: { kind: 'length', label: 'Height', defaultMm: 10, minMm: 2, maxMm: 100 },
        },
        handler: (feature, ctx) => {
          const w = ctx.dim((feature.width as number | undefined) ?? 30, 'width', true);
          const d = ctx.dim((feature.depth as number | undefined) ?? 20, 'depth', true);
          const h = ctx.dim((feature.height as number | undefined) ?? 10, 'height', true);
          return () => {
            const prism = prismaticFromProfile({
              outer: [
                { kind: 'line', start: [0, 0] },
                { kind: 'line', start: [w, 0] },
                { kind: 'line', start: [w, d] },
                { kind: 'line', start: [0, d] },
              ],
              height: h,
              tag: ctx.at,
            });
            return { kind: 'solid', brep: brepFromPrismatic(prism) };
          };
        },
      },
    ],
  });
}

test('MCP dispatcher dynamically discovers programmatic plugins in tools/list, executes in tools/call, validates bounds, and cleans up on dispose', async () => {
  const pluginA = makeDemoPlugin('mcp.demo.alpha', 'mcp-demo-alpha-op', 'add_demo_alpha_block');
  const pluginB = makeDemoPlugin('mcp.demo.beta', 'mcp-demo-beta-op', 'add_demo_beta_block');

  const dispatcher = await createMcpDispatcher({
    plugins: [pluginA],
    loadEnvPlugins: false,
  });

  try {
    // 1. tools/list dynamically includes pluginA tool with JSON Schema inputSchema
    const listRes1 = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const tools1 = (listRes1?.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools;
    const toolA = tools1.find((t) => t.name === 'add_demo_alpha_block');
    assert.ok(toolA, 'expected add_demo_alpha_block in tools/list');
    assert.ok(toolA.inputSchema.properties.width);

    // 2. Register pluginB dynamically at runtime on the live dispatcher
    dispatcher.registerPlugin(pluginB);
    const listRes2 = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const tools2 = (listRes2?.result as { tools: Array<{ name: string }> }).tools;
    assert.ok(tools2.some((t) => t.name === 'add_demo_beta_block'));

    // 3. Execute pluginA with custom args -> strict B-Rep + exact mass/volume/bounds
    const callOk = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'add_demo_alpha_block',
        arguments: { width: 50, depth: 20, height: 10 },
      },
    });
    const resOk = callOk?.result as {
      isError?: boolean;
      structuredContent: {
        ok: boolean;
        pluginId: string;
        brepValid: boolean;
        faceCount: number;
        volumeMm3: number;
        massGrams: number;
        boundingBoxMm: { size: number[] };
      };
    };
    assert.equal(resOk.isError, undefined);
    assert.equal(resOk.structuredContent.ok, true);
    assert.equal(resOk.structuredContent.pluginId, 'mcp.demo.alpha');
    assert.equal(resOk.structuredContent.brepValid, true);
    assert.equal(resOk.structuredContent.faceCount, 6);
    assert.ok(Math.abs(resOk.structuredContent.volumeMm3 - 10_000) < 0.5);
    assert.ok(Math.abs(resOk.structuredContent.massGrams - 27) < 0.1);
    assert.deepEqual(resOk.structuredContent.boundingBoxMm.size, [50, 20, 10]);

    // 4. Execute pluginB with default params ({}) -> defaults applied (30 x 20 x 10 = 6000 mm3)
    const callDefaults = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'add_demo_beta_block', arguments: {} },
    });
    const resDef = callDefaults?.result as {
      structuredContent: { volumeMm3: number; brepValid: boolean };
    };
    assert.equal(resDef.structuredContent.brepValid, true);
    assert.ok(Math.abs(resDef.structuredContent.volumeMm3 - 6_000) < 0.5);

    // 5. Out-of-range params rejected with structured PLUGIN_PARAM_INVALID refusal
    const callInvalid = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'add_demo_alpha_block', arguments: { width: 1 } },
    });
    const resInvalid = callInvalid?.result as {
      isError?: boolean;
      structuredContent: { ok: boolean; refusal: { code: string } };
    };
    assert.equal(resInvalid.isError, true);
    assert.equal(resInvalid.structuredContent.ok, false);
    assert.equal(resInvalid.structuredContent.refusal.code, 'PLUGIN_PARAM_INVALID');
  } finally {
    dispatcher.dispose();
  }

  // 6. After dispose(), plugin tools are gone from subsequent tools/list
  const listAfter = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/list',
  });
  const toolsAfter = (listAfter?.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(toolsAfter.some((t) => t.name === 'add_demo_alpha_block'), false);
  assert.equal(toolsAfter.some((t) => t.name === 'add_demo_beta_block'), false);
});

test('MCP dispatcher loads external plugins from --plugin specifiers and BAROCSS_CAD_PLUGINS env var', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-mcp-plugin-spec-'));
  const prevEnv = process.env.BAROCSS_CAD_PLUGINS;
  try {
    const pluginDirA = join(scratch, 'env-flange');
    const pluginDirB = join(scratch, 'flag-spacer');
    initCadPlugin({ name: 'env-flange', targetDir: pluginDirA });
    initCadPlugin({ name: 'flag-spacer', targetDir: pluginDirB });

    assert.deepEqual(parsePluginSpecifiersFromEnv(' a.mjs , , b.ts '), ['a.mjs', 'b.ts']);

    process.env.BAROCSS_CAD_PLUGINS = pluginDirA;
    const dispatcher = await createMcpDispatcher({
      pluginSpecifiers: [pluginDirB],
      loadEnvPlugins: true,
    });

    try {
      const listRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/list',
      });
      const names = new Set(
        (listRes?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name),
      );
      assert.equal(names.has('add_env_flange'), true);
      assert.equal(names.has('add_flag_spacer'), true);

      const callRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'add_flag_spacer',
          arguments: { width: 40, depth: 20, height: 10 },
        },
      });
      const structured = (callRes?.result as { structuredContent: { brepValid: boolean; volumeMm3: number } }).structuredContent;
      assert.equal(structured.brepValid, true);
      assert.ok(Math.abs(structured.volumeMm3 - 8_000) < 0.5);
    } finally {
      dispatcher.dispose();
    }
  } finally {
    if (prevEnv === undefined) delete process.env.BAROCSS_CAD_PLUGINS;
    else process.env.BAROCSS_CAD_PLUGINS = prevEnv;
    rmSync(scratch, { recursive: true, force: true });
  }
});
