import type { Camera } from './camera.js';
import {
  clippedRay,
  clippedRayFull,
  localPlane,
  nearestPoint,
  nearestSegment,
  scalarAt,
  sceneNear,
  type ClippedHit,
  type SceneTree,
} from './geometry.js';
import { BufferUsage, TextureUsage, type Buffer, type Device, type Texture } from './gpu.js';
import type { ClipFrame } from './lights.js';
import { add, dot, invert, multiply, scale, sub, transformPoint, type Mat4, type Vec3 } from './math.js';
import type { Mesh } from './scene.js';
import { ascending, MAX_HIDDEN_SEGMENTS, screenBoxMisses } from './viewer-helpers.js';
import type { LineHit, PickHit, PointHit, View } from './viewer-types.js';

export interface ViewerPickTargets {
  width: number;
  height: number;
  id: Texture;
  depth: Texture;
  z: Texture;
  instance: Texture;
  read: Buffer;
  views: { id: View; z: View; instance: View; depth: View };
}

export interface ViewerSceneTrees {
  rays: SceneTree;
  rayMesh: Mesh[];
  rayInstance: Int32Array;
  marks: SceneTree;
  markMesh: Mesh[];
}

export interface PickingContext {
  readonly camera: Camera;
  readonly aspect: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly clip: ClipFrame | null;
  readonly accelerate: boolean;
  readonly meshes: readonly Mesh[];
  probed(mesh: Mesh): boolean;
  clipCamera(): void;
  sceneTrees(): ViewerSceneTrees;
  rayLeaves(origin: Vec3, direction: Vec3, tmax: number): { leaves: number[]; ts: number[]; order: number[] };
  hidden(point: Vec3): boolean;
}

/** The segments of a mesh found hidden during one line pick (kept from pick to pick). */
const hiddenSegments = new Set<number>();
const candLeaves: number[] = [];
const markOut: Mesh[] = [];

export function toBodyFilterSet(value: readonly string[] | ReadonlySet<string> | undefined): ReadonlySet<string> | undefined {
  if (!value) return undefined;
  return value instanceof Set ? value : new Set(value as readonly string[]);
}

export function meshAllowedByBodies(
  name: string | undefined,
  includeBodies: ReadonlySet<string> | undefined,
  excludeBodies: ReadonlySet<string> | undefined,
): boolean {
  if (excludeBodies && name !== undefined && excludeBodies.has(name)) return false;
  if (includeBodies && (name === undefined || !includeBodies.has(name))) return false;
  return true;
}

/** The world transform of a mesh, or of one of its instances. */
export function instanceTransformOf(m: Mesh, instance: number | null): Mat4 {
  return instance === null || !m.instances ? m.transform : multiply(m.transform, m.instances.matrices[instance]);
}

/** A hit's scalar (G6): the field at the point in the mesh's own space, when it has one and a triangle was hit. */
export function scalarHitOf(m: Mesh, instance: number | null, triangle: number | null, point: Vec3): { scalar?: number } {
  if (!m.geometry.data.scalars || triangle === null) return {};
  return { scalar: scalarAt(m.geometry.data, triangle, transformPoint(invert(instanceTransformOf(m, instance)), point)) };
}

/** A world ray against a mesh (or one of its instances): the nearest hit in the clip planes' kept region. */
export function meshRayHit(
  ctx: PickingContext,
  m: Mesh,
  instance: number | null,
  origin: Vec3,
  direction: Vec3,
): ClippedHit | null {
  const clip = ctx.clip && m.clipped ? ctx.clip : null;
  return clippedRay(
    m.geometry.data,
    instanceTransformOf(m, instance),
    origin,
    direction,
    clip,
    false,
    !clip || (ctx.probed(m) && !(m.pickTransparent ?? m.transparent)) || m.material.doubleSided === true,
  );
}

