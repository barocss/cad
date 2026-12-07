import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildExternalMcpConfigSnippets,
  detectWebGpuCapability,
  discoverOpenAiCompatibleModels,
  readAiRuntimeSettings,
  resolveRoleModel,
  writeAiRuntimeSettings,
  type StorageLike,
} from '../src/chat/aiRuntime';
import { isAllowedAiProxyTarget, startDesktopDaemon } from '../server/desktopDaemon';

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: k => { map.delete(k); },
  };
}

test('aiRuntime supports OpenRouter, multi-role model routing persistence, WebGPU preflight & MCP config snippets', () => {
  const store = memoryStorage();
  const saved = writeAiRuntimeSettings(
    {
      preference: 'byok',
      byok: {
        provider: 'openrouter',
        apiKey: 'sk-or-v1-test',
        model: 'anthropic/claude-sonnet-4.5',
      },
      routing: {
        planningModel: 'anthropic/claude-opus-4.6',
        fastEditModel: 'google/gemini-2.5-flash',
        visionQaModel: 'google/gemini-2.5-pro',
      },
    },
    store,
  );
  assert.equal(saved, true);

  const loaded = readAiRuntimeSettings(store);
  assert.equal(loaded.byok.provider, 'openrouter');
  assert.equal(resolveRoleModel(loaded, 'planning'), 'anthropic/claude-opus-4.6');
  assert.equal(resolveRoleModel(loaded, 'fastEdit'), 'google/gemini-2.5-flash');
  assert.equal(resolveRoleModel(loaded, 'visionQa'), 'google/gemini-2.5-pro');

  assert.equal(detectWebGpuCapability({ gpu: {} }).backend, 'webgpu');
  assert.equal(detectWebGpuCapability({}).supported, false);

  const snippets = buildExternalMcpConfigSnippets({ bridgeUrl: 'http://127.0.0.1:52024' });
  const parsedClaude = JSON.parse(snippets.claudeJson) as { mcpServers: Record<string, { args: string[] }> };
  assert.ok(parsedClaude.mcpServers['barocss-cad'].args.includes('--bridge-url'));
  assert.match(snippets.codexToml, /\[mcp_servers\.barocss_cad\]/);
  assert.match(snippets.initCli, /barocss-cad init/);
});

test('startDesktopDaemon unifies discovery file, CORS-free AI proxy, Ollama model discovery, local Cloud/PLM & MCP HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-desktop-daemon-test-'));
  const discoveryPath = join(dir, 'mcp-bridge.json');

  // Spin up a real local mock Ollama /v1/models & chat server
  const mockOllama = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          data: [
            { id: 'qwen2.5-coder:32b', owned_by: 'ollama' },
            { id: 'llama3.3:70b', owned_by: 'ollama' },
          ],
        }),
      );
      return;
    }
    res.end(JSON.stringify({ ok: true, echo: req.url }));
  });
  await new Promise<void>(r => mockOllama.listen(0, '127.0.0.1', r));
  const ollamaPort = (mockOllama.address() as { port: number }).port;
  const ollamaBase = `http://127.0.0.1:${ollamaPort}/v1`;

  const daemon = await startDesktopDaemon({
    port: 0,
    dataDir: join(dir, 'vault'),
    discoveryPath,
  });

  try {
    // 1. Discovery file written cleanly
    assert.equal(existsSync(discoveryPath), true);
    const discovery = JSON.parse(readFileSync(discoveryPath, 'utf8')) as {
      schema: string;
      url: string;
      mcpUrl: string;
      cloudApiUrl: string;
    };
    assert.equal(discovery.schema, 'barocss-desktop-bridge');
    assert.equal(discovery.url, daemon.url);
    assert.equal(discovery.mcpUrl, `${daemon.url}/mcp`);

    // 2. Health endpoint
    const healthRes = await fetch(`${daemon.url}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; aiProxyUrl: string };
    assert.equal(health.ok, true);

    // 3. AI proxy host allowlist security check
    assert.equal(isAllowedAiProxyTarget('https://api.anthropic.com/v1/messages'), true);
    assert.equal(isAllowedAiProxyTarget(ollamaBase), true);
    assert.equal(isAllowedAiProxyTarget('https://evil.example.com/v1/chat'), false);

    const blockedRes = await fetch(`${daemon.url}/api/ai-proxy/models?baseUrl=https://evil.example.com/v1`);
    assert.equal(blockedRes.status, 403);

    // 4. Live Ollama model discovery via daemon proxy AND direct helper
    const proxyModelsRes = await fetch(
      `${daemon.url}/api/ai-proxy/models?baseUrl=${encodeURIComponent(ollamaBase)}`,
    );
    assert.equal(proxyModelsRes.status, 200);
    const proxyModels = (await proxyModelsRes.json()) as { ok: boolean; models: Array<{ id: string }> };
    assert.deepEqual(
      proxyModels.models.map(m => m.id),
      ['qwen2.5-coder:32b', 'llama3.3:70b'],
    );

    const directDiscovery = await discoverOpenAiCompatibleModels(ollamaBase);
    assert.equal(directDiscovery.ok, true);
    assert.equal(directDiscovery.models.length, 2);

    // 5. Local Cloud/PLM vault proxied under /api/v1
    const libsRes = await fetch(`${daemon.url}/api/v1/libraries`);
    assert.equal(libsRes.status, 200);
    const plmRes = await fetch(`${daemon.url}/api/v1/plm/vault`);
    assert.equal(plmRes.status, 200);

    // 6. Local Desktop MCP JSON-RPC endpoint
    const initRes = await fetch(`${daemon.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(initJson.result.serverInfo.name, 'barocss-cad-desktop-mcp');

    const statusToolRes = await fetch(`${daemon.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'desktop_status', arguments: {} },
      }),
    });
    const statusTool = (await statusToolRes.json()) as { result: { isError: boolean; structuredContent: { ok: boolean } } };
    assert.equal(statusTool.result.isError, false);
    assert.equal(statusTool.result.structuredContent.ok, true);
  } finally {
    await daemon.close();
    assert.equal(existsSync(discoveryPath), false, 'Discovery file should be cleaned up on daemon shutdown');
    await new Promise<void>(r => mockOllama.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});
