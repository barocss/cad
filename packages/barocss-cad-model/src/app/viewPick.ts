/**
 * Exact 3D Ray Picking (`view_pick`) with `TopoKey v2` Resolution (`barocss/cad#3605`).
 *
 * Casts either an explicit world-space ray (`{ origin, direction }`) or a normalized `(u, v)` ray
 * from an orthographic preset view (`front | back | top | bottom | right | left | iso | iso-opposite`)
 * or custom perspective camera against evaluated B-Rep solids, returning the closest hit's body,
 * persistent face name, `TopoKey v2` identifier & semantic signature, exact surface normal, and depth.
 */
import type { SemanticEntityInvariantSignature } from '@barocss/cad';
import type { BodyRef, StudioDoc } from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { buildTopoKeyV2Signatures } from '../engine/rematch';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';

export type ViewPickPreset =
  | 'front'
  | 'back'
  | 'top'
  | 'bottom'
  | 'right'
  | 'left'
  | 'iso'
  | 'iso-opposite';

export interface ViewPickCustomCamera {
  readonly origin: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly up?: readonly [number, number, number];
  /** Vertical field of view in degrees (default `45`). */
  readonly fovDeg?: number;
  /** Aspect ratio width/height (default `1`). */
  readonly aspect?: number;
}

export interface ViewPickInput {
  /** World-space ray origin `[x, y, z]` in mm (mutually exclusive with `view` / `camera`). */
  readonly origin?: readonly [number, number, number];
  /** World-space ray direction `[dx, dy, dz]` (mutually exclusive with `view` / `camera`). */
  readonly direction?: readonly [number, number, number];
  /** Orthographic preset camera view (`front`, `top`, `right`, `iso`, etc.). */
  readonly view?: ViewPickPreset;
  /** Custom perspective camera definition. */
  readonly camera?: ViewPickCustomCamera;
  /** Normalized horizontal viewport coordinate in `[0, 1]` (left → right, default `0.5`). */
  readonly u?: number;
  /** Normalized vertical viewport coordinate in `[0, 1]` (top → bottom, default `0.5`). */
  readonly v?: number;
  /** Optional body index filter (`0`-based). */
  readonly bodyIndex?: number;
}

export interface ViewPickRay {
  readonly origin: readonly [number, number, number];
  readonly direction: readonly [number, number, number];
}

export type ViewPickResult =
  | {
      readonly ok: true;
      readonly hit: true;
      readonly bodyIndex: number;
      readonly bodyKey: string;
      readonly bodyRef: BodyRef | null;
      readonly faceIndex: number;
      readonly faceName: string;
      readonly nativeFaceName: string;
      readonly topoKey: string;
      readonly topoKeySignature: SemanticEntityInvariantSignature | null;
      readonly pointMm: readonly [number, number, number];
      readonly normal: readonly [number, number, number];
      readonly depthMm: number;
      readonly surfaceType: string;
      readonly faceAreaMm2: number;
      readonly faceRadiusMm: number | null;
      readonly ray: ViewPickRay;
    }
  | {
      readonly ok: true;
      readonly hit: false;
      readonly bodyIndex: null;
      readonly bodyKey: null;
      readonly bodyRef: null;
      readonly faceIndex: null;
      readonly faceName: null;
      readonly nativeFaceName: null;
      readonly topoKey: null;
      readonly topoKeySignature: null;
      readonly pointMm: null;
      readonly normal: null;
      readonly depthMm: null;
      readonly surfaceType: null;
      readonly faceAreaMm2: null;
      readonly faceRadiusMm: null;
      readonly ray: ViewPickRay;
    }
  | {
      readonly ok: false;
      readonly hit: false;
      readonly refusal: { readonly code: string; readonly message: string };
    };

const EPS = 1e-9;

const ALLOWED_VIEW_PRESETS: ReadonlySet<string> = new Set<ViewPickPreset>([
  'front',
  'back',
  'top',
  'bottom',
  'right',
  'left',
  'iso',
  'iso-opposite',
]);

