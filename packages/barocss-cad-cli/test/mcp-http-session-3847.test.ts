import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import {
  createMcpDispatcher,
  isAllowedLoopbackHostHeader,
  startWarmMcpHttpSession,
  type McpDispatcher,
} from '../src/index.js';

function rawHttpRequest(
  port: number,
  options: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(c));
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
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

test('#3847 isAllowedLoopbackHostHeader enforces valid port range 1..65535 and rejects invalid ports with 403', async () => {
  // Unit boundary checks
  assert.equal(isAllowedLoopbackHostHeader('127.0.0.1'), true);
  assert.equal(isAllowedLoopbackHostHeader('127.0.0.1:1'), true);
  assert.equal(isAllowedLoopbackHostHeader('127.0.0.1:65535'), true);
  assert.equal(isAllowedLoopbackHostHeader('localhost:8080'), true);
  assert.equal(isAllowedLoopbackHostHeader('[::1]'), true);
  assert.equal(isAllowedLoopbackHostHeader('[::1]:65535'), true);

  for (const bad of ['127.0.0.1:0', '127.0.0.1:00080', '127.0.0.1:65536', '127.0.0.1:99999', '127.0.0.1:', '[::1]:0', '[::1]:99999', '[::1]:']) {
    assert.equal(isAllowedLoopbackHostHeader(bad), false, `Host "${bad}" must be rejected`);
  }

  // Live HTTP check: Host: 127.0.0.1:99999 returns 403 (NOT 500!)
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-3847-host-'));
  const handle = await startWarmMcpHttpSession({ workspaceDir: dir, port: 0 });
  try {
    const res = await rawHttpRequest(handle.port, {
      method: 'GET',
      path: '/health',
      headers: {
        Host: '127.0.0.1:99999',
        Authorization: `Bearer ${handle.token}`,
      },
    });
    assert.equal(res.status, 403);
    const parsed = JSON.parse(res.body) as { refusal?: { code?: string } };
    assert.equal(parsed.refusal?.code, 'DNS_REBINDING_BLOCKED');
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3847 startWarmMcpHttpSession rejects NaN/Infinity/non-positive DoS limits and cleans up server+dispatcher on startup failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-3847-start-'));
  try {
    // 1. Invalid numeric limit options must throw RangeError immediately (preventing NaN bypass)
    for (const field of ['maxSessions', 'maxFifoQueueDepth', 'maxBodyBytes', 'idleTtlMs'] as const) {
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5]) {
        await assert.rejects(
          () => startWarmMcpHttpSession({ workspaceDir: dir, [field]: bad }),
          RangeError,
          `${field}=${String(bad)} must throw RangeError`,
        );
      }
    }

    // 2. Startup failure during descriptor write (symlink parent dir) must close the bound HTTP socket
    //    so the exact same port can be immediately bound again!
    const realTarget = join(dir, 'real-dir');
    mkdirSync(realTarget);
    const symParent = join(dir, 'sym-parent');
    symlinkSync(realTarget, symParent);

    // Reserve an ephemeral port then release it so we know a specific port to test re-binding
    const probeServer = createNetServer();
    await new Promise<void>(r => probeServer.listen(0, '127.0.0.1', () => r()));
    const addr = probeServer.address();
    const freePort = typeof addr === 'object' && addr ? addr.port : 0;
    await new Promise<void>(r => probeServer.close(() => r()));

    await assert.rejects(
      () => startWarmMcpHttpSession({
        workspaceDir: dir,
        port: freePort,
        descriptorPath: join(symParent, 'session.json'),
      }),
      /symlink/i,
    );

    // If the failed startup properly closed its HTTP server, binding `freePort` succeeds immediately!
    const rebind = createNetServer();
    await new Promise<void>((resolveBind, rejectBind) => {
      rebind.once('error', rejectBind);
      rebind.listen(freePort, '127.0.0.1', () => resolveBind());
    });
    await new Promise<void>(r => rebind.close(() => r()));

    // 3. EADDRINUSE on server.listen rejects cleanly without leaking
    const blocker = createNetServer();
    await new Promise<void>(r => blocker.listen(0, '127.0.0.1', () => r()));
    const bAddr = blocker.address();
    const busyPort = typeof bAddr === 'object' && bAddr ? bAddr.port : 0;
    try {
      await assert.rejects(
        () => startWarmMcpHttpSession({ workspaceDir: dir, port: busyPort }),
        (err: unknown) => err instanceof Error && ((err as NodeJS.ErrnoException).code === 'EADDRINUSE'),
      );
    } finally {
      await new Promise<void>(r => blocker.close(() => r()));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3847 POST /mcp returns 400/-32600 for non-object JSON and never leaks a session slot on initialize 503', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-3847-rpc-'));
  const baseDispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full' });
  let holdNext = false;
  let enteredGate!: () => void;
  const gateEntered = new Promise<void>(r => { enteredGate = r; });
  let releaseGate!: () => void;
  const gateReleased = new Promise<void>(r => { releaseGate = r; });

  const gatedDispatcher: McpDispatcher = {
    handleMessage: async msg => {
      if (holdNext) {
        holdNext = false;
        enteredGate();
        await gateReleased;
      }
      return baseDispatcher.handleMessage(msg);
    },
    getSessionState: () => baseDispatcher.getSessionState(),
    registerPlugin: (plugin, options) => baseDispatcher.registerPlugin(plugin, options),
    dispose: () => baseDispatcher.dispose(),
  };

  const handle = await startWarmMcpHttpSession({
    workspaceDir: dir,
    port: 0,
    dispatcher: gatedDispatcher,
    maxSessions: 2, // root + 1 client session
    maxFifoQueueDepth: 1,
  });

  try {
    const authHeaders = {
      Host: `127.0.0.1:${handle.port}`,
      Authorization: `Bearer ${handle.token}`,
      'Content-Type': 'application/json',
    };

    // 1. Non-object JSON & missing/non-string method MUST return 400 + JSON-RPC -32600 (NEVER 500!)
    for (const badBody of ['null', '123', '"hello"', 'true', '[]', '{}', '{"id":7,"method":123}']) {
      const res = await rawHttpRequest(handle.port, {
        method: 'POST',
        path: '/mcp',
        headers: authHeaders,
        body: badBody,
      });
      assert.equal(res.status, 400, `body=${badBody} expected 400, got ${res.status}: ${res.body}`);
      const json = JSON.parse(res.body) as { error?: { code?: number } };
      assert.equal(json.error?.code, -32600);
    }

    // 2. Saturate FIFO queue (depth=1) then send `initialize`: MUST return 503 FIFO_QUEUE_OVERLOADED
    //    and MUST NOT leak a session slot in `sessions`!
    assert.equal(handle.getState().activeSessions, 1);
    holdNext = true;
    const inflight = rawHttpRequest(handle.port, {
      method: 'POST',
      path: '/mcp',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    await gateEntered;

    const overloadedInit = await rawHttpRequest(handle.port, {
      method: 'POST',
      path: '/mcp',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }),
    });
    assert.equal(overloadedInit.status, 503);
    const overJson = JSON.parse(overloadedInit.body) as { refusal?: { code?: string } };
    assert.equal(overJson.refusal?.code, 'FIFO_QUEUE_OVERLOADED');
    assert.equal(handle.getState().activeSessions, 1, '503 initialize must NOT leak a session slot');

    releaseGate();
    const first = await inflight;
    assert.equal(first.status, 200);

    // After queue drains, the 2nd session slot is STILL available -> fresh initialize succeeds!
    const okInit = await rawHttpRequest(handle.port, {
      method: 'POST',
      path: '/mcp',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} }),
    });
    assert.equal(okInit.status, 200);
    assert.equal(handle.getState().activeSessions, 2);
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
