import type { Box3 } from './bounds.js';
import type { Background, Environment } from './lights.js';
import type { Mat4, Vec3 } from './math.js';
import type { Mesh } from './scene.js';

/** Byte size of one RefractParams uniform block (5 × vec4f = 80 bytes). */
export const REFRACT_PARAMS_BYTES = 80;
/** WebGPU dynamic uniform buffer alignment stride for RefractParams (256 bytes). */
export const REFRACT_PARAMS_STRIDE = 256;
/** Maximum sequential refraction backdrop layers per frame to keep complex scenes bounded. */
export const MAX_TRANSMISSIVE_LAYERS = 6;

/**
 * Returns true when a mesh should render through the multi-layer real-time transmissive
 * refraction + Beer-Lambert volumetric absorption pipeline rather than scalar-alpha OIT.
 */
export function isTransmissiveSurface(m: Mesh): boolean {
  const mat = m.material;
  return m.geometry.topology === 'triangles'
    && mat.colorWrite !== false
    && !mat.shadowOnly
    && !mat.ghost
    && !mat.unlit
    && !mat.decal
    && !mat.shader
    && !m.mapped
    && (mat.transmission ?? 0) > 0.3
    && (mat.metallic ?? 0) < 0.5;
}

/** Matches `path-trace.ts` physical Beer-Lambert attenuation distance (`max(16.0, sceneDiag * 0.12)`). */
export function computeSceneAttenuationDistance(sceneBounds: Box3 | null): number {
  if (!sceneBounds) return 16.0;
  const dx = sceneBounds.max[0] - sceneBounds.min[0];
  const dy = sceneBounds.max[1] - sceneBounds.min[1];
  const dz = sceneBounds.max[2] - sceneBounds.min[2];
  const diag = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(diag) || diag <= 1e-6) return 16.0;
  return Math.max(16.0, diag * 0.12);
}

interface TransmissiveEntry {
  mesh: Mesh;
  box: Box3 | null;
  volume: number;
  diag: number;
  depth: number;
  nestDepth: number;
  rect: [number, number, number, number];
}

function boxVolume(b: Box3 | null): number {
  if (!b) return Infinity;
  const dx = Math.max(0, b.max[0] - b.min[0]);
  const dy = Math.max(0, b.max[1] - b.min[1]);
  const dz = Math.max(0, b.max[2] - b.min[2]);
  return dx * dy * dz;
}

function boxDiag(b: Box3 | null): number {
  if (!b) return 0;
  return Math.hypot(
    Math.max(0, b.max[0] - b.min[0]),
    Math.max(0, b.max[1] - b.min[1]),
    Math.max(0, b.max[2] - b.min[2]),
  );
}

/** True when `inner` fits inside `outer` (with a small tolerance so snug liquids touching a vessel's walls count as enclosed). */
function isBoxEnclosed(inner: TransmissiveEntry, outer: TransmissiveEntry): boolean {
  if (!inner.box || !outer.box) return false;
  if (!(inner.volume < outer.volume * 0.995)) return false;
  const tol = Math.max(1e-3, outer.diag * 0.025);
  return inner.box.min[0] >= outer.box.min[0] - tol && inner.box.max[0] <= outer.box.max[0] + tol
    && inner.box.min[1] >= outer.box.min[1] - tol && inner.box.max[1] <= outer.box.max[1] + tol
    && inner.box.min[2] >= outer.box.min[2] - tol && inner.box.max[2] <= outer.box.max[2] + tol;
}

function projectBoxNdc(vp: Mat4, b: Box3 | null): [number, number, number, number] {
  if (!b) return [-1, -1, 1, 1];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? b.max[0] : b.min[0];
    const y = i & 2 ? b.max[1] : b.min[1];
    const z = i & 4 ? b.max[2] : b.min[2];
    const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    if (!(w > 1e-6)) return [-1, -1, 1, 1];
    const nx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w;
    const ny = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w;
    if (nx < x0) x0 = nx;
    if (nx > x1) x1 = nx;
    if (ny < y0) y0 = ny;
    if (ny > y1) y1 = ny;
  }
  return [Math.max(-1, x0), Math.max(-1, y0), Math.min(1, x1), Math.min(1, y1)];
}

function rectsOverlap(a: readonly [number, number, number, number], b: readonly [number, number, number, number]): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/**
 * Orders and partitions transmissive meshes into sequential refraction layers:
 * 1. Inner enclosed volumes (e.g. liquid inside a glass cup) ALWAYS render before their enclosing
 *    outer shell (`nestDepth` ascending), independent of camera angle or center-depth ties.
 * 2. Within the same nesting depth, meshes sort back-to-front (`depth` descending).
 * 3. Non-overlapping meshes at the same nesting depth share a single backdrop snapshot pass;
 *    a new backdrop copy starts whenever nesting depth increases or screen bounds overlap
 *    (capped at `maxLayers`).
 */
