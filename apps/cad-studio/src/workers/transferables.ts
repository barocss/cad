import type { FaceTable, MateFace } from '@barocss/cad-model/assembly/mates';
import type { CylinderDisplayTier, DisplayMesh } from '@barocss/cad-model/engine/mesh';
import type { LayerLoop, PrintLayer, SupportColumn } from '@barocss/cad-model/print/layers';
import type { CamRemoval } from '../viewport/camDisplay';
import type { ClearanceDisplay } from '../viewport/clearanceDisplay';
import type { PrintSummary } from '../viewport/printDisplay';

/**
 * Register a TypedArray/DataView backing ArrayBuffer for zero-copy Worker transfer.
 * Deduplicates shared ArrayBuffers (preventing DataCloneError), skips empty buffers and SharedArrayBuffers,
 * and respects an optional `exclude` set for buffers still retained by the sender.
 */
export function addTransferable(
  view: ArrayBufferView | null | undefined,
  out: Set<ArrayBuffer>,
  exclude?: ReadonlySet<ArrayBuffer>,
): void {
  if (!view) return;
  const buf = view.buffer;
  if (buf instanceof ArrayBuffer && buf.byteLength > 0 && !exclude?.has(buf)) out.add(buf);
}

function collectPacketTransferables(
  packet: Omit<CylinderDisplayTier, 'chordErrorMM'>,
  out: Set<ArrayBuffer>,
  exclude?: ReadonlySet<ArrayBuffer>,
): void {
  addTransferable(packet.positions, out, exclude);
  addTransferable(packet.normals, out, exclude);
  addTransferable(packet.faceOfVertex, out, exclude);
  addTransferable(packet.indices, out, exclude);
  addTransferable(packet.edgeLines, out, exclude);
  addTransferable(packet.edgeOfSegment, out, exclude);
}

/** Collect all unique transferable ArrayBuffers owned by an unretained DisplayMesh. */
export function collectDisplayMeshTransferables(
  mesh: DisplayMesh | null | undefined,
  out: Set<ArrayBuffer>,
  exclude?: ReadonlySet<ArrayBuffer>,
): void {
  if (!mesh) return;
  collectPacketTransferables(mesh, out, exclude);
  if (mesh.cylinderDetail) for (const tier of mesh.cylinderDetail.tiers) collectPacketTransferables(tier, out, exclude);
  if (mesh.bandDetail) for (const tier of mesh.bandDetail.tiers) collectPacketTransferables(tier, out, exclude);
  if (mesh.loftDetail) collectPacketTransferables(mesh.loftDetail, out, exclude);
  if (mesh.arcSweepDetail) collectPacketTransferables(mesh.arcSweepDetail, out, exclude);
  if (mesh.arcSweepExteriorDetail) collectPacketTransferables(mesh.arcSweepExteriorDetail, out, exclude);
}

function clonePacketForTransfer<T extends Omit<CylinderDisplayTier, 'chordErrorMM'>>(
  packet: T,
  out: Set<ArrayBuffer>,
): T {
  const cloned: T = {
    ...packet,
    positions: packet.positions.slice(),
    normals: packet.normals.slice(),
    faceOfVertex: packet.faceOfVertex.slice(),
    indices: packet.indices.slice(),
    edgeLines: packet.edgeLines.slice(),
    edgeOfSegment: packet.edgeOfSegment.slice(),
  };
  collectPacketTransferables(cloned, out);
  return cloned;
}

/**
 * Clone a cached DisplayMesh's TypedArrays once and register the fresh ArrayBuffers for transfer,
 * keeping the sender's cached DisplayMesh intact.
 */
