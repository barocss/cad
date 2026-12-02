// Viewport Drag-on-Surface controller for Place on Face (#1185):
// - Real-time float64 raycast over any planar, oblique, cylindrical, spherical, or curved B-rep face
// - Surface contact point & outward normal indicator data for the viewport overlay
// - Instant 60fps delta pose matrix for assembly instance drag-on-surface preview
import {
  hasPlaceOnFaceTarget,
  PLACE_ON_FACE,
  placeOnFaceSourceFrame,
} from '@barocss/cad-model/app/placeOnFaceCommand';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import {
  clampPlaceOnFacePoint,
  computePlaceOnFaceFrame,
  matVec3,
  placeOnFaceRotation,
  safeUnit,
  sampleMeshSurfaceHit,
  type SurfaceCandidate,
  type SurfaceRayHit,
} from '@barocss/cad-model/engine/placeOnFace';
import { placementOf } from '@barocss/cad-model/engine/placement';
import type { Mat3 } from '@barocss/cad-model/util/rotation';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import type { Active } from '../app/commandState';
import { poseMatrix } from './instancePose';

export interface PlaceOnFaceIndicator {
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly tracking: boolean;
  readonly faceName?: string;
}

export interface PlaceOnFaceViewportInput {
  readonly active: boolean;
  readonly tracking: boolean;
  readonly sourceBodies: readonly BodyResult[];
  readonly hiddenBodyKeys: ReadonlySet<string>;
  readonly skipBodyKeys: ReadonlySet<string>;
  readonly skipInstanceIds: ReadonlySet<string>;
  readonly isolatedBodies?: ReadonlySet<number>;
  readonly isolatedInstances?: readonly string[];
  readonly onHover: (hit: SurfaceRayHit | null) => void;
  readonly onClick: (hit: SurfaceRayHit | null) => void;
  readonly onSpinWheel: (deltaDeg: number) => void;
}

/**
 * Raycast against original scene bodies and visible assembly instances, excluding the body
 * or instance currently being placed so live previews never self-intersect.
 */
import type { InstanceRenderLooks } from './instanceLook';

export function raycastPlaceOnFaceViewport(input: {
  rayOrigin: Vec3;
  rayDir: Vec3;
  sourceBodies: readonly BodyResult[];
  hiddenBodyKeys: ReadonlySet<string>;
  skipBodyKeys: ReadonlySet<string>;
  skipInstanceIds: ReadonlySet<string>;
  isolatedBodies?: ReadonlySet<number>;
  isolatedInstances?: readonly string[];
  instances?: readonly { id: string; bodies: readonly BodyResult[]; looks?: InstanceRenderLooks }[];
}): SurfaceRayHit | null {
  const candidates: SurfaceCandidate[] = [];
  const hasIso = !!(input.isolatedInstances?.length || input.isolatedBodies?.size);
  input.sourceBodies.forEach((body, bodyIndex) => {
    if (input.hiddenBodyKeys.has(body.key) || input.skipBodyKeys.has(body.key)) return;
    if (hasIso && !input.isolatedBodies?.has(bodyIndex)) return;
    candidates.push({ bodyIndex, bodyKey: body.key, mesh: body.mesh });
  });
  for (const inst of input.instances ?? []) {
    if (input.skipInstanceIds.has(inst.id)) continue;
    if (hasIso && !input.isolatedInstances?.includes(inst.id)) continue;
    inst.bodies.forEach((body, bodyIndex) => {
      const look = inst.looks?.get(body.key);
      if (look?.hidden || look?.ghost) return;
      candidates.push({ bodyIndex, bodyKey: `${inst.id}:${body.key}`, mesh: body.mesh, instanceId: inst.id });
    });
  }
  return sampleMeshSurfaceHit(candidates, input.rayOrigin, input.rayDir, {
    skipBodyKeys: input.skipBodyKeys,
    skipInstanceIds: input.skipInstanceIds,
  });
}

function resolveIndicatorTargetMesh(active: Active): { mesh: BodyResult['mesh']; faceIndex: number } | null {
  const values = active.values;
  const faceIndex = Number(values.targetFace);
  if (!Number.isInteger(faceIndex) || faceIndex < 0) return null;
  const instanceId = typeof values.targetInstance === 'string' && values.targetInstance ? values.targetInstance : '';
  if (instanceId) {
    const inst = active.ctx.placedInstances?.find(item => item.id === instanceId);
    const bodyIndex = Number(values.targetBody);
    const body = inst && Number.isInteger(bodyIndex) ? inst.bodies[bodyIndex] : undefined;
    return body ? { mesh: body.mesh, faceIndex } : null;
  }
  const key = typeof values.targetBodyKey === 'string' ? values.targetBodyKey : '';
  const byKey = key ? active.ctx.bodies.find(body => body.key === key) : undefined;
  if (byKey) return { mesh: byKey.mesh, faceIndex };
  const bodyIndex = Number(values.targetBody);
  const body = Number.isInteger(bodyIndex) ? active.ctx.bodies[bodyIndex] : undefined;
  return body ? { mesh: body.mesh, faceIndex } : null;
}

