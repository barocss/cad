import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeCloudDataDir, startCloudPlmServer } from '../server/cloudPlmServer';

async function collectSseEvents(url: string, count: number, signal: AbortSignal): Promise<Array<{ event: string; data: unknown }>> {
  const res = await fetch(url, { signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: Array<{ event: string; data: unknown }> = [];
  while (events.length < count) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep = buffer.indexOf('\n\n');
    while (sep >= 0) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let evName = 'message';
      let dataStr = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) evName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (dataStr) {
        events.push({ event: evName, data: JSON.parse(dataStr) });
        if (events.length >= count) break;
      }
      sep = buffer.indexOf('\n\n');
    }
  }
  await reader.cancel().catch(() => {});
  return events;
}

test('CollabRoomHub synchronizes real-time SSE presence, HLC CRDT LWW ops, 3D review pins, and survives server restart (#1795)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'barocss-collab-test-'));
  let srv = await startCloudPlmServer({ dataDir, port: 0, requiredToken: 'collab-token' });

  try {
    const ac = new AbortController();
    const bobStream = collectSseEvents(
      `${srv.baseUrl}/collab/rooms/rover-room/stream?peerId=peer_bob&userName=Bob&color=%234ade80&token=collab-token`,
      5,
      ac.signal,
    );

    // Give Bob's stream a brief moment to attach
    await new Promise(r => setTimeout(r, 60));

    // Alice joins & sends presence + newer HLC op + stale HLC op (must lose LWW!) + 3D review pin + resolve
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer collab-token' };

    const opNew = await fetch(`${srv.baseUrl}/collab/rooms/rover-room/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        peerId: 'peer_alice',
        userName: 'Alice',
        hlc: { wallMs: 2_000_000, logical: 0, peerId: 'peer_alice' },
        kind: 'set-parameter',
        paramName: 'H',
        value: 24,
      }),
    });
    assert.equal(opNew.status, 200);

    // Out-of-order stale HLC op must NOT overwrite H=24
    const opStale = await fetch(`${srv.baseUrl}/collab/rooms/rover-room/ops`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        peerId: 'peer_stale',
        userName: 'Stale',
        hlc: { wallMs: 1_000_000, logical: 0, peerId: 'peer_stale' },
        kind: 'set-parameter',
        paramName: 'H',
        value: 99,
      }),
    });
    const staleBody = (await opStale.json()) as { applied: boolean; snapshot: { parameters: Record<string, { value: number }> } };
    assert.equal(staleBody.applied, false);
    assert.equal(staleBody.snapshot.parameters.H.value, 24);

    // Create a face-anchored 3D review pin & resolve it
    const pinRes = await fetch(`${srv.baseUrl}/collab/rooms/rover-room/pins`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        faceKey: 'n1.top',
        positionMM: [32, 16, 8],
        author: 'Alice',
        text: 'Check M6 bore chamfer',
      }),
    });
    assert.equal(pinRes.status, 201);
    const { pin } = (await pinRes.json()) as { pin: { id: string } };

    const resolveRes = await fetch(`${srv.baseUrl}/collab/rooms/rover-room/pins/${pin.id}/resolve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ resolvedBy: 'Bob' }),
    });
    assert.equal(resolveRes.status, 200);

    const events = await bobStream;
    ac.abort();
    const names = events.map(e => e.event);
    assert.ok(names.includes('snapshot'), `expected snapshot event, got ${names.join(',')}`);
    assert.ok(names.includes('op'), `expected op event, got ${names.join(',')}`);
    assert.ok(names.includes('pin'), `expected pin event, got ${names.join(',')}`);

    // Restart server and verify room CRDT state & resolved pin survive on disk!
    await srv.close();
    srv = await startCloudPlmServer({ dataDir, port: 0, requiredToken: 'collab-token' });
    const stateRes = await fetch(`${srv.baseUrl}/collab/rooms/rover-room/state`, {
      headers: { Authorization: 'Bearer collab-token' },
    });
    assert.equal(stateRes.status, 200);
    const persisted = (await stateRes.json()) as {
      parameters: Record<string, { value: number }>;
      pins: Array<{ id: string; resolved: boolean; resolvedBy?: string }>;
    };
    assert.equal(persisted.parameters.H.value, 24);
    assert.equal(persisted.pins.length, 1);
    assert.equal(persisted.pins[0].resolved, true);
    assert.equal(persisted.pins[0].resolvedBy, 'Bob');
  } finally {
    await srv.close();
    removeCloudDataDir(dataDir);
  }
});