/** The cap a world ray meets (G19), as the probe and the cap pass draw it. */
export function capRayHit(
  ctx: PickingContext,
  origin: Vec3,
  direction: Vec3,
  includeBodies?: ReadonlySet<string>,
  excludeBodies?: ReadonlySet<string>,
): { mesh: Mesh; instance: number | null; t: number; plane: number } | null {
  if (!ctx.clip) return null;
  let first: { mesh: Mesh; instance: number | null; t: number; back: boolean; entry: number; plane: number } | null = null;
  for (const m of ctx.meshes) {
    if (!m.visible || m.geometry.disposed || !ctx.probed(m)) continue;
    if (!meshAllowedByBodies(m.name, includeBodies, excludeBodies)) continue;
    for (let i = 0; i < m.instanceCount; i++) {
      const instance = m.instances ? i : null;
      const r = clippedRayFull(m.geometry.data, instanceTransformOf(m, instance), origin, direction, ctx.clip, true, true);
      if (!r.beyond) continue;
      const b = r.beyond;
      const tie = first ? Math.abs(b.t - first.t) <= 1e-9 * (1 + Math.abs(b.t)) : false;
      if (!first || (b.t < first.t && !tie) || (tie && b.back && !first.back)) {
        first = { mesh: m, instance, t: b.t, back: b.back, entry: r.entry, plane: r.plane };
      }
    }
  }
  return first && first.back && !(first.mesh.pickTransparent ?? first.mesh.transparent)
    ? { mesh: first.mesh, instance: first.instance, t: first.entry, plane: first.plane }
    : null;
}

export function destroyPickTargets(targets: ViewerPickTargets): void {
  for (const resource of [targets.id, targets.z, targets.instance, targets.depth, targets.read]) {
    try {
      resource.destroy();
    } catch {
      // Best-effort cleanup so one throwing destroy cannot skip releasing sibling GPU resources.
    }
  }
}

export function allocatePickTargets(
  device: Device,
  width: number,
  height: number,
  existing: ViewerPickTargets | null,
): ViewerPickTargets {
  if (existing && existing.width === width && existing.height === height) return existing;
  const tex = (format: string, label: string) =>
    device.createTexture({ size: [width, height], format, usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.COPY_SRC, label });
  let id: Texture | null = null;
  let z: Texture | null = null;
  let instance: Texture | null = null;
  let depth: Texture | null = null;
  let read: Buffer | null = null;
  let next: ViewerPickTargets;
  try {
    id = tex('r32uint', 'pick id');
    z = tex('r32float', 'pick depth');
    instance = tex('r32uint', 'pick instance');
    depth = device.createTexture({ size: [width, height], format: 'depth32float', usage: TextureUsage.RENDER_ATTACHMENT, label: 'pick z-buffer' });
    read = device.createBuffer({ size: 768, usage: BufferUsage.MAP_READ | BufferUsage.COPY_DST, label: 'pick read' });
    next = {
      width,
      height,
      id,
      z,
      instance,
      depth,
      read,
      views: { id: id.createView(), z: z.createView(), instance: instance.createView(), depth: depth.createView() },
    };
  } catch (error) {
    for (const resource of [id, z, instance, depth, read]) {
      if (!resource) continue;
      try {
        resource.destroy();
      } catch {
        // Best-effort cleanup so the original allocation error is never masked.
      }
    }
    throw error;
  }
  if (existing) destroyPickTargets(existing);
  return next;
}

function markCandidates(
  ctx: PickingContext,
  vp: Mat4,
  x: number,
  y: number,
  cw: number,
  ch: number,
  reach: number,
): readonly Mesh[] {
  if (!ctx.accelerate) return ctx.meshes;
  const S = ctx.sceneTrees();
  const n = sceneNear(S.marks, vp, x, y, cw, ch, reach, candLeaves);
  candLeaves.length = n;
  candLeaves.sort(ascending);
  markOut.length = 0;
  for (let k = 0; k < n; k++) markOut.push(S.markMesh[candLeaves[k]]);
  return markOut;
}