/** Build the surface contact crosshair + outward normal indicator for the viewport overlay. */
export function placeOnFaceIndicatorOf(active: Active | null): PlaceOnFaceIndicator | null {
  if (!active || active.cmd.id !== PLACE_ON_FACE || active.preview === 'error' || !hasPlaceOnFaceTarget(active.values)) {
    return null;
  }
  const source = placeOnFaceSourceFrame(active.ctx);
  if (!source) return null;
  const values = active.values;
  let targetPoint: Vec3 = [Number(values.tx), Number(values.ty), Number(values.tz)];
  let targetNormal = safeUnit([Number(values.tnx), Number(values.tny), Number(values.tnz)]);
  if (!targetNormal) return null;
  const targetTangent = values.ttx !== undefined && values.tty !== undefined && values.ttz !== undefined
    ? safeUnit([Number(values.ttx), Number(values.tty), Number(values.ttz)]) ?? undefined
    : undefined;
  const gap = Number(values.gap ?? 0);
  const spinDeg = Number(values.spinDeg ?? 0);
  const flip = values.flip === 'yes';
  const safeGap = Number.isFinite(gap) ? gap : 0;
  const safeSpin = Number.isFinite(spinDeg) ? spinDeg : 0;

  if (values.clampToFace === 'yes') {
    const targetMesh = resolveIndicatorTargetMesh(active);
    if (!targetMesh) return null;
    try {
      const rot = placeOnFaceRotation(
        source.sourceNormal,
        targetNormal,
        safeSpin,
        flip,
        source.sourceTangent,
        targetTangent,
      );
      const clamped = clampPlaceOnFacePoint({
        mesh: targetMesh.mesh,
        faceIndex: targetMesh.faceIndex,
        hitPoint: targetPoint,
        hitNormal: targetNormal,
        targetTangent: rot.targetTangent,
        targetBitangent: rot.targetBitangent,
        halfU: source.halfU,
        halfV: source.halfV,
      });
      targetPoint = clamped.point;
      targetNormal = clamped.normal;
    } catch {
      return null;
    }
  }

  const frame = computePlaceOnFaceFrame({
    sourceOrigin: source.sourceOrigin,
    sourceNormal: source.sourceNormal,
    sourceTangent: source.sourceTangent,
    targetPoint,
    targetNormal,
    targetTangent,
    gap: safeGap,
    spinDeg: safeSpin,
    flip,
  });
  return {
    point: targetPoint,
    normal: frame.effectiveNormal,
    tangent: frame.targetTangent,
    tracking: !!active.placing,
    faceName: typeof values.targetName === 'string' && values.targetName ? values.targetName : undefined,
  };
}

/** Multiply row-major 3x3 A by transpose(B). */
function mulABt(a: readonly number[], b: readonly number[]): Mat3 {
  const out = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i * 3 + j] = a[i * 3] * b[j * 3] + a[i * 3 + 1] * b[j * 3 + 1] + a[i * 3 + 2] * b[j * 3 + 2];
    }
  }
  return out;
}

/**
 * Compute an instant GPU delta transform matrix for an assembly instance currently being
 * dragged in Place on Face mode so preview stays smooth at 60fps without mesh rebuilds.
 */
export function placeOnFaceInstanceTransform(active: Active | null): Map<string, Float64Array> | null {
  if (!active || active.cmd.id !== PLACE_ON_FACE || !active.ctx.selectedInstance || !hasPlaceOnFaceTarget(active.values)) {
    return null;
  }
  const instanceId = active.ctx.selectedInstance.id;
  const oldInst = active.ctx.doc.instances?.find(item => item.id === instanceId);
  if (!oldInst || !active.cmd.build) return null;
  let candidate;
  try {
    candidate = active.cmd.build(active.ctx, active.values);
  } catch {
    return null;
  }
  const newInst = candidate.instances?.find(item => item.id === instanceId);
  if (!newInst) return null;
  const oldP = placementOf(oldInst);
  const newP = placementOf(newInst);
  // p_new = R_new * R_old^T * p_old + (t_new - R_new * R_old^T * t_old)
  const dR = mulABt(newP.m, oldP.m);
  const rotOldT = matVec3(dR, oldP.t);
  const dT: Vec3 = [newP.t[0] - rotOldT[0], newP.t[1] - rotOldT[1], newP.t[2] - rotOldT[2]];
  const M = poseMatrix({ R: new Float64Array(dR), t: new Float64Array(dT) }, undefined);
  return new Map([[instanceId, M]]);
}
