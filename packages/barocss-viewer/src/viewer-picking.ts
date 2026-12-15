import { evaluateCurve, triangleBvh, type TriangleBvh } from '@barocss/cad';
import type { BaroCadNativeResult } from '@barocss/cad-interop/native';
import type { MeshCamera, PreviewPacket } from '@barocss/gpu';
import {
  add, check, cross, curvePose, displayVertex, dot, interpolate, multiply, rayTriangle,
  rotated, subtract, unit, viewerCurveId,
} from './viewer-math.js';
import { denseArray, finite, ownRecord } from './viewer-parse.js';
import {
  signedSectionDistanceScene,
  type SceneClipPlane,
} from './section-plane.js';
import type {
  DisplayTransform,
  ReadVec3,
  Vec3,
  ViewerBodyFilter,
  ViewerCurveEntry,
  ViewerGeometryMotionState,
  ViewerGeometryPick,
  ViewerGeometryPickOptions,
  ViewerGeometryPoint,
  ViewerGeometryRef,
  ViewerMotionState,
  ViewerPacket,
  ViewerPick,
  ViewerSurfacePickOptions,
} from './viewer-types.js';

export interface ViewerPickContext {
  canvas: HTMLCanvasElement;
  camera: MeshCamera;
  mmToSceneUnit: number;
  packets: ViewerPacket[];
  curves: ViewerCurveEntry[];
  motion: ViewerMotionState | null;
  geometryMotion: ViewerGeometryMotionState | null;
  sectionClip?: SceneClipPlane | null;
  visible(ref: ViewerGeometryRef): boolean;
  nativeModel(modelId: string): BaroCadNativeResult['model'] | null;
}

interface CachedPacketAccel {
  readonly positions: PreviewPacket['positions'];
  readonly indices: PreviewPacket['indices'];
  readonly bvh: TriangleBvh;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
}

const packetAccelCache = new WeakMap<PreviewPacket, CachedPacketAccel>();
let pickBvhStack = new Int32Array(256);

function growPickStack(): void {
  const next = new Int32Array(pickBvhStack.length * 2);
  next.set(pickBvhStack);
  pickBvhStack = next;
}

function getPacketAccel(packet: PreviewPacket): CachedPacketAccel {
  const existing = packetAccelCache.get(packet);
  if (existing && existing.positions === packet.positions && existing.indices === packet.indices) {
    return existing;
  }
  const bvh = triangleBvh(packet.positions, packet.indices);
  const B = bvh.box;
  const entry: CachedPacketAccel = {
    positions: packet.positions,
    indices: packet.indices,
    bvh,
    cx: 0.5 * (B[0] + B[3]),
    cy: 0.5 * (B[1] + B[4]),
    cz: 0.5 * (B[2] + B[5]),
    hx: 0.5 * (B[3] - B[0]),
    hy: 0.5 * (B[4] - B[1]),
    hz: 0.5 * (B[5] - B[2]),
  };
  packetAccelCache.set(packet, entry);
  return entry;
}

interface CompiledBodyFilter {
  readonly include: Set<string> | null;
  readonly exclude: Set<string> | null;
}

function parseBodyIdList(raw: unknown, label: string): Set<string> {
  check(Array.isArray(raw), `${label} must be an array of strings`);
  const items = denseArray(raw, raw.length, label);
  const out = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    check(typeof item === 'string' && item.length > 0, `${label} entries must be non-empty strings`);
    out.add(item);
  }
  return out;
}

