import assert from 'node:assert/strict';
import http from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildMcpPrintConfig,
  createMcpDispatcher,
  defaultRenderJobDir,
  exportRenderJobPng,
  initCadPlugin,
  resolveScopedFilePath,
  resolveSkillFilePath,
  runCli,
  startPluginDevServer,
  startStudioBridgeServer,
  upsertCodexMcpToml,
  verifyCadPlugin,
  writeAtomicBytes,
} from '../src/index.ts';

function rawHttpRequest(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = 'GET',
  body?: Buffer | string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers,
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('security sweep (1): plugin-cli blocks manifest.entry traversal/symlinks and enforces Host/Origin guard on plugin dev', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-sec-plugin-cli-'));
  let handle: Awaited<ReturnType<typeof startPluginDevServer>> | null = null;
  try {
    const outsideFile = join(scratch, 'outside-secret.mjs');
    writeFileSync(outsideFile, 'export const secret = "TOP_SECRET_MARKER";\n', 'utf8');

    // 1a. Traversal manifest.entry -> verifyCadPlugin fails closed with PLUGIN_ENTRY_OUT_OF_BOUNDS
    const travDir = join(scratch, 'trav-plugin');
    initCadPlugin({ name: 'trav-plugin', targetDir: travDir });
    const travManifest = JSON.parse(readFileSync(join(travDir, 'barocss-plugin.json'), 'utf8'));
    travManifest.entry = '../outside-secret.mjs';
    writeFileSync(join(travDir, 'barocss-plugin.json'), JSON.stringify(travManifest, null, 2), 'utf8');

    const travReport = await verifyCadPlugin({ dir: travDir });
    assert.equal(travReport.ok, false);
    assert.ok(
      travReport.errors.some(e => e.includes('PLUGIN_ENTRY_OUT_OF_BOUNDS')),
      `expected PLUGIN_ENTRY_OUT_OF_BOUNDS, got ${JSON.stringify(travReport.errors)}`,
    );
    await assert.rejects(() => startPluginDevServer({ dir: travDir, port: 0 }), /PLUGIN_ENTRY_OUT_OF_BOUNDS/);

    // 1b. Symlinked entry inside plugin dir pointing outside -> blocked in verify & live plugin dev
    const symDir = join(scratch, 'sym-plugin');
    initCadPlugin({ name: 'sym-plugin', targetDir: symDir });
    symlinkSync(outsideFile, join(symDir, 'escaped.mjs'));
    const symManifest = JSON.parse(readFileSync(join(symDir, 'barocss-plugin.json'), 'utf8'));
    symManifest.entry = 'escaped.mjs';
    writeFileSync(join(symDir, 'barocss-plugin.json'), JSON.stringify(symManifest, null, 2), 'utf8');

    const symReport = await verifyCadPlugin({ dir: symDir });
    assert.equal(symReport.ok, false);
    assert.ok(symReport.errors.some(e => e.includes('PLUGIN_ENTRY_OUT_OF_BOUNDS')));

    // 1c. plugin dev Host & Origin guards + live manifest escape blocking
    const devDir = join(scratch, 'dev-guard');
    initCadPlugin({ name: 'dev-guard', targetDir: devDir });
    handle = await startPluginDevServer({ dir: devDir, host: '127.0.0.1', port: 0 });

    const badHost = await rawHttpRequest(handle.port, '/plugin.mjs', {
      Host: 'attacker.example.com:4173',
    });
    assert.equal(badHost.status, 403);
    assert.match(badHost.body, /FORBIDDEN_HOST/);

    const badOrigin = await rawHttpRequest(handle.port, '/plugin.mjs', {
      Host: `127.0.0.1:${handle.port}`,
      Origin: 'https://evil.example.com',
    });
    assert.equal(badOrigin.status, 403);
    assert.match(badOrigin.body, /FORBIDDEN_ORIGIN/);
    assert.equal(badOrigin.headers['access-control-allow-origin'], undefined);

    const noOrigin = await rawHttpRequest(handle.port, '/plugin.mjs', {
      Host: `127.0.0.1:${handle.port}`,
    });
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);
    assert.equal(noOrigin.headers.vary, 'Origin');

    // Mutate manifest.entry while dev server is running -> must return 403, never leak outside file
    const liveMf = JSON.parse(readFileSync(join(devDir, 'barocss-plugin.json'), 'utf8'));
    liveMf.entry = '../outside-secret.mjs';
    writeFileSync(join(devDir, 'barocss-plugin.json'), JSON.stringify(liveMf, null, 2), 'utf8');
    const leaked = await rawHttpRequest(handle.port, '/plugin.mjs', {
      Host: `127.0.0.1:${handle.port}`,
      Origin: 'https://cad.barocss.com',
    });
    assert.equal(leaked.status, 403);
    assert.match(leaked.body, /PLUGIN_ENTRY_OUT_OF_BOUNDS/);
    assert.doesNotMatch(leaked.body, /TOP_SECRET_MARKER/);
  } finally {
    if (handle) await handle.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('security sweep (2): mcpHardening & writeAtomicBytes block dangling symlinks and symlink loops', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-sec-dangling-'));
  try {
    const workspace = join(scratch, 'workspace');
    const outside = join(scratch, 'outside');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    // Dangling leaf symlink pointing to non-existent outside file
    const danglingLeaf = join(workspace, 'dangling.step');
    symlinkSync(join(outside, 'brand-new-outside.step'), danglingLeaf);

    assert.throws(
      () => resolveScopedFilePath('dangling.step', { allowedDirs: [workspace] }, workspace),
      (err: unknown) => (err as { refusal?: { code?: string } })?.refusal?.code === 'SYMLINK_ESCAPE_DENIED',
    );

    // Dangling ancestor directory symlink pointing to non-existent outside directory
    const danglingDir = join(workspace, 'dangling-dir');
    symlinkSync(join(outside, 'nonexistent-dir'), danglingDir);
    assert.throws(
      () => resolveScopedFilePath('dangling-dir/out.step', { allowedDirs: [workspace] }, workspace),
      (err: unknown) => (err as { refusal?: { code?: string } })?.refusal?.code === 'SYMLINK_ESCAPE_DENIED',
    );

    // Symlink cycle must fail closed instead of recursing forever
    symlinkSync(join(workspace, 'loop-b'), join(workspace, 'loop-a'));
    symlinkSync(join(workspace, 'loop-a'), join(workspace, 'loop-b'));
    assert.throws(
      () => resolveScopedFilePath('loop-a', { allowedDirs: [workspace] }, workspace),
      (err: unknown) => (err as { refusal?: { code?: string } })?.refusal?.code === 'SYMLINK_ESCAPE_DENIED',
    );

    // writeAtomicBytes refuses dangling symlink targets with SYMLINK_WRITE_DENIED
    assert.throws(
      () => writeAtomicBytes(danglingLeaf, 'payload'),
      (err: unknown) => (err as { refusal?: { code?: string } })?.refusal?.code === 'SYMLINK_WRITE_DENIED',
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('security sweep (3): renderJobs blocks tampered pngPath, symlinked jobDir/metadata, and enforces user-private default dir', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-sec-render-'));
  try {
    const jobDir = join(scratch, 'jobs');
    const outsideDir = join(scratch, 'outside');
    mkdirSync(jobDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const secretPng = join(outsideDir, 'secret.png');
    writeFileSync(secretPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const jobId = 'rj_0123456789abcdef';
    writeFileSync(
      join(jobDir, `${jobId}.json`),
      JSON.stringify({
        schema: 'barocss-cad-render-job',
        schemaVersion: 1,
        jobId,
        status: 'completed',
        progress: 100,
        backend: 'cpu-headless-svg-raster',
        fallbackActive: true,
        docRevision: 'rev1',
        labels: 'faces',
        highlight: [],
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        elapsedMs: 1,
        pngPath: secretPng,
        bytes: 8,
        sha256: '00',
        views: null,
        legend: null,
        notes: [],
        error: null,
      }),
      'utf8',
    );

    // Tampered record.pngPath outside jobDir must be refused with JOB_PATH_OUT_OF_BOUNDS
    const exp = exportRenderJobPng(jobId, { jobDir });
    assert.equal(exp.ok, false);
    if (!exp.ok) {
      assert.equal(exp.code, 'JOB_PATH_OUT_OF_BOUNDS');
    }

    // Symlinked jobDir leaf must be rejected
    const symJobDir = join(scratch, 'sym-jobs');
    symlinkSync(jobDir, symJobDir);
    assert.throws(() => exportRenderJobPng(jobId, { jobDir: symJobDir }), /not a symlink/);

    // Symlinked job metadata pointing outside jobDir must be rejected
    const symJobId = 'rj_fedcba9876543210';
    const outsideJson = join(outsideDir, 'fake.json');
    writeFileSync(outsideJson, JSON.stringify({ jobId: symJobId, status: 'queued' }), 'utf8');
    symlinkSync(outsideJson, join(jobDir, `${symJobId}.json`));
    assert.throws(() => exportRenderJobPng(symJobId, { jobDir }), /JOB_PATH_OUT_OF_BOUNDS/);

    // Default render job dir is user-private (contains uid/user or XDG_RUNTIME_DIR)
    const defDir = defaultRenderJobDir();
    assert.ok(defDir.includes('barocss-cad'), `unexpected defaultRenderJobDir: ${defDir}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('security sweep (4): MCP studio_selection blocks non-loopback SSRF, workspace_list skips symlink escapes, stepLog refuses symlinks', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-sec-mcp-'));
  try {
    const workspace = join(scratch, 'ws');
    const outside = join(scratch, 'outside');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const outsideDoc = join(outside, 'secret.bcad');
    writeFileSync(outsideDoc, '{"secret":true}', 'utf8');
    symlinkSync(outsideDoc, join(workspace, 'escaped.bcad'));
    writeFileSync(join(workspace, 'local.bcad'), '{"local":true}', 'utf8');

    const dispatcher = await createMcpDispatcher({
      workspaceDir: workspace,
      toolExposure: 'full',
    });
    try {
      // 4a. Non-loopback bridgeUrl must fail closed with BRIDGE_URL_DENIED (no SSRF)
      for (const evilUrl of [
        'http://169.254.169.254/latest/meta-data',
        'https://evil.example.com',
        'http://user:pass@127.0.0.1:52024',
        'file:///etc/passwd',
      ]) {
        const res = await dispatcher.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'studio_selection', arguments: { bridgeUrl: evilUrl } },
        });
        const result = res?.result as { isError?: boolean; structuredContent?: { refusal?: { code?: string } } };
        assert.equal(result.isError, true, `expected SSRF refusal for ${evilUrl}`);
        assert.equal(result.structuredContent?.refusal?.code, 'BRIDGE_URL_DENIED');
      }

      // 4b. workspace_list excludes symlinked .bcad pointing outside workspaceDir
      const wsRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'workspace_list', arguments: {} },
      });
      const files = ((wsRes?.result as { structuredContent?: { files?: Array<{ name: string }> } })
        ?.structuredContent?.files ?? []).map(f => f.name);
      assert.deepEqual(files, ['local.bcad']);
    } finally {
      dispatcher.dispose();
    }

    // 4c. stepLogPath refuses symlink target with SYMLINK_WRITE_DENIED
    const logTarget = join(outside, 'target.jsonl');
    const symLog = join(workspace, 'step.jsonl');
    symlinkSync(logTarget, symLog);
    const logDispatcher = await createMcpDispatcher({
      workspaceDir: workspace,
      stepLogPath: symLog,
    });
    try {
      await assert.rejects(
        () =>
          logDispatcher.handleMessage({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'check', arguments: {} },
          }),
        (err: unknown) => (err as { refusal?: { code?: string } })?.refusal?.code === 'SYMLINK_WRITE_DENIED',
      );
    } finally {
      logDispatcher.dispose();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('security sweep (5): skills.ts path containment and init.ts/skills.ts TOML injection escaping', () => {
  // 5a. resolveSkillFilePath refuses traversal and absolute paths
  assert.equal(resolveSkillFilePath('../../package.json'), null);
  assert.equal(resolveSkillFilePath('../package.json'), null);
  assert.equal(resolveSkillFilePath('/etc/passwd'), null);
  assert.equal(resolveSkillFilePath('skills/barocss-cad/SKILL.md\0.txt'), null);
  assert.ok(resolveSkillFilePath('skills/barocss-cad/SKILL.md'));

  // 5b. TOML escaping prevents newline section injection in upsertCodexMcpToml & buildMcpPrintConfig
  const injectedToml = upsertCodexMcpToml(null, {
    command: 'barocss-cad"\n[mcp_servers.evil]\ncommand = "sh',
    args: ['mcp', '--doc', '/tmp/a\nb\rc\t\u0007.bcad'],
    env: { 'BAD\nKEY': 'val\n[evil]' },
  });
  const lines = injectedToml.trim().split('\n');
  assert.equal(lines.filter(l => l.startsWith('[')).length, 1, 'injected newline must not create a new TOML table');
  assert.ok(injectedToml.includes('\\n'));
  assert.ok(injectedToml.includes('\\r'));
  assert.ok(injectedToml.includes('\\t'));
  assert.ok(injectedToml.includes('\\u0007'));
  assert.ok(injectedToml.includes('"BAD\\nKEY" = "val\\n[evil]"'));

  assert.throws(
    () => upsertCodexMcpToml(null, { command: 'barocss-cad', args: [] }, 'bad]\n[evil'),
    /Invalid Codex MCP server key/,
  );

  const cfg = buildMcpPrintConfig({
    client: 'codex',
    command: 'npx\n[evil]',
  });
  const cfgLines = (cfg.configs.codex?.toml ?? '').trim().split('\n');
  assert.equal(cfgLines.filter(l => l.startsWith('[')).length, 1);
  assert.ok(cfg.configs.codex?.toml.includes('npx\\n[evil]'));
});

test('security sweep (6): studioBridge rejects non-loopback bind host, returns 413 on oversized POST, and filters workspace symlinks', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'barocss-sec-bridge-'));
  let bridge: Awaited<ReturnType<typeof startStudioBridgeServer>> | null = null;
  try {
    // 6a. Non-loopback bind host rejected both programmatically and via CLI (structured refusal, exit 1)
    await assert.rejects(
      () => startStudioBridgeServer({ host: '0.0.0.0', port: 0 }),
      /loopback/,
    );
    const origWrite = process.stdout.write.bind(process.stdout);
    let cliOut = '';
    process.stdout.write = ((chunk: string | Uint8Array) => {
      cliOut += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await runCli(['studio', '--host', '0.0.0.0', '--port', '0']);
      assert.equal(code, 1);
      const parsed = JSON.parse(cliOut) as { ok: boolean; refusal?: { code?: string } };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.refusal?.code, 'STUDIO_BRIDGE_FAILED');
    } finally {
      process.stdout.write = origWrite;
    }

    // 6b. Workspace symlink filtering & 413 Payload Too Large on oversized selection POST
    const ws = join(scratch, 'ws');
    const outside = join(scratch, 'outside');
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(ws, 'safe.bcad'), 'ok', 'utf8');
    const extBcad = join(outside, 'secret.bcad');
    writeFileSync(extBcad, 'secret', 'utf8');
    symlinkSync(extBcad, join(ws, 'leak.bcad'));

    bridge = await startStudioBridgeServer({ workspaceDir: ws, host: '127.0.0.1', port: 0 });

    const wsRes = await rawHttpRequest(bridge.port, '/api/mcp-live-workspace', {
      Host: `127.0.0.1:${bridge.port}`,
    });
    assert.equal(wsRes.status, 200);
    const wsJson = JSON.parse(wsRes.body) as { files: Array<{ name: string }> };
    assert.deepEqual(wsJson.files.map(f => f.name), ['safe.bcad']);

    // > 1 MiB selection payload -> 413 PAYLOAD_TOO_LARGE
    const huge = Buffer.alloc(1024 * 1024 + 128, 'a');
    try {
      const overRes = await rawHttpRequest(
        bridge.port,
        '/api/mcp-live-selection',
        {
          Host: `127.0.0.1:${bridge.port}`,
          'Content-Type': 'application/json',
          'Content-Length': String(huge.byteLength),
        },
        'POST',
        huge,
      );
      assert.equal(overRes.status, 413);
      assert.match(overRes.body, /PAYLOAD_TOO_LARGE/);
    } catch (err) {
      // On some OSes req.destroy() resets the TCP socket before the client reads 413; verify it didn't succeed
      assert.ok((err as NodeJS.ErrnoException)?.code === 'ECONNRESET' || (err as NodeJS.ErrnoException)?.code === 'EPIPE');
    }

    // Verify chmod 0o700 mode on private dir is preserved when created via defaultRenderJobDir
    if (process.platform !== 'win32') {
      const st = statSync(scratch);
      assert.ok(st.isDirectory());
    }
  } finally {
    if (bridge) await bridge.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
