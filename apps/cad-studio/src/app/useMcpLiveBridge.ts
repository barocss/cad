// Bi-Directional Live MCP-to-Studio Document & Selection Bridge hook:
// 1. Streams `.bcad` saves authored by an external MCP AI agent (`barocss-cad mcp --doc <path>`)
//    directly into the running CAD Studio 3D viewport over instant SSE (`/api/mcp-live-doc/stream`),
//    falling back gracefully to polling when SSE is unavailable.
// 2. Streams Studio 3D viewport selections (faces, edges, bodies, instances, direct geometry)
//    back to `/api/mcp-live-selection` so external Claude Code / Codex MCP agents can read what
//    the user clicked via the `studio_selection` tool.
import { useCallback, useEffect, useRef, useState } from 'react';

export interface McpLiveNotice {
  readonly title: string;
  readonly hint: string;
  readonly detail: string;
}

export interface McpLiveDocStatus {
  readonly active: boolean;
  readonly ready: boolean;
  readonly bidirectional?: boolean;
  readonly sse?: boolean;
  readonly fileName: string | null;
  readonly stamp?: string | null;
  readonly mtimeMs?: number;
  readonly sizeBytes?: number;
  readonly selectionUpdatedAt?: string | null;
}

export interface McpLiveBridgeState {
  readonly status: McpLiveDocStatus | null;
  readonly active: boolean;
  readonly ready: boolean;
  readonly fileName: string | null;
  readonly paused: boolean;
  readonly syncing: boolean;
  readonly pendingUpdate: boolean;
  readonly lastSyncAt: number | null;
  readonly bidirectional: boolean;
  readonly sse: boolean;
  togglePause(): void;
  setPaused(next: boolean): void;
  syncNow(): Promise<boolean>;
}

export interface McpLiveSelectionPayload {
  readonly fileName: string | null;
  readonly bodies: readonly number[];
  readonly faces: readonly string[];
  readonly edges: readonly string[];
  readonly instances: readonly string[];
  readonly direct: readonly string[];
  readonly updatedAt: string;
}

export interface McpLiveSelectionInput {
  readonly fileName?: string | null;
  readonly bodies?: readonly number[];
  readonly faces?: readonly { body: number; face: number }[];
  readonly edges?: readonly { body: number; edge: number }[];
  readonly instances?: readonly string[];
  readonly direct?: readonly string[];
}

export interface McpLiveBridgeOptions {
  readonly pollIntervalMs?: number;
  readonly selection?: McpLiveSelectionInput | null;
  readonly onStatusChange?: (status: McpLiveDocStatus) => void;
}

export function shouldReloadMcpLiveDoc(
  prevStamp: string | null,
  status: McpLiveDocStatus,
  paused = false,
): boolean {
  if (paused) return false;
  if (!status.active || !status.ready || !status.stamp) return false;
  return status.stamp !== prevStamp;
}

export function formatMcpSyncTime(lastSyncAt: number | null, now = Date.now()): string {
  if (lastSyncAt === null || !Number.isFinite(lastSyncAt)) return 'Waiting for sync';
  const elapsedSec = Math.max(0, Math.floor((now - lastSyncAt) / 1000));
  const d = new Date(lastSyncAt);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const clock = `${hh}:${mm}:${ss}`;
  if (elapsedSec < 5) return `${clock} · Just now`;
  if (elapsedSec < 60) return `${clock} · ${elapsedSec}s ago`;
  const mins = Math.floor(elapsedSec / 60);
  if (mins < 60) return `${clock} · ${mins}m ago`;
  return clock;
}

export function buildMcpSelectionPayload(input: McpLiveSelectionInput): McpLiveSelectionPayload {
  return {
    fileName: input.fileName ?? null,
    bodies: [...(input.bodies ?? [])],
    faces: (input.faces ?? []).map(f => `body${f.body}:face${f.face}`),
    edges: (input.edges ?? []).map(e => `body${e.body}:edge${e.edge}`),
    instances: [...(input.instances ?? [])],
    direct: [...(input.direct ?? [])],
    updatedAt: new Date().toISOString(),
  };
}

