import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  MAX_FIFO_QUEUE_DEPTH,
  MAX_SESSIONS,
  SESSION_DESCRIPTOR_SCHEMA,
  connectOrStartWarmSession,
  createMcpDispatcher,
  defaultSessionDescriptorPath,
  defaultSessionRuntimeDir,
  isAllowedLoopbackSessionUrl,
  probeWarmSessionDaemon,
  readSessionDescriptor,
  runCli,
  startWarmMcpHttpSession,
  stopWarmSessionDaemon,
  tryEvalViaWarmSession,
} from '../src/index.ts';

function rawHttpRequest(
  port: number,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'POST',
        path: options.path ?? '/mcp',
        headers: options.headers ?? {},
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
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('#3607 security guards: refuses non-loopback bind, blocks missing/wrong Bearer (401), forged Host/Origin (403), and oversized body (413)', async () => {
  await assert.rejects(
    () => startWarmMcpHttpSession({ host: '0.0.0.0', port: 0 }),
    /non-loopback/i,
  );

  const dir = mkdtempSync(join(tmpdir(), 'barocss-warm-sec-'));
  const descPath = join(dir, 'session.json');
  const handle = await startWarmMcpHttpSession({
    workspaceDir: dir,
    descriptorPath: descPath,
    maxBodyBytes: 256,
  });

  try {
    // Verify 0o600 permissions on descriptor file
    const mode = statSync(descPath).mode & 0o777;
    assert.equal(mode, 0o600);

    // 1. Missing Bearer token -> 401
    const noAuth = await rawHttpRequest(handle.port, {
      headers: { Host: `127.0.0.1:${handle.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(noAuth.status, 401);

    // 2. Wrong Bearer token -> 401
    const badAuth = await rawHttpRequest(handle.port, {
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Authorization: 'Bearer deadbeef',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(badAuth.status, 401);

    // 3. Forged DNS-rebinding Host header -> 403
    const badHost = await rawHttpRequest(handle.port, {
      headers: {
        Host: 'attacker.rebind.example:4380',
        Authorization: `Bearer ${handle.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(badHost.status, 403);
    assert.equal(JSON.parse(badHost.body).refusal.code, 'DNS_REBINDING_BLOCKED');

    // 4. Forged non-loopback Origin header -> 403
    const badOrigin = await rawHttpRequest(handle.port, {
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: 'https://evil.example.com',
        Authorization: `Bearer ${handle.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(JSON.parse(badOrigin.body).refusal.code, 'ORIGIN_BLOCKED');

    // 5. Oversized payload -> 413
    const tooBig = await rawHttpRequest(handle.port, {
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Authorization: `Bearer ${handle.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(512) } }),
    });
    assert.equal(tooBig.status, 413);
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3607 warm session: 2 concurrent HTTP clients serialize via FIFO, detect stale revision (409 REVISION_CONFLICT), match stdio tool surface, and support attach/status/stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-warm-collab-'));
  const descPath = join(dir, 'warm-session.json');
  const started = await connectOrStartWarmSession({
    workspaceDir: dir,
    descriptorPath: descPath,
    toolExposure: 'full',
    paramCheck: 'strict',
    idleTtlMs: 60_000,
  });
  assert.equal(started.reused, false);
  const { handle } = started;

  try {
    // Attach-or-start from a second caller reuses the running warm session!
    const attached = await connectOrStartWarmSession({ descriptorPath: descPath });
    assert.equal(attached.reused, true);
    assert.equal(attached.descriptor.sessionId, handle.sessionId);

    const authHeaders = (sessionId?: string, extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${handle.token}`,
      'Content-Type': 'application/json',
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      ...extra,
    });

    // Two independent clients initialize against the same warm session server
    const initA = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    });
    assert.equal(initA.status, 200);
    const sidA = initA.headers.get('mcp-session-id')!;
    assert.match(sidA, /^ms_[a-f0-9]{16}$/);

    const initB = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    });
    assert.equal(initB.status, 200);
    const sidB = initB.headers.get('mcp-session-id')!;
    assert.notEqual(sidB, sidA);

    // 100% tool surface parity with stdio dispatcher
    const stdioDispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full' });
    try {
      const stdioToolsResp = await stdioDispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const httpToolsResp = await fetch(handle.mcpUrl, {
        method: 'POST',
        headers: authHeaders(sidA),
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      });
      const httpToolsJson = (await httpToolsResp.json()) as { result: { tools: Array<{ name: string }> } };
      const stdioNames = ((stdioToolsResp?.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);
      const httpNames = httpToolsJson.result.tools.map(t => t.name);
      assert.deepEqual(httpNames, stdioNames);
    } finally {
      stdioDispatcher.dispose();
    }

    // Client A creates base 40x30x20 box
    const createRes = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: authHeaders(sidA),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'feature_add',
          arguments: { features: [{ kind: 'box', width: 40, depth: 30, height: 20 }] },
        },
      }),
    });
    assert.equal(createRes.status, 200);
    const revAfterBox = createRes.headers.get('etag')!.replace(/^"|"$/g, '');
    const docRevAfterBox = Number(createRes.headers.get('x-barocss-document-revision'));
    assert.equal(docRevAfterBox, 1);

    // Client A and Client B fire 2 concurrent edits simultaneously -> serialized strictly via FIFO!
    const [editARes, editBRes] = await Promise.all([
      fetch(handle.mcpUrl, {
        method: 'POST',
        headers: authHeaders(sidA),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'parameter_set',
            arguments: { name: 'clearance', value: 0.5 },
          },
        }),
      }),
      fetch(handle.mcpUrl, {
        method: 'POST',
        headers: authHeaders(sidB),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: {
            name: 'inverse_edit',
            arguments: { face: 'n1.top', delta: 5 },
          },
        }),
      }),
    ]);
    assert.equal(editARes.status, 200);
    assert.equal(editBRes.status, 200);
    const stateAfterConcurrent = handle.getState();
    assert.equal(stateAfterConcurrent.documentRevision, 3);

    // Client A attempts stale-revision edit using old revAfterBox -> 409 REVISION_CONFLICT without overwriting!
    const conflictRes = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: authHeaders(sidA, { 'X-Barocss-Expected-Revision': revAfterBox }),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'inverse_edit',
          arguments: { face: 'n1.top', delta: 50 },
        },
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictJson = (await conflictRes.json()) as {
      result: { isError: boolean; structuredContent: { refusal: { code: string } } };
    };
    assert.equal(conflictJson.result.isError, true);
    assert.equal(conflictJson.result.structuredContent.refusal.code, 'REVISION_CONFLICT');
    // Document revision must NOT have changed!
    assert.equal(handle.getState().documentRevision, 3);

    // Probe daemon status via CLI `session status` & `probeWarmSessionDaemon`
    const probed = await probeWarmSessionDaemon(descPath);
    assert.equal(probed.running, true);
    assert.equal(probed.health.documentRevision, 3);
    assert.equal(await runCli(['session', 'status', '--state', descPath]), 0);

    // Graceful stop via `stopWarmSessionDaemon`
    const stopped = await stopWarmSessionDaemon(descPath);
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, true);
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3607 session lifecycle: DELETE /mcp detaches client session, idle TTL expires stale sessions (404), and arguments.expectedRevision rejects conflicts (409)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-warm-ttl-'));
  const handle = await startWarmMcpHttpSession({
    host: '127.0.0.1',
    port: 0,
    workspaceDir: dir,
    descriptorPath: join(dir, 'ttl-session.json'),
    idleTtlMs: 60,
  });

  try {
    const auth = (sid?: string): Record<string, string> => ({
      Authorization: `Bearer ${handle.token}`,
      'Content-Type': 'application/json',
      ...(sid ? { 'Mcp-Session-Id': sid } : {}),
    });

    // 1. Initialize client session A and detach via DELETE /mcp
    const initA = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(initA.status, 200);
    const sidA = initA.headers.get('mcp-session-id')!;
    assert.ok(sidA);

    const detachRes = await fetch(handle.mcpUrl, {
      method: 'DELETE',
      headers: auth(sidA),
    });
    assert.equal(detachRes.status, 200);
    const detachJson = (await detachRes.json()) as { ok: boolean; detached: boolean };
    assert.equal(detachJson.ok, true);
    assert.equal(detachJson.detached, true);

    // Calling with detached session ID must return 404 SESSION_EXPIRED
    const afterDetach = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: auth(sidA),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    assert.equal(afterDetach.status, 404);
    const afterDetachJson = (await afterDetach.json()) as { refusal: { code: string } };
    assert.equal(afterDetachJson.refusal.code, 'SESSION_EXPIRED');

    // 2. Initialize client session B, verify arguments.expectedRevision conflict check, then let idle TTL expire
    const initB = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} }),
    });
    assert.equal(initB.status, 200);
    const sidB = initB.headers.get('mcp-session-id')!;

    const argConflict = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: auth(sidB),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'doc_new',
          arguments: { expectedRevision: 999 },
        },
      }),
    });
    assert.equal(argConflict.status, 409);

    // Wait past idleTtlMs (60ms) -> client session B must expire with 404 SESSION_EXPIRED
    await new Promise(resolve => setTimeout(resolve, 90));
    const afterTtl = await fetch(handle.mcpUrl, {
      method: 'POST',
      headers: auth(sidB),
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} }),
    });
    assert.equal(afterTtl.status, 404);
    const afterTtlJson = (await afterTtl.json()) as { refusal: { code: string } };
    assert.equal(afterTtlJson.refusal.code, 'SESSION_EXPIRED');
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3656 hardening: loopback descriptor URL validation, 0o700 runtime dir, symlink refusal, and 503 session/queue caps', async () => {
  assert.equal(MAX_SESSIONS, 64);
  assert.equal(MAX_FIFO_QUEUE_DEPTH, 64);

  // 1. Loopback URL validation rejects external hosts, non-http schemes, and userinfo
  assert.equal(isAllowedLoopbackSessionUrl('http://127.0.0.1:4380'), true);
  assert.equal(isAllowedLoopbackSessionUrl('http://localhost:4380'), true);
  assert.equal(isAllowedLoopbackSessionUrl('http://[::1]:4380'), true);
  assert.equal(isAllowedLoopbackSessionUrl('http://169.254.169.254:80'), false);
  assert.equal(isAllowedLoopbackSessionUrl('http://evil.example.com:4380'), false);
  assert.equal(isAllowedLoopbackSessionUrl('https://127.0.0.1:4380'), false);
  assert.equal(isAllowedLoopbackSessionUrl('http://user:pass@127.0.0.1:4380'), false);

  const dir = mkdtempSync(join(tmpdir(), 'barocss-warm-3656-'));
  try {
    // 2. Non-loopback URL in descriptor file is rejected by readSessionDescriptor/probe/stop (never sends auth)
    const evilDescPath = join(dir, 'evil-desc.json');
    writeFileSync(
      evilDescPath,
      JSON.stringify({
        schema: SESSION_DESCRIPTOR_SCHEMA,
        schemaVersion: 1,
        pid: process.pid,
        url: 'http://evil.example.com:4380',
        mcpUrl: 'http://evil.example.com:4380/mcp',
        host: 'evil.example.com',
        port: 4380,
        token: 'secret-token',
        sessionId: 'ms_1234567890abcdef',
        docPath: null,
        workspaceDir: null,
        startedAt: new Date().toISOString(),
      }),
    );
    assert.equal(readSessionDescriptor(evilDescPath), null);
    const probedEvil = await probeWarmSessionDaemon(evilDescPath);
    assert.equal(probedEvil.running, false);
    const stoppedEvil = await stopWarmSessionDaemon(evilDescPath);
    assert.equal(stoppedEvil.stopped, false);

    // 3. Symlink descriptor is refused by readSessionDescriptor AND never unlinked by shutdownServer!
    const realTarget = join(dir, 'real-target.json');
    writeFileSync(
      realTarget,
      JSON.stringify({
        schema: SESSION_DESCRIPTOR_SCHEMA,
        schemaVersion: 1,
        pid: process.pid,
        url: 'http://127.0.0.1:4380',
        mcpUrl: 'http://127.0.0.1:4380/mcp',
        host: '127.0.0.1',
        port: 4380,
        token: 'secret-token',
        sessionId: 'ms_symlinktest12345',
        docPath: null,
        workspaceDir: null,
        startedAt: new Date().toISOString(),
      }),
    );
    const linkDesc = join(dir, 'link-desc.json');
    symlinkSync(realTarget, linkDesc);
    assert.equal(readSessionDescriptor(linkDesc), null);
    assert.equal(existsSync(realTarget), true);

    // Verify shutdownServer does not unlink if descriptorPath was swapped with a symlink before shutdown
    const swapDescPath = join(dir, 'swap-desc.json');
    const swapHandle = await startWarmMcpHttpSession({
      host: '127.0.0.1',
      port: 0,
      workspaceDir: dir,
      descriptorPath: swapDescPath,
    });
    const decoyTarget = join(dir, 'decoy.json');
    writeFileSync(decoyTarget, JSON.stringify({ sessionId: swapHandle.sessionId }));
    unlinkSync(swapDescPath);
    symlinkSync(decoyTarget, swapDescPath);
    await swapHandle.close();
    assert.equal(existsSync(decoyTarget), true, 'shutdownServer must never follow or unlink symlink descriptors');

    // 4. Default descriptor path lives under user-private 0o700 runtime directory
    const prevXdg = process.env.XDG_RUNTIME_DIR;
    const fakeXdg = join(dir, 'xdg-rt');
    process.env.XDG_RUNTIME_DIR = fakeXdg;
    try {
      const defDir = defaultSessionRuntimeDir();
      const defPath = defaultSessionDescriptorPath();
      assert.equal(dirname(defPath), defDir);
      const privHandle = await startWarmMcpHttpSession({
        host: '127.0.0.1',
        port: 0,
        workspaceDir: dir,
        descriptorPath: defPath,
      });
      try {
        if (process.platform !== 'win32') {
          assert.equal(statSync(defDir).mode & 0o777, 0o700);
        }
      } finally {
        await privHandle.close();
      }
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
      else process.env.XDG_RUNTIME_DIR = prevXdg;
    }

    // 5. MAX_SESSIONS cap returns 503 SESSION_LIMIT_EXCEEDED, and detaching frees a slot;
    //    MAX_FIFO_QUEUE_DEPTH = 1 deterministically returns 503 FIFO_QUEUE_OVERLOADED while request #1 holds the FIFO gate!
    const baseDispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full' });
    let holdNextCall = false;
    let enteredGate!: () => void;
    let releaseGate!: () => void;
    const gateEntered = new Promise<void>(r => { enteredGate = r; });
    const gateRelease = new Promise<void>(r => { releaseGate = r; });
    const gatedDispatcher = {
      ...baseDispatcher,
      handleMessage: async (msg: Parameters<typeof baseDispatcher.handleMessage>[0]) => {
        if (holdNextCall && msg.method === 'tools/call') {
          holdNextCall = false;
          enteredGate();
          await gateRelease;
        }
        return baseDispatcher.handleMessage(msg);
      },
    };
    const capHandle = await startWarmMcpHttpSession({
      host: '127.0.0.1',
      port: 0,
      workspaceDir: dir,
      dispatcher: gatedDispatcher,
      maxSessions: 2, // rootSessionId + 1 client session
      maxFifoQueueDepth: 1,
    });
    try {
      const auth = (sid?: string): Record<string, string> => ({
        Authorization: `Bearer ${capHandle.token}`,
        'Content-Type': 'application/json',
        ...(sid ? { 'Mcp-Session-Id': sid } : {}),
      });
      const init1 = await fetch(capHandle.mcpUrl, {
        method: 'POST',
        headers: auth(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      assert.equal(init1.status, 200);
      const sid1 = init1.headers.get('mcp-session-id')!;

      const init2 = await fetch(capHandle.mcpUrl, {
        method: 'POST',
        headers: auth(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }),
      });
      assert.equal(init2.status, 503);
      const init2Json = (await init2.json()) as { refusal: { code: string } };
      assert.equal(init2Json.refusal.code, 'SESSION_LIMIT_EXCEEDED');

      // Detach sid1 -> slot opens -> new initialize succeeds
      const detach1 = await fetch(capHandle.mcpUrl, { method: 'DELETE', headers: auth(sid1) });
      assert.equal(detach1.status, 200);
      const init3 = await fetch(capHandle.mcpUrl, {
        method: 'POST',
        headers: auth(),
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} }),
      });
      assert.equal(init3.status, 200);
      const sid3 = init3.headers.get('mcp-session-id')!;

      // 6. MAX_FIFO_QUEUE_DEPTH = 1 deterministically returns 503 FIFO_QUEUE_OVERLOADED while req #1 holds the queue
      holdNextCall = true;
      const inFlightReq = rawHttpRequest(capHandle.port, {
        method: 'POST',
        path: '/mcp',
        headers: { ...auth(sid3), Host: `127.0.0.1:${capHandle.port}`, Connection: 'close' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: { name: 'doc_new', arguments: {} },
        }),
      });
      await gateEntered;
      const overloadedRes = await rawHttpRequest(capHandle.port, {
        method: 'POST',
        path: '/mcp',
        headers: { ...auth(sid3), Host: `127.0.0.1:${capHandle.port}`, Connection: 'close' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'doc_new', arguments: {} },
        }),
      });
      assert.equal(overloadedRes.status, 503);
      const overloadedJson = JSON.parse(overloadedRes.body) as { refusal: { code: string } };
      assert.equal(overloadedJson.refusal.code, 'FIFO_QUEUE_OVERLOADED');
      releaseGate();
      const firstRes = await inFlightReq;
      assert.equal(firstRes.status, 200);
    } finally {
      releaseGate();
      await capHandle.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4927 warm session POST /eval: enforces auth/DNS/sandbox guards, auto-routes CLI eval --json in <15ms median, and falls back transparently', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-warm-eval-4927-'));
  const descPath = join(dir, 'session.json');
  const scriptPath = join(dir, 'box.js');
  writeFileSync(scriptPath, 'const b = box({ w: 25, d: 15, h: 10 })\n', 'utf8');

  const handle = await startWarmMcpHttpSession({
    workspaceDir: dir,
    descriptorPath: descPath,
    toolExposure: 'full',
  });

  try {
    // 1. Security guards on POST /eval: missing Bearer -> 401, forged Host -> 403, sandbox escape -> 403
    const noAuth = await rawHttpRequest(handle.port, {
      method: 'POST',
      path: '/eval',
      headers: { Host: `127.0.0.1:${handle.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'box({ w: 10, d: 10, h: 10 })' }),
    });
    assert.equal(noAuth.status, 401);

    const forgedHost = await rawHttpRequest(handle.port, {
      method: 'POST',
      path: '/eval',
      headers: {
        Host: 'evil.rebind.test:4380',
        Authorization: `Bearer ${handle.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ source: 'box({ w: 10, d: 10, h: 10 })' }),
    });
    assert.equal(forgedHost.status, 403);

    const escapeExport = await rawHttpRequest(handle.port, {
      method: 'POST',
      path: '/eval',
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Authorization: `Bearer ${handle.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        source: 'box({ w: 10, d: 10, h: 10 })',
        exports: { step: '../outside-escape.step' },
      }),
    });
    assert.equal(escapeExport.status, 403);
    assert.equal(JSON.parse(escapeExport.body).refusal.code, 'FILE_SCOPE_DENIED');

    // Blocker #3 regressions: raw prototype-polluting keys, non-boolean flags, unknown export key -> 400 INVALID_INPUT
    for (const rawJson of [
      '{"source":"box({ w: 10, d: 10, h: 10 })","__proto__":{"polluted":true}}',
      '{"source":"box({ w: 10, d: 10, h: 10 })","exports":{"constructor":"x.step"}}',
      '{"source":"box({ w: 10, d: 10, h: 10 })","allowAssembly":"true"}',
      '{"source":"box({ w: 10, d: 10, h: 10 })","allowInterference":1}',
      '{"source":"box({ w: 10, d: 10, h: 10 })","exports":{"bogusKey":"a.step"}}',
    ]) {
      const badReq = await rawHttpRequest(handle.port, {
        method: 'POST',
        path: '/eval',
        headers: {
          Host: `127.0.0.1:${handle.port}`,
          Authorization: `Bearer ${handle.token}`,
          'Content-Type': 'application/json',
        },
        body: rawJson,
      });
      assert.equal(badReq.status, 400, `expected 400 for ${rawJson}, got ${badReq.status}: ${badReq.body}`);
      assert.equal(JSON.parse(badReq.body).refusal.code, 'INVALID_INPUT');
    }

    // Symlink escape inside workspaceDir -> HTTP 403 (SYMLINK_ESCAPE_DENIED / FILE_SCOPE_DENIED)
    const outsideDir = mkdtempSync(join(tmpdir(), 'barocss-warm-symlink-outside-'));
    try {
      const linkPath = join(dir, 'escape-link');
      symlinkSync(outsideDir, linkPath);
      const symRes = await rawHttpRequest(handle.port, {
        method: 'POST',
        path: '/eval',
        headers: {
          Host: `127.0.0.1:${handle.port}`,
          Authorization: `Bearer ${handle.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          source: 'box({ w: 10, d: 10, h: 10 })',
          exports: { step: join(linkPath, 'escaped.step') },
        }),
      });
      assert.equal(symRes.status, 403, `expected 403 on symlink escape, got ${symRes.status}: ${symRes.body}`);
      assert.match(JSON.parse(symRes.body).refusal.code, /SYMLINK_ESCAPE_DENIED|FILE_SCOPE_DENIED/);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }

    // Security polish: warm session with NO workspaceDir / NO allowedDirs MUST refuse POST /eval export writes with 403
    const unscopedHandle = await startWarmMcpHttpSession({ toolExposure: 'full' });
    try {
      const unscopedWrite = await rawHttpRequest(unscopedHandle.port, {
        method: 'POST',
        path: '/eval',
        headers: {
          Host: `127.0.0.1:${unscopedHandle.port}`,
          Authorization: `Bearer ${unscopedHandle.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          source: 'box({ w: 10, d: 10, h: 10 })',
          exports: { step: join(dir, 'should-not-write.step') },
        }),
      });
      assert.equal(unscopedWrite.status, 403);
      assert.equal(JSON.parse(unscopedWrite.body).refusal.code, 'FILE_SCOPE_DENIED');
    } finally {
      await unscopedHandle.close();
    }

    // 2. Warm repeat evaluation latency (< 15 ms median locally; CI-contended shared runners allow 60 ms median / 30 ms min)
    for (let w = 0; w < 2; w++) {
      const warmup = await tryEvalViaWarmSession(
        { source: 'const b = box({ w: 25, d: 15, h: 10 })' },
        { descriptorPath: descPath },
      );
      assert.equal(warmup.routed, true);
      assert.equal(warmup.verdict.ok, true);
      assert.equal(warmup.verdict.routedVia, 'warm-session');
    }

    const timingsMs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await tryEvalViaWarmSession(
        { source: 'const b = box({ w: 25, d: 15, h: 10 })' },
        { descriptorPath: descPath },
      );
      assert.equal(r.routed, true);
      assert.equal(r.verdict.ok, true);
      timingsMs.push(r.roundTripMs);
    }
    timingsMs.sort((a, b) => a - b);
    const minMs = timingsMs[0];
    const medianMs = timingsMs[Math.floor(timingsMs.length / 2)];
    const maxMedianMs = process.env.CI ? 60 : 15;
    const maxMinMs = process.env.CI ? 30 : 15;
    assert.ok(
      medianMs < maxMedianMs,
      `Expected warm /eval median latency < ${maxMedianMs} ms, got ${medianMs} ms (${timingsMs.join(', ')})`,
    );
    assert.ok(
      minMs < maxMinMs,
      `Expected warm /eval minimum latency < ${maxMinMs} ms, got ${minMs} ms (${timingsMs.join(', ')})`,
    );

    // 3. CLI `barocss-cad eval --json --state <descPath>` auto-routes to warm daemon
    const chunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
    try {
      const codeWarm = await runCli(['eval', scriptPath, '--json', '--state', descPath]);
      assert.equal(codeWarm, 0);
      const warmLines = chunks.join('').trim().split('\n').map(l => JSON.parse(l) as { kind: string; routedVia?: string });
      assert.equal(warmLines[warmLines.length - 1].routedVia, 'warm-session');

      // `--no-warm` forces in-process execution
      chunks.length = 0;
      const codeDirect = await runCli(['eval', scriptPath, '--json', '--state', descPath, '--no-warm']);
      assert.equal(codeDirect, 0);
      const directLines = chunks.join('').trim().split('\n').map(l => JSON.parse(l) as { kind: string; routedVia?: string });
      assert.equal(directLines[directLines.length - 1].routedVia, 'in-process');
    } finally {
      process.stdout.write = origWrite;
    }

    // 4. Stop daemon -> CLI eval transparently falls back to in-process execution
    await handle.close();
    const fallbackChunks: string[] = [];
    const origWrite2 = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      fallbackChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
    try {
      const codeFallback = await runCli(['eval', scriptPath, '--json', '--state', descPath]);
      assert.equal(codeFallback, 0);
      const fbLines = fallbackChunks.join('').trim().split('\n').map(l => JSON.parse(l) as { kind: string; ok?: boolean; routedVia?: string });
      assert.equal(fbLines[fbLines.length - 1].ok, true);
      assert.equal(fbLines[fbLines.length - 1].routedVia, 'in-process');
    } finally {
      process.stdout.write = origWrite2;
    }
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