function round6(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function roundVec3(v: Vec3): readonly [number, number, number] {
  return [round6(v[0]), round6(v[1]), round6(v[2])];
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' && Number.isFinite(v[0]) &&
    typeof v[1] === 'number' && Number.isFinite(v[1]) &&
    typeof v[2] === 'number' && Number.isFinite(v[2])
  );
}

function combinedBounds(bodies: readonly BodyResult[]): { min: Vec3; max: Vec3 } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) {
    for (let k = 0; k < 3; k++) {
      if (b.mesh.bounds.min[k] < min[k]) min[k] = b.mesh.bounds.min[k];
      if (b.mesh.bounds.max[k] > max[k]) max[k] = b.mesh.bounds.max[k];
    }
  }
  if (!Number.isFinite(min[0])) {
    return { min: [0, 0, 0], max: [1, 1, 1] };
  }
  return { min, max };
}

/** Preset orthographic view basis: `viewDir` points FROM camera TOWARD scene. */
function presetCameraBasis(view: ViewPickPreset): { viewDir: Vec3; right: Vec3; up: Vec3 } {
  let rawDir: Vec3;
  let worldUp: Vec3 = [0, 0, 1];
  switch (view) {
    case 'front':
      rawDir = [0, 1, 0];
      break;
    case 'back':
      rawDir = [0, -1, 0];
      break;
    case 'right':
      rawDir = [-1, 0, 0];
      break;
    case 'left':
      rawDir = [1, 0, 0];
      break;
    case 'top':
      rawDir = [0, 0, -1];
      worldUp = [0, 1, 0];
      break;
    case 'bottom':
      rawDir = [0, 0, 1];
      worldUp = [0, -1, 0];
      break;
    case 'iso':
      rawDir = [-1, -1, -1];
      break;
    case 'iso-opposite':
      rawDir = [1, 1, -1];
      break;
  }
  const viewDir = unit(rawDir);
  const right = unit(cross(viewDir, worldUp));
  const up = unit(cross(right, viewDir));
  return { viewDir, right, up };
}