export function cloneDisplayMeshForTransfer(mesh: DisplayMesh, out: Set<ArrayBuffer>): DisplayMesh {
  return {
    ...clonePacketForTransfer(mesh, out),
    ...(mesh.cylinderDetail ? { cylinderDetail: { ...mesh.cylinderDetail, tiers: mesh.cylinderDetail.tiers.map(t => clonePacketForTransfer(t, out)) } } : {}),
    ...(mesh.bandDetail ? { bandDetail: { ...mesh.bandDetail, tiers: mesh.bandDetail.tiers.map(t => clonePacketForTransfer(t, out)) } } : {}),
    ...(mesh.loftDetail ? { loftDetail: clonePacketForTransfer(mesh.loftDetail, out) } : {}),
    ...(mesh.arcSweepDetail ? { arcSweepDetail: clonePacketForTransfer(mesh.arcSweepDetail, out) } : {}),
    ...(mesh.arcSweepExteriorDetail ? { arcSweepExteriorDetail: clonePacketForTransfer(mesh.arcSweepExteriorDetail, out) } : {}),
  };
}

/** Collect transferable ArrayBuffers from a freshly evaluated CamRemoval (never retained by CamHeightfield). */
export function collectCamRemovalTransferables(removal: CamRemoval): Transferable[] {
  const out = new Set<ArrayBuffer>();
  addTransferable(removal.geometry.positions, out);
  addTransferable(removal.geometry.normals, out);
  addTransferable(removal.geometry.indices, out);
  addTransferable(removal.overcut.positions, out);
  addTransferable(removal.overcut.normals, out);
  addTransferable(removal.overcut.indices, out);
  return [...out];
}

/**
 * Collect transferable ArrayBuffers from a ClearanceDisplay.
 * - When `transferPairs` is false (intermediate progressive stages), `display.pairs` buffers remain
 *   owned by the worker's ClearanceMap for later stages; only freshly allocated per-stage overlay
 *   buffers (colors, normals, model, converted Float32 positions) are transferred.
 * - When `transferPairs` is true (final `'ready'` stage), the worker drops the ClearanceMap immediately
 *   after posting, so both overlay and pair band/overlap buffers are transferred zero-copy.
 */
export function collectClearanceTransferables(display: ClearanceDisplay, transferPairs: boolean): Transferable[] {
  const pairBuffers = new Set<ArrayBuffer>();
  for (const pair of display.pairs) {
    if (pair.band) {
      addTransferable(pair.band.a.positions, pairBuffers);
      addTransferable(pair.band.a.indices, pairBuffers);
      addTransferable(pair.band.a.field, pairBuffers);
      addTransferable(pair.band.b.positions, pairBuffers);
      addTransferable(pair.band.b.indices, pairBuffers);
      addTransferable(pair.band.b.field, pairBuffers);
    }
    if (pair.overlap && 'mesh' in pair.overlap) {
      collectDisplayMeshTransferables(pair.overlap.mesh, pairBuffers);
    }
  }
  const out = transferPairs ? pairBuffers : new Set<ArrayBuffer>();
  const exclude = transferPairs ? undefined : pairBuffers;
  for (const overlay of display.overlays) {
    addTransferable(overlay.positions, out, exclude);
    addTransferable(overlay.normals, out, exclude);
    addTransferable(overlay.indices, out, exclude);
    addTransferable(overlay.colors, out, exclude);
    addTransferable(overlay.field, out, exclude);
    addTransferable(overlay.model, out, exclude);
  }
  return [...out];
}

function cloneLoopsForTransfer(loops: readonly LayerLoop[], out: Set<ArrayBuffer>): LayerLoop[] {
  return loops.map(loop => {
    const points = loop.points.slice();
    addTransferable(points, out);
    return { ...loop, points };
  });
}

/** Clone a cached PrintLayer's Float64Array loops once for transfer without detaching the model's layer cache. */
export function clonePrintLayerForTransfer(layer: PrintLayer, out: Set<ArrayBuffer>): PrintLayer {
  return {
    ...layer,
    contours: cloneLoopsForTransfer(layer.contours, out),
    overhang: cloneLoopsForTransfer(layer.overhang, out),
    support: cloneLoopsForTransfer(layer.support, out),
  };
}

/** Clone a PrintSummary's supportColumn footprints once for transfer without detaching the worker's cached model. */
export function clonePrintSummaryForTransfer(summary: PrintSummary, out: Set<ArrayBuffer>): PrintSummary {
  const supportColumns: SupportColumn[] = summary.supportColumns.map(column => {
    const footprint = column.footprint.slice();
    addTransferable(footprint, out);
    return { ...column, footprint };
  });
  return { ...summary, supportColumns };
}