export function pointIsHidden(ctx: PickingContext, p: Vec3): boolean {
  const v = transformPoint(ctx.camera.viewProjection(ctx.aspect), p);
  const ray = ctx.camera.ray(v[0], v[1], ctx.aspect);
  const d = ray.direction;
  const dd = dot(d, d);
  const t = dot(sub(p, ray.origin), d) / dd;
  const c = ctx.camera;
  const h = ctx.clientHeight || ctx.canvasHeight;
  const pixel = (c.projection === 'perspective'
    ? 2 * Math.tan((c.fovY * Math.PI) / 360) * Math.sqrt(dd) * t
    : 2 * c.halfHeight) / Math.max(1, h);
  const before = t - (1.5 * pixel) / Math.sqrt(dd);
  const cap = capRayHit(ctx, ray.origin, d);
  if (cap && cap.t < before) return true;
  if (ctx.accelerate) {
    const S = ctx.sceneTrees();
    const { leaves } = ctx.rayLeaves(ray.origin, d, before);
    for (let k = 0; k < leaves.length; k++) {
      const leaf = leaves[k];
      const m = S.rayMesh[leaf];
      if (!m.visible || (m.pickTransparent ?? m.transparent) || m.geometry.disposed) continue;
      const hit = meshRayHit(ctx, m, S.rayInstance[leaf] < 0 ? null : S.rayInstance[leaf], ray.origin, d);
      if (hit && hit.t < before) return true;
    }
    return false;
  }
  for (const m of ctx.meshes) {
    if (!m.visible || (m.pickTransparent ?? m.transparent) || m.geometry.topology !== 'triangles' || m.geometry.disposed) continue;
    for (let i = 0; i < m.instanceCount; i++) {
      const hit = meshRayHit(ctx, m, m.instances ? i : null, ray.origin, d);
      if (hit && hit.t < before) return true;
    }
  }
  return false;
}

export function raycastScene(
  ctx: PickingContext,
  x: number,
  y: number,
  options?: { bodies?: { include?: readonly string[] | ReadonlySet<string>; exclude?: readonly string[] | ReadonlySet<string> } },
): PickHit | null {
  const includeBodies = toBodyFilterSet(options?.bodies?.include);
  const excludeBodies = toBodyFilterSet(options?.bodies?.exclude);
  const cw = ctx.clientWidth || ctx.canvasWidth;
  const ch = ctx.clientHeight || ctx.canvasHeight;
  ctx.clipCamera();
  const ray = ctx.camera.ray((x / cw) * 2 - 1, 1 - (y / ch) * 2, ctx.aspect);
  let best: { mesh: Mesh; triangle: number | null; t: number; instance: number | null; cap: boolean; plane?: number; leaf: number } | null = null;
  if (ctx.accelerate) {
    const S = ctx.sceneTrees();
    const { leaves, ts, order } = ctx.rayLeaves(ray.origin, ray.direction, Infinity);
    for (const k of order) {
      if (best && ts[k] > best.t) break;
      const leaf = leaves[k];
      const m = S.rayMesh[leaf];
      if (!m.visible || !m.pickable || m.geometry.disposed) continue;
      if (!meshAllowedByBodies(m.name, includeBodies, excludeBodies)) continue;
      const instance = S.rayInstance[leaf] < 0 ? null : S.rayInstance[leaf];
      const hit = meshRayHit(ctx, m, instance, ray.origin, ray.direction);
      if (hit && (!best || hit.t < best.t || (hit.t === best.t && leaf < best.leaf))) {
        best = { mesh: m, triangle: hit.triangle, t: hit.t, instance, cap: hit.cap, plane: hit.plane, leaf };
      }
    }
  } else {
    for (const m of ctx.meshes) {
      if (!m.visible || !m.pickable || m.geometry.topology !== 'triangles' || m.geometry.disposed) continue;
      if (!meshAllowedByBodies(m.name, includeBodies, excludeBodies)) continue;
      for (let i = 0; i < m.instanceCount; i++) {
        const instance = m.instances ? i : null;
        const hit = meshRayHit(ctx, m, instance, ray.origin, ray.direction);
        if (hit && (!best || hit.t < best.t)) {
          best = { mesh: m, triangle: hit.triangle, t: hit.t, instance, cap: hit.cap, plane: hit.plane, leaf: 0 };
        }
      }
    }
  }
  const cap = capRayHit(ctx, ray.origin, ray.direction, includeBodies, excludeBodies);
  if (cap && cap.mesh.pickable && (!best || cap.t <= best.t)) {
    best = { mesh: cap.mesh, triangle: null, t: cap.t, instance: cap.instance, cap: true, plane: cap.plane, leaf: 0 };
  }
  if (!best) return null;
  const point = add(ray.origin, scale(ray.direction, best.t));
  const faces = best.mesh.geometry.data.faces;
  const v = transformPoint(ctx.camera.viewProjection(ctx.aspect), point);
  return {
    mesh: best.mesh,
    point,
    triangle: best.triangle,
    face: best.triangle !== null && faces ? faces[best.triangle] : null,
    instance: best.instance,
    depth: v[2],
    cap: best.cap,
    ...(best.cap ? { capPlane: best.plane ?? 0 } : {}),
    ...scalarHitOf(best.mesh, best.instance, best.triangle, point),
  };
}

