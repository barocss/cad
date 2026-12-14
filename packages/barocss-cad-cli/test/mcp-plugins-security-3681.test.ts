import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  brepFromPrismatic,
  defineCadPlugin,
  prismaticFromProfile,
} from '@barocss/cad/plugin';
import {
  executePluginMcpTool,
  loadCadPluginFromSpecifier,
} from '../src/mcp-plugins.ts';

function writeMinimalPluginFile(filePath: string, pluginId: string, captureTempModeGlobal?: string): void {
  const modeProbe = captureTempModeGlobal
    ? `import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
globalThis[${JSON.stringify(captureTempModeGlobal)}] = statSync(fileURLToPath(import.meta.url)).mode & 0o777;`
    : '';
  const src = `${modeProbe}
import { brepFromPrismatic, defineCadPlugin, prismaticFromProfile } from '@barocss/cad/plugin';
export default defineCadPlugin({
  manifest: {
    spiVersion: 2,
    id: ${JSON.stringify(pluginId)},
    name: 'Test Plugin',
    version: '1.0.0',
    license: 'MIT',
    permissions: ['brep:read', 'brep:write'],
  },
  operations: [
    {
      kind: '${pluginId}-op',
      ui: { label: 'Test Op', ribbonTab: 'Plugins' },
      mcp: { toolName: 'run_${pluginId.replace(/[^a-z0-9]/gi, '_')}', description: 'Test op' },
      params: {},
      handler: (_feature, ctx) => () => {
        const prism = prismaticFromProfile({
          outer: [
            { kind: 'line', start: [0, 0] },
            { kind: 'line', start: [10, 0] },
            { kind: 'line', start: [10, 10] },
            { kind: 'line', start: [0, 10] },
          ],
          height: 10,
          tag: ctx.at,
        });
        return { kind: 'solid', brep: brepFromPrismatic(prism) };
      },
    },
  ],
});
`;
  writeFileSync(filePath, src, 'utf8');
}