/** Binary wire representation of a FaceTable with transferable TypedArray backing buffers. */
export interface PackedFaceTable {
  names: string[];
  meta: Uint8Array;
  numbers: Float64Array;
}

const KIND_PLANE = 0;
const KIND_CYLINDER = 1;
const KIND_SPHERE = 2;
const KIND_CONE = 3;
const KIND_LINE = 4;
const KIND_CIRCLE = 5;
const FLAG_OUTER = 0x08;
const FLAG_OPT1 = 0x10;
const FLAG_OPT2 = 0x20;

/**
 * Pack a FaceTable into fresh transferable TypedArrays (`meta` + `numbers`), leaving any worker-side
 * cached FaceTable intact while transferring numeric geometry zero-copy across threads.
 */
export function packFaceTable(table: FaceTable): { packed: PackedFaceTable; transfer: Transferable[] } {
  const names = Object.keys(table);
  const count = names.length;
  let totalNumbers = 0;
  for (let i = 0; i < count; i++) {
    const f = table[names[i]];
    switch (f.kind) {
      case 'plane': totalNumbers += 6 + (f.centre ? 3 : 0) + (f.x ? 3 : 0); break;
      case 'cylinder': totalNumbers += 7 + (f.span ? 2 : 0); break;
      case 'sphere': totalNumbers += 4; break;
      case 'cone': totalNumbers += 7 + (f.span ? 2 : 0); break;
      case 'line': totalNumbers += 7; break;
      case 'circle': totalNumbers += 7 + (f.ends ? 6 : 0); break;
    }
  }
  const meta = new Uint8Array(count);
  const numbers = new Float64Array(totalNumbers);
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const f = table[names[i]];
    switch (f.kind) {
      case 'plane': {
        meta[i] = KIND_PLANE | (f.centre ? FLAG_OPT1 : 0) | (f.x ? FLAG_OPT2 : 0);
        numbers[cursor++] = f.point[0]; numbers[cursor++] = f.point[1]; numbers[cursor++] = f.point[2];
        numbers[cursor++] = f.normal[0]; numbers[cursor++] = f.normal[1]; numbers[cursor++] = f.normal[2];
        if (f.centre) { numbers[cursor++] = f.centre[0]; numbers[cursor++] = f.centre[1]; numbers[cursor++] = f.centre[2]; }
        if (f.x) { numbers[cursor++] = f.x[0]; numbers[cursor++] = f.x[1]; numbers[cursor++] = f.x[2]; }
        break;
      }
      case 'cylinder': {
        meta[i] = KIND_CYLINDER | (f.outer ? FLAG_OUTER : 0) | (f.span ? FLAG_OPT1 : 0);
        numbers[cursor++] = f.point[0]; numbers[cursor++] = f.point[1]; numbers[cursor++] = f.point[2];
        numbers[cursor++] = f.axis[0]; numbers[cursor++] = f.axis[1]; numbers[cursor++] = f.axis[2];
        numbers[cursor++] = f.radius;
        if (f.span) { numbers[cursor++] = f.span[0]; numbers[cursor++] = f.span[1]; }
        break;
      }
      case 'sphere': {
        meta[i] = KIND_SPHERE | (f.outer ? FLAG_OUTER : 0);
        numbers[cursor++] = f.point[0]; numbers[cursor++] = f.point[1]; numbers[cursor++] = f.point[2];
        numbers[cursor++] = f.radius;
        break;
      }
      case 'cone': {
        meta[i] = KIND_CONE | (f.outer ? FLAG_OUTER : 0) | (f.span ? FLAG_OPT1 : 0);
        numbers[cursor++] = f.point[0]; numbers[cursor++] = f.point[1]; numbers[cursor++] = f.point[2];
        numbers[cursor++] = f.axis[0]; numbers[cursor++] = f.axis[1]; numbers[cursor++] = f.axis[2];
        numbers[cursor++] = f.half;
        if (f.span) { numbers[cursor++] = f.span[0]; numbers[cursor++] = f.span[1]; }
        break;
      }
      case 'line': {
        meta[i] = KIND_LINE;
        numbers[cursor++] = f.point[0]; numbers[cursor++] = f.point[1]; numbers[cursor++] = f.point[2];
        numbers[cursor++] = f.axis[0]; numbers[cursor++] = f.axis[1]; numbers[cursor++] = f.axis[2];
        numbers[cursor++] = f.length;
        break;
      }
      case 'circle': {
        meta[i] = KIND_CIRCLE | (f.ends ? FLAG_OPT1 : 0);
        numbers[cursor++] = f.point[0]; numbers[cursor++] = f.point[1]; numbers[cursor++] = f.point[2];
        numbers[cursor++] = f.axis[0]; numbers[cursor++] = f.axis[1]; numbers[cursor++] = f.axis[2];
        numbers[cursor++] = f.radius;
        if (f.ends) {
          numbers[cursor++] = f.ends[0][0]; numbers[cursor++] = f.ends[0][1]; numbers[cursor++] = f.ends[0][2];
          numbers[cursor++] = f.ends[1][0]; numbers[cursor++] = f.ends[1][1]; numbers[cursor++] = f.ends[1][2];
        }
        break;
      }
    }
  }
  const transferSet = new Set<ArrayBuffer>();
  addTransferable(meta, transferSet);
  addTransferable(numbers, transferSet);
  return { packed: { names, meta, numbers }, transfer: [...transferSet] };
}

