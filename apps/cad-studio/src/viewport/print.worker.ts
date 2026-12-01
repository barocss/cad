import { printLayers, type PrintLayers } from '@barocss/cad-model/print/layers';
import type { DisplayMesh } from '@barocss/cad-model/engine/mesh';
import { extrudePrintSupport } from './printSupport';
import type { PrintDisplay } from './printDisplay';
import { cloneDisplayMeshForTransfer, clonePrintLayerForTransfer, clonePrintSummaryForTransfer } from '../workers/transferables';

export interface PrintRequest {
  request: number; sourceKey: number;
  /** Omitted on subsequent layer scrubs of the same sourceKey when the worker already holds the meshes. */
  meshes?: DisplayMesh[];
  layer: number;
  direction?: [number, number, number]; layerHeight?: number; overhangLimit?: number;
  /** Summary key already cached by the client; when matching, summary & supportMesh are omitted from the reply. */
  knownSummaryKey?: number;
}
export type PrintWireDisplay = Omit<PrintDisplay, 'summary' | 'supportMesh'> & {
  summary?: PrintDisplay['summary'];
  supportMesh?: DisplayMesh;
};
export type PrintReply = { request: number; display: PrintWireDisplay } | { request: number; error: string };
let latest = 0, summaryKey = 0, cacheKey = '', model: PrintLayers | null = null, supportMesh: DisplayMesh | null = null;
const MAX_HELD_SOURCES = 4;
const heldSources = new Map<number, DisplayMesh[]>();

function rememberSource(key: number, meshes: DisplayMesh[]): void {
  heldSources.delete(key);
  heldSources.set(key, meshes);
  while (heldSources.size > MAX_HELD_SOURCES) {
    const oldest = heldSources.keys().next().value;
    if (oldest === undefined) break;
    heldSources.delete(oldest);
  }
}

function readSource(key: number): DisplayMesh[] | undefined {
  const meshes = heldSources.get(key);
  if (!meshes) return undefined;
  heldSources.delete(key);
  heldSources.set(key, meshes);
  return meshes;
}

function printCacheKey(job: PrintRequest): string {
  const d = job.direction;
  return `${job.sourceKey}|${d ? `${d[0]},${d[1]},${d[2]}` : ''}|${job.layerHeight ?? ''}|${job.overhangLimit ?? ''}`;
}

export function handleMessage(event: MessageEvent<PrintRequest>): void {
  const job = event.data; latest = job.request;
  if (job.meshes !== undefined) {
    rememberSource(job.sourceKey, job.meshes);
  }
  setTimeout(() => {
    if (latest !== job.request) return;
    try {
      const meshes = job.meshes ?? readSource(job.sourceKey);
      if (!meshes?.length || !meshes.some(m => m.indices.length)) throw new Error('No visible solid mesh to preview.');
      if (job.layerHeight !== undefined && !(Number.isFinite(job.layerHeight) && job.layerHeight > 0)) throw new Error('Layer height must be a finite positive distance.');
      if (job.direction && (job.direction.some(x => !Number.isFinite(x)) || !(Math.hypot(...job.direction) > 0))) throw new Error('Build direction must be finite and nonzero.');
      if (job.overhangLimit !== undefined && !(Number.isFinite(job.overhangLimit) && job.overhangLimit > 0 && job.overhangLimit < 90)) throw new Error('Overhang limit must be between 0 and 90 degrees.');
      if (!Number.isSafeInteger(job.layer) || job.layer < 0) throw new Error('Layer index must be a nonnegative safe integer.');
      const key = printCacheKey(job);
      if (!model || cacheKey !== key) {
        const next = printLayers(meshes, { direction: job.direction, layerHeight: job.layerHeight, overhangLimit: job.overhangLimit });
        if (!Number.isSafeInteger(next.count) || next.count < 1) throw new Error('Layer height produces an unsupported layer count.');
        const mesh = extrudePrintSupport(next.supportColumns);
        model = next; supportMesh = mesh; cacheKey = key; summaryKey++;
      }
      const k = Math.min(job.layer, model.count - 1), cachedLayer = model.layer(k);
      const transfer = new Set<ArrayBuffer>();
      // Clone cached layer/support TypedArrays once and transfer the fresh ArrayBuffers so the worker's
      // cached PrintLayers model and supportMesh stay intact for subsequent layer scrubs.
      const layer = clonePrintLayerForTransfer(cachedLayer, transfer);
      const includeSummary = job.knownSummaryKey !== summaryKey;
      let summary: PrintDisplay['summary'] | undefined;
      let wireSupportMesh: DisplayMesh | undefined;
      if (includeSummary) {
        const { layer: lazyLayer, ...rawSummary } = model; void lazyLayer;
        summary = clonePrintSummaryForTransfer(rawSummary, transfer);
        wireSupportMesh = cloneDisplayMeshForTransfer(supportMesh!, transfer);
      }
      const display: PrintWireDisplay = {
        request: job.request, summaryKey, layer,
        ...(includeSummary ? { summary, supportMesh: wireSupportMesh } : {}),
        top: Math.min(model.height, (k + 1) * model.layerHeight.value), supports: true, printed: true,
      };
      if (latest === job.request) (self as unknown as Worker).postMessage({ request: job.request, display } satisfies PrintReply, [...transfer]);
    } catch (error) {
      if (latest === job.request) (self as unknown as Worker).postMessage({ request: job.request, error: error instanceof Error ? error.message : String(error) } satisfies PrintReply);
    }
  }, 0);
}

if (typeof self !== 'undefined' && self.name !== 'print') {
  self.onmessage = handleMessage;
}