function resolveRay(
  bodies: readonly BodyResult[],
  input: ViewPickInput,
): { ok: true; origin: Vec3; direction: Vec3 } | { ok: false; code: string; message: string } {
  const hasExplicitRay = input.origin !== undefined || input.direction !== undefined;
  if (hasExplicitRay) {
    if (!isFiniteVec3(input.origin) || !isFiniteVec3(input.direction)) {
      return { ok: false, code: 'VALUE', message: 'view_pick explicit ray requires finite [x, y, z] origin and direction.' };
    }
    const dirLen = len(input.direction);
    if (dirLen <= 1e-12) {
      return { ok: false, code: 'VALUE', message: 'view_pick ray direction must be non-zero.' };
    }
    return {
      ok: true,
      origin: [input.origin[0], input.origin[1], input.origin[2]],
      direction: scale(input.direction, 1 / dirLen),
    };
  }

  const u = input.u ?? 0.5;
  const v = input.v ?? 0.5;
  if (typeof u !== 'number' || !Number.isFinite(u) || u < 0 || u > 1) {
    return { ok: false, code: 'VALUE', message: 'view_pick u must be a finite number in [0, 1].' };
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
    return { ok: false, code: 'VALUE', message: 'view_pick v must be a finite number in [0, 1].' };
  }

  if (input.camera) {
    const cam = input.camera;
    if (!isFiniteVec3(cam.origin) || !isFiniteVec3(cam.target)) {
      return { ok: false, code: 'VALUE', message: 'view_pick camera requires finite [x, y, z] origin and target.' };
    }
    const forwardRaw = sub(cam.target, cam.origin);
    if (len(forwardRaw) <= 1e-12) {
      return { ok: false, code: 'VALUE', message: 'view_pick camera origin and target must be distinct.' };
    }
    const forward = unit(forwardRaw);
    let unitUp: Vec3;
    if (cam.up !== undefined) {
      if (!isFiniteVec3(cam.up) || len(cam.up) <= 1e-12) {
        return {
          ok: false,
          code: 'VALUE',
          message: 'view_pick camera up must be a finite non-zero [x, y, z] vector.',
        };
      }
      unitUp = unit([cam.up[0], cam.up[1], cam.up[2]]);
    } else {
      unitUp = [0, 0, 1];
    }
    const fallbackUp: Vec3 = Math.abs(dot(forward, unitUp)) > 0.999
      ? (Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])
      : unitUp;
    const right = unit(cross(forward, fallbackUp));
    const up = unit(cross(right, forward));
    const fovDeg = cam.fovDeg ?? 45;
    if (!Number.isFinite(fovDeg) || fovDeg <= 1 || fovDeg >= 179) {
      return { ok: false, code: 'VALUE', message: 'view_pick camera fovDeg must be in (1, 179).' };
    }
    const aspect = cam.aspect ?? 1;
    if (!Number.isFinite(aspect) || aspect <= 0) {
      return { ok: false, code: 'VALUE', message: 'view_pick camera aspect must be positive.' };
    }
    const halfH = Math.tan((fovDeg * Math.PI) / 360);
    const halfW = halfH * aspect;
    const ndcX = 2 * u - 1;
    const ndcY = 1 - 2 * v;
    const dir = unit(add(forward, add(scale(right, ndcX * halfW), scale(up, ndcY * halfH))));
    return { ok: true, origin: [cam.origin[0], cam.origin[1], cam.origin[2]], direction: dir };
  }

  const rawView: unknown = input.view ?? 'iso';
  if (typeof rawView !== 'string' || !ALLOWED_VIEW_PRESETS.has(rawView)) {
    return {
      ok: false,
      code: 'VALUE',
      message: `view_pick: unsupported view preset "${String(rawView)}". Expected one of: front, back, top, bottom, right, left, iso, iso-opposite.`,
    };
  }
  const preset = rawView as ViewPickPreset;
  const { viewDir, right, up } = presetCameraBasis(preset);
  const { min, max } = combinedBounds(bodies);
  const center: Vec3 = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ];
  const extent = sub(max, min);
  const diag = Math.max(len(extent), 1);

  // Project all 8 AABB corners onto camera right & up axes to establish exact orthographic view span
  let minR = Infinity;
  let maxR = -Infinity;
  let minU = Infinity;
  let maxU = -Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const corner: Vec3 = [
      mask & 1 ? max[0] : min[0],
      mask & 2 ? max[1] : min[1],
      mask & 4 ? max[2] : min[2],
    ];
    const rel = sub(corner, center);
    const rCoord = dot(rel, right);
    const uCoord = dot(rel, up);
    if (rCoord < minR) minR = rCoord;
    if (rCoord > maxR) maxR = rCoord;
    if (uCoord < minU) minU = uCoord;
    if (uCoord > maxU) maxU = uCoord;
  }
  const pad = Math.max(diag * 0.05, 1e-3);
  const spanR = Math.max(maxR - minR, 1e-3) + 2 * pad;
  const spanU = Math.max(maxU - minU, 1e-3) + 2 * pad;
  const rOffset = (u - 0.5) * spanR;
  const uOffset = (0.5 - v) * spanU;
  const planePoint = add(center, add(scale(right, rOffset), scale(up, uOffset)));
  const rayOrigin = sub(planePoint, scale(viewDir, diag * 2));
  return { ok: true, origin: rayOrigin, direction: viewDir };
}

function rayIntersectsAabb(origin: Vec3, dir: Vec3, min: Vec3, max: Vec3, maxT: number): boolean {
  let tMin = 0;
  let tMax = maxT;
  for (let axis = 0; axis < 3; axis++) {
    const d = dir[axis];
    if (Math.abs(d) < 1e-12) {
      if (origin[axis] < min[axis] - 1e-6 || origin[axis] > max[axis] + 1e-6) return false;
    } else {
      const invD = 1 / d;
      let t1 = (min[axis] - origin[axis]) * invD;
      let t2 = (max[axis] - origin[axis]) * invD;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax + 1e-6) return false;
    }
  }
  return true;
}