export function pickLineInScene(
  ctx: PickingContext,
  x: number,
  y: number,
  radius: number,
  options: { throughSurfaces?: boolean; respectSurfaceDepth?: boolean },
): LineHit | null {
  const cw = ctx.clientWidth || ctx.canvasWidth;
  const ch = ctx.clientHeight || ctx.canvasHeight;
  ctx.clipCamera();
  const vp = ctx.camera.viewProjection(ctx.aspect);
  let best: LineHit | null = null;
  for (const m of markCandidates(ctx, vp, x, y, cw, ch, radius)) {
    if (!m.visible || !m.pickable || m.geometry.topology !== 'lines' || m.geometry.data.contour || m.geometry.disposed) continue;
    const M = multiply(vp, m.transform);
    const g = m.geometry.data;
    const P = g.positions;
    const I = g.indices;
    if (g.bounds && screenBoxMisses(M, g.bounds, x, y, cw, ch, radius)) continue;
    const plane = ctx.clip && m.clipped ? localPlane(m.transform, ctx.clip) : null;
    hiddenSegments.clear();
    for (let tries = 0; tries < MAX_HIDDEN_SEGMENTS; tries++) {
      const hit = nearestSegment(g, M, x, y, cw, ch, radius, best ? best.distance : Infinity, plane, hiddenSegments);
      if (!hit) break;
      const ia = I ? I[2 * hit.segment] : 2 * hit.segment;
      const ib = I ? I[2 * hit.segment + 1] : 2 * hit.segment + 1;
      const A = transformPoint(m.transform, [P[3 * ia], P[3 * ia + 1], P[3 * ia + 2]]);
      const B = transformPoint(m.transform, [P[3 * ib], P[3 * ib + 1], P[3 * ib + 2]]);
      const point = add(A, scale(sub(B, A), hit.s));
      if (!options.throughSurfaces && (options.respectSurfaceDepth || !m.material.lineOver) && ctx.hidden(point)) {
        hiddenSegments.add(hit.segment);
        continue;
      }
      best = { mesh: m, segment: hit.segment, edge: g.edges ? g.edges[hit.segment] : null, point, distance: hit.distance };
      break;
    }
  }
  return best;
}

export function pickPointInScene(
  ctx: PickingContext,
  x: number,
  y: number,
  radius: number,
  options: { throughSurfaces?: boolean },
): PointHit | null {
  const cw = ctx.clientWidth || ctx.canvasWidth;
  const ch = ctx.clientHeight || ctx.canvasHeight;
  ctx.clipCamera();
  const vp = ctx.camera.viewProjection(ctx.aspect);
  let best: PointHit | null = null;
  let half = 0;
  if (ctx.accelerate) {
    for (const m of ctx.sceneTrees().markMesh) {
      if (m.geometry.topology === 'points' && m.material.pointSize! / 2 > half) half = m.material.pointSize! / 2;
    }
  }
  for (const m of markCandidates(ctx, vp, x, y, cw, ch, radius + half)) {
    if (!m.visible || !m.pickable || m.geometry.topology !== 'points' || m.geometry.disposed) continue;
    const M = multiply(vp, m.transform);
    const g = m.geometry.data;
    const P = g.positions;
    const I = g.indices;
    const reach = radius + m.material.pointSize! / 2;
    if (g.bounds && screenBoxMisses(M, g.bounds, x, y, cw, ch, reach)) continue;
    const plane = ctx.clip && m.clipped ? localPlane(m.transform, ctx.clip) : null;
    hiddenSegments.clear();
    for (let tries = 0; tries < MAX_HIDDEN_SEGMENTS; tries++) {
      const hit = nearestPoint(g, M, x, y, cw, ch, reach, best ? best.distance : Infinity, plane, hiddenSegments, ctx.accelerate);
      if (!hit) break;
      const a = I ? I[hit.index] : hit.index;
      const point = transformPoint(m.transform, [P[3 * a], P[3 * a + 1], P[3 * a + 2]]);
      if (!options.throughSurfaces && !m.material.lineOver && ctx.hidden(point)) {
        hiddenSegments.add(hit.index);
        continue;
      }
      best = { mesh: m, index: hit.index, point, distance: hit.distance };
      break;
    }
  }
  return best;
}