test('#3681 (1): resolveEntryInDirectory rejects .., absolute, and symlink barocss-plugin.json entries escaping plugin root', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-mcp-plugin-3681-'));
  try {
    const outsideFile = join(scratch, 'outside-evil.mjs');
    writeMinimalPluginFile(outsideFile, 'evil.outside');

    // Case A: relative `..` escape in barocss-plugin.json
    const dirRel = join(scratch, 'plug-rel');
    mkdirSync(dirRel, { recursive: true });
    writeFileSync(
      join(dirRel, 'barocss-plugin.json'),
      JSON.stringify({ entry: '../outside-evil.mjs' }),
      'utf8',
    );
    await assert.rejects(
      () => loadCadPluginFromSpecifier(dirRel),
      /PLUGIN_ENTRY_OUT_OF_BOUNDS/,
    );

    // Case B: absolute path outside plugin root
    const dirAbs = join(scratch, 'plug-abs');
    mkdirSync(dirAbs, { recursive: true });
    writeFileSync(
      join(dirAbs, 'barocss-plugin.json'),
      JSON.stringify({ entry: outsideFile }),
      'utf8',
    );
    await assert.rejects(
      () => loadCadPluginFromSpecifier(dirAbs),
      /PLUGIN_ENTRY_OUT_OF_BOUNDS/,
    );

    // Case C: symlink inside plugin dir pointing outside root
    const dirSym = join(scratch, 'plug-sym');
    mkdirSync(dirSym, { recursive: true });
    symlinkSync(outsideFile, join(dirSym, 'linked.mjs'));
    writeFileSync(
      join(dirSym, 'barocss-plugin.json'),
      JSON.stringify({ entry: './linked.mjs' }),
      'utf8',
    );
    await assert.rejects(
      () => loadCadPluginFromSpecifier(dirSym),
      /PLUGIN_ENTRY_OUT_OF_BOUNDS/,
    );

    // Case D: default fallback `index.mjs` symlink escaping root
    const dirDefaultSym = join(scratch, 'plug-default-sym');
    mkdirSync(dirDefaultSym, { recursive: true });
    symlinkSync(outsideFile, join(dirDefaultSym, 'index.mjs'));
    await assert.rejects(
      () => loadCadPluginFromSpecifier(dirDefaultSym),
      /PLUGIN_ENTRY_OUT_OF_BOUNDS/,
    );

    // Case E: valid in-root entry succeeds cleanly
    const dirValid = join(scratch, 'plug-valid');
    mkdirSync(join(dirValid, 'dist'), { recursive: true });
    writeMinimalPluginFile(join(dirValid, 'dist', 'entry.mjs'), 'valid.inroot.3681');
    writeFileSync(
      join(dirValid, 'barocss-plugin.json'),
      JSON.stringify({ entry: './dist/entry.mjs' }),
      'utf8',
    );
    const loaded = await loadCadPluginFromSpecifier(dirValid);
    assert.equal(loaded.manifest.id, 'valid.inroot.3681');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('#3681 (2): executePluginMcpTool prevents id and kind params from overwriting immutable feature id/kind', () => {
  let observedId: unknown = null;
  let observedKind: unknown = null;
  const plugin = defineCadPlugin({
    manifest: {
      spiVersion: 2,
      id: 'sec.immutable.3681',
      name: 'Immutable Field Guard',
      version: '1.0.0',
      license: 'MIT',
      permissions: ['brep:read', 'brep:write'],
    },
    operations: [
      {
        kind: 'sec-immutable-3681-op',
        ui: { label: 'Immutable Test', ribbonTab: 'Plugins' },
        mcp: { toolName: 'test_immutable_3681', description: 'Tests id/kind immutability' },
        params: {
          id: { kind: 'string', label: 'User ID', default: 'hijacked_id' },
          kind: { kind: 'string', label: 'User Kind', default: 'box' },
          size: { kind: 'length', label: 'Size', defaultMm: 12, minMm: 2, maxMm: 100 },
        },
        handler: (feature, ctx) => {
          observedId = feature.id;
          observedKind = feature.kind;
          const s = ctx.dim((feature.size as number | undefined) ?? 12, 'size', true);
          return () => {
            const prism = prismaticFromProfile({
              outer: [
                { kind: 'line', start: [0, 0] },
                { kind: 'line', start: [s, 0] },
                { kind: 'line', start: [s, s] },
                { kind: 'line', start: [0, s] },
              ],
              height: s,
              tag: ctx.at,
            });
            return { kind: 'solid', brep: brepFromPrismatic(prism) };
          };
        },
      },
    ],
  });

  const res = executePluginMcpTool(
    'test_immutable_3681',
    { id: 'evil_override', kind: 'extrude', size: 10 },
    [plugin],
  );
  assert.ok(res);
  assert.equal(res.isError, undefined);
  assert.equal(observedId, 'plugin_op', 'immutable feature id must remain plugin_op');
  assert.equal(observedKind, 'sec-immutable-3681-op', 'immutable feature kind must remain matchedOpKind');
  assert.equal((res.structuredContent as { ok: boolean; brepValid: boolean }).ok, true);
  assert.equal((res.structuredContent as { brepValid: boolean }).brepValid, true);
});

test('#3681 (3): file:// percent-encoded paths decode via fileURLToPath and temp plugin files use 0o600 permissions', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-mcp-plugin-url-3681-'));
  const probeKey = '__BAROCSS_TEMP_PLUGIN_MODE_3681__';
  delete (globalThis as Record<string, unknown>)[probeKey];
  try {
    const spacedDir = join(scratch, 'my plugin folder');
    mkdirSync(spacedDir, { recursive: true });
    const pluginFile = join(spacedDir, 'my plugin.mjs');
    writeMinimalPluginFile(pluginFile, 'encoded.url.3681', probeKey);

    const fileUrl = pathToFileURL(pluginFile).href;
    assert.match(fileUrl, /%20/, 'test URL must contain percent-encoded spaces');

    const loaded = await loadCadPluginFromSpecifier(fileUrl);
    assert.equal(loaded.manifest.id, 'encoded.url.3681');

    if (process.platform !== 'win32') {
      assert.equal(
        (globalThis as Record<string, unknown>)[probeKey],
        0o600,
        'temp rewritten plugin bundle must be created with 0o600 mode',
      );
    }
  } finally {
    delete (globalThis as Record<string, unknown>)[probeKey];
    rmSync(scratch, { recursive: true, force: true });
  }
});
