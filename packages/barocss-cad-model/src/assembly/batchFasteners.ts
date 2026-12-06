import {
  buildTwoPlateBatchFastenerPreview,
  selectApprovedTwoPlateFasteners,
  type PlateThroughHole,
  type TwoPlateBatchFastenerPreview,
  type TwoPlateFastenerRow,
} from '@barocss/cad';
import { emptyDoc, withNode, type SketchNode, type StudioDoc } from '../engine/doc';

type StudioInstance = NonNullable<StudioDoc['instances']>[number];

export interface BatchFastenerApplySuccess {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly placedCount: number;
  readonly placedInstanceIds: readonly string[];
  readonly bomBySpec: Record<string, number>;
}

export interface BatchFastenerApplyRefusal {
  readonly ok: false;
  readonly code: 'BATCH_FASTENER_STALE_REVISION' | 'BATCH_FASTENER_NO_APPROVED_ROWS';
  readonly reason: string;
  readonly doc: StudioDoc;
}

function extractPlateHoles(inst: StudioInstance, existingFasteners: readonly StudioInstance[]): PlateThroughHole[] {
  const sketch = inst.doc.nodes.find(
    (n): n is Extract<SketchNode, { profile: 'polygon' }> => n.kind === 'sketch' && n.profile === 'polygon' && !!n.outline?.circles?.length,
  );
  if (!sketch?.outline?.circles?.length) return [];
  const extrude = inst.doc.nodes.find(n => n.kind === 'extrude');
  const thickness = extrude && 'height' in extrude && typeof extrude.height === 'number' ? extrude.height : 6;
  const pos = inst.position ?? [0, 0, 0];

  return sketch.outline.circles.map((circle, idx) => {
    const wx = pos[0] + circle.c[0];
    const wy = pos[1] + circle.c[1];
    const zBot = pos[2];
    const zTop = pos[2] + thickness;
    const occupant = existingFasteners.find(f => {
      const fp = f.position ?? [0, 0, 0];
      return Math.hypot(fp[0] - wx, fp[1] - wy) <= 0.25;
    });
    return {
      holeId: `h${idx + 1}`,
      occurrenceId: inst.id,
      diameterMM: Math.round(circle.r * 2 * 1e4) / 1e4,
      entryPointMM: [wx, wy, zTop],
      exitPointMM: [wx, wy, zBot],
      axis: [0, 0, 1],
      ...(occupant ? { occupiedByInstanceId: occupant.id } : {}),
    };
  });
}

function isFastenerInstance(inst: StudioInstance): boolean {
  return inst.id.startsWith('fastener_') || !!inst.part?.id.startsWith('fastener:');
}

/**
 * Deterministic revision fingerprint of the two plates' holes and existing fastener instances.
 * Any edit to a plate hole or fastener changes this key and invalidates stale previews (#1311).
 */
export function computeFastenerScopeRevisionKey(doc: StudioDoc, plateAId: string, plateBId: string): string {
  const instances = doc.instances ?? [];
  const plateA = instances.find(i => i.id === plateAId);
  const plateB = instances.find(i => i.id === plateBId);
  const fasteners = instances.filter(isFastenerInstance);
  const holesA = plateA ? extractPlateHoles(plateA, fasteners) : [];
  const holesB = plateB ? extractPlateHoles(plateB, fasteners) : [];
  return JSON.stringify({
    plateA: plateA?.position ?? null,
    plateB: plateB?.position ?? null,
    holesA: holesA.map(h => [h.holeId, h.diameterMM, h.entryPointMM, h.exitPointMM, h.occupiedByInstanceId ?? null]),
    holesB: holesB.map(h => [h.holeId, h.diameterMM, h.entryPointMM, h.exitPointMM, h.occupiedByInstanceId ?? null]),
  });
}

/**
 * Checks whether a StudioDoc exposes a two-plate batch fastener scope (`plate_top` + `plate_bottom`).
 */
export function hasDocBatchFastenerScope(doc: StudioDoc): boolean {
  const instances = doc.instances ?? [];
  return (
    doc.parameters.batchFastenerScope === 1
    && instances.some(i => i.id === 'plate_top')
    && instances.some(i => i.id === 'plate_bottom')
  );
}

/**
 * Pure non-mutating preview of coaxial fastener candidates across two parallel plates in `doc`.
 */
