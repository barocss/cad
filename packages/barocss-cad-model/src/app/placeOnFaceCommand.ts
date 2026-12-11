// Place on Face / Drag-on-Surface command: attaches a selected body (by its bottom or
// picked reference face) or assembly instance onto any hovered target surface (vertical wall,
// oblique slope, cylinder, sphere, or curved face) aligned to its hit point and outward normal.
import { CadPartLimits } from '@barocss/cad';
import { withNode } from '../doc/graph';
import type { PlaceOnFaceNode, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import {
  applyPlaceOnFaceToInstance,
  canonicalTangent,
  clampPlaceOnFacePoint,
  computePlaceOnFaceFrame,
  placeOnFaceRotation,
  safeUnit,
  sourceFootprintExtents,
  type SurfaceRayHit,
} from '../engine/placeOnFace';
import { placementOf } from '../engine/placement';
import { refusal } from '../engine/refusal';
import { dot, scale, sub, type Vec3 } from '../engine/vec3';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';

export const PLACE_ON_FACE = 'place-on-face';

const ok = { ok: true as const };
const no = (reason: string) => ({ ok: false as const, reason });

export interface PlaceOnFaceSource {
  readonly kind: 'body' | 'face' | 'instance';
  readonly label: string;
  readonly body?: BodyResult;
  readonly bodyIndex?: number;
  readonly bodyKey?: string;
  readonly instanceId?: string;
  readonly sourceOrigin: Vec3;
  readonly sourceNormal: Vec3;
  readonly sourceTangent: Vec3;
  readonly halfU: number;
  readonly halfV: number;
}

export function normalizeSpinDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const mod = ((deg % 360) + 360) % 360;
  return Math.abs(mod - 360) < 1e-9 || Math.abs(mod) < 1e-9 ? 0 : Math.round(mod * 1e6) / 1e6;
}

export function placeOnFaceSpinStep(values: Values, deltaDeg: number): Values {
  return { ...values, spinDeg: normalizeSpinDeg(Number(values.spinDeg ?? 0) + deltaDeg) };
}

export function hasPlaceOnFaceTarget(values: Values): boolean {
  const keys = ['tx', 'ty', 'tz', 'tnx', 'tny', 'tnz'] as const;
  if (!keys.every(key => values[key] !== undefined && Number.isFinite(Number(values[key])))) return false;
  return safeUnit([Number(values.tnx), Number(values.tny), Number(values.tnz)]) !== null;
}

export function awaitingPlaceOnFaceTarget(values: Values): boolean {
  return !hasPlaceOnFaceTarget(values);
}

export function placeOnFaceValuesFromHit(values: Values, hit: SurfaceRayHit): Values {
  return {
    ...values,
    tx: hit.point[0],
    ty: hit.point[1],
    tz: hit.point[2],
    tnx: hit.normal[0],
    tny: hit.normal[1],
    tnz: hit.normal[2],
    ttx: hit.tangent[0],
    tty: hit.tangent[1],
    ttz: hit.tangent[2],
    targetBody: hit.bodyIndex,
    targetBodyKey: hit.bodyKey,
    targetFace: hit.faceIndex,
    targetInstance: hit.instanceId ?? '',
    targetName: hit.faceName,
  };
}

/** Recover an instance's unplaced local bounds from its currently placed display meshes. */
function instanceLocalBounds(
  inst: NonNullable<StudioDoc['instances']>[number],
  bodies: readonly BodyResult[],
): { min: Vec3; max: Vec3 } | null {
  const { m, t } = placementOf(inst);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let count = 0;
  for (const body of bodies) {
    const P = body.mesh.positions;
    for (let i = 0; i < P.length; i += 3) {
      const dx = P[i] - t[0], dy = P[i + 1] - t[1], dz = P[i + 2] - t[2];
      // m is orthogonal: inverse is m^T.
      const lx = m[0] * dx + m[3] * dy + m[6] * dz;
      const ly = m[1] * dx + m[4] * dy + m[7] * dz;
      const lz = m[2] * dx + m[5] * dy + m[8] * dz;
      if (lx < min[0]) min[0] = lx;
      if (ly < min[1]) min[1] = ly;
      if (lz < min[2]) min[2] = lz;
      if (lx > max[0]) max[0] = lx;
      if (ly > max[1]) max[1] = ly;
      if (lz > max[2]) max[2] = lz;
      count++;
    }
  }
  return count > 0 ? { min, max } : null;
}