export function serializeSelectionSignature(input: McpLiveSelectionInput): string {
  return JSON.stringify({
    fileName: input.fileName ?? null,
    bodies: input.bodies ?? [],
    faces: (input.faces ?? []).map(f => `${f.body}:${f.face}`),
    edges: (input.edges ?? []).map(e => `${e.body}:${e.edge}`),
    instances: input.instances ?? [],
    direct: input.direct ?? [],
  });
}

/** Pushes manually saved `.bcad` bytes from CAD Studio back to the active bi-directional bridge. */
export async function pushDocBytesToMcpBridge(
  bytes: Uint8Array,
  fileName?: string,
): Promise<McpLiveDocStatus | null> {
  try {
    const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const res = await fetch('/api/mcp-live-doc', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        ...(fileName ? { 'x-mcp-filename': encodeURIComponent(fileName) } : {}),
      },
      body,
    });
    if (!res.ok) return null;
    return (await res.json()) as McpLiveDocStatus;
  } catch {
    return null;
  }
}

export function useMcpLiveBridge(
  openFile: (file: File) => Promise<boolean | void>,
  onNotice?: (notice: McpLiveNotice) => void,
  optionsOrPollMs: number | McpLiveBridgeOptions = 800,
): McpLiveBridgeState {
  const pollIntervalMs =
    typeof optionsOrPollMs === 'number' ? optionsOrPollMs : (optionsOrPollMs.pollIntervalMs ?? 800);
  const selection = typeof optionsOrPollMs === 'number' ? null : (optionsOrPollMs.selection ?? null);
  const onStatusChange = typeof optionsOrPollMs === 'number' ? undefined : optionsOrPollMs.onStatusChange;

  const openRef = useRef(openFile);
  const noticeRef = useRef(onNotice);
  const statusChangeRef = useRef(onStatusChange);
  openRef.current = openFile;
  noticeRef.current = onNotice;
  statusChangeRef.current = onStatusChange;

  const [bridgeStatus, setBridgeStatus] = useState<McpLiveDocStatus | null>(null);
  const [paused, setPausedState] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const lastStampRef = useRef<string | null>(null);
  const loadingRef = useRef(false);
  const cancelledRef = useRef(false);

  const fetchAndLoadDoc = useCallback(async (status: McpLiveDocStatus, manual = false): Promise<boolean> => {
    if (cancelledRef.current || loadingRef.current) return false;
    if (!status.active || !status.ready) return false;
    loadingRef.current = true;
    setSyncing(true);
    try {
      const docRes = await fetch('/api/mcp-live-doc', { cache: 'no-store' });
      if (docRes.ok && !cancelledRef.current) {
        const bytes = await docRes.arrayBuffer();
        const fileName = status.fileName || 'mcp-live.bcad';
        lastStampRef.current = status.stamp ?? null;
        setPendingUpdate(false);
        const opened = await openRef.current(new File([bytes], fileName, { type: 'application/octet-stream' }));
        if (opened !== false && !cancelledRef.current) {
          setLastSyncAt(Date.now());
          noticeRef.current?.({
            title: 'MCP Live Sync',
            hint: manual ? `Synced ${fileName}` : `Loaded live updates from ${fileName}`,
            detail: '',
          });
          return true;
        }
      }
      return false;
    } catch {
      return false;
    } finally {
      loadingRef.current = false;
      if (!cancelledRef.current) setSyncing(false);
    }
  }, []);

  const syncNow = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch('/api/mcp-live-doc/status', { cache: 'no-store' });
      if (!res.ok || cancelledRef.current) return false;
      const status = (await res.json()) as McpLiveDocStatus;
      setBridgeStatus(status);
      statusChangeRef.current?.(status);
      if (!status.active || !status.ready) return false;
      return await fetchAndLoadDoc(status, true);
    } catch {
      return false;
    }
  }, [fetchAndLoadDoc]);

  const setPaused = useCallback((next: boolean) => {
    pausedRef.current = next;
    setPausedState(next);
    if (!next) {
      // On resume, pull any update that arrived while paused.
      void (async () => {
        try {
          const res = await fetch('/api/mcp-live-doc/status', { cache: 'no-store' });
          if (!res.ok || cancelledRef.current) return;
          const status = (await res.json()) as McpLiveDocStatus;
          setBridgeStatus(status);
          statusChangeRef.current?.(status);
          if (shouldReloadMcpLiveDoc(lastStampRef.current, status, false)) {
            await fetchAndLoadDoc(status, false);
          } else {
            setPendingUpdate(false);
          }
        } catch {
          // Bridge unavailable; stay quiet.
        }
      })();
    }
  }, [fetchAndLoadDoc]);

  const togglePause = useCallback(() => {
    setPaused(!pausedRef.current);
  }, [setPaused]);

  useEffect(() => {
    cancelledRef.current = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let es: EventSource | null = null;

    const loadDocIfUpdated = async (status: McpLiveDocStatus) => {
      if (cancelledRef.current) return;
      setBridgeStatus(status);
      statusChangeRef.current?.(status);
      if (pausedRef.current) {
        if (shouldReloadMcpLiveDoc(lastStampRef.current, status, false)) {
          setPendingUpdate(true);
        }
        return;
      }
      if (!shouldReloadMcpLiveDoc(lastStampRef.current, status, false)) return;
      await fetchAndLoadDoc(status, false);
    };

    const startPolling = () => {
      const poll = async () => {
        try {
          const res = await fetch('/api/mcp-live-doc/status', { cache: 'no-store' });
          if (!res.ok || cancelledRef.current) return;
          const status = (await res.json()) as McpLiveDocStatus;
          if (!status.active || cancelledRef.current) return;
          await loadDocIfUpdated(status);
          if (!cancelledRef.current) {
            timer = setTimeout(() => { void poll(); }, pollIntervalMs);
          }
        } catch {
          // Static production host or server offline: stay completely idle with zero overhead.
        }
      };
      timer = setTimeout(() => { void poll(); }, pollIntervalMs);
    };

    const bootstrap = async () => {
      try {
        const res = await fetch('/api/mcp-live-doc/status', { cache: 'no-store' });
        if (!res.ok || cancelledRef.current) return;
        const status = (await res.json()) as McpLiveDocStatus;
        if (!status.active || cancelledRef.current) return;

        await loadDocIfUpdated(status);
        if (cancelledRef.current) return;

        if (status.sse && typeof EventSource !== 'undefined') {
          es = new EventSource('/api/mcp-live-doc/stream');
          const onSseStatus = (ev: MessageEvent) => {
            try {
              const nextStatus = JSON.parse(String(ev.data)) as McpLiveDocStatus;
              void loadDocIfUpdated(nextStatus);
            } catch {
              // Ignore malformed SSE frame.
            }
          };
          es.addEventListener('status', onSseStatus);
          es.addEventListener('doc-updated', onSseStatus);
          es.onerror = () => {
            es?.close();
            es = null;
            if (!cancelledRef.current && !timer) startPolling();
          };
        } else {
          startPolling();
        }
      } catch {
        // Static production host or server offline: stay completely idle with zero overhead.
      }
    };

    void bootstrap();
    return () => {
      cancelledRef.current = true;
      if (timer) clearTimeout(timer);
      if (es) es.close();
    };
  }, [pollIntervalMs, fetchAndLoadDoc]);

  // Bi-directional viewport selection sync: only active when bridge is online and not paused.
  const selectionSig = selection ? serializeSelectionSignature(selection) : '';
  const lastSentSigRef = useRef<string>('');
  const selectionRef = useRef<McpLiveSelectionInput | null>(selection);
  selectionRef.current = selection;

  useEffect(() => {
    if (!bridgeStatus?.active || paused || !selectionRef.current || !selectionSig) return;
    if (selectionSig === lastSentSigRef.current) return;

    const timer = setTimeout(() => {
      const current = selectionRef.current;
      if (!current || pausedRef.current) return;
      lastSentSigRef.current = selectionSig;
      const payload = buildMcpSelectionPayload(current);
      void fetch('/api/mcp-live-selection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {
        // Bridge went offline; ignore silently.
      });
    }, 120);

    return () => clearTimeout(timer);
  }, [bridgeStatus?.active, paused, selectionSig]);

  return {
    status: bridgeStatus,
    active: Boolean(bridgeStatus?.active),
    ready: Boolean(bridgeStatus?.ready),
    fileName: bridgeStatus?.fileName ?? null,
    paused,
    syncing,
    pendingUpdate,
    lastSyncAt,
    bidirectional: Boolean(bridgeStatus?.bidirectional),
    sse: Boolean(bridgeStatus?.sse),
    togglePause,
    setPaused,
    syncNow,
  };
}