export function previewDocBatchFasteners(
  doc: StudioDoc,
  plateAId = 'plate_top',
  plateBId = 'plate_bottom',
): TwoPlateBatchFastenerPreview | null {
  const instances = doc.instances ?? [];
  const plateA = instances.find(i => i.id === plateAId);
  const plateB = instances.find(i => i.id === plateBId);
  if (!plateA || !plateB) return null;
  const fasteners = instances.filter(isFastenerInstance);
  const plateAHoles = extractPlateHoles(plateA, fasteners);
  const plateBHoles = extractPlateHoles(plateB, fasteners);
  const rev = computeFastenerScopeRevisionKey(doc, plateAId, plateBId);
  return buildTwoPlateBatchFastenerPreview({
    scopeId: `${plateAId}::${plateBId}`,
    plateAOccurrenceId: plateAId,
    plateBOccurrenceId: plateBId,
    plateAHoles,
    plateBHoles,
    sourceRevisionKey: rev,
  });
}

function buildFastenerStackDoc(row: TwoPlateFastenerRow): StudioDoc {
  // Revolved Bolt+Washer+Nut stack profile (bolt head above z=0, shank down through clamping grip + nut).
  const nominalR = row.recommendedSize === 'M4' ? 2.0 : row.recommendedSize === 'M6' ? 3.0 : row.recommendedSize === 'M8' ? 4.0 : 2.5;
  const headR = nominalR * 1.7;
  const headH = nominalR * 1.3;
  const shankLen = row.recommendedLengthMM ?? 18;
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: [
      [0.01, -shankLen],
      [nominalR, -shankLen],
      [nominalR, 0],
      [headR, 0],
      [headR, headH],
      [0.01, headH],
    ],
  });
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 0,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
  });
  return doc;
}

/** Counts total fastener instances in `doc` grouped by fastener spec (for BOM quantity verification). */
export function countDocFastenerBom(doc: StudioDoc): Record<string, number> {
  const bom: Record<string, number> = {};
  for (const inst of doc.instances ?? []) {
    if (!isFastenerInstance(inst)) continue;
    const spec = inst.part?.id.replace(/^fastener:/, '') ?? inst.name ?? 'Fastener';
    bom[spec] = (bom[spec] ?? 0) + 1;
  }
  return bom;
}

/**
 * Atomically places ONLY the user-approved `ready` fastener rows in a single StudioDoc commit
 * (1 Undo removes all placed fasteners). Refuses atomically if any hole changed since `preview` was computed.
 */
export function applyDocBatchFasteners(
  doc: StudioDoc,
  preview: TwoPlateBatchFastenerPreview,
  approvedRowIds: readonly string[],
): BatchFastenerApplySuccess | BatchFastenerApplyRefusal {
  const currentRev = computeFastenerScopeRevisionKey(doc, preview.plateAOccurrenceId, preview.plateBOccurrenceId);
  if (currentRev !== preview.sourceRevisionKey) {
    return {
      ok: false,
      code: 'BATCH_FASTENER_STALE_REVISION',
      reason: 'Assembly holes or existing fasteners changed after preview; regenerate preview before applying.',
      doc,
    };
  }
  const approved = selectApprovedTwoPlateFasteners(preview, approvedRowIds);
  if (approved.length === 0) {
    return {
      ok: false,
      code: 'BATCH_FASTENER_NO_APPROVED_ROWS',
      reason: 'No ready fastener rows are selected for placement.',
      doc,
    };
  }

  const placedInstanceIds: string[] = [];
  const added: StudioInstance[] = approved.map(row => {
    const id = `fastener_${row.holeAId}_${row.holeBId ?? 'x'}`;
    placedInstanceIds.push(id);
    const spec = row.recommendedSpec ?? 'M5x18';
    return {
      id,
      name: `${spec} @ ${row.holeAId}`,
      position: [
        row.placementOriginMM![0],
        row.placementOriginMM![1],
        row.placementOriginMM![2],
      ] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
      color: '#eab308',
      part: {
        id: `fastener:${spec}`,
        rev: row.rowId,
        source: `${row.plateAOccurrenceId}/${row.holeAId}::${row.plateBOccurrenceId}/${row.holeBId}`,
      },
      doc: buildFastenerStackDoc(row),
    };
  });

  const nextDoc: StudioDoc = {
    ...doc,
    instances: [...(doc.instances ?? []), ...added],
  };

  return {
    ok: true,
    doc: nextDoc,
    placedCount: added.length,
    placedInstanceIds,
    bomBySpec: countDocFastenerBom(nextDoc),
  };
}
