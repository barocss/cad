import { useEffect, useMemo, useRef, useState } from 'react';
import { PRINT_LAYERS_VERSION } from '@barocss/cad-model/print/layers';
import type { DisplayMesh } from '@barocss/cad-model/engine/mesh';
import type { PrintDisplay } from './printDisplay';
import type { PrintReply, PrintRequest } from './print.worker';

export interface PrintOptions { layer: number; layerHeight?: number; direction?: [number, number, number]; overhangLimit?: number; supports: boolean; printed: boolean }
export interface PrintState { stage: 'pending' | 'ready' | 'error'; display: PrintDisplay | null; count?: number; error?: string }
/** One Model summary per source/options, lazy layer requests, and no old-source frame during source/pose changes. */
export function usePrintLayers(active: boolean, meshes: DisplayMesh[], options: PrintOptions): PrintState {
  const worker = useRef<Worker | null>(null), request = useRef(0), source = useRef({ meshes, key: 1 }), sentSource = useRef(0), support = useRef<{ key: number; mesh: DisplayMesh; summary: PrintDisplay['summary'] } | null>(null);
  if (source.current.meshes !== meshes) source.current = { meshes, key: source.current.key + 1 };
  const directionKey = options.direction ? `${options.direction[0]},${options.direction[1]},${options.direction[2]}` : '';
  const scope = useMemo(() => ({}), [active, meshes, directionKey, options.layerHeight, options.overhangLimit]);
  const range = useRef<{ scope: object; count: number } | null>(null);
  const key = useMemo(() => ({}), [active, meshes, directionKey, options.layer, options.layerHeight, options.overhangLimit]);
  const [result, setResult] = useState<{ key: object; state: PrintState } | null>(null);
  useEffect(() => {
    if (!active) return;
    const next = new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), { type: 'module', name: 'print' }); worker.current = next; support.current = null; sentSource.current = 0;
    return () => { request.current++; next.terminate(); if (worker.current === next) worker.current = null; };
  }, [active]);
  useEffect(() => {
    const next = worker.current; if (!active || !next) return;
    const id = ++request.current;
    setResult({ key, state: { stage: 'pending', display: null } });
    next.onmessage = (event: MessageEvent<PrintReply>) => {
      const value = event.data; if (id !== request.current || value.request !== id) return;
      if ('error' in value) { setResult({ key, state: { stage: 'error', display: null, error: value.error } }); return; }
      if (value.display.summary && value.display.supportMesh) {
        if (value.display.summary.version !== PRINT_LAYERS_VERSION) { setResult({ key, state: { stage: 'error', display: null, error: 'Print preview version is not supported.' } }); return; }
        if (support.current?.key !== value.display.summaryKey) support.current = { key: value.display.summaryKey, mesh: value.display.supportMesh, summary: value.display.summary };
      }
      if (!support.current || support.current.key !== value.display.summaryKey) {
        setResult({ key, state: { stage: 'error', display: null, error: 'Print preview summary was not received.' } });
        return;
      }
      range.current = { scope, count: support.current.summary.count };
      setResult({ key, state: { stage: 'ready', display: { ...value.display, supportMesh: support.current.mesh, summary: support.current.summary } } });
    };
    next.onerror = event => { if (id === request.current) { sentSource.current = 0; setResult({ key, state: { stage: 'error', display: null, error: event.message || 'Print preview worker failed.' } }); } };
    // Send meshes only when the source changed; copy, do not transfer, because the viewport retains `meshes`.
    const fresh = sentSource.current !== source.current.key;
    const job: PrintRequest = {
      request: id, sourceKey: source.current.key,
      ...(fresh ? { meshes } : {}),
      layer: options.layer, layerHeight: options.layerHeight, direction: options.direction, overhangLimit: options.overhangLimit,
      ...(support.current ? { knownSummaryKey: support.current.key } : {}),
    };
    try { next.postMessage(job); sentSource.current = source.current.key; }
    catch (error) { setResult({ key, state: { stage: 'error', display: null, error: error instanceof Error ? error.message : String(error) } }); }
    return () => { if (request.current === id) request.current++; };
  }, [active, key, meshes]);
  const state = active && result?.key === key ? result.state : { stage: 'pending' as const, display: null };
  // Layer requests keep their known range without exposing old geometry or another source's bounds.
  const current = { ...state, count: active && range.current?.scope === scope ? range.current.count : undefined };
  return useMemo(() => current.display ? { ...current, display: { ...current.display, supports: options.supports, printed: options.printed } } : current, [current, options.supports, options.printed]);
}
