import {
  buildTwoPlateBatchFastenerPreview,
  selectApprovedTwoPlateFasteners,
  type PlateThroughHole,
  type TwoPlateBatchFastenerPreview,
  type TwoPlateFastenerRow,
} from '@barocss/cad';
import { emptyDoc, withNode, type SketchNode, type StudioDoc } from '../engine/doc';
import { eulerOf, rotationMatrix, type Mat3 } from '../engine/placement';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';

type StudioInstance = NonNullable<StudioDoc['instances']>[number];

const FASTENER_OCCUPANCY_RADIAL_TOL_MM = 0.25;
const FASTENER_OCCUPANCY_AXIAL_PAD_MM = 0.25;
const FASTENER_OCCUPANCY_MAX_TILT_COS = Math.cos((15 * Math.PI) / 180);

function applyMat3Vec(m: Mat3, v: readonly number[]): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function unit3(v: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  const l = len(v);
  return l > 1e-12 ? scale(v, 1 / l) : fallback;
}

function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function sketchFrameOf(sketch: Extract<SketchNode, { profile: 'polygon' }>): {
  readonly origin: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly normal: Vec3;
} {
  if (!sketch.plane) {
    return { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] };
  }
  const origin: Vec3 = [sketch.plane.origin[0], sketch.plane.origin[1], sketch.plane.origin[2]];
  const normal = unit3([sketch.plane.normal[0], sketch.plane.normal[1], sketch.plane.normal[2]], [0, 0, 1]);
  const rawX: Vec3 = [sketch.plane.xAxis[0], sketch.plane.xAxis[1], sketch.plane.xAxis[2]];
  const projX = sub(rawX, scale(normal, dot(rawX, normal)));
  const fallbackX: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const xAxis = unit3(len(projX) > 1e-9 ? projX : sub(fallbackX, scale(normal, dot(fallbackX, normal))), [1, 0, 0]);
  const yAxis = unit3(cross(normal, xAxis), [0, 1, 0]);
  return { origin, xAxis, yAxis, normal };
}

function fastenerAxialSpanLocal(inst: StudioInstance): readonly [number, number] {
  const sketch = inst.doc.nodes.find(
    (n): n is Extract<SketchNode, { profile: 'polygon' }> => n.kind === 'sketch' && n.profile === 'polygon' && Array.isArray(n.points) && n.points.length > 0,
  );
  if (sketch?.points?.length) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of sketch.points) {
      const y = pt[1];
      if (typeof y === 'number' && Number.isFinite(y)) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (Number.isFinite(minY) && Number.isFinite(maxY)) {
      return [minY, maxY];
    }
  }
  return [-24, 6];
}

