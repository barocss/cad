/// <reference lib="webworker" />
// Reads parts' mate faces off the main thread (beside the engine worker, which evaluates for display).
import { faceTableOf } from '@barocss/cad-model/assembly/faces';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { packFaceTable, type PackedFaceTable } from '../workers/transferables';

export type FacesWorkerReply =
  | { id: number; packed: PackedFaceTable }
  | { id: number; error: string };

export function handleMessage(event: MessageEvent<{ id: number; doc: StudioDoc }>): void {
  try {
    // Pack into fresh transferable TypedArrays so `faceTableOf`'s internal cache stays intact
    // while numeric face geometry transfers zero-copy across threads.
    const { packed, transfer } = packFaceTable(faceTableOf(event.data.doc));
    (self as unknown as Worker).postMessage({ id: event.data.id, packed } satisfies FacesWorkerReply, transfer);
  } catch (cause) {
    (self as unknown as Worker).postMessage({
      id: event.data.id,
      error: cause instanceof Error ? cause.message : String(cause),
    } satisfies FacesWorkerReply);
  }
}

if (typeof self !== 'undefined' && self.name !== 'faces') {
  self.onmessage = handleMessage;
}
