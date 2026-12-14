import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_STUDIO_BRIDGE_SSE_CLIENTS, startStudioBridgeServer } from '../src/studioBridge.ts';

function rawHttpRequest(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = 'GET',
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
    req.end();
  });
}

test('#3671 (1): studioBridge rejects forged Host & non-loopback Origin with 403 and reflects only allowed loopback Origin with Vary: Origin', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'barocss-bridge-sec-host-'));
  const docPath = join(tmp, 'part.bcad');
  const bridge = await startStudioBridgeServer({ docPath, workspaceDir: tmp, port: 0 });
  try {
    // 1. Forged Host header (DNS rebinding) -> 403
    const forgedHost = await rawHttpRequest(bridge.port, '/api/mcp-live-doc/status', {
      Host: 'evil.example.com:52024',
    });
    assert.equal(forgedHost.status, 403);
    assert.match(forgedHost.body, /FORBIDDEN_HOST/);
    assert.equal(forgedHost.headers['access-control-allow-origin'], undefined);

    // 2. Non-loopback Origin -> 403 (no wildcard ACAO)
    const evilOrigin = await rawHttpRequest(bridge.port, '/api/mcp-live-doc/status', {
      Host: `127.0.0.1:${bridge.port}`,
      Origin: 'https://attacker.example.com',
    });
    assert.equal(evilOrigin.status, 403);
    assert.match(evilOrigin.body, /FORBIDDEN_ORIGIN/);
    assert.equal(evilOrigin.headers['access-control-allow-origin'], undefined);

    // 3. Allowed loopback Origin -> 200, reflected exact origin + Vary: Origin (never '*')
    const allowedOrigin = 'http://localhost:52020';
    const okLoopback = await rawHttpRequest(bridge.port, '/api/mcp-live-doc/status', {
      Host: `127.0.0.1:${bridge.port}`,
      Origin: allowedOrigin,
    });
    assert.equal(okLoopback.status, 200);
    assert.equal(okLoopback.headers['access-control-allow-origin'], allowedOrigin);
    assert.equal(okLoopback.headers.vary, 'Origin');

    // 4. Request with no Origin header -> 200, Vary: Origin, NO wildcard '*'
    const noOrigin = await rawHttpRequest(bridge.port, '/api/mcp-live-doc/status', {
      Host: `127.0.0.1:${bridge.port}`,
    });
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);
    assert.equal(noOrigin.headers.vary, 'Origin');
  } finally {
    await bridge.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#3671 (2): studioBridge staticDir enforces realpathSync + path.relative boundary (blocks symlink & traversal escapes)', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'barocss-bridge-sec-static-'));
  const staticDir = join(tmp, 'dist');
  const outsideDir = join(tmp, 'secret');
  mkdirSync(staticDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  writeFileSync(join(staticDir, 'index.html'), '<html><body>Studio OK</body></html>', 'utf8');
  writeFileSync(join(staticDir, 'app.js'), 'console.log("ok");', 'utf8');
  const secretFile = join(outsideDir, 'top-secret.txt');
  writeFileSync(secretFile, 'SUPER_SECRET_TOKEN', 'utf8');
  symlinkSync(secretFile, join(staticDir, 'leak.txt'));

  const bridge = await startStudioBridgeServer({ staticDir, port: 0 });
  try {
    // Valid static asset inside root serves 200
    const okRes = await rawHttpRequest(bridge.port, '/app.js', { Host: `127.0.0.1:${bridge.port}` });
    assert.equal(okRes.status, 200);
    assert.match(okRes.body, /console\.log\("ok"\)/);

    // Symlink pointing outside staticDir -> 403 FORBIDDEN_PATH (never leaks secret)
    const symRes = await rawHttpRequest(bridge.port, '/leak.txt', { Host: `127.0.0.1:${bridge.port}` });
    assert.equal(symRes.status, 403);
    assert.doesNotMatch(symRes.body, /SUPER_SECRET_TOKEN/);

    // Encoded traversal escaping staticDir -> 403 FORBIDDEN_PATH
    const travRes = await rawHttpRequest(bridge.port, '/%2e%2e/secret/top-secret.txt', {
      Host: `127.0.0.1:${bridge.port}`,
    });
    assert.equal(travRes.status, 403);
    assert.doesNotMatch(travRes.body, /SUPER_SECRET_TOKEN/);
  } finally {
    await bridge.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('#3671 (3): studioBridge enforces MAX_STUDIO_BRIDGE_SSE_CLIENTS cap with 503 and HTML-escapes GET / status page', async () => {
  assert.equal(MAX_STUDIO_BRIDGE_SSE_CLIENTS, 32);

  const tmp = mkdtempSync(join(tmpdir(), 'barocss-bridge-sec-sse-'));
  // Filename with HTML special characters to verify escaping on GET /
  const xssName = '<img src=x onerror=alert(1)>&"test".bcad';
  const docPath = join(tmp, xssName);

  const bridge = await startStudioBridgeServer({
    docPath,
    workspaceDir: tmp,
    port: 0,
    maxSseClients: 2,
  });

  const controllers: AbortController[] = [];
  try {
    // 1. HTML status page escapes special characters
    const htmlRes = await rawHttpRequest(bridge.port, '/', { Host: `127.0.0.1:${bridge.port}` });
    assert.equal(htmlRes.status, 200);
    assert.doesNotMatch(htmlRes.body, /<img src=x onerror=alert\(1\)>/);
    assert.match(htmlRes.body, /&lt;img src=x onerror=alert\(1\)&gt;&amp;&quot;test&quot;\.bcad/);

    // 2. Open 2 concurrent SSE streams (fills cap)
    for (let i = 0; i < 2; i++) {
      const ac = new AbortController();
      controllers.push(ac);
      const res = await fetch(`${bridge.url}/api/mcp-live-doc/stream`, { signal: ac.signal });
      assert.equal(res.status, 200);
      // Read initial chunk so connection is established on server
      const reader = res.body!.getReader();
      await reader.read();
      reader.releaseLock();
    }

    // 3. Third concurrent SSE stream must be rejected with 503 SSE_CAPACITY_EXCEEDED
    const overflow = await fetch(`${bridge.url}/api/mcp-live-doc/stream`);
    assert.equal(overflow.status, 503);
    const overflowJson = (await overflow.json()) as { ok: boolean; code: string };
    assert.equal(overflowJson.ok, false);
    assert.equal(overflowJson.code, 'SSE_CAPACITY_EXCEEDED');
  } finally {
    for (const ac of controllers) ac.abort();
    await bridge.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