/** Restore a PackedFaceTable back into an exact FaceTable on the receiving thread. */
export function unpackFaceTable(packed: PackedFaceTable): FaceTable {
  const { names, meta, numbers } = packed;
  const table: FaceTable = {};
  let cursor = 0;
  for (let i = 0; i < names.length; i++) {
    const flags = meta[i], kind = flags & 0x07;
    let face: MateFace;
    switch (kind) {
      case KIND_PLANE: {
        const point: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const normal: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const entry: Extract<MateFace, { kind: 'plane' }> = { kind: 'plane', point, normal };
        if (flags & FLAG_OPT1) entry.centre = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        if (flags & FLAG_OPT2) entry.x = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        face = entry;
        break;
      }
      case KIND_CYLINDER: {
        const point: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const axis: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const radius = numbers[cursor++];
        const entry: Extract<MateFace, { kind: 'cylinder' }> = { kind: 'cylinder', point, axis, radius, outer: !!(flags & FLAG_OUTER) };
        if (flags & FLAG_OPT1) entry.span = [numbers[cursor++], numbers[cursor++]];
        face = entry;
        break;
      }
      case KIND_SPHERE: {
        const point: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const radius = numbers[cursor++];
        face = { kind: 'sphere', point, radius, outer: !!(flags & FLAG_OUTER) };
        break;
      }
      case KIND_CONE: {
        const point: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const axis: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const half = numbers[cursor++];
        const entry: Extract<MateFace, { kind: 'cone' }> = { kind: 'cone', point, axis, half, outer: !!(flags & FLAG_OUTER) };
        if (flags & FLAG_OPT1) entry.span = [numbers[cursor++], numbers[cursor++]];
        face = entry;
        break;
      }
      case KIND_LINE: {
        const point: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const axis: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const length = numbers[cursor++];
        face = { kind: 'line', point, axis, length };
        break;
      }
      case KIND_CIRCLE: {
        const point: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const axis: [number, number, number] = [numbers[cursor++], numbers[cursor++], numbers[cursor++]];
        const radius = numbers[cursor++];
        const entry: Extract<MateFace, { kind: 'circle' }> = { kind: 'circle', point, axis, radius };
        if (flags & FLAG_OPT1) {
          entry.ends = [
            [numbers[cursor++], numbers[cursor++], numbers[cursor++]],
            [numbers[cursor++], numbers[cursor++], numbers[cursor++]],
          ];
        }
        face = entry;
        break;
      }
      default:
        throw new Error(`Unsupported packed MateFace kind tag: ${kind}`);
    }
    table[names[i]] = face;
  }
  return table;
}