/** Möller–Trumbore ray-triangle intersection; returns `{ t, u, v }` or `null`. */
function intersectTriangle(
  origin: Vec3,
  dir: Vec3,
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
): { t: number; u: number; v: number } | null {
  const e1 = sub(v1, v0);
  const e2 = sub(v2, v0);
  const h = cross(dir, e2);
  const a = dot(e1, h);
  if (Math.abs(a) < EPS) return null;
  const f = 1 / a;
  const s = sub(origin, v0);
  const u = f * dot(s, h);
  if (u < -1e-7 || u > 1 + 1e-7) return null;
  const q = cross(s, e1);
  const v = f * dot(dir, q);
  if (v < -1e-7 || u + v > 1 + 1e-7) return null;
  const t = f * dot(e2, q);
  if (t <= 1e-6) return null;
  return { t, u, v };
}

function buildTopoKeyString(
  bodyKey: string,
  canonicalFaceName: string,
  surfaceType: string,
  normal: readonly [number, number, number],
): string {
  const q = (x: number) => Math.round(x * 1000) / 1000;
  return `topokey:v2:${bodyKey}:${canonicalFaceName}:${surfaceType}:n(${q(normal[0])},${q(normal[1])},${q(normal[2])})`;
}

/**
 * Cast a 3D ray (explicit world ray or camera `(u, v)` ray) against a `StudioDoc`'s evaluated solids
 * and return exact hit geometry + `TopoKey v2` face identifier.
 */
