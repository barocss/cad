import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  connectOrStartWarmSession,
  createMcpDispatcher,
  probeWarmSessionDaemon,
  runCli,
  startWarmMcpHttpSession,
  stopWarmSessionDaemon,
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