function parseBodyFilter(input: unknown): CompiledBodyFilter | null {
  if (input === undefined) return null;
  check(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Body filter must be plain data');
  const keys = Reflect.ownKeys(input);
  check(keys.length <= 2 && keys.every(key => key === 'include' || key === 'exclude'),
    'Body filter has unsupported fields');
  const record = ownRecord(input, keys as string[], 'Body filter');
  const include = Object.hasOwn(record, 'include') ? parseBodyIdList(record.include, 'Body include filter') : null;
  const exclude = Object.hasOwn(record, 'exclude') ? parseBodyIdList(record.exclude, 'Body exclude filter') : null;
  return include || exclude ? { include, exclude } : null;
}

function parseSurfacePickOptions(optionsInput: unknown): CompiledBodyFilter | null {
  if (optionsInput === undefined) return null;
  check(optionsInput !== null && typeof optionsInput === 'object'
    && Object.getPrototypeOf(optionsInput) === Object.prototype,
  'Surface pick options must be plain data');
  const keys = Reflect.ownKeys(optionsInput);
  check(keys.length <= 1 && keys.every(key => key === 'bodies'),
    'Surface pick options have unsupported fields');
  const options = ownRecord(optionsInput, keys as string[], 'Surface pick options');
  return Object.hasOwn(options, 'bodies') ? parseBodyFilter(options.bodies as ViewerBodyFilter) : null;
}

function matchesBodyFilter(filter: CompiledBodyFilter | null, modelId: string, surfaceId?: string): boolean {
  if (!filter) return true;
  if (filter.exclude && (filter.exclude.has(modelId) || (surfaceId !== undefined && filter.exclude.has(surfaceId)))) {
    return false;
  }
  if (filter.include && !filter.include.has(modelId) && (surfaceId === undefined || !filter.include.has(surfaceId))) {
    return false;
  }
  return true;
}

function buildSurfacePoseLookup(
  motion: ViewerMotionState | null,
  geometryMotion: ViewerGeometryMotionState | null,
): Map<string, DisplayTransform> | null {
  const mPoses = motion?.displayPoses;
  const gPoses = geometryMotion?.displayPoses;
  if ((!mPoses || mPoses.length === 0) && (!gPoses || gPoses.length === 0)) return null;
  const map = new Map<string, DisplayTransform>();
  if (mPoses) {
    for (let i = 0; i < mPoses.length; i++) {
      const p = mPoses[i];
      const key = `${p.ref.modelId}\0${p.ref.surfaceId}`;
      if (!map.has(key)) map.set(key, p);
    }
  }
  if (gPoses) {
    for (let i = 0; i < gPoses.length; i++) {
      const p = gPoses[i];
      if (p.ref.kind === 'surface') {
        map.set(`${p.ref.modelId}\0${p.ref.surfaceId}`, p);
      }
    }
  }
  return map;
}

function rayAabbEnter(
  ox: number, oy: number, oz: number,
  ix: number, iy: number, iz: number,
  fx: boolean, fy: boolean, fz: boolean,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  maxT: number,
): number {
  let lo = -Infinity, hi = Infinity, t0: number, t1: number;
  if (fx) { if (ox < minX || ox > maxX) return Infinity; }
  else { t0 = (minX - ox) * ix; t1 = (maxX - ox) * ix; lo = t0 < t1 ? t0 : t1; hi = t0 > t1 ? t0 : t1; }
  if (fy) { if (oy < minY || oy > maxY) return Infinity; }
  else { t0 = (minY - oy) * iy; t1 = (maxY - oy) * iy; const a = t0 < t1 ? t0 : t1, b = t0 > t1 ? t0 : t1; if (a > lo) lo = a; if (b < hi) hi = b; }
  if (fz) { if (oz < minZ || oz > maxZ) return Infinity; }
  else { t0 = (minZ - oz) * iz; t1 = (maxZ - oz) * iz; const a = t0 < t1 ? t0 : t1, b = t0 > t1 ? t0 : t1; if (a > lo) lo = a; if (b < hi) hi = b; }
  if (!(hi >= (lo > 0 ? lo : 0)) || lo > maxT) return Infinity;
  return lo > 0 ? lo : 0;
}

function writeSceneVertex(
  P: Float64Array,
  vertIdx: number,
  pose: DisplayTransform | undefined,
  scale: number,
  out: Vec3,
): void {
  const base = vertIdx * 3;
  const x = P[base], y = P[base + 1], z = P[base + 2];
  if (!pose) {
    out[0] = x * scale;
    out[1] = y * scale;
    out[2] = z * scale;
    return;
  }
  const sx = x * pose.scale[0], sy = y * pose.scale[1], sz = z * pose.scale[2];
  const qx = pose.rotationXYZW[0], qy = pose.rotationXYZW[1], qz = pose.rotationXYZW[2], qw = pose.rotationXYZW[3];
  const tx = 2 * (qy * sz - qz * sy);
  const ty = 2 * (qz * sx - qx * sz);
  const tz = 2 * (qx * sy - qy * sx);
  const rx = sx + qw * tx + (qy * tz - qz * ty);
  const ry = sy + qw * ty + (qz * tx - qx * tz);
  const rz = sz + qw * tz + (qx * ty - qy * tx);
  out[0] = (pose.translation[0] + rx) * scale;
  out[1] = (pose.translation[1] + ry) * scale;
  out[2] = (pose.translation[2] + rz) * scale;
}

function sceneAabbFromLocal(
  accel: CachedPacketAccel,
  pose: DisplayTransform | undefined,
  scale: number,
  pad: number,
): [number, number, number, number, number, number] {
  const absScale = Math.abs(scale);
  if (!pose) {
    const cx = accel.cx * scale, cy = accel.cy * scale, cz = accel.cz * scale;
    const hx = accel.hx * absScale + pad, hy = accel.hy * absScale + pad, hz = accel.hz * absScale + pad;
    return [cx - hx, cy - hy, cz - hz, cx + hx, cy + hy, cz + hz];
  }
  const center = displayVertex([accel.cx, accel.cy, accel.cz], pose, scale);
  const xAxis = rotated(pose.rotationXYZW, [pose.scale[0] * scale, 0, 0]);
  const yAxis = rotated(pose.rotationXYZW, [0, pose.scale[1] * scale, 0]);
  const zAxis = rotated(pose.rotationXYZW, [0, 0, pose.scale[2] * scale]);
  const hx = Math.abs(xAxis[0]) * accel.hx + Math.abs(yAxis[0]) * accel.hy + Math.abs(zAxis[0]) * accel.hz + pad;
  const hy = Math.abs(xAxis[1]) * accel.hx + Math.abs(yAxis[1]) * accel.hy + Math.abs(zAxis[1]) * accel.hz + pad;
  const hz = Math.abs(xAxis[2]) * accel.hx + Math.abs(yAxis[2]) * accel.hy + Math.abs(zAxis[2]) * accel.hz + pad;
  return [center[0] - hx, center[1] - hy, center[2] - hz, center[0] + hx, center[1] + hy, center[2] + hz];
}

function pickSurfaceFromCompiled(
  context: ViewerPickContext,
  xCss: number,
  yCss: number,
  bodyFilter: CompiledBodyFilter | null,
): ViewerPick | null {
  finite(xCss, 'Pick X', 0, 4096);
  finite(yCss, 'Pick Y', 0, 4096);
  if (context.packets.length === 0) return null;
  const rect = context.canvas.getBoundingClientRect();
  check(
    Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0,
    'Canvas must have a visible CSS size for picking',
  );
  check(
    Number.isFinite(context.canvas.width) && Number.isFinite(context.canvas.height)
      && context.canvas.width > 0 && context.canvas.height > 0,
    'Canvas must have positive finite backing dimensions for picking',
  );
  check(xCss <= rect.width && yCss <= rect.height, 'Pick point is outside canvas');
  const { camera, mmToSceneUnit: scale } = context;
  check(Number.isFinite(camera.fovY) && camera.fovY > 0 && camera.fovY < 180, 'Camera FOV must be finite in (0, 180)');
  const backward = unit(subtract(camera.eye, camera.target));
  const right = unit(cross(camera.up, backward)), up = cross(backward, right);
  const tangent = Math.tan(camera.fovY * Math.PI / 360);
  const aspect = context.canvas.width / context.canvas.height;
  check(Number.isFinite(tangent) && tangent > 0 && Number.isFinite(aspect) && aspect > 0, 'Pick frustum scale must be finite and positive');
  const direction = unit(add(multiply(backward, -1), add(
    multiply(right, (2 * xCss / rect.width - 1) * tangent * aspect),
    multiply(up, (1 - 2 * yCss / rect.height) * tangent))));

  const eyeX = camera.eye[0], eyeY = camera.eye[1], eyeZ = camera.eye[2];
  const dirX = direction[0], dirY = direction[1], dirZ = direction[2];
  const fdx = dirX === 0, fdy = dirY === 0, fdz = dirZ === 0;
  const idx = 1 / dirX, idy = 1 / dirY, idz = 1 / dirZ;
  const forwardX = -backward[0], forwardY = -backward[1], forwardZ = -backward[2];

  const poseMap = buildSurfacePoseLookup(context.motion, context.geometryMotion);
  const candidates: { entry: ViewerPacket; accel: CachedPacketAccel; pose: DisplayTransform | undefined; tEnter: number }[] = [];

  for (let i = 0; i < context.packets.length; i++) {
    const entry = context.packets[i];
    if (!matchesBodyFilter(bodyFilter, entry.modelId, entry.packet.surfaceId)) continue;
    if (!context.visible({ kind: 'surface', modelId: entry.modelId, surfaceId: entry.packet.surfaceId })) continue;
    if (entry.packet.indices.length < 3) continue;
    const accel = getPacketAccel(entry.packet);
    const pose = poseMap ? poseMap.get(`${entry.modelId}\0${entry.packet.surfaceId}`) : undefined;
    const pad = Math.max(1e-6, 1e-6 * accel.bvh.size * Math.abs(scale));
    const box = sceneAabbFromLocal(accel, pose, scale, pad);
    const tEnter = rayAabbEnter(
      eyeX, eyeY, eyeZ, idx, idy, idz, fdx, fdy, fdz,
      box[0], box[1], box[2], box[3], box[4], box[5], Infinity,
    );
    if (tEnter < Infinity) candidates.push({ entry, accel, pose, tEnter });
  }

  candidates.sort((a, b) => a.tEnter - b.tEnter);

  const pickState: { hit: ViewerPick | null } = { hit: null };
  const vA: Vec3 = [0, 0, 0], vB: Vec3 = [0, 0, 0], vC: Vec3 = [0, 0, 0];
  const sectionClip = context.sectionClip ?? null;
  const clipNx = sectionClip ? sectionClip.normal[0] : 0;
  const clipNy = sectionClip ? sectionClip.normal[1] : 0;
  const clipNz = sectionClip ? sectionClip.normal[2] : 0;
  const clipOff = sectionClip ? sectionClip.offset : 0;

  const evalTri = (
    entry: ViewerPacket,
    P: Float64Array,
    I: Uint32Array,
    triIndex: number,
    pose: DisplayTransform | undefined,
  ): void => {
    const off = triIndex * 3;
    const a = I[off], b = I[off + 1], c = I[off + 2];
    writeSceneVertex(P, a, pose, scale, vA);
    writeSceneVertex(P, b, pose, scale, vB);
    writeSceneVertex(P, c, pose, scale, vC);
    const hit = rayTriangle(camera.eye, direction, vA, vB, vC);
    if (!hit) return;
    const depth = hit.distance * (dirX * forwardX + dirY * forwardY + dirZ * forwardZ);
    if (depth < camera.near || depth > camera.far) return;
    if (sectionClip) {
      const hx = eyeX + dirX * hit.distance;
      const hy = eyeY + dirY * hit.distance;
      const hz = eyeZ + dirZ * hit.distance;
      if (clipNx * hx + clipNy * hy + clipNz * hz - clipOff < 0) return;
    }
    const prev = pickState.hit;
    if (prev && Math.abs(hit.distance - prev.distanceScene) <= 1e-6) {
      prev.ambiguous = true;
      return;
    }
    if (prev && hit.distance >= prev.distanceScene) return;
    const w = 1 - hit.u - hit.v;
    const { parameters } = entry.packet;
    pickState.hit = {
      ref: { modelId: entry.modelId, surfaceId: entry.packet.surfaceId },
      triangleIndex: triIndex,
      distanceScene: hit.distance,
      positionScene: [eyeX + dirX * hit.distance, eyeY + dirY * hit.distance, eyeZ + dirZ * hit.distance],
      parameterUV: [
        w * parameters[a * 2] + hit.u * parameters[b * 2] + hit.v * parameters[c * 2],
        w * parameters[a * 2 + 1] + hit.u * parameters[b * 2 + 1] + hit.v * parameters[c * 2 + 1],
      ],
      approximate: true,
      ambiguous: false,
    };
  };

  for (let ci = 0; ci < candidates.length; ci++) {
    const { entry, accel, pose, tEnter } = candidates[ci];
    const currentBest = pickState.hit;
    if (currentBest && tEnter > currentBest.distanceScene + 1e-6) break;
    const bvh = accel.bvh;
    const P = bvh.positions, I = bvh.indices, B = bvh.box;

    // Transform scene ray to local mesh space where parameter t still equals scene distance
    let localRayOk = Math.abs(scale) > 1e-12;
    let lox = 0, loy = 0, loz = 0, ldx = 0, ldy = 0, ldz = 0;
    if (localRayOk) {
      const invS = 1 / scale;
      if (!pose) {
        lox = eyeX * invS; loy = eyeY * invS; loz = eyeZ * invS;
        ldx = dirX * invS; ldy = dirY * invS; ldz = dirZ * invS;
      } else {
        const psx = pose.scale[0], psy = pose.scale[1], psz = pose.scale[2];
        if (Math.abs(psx) <= 1e-12 || Math.abs(psy) <= 1e-12 || Math.abs(psz) <= 1e-12) {
          localRayOk = false;
        } else {
          const q = pose.rotationXYZW;
          const qLen2 = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
          const qInv = 1 / (qLen2 > 0 ? qLen2 : 1);
          const conj: [number, number, number, number] = [-q[0] * qInv, -q[1] * qInv, -q[2] * qInv, q[3] * qInv];
          const p1: ReadVec3 = [eyeX * invS - pose.translation[0], eyeY * invS - pose.translation[1], eyeZ * invS - pose.translation[2]];
          const d1: ReadVec3 = [dirX * invS, dirY * invS, dirZ * invS];
          const p2 = rotated(conj, p1 as Vec3), d2 = rotated(conj, d1 as Vec3);
          lox = p2[0] / psx; loy = p2[1] / psy; loz = p2[2] / psz;
          ldx = d2[0] / psx; ldy = d2[1] / psy; ldz = d2[2] / psz;
        }
      }
    }

    if (!localRayOk) {
      const nt = Math.floor(I.length / 3);
      for (let tri = 0; tri < nt; tri++) evalTri(entry, P, I, tri, pose);
      continue;
    }

    const lfx = ldx === 0, lfy = ldy === 0, lfz = ldz === 0;
    const lix = 1 / ldx, liy = 1 / ldy, liz = 1 / ldz;
    const nodePad = Math.max(1e-7, 1e-7 * bvh.size);
    let top = 0;
    pickBvhStack[top++] = 0;

    while (top > 0) {
      const node = pickBvhStack[--top];
      const maxSearchT = pickState.hit ? pickState.hit.distanceScene + 1e-6 + 1e-9 : Infinity;
      const nb = 6 * node;
      const tNode = rayAabbEnter(
        lox, loy, loz, lix, liy, liz, lfx, lfy, lfz,
        B[nb] - nodePad, B[nb + 1] - nodePad, B[nb + 2] - nodePad,
        B[nb + 3] + nodePad, B[nb + 4] + nodePad, B[nb + 5] + nodePad,
        maxSearchT,
      );
      if (tNode === Infinity) continue;

      const left = bvh.left[node];
      if (left < 0) {
        const start = bvh.start[node], end = start + bvh.count[node];
        for (let k = start; k < end; k++) evalTri(entry, P, I, bvh.order[k], pose);
        continue;
      }

      const right = left + 1;
      const lb = 6 * left, rb = 6 * right;
      const tLeft = rayAabbEnter(
        lox, loy, loz, lix, liy, liz, lfx, lfy, lfz,
        B[lb] - nodePad, B[lb + 1] - nodePad, B[lb + 2] - nodePad,
        B[lb + 3] + nodePad, B[lb + 4] + nodePad, B[lb + 5] + nodePad,
        maxSearchT,
      );
      const tRight = rayAabbEnter(
        lox, loy, loz, lix, liy, liz, lfx, lfy, lfz,
        B[rb] - nodePad, B[rb + 1] - nodePad, B[rb + 2] - nodePad,
        B[rb + 3] + nodePad, B[rb + 4] + nodePad, B[rb + 5] + nodePad,
        maxSearchT,
      );
      if (top + 2 > pickBvhStack.length) growPickStack();
      if (tLeft < tRight) {
        if (tRight < Infinity) pickBvhStack[top++] = right;
        if (tLeft < Infinity) pickBvhStack[top++] = left;
      } else {
        if (tLeft < Infinity) pickBvhStack[top++] = left;
        if (tRight < Infinity) pickBvhStack[top++] = right;
      }
    }
  }
  return pickState.hit;
}

export function pickViewerSurface(
  context: ViewerPickContext,
  xCss: number,
  yCss: number,
  optionsInput?: ViewerSurfacePickOptions,
): ViewerPick | null {
  const bodyFilter = parseSurfacePickOptions(optionsInput);
  return pickSurfaceFromCompiled(context, xCss, yCss, bodyFilter);
}

export function pickViewerGeometry(
  context: ViewerPickContext,
  pointInput: ViewerGeometryPoint,
  optionsInput?: ViewerGeometryPickOptions,
): ViewerGeometryPick | null {
  const point = ownRecord(pointInput, ['xCss', 'yCss'], 'Geometry pick point');
  const xCss = finite(point.xCss, 'Pick X', 0, 4096);
  const yCss = finite(point.yCss, 'Pick Y', 0, 4096);
  let tolerance = 4;
  let kinds: Array<'surface' | 'curve'> = ['surface', 'curve'];
  let bodyFilter: CompiledBodyFilter | null = null;
  if (optionsInput !== undefined) {
    check(optionsInput !== null && typeof optionsInput === 'object'
      && Object.getPrototypeOf(optionsInput) === Object.prototype,
    'Geometry pick options must be plain data');
    const keys = Reflect.ownKeys(optionsInput);
    check(keys.length <= 3 && keys.every(key => key === 'curveTolerancePx' || key === 'kinds' || key === 'bodies'),
      'Geometry pick options have unsupported fields');
    const options = ownRecord(optionsInput, keys as string[], 'Geometry pick options');
    if (Object.hasOwn(options, 'curveTolerancePx')) {
      tolerance = finite(options.curveTolerancePx, 'Curve pick tolerance', 0.5, 16);
    }
    if (Object.hasOwn(options, 'kinds')) {
      check(Array.isArray(options.kinds) && options.kinds.length <= 2,
        'Geometry pick kinds require 0..2 entries');
      kinds = denseArray(options.kinds, options.kinds.length, 'Geometry pick kinds').map(kind => {
        check(kind === 'surface' || kind === 'curve', 'Unknown geometry pick kind');
        return kind;
      });
      check(new Set(kinds).size === kinds.length, 'Duplicate geometry pick kind');
    }
    if (Object.hasOwn(options, 'bodies')) {
      bodyFilter = parseBodyFilter(options.bodies);
    }
  }
  const rect = context.canvas.getBoundingClientRect();
  check(
    Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0,
    'Canvas must have a visible CSS size for picking',
  );
  check(
    Number.isFinite(context.canvas.width) && Number.isFinite(context.canvas.height)
      && context.canvas.width > 0 && context.canvas.height > 0,
    'Canvas must have positive finite backing dimensions for picking',
  );
  check(xCss <= rect.width && yCss <= rect.height, 'Pick point is outside canvas');
  if (!kinds.length) return null;
  const surface = kinds.includes('surface') ? pickSurfaceFromCompiled(context, xCss, yCss, bodyFilter) : null;
  const { camera } = context;
  check(Number.isFinite(camera.fovY) && camera.fovY > 0 && camera.fovY < 180, 'Camera FOV must be finite in (0, 180)');
  const backward = unit(subtract(camera.eye, camera.target));
  const forward = multiply(backward, -1);
  const right = unit(cross(camera.up, backward));
  const up = cross(backward, right);
  const tangent = Math.tan(camera.fovY * Math.PI / 360);
  const aspect = context.canvas.width / context.canvas.height;
  check(Number.isFinite(tangent) && tangent > 0 && Number.isFinite(aspect) && aspect > 0, 'Pick frustum scale must be finite and positive');
  const depth = (position: Vec3) => dot(subtract(position, camera.eye), forward);
  const project = (position: Vec3, z: number): [number, number] => {
    const offset = subtract(position, camera.eye);
    return [rect.width * (1 + dot(offset, right) / (z * tangent * aspect)) / 2,
      rect.height * (1 - dot(offset, up) / (z * tangent)) / 2];
  };
  const candidates: { result: ViewerGeometryPick; depth: number; distance: number }[] = [];
  if (surface) candidates.push({ result: { kind: 'surface', ...surface },
    depth: depth(surface.positionScene), distance: 0 });
  for (const entry of kinds.includes('curve') ? context.curves : []) {
    if (!matchesBodyFilter(bodyFilter, entry.modelId)) continue;
    if (!context.visible({ kind: 'curve', modelId: entry.modelId,
      curveId: viewerCurveId(entry) })) continue;
    const sample = entry.sample, curveId = viewerCurveId(entry);
    const nativeCurve = context.nativeModel(entry.modelId)?.objects.find(object => object.kind === 'curve'
      && object.id === curveId);
    const pose = curvePose({ modelId: entry.modelId, curveId }, context.geometryMotion);
    const displayed = (pointMM: number[]): Vec3 => displayVertex(pointMM as Vec3,
      pose, context.mmToSceneUnit).map(Math.fround) as Vec3;
    const view = (position: Vec3): Vec3 => {
      const offset = subtract(position, camera.eye);
      return [dot(offset, right), dot(offset, up), dot(offset, forward)];
    };
    const sectionClip = context.sectionClip ?? null;
    const planes = (positionView: Vec3, positionScene: Vec3): number[] => {
      const list = [
        positionView[2] - camera.near, camera.far - positionView[2],
        positionView[0] + positionView[2] * tangent * aspect,
        positionView[2] * tangent * aspect - positionView[0],
        positionView[1] + positionView[2] * tangent,
        positionView[2] * tangent - positionView[1],
      ];
      if (sectionClip) list.push(signedSectionDistanceScene(positionScene, sectionClip));
      return list;
    };
    // Consecutive segments share one displayed endpoint, camera-space point
    // and clipping-plane distances; calculate each unique vertex once.
    let previous = sample.pointsMM.length ? displayed(sample.pointsMM[0]) : null;
    let previousView = previous === null ? null : view(previous);
    let previousPlanes = previousView === null ? null : planes(previousView, previous!);
    for (let index = 0; index + 1 < sample.pointsMM.length; index++) {
      const a = previous!;
      const b = displayed(sample.pointsMM[index + 1]);
      const secondView = view(b);
      const firstPlanes = previousPlanes!;
      const secondPlanes = planes(secondView, b);
      previous = b;
      previousView = secondView;
      previousPlanes = secondPlanes;
      let low = 0, high = 1;
      for (let plane = 0; plane < firstPlanes.length; plane++) {
        const start = firstPlanes[plane], end = secondPlanes[plane];
        if (start < 0 && end < 0) { low = 1; high = 0; break; }
        if (start < 0 || end < 0) {
          const boundary = start / (start - end);
          if (start < 0) low = Math.max(low, boundary);
          else high = Math.min(high, boundary);
        }
      }
      if (low > high) continue;
      const first = interpolate(a, b, low), second = interpolate(a, b, high);
      const zFirst = depth(first), zSecond = depth(second);
      if (zFirst <= 0 || zSecond <= 0) continue;
      const screenFirst = project(first, zFirst), screenSecond = project(second, zSecond);
      const dx = screenSecond[0] - screenFirst[0], dy = screenSecond[1] - screenFirst[1];
      const lengthSquared = dx * dx + dy * dy;
      const screenFraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
        ((xCss - screenFirst[0]) * dx + (yCss - screenFirst[1]) * dy) / lengthSquared));
      const closestX = screenFirst[0] + screenFraction * dx;
      const closestY = screenFirst[1] + screenFraction * dy;
      const screenDistancePx = Math.hypot(xCss - closestX, yCss - closestY);
      if (screenDistancePx > tolerance) continue;
      const denominator = (1 - screenFraction) * zSecond + screenFraction * zFirst;
      const visibleFraction = denominator === 0 ? 0 : screenFraction * zFirst / denominator;
      const segmentFraction = low + (high - low) * visibleFraction;
      const displayPositionScene = interpolate(a, b, segmentFraction);
      const depthScene = depth(displayPositionScene);
      const cover = context.packets.length ? pickSurfaceFromCompiled(context, closestX, closestY, bodyFilter) : null;
      if (cover && depth(cover.positionScene) <= depthScene + 1e-6) continue;
      const parameterInterval: [number, number] =
        [sample.parameters[index], sample.parameters[index + 1]];
      const parameterApprox = parameterInterval[0]
        + (parameterInterval[1] - parameterInterval[0]) * segmentFraction;
      check(nativeCurve && nativeCurve.kind === 'curve', 'Displayed Curve has no accepted native authority');
      const nativePointMM = [...evaluateCurve(nativeCurve, parameterApprox)] as Vec3;
      candidates.push({ result: { kind: 'curve',
        ref: { modelId: entry.modelId, curveId }, segmentIndex: index,
        parameterInterval, parameterApprox, displayPositionScene, nativePointMM,
        depthScene, screenDistancePx, approximate: true, ambiguous: false },
      depth: depthScene, distance: screenDistancePx });
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.depth - b.depth || a.distance - b.distance);
  const best = candidates[0];
  const ambiguous = candidates.slice(1).some(candidate =>
    Math.abs(candidate.depth - best.depth) <= 1e-6
    && Math.abs(candidate.distance - best.distance) <= 0.5);
  return { ...best.result, ambiguous: best.result.ambiguous || ambiguous };
}