function eulerAligningZToAxis(axis: readonly number[]): [number, number, number] {
  const z = unit3([axis[0], axis[1], axis[2]], [0, 0, 1]);
  if (z[2] > 1 - 1e-12) return [0, 0, 0];
  if (z[2] < -1 + 1e-12) return [180, 0, 0];
  const ref: Vec3 = Math.abs(z[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const x = unit3(cross(ref, z), [1, 0, 0]);
  const y = unit3(cross(z, x), [0, 1, 0]);
  const m: Mat3 = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
  const e = eulerOf(m);
  return [e[0], e[1], e[2]];
}

function plateWorldReferencePoint(inst: StudioInstance): Vec3 {
  const R = rotationMatrix(inst.rotation ?? [0, 0, 0]);
  const pos: Vec3 = [inst.position?.[0] ?? 0, inst.position?.[1] ?? 0, inst.position?.[2] ?? 0];
  const sketch = inst.doc.nodes.find(
    (n): n is Extract<SketchNode, { profile: 'polygon' }> => n.kind === 'sketch' && n.profile === 'polygon' && !!n.outline?.circles?.length,
  );
  const extrude = inst.doc.nodes.find(n => n.kind === 'extrude');
  const thickness = extrude && 'height' in extrude && typeof extrude.height === 'number' ? extrude.height : 6;
  if (!sketch?.outline?.circles?.length) {
    return add(pos, applyMat3Vec(R, [0, 0, thickness * 0.5]));
  }
  const frame = sketchFrameOf(sketch);
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const circle of sketch.outline.circles) {
    const localMid = add(
      add(frame.origin, add(scale(frame.xAxis, circle.c[0]), scale(frame.yAxis, circle.c[1]))),
      scale(frame.normal, thickness * 0.5),
    );
    const w = add(pos, applyMat3Vec(R, localMid));
    sx += w[0];
    sy += w[1];
    sz += w[2];
  }
  const n = sketch.outline.circles.length;
  return [sx / n, sy / n, sz / n];
}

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

function extractPlateHoles(
  inst: StudioInstance,
  existingFasteners: readonly StudioInstance[],
  peerReferenceW?: Vec3,
): PlateThroughHole[] {
  const sketch = inst.doc.nodes.find(
    (n): n is Extract<SketchNode, { profile: 'polygon' }> => n.kind === 'sketch' && n.profile === 'polygon' && !!n.outline?.circles?.length,
  );
  if (!sketch?.outline?.circles?.length) return [];
  const extrude = inst.doc.nodes.find(n => n.kind === 'extrude');
  const thickness = extrude && 'height' in extrude && typeof extrude.height === 'number' ? extrude.height : 6;
  const pos: Vec3 = [inst.position?.[0] ?? 0, inst.position?.[1] ?? 0, inst.position?.[2] ?? 0];
  const R = rotationMatrix(inst.rotation ?? [0, 0, 0]);
  const frame = sketchFrameOf(sketch);
  const absThickness = Math.abs(thickness);

  return sketch.outline.circles.map((circle, idx) => {
    const localBot = add(frame.origin, add(scale(frame.xAxis, circle.c[0]), scale(frame.yAxis, circle.c[1])));
    const localTop = add(localBot, scale(frame.normal, thickness));
    let exitW = add(pos, applyMat3Vec(R, localBot));
    let entryW = add(pos, applyMat3Vec(R, localTop));
    let axisW = unit3(sub(entryW, exitW), applyMat3Vec(R, frame.normal));

    // Orient clamping plate hole outward away from the opposing plate so inverted plates still seat heads outside (#5267).
    if (peerReferenceW) {
      const holeMidW = scale(add(entryW, exitW), 0.5);
      const outwardFromPeer = sub(holeMidW, peerReferenceW);
      if (dot(axisW, outwardFromPeer) < -1e-6) {
        const tmp = entryW;
        entryW = exitW;
        exitW = tmp;
        axisW = scale(axisW, -1);
      }
    }

    const occupant = existingFasteners.find(f => {
      const fp: Vec3 = [f.position?.[0] ?? 0, f.position?.[1] ?? 0, f.position?.[2] ?? 0];
      const fR = rotationMatrix(f.rotation ?? [0, 0, 0]);
      const fAxis = unit3(applyMat3Vec(fR, [0, 0, 1]), [0, 0, 1]);
      if (Math.abs(dot(fAxis, axisW)) < FASTENER_OCCUPANCY_MAX_TILT_COS) return false;
      const dVec = sub(fp, exitW);
      const axialProj = dot(dVec, axisW);
      const radialVec = sub(dVec, scale(axisW, axialProj));
      if (len(radialVec) > FASTENER_OCCUPANCY_RADIAL_TOL_MM) return false;
      const [minLocalZ, maxLocalZ] = fastenerAxialSpanLocal(f);
      const s0 = dot(sub(add(fp, scale(fAxis, minLocalZ)), exitW), axisW);
      const s1 = dot(sub(add(fp, scale(fAxis, maxLocalZ)), exitW), axisW);
      const fMin = Math.min(s0, s1);
      const fMax = Math.max(s0, s1);
      return fMax >= -FASTENER_OCCUPANCY_AXIAL_PAD_MM && fMin <= absThickness + FASTENER_OCCUPANCY_AXIAL_PAD_MM;
    });

    return {
      holeId: `h${idx + 1}`,
      occurrenceId: inst.id,
      diameterMM: Math.round(circle.r * 2 * 1e4) / 1e4,
      entryPointMM: [round6(entryW[0]), round6(entryW[1]), round6(entryW[2])],
      exitPointMM: [round6(exitW[0]), round6(exitW[1]), round6(exitW[2])],
      axis: [round6(axisW[0]), round6(axisW[1]), round6(axisW[2])],
      ...(occupant ? { occupiedByInstanceId: occupant.id } : {}),
    };
  });
}

function isFastenerInstance(inst: StudioInstance): boolean {
  return inst.id.startsWith('fastener_') || !!inst.part?.id.startsWith('fastener:');
}

/**
 * Deterministic revision fingerprint of the two plates' holes and existing fastener instances.
 * Any edit to a plate hole, plate rotation, or fastener pose changes this key and invalidates stale previews (#1311, #5267).
 */
export function computeFastenerScopeRevisionKey(doc: StudioDoc, plateAId: string, plateBId: string): string {
  const instances = doc.instances ?? [];
  const plateA = instances.find(i => i.id === plateAId);
  const plateB = instances.find(i => i.id === plateBId);
  const fasteners = instances.filter(isFastenerInstance);
  const peerB = plateB ? plateWorldReferencePoint(plateB) : undefined;
  const peerA = plateA ? plateWorldReferencePoint(plateA) : undefined;
  const holesA = plateA ? extractPlateHoles(plateA, fasteners, peerB) : [];
  const holesB = plateB ? extractPlateHoles(plateB, fasteners, peerA) : [];
  return JSON.stringify({
    plateA: plateA ? { position: plateA.position ?? null, rotation: plateA.rotation ?? null } : null,
    plateB: plateB ? { position: plateB.position ?? null, rotation: plateB.rotation ?? null } : null,
    fasteners: fasteners.map(f => [f.id, f.position ?? null, f.rotation ?? null]),
    holesA: holesA.map(h => [h.holeId, h.diameterMM, h.entryPointMM, h.exitPointMM, h.axis, h.occupiedByInstanceId ?? null]),
    holesB: holesB.map(h => [h.holeId, h.diameterMM, h.entryPointMM, h.exitPointMM, h.axis, h.occupiedByInstanceId ?? null]),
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
  const plateAHoles = extractPlateHoles(plateA, fasteners, plateWorldReferencePoint(plateB));
  const plateBHoles = extractPlateHoles(plateB, fasteners, plateWorldReferencePoint(plateA));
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
      rotation: eulerAligningZToAxis(row.placementAxis ?? [0, 0, 1]),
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
