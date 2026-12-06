// Live MCP-to-Studio Document Bridge hook:
// Automatically streams `.bcad` saves authored by an external MCP AI agent (`scripts/cad-mcp.mjs --doc <path>`)
// directly into the running CAD Studio 3D viewport whenever `CAD_STUDIO_MCP_DOC` is configured on the dev server.
import { useEffect, useRef } from 'react';

export interface McpLiveNotice {
  readonly title: string;
  readonly hint: string;
  readonly detail: string;
}

export interface McpLiveDocStatus {
  readonly active: boolean;
  readonly ready: boolean;
  readonly fileName: string | null;
  readonly stamp?: string | null;
  readonly mtimeMs?: number;
  readonly sizeBytes?: number;
}

export function shouldReloadMcpLiveDoc(
  prevStamp: string | null,
  status: McpLiveDocStatus,
): boolean {
  if (!status.active || !status.ready || !status.stamp) return false;
  return status.stamp !== prevStamp;
}

export function useMcpLiveBridge(
  openFile: (file: File) => Promise<void>,
  onNotice?: (notice: McpLiveNotice) => void,
  pollIntervalMs = 800,
): void {
  const openRef = useRef(openFile);
  const noticeRef = useRef(onNotice);
  openRef.current = openFile;
  noticeRef.current = onNotice;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastStamp: string | null = null;

    const poll = async () => {
      try {
        const res = await fetch('/api/mcp-live-doc/status', { cache: 'no-store' });
        if (!res.ok || cancelled) return;
        const status = (await res.json()) as McpLiveDocStatus;
        if (!status.active || cancelled) return;

        if (shouldReloadMcpLiveDoc(lastStamp, status)) {
          const docRes = await fetch('/api/mcp-live-doc', { cache: 'no-store' });
          if (docRes.ok && !cancelled) {
            const bytes = await docRes.arrayBuffer();
            const fileName = status.fileName || 'mcp-live.bcad';
            lastStamp = status.stamp ?? null;
            await openRef.current(new File([bytes], fileName, { type: 'application/octet-stream' }));
            noticeRef.current?.({
              title: 'MCP Live Sync',
              hint: `Loaded live updates from ${fileName}`,
              detail: '',
            });
          }
        }

        if (!cancelled) {
          timer = setTimeout(() => { void poll(); }, pollIntervalMs);
        }
      } catch {
        // Static production host or server offline: stay completely idle with zero overhead.
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pollIntervalMs]);
}
