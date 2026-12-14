import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createMcpDispatcher,
  installCadSkillAndMcp,
  readBundledSkillMarkdown,
  runCli,
  startStudioBridgeServer,
  upsertClaudeMcpJson,
  upsertCodexMcpToml,
} from '../src/index.ts';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('readBundledSkillMarkdown loads official SKILL.md with YAML frontmatter', () => {
  const md = readBundledSkillMarkdown();
  assert.match(md, /^---\nname: barocss-cad\n/);
  assert.match(md, /workspace_list/);
  assert.match(md, /studio_selection/);
  assert.match(md, /barocss-cad check/);
});

test('upsertClaudeMcpJson preserves unrelated keys and existing MCP servers', () => {
  const existing = JSON.stringify(
    {
      theme: 'dark',
      mcpServers: {
        filesystem: { type: 'stdio', command: 'npx', args: ['-y', '@mcp/fs'] },
      },
    },
    null,
    2,
  );
  const next = upsertClaudeMcpJson(existing, {
    command: 'barocss-cad',
    args: ['mcp', '--structured', '--workspace', '/work'],
  });
  const parsed = JSON.parse(next) as {
    theme: string;
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  assert.equal(parsed.theme, 'dark');
  assert.equal(parsed.mcpServers.filesystem.command, 'npx');
  assert.deepEqual(parsed.mcpServers['barocss-cad'].args, ['mcp', '--structured', '--workspace', '/work']);
});

test('upsertCodexMcpToml is idempotent and preserves existing TOML sections and comments', () => {
  const existing = [
    '# User Codex configuration',
    'model = "gpt-5.3-codex"',
    '',
    '[mcp_servers.github]',
    'command = "gh-mcp"',
    'args = ["serve"]',
    '',
  ].join('\n');

  const first = upsertCodexMcpToml(existing, {
    command: 'barocss-cad',
    args: ['mcp', '--structured'],
  });
  assert.match(first, /# User Codex configuration/);
  assert.match(first, /\[mcp_servers\.github\]/);
  assert.match(first, /\[mcp_servers\.barocss_cad\]/);
  assert.match(first, /command = "barocss-cad"/);

  // Updating again replaces only [mcp_servers.barocss_cad] with zero duplicates.
  const second = upsertCodexMcpToml(first, {
    command: 'barocss-cad',
    args: ['mcp', '--structured', '--bridge-url', 'http://127.0.0.1:52024'],
  });
  assert.equal((second.match(/\[mcp_servers\.barocss_cad\]/g) ?? []).length, 1);
  assert.match(second, /--bridge-url/);
  assert.match(second, /\[mcp_servers\.github\]/);

  const third = upsertCodexMcpToml(second, {
    command: 'barocss-cad',
    args: ['mcp', '--structured', '--bridge-url', 'http://127.0.0.1:52024'],
  });
  assert.equal(third, second);
});

test('installCadSkillAndMcp installs Claude Code + Codex skills & MCP configs idempotently', () => {
  const tmp = makeTempDir('barocss-init-');
  try {
    const homeDir = join(tmp, 'home');
    const projectDir = join(tmp, 'project');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(projectDir, { recursive: true });

    // Dry run writes nothing
    const dry = installCadSkillAndMcp({
      clients: ['claude', 'codex'],
      scope: 'user',
      homeDir,
      projectDir,
      dryRun: true,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.files.length, 4);
    assert.equal(existsSync(join(homeDir, '.claude.json')), false);

    // First real run creates all 4 files
    const first = installCadSkillAndMcp({
      clients: ['claude', 'codex'],
      scope: 'user',
      homeDir,
      projectDir,
      workspaceDir: projectDir,
    });
    assert.deepEqual(
      first.files.map(f => f.action),
      ['created', 'created', 'created', 'created'],
    );
    assert.equal(existsSync(join(homeDir, '.claude', 'skills', 'barocss-cad', 'SKILL.md')), true);
    assert.equal(existsSync(join(homeDir, '.agents', 'skills', 'barocss-cad', 'SKILL.md')), true);
    assert.equal(existsSync(join(homeDir, '.claude.json')), true);
    assert.equal(existsSync(join(homeDir, '.codex', 'config.toml')), true);

    // Second run is a clean no-op
    const second = installCadSkillAndMcp({
      clients: ['claude', 'codex'],
      scope: 'user',
      homeDir,
      projectDir,
      workspaceDir: projectDir,
    });
    assert.deepEqual(
      second.files.map(f => f.action),
      ['unchanged', 'unchanged', 'unchanged', 'unchanged'],
    );

    // Project scope installs .mcp.json + project skills
    const proj = installCadSkillAndMcp({
      clients: ['claude', 'codex'],
      scope: 'project',
      homeDir,
      projectDir,
    });
    assert.equal(proj.scope, 'project');
    assert.equal(existsSync(join(projectDir, '.mcp.json')), true);
    assert.equal(existsSync(join(projectDir, '.codex', 'config.toml')), true);
    assert.equal(existsSync(join(projectDir, '.claude', 'skills', 'barocss-cad', 'SKILL.md')), true);
    assert.equal(existsSync(join(projectDir, '.agents', 'skills', 'barocss-cad', 'SKILL.md')), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('runCli init subcommand returns exit code 0 and writes files', async () => {
  const tmp = makeTempDir('barocss-cli-init-');
  const origWrite = process.stdout.write.bind(process.stdout);
  let captured = '';
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await runCli(['init', '--client', 'claude,codex', '--home', tmp]);
    assert.equal(code, 0);
    const parsed = JSON.parse(captured) as { schema: string; ok: boolean; files: unknown[] };
    assert.equal(parsed.schema, 'barocss-cad-init');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.files.length, 4);
  } finally {
    process.stdout.write = origWrite;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Bi-directional Studio bridge SSE + selection sync + MCP workspace_list & studio_selection', async () => {
  const tmp = makeTempDir('barocss-bridge-');
  const partA = join(tmp, 'bracket.bcad');
  const partB = join(tmp, 'cover.bcad');

  const bridge = await startStudioBridgeServer({
    docPath: partA,
    workspaceDir: tmp,
    port: 0,
  });

  try {
    // Connect MCP dispatcher to workspace + live Studio bridge
    const mcp = await createMcpDispatcher({
      docPath: partA,
      workspaceDir: tmp,
      bridgeUrl: bridge.url,
      toolExposure: 'full',
    });

    // Verify tools/list exposes workspace_list and studio_selection
    const listRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = ((listRes?.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(t => t.name);
    assert.ok(tools.includes('workspace_list'));
    assert.ok(tools.includes('studio_selection'));

    // Open SSE stream before creating document so we observe real-time push
    const abortCtrl = new AbortController();
    const sseRes = await fetch(`${bridge.url}/api/mcp-live-doc/stream`, { signal: abortCtrl.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    let sseBuffer = '';
    const waitForSseEvent = async (eventName: string, timeoutMs = 4000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const marker = `event: ${eventName}\n`;
        const idx = sseBuffer.indexOf(marker);
        if (idx !== -1) {
          const endIdx = sseBuffer.indexOf('\n\n', idx);
          if (endIdx !== -1) {
            return sseBuffer.slice(idx, endIdx);
          }
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>(r =>
            setTimeout(() => r({ done: true, value: undefined }), Math.max(50, deadline - Date.now())),
          ),
        ]);
        if (chunk.value) {
          sseBuffer += decoder.decode(chunk.value, { stream: true });
        }
      }
      throw new Error(`Timed out waiting for SSE event "${eventName}". Buffer:\n${sseBuffer}`);
    };

    // Initial status event arrives immediately
    const initialFrame = await waitForSseEvent('status');
    assert.match(initialFrame, /"active":true/);

    // MCP agent creates and saves bracket.bcad
    const createRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'doc_create',
        arguments: { path: partA, preset: 'box', width: 80, depth: 50, height: 24 },
      },
    });
    assert.equal((createRes?.result as { isError?: boolean })?.isError, false);
    assert.equal(existsSync(partA), true);

    // Bridge pushes doc-updated event over SSE automatically!
    const docUpdatedFrame = await waitForSseEvent('doc-updated');
    assert.match(docUpdatedFrame, /"ready":true/);
    assert.match(docUpdatedFrame, /"fileName":"bracket\.bcad"/);

    // Studio posts user viewport selection (clicked top face on body 0)
    const selPost = await fetch(`${bridge.url}/api/mcp-live-selection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'bracket.bcad',
        bodies: [0],
        faces: ['body0:face5'],
        edges: ['body0:edge2'],
        instances: [],
        direct: [],
      }),
    });
    assert.equal(selPost.status, 200);

    // SSE also broadcasts selection-updated
    const selEvent = await waitForSseEvent('selection-updated');
    assert.match(selEvent, /body0:face5/);

    // MCP agent calls studio_selection and receives exact Studio selection
    const selTool = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'studio_selection', arguments: {} },
    });
    const selContent = (selTool?.result as { structuredContent?: Record<string, unknown> })?.structuredContent;
    assert.equal(selContent?.source, 'bridge-http');
    assert.deepEqual((selContent?.selection as { faces?: string[] })?.faces, ['body0:face5']);

    // Write second .bcad and check workspace_list
    writeFileSync(partB, readFileSync(partA));
    const wsTool = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'workspace_list', arguments: {} },
    });
    const wsContent = (wsTool?.result as {
      structuredContent?: { files?: Array<{ name: string; active: boolean }> };
    })?.structuredContent;
    assert.deepEqual(
      wsContent?.files?.map(f => ({ name: f.name, active: f.active })),
      [
        { name: 'bracket.bcad', active: true },
        { name: 'cover.bcad', active: false },
      ],
    );

    // Studio manual write-back via POST /api/mcp-live-doc
    const bytes = readFileSync(partA);
    const postDoc = await fetch(`${bridge.url}/api/mcp-live-doc`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes,
    });
    assert.equal(postDoc.status, 200);

    abortCtrl.abort();
  } finally {
    await bridge.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