/** Resolve the selected source body, reference face, or assembly instance to be placed. */
export function placeOnFaceSourceFrame(ctx: Ctx): PlaceOnFaceSource | null {
  if (ctx.selectedInstance) {
    const { id, name, bodies } = ctx.selectedInstance;
    const inst = ctx.doc.instances?.find(item => item.id === id);
    if (!inst || !bodies.length) return null;
    const bounds = instanceLocalBounds(inst, bodies);
    if (!bounds) return null;
    const sourceOrigin: Vec3 = [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      bounds.min[2],
    ];
    const sourceNormal: Vec3 = [0, 0, -1];
    const sourceTangent: Vec3 = [1, 0, 0];
    return {
      kind: 'instance',
      label: `Instance ${name} (bottom face)`,
      instanceId: id,
      sourceOrigin,
      sourceNormal,
      sourceTangent,
      halfU: (bounds.max[0] - bounds.min[0]) / 2,
      halfV: (bounds.max[1] - bounds.min[1]) / 2,
    };
  }

  const { faces, edges, bodies } = ctx.selection;
  if (edges.length) return null;

  if (faces.length === 1 && !bodies.length) {
    const pick = faces[0];
    const body = ctx.bodies[pick.body];
    const face = body?.mesh.faces[pick.face];
    if (!body?.ref || !face) return null;
    const normal = safeUnit(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
    if (!normal) return null;
    const origin: Vec3 = face.exact?.kind === 'plane'
      ? sub(face.centroid, scale(normal, dot(sub(face.centroid, face.exact.o), normal)))
      : [face.centroid[0], face.centroid[1], face.centroid[2]];
    const tangent = canonicalTangent([-normal[0], -normal[1], -normal[2]]);
    const footprint = sourceFootprintExtents(body.mesh, origin, normal, tangent);
    return {
      kind: 'face',
      label: `Face ${face.name.split('+')[0]}`,
      body,
      bodyIndex: pick.body,
      bodyKey: body.key,
      sourceOrigin: origin,
      sourceNormal: normal,
      sourceTangent: tangent,
      halfU: footprint.halfU,
      halfV: footprint.halfV,
    };
  }

  if (bodies.length === 1 && !faces.length) {
    const bodyIndex = bodies[0];
    const body = ctx.bodies[bodyIndex];
    if (!body?.ref) return null;
    const { min, max } = body.mesh.bounds;
    const sourceOrigin: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
    const sourceNormal: Vec3 = [0, 0, -1];
    const sourceTangent: Vec3 = [1, 0, 0];
    const footprint = sourceFootprintExtents(body.mesh, sourceOrigin, sourceNormal, sourceTangent);
    return {
      kind: 'body',
      label: 'Body (bottom face)',
      body,
      bodyIndex,
      bodyKey: body.key,
      sourceOrigin,
      sourceNormal,
      sourceTangent,
      halfU: footprint.halfU,
      halfV: footprint.halfV,
    };
  }

  return null;
}

function resolveTargetMesh(ctx: Ctx, values: Values): { mesh: BodyResult['mesh']; faceIndex: number } | null {
  const faceIndex = Number(values.targetFace);
  if (!Number.isInteger(faceIndex) || faceIndex < 0) return null;
  const instanceId = typeof values.targetInstance === 'string' && values.targetInstance ? values.targetInstance : '';
  if (instanceId) {
    const inst = ctx.placedInstances?.find(item => item.id === instanceId);
    const bodyIndex = Number(values.targetBody);
    const body = inst && Number.isInteger(bodyIndex) ? inst.bodies[bodyIndex] : undefined;
    return body ? { mesh: body.mesh, faceIndex } : null;
  }
  const key = typeof values.targetBodyKey === 'string' ? values.targetBodyKey : '';
  const byKey = key ? ctx.bodies.find(body => body.key === key) : undefined;
  if (byKey) return { mesh: byKey.mesh, faceIndex };
  const bodyIndex = Number(values.targetBody);
  const body = Number.isInteger(bodyIndex) ? ctx.bodies[bodyIndex] : undefined;
  return body ? { mesh: body.mesh, faceIndex } : null;
}

const PLACE_ON_FACE_FIELDS: readonly Field[] = [
  { key: 'gap', label: 'Gap / Embed', kind: 'mm', min: -CadPartLimits.length, max: CadPartLimits.length, step: 1 },
  { key: 'spinDeg', label: 'Spin', kind: 'deg', min: 0, max: 360, step: 15 },
  {
    key: 'flip',
    label: 'Normal',
    kind: 'choice',
    options: [
      { value: 'no', label: 'Outward' },
      { value: 'yes', label: 'Flipped' },
    ],
  },
  {
    key: 'clampToFace',
    label: 'Clamp to face',
    kind: 'choice',
    options: [
      { value: 'no', label: 'Off' },
      { value: 'yes', label: 'Inside face' },
    ],
  },
];
const PLACE_ON_FACE_DEFAULTS: Values = { gap: 0, spinDeg: 0, flip: 'no', clampToFace: 'no' };

export const placeOnFaceCommand: Command = {
  id: PLACE_ON_FACE,
  label: 'Place on face',
  icon: 'cad-place-on-face',
  group: 'modify',
  shortcut: 'Shift P',
  keywords: 'place on face drag surface attach wall slope cylinder curved normal flush embed spin flip clamp',
  hint: 'Drag a body or assembly instance onto any wall, slope, or curved face aligned to its outward normal',
  available: ctx => placeOnFaceSourceFrame(ctx)
    ? ok
    : no('Select one body, one reference face on a body, or one assembly instance to place on a face.'),
  fields: () => PLACE_ON_FACE_FIELDS,
  defaults: () => PLACE_ON_FACE_DEFAULTS,
  steps: (ctx, values) => {
    const source = placeOnFaceSourceFrame(ctx);
    const hasTarget = hasPlaceOnFaceTarget(values);
    const targetName = typeof values.targetName === 'string' && values.targetName ? values.targetName : 'Target surface';
    return [
      { label: 'Source', text: source ? source.label : 'Select a body, face, or instance', done: !!source },
      { label: 'Target', text: hasTarget ? targetName : 'Hover any wall, slope, or curved face and click', done: hasTarget },
    ];
  },
  onPick: (ctx, values, hit) => {
    const source = placeOnFaceSourceFrame(ctx);
    if (!source || !hit.face) return null;
    if (source.bodyIndex !== undefined && hit.face.body === source.bodyIndex) {
      return { error: 'Pick a face on another body to attach onto.' };
    }
    const body = ctx.bodies[hit.face.body];
    const face = body?.mesh.faces[hit.face.face];
    if (!body || !face) return null;
    const normal = safeUnit(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
    if (!normal) return { error: 'Could not read an outward surface normal from that face.' };
    const point: Vec3 = face.exact?.kind === 'plane'
      ? sub(face.centroid, scale(normal, dot(sub(face.centroid, face.exact.o), normal)))
      : [face.centroid[0], face.centroid[1], face.centroid[2]];
    const tangent = face.exact?.kind === 'cylinder'
      ? canonicalTangent(normal, face.exact.a)
      : canonicalTangent(normal);
    return placeOnFaceValuesFromHit(values, {
      t: 0,
      point,
      normal,
      tangent,
      bodyIndex: hit.face.body,
      bodyKey: body.key,
      faceIndex: hit.face.face,
      faceKind: face.kind,
      faceName: face.name.split('+')[0],
    });
  },
  build: (ctx, values): StudioDoc => {
    const source = placeOnFaceSourceFrame(ctx);
    if (!source) throw refusal('BAD_REFERENCE', 'Select one body, reference face, or assembly instance.');
    if (!hasPlaceOnFaceTarget(values)) {
      throw refusal('BAD_REFERENCE', 'Hover and click a target wall, slope, or curved face first.');
    }

    const gap = Number(values.gap ?? 0);
    if (!Number.isFinite(gap) || Math.abs(gap) > CadPartLimits.length) {
      throw refusal('VALUE', `Place on face: enter a Gap from -${CadPartLimits.length} to ${CadPartLimits.length} mm.`);
    }
    const spinDeg = Number(values.spinDeg ?? 0);
    if (!Number.isFinite(spinDeg) || Math.abs(spinDeg) > 3600) {
      throw refusal('VALUE', 'Place on face: enter a finite Spin angle in degrees.');
    }
    const flip = values.flip === 'yes';
    const clampToFace = values.clampToFace === 'yes';

    let targetPoint: Vec3 = [Number(values.tx), Number(values.ty), Number(values.tz)];
    let targetNormal = safeUnit([Number(values.tnx), Number(values.tny), Number(values.tnz)]);
    if (!targetNormal) throw refusal('BAD_REFERENCE', 'Target face normal is degenerate.');

    const rawTangent = values.ttx !== undefined && values.tty !== undefined && values.ttz !== undefined
      ? safeUnit([Number(values.ttx), Number(values.tty), Number(values.ttz)]) ?? undefined
      : undefined;

    if (clampToFace) {
      const targetMesh = resolveTargetMesh(ctx, values);
      if (!targetMesh) {
        throw refusal('BAD_REFERENCE', 'Place on face: target face geometry is unavailable for Inside face clamping.');
      }
      const previewRot = placeOnFaceRotation(
        source.sourceNormal,
        targetNormal,
        spinDeg,
        flip,
        source.sourceTangent,
        rawTangent,
      );
      const clamped = clampPlaceOnFacePoint({
        mesh: targetMesh.mesh,
        faceIndex: targetMesh.faceIndex,
        hitPoint: targetPoint,
        hitNormal: targetNormal,
        targetTangent: previewRot.targetTangent,
        targetBitangent: previewRot.targetBitangent,
        halfU: source.halfU,
        halfV: source.halfV,
      });
      targetPoint = clamped.point;
      targetNormal = clamped.normal;
    }

    // Validate coordinate reach early before creating the node or instance placement.
    const frame = computePlaceOnFaceFrame({
      sourceOrigin: source.sourceOrigin,
      sourceNormal: source.sourceNormal,
      sourceTangent: source.sourceTangent,
      targetPoint,
      targetNormal,
      targetTangent: rawTangent,
      gap,
      spinDeg,
      flip,
    });
    if (!frame.anchorPoint.every(v => Number.isFinite(v) && Math.abs(v) <= CadPartLimits.length)) {
      throw refusal('VALUE', 'Place on face: the resulting placement is outside the native coordinate range.');
    }

    if (source.kind === 'instance' && source.instanceId) {
      const instances = ctx.doc.instances ?? [];
      if (!instances.some(item => item.id === source.instanceId)) {
        throw refusal('BAD_REFERENCE', 'Place on face: the selected assembly instance is no longer in the document.');
      }
      return {
        ...ctx.doc,
        instances: instances.map(inst => inst.id === source.instanceId
          ? applyPlaceOnFaceToInstance(inst, {
            localOrigin: source.sourceOrigin,
            localNormal: source.sourceNormal,
            localTangent: source.sourceTangent,
            targetPoint,
            targetNormal,
            targetTangent: rawTangent,
            gap,
            spinDeg,
            flip,
          })
          : inst),
      };
    }

    if (!source.body) throw refusal('BAD_REFERENCE', 'Select one body or reference face.');
    const targetFaceName = typeof values.targetName === 'string' && values.targetName ? values.targetName : undefined;
    const node: PlaceOnFaceNode = {
      kind: 'place-on-face',
      version: 1,
      parent: refOf(source.body),
      sourceOrigin: source.sourceOrigin,
      sourceNormal: source.sourceNormal,
      sourceTangent: source.sourceTangent,
      targetPoint,
      targetNormal,
      ...(rawTangent ? { targetTangent: rawTangent } : {}),
      gap,
      spinDeg,
      ...(flip ? { flip: true } : {}),
      ...(clampToFace ? { clampToFace: true } : {}),
      ...(targetFaceName ? { targetFaceName } : {}),
    };
    return withNode(ctx.doc, node);
  },
};
