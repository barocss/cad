import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { modelHash } from '@barocss/cad-model/chat';
import type { EngineClient, ProposalOverlay } from '../engine/client';
import type { Lanes } from '../engine/lanes';
import { hasVisibleEditDiffGeometry } from './editChangeDiffHelpers';

export type EditChangeDiffSource = 'parameter' | 'gizmo';

interface PendingEditDiff {
  readonly beforeDoc: StudioDoc;
  readonly afterDoc: StudioDoc;
  readonly source: EditChangeDiffSource;
  readonly id: number;
}

const AUTO_FADE_MS = 5500;

/**
 * Computes a lightweight, non-blocking 3D green (material added) / red (material removed)
 * volume diff overlay after parameter edits or gizmo drag commits using the native worker
 * `engine.proposalDiff` pipeline on a dedicated `'edit-diff'` lane.
 */
export function useEditChangeDiff({
  doc,
  docGeneration,
  engine,
  lanes,
  revision,
  suppressed,
}: {
  doc: StudioDoc;
  docGeneration: number;
  engine: EngineClient;
  lanes: Lanes;
  revision: RefObject<number>;
  suppressed: boolean;
}) {
  const [enabled, setEnabled] = useState(true);
  const [pinned, setPinned] = useState(false);
  const [pending, setPending] = useState<PendingEditDiff | null>(null);
  const [computed, setComputed] = useState<{
    readonly id: number;
    readonly doc: StudioDoc;
    readonly source: EditChangeDiffSource;
    readonly overlay: ProposalOverlay;
  } | null>(null);

  // Reset diff whenever a brand-new document or template is loaded.
  useEffect(() => {
    lanes.cancel('edit-diff');
    setPending(null);
    setComputed(null);
    setPinned(false);
  }, [docGeneration, lanes]);

  // Clear immediately when user disables diff or when higher-priority overlays take over.
  useEffect(() => {
    if (!enabled || suppressed) {
      lanes.cancel('edit-diff');
      setPending(null);
      setComputed(null);
    }
  }, [enabled, suppressed, lanes]);

  const record = useCallback((beforeDoc: StudioDoc, afterDoc: StudioDoc, source: EditChangeDiffSource) => {
    if (!enabled || suppressed) return;
    if (beforeDoc === afterDoc) return;
    setPending({ beforeDoc, afterDoc, source, id: Date.now() + Math.random() });
  }, [enabled, suppressed]);

  const clear = useCallback(() => {
    lanes.cancel('edit-diff');
    setPending(null);
    setComputed(null);
    setPinned(false);
  }, [lanes]);

  const togglePin = useCallback(() => {
    setPinned(v => !v);
  }, []);

  // Run worker boolean diff asynchronously on the dedicated 'edit-diff' lane.
  useEffect(() => {
    if (!pending || !enabled || suppressed) return;
    const at = revision.current++;
    const key = `edit-diff:${pending.source}:${pending.id}`;
    void lanes.run('edit-diff', { revision: at, source: key }, () =>
      engine.proposalDiff(pending.beforeDoc, pending.afterDoc, at, {
        revision: modelHash(pending.afterDoc),
        proposal: key,
      }),
    ).then(reply => {
      if (reply.stale) return;
      if ('error' in reply.result || !hasVisibleEditDiffGeometry(reply.result)) {
        setComputed(null);
        return;
      }
      setComputed({
        id: pending.id,
        doc: pending.afterDoc,
        source: pending.source,
        overlay: reply.result,
      });
    });
    return () => lanes.cancel('edit-diff');
  }, [pending, enabled, suppressed, engine, lanes, revision]);

  // Auto-fade the overlay after a calm viewing window unless pinned.
  useEffect(() => {
    if (!computed || pinned) return;
    const timer = window.setTimeout(() => {
      setComputed(prev => (prev?.id === computed.id ? null : prev));
      setPending(prev => (prev?.id === computed.id ? null : prev));
    }, AUTO_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [computed, pinned]);

  const activeOverlay = enabled && !suppressed && computed && computed.doc === doc
    ? computed.overlay
    : null;

  return {
    enabled,
    setEnabled,
    pinned,
    togglePin,
    source: activeOverlay && computed ? computed.source : null,
    overlay: activeOverlay,
    record,
    clear,
  };
}