export function planTransmissiveLayers(
  meshes: readonly Mesh[],
  eye: Vec3,
  forward: Vec3,
  viewProjection: Mat4,
  maxLayers = MAX_TRANSMISSIVE_LAYERS,
): Mesh[][] {
  const n = meshes.length;
  if (n === 0) return [];
  if (n === 1) return [[meshes[0]]];

  const entries: TransmissiveEntry[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const m = meshes[i];
    const b = m.bounds;
    const d = b
      ? ((b.min[0] + b.max[0]) * 0.5 - eye[0]) * forward[0]
        + ((b.min[1] + b.max[1]) * 0.5 - eye[1]) * forward[1]
        + ((b.min[2] + b.max[2]) * 0.5 - eye[2]) * forward[2]
      : 0;
    entries[i] = {
      mesh: m,
      box: b,
      volume: boxVolume(b),
      diag: boxDiag(b),
      depth: d,
      nestDepth: 0,
      rect: projectBoxNdc(viewProjection, b),
    };
  }

  // Compute topological containment depth in ascending volume order (strict volume inequality guarantees DAG).
  const byVol = [...entries].sort((a, b) => a.volume - b.volume || a.mesh.id - b.mesh.id);
  for (let i = 0; i < n; i++) {
    const inner = byVol[i];
    for (let j = i + 1; j < n; j++) {
      const outer = byVol[j];
      if (isBoxEnclosed(inner, outer) && outer.nestDepth <= inner.nestDepth) {
        outer.nestDepth = inner.nestDepth + 1;
      }
    }
  }

  entries.sort((a, b) => {
    if (a.nestDepth !== b.nestDepth) return a.nestDepth - b.nestDepth;
    if (Math.abs(b.depth - a.depth) > 1e-6) return b.depth - a.depth;
    if (a.volume !== b.volume) return a.volume - b.volume;
    return a.mesh.id - b.mesh.id;
  });

  const cap = Math.max(1, Math.floor(maxLayers));
  const layers: Mesh[][] = [];
  let currentLayer: Mesh[] = [entries[0].mesh];
  let currentNest = entries[0].nestDepth;
  let currentRects: [number, number, number, number][] = [entries[0].rect];

  for (let i = 1; i < n; i++) {
    const e = entries[i];
    const needsSplit = e.nestDepth !== currentNest
      || currentRects.some(r => rectsOverlap(r, e.rect));
    if (needsSplit && layers.length + 1 < cap) {
      layers.push(currentLayer);
      currentLayer = [e.mesh];
      currentNest = e.nestDepth;
      currentRects = [e.rect];
    } else {
      currentLayer.push(e.mesh);
      currentRects.push(e.rect);
    }
  }
  layers.push(currentLayer);
  return layers;
}

/**
 * Classifies each transmissive mesh's nesting role using the same AABB enclosure relation as
 * `planTransmissiveLayers`: bit 0 (`1`) = enclosed inside an outer transmissive volume (e.g. liquid
 * inside a glass vessel); bit 1 (`2`) = encloses at least one inner transmissive volume (e.g. outer
 * glass vessel). Standalone surfaces receive `0`.
 */
export function computeTransmissiveNestRoles(meshes: readonly Mesh[]): Map<number, number> {
  const roles = new Map<number, number>();
  const n = meshes.length;
  if (n === 0) return roles;
  const entries = meshes.map(mesh => {
    const box = mesh.bounds;
    return { mesh, box, volume: boxVolume(box), diag: boxDiag(box), depth: 0, nestDepth: 0, rect: [-1, -1, 1, 1] as [number, number, number, number] };
  });
  entries.sort((a, b) => a.volume - b.volume || a.mesh.id - b.mesh.id);
  for (let i = 0; i < n; i++) {
    const inner = entries[i];
    for (let j = i + 1; j < n; j++) {
      const outer = entries[j];
      if (isBoxEnclosed(inner, outer)) {
        roles.set(inner.mesh.id, (roles.get(inner.mesh.id) ?? 0) | 1);
        roles.set(outer.mesh.id, (roles.get(outer.mesh.id) ?? 0) | 2);
      }
    }
  }
  return roles;
}

/** Packs one mesh's `RefractParams` uniform block at byte offset `slotIndex * REFRACT_PARAMS_STRIDE`. */
export function packRefractParams(
  into: Float32Array,
  slotIndex: number,
  mesh: Mesh,
  background: Background,
  environment: Environment,
  attenuationDistance: number,
  sceneDiag: number,
  layerIndex: number,
  rasterOrigin: Vec3,
  nestRole = 0,
): void {
  const o = (slotIndex * REFRACT_PARAMS_STRIDE) / 4;
  if (background) {
    into[o + 0] = background.top[0];
    into[o + 1] = background.top[1];
    into[o + 2] = background.top[2];
    into[o + 3] = 1;
    into[o + 4] = background.bottom[0];
    into[o + 5] = background.bottom[1];
    into[o + 6] = background.bottom[2];
  } else {
    into[o + 0] = 0; into[o + 1] = 0; into[o + 2] = 0; into[o + 3] = 0;
    into[o + 4] = 0; into[o + 5] = 0; into[o + 6] = 0;
  }
  into[o + 7] = environment.exposure ?? 1;
  const rawIor = mesh.material.ior;
  into[o + 8] = rawIor !== undefined && Number.isFinite(rawIor) ? Math.min(2.5, Math.max(1.0, rawIor)) : 1.5;
  into[o + 9] = Math.max(1e-3, attenuationDistance);
  into[o + 10] = environment.toneMapping === 'aces' ? 1 : environment.toneMapping === 'agx' ? 2 : 0;
  into[o + 11] = layerIndex;
  const b = mesh.bounds;
  if (b) {
    into[o + 12] = b.min[0] - rasterOrigin[0];
    into[o + 13] = b.min[1] - rasterOrigin[1];
    into[o + 14] = b.min[2] - rasterOrigin[2];
    into[o + 15] = Math.max(1e-3, sceneDiag);
    into[o + 16] = b.max[0] - rasterOrigin[0];
    into[o + 17] = b.max[1] - rasterOrigin[1];
    into[o + 18] = b.max[2] - rasterOrigin[2];
    into[o + 19] = nestRole;
  } else {
    const r = Math.max(1, sceneDiag * 0.5);
    into[o + 12] = -r; into[o + 13] = -r; into[o + 14] = -r; into[o + 15] = Math.max(1e-3, sceneDiag);
    into[o + 16] = r; into[o + 17] = r; into[o + 18] = r; into[o + 19] = nestRole;
  }
}
