// Real-Time Multi-User CRDT Collaboration, Teammate Presence & 3D Review Pins Hub (#1795 / P3-2).
// Persists durable room state (HLC-ordered CRDT parameter/feature ops & face-anchored 3D review pins)
// under `<dataDir>/rooms/<roomId>.json` and pushes live updates to all connected clients via SSE.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { compareHlc, type HlcTimestamp } from '@barocss/cad';

export interface CollabPeerPresence {
  readonly peerId: string;
  readonly userName: string;
  readonly color: string;
  readonly workspace: string;
  readonly selectedFaceId?: string;
  readonly lastSeenMs: number;
}

export interface CollabCrdtOp {
  readonly opId: string;
  readonly peerId: string;
  readonly userName: string;
  readonly hlc: HlcTimestamp;
  readonly kind: 'set-parameter' | 'feature-note';
  readonly paramName: string;
  readonly value: number;
  readonly createdAt: string;
}

export interface CollabReviewPin {
  readonly id: string;
  readonly faceKey: string;
  readonly positionMM: readonly [number, number, number];
  readonly author: string;
  readonly authorColor: string;
  readonly text: string;
  readonly resolved: boolean;
  readonly createdAt: string;
  readonly resolvedAt?: string;
  readonly resolvedBy?: string;
}

export interface PersistedCollabRoom {
  readonly roomId: string;
  readonly revision: number;
  readonly parameters: Record<string, { value: number; hlc: HlcTimestamp; updatedBy: string }>;
  readonly ops: CollabCrdtOp[];
  readonly pins: CollabReviewPin[];
}

export interface CollabRoomSnapshot {
  readonly roomId: string;
  readonly revision: number;
  readonly peers: readonly CollabPeerPresence[];
  readonly parameters: Record<string, { value: number; hlc: HlcTimestamp; updatedBy: string }>;
  readonly ops: readonly CollabCrdtOp[];
  readonly pins: readonly CollabReviewPin[];
}

interface LiveStreamClient {
  readonly peerId: string;
  readonly res: ServerResponse;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, filePath);
}

export class CollabRoomHub {
  private readonly roomsDir: string;
  private readonly streamsByRoom = new Map<string, Set<LiveStreamClient>>();
  private readonly peersByRoom = new Map<string, Map<string, CollabPeerPresence>>();

  constructor(dataDir: string) {
    this.roomsDir = join(dataDir, 'rooms');
    mkdirSync(this.roomsDir, { recursive: true });
  }

  private roomFile(roomId: string): string {
    return join(this.roomsDir, `${roomId}.json`);
  }

  private loadRoom(roomId: string): PersistedCollabRoom {
    const fp = this.roomFile(roomId);
    if (!existsSync(fp)) {
      return { roomId, revision: 0, parameters: {}, ops: [], pins: [] };
    }
    try {
      return JSON.parse(readFileSync(fp, 'utf8')) as PersistedCollabRoom;
    } catch {
      return { roomId, revision: 0, parameters: {}, ops: [], pins: [] };
    }
  }

  private saveRoom(room: PersistedCollabRoom): void {
    atomicWriteJson(this.roomFile(room.roomId), room);
  }

  private peersOf(roomId: string): CollabPeerPresence[] {
    const map = this.peersByRoom.get(roomId);
    if (!map) return [];
    return [...map.values()].sort((a, b) => (a.userName < b.userName ? -1 : a.userName > b.userName ? 1 : 0));
  }

  private broadcast(roomId: string, event: string, payload: unknown): void {
    const clients = this.streamsByRoom.get(roomId);
    if (!clients || clients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      try {
        client.res.write(frame);
      } catch {
        // Ignore broken sockets; cleanup happens on close.
      }
    }
  }

  getSnapshot(roomId: string): CollabRoomSnapshot {
    const room = this.loadRoom(roomId);
    return {
      roomId: room.roomId,
      revision: room.revision,
      peers: this.peersOf(roomId),
      parameters: room.parameters,
      ops: room.ops.slice(-50),
      pins: room.pins,
    };
  }