export function pickViewRay(
  doc: StudioDoc,
  input: ViewPickInput,
  preEvaluatedBodies?: readonly BodyResult[],
): ViewPickResult {
  let bodies = preEvaluatedBodies;
  if (!bodies) {
    const ev = evaluateDoc(doc, 0, 8, false);
    if (!ev.ok) {
      return {
        ok: false,
        hit: false,
        refusal: { code: ev.error.code ?? 'EVAL_FAILED', message: ev.error.detail || ev.error.title || 'Document evaluation failed.' },
      };
    }
    bodies = ev.bodies;
  }

  if (bodies.length === 0) {
    return {
      ok: false,
      hit: false,
      refusal: { code: 'NO_BODY', message: 'view_pick: there are no evaluated solid bodies to pick.' },
    };
  }

  if (
    input.bodyIndex !== undefined &&
    (!Number.isInteger(input.bodyIndex) || input.bodyIndex < 0 || input.bodyIndex >= bodies.length)
  ) {
    return {
      ok: false,
      hit: false,
      refusal: {
        code: 'VALUE',
        message: `view_pick: bodyIndex ${String(input.bodyIndex)} is out of range [0, ${bodies.length - 1}].`,
      },
    };
  }

  const rayRes = resolveRay(bodies, input);
  if (!rayRes.ok) {
    return { ok: false, hit: false, refusal: { code: rayRes.code, message: rayRes.message } };
  }
  const { origin, direction } = rayRes;
  const rayInfo: ViewPickRay = {
    origin: roundVec3(origin),
    direction: roundVec3(direction),
  };

  let bestT = Infinity;
  let bestHit: {
    bodyIndex: number;
    faceIndex: number;
    point: Vec3;
    normal: Vec3;
  } | null = null;

  const startIdx = input.bodyIndex ?? 0;
  const endIdx = input.bodyIndex !== undefined ? input.bodyIndex + 1 : bodies.length;

  for (let bIdx = startIdx; bIdx < endIdx; bIdx++) {
    const body = bodies[bIdx];
    const mesh = body.mesh;
    if (!rayIntersectsAabb(origin, direction, mesh.bounds.min, mesh.bounds.max, bestT)) {
      continue;
    }
    const { positions, normals, indices, faceOfVertex } = mesh;
    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i];
      const i1 = indices[i + 1];
      const i2 = indices[i + 2];
      const v0: Vec3 = [positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]];
      const v1: Vec3 = [positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]];
      const v2: Vec3 = [positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]];
      const hit = intersectTriangle(origin, direction, v0, v1, v2);
      if (!hit || hit.t >= bestT) continue;

      bestT = hit.t;
      const w = 1 - hit.u - hit.v;
      const point = add(origin, scale(direction, hit.t));
      const nx = normals[i0 * 3] * w + normals[i1 * 3] * hit.u + normals[i2 * 3] * hit.v;
      const ny = normals[i0 * 3 + 1] * w + normals[i1 * 3 + 1] * hit.u + normals[i2 * 3 + 1] * hit.v;
      const nz = normals[i0 * 3 + 2] * w + normals[i1 * 3 + 2] * hit.u + normals[i2 * 3 + 2] * hit.v;
      const interpN = len([nx, ny, nz]) > 1e-9 ? unit([nx, ny, nz]) : unit(cross(sub(v1, v0), sub(v2, v0)));
      const faceIndex = Math.round(faceOfVertex[i0]);
      bestHit = { bodyIndex: bIdx, faceIndex, point, normal: interpN };
    }
  }

  if (!bestHit) {
    return {
      ok: true,
      hit: false,
      bodyIndex: null,
      bodyKey: null,
      bodyRef: null,
      faceIndex: null,
      faceName: null,
      nativeFaceName: null,
      topoKey: null,
      topoKeySignature: null,
      pointMm: null,
      normal: null,
      depthMm: null,
      surfaceType: null,
      faceAreaMm2: null,
      faceRadiusMm: null,
      ray: rayInfo,
    };
  }

  const body = bodies[bestHit.bodyIndex];
  const face = body.mesh.faces[bestHit.faceIndex];
  let exactNormal = bestHit.normal;
  let surfaceType = face?.kind === 'plane' ? 'plane' : 'curved';

  if (face?.exact?.kind === 'plane') {
    exactNormal = unit(face.exact.n);
    surfaceType = 'plane';
  } else if (face?.exact?.kind === 'cylinder') {
    const axis = unit(face.exact.a);
    const rel = sub(bestHit.point, face.exact.c);
    const radial = sub(rel, scale(axis, dot(rel, axis)));
    if (len(radial) > 1e-9) {
      const sign = face.exact.out ?? 1;
      exactNormal = scale(unit(radial), sign);
    }
    surfaceType = 'cylinder';
  } else if (face?.radius !== undefined) {
    surfaceType = 'cylinder';
  }

  const faceName = face?.name ?? `face_${bestHit.faceIndex}`;
  const nativeFaceName = face?.nativePlaneName ?? face?.nativeFaces?.[0]?.name ?? faceName;
  const sigTable = buildTopoKeyV2Signatures(body, false);
  const topoSig = sigTable.byName.get(faceName) ?? sigTable.byName.get(nativeFaceName) ?? null;
  const normalRounded = roundVec3(exactNormal);
  const topoKey = buildTopoKeyString(body.key, nativeFaceName, surfaceType, normalRounded);

  return {
    ok: true,
    hit: true,
    bodyIndex: bestHit.bodyIndex,
    bodyKey: body.key,
    bodyRef: body.ref ?? null,
    faceIndex: bestHit.faceIndex,
    faceName,
    nativeFaceName,
    topoKey,
    topoKeySignature: topoSig,
    pointMm: roundVec3(bestHit.point),
    normal: normalRounded,
    depthMm: round6(bestT),
    surfaceType,
    faceAreaMm2: face ? round6(face.area) : 0,
    faceRadiusMm: face?.radius !== undefined ? round6(face.radius) : null,
    ray: rayInfo,
  };
}
