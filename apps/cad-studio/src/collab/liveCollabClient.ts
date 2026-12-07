// Browser Live Collaboration Client (#1795 / P3-2) connecting CAD Studio tabs via SSE + HTTP
// to `CollabRoomHub` for real-time teammate presence, HLC-ordered CRDT parameter sync, and 3D review pins.
import type { HlcTimestamp } from '@barocss/cad';
import type {
  CollabCrdtOp,
  CollabPeerPresence,
  CollabReviewPin,
  CollabRoomSnapshot,
} from '../../server/collabRoomHub';

export type { CollabCrdtOp, CollabPeerPresence, CollabReviewPin, CollabRoomSnapshot };

export interface LiveCollabClientOptions {
  readonly baseUrl: string;
  readonly roomId: string;
  readonly peerId: string;
  readonly userName: string;
  readonly color: string;
  readonly workspace?: string;
  readonly token?: string;
  readonly onSnapshot?: (snapshot: CollabRoomSnapshot) => void;
  readonly onPresence?: (peers: readonly CollabPeerPresence[]) => void;
  readonly onOp?: (event: { applied: boolean; op: CollabCrdtOp; revision: number; parameters: CollabRoomSnapshot['parameters'] }) => void;
  readonly onPin?: (pin: CollabReviewPin) => void;
  readonly onPinResolved?: (pin: CollabReviewPin) => void;
  readonly onStatusChange?: (status: 'connecting' | 'connected' | 'disconnected') => void;
}

export class LiveCollabClient {
  private readonly opts: LiveCollabClientOptions;
  private source: EventSource | null = null;
  private lastWallMs = 0;
  private logicalCounter = 0;

  constructor(opts: LiveCollabClientOptions) {
    this.opts = opts;
  }

  private get roomBase(): string {
    const clean = this.opts.baseUrl.replace(/\/+$/, '');
    return `${clean}/collab/rooms/${encodeURIComponent(this.opts.roomId)}`;
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {}),
    };
  }

  private nextHlc(): HlcTimestamp {
    const now = Date.now();
    if (now > this.lastWallMs) {
      this.lastWallMs = now;
      this.logicalCounter = 0;
    } else {
      this.logicalCounter += 1;
    }
    return { wallMs: this.lastWallMs, logical: this.logicalCounter, peerId: this.opts.peerId };
  }

  connect(): void {
    this.disconnect();
    this.opts.onStatusChange?.('connecting');
    const qs = new URLSearchParams({
      peerId: this.opts.peerId,
      userName: this.opts.userName,
      color: this.opts.color,
      workspace: this.opts.workspace ?? 'Design',
      ...(this.opts.token ? { token: this.opts.token } : {}),
    });
    const es = new EventSource(`${this.roomBase}/stream?${qs.toString()}`);
    this.source = es;

    es.onopen = () => {
      this.opts.onStatusChange?.('connected');
    };
    es.onerror = () => {
      this.opts.onStatusChange?.('disconnected');
    };
    es.addEventListener('snapshot', (e: MessageEvent<string>) => {
      this.opts.onStatusChange?.('connected');
      const snap = JSON.parse(e.data) as CollabRoomSnapshot;
      this.opts.onSnapshot?.(snap);
    });
    es.addEventListener('presence', (e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as { peers: CollabPeerPresence[] };
      this.opts.onPresence?.(data.peers);
    });
    es.addEventListener('op', (e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as {
        applied: boolean;
        op: CollabCrdtOp;
        revision: number;
        parameters: CollabRoomSnapshot['parameters'];
      };
      this.opts.onOp?.(data);
    });
    es.addEventListener('pin', (e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as { pin: CollabReviewPin };
      this.opts.onPin?.(data.pin);
    });
    es.addEventListener('pin-resolved', (e: MessageEvent<string>) => {
      const data = JSON.parse(e.data) as { pin: CollabReviewPin };
      this.opts.onPinResolved?.(data.pin);
    });
  }

  disconnect(): void {
    if (this.source) {
      this.source.close();
      this.source = null;
    }
    this.opts.onStatusChange?.('disconnected');
  }

  async updatePresence(patch: { workspace: string; selectedFaceId?: string }): Promise<void> {
    await fetch(`${this.roomBase}/presence`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        peerId: this.opts.peerId,
        userName: this.opts.userName,
        color: this.opts.color,
        workspace: patch.workspace,
        ...(patch.selectedFaceId ? { selectedFaceId: patch.selectedFaceId } : {}),
      }),
    });
  }

  async sendParamOp(paramName: string, value: number): Promise<void> {
    const res = await fetch(`${this.roomBase}/ops`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        peerId: this.opts.peerId,
        userName: this.opts.userName,
        hlc: this.nextHlc(),
        kind: 'set-parameter',
        paramName,
        value,
      }),
    });
    if (!res.ok) throw new Error(`CRDT op failed (${res.status})`);
  }

  async createPin(input: { faceKey: string; positionMM: readonly [number, number, number]; text: string }): Promise<void> {
    const res = await fetch(`${this.roomBase}/pins`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        faceKey: input.faceKey,
        positionMM: input.positionMM,
        author: this.opts.userName,
        authorColor: this.opts.color,
        text: input.text,
      }),
    });
    if (!res.ok) throw new Error(`Create review pin failed (${res.status})`);
  }

  async resolvePin(pinId: string): Promise<void> {
    const res = await fetch(`${this.roomBase}/pins/${encodeURIComponent(pinId)}/resolve`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ resolvedBy: this.opts.userName }),
    });
    if (!res.ok) throw new Error(`Resolve review pin failed (${res.status})`);
  }
}