  attachStream(
    roomId: string,
    req: IncomingMessage,
    res: ServerResponse,
    peer: { peerId: string; userName: string; color: string; workspace: string },
    corsOrigin: string,
  ): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': corsOrigin,
    });

    const client: LiveStreamClient = { peerId: peer.peerId, res };
    let clients = this.streamsByRoom.get(roomId);
    if (!clients) {
      clients = new Set();
      this.streamsByRoom.set(roomId, clients);
    }
    clients.add(client);

    let peers = this.peersByRoom.get(roomId);
    if (!peers) {
      peers = new Map();
      this.peersByRoom.set(roomId, peers);
    }
    peers.set(peer.peerId, {
      peerId: peer.peerId,
      userName: peer.userName,
      color: peer.color,
      workspace: peer.workspace,
      lastSeenMs: Date.now(),
    });

    // Send immediate initial room snapshot to the joining client
    const snap = this.getSnapshot(roomId);
    res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);

    // Broadcast updated presence list to every peer in the room
    this.broadcast(roomId, 'presence', { roomId, peers: snap.peers });

    const keepalive = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 15_000);
    keepalive.unref?.();

    const cleanup = () => {
      clearInterval(keepalive);
      clients?.delete(client);
      if (clients && clients.size === 0) this.streamsByRoom.delete(roomId);
      const stillConnected = clients ? [...clients].some(c => c.peerId === peer.peerId) : false;
      if (!stillConnected) {
        peers?.delete(peer.peerId);
        if (peers && peers.size === 0) this.peersByRoom.delete(roomId);
        this.broadcast(roomId, 'presence', { roomId, peers: this.peersOf(roomId) });
      }
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  updatePresence(roomId: string, presence: Omit<CollabPeerPresence, 'lastSeenMs'>): CollabPeerPresence[] {
    let peers = this.peersByRoom.get(roomId);
    if (!peers) {
      peers = new Map();
      this.peersByRoom.set(roomId, peers);
    }
    peers.set(presence.peerId, { ...presence, lastSeenMs: Date.now() });
    const list = this.peersOf(roomId);
    this.broadcast(roomId, 'presence', { roomId, peers: list });
    return list;
  }

  applyOp(roomId: string, input: Omit<CollabCrdtOp, 'opId' | 'createdAt'> & { opId?: string }): {
    readonly applied: boolean;
    readonly op: CollabCrdtOp;
    readonly snapshot: CollabRoomSnapshot;
  } {
    const room = this.loadRoom(roomId);
    const op: CollabCrdtOp = {
      opId: input.opId ?? `op_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      peerId: input.peerId,
      userName: input.userName,
      hlc: input.hlc,
      kind: input.kind,
      paramName: input.paramName,
      value: input.value,
      createdAt: new Date().toISOString(),
    };

    // Deterministic HLC Last-Writer-Wins (LWW) CRDT merge via @barocss/cad compareHlc
    const prev = room.parameters[op.paramName];
    const wins = !prev || compareHlc(op.hlc, prev.hlc) >= 0;
    const nextParams = wins
      ? { ...room.parameters, [op.paramName]: { value: op.value, hlc: op.hlc, updatedBy: op.userName } }
      : room.parameters;

    const nextOps = [...room.ops, op].slice(-200);
    const updated: PersistedCollabRoom = {
      roomId: room.roomId,
      revision: room.revision + 1,
      parameters: nextParams,
      ops: nextOps,
      pins: room.pins,
    };
    this.saveRoom(updated);

    const snapshot = this.getSnapshot(roomId);
    this.broadcast(roomId, 'op', { roomId, applied: wins, op, revision: updated.revision, parameters: updated.parameters });
    return { applied: wins, op, snapshot };
  }

  createPin(
    roomId: string,
    input: {
      faceKey: string;
      positionMM: readonly [number, number, number];
      author: string;
      authorColor?: string;
      text: string;
    },
  ): { readonly pin: CollabReviewPin; readonly snapshot: CollabRoomSnapshot } {
    const room = this.loadRoom(roomId);
    const pin: CollabReviewPin = {
      id: `pin_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      faceKey: input.faceKey,
      positionMM: [input.positionMM[0], input.positionMM[1], input.positionMM[2]],
      author: input.author,
      authorColor: input.authorColor ?? '#38bdf8',
      text: input.text,
      resolved: false,
      createdAt: new Date().toISOString(),
    };
    const updated: PersistedCollabRoom = {
      ...room,
      revision: room.revision + 1,
      pins: [...room.pins, pin],
    };
    this.saveRoom(updated);

    const snapshot = this.getSnapshot(roomId);
    this.broadcast(roomId, 'pin', { roomId, pin, revision: updated.revision });
    return { pin, snapshot };
  }

  resolvePin(roomId: string, pinId: string, resolvedBy: string): { readonly pin: CollabReviewPin; readonly snapshot: CollabRoomSnapshot } | null {
    const room = this.loadRoom(roomId);
    const idx = room.pins.findIndex(p => p.id === pinId);
    if (idx < 0) return null;
    const resolvedPin: CollabReviewPin = {
      ...room.pins[idx],
      resolved: true,
      resolvedAt: new Date().toISOString(),
      resolvedBy,
    };
    const nextPins = room.pins.slice();
    nextPins[idx] = resolvedPin;
    const updated: PersistedCollabRoom = {
      ...room,
      revision: room.revision + 1,
      pins: nextPins,
    };
    this.saveRoom(updated);

    const snapshot = this.getSnapshot(roomId);
    this.broadcast(roomId, 'pin-resolved', { roomId, pin: resolvedPin, revision: updated.revision });
    return { pin: resolvedPin, snapshot };
  }

  activeRoomCount(): number {
    return this.streamsByRoom.size;
  }

  closeAll(): void {
    for (const clients of this.streamsByRoom.values()) {
      for (const client of clients) {
        try { client.res.end(); } catch { /* ignore */ }
      }
    }
    this.streamsByRoom.clear();
    this.peersByRoom.clear();
  }
}
