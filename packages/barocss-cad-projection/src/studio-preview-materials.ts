/**
 * Leaf material helpers for `ArenaStudioRenderer` (`studio-preview.ts`):
 * - ACES / sRGB conversion LUTs for linear-space glass compositing
 * - Lightweight world-space procedural surface finish modulation
 * - Optical glass Schlick Fresnel + thin-film anti-reflective tint helpers
 */

export const SRGB_TO_LINEAR_LUT: Float32Array = /*#__PURE__*/ (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    lut[i] = Math.pow(i / 255, 2.2);
  }
  return lut;
})();

const LUT_SIZE = 4096;
const LUT_MAX_LINEAR = 2.5;

export function toneMapAcesLinear(linear: number): number {
  if (!(linear > 0)) return 0;
  if (!Number.isFinite(linear)) return 1;
  const v = (linear * (2.51 * linear + 0.03)) / (linear * (2.43 * linear + 0.59) + 0.14);
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

const ACES_SRGB_LUT: Uint8Array = /*#__PURE__*/ (() => {
  const lut = new Uint8Array(LUT_SIZE);
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = (i / (LUT_SIZE - 1)) * LUT_MAX_LINEAR;
    const mapped = toneMapAcesLinear(x);
    lut[i] = Math.min(255, Math.max(0, Math.round(Math.pow(mapped, 1 / 2.2) * 255)));
  }
  return lut;
})();

export function toneMapAcesSrgb(linear: number): number {
  if (!(linear > 0)) return 0;
  if (linear >= LUT_MAX_LINEAR) return ACES_SRGB_LUT[LUT_SIZE - 1];
  return ACES_SRGB_LUT[((linear * ((LUT_SIZE - 1) / LUT_MAX_LINEAR)) + 0.5) | 0];
}

export interface HdrSrgbOut {
  r: number;
  g: number;
  b: number;
}

/**
 * Chroma-preserving hybrid ACES tone-mapper: matches fast per-channel `toneMapAcesSrgb`
 * for standard PBR pixels (`<= 0.85`) while preserving vivid hue/saturation on high-energy
 * HDR emissive colors (e.g. `#ff7a14` at `emissive_strength=8` stays glowing orange rather
 * than clipping to desaturated lemon yellow/peach).
 */
export function toneMapHdrRgb(r: number, g: number, b: number, out: HdrSrgbOut): void {
  const cr0 = r === Infinity ? 1e6 : Number.isFinite(r) && r > 0 ? r : 0;
  const cg0 = g === Infinity ? 1e6 : Number.isFinite(g) && g > 0 ? g : 0;
  const cb0 = b === Infinity ? 1e6 : Number.isFinite(b) && b > 0 ? b : 0;
  const peak = cr0 > cg0 ? (cr0 > cb0 ? cr0 : cb0) : (cg0 > cb0 ? cg0 : cb0);
  if (!(peak > 0.85)) {
    out.r = toneMapAcesSrgb(cr0);
    out.g = toneMapAcesSrgb(cg0);
    out.b = toneMapAcesSrgb(cb0);
    return;
  }
  const ar = toneMapAcesLinear(cr0);
  const ag = toneMapAcesLinear(cg0);
  const ab = toneMapAcesLinear(cb0);

  const minC = cr0 < cg0 ? (cr0 < cb0 ? cr0 : cb0) : (cg0 < cb0 ? cg0 : cb0);
  const sat = (peak - minC) / peak;
  const mappedPeak = toneMapAcesLinear(peak);
  const invPeak = mappedPeak / peak;
  const chromaR = cr0 * invPeak;
  const chromaG = cg0 * invPeak;
  const chromaB = cb0 * invPeak;

  const hdrRamp = smoothstep(0.85, 2.0, peak);
  const keepChroma = sat * hdrRamp * 0.80;
  const mr = ar + (chromaR - ar) * keepChroma;
  const mg = ag + (chromaG - ag) * keepChroma;
  const mb = ab + (chromaB - ab) * keepChroma;
  out.r = linearToSrgbByte(mr);
  out.g = linearToSrgbByte(mg);
  out.b = linearToSrgbByte(mb);
}

export function linearToSrgbByte(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  return Math.min(255, Math.max(0, Math.round(Math.pow(v, 1 / 2.2) * 255)));
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export type NormalizedCpuFinishKind =
  | 'straight_knurl'
  | 'knurled'
  | 'brushed_metal'
  | 'leather_grain'
  | 'bead_blasted'
  | 'carbon_weave'
  | 'cast_grain'
  | 'wire_mesh'
  | 'wood_grain'
  | 'turned';

export interface ResolvedCpuFinish {
  readonly kind: NormalizedCpuFinishKind;
  readonly scale: number;
  readonly strength: number;
  readonly hasExplicitAxis: boolean;
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
  readonly wrapRadius: number;
}

export interface FinishEvalOutput {
  nx: number;
  ny: number;
  nz: number;
  albedoScale: number;
  roughness: number;
  aniso: number;
  alongX: number;
  alongY: number;
  alongZ: number;
}

export interface StudioEnvSample {
  r: number;
  g: number;
  b: number;
}

export interface ThinFilmOutput {
  r: number;
  g: number;
  b: number;
  sheen: number;
}

const DEFAULT_FINISH_SCALE: Readonly<Record<NormalizedCpuFinishKind, number>> = {
  straight_knurl: 0.95,
  knurled: 1.7,
  brushed_metal: 0.32,
  leather_grain: 0.54,
  bead_blasted: 0.22,
  carbon_weave: 2.0,
  cast_grain: 0.9,
  wire_mesh: 1.6,
  wood_grain: 0.8,
  turned: 0.35,
};

const DEFAULT_FINISH_STRENGTH: Readonly<Record<NormalizedCpuFinishKind, number>> = {
  straight_knurl: 0.78,
  knurled: 0.85,
  brushed_metal: 0.72,
  leather_grain: 0.52,
  bead_blasted: 0.62,
  carbon_weave: 0.85,
  cast_grain: 0.68,
  wire_mesh: 0.8,
  wood_grain: 0.78,
  turned: 0.82,
};

function normalizeFinishKind(raw?: string | null): NormalizedCpuFinishKind | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  switch (key) {
    case 'straight_knurl':
      return 'straight_knurl';
    case 'knurled':
    case 'diamond_knurl':
      return 'knurled';
    case 'brushed_metal':
    case 'brushed':
    case 'machined':
      return 'brushed_metal';
    case 'leather_grain':
      return 'leather_grain';
    case 'bead_blasted':
    case 'blasted':
      return 'bead_blasted';
    case 'carbon_weave':
      return 'carbon_weave';
    case 'cast_grain':
    case 'cast':
    case 'sand-cast':
      return 'cast_grain';
    case 'wire_mesh':
      return 'wire_mesh';
    case 'wood_grain':
      return 'wood_grain';
    case 'turned':
    case 'radial_brush':
      return 'turned';
    default:
      return null;
  }
}

export function isRotationalCpuFinish(rawKind?: string | null): boolean {
  const kind = normalizeFinishKind(rawKind);
  return kind === 'turned' || kind === 'straight_knurl' || kind === 'knurled';
}

function canonicalizeAxisHemisphere(nx: number, ny: number, nz: number): readonly [number, number, number] {
  if (nx < -1e-6 || (Math.abs(nx) <= 1e-6 && (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nz < 0)))) {
    return [-nx, -ny, -nz];
  }
  return [nx, ny, nz];
}

function smallestNormalCovAxis(
  c00: number, c01: number, c02: number,
  c11: number, c12: number, c22: number,
): readonly [number, number, number] | undefined {
  const trace = c00 + c11 + c22;
  if (!(trace > 1e-12) || !Number.isFinite(trace)) return undefined;
  const a = [
    [c00, c01, c02],
    [c01, c11, c12],
    [c02, c12, c22],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 16; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(a[0][2]); }
    if (Math.abs(a[1][2]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(a[1][2]); }
    if (maxOff <= 1e-12 * trace) break;
    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;
    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const arp = a[r][p];
      const arq = a[r][q];
      a[r][p] = a[p][r] = c * arp - s * arq;
      a[r][q] = a[q][r] = s * arp + c * arq;
    }
    a[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p][q] = a[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      const vrp = v[r][p];
      const vrq = v[r][q];
      v[r][p] = c * vrp - s * vrq;
      v[r][q] = s * vrp + c * vrq;
    }
  }
  const eigs = [
    { val: a[0][0], col: 0 },
    { val: a[1][1], col: 1 },
    { val: a[2][2], col: 2 },
  ].sort((x, y) => x.val - y.val);
  if (!(eigs[1].val > 1e-12) || eigs[0].val > eigs[1].val * 0.35) return undefined;
  const col = eigs[0].col;
  const len = Math.hypot(v[0][col], v[1][col], v[2][col]);
  if (!(len > 1e-12)) return undefined;
  return canonicalizeAxisHemisphere(v[0][col] / len, v[1][col] / len, v[2][col] / len);
}

/**
 * Infers the dominant rotational axis of a cylinder, disc, knob, shaft, or revolved body
 * for rotational finishes (`turned`, `straight_knurl`, `knurled`, `diamond_knurl`, `radial_brush`)
 * when `finishAxis` is omitted. Matches `@barocss/gpu` `resolveFinishAxis`.
 */
export function inferRotationalFinishAxis(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  normals: ArrayLike<number>,
  triFace: Int32Array,
  hasExplicitNormals: boolean,
  hasFaceIds: boolean,
): readonly [number, number, number] | undefined {
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= 0) return undefined;
  const clusters: { dir: readonly [number, number, number]; weight: number }[] = [];
  let c00 = 0;
  let c01 = 0;
  let c02 = 0;
  let c11 = 0;
  let c12 = 0;
  let c22 = 0;

  const pushCluster = (nx: number, ny: number, nz: number, weight: number): void => {
    const canon = canonicalizeAxisHemisphere(nx, ny, nz);
    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      if (cl.dir[0] * canon[0] + cl.dir[1] * canon[1] + cl.dir[2] * canon[2] > 0.995) {
        cl.weight += weight;
        return;
      }
    }
    if (clusters.length < 64) {
      clusters.push({ dir: canon, weight });
    }
  };

  // When explicit vertex normals are absent but B-Rep face IDs exist, identify planar faces directly.
  const facePlanar = !hasExplicitNormals && hasFaceIds
    ? new Map<number, { nx: number; ny: number; nz: number; area: number; planar: boolean }>()
    : null;

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    if (i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length) continue;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const area2 = Math.hypot(cx, cy, cz);
    if (!(area2 > 1e-12) || !Number.isFinite(area2)) continue;
    const nx = cx / area2;
    const ny = cy / area2;
    const nz = cz / area2;
    c00 += area2 * nx * nx;
    c01 += area2 * nx * ny;
    c02 += area2 * nx * nz;
    c11 += area2 * ny * ny;
    c12 += area2 * ny * nz;
    c22 += area2 * nz * nz;

    if (facePlanar) {
      const fid = triFace[t];
      const existing = facePlanar.get(fid);
      if (!existing) {
        facePlanar.set(fid, { nx, ny, nz, area: area2, planar: true });
      } else if (existing.planar) {
        if (Math.abs(existing.nx * nx + existing.ny * ny + existing.nz * nz) < 0.998) {
          existing.planar = false;
        } else {
          existing.area += area2;
        }
      }
      continue;
    }

    if (i0 + 2 < normals.length && i1 + 2 < normals.length && i2 + 2 < normals.length) {
      const n0x = normals[i0];
      const n0y = normals[i0 + 1];
      const n0z = normals[i0 + 2];
      const n1x = normals[i1];
      const n1y = normals[i1 + 1];
      const n1z = normals[i1 + 2];
      const n2x = normals[i2];
      const n2y = normals[i2 + 1];
      const n2z = normals[i2 + 2];
      const d01 = n0x * n1x + n0y * n1y + n0z * n1z;
      const d02 = n0x * n2x + n0y * n2y + n0z * n2z;
      const d0f = Math.abs(n0x * nx + n0y * ny + n0z * nz);
      if (d01 < 0.999 || d02 < 0.999 || d0f < 0.998) continue;
    }
    pushCluster(nx, ny, nz, area2);
  }

  if (facePlanar) {
    for (const f of facePlanar.values()) {
      if (f.planar && f.area > 1e-12) {
        pushCluster(f.nx, f.ny, f.nz, f.area);
      }
    }
  }

  let best: { dir: readonly [number, number, number]; weight: number } | null = null;
  for (let c = 0; c < clusters.length; c++) {
    if (!best || clusters[c].weight > best.weight) best = clusters[c];
  }
  if (best) return best.dir;
  return smallestNormalCovAxis(c00, c01, c02, c11, c12, c22);
}

/**
 * Infers the longitudinal grain axis for `wood_grain` when `finishAxis` is omitted (#6007):
 * - On curved extruded/revolved bodies (e.g. rounded capsules, cylinders, microphone housings) that have
 *   substantial curved perimeter area (`>= 30%`) and two dominant opposing planar end-caps (`>= 55%` of
 *   planar area), aligns longitudinal grain along the extrusion/cap axis so end-grain sits on the flat caps.
 * - On rectangular boxes/slabs/boards, falls back to the longest bounding-box span.
 */
export function inferWoodGrainAxis(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  normals: ArrayLike<number>,
  triFace: Int32Array,
  hasExplicitNormals: boolean,
  hasFaceIds: boolean,
  spanX: number,
  spanY: number,
  spanZ: number,
): readonly [number, number, number] {
  const fallback: readonly [number, number, number] = spanX >= spanY && spanX >= spanZ
    ? [1, 0, 0]
    : spanY >= spanZ
      ? [0, 1, 0]
      : [0, 0, 1];
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= 0) return fallback;

  const clusters: { dir: readonly [number, number, number]; posWeight: number; negWeight: number }[] = [];
  let totalArea = 0;
  let planarArea = 0;

  const pushCapCluster = (nx: number, ny: number, nz: number, weight: number): void => {
    const canon = canonicalizeAxisHemisphere(nx, ny, nz);
    const sameSign = nx * canon[0] + ny * canon[1] + nz * canon[2] >= 0;
    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      if (cl.dir[0] * canon[0] + cl.dir[1] * canon[1] + cl.dir[2] * canon[2] > 0.995) {
        if (sameSign) cl.posWeight += weight;
        else cl.negWeight += weight;
        return;
      }
    }
    if (clusters.length < 32) {
      clusters.push({
        dir: canon,
        posWeight: sameSign ? weight : 0,
        negWeight: sameSign ? 0 : weight,
      });
    }
  };

  const facePlanar = !hasExplicitNormals && hasFaceIds
    ? new Map<number, { nx: number; ny: number; nz: number; area: number; planar: boolean }>()
    : null;

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    if (i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length) continue;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const area2 = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (!(area2 > 1e-12) || !Number.isFinite(area2)) continue;
    totalArea += area2;
    const nx = cx / area2;
    const ny = cy / area2;
    const nz = cz / area2;

    if (facePlanar) {
      const fid = triFace[t];
      const existing = facePlanar.get(fid);
      if (!existing) {
        facePlanar.set(fid, { nx, ny, nz, area: area2, planar: true });
      } else if (existing.planar) {
        if (Math.abs(existing.nx * nx + existing.ny * ny + existing.nz * nz) < 0.998) {
          existing.planar = false;
        } else {
          existing.area += area2;
        }
      }
      continue;
    }

    if (i0 + 2 < normals.length && i1 + 2 < normals.length && i2 + 2 < normals.length) {
      const n0x = normals[i0];
      const n0y = normals[i0 + 1];
      const n0z = normals[i0 + 2];
      const n1x = normals[i1];
      const n1y = normals[i1 + 1];
      const n1z = normals[i1 + 2];
      const n2x = normals[i2];
      const n2y = normals[i2 + 1];
      const n2z = normals[i2 + 2];
      const d01 = n0x * n1x + n0y * n1y + n0z * n1z;
      const d02 = n0x * n2x + n0y * n2y + n0z * n2z;
      const d0f = Math.abs(n0x * nx + n0y * ny + n0z * nz);
      if (d01 < 0.999 || d02 < 0.999 || d0f < 0.998) continue;
      planarArea += area2;
      pushCapCluster(n0x, n0y, n0z, area2);
      continue;
    }
    planarArea += area2;
    pushCapCluster(nx, ny, nz, area2);
  }

  if (facePlanar) {
    for (const f of facePlanar.values()) {
      if (f.planar && f.area > 1e-12) {
        planarArea += f.area;
        pushCapCluster(f.nx, f.ny, f.nz, f.area);
      }
    }
  }

  if (!(totalArea > 1e-12) || !(planarArea > 1e-12)) return fallback;
  const curvedRatio = (totalArea - planarArea) / totalArea;
  if (curvedRatio < 0.30) return fallback;

  let best: { dir: readonly [number, number, number]; posWeight: number; negWeight: number } | null = null;
  let bestWeight = 0;
  for (let c = 0; c < clusters.length; c++) {
    const cl = clusters[c];
    const w = cl.posWeight + cl.negWeight;
    if (w > bestWeight) {
      bestWeight = w;
      best = cl;
    }
  }
  if (
    best &&
    bestWeight >= planarArea * 0.55 &&
    best.posWeight >= bestWeight * 0.25 &&
    best.negWeight >= bestWeight * 0.25
  ) {
    return best.dir;
  }
  return fallback;
}

/**
 * Infers a principal cylindrical/perimeter wrap axis and mean lateral radius for `carbon_weave`
 * on curved rotational or extruded-perimeter bodies (cylinders, tubes, watch cases, bezier cushions) (#6090).
 * Returns `undefined` on flat boxes, spheres, or asymmetric/non-coherent meshes so they use smooth C5 triplanar blending.
 */
export function inferCarbonWrapGeometry(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  normals: ArrayLike<number>,
  triFace: Int32Array,
  hasExplicitNormals: boolean,
  hasFaceIds: boolean,
  origin: readonly [number, number, number],
  explicitAxis?: readonly [number, number, number],
): { readonly axis: readonly [number, number, number]; readonly wrapRadius: number } | undefined {
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= 0) return undefined;

  let axis: readonly [number, number, number] | undefined;
  if (explicitAxis && explicitAxis.length === 3) {
    const ex = explicitAxis[0];
    const ey = explicitAxis[1];
    const ez = explicitAxis[2];
    if (Number.isFinite(ex) && Number.isFinite(ey) && Number.isFinite(ez)) {
      const len = Math.hypot(ex, ey, ez);
      if (len > 1e-9) axis = canonicalizeAxisHemisphere(ex / len, ey / len, ez / len);
    }
  }
  if (!axis) {
    axis = inferRotationalFinishAxis(positions, indices, normals, triFace, hasExplicitNormals, hasFaceIds);
  }
  if (!axis) return undefined;

  const [ax, ay, az] = axis;
  const [ox, oy, oz] = origin;

  // Orthonormal (u, v) basis in the plane perpendicular to axis for 2D angular coverage covariance.
  const refX = Math.abs(ax) > 0.7 ? 0 : 1;
  const refY = Math.abs(ax) > 0.7 ? 1 : 0;
  let ux = ay * 0 - az * refY;
  let uy = az * refX - ax * 0;
  let uz = ax * refY - ay * refX;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  // When explicit vertex normals are absent but B-Rep face IDs exist, identify planar faces directly.
  const facePlanar = !hasExplicitNormals && hasFaceIds
    ? new Map<number, { nx: number; ny: number; nz: number; planar: boolean }>()
    : null;
  if (facePlanar) {
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;
      if (i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length) continue;
      const e1x = positions[i1] - positions[i0];
      const e1y = positions[i1 + 1] - positions[i0 + 1];
      const e1z = positions[i1 + 2] - positions[i0 + 2];
      const e2x = positions[i2] - positions[i0];
      const e2y = positions[i2 + 1] - positions[i0 + 1];
      const e2z = positions[i2 + 2] - positions[i0 + 2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const area2 = Math.hypot(cx, cy, cz);
      if (!(area2 > 1e-12) || !Number.isFinite(area2)) continue;
      const nx = cx / area2;
      const ny = cy / area2;
      const nz = cz / area2;
      const fid = triFace[t];
      const ex = facePlanar.get(fid);
      if (!ex) {
        facePlanar.set(fid, { nx, ny, nz, planar: true });
      } else if (ex.planar && Math.abs(ex.nx * nx + ex.ny * ny + ex.nz * nz) < 0.998) {
        ex.planar = false;
      }
    }
  }

  let totalArea = 0;
  let curvedSideArea = 0;
  let radialCoherenceSum = 0;
  let radWeightedSum = 0;
  let covU2 = 0;
  let covV2 = 0;
  let covUV = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    if (i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length) continue;
    const p0x = positions[i0];
    const p0y = positions[i0 + 1];
    const p0z = positions[i0 + 2];
    const e1x = positions[i1] - p0x;
    const e1y = positions[i1 + 1] - p0y;
    const e1z = positions[i1 + 2] - p0z;
    const e2x = positions[i2] - p0x;
    const e2y = positions[i2 + 1] - p0y;
    const e2z = positions[i2 + 2] - p0z;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(cx, cy, cz);
    if (!(area2 > 1e-12) || !Number.isFinite(area2)) continue;
    totalArea += area2;

    const nx = cx / area2;
    const ny = cy / area2;
    const nz = cz / area2;
    const dotA = Math.abs(nx * ax + ny * ay + nz * az);
    if (dotA >= 0.72) continue;

    let isCurved = false;
    if (facePlanar) {
      const f = facePlanar.get(triFace[t]);
      isCurved = Boolean(f && !f.planar);
    } else if (i0 + 2 < normals.length && i1 + 2 < normals.length && i2 + 2 < normals.length) {
      const n0x = normals[i0];
      const n0y = normals[i0 + 1];
      const n0z = normals[i0 + 2];
      const n1x = normals[i1];
      const n1y = normals[i1 + 1];
      const n1z = normals[i1 + 2];
      const n2x = normals[i2];
      const n2y = normals[i2 + 1];
      const n2z = normals[i2 + 2];
      const d01 = n0x * n1x + n0y * n1y + n0z * n1z;
      const d02 = n0x * n2x + n0y * n2y + n0z * n2z;
      const d0f = Math.abs(n0x * nx + n0y * ny + n0z * nz);
      isCurved = d01 < 0.999 || d02 < 0.999 || d0f < 0.998;
    }
    if (!isCurved) continue;

    const mx = (p0x + positions[i1] + positions[i2]) / 3 - ox;
    const my = (p0y + positions[i1 + 1] + positions[i2 + 1]) / 3 - oy;
    const mz = (p0z + positions[i1 + 2] + positions[i2 + 2]) / 3 - oz;
    const along = mx * ax + my * ay + mz * az;
    const rx = mx - along * ax;
    const ry = my - along * ay;
    const rz = mz - along * az;
    const rDist = Math.hypot(rx, ry, rz);
    if (!(rDist > 1e-4)) continue;

    const nAlong = nx * ax + ny * ay + nz * az;
    const npx = nx - nAlong * ax;
    const npy = ny - nAlong * ay;
    const npz = nz - nAlong * az;
    const npLen = Math.hypot(npx, npy, npz);
    if (!(npLen > 1e-4)) continue;

    const radDot = Math.abs((npx * rx + npy * ry + npz * rz) / (npLen * rDist));
    const nu = (npx * ux + npy * uy + npz * uz) / npLen;
    const nv = (npx * vx + npy * vy + npz * vz) / npLen;
    curvedSideArea += area2;
    radialCoherenceSum += area2 * radDot;
    radWeightedSum += area2 * rDist;
    covU2 += area2 * nu * nu;
    covV2 += area2 * nv * nv;
    covUV += area2 * nu * nv;
  }

  if (!(totalArea > 1e-12) || curvedSideArea < totalArea * 0.08) return undefined;
  const coherence = radialCoherenceSum / curvedSideArea;
  if (coherence < 0.80) return undefined;
  // Require genuine 2D angular coverage around the wrap axis (rejects mismatched explicitAxis like finish_axis=x
  // on a Z-cylinder where projected curved normals collapse onto a single 1D line with lamMin ≈ 0).
  const tr = covU2 + covV2;
  const disc = Math.sqrt(Math.max(0, (covU2 - covV2) * (covU2 - covV2) + 4 * covUV * covUV));
  const lamMax = 0.5 * (tr + disc);
  const lamMin = 0.5 * (tr - disc);
  if (lamMax <= 1e-12 || lamMin < 0.20 * lamMax) return undefined;
  const wrapRadius = radWeightedSum / curvedSideArea;
  if (!(wrapRadius > 1e-4) || !Number.isFinite(wrapRadius)) return undefined;
  return { axis, wrapRadius };
}

export function resolveCpuFinish(
  rawKind?: string | null,
  rawScale?: number,
  rawStrength?: number,
  rawAxis?: readonly [number, number, number],
  rawOrigin?: readonly [number, number, number],
  rawWrapRadius = 0,
): ResolvedCpuFinish | null {
  const kind = normalizeFinishKind(rawKind);
  if (!kind) return null;
  const strength = rawStrength !== undefined && Number.isFinite(rawStrength)
    ? clamp01(rawStrength)
    : DEFAULT_FINISH_STRENGTH[kind];
  if (strength <= 1e-4) return null;
  const scale = rawScale !== undefined && Number.isFinite(rawScale) && rawScale > 1e-4
    ? rawScale
    : DEFAULT_FINISH_SCALE[kind];

  let hasExplicitAxis = false;
  let ax = 0;
  let ay = 0;
  let az = 1;
  if (rawAxis && rawAxis.length === 3) {
    const rx = rawAxis[0];
    const ry = rawAxis[1];
    const rz = rawAxis[2];
    if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz)) {
      const len = Math.hypot(rx, ry, rz);
      if (len > 1e-9) {
        ax = rx / len;
        ay = ry / len;
        az = rz / len;
        hasExplicitAxis = true;
      }
    }
  }

  let ox = 0;
  let oy = 0;
  let oz = 0;
  if (rawOrigin && rawOrigin.length === 3) {
    if (Number.isFinite(rawOrigin[0]) && Number.isFinite(rawOrigin[1]) && Number.isFinite(rawOrigin[2])) {
      ox = rawOrigin[0];
      oy = rawOrigin[1];
      oz = rawOrigin[2];
    }
  }

  // Orthonormal (u, v) frame perpendicular to axis a (matches crossAxis in material-layer.ts).
  const refX = Math.abs(ax) > 0.7 ? 0 : 1;
  const refY = Math.abs(ax) > 0.7 ? 1 : 0;
  let ux = ay * 0 - az * refY;
  let uy = az * refX - ax * 0;
  let uz = ax * refY - ay * refX;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  const wrapRadius = Number.isFinite(rawWrapRadius) && rawWrapRadius > 1e-4 ? rawWrapRadius : 0;
  return { kind, scale, strength, hasExplicitAxis, ax, ay, az, ux, uy, uz, vx, vy, vz, ox, oy, oz, wrapRadius };
}

export function resolveOpacity(raw?: number): number {
  return raw !== undefined && Number.isFinite(raw) ? clamp01(raw) : 1;
}

export function resolveTransmission(raw?: number): number {
  return raw !== undefined && Number.isFinite(raw) ? clamp01(raw) : 0;
}

export function resolveIor(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return 1.5;
  return raw < 1 ? 1 : raw > 3 ? 3 : raw;
}

export function resolveFilm(raw?: number): number {
  return raw !== undefined && Number.isFinite(raw) ? clamp01(raw) : 0;
}

export function isTransparentParams(opacity: number, transmission: number): boolean {
  return opacity < 0.999 || transmission > 0.01;
}

export function applyThinFilmTint(film: number, ndotv: number, out: ThinFilmOutput): void {
  if (film <= 1e-4) {
    out.r = 1;
    out.g = 1;
    out.b = 1;
    out.sheen = 0;
    return;
  }
  const om = 1 - clamp01(ndotv);
  const f = film * (0.25 + 0.55 * om * om);
  out.r = Math.max(0.35, 1 - 0.52 * f);
  out.g = 1 + 0.1 * f;
  out.b = 1 + 0.56 * f;
  out.sheen = film * (0.28 + 0.55 * om * om);
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hash3(ix: number, iy: number, iz: number): number {
  let h = (Math.imul(ix | 0, 1597334673) ^ Math.imul(iy | 0, 3812015801) ^ Math.imul(iz | 0, 2798796415)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1597334673) >>> 0;
  return (h >>> 8) * (1 / 16777216);
}

function vnoise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const x00 = n000 + (n100 - n000) * ux;
  const x10 = n010 + (n110 - n010) * ux;
  const x01 = n001 + (n101 - n001) * ux;
  const x11 = n011 + (n111 - n011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

function hash2x(ix: number, iy: number): number {
  let h = (Math.imul(ix | 0, 1597334673) ^ Math.imul(iy | 0, 3812015801)) >>> 0;
  h = Math.imul(h, 2798796415) >>> 0;
  return (h >>> 8) * (1 / 16777216);
}

function hash2y(ix: number, iy: number): number {
  let h = (Math.imul(ix | 0, 3812015801) ^ Math.imul(iy | 0, 1597334673)) >>> 0;
  h = Math.imul(h, 1597334673) >>> 0;
  return (h >>> 8) * (1 / 16777216);
}

function knurlHeight2D(u: number, v: number): number {
  const d1 = Math.abs(fract(u + v) - 0.5) * 2;
  const d2 = Math.abs(fract(u - v) - 0.5) * 2;
  return d1 < d2 ? d1 : d2;
}

const leatherScratch = { h: 0, crevice: 0 };
function leatherHeight2D(u: number, v: number): { h: number; crevice: number } {
  const cx = Math.floor(u);
  const cy = Math.floor(v);
  const fx = u - cx;
  const fy = v - cy;
  let d1 = 8;
  let d2 = 8;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const ox = cx + dx;
      const oy = cy + dy;
      const rx = dx + 0.15 + 0.7 * hash2x(ox, oy) - fx;
      const ry = dy + 0.15 + 0.7 * hash2y(ox, oy) - fy;
      const d = rx * rx + ry * ry;
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  const r1 = Math.sqrt(d1);
  const r2 = Math.sqrt(d2);
  const crevice = smoothstep(0, 0.28, r2 - r1);
  const dome = Math.sqrt(clamp01(1 - r1 * r1 * 1.65));
  leatherScratch.h = clamp01(dome * (0.48 + 0.52 * crevice));
  leatherScratch.crevice = crevice;
  return leatherScratch;
}

const twillScratch = { h: 0, albedo: 1, isWarp: 1 };
function twillHeight2D(u: number, v: number): { h: number; albedo: number; isWarp: number } {
  const cx = Math.floor(u);
  const cy = Math.floor(v);
  const fu = u - cx;
  const fv = v - cy;
  const parity = (cx + cy) & 3;
  const isWarp = parity < 2 ? 1 : 0;
  const along = isWarp ? fu : fv;
  const across = isWarp ? fv : fu;
  const arch = Math.sin(Math.PI * clamp01(across));
  const swell = 0.64 + 0.36 * Math.sin(Math.PI * clamp01(along));
  const seamX = smoothstep(0, 0.12, Math.min(fu, 1 - fu));
  const seamY = smoothstep(0, 0.12, Math.min(fv, 1 - fv));
  const edge = seamX * seamY;
  const h = (0.22 + 0.78 * arch * swell) * (0.66 + 0.34 * edge);
  // Dark-centered 2x2 twill contrast so gloss carbon (#101215) stays deep carbon rather than light gray (#6013).
  const towShade = (isWarp ? 1.04 : 0.60) * (0.80 + 0.22 * swell) * (0.84 + 0.16 * edge);
  twillScratch.h = clamp01(h);
  twillScratch.albedo = Math.min(1.06, Math.max(0.48, towShade));
  twillScratch.isWarp = isWarp;
  return twillScratch;
}

const wireMeshScratch = { h: 0, albedo: 1 };
function wireMesh2D(u: number, v: number): { h: number; albedo: number } {
  const cx = Math.floor(u);
  const cy = Math.floor(v);
  const fu = u - cx;
  const fv = v - cy;
  const du = Math.abs(fu - 0.5);
  const dv = Math.abs(fv - 0.5);
  const wireHalf = 0.24;
  const inU = du < wireHalf ? Math.sqrt(Math.max(0, 1 - (du / wireHalf) * (du / wireHalf))) : 0;
  const inV = dv < wireHalf ? Math.sqrt(Math.max(0, 1 - (dv / wireHalf) * (dv / wireHalf))) : 0;
  const overU = ((cx + cy) & 1) === 0;
  const crestU = inU * (0.72 + 0.28 * Math.sin(Math.PI * clamp01(fv)));
  const crestV = inV * (0.72 + 0.28 * Math.sin(Math.PI * clamp01(fu)));
  const h = overU ? Math.max(crestU, crestV * 0.72) : Math.max(crestV, crestU * 0.72);
  if (h <= 0.02) {
    wireMeshScratch.h = 0;
    wireMeshScratch.albedo = 0.42;
    return wireMeshScratch;
  }
  wireMeshScratch.h = clamp01(h);
  wireMeshScratch.albedo = 0.72 + 0.44 * h;
  return wireMeshScratch;
}

function writePerturbedNormal(
  wnX: number,
  wnY: number,
  wnZ: number,
  px: number,
  py: number,
  pz: number,
  out: FinishEvalOutput,
): void {
  const candX = wnX + px;
  const candY = wnY + py;
  const candZ = wnZ + pz;
  const len = Math.sqrt(candX * candX + candY * candY + candZ * candZ);
  if (len > 1e-6) {
    const nx = candX / len;
    const ny = candY / len;
    const nz = candZ / len;
    if (nx * wnX + ny * wnY + nz * wnZ >= 0.05) {
      out.nx = nx;
      out.ny = ny;
      out.nz = nz;
      return;
    }
  }
  out.nx = wnX;
  out.ny = wnY;
  out.nz = wnZ;
}

/** Projects a 2D tangent perturbation `(du, dv)` onto the dominant triplanar plane of `gn`. */
function dominantPlaneFrame(gnX: number, gnY: number, gnZ: number): 0 | 1 | 2 {
  const ax = Math.abs(gnX);
  const ay = Math.abs(gnY);
  const az = Math.abs(gnZ);
  if (ax >= ay && ax >= az) return 0; // YZ plane
  if (ay >= az) return 1; // XZ plane
  return 2; // XY plane
}

/** Burley anisotropic GGX NDF matching `@barocss/gpu` (`material-layer.ts`). */
export function ggxAniso(
  nx: number,
  ny: number,
  nz: number,
  hx: number,
  hy: number,
  hz: number,
  tx: number,
  ty: number,
  tz: number,
  alpha: number,
  aniso: number,
): number {
  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;
  const at = Math.max(alpha * (1 - aniso), 0.004);
  const ab = Math.max(alpha * (1 + aniso), 0.004);
  const x = (tx * hx + ty * hy + tz * hz) / at;
  const y = (bx * hx + by * hy + bz * hz) / ab;
  const z = nx * hx + ny * hy + nz * hz;
  if (z <= 0) return 0;
  const d = x * x + y * y + z * z;
  return 1 / (Math.PI * at * ab * d * d);
}

/**
 * Analytical studio softbox + dark horizon environment reflection sampler (zero allocations).
 * Gives mirror chrome (`roughness <= 0.12`) crisp dark/bright studio reflection bands while
 * smoothly blurring to broad satin reflections on brushed/turned metals.
 */
export function sampleStudioEnv(
  rx: number,
  ry: number,
  rz: number,
  roughness: number,
  darkTheme: boolean,
  out: StudioEnvSample,
): void {
  const sharp = clamp01(1 - roughness * 1.15);
  const ultraSharp = clamp01((0.18 - roughness) / 0.16);
  const blur = roughness * roughness;

  // Base vertical studio gradient: overhead light dome, deep negative-fill horizon belt, studio table sweep.
  const skyBand = smoothstep(0.08 - blur * 0.25, 0.72 + blur * 0.15, rz);
  const horizonDark = 1 - smoothstep(0.0, 0.24 + blur * 0.42, Math.abs(rz + 0.04));
  const floorBand = smoothstep(-0.08 + blur * 0.2, -0.58, rz);

  let lum = darkTheme
    ? (0.14 + 0.42 * skyBand + 0.09 * floorBand) * (1 - (0.72 + 0.10 * ultraSharp) * sharp * horizonDark)
    : (0.26 + 0.68 * skyBand + 0.22 * floorBand) * (1 - (0.78 + 0.10 * ultraSharp) * sharp * horizonDark);

  // Overhead primary softbox panel with crisp diagonal dark studio baffle split so flat mirror-chrome tops
  // and glossy black ceramic tops show unmistakable studio reflection contrast.
  const diagSplit = rx * 0.62 - ry * 0.78;
  const overBaffle = smoothstep(-0.14 - blur * 0.35, 0.16 + blur * 0.35, diagSplit);
  const overStrip = smoothstep(0.54 - blur * 0.35, 0.82, rz);
  const overDarkBand = overStrip * (1 - overBaffle) * sharp * (0.72 + 0.16 * ultraSharp);
  const overPulse = overStrip * (0.28 + 0.72 * overBaffle) * (0.65 + 1.05 * sharp + 0.45 * ultraSharp);

  // Lower-hemisphere studio cyclorama horizon reflection strip so flat vertical mirror-chrome box faces
  // (whose reflected vector tilts slightly downward under an elevated iso camera) reflect a crisp
  // bright-silver-to-dark-charcoal metallic mirror gradient rather than uniform flat matte gray!
  const lowerHorizonCoord = rz + 0.36 + (rx * 0.34 - ry * 0.28);
  const lowerRibbon = smoothstep(-0.12 - blur * 0.30, 0.04 + blur * 0.20, lowerHorizonCoord)
    * (1 - smoothstep(0.06 - blur * 0.16, 0.24 + blur * 0.28, lowerHorizonCoord));
  const lowerDarkBelt = (1 - smoothstep(0.0, 0.26 + blur * 0.30, Math.abs(rz + 0.44 + rx * 0.20))) * ultraSharp;
  const lowerChromeGlow = lowerRibbon * (1.75 * ultraSharp);

  // Diagonal studio baffle across upper/mid reflections for ultra-smooth mirror chrome (roughness <= 0.12)
  // so flat chrome box panels show unmistakable high-contrast dark-slate to bright-white studio sweeps.
  let mirrorStripe = 0;
  let mirrorDarkCut = 0;
  if (ultraSharp > 1e-4) {
    const mirrorBandArg = rx * 3.8 - ry * 3.2 + rz * 4.8;
    mirrorStripe = smoothstep(0.28, 0.88, Math.sin(mirrorBandArg));
    mirrorDarkCut = (1 - smoothstep(-0.45, 0.32, Math.sin(mirrorBandArg + 1.4))) * ultraSharp;
  }

  // Key softbox card at (-0.48, -0.62, 0.62)
  const kDot = rx * -0.4789 + ry * -0.6186 + rz * 0.623;
  const keyCard = smoothstep(0.70 - blur * 0.40, 0.95, kDot) * (0.45 + 1.55 * sharp + 0.45 * ultraSharp);

  // Cool side fill softbox at (0.68, 0.25, 0.69)
  const fDot = rx * 0.6793 + ry * 0.2497 + rz * 0.6893;
  const fillCard = smoothstep(0.74 - blur * 0.40, 0.95, fDot) * (0.28 + 0.90 * sharp + 0.30 * ultraSharp);

  // Front-right studio reflector card at (0.58, -0.74, -0.34) for crisp reflections on vertical iso faces
  const frDot = rx * 0.58 + ry * -0.74 + rz * -0.34;
  const frontCard = ultraSharp > 1e-4 ? smoothstep(0.74 - blur * 0.32, 0.94, frDot) * (1.55 * ultraSharp) : 0;

  // Azimuthal dark vertical studio flags via exact double-angle trig (zero atan2/cos per pixel):
  // cos(2*az + 0.7) = cos(0.7)*(rx^2-ry^2)/r2 - sin(0.7)*(2*rx*ry)/r2
  const r2xy = rx * rx + ry * ry;
  const cos2AzPlus = r2xy > 1e-12
    ? (0.7648421872844885 * (rx * rx - ry * ry) - 0.644217687237691 * (2 * rx * ry)) / r2xy
    : 0.7648421872844885;
  const azMod = 0.5 + 0.5 * cos2AzPlus;
  const sideMask = 1 - smoothstep(0.55, 0.92, Math.abs(rz));
  const flagContrast = 1 - sideMask * sharp * (0.76 + 0.16 * ultraSharp) * (1 - azMod);

  // Bright vertical accent strip opposite key light for crisp chrome highlights
  const stripDot = rx * 0.34 + ry * -0.88 + rz * 0.32;
  const accentStrip = smoothstep(0.80 - blur * 0.38, 0.96, stripDot) * (0.35 + 1.15 * sharp + 0.35 * ultraSharp);

  const darkCut = (1 - 0.78 * lowerDarkBelt) * (1 - 0.72 * mirrorDarkCut);
  lum = lum * flagContrast * (1 - overDarkBand) * darkCut;
  const mirrorBoost = mirrorStripe * ultraSharp * 1.10;
  const overAtten = 1 - 0.48 * mirrorDarkCut;
  out.r = lum + mirrorBoost * 0.98 + overPulse * overAtten * 1.02 + keyCard * 1.06 + fillCard * 0.90 + accentStrip * 0.98 + lowerChromeGlow * 0.96 + frontCard * 1.00;
  out.g = lum + mirrorBoost * 1.00 + overPulse * overAtten * 1.00 + keyCard * 1.02 + fillCard * 0.97 + accentStrip * 1.00 + lowerChromeGlow * 0.99 + frontCard * 1.01;
  out.b = lum * (darkTheme ? 1.08 : 1.04) + mirrorBoost * 1.05 + overPulse * overAtten * 0.98 + keyCard * 0.96 + fillCard * 1.12 + accentStrip * 1.06 + lowerChromeGlow * 1.06 + frontCard * 1.05;
}

function fbm3(x: number, y: number, z: number): number {
  return (
    vnoise3(x, y, z) * 0.55 +
    vnoise3(x * 2.03 + 7.1, y * 2.03 + 13.7, z * 2.03 + 3.9) * 0.30 +
    vnoise3(x * 4.07 + 19.3, y * 4.07 + 5.3, z * 4.07 + 11.1) * 0.15
  );
}

const woodScratch = { ring: 0, pore: 0 };
/** Domain-warped 3D growth-ring wood grain + open-pore fiber along axis (matches GPU `woodGrainEval`). */
function evalWoodGrain(
  wx: number,
  wy: number,
  wz: number,
  gnX: number,
  gnY: number,
  gnZ: number,
  cfg: ResolvedCpuFinish,
  s: number,
): { ring: number; pore: number } {
  const qu = (wx * cfg.ux + wy * cfg.uy + wz * cfg.uz) / s;
  const qv = (wx * cfg.vx + wy * cfg.vy + wz * cfg.vz) / s;
  const qa = (wx * cfg.ax + wy * cfg.ay + wz * cfg.az) / s;
  const warp = fbm3(qu * 0.16, qv * 0.16, qa * 0.018);
  const rx = qu * 0.34 + 3.1;
  const ry = qv * 0.34 - 2.2;
  const radial = Math.sqrt(rx * rx + ry * ry) + warp * 2.25;
  const ringWave = Math.sin(radial * 5.2);
  const ring = smoothstep(-0.56, 0.58, ringWave);
  const fineWarp = vnoise3(qu * 0.72, qv * 0.72, qa * 0.045) * 0.65;
  const fiber = vnoise3(qu * 2.4 + fineWarp, qv * 2.4, qa * 0.12);
  const pore = smoothstep(0.60, 0.88, fiber);
  const endBlend = smoothstep(0.75, 0.96, Math.abs(gnX * cfg.ax + gnY * cfg.ay + gnZ * cfg.az));
  const effRing = ring * (1 - endBlend) + (ring * 0.80 + fiber * 0.20) * endBlend;
  woodScratch.ring = clamp01(effRing);
  woodScratch.pore = pore;
  return woodScratch;
}

/**
 * Evaluates lightweight world-space procedural finish relief (normal, albedo multiplier, roughness, anisotropy)
 * into `out` without allocating per-pixel objects.
 */
export function evaluateProceduralFinish(
  cfg: ResolvedCpuFinish,
  wx: number,
  wy: number,
  wz: number,
  gnX: number,
  gnY: number,
  gnZ: number,
  wnX: number,
  wnY: number,
  wnZ: number,
  rough0: number,
  pixelWorldSize: number,
  out: FinishEvalOutput,
  viewDotN = 1,
  baseLuma = 0.05,
): void {
  const k = cfg.strength;
  out.nx = wnX;
  out.ny = wnY;
  out.nz = wnZ;
  out.albedoScale = 1;
  out.roughness = rough0;
  out.aniso = 0;
  out.alongX = 1;
  out.alongY = 0;
  out.alongZ = 0;

  if (cfg.kind === 'straight_knurl') {
    const nu = wnX * cfg.ux + wnY * cfg.uy + wnZ * cfg.uz;
    const nv = wnX * cfg.vx + wnY * cfg.vy + wnZ * cfg.vz;
    const nRad = Math.hypot(nu, nv);
    const dotA = Math.abs(wnX * cfg.ax + wnY * cfg.ay + wnZ * cfg.az);
    const sideMask = 1 - smoothstep(0.55, 0.85, dotA);
    if (nRad < 1e-4 || sideMask <= 1e-4) return;
    const theta = Math.atan2(nv, nu);
    const ribCount = Math.floor(Math.min(128, Math.max(16, 48 / Math.max(cfg.scale, 0.2))) + 0.5);
    const ang = ribCount * theta;
    const wave = 0.5 + 0.5 * Math.cos(ang);
    const h = Math.pow(clamp01(wave), 0.78);
    const slope = -Math.sin(ang) * 0.55;
    const eff = k * sideMask;

    // Tangent = cross(axis, wn)
    const tx = cfg.ay * wnZ - cfg.az * wnY;
    const ty = cfg.az * wnX - cfg.ax * wnZ;
    const tz = cfg.ax * wnY - cfg.ay * wnX;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-6) {
      const invT = (-0.92 * eff * slope) / tLen;
      writePerturbedNormal(wnX, wnY, wnZ, tx * invT, ty * invT, tz * invT, out);
    }
    out.albedoScale = 1 + (0.74 + 0.40 * h - 1) * eff;
    out.roughness = Math.min(1, Math.max(0.02, rough0 + (0.14 - 0.18 * h) * eff));
    return;
  }

  if (cfg.kind === 'turned') {
    const relX = wx - cfg.ox;
    const relY = wy - cfg.oy;
    const relZ = wz - cfg.oz;
    const along = relX * cfg.ax + relY * cfg.ay + relZ * cfg.az;
    const radX = relX - along * cfg.ax;
    const radY = relY - along * cfg.ay;
    const radZ = relZ - along * cfg.az;
    const rDist = Math.sqrt(radX * radX + radY * radY + radZ * radZ);
    const invForeshorten = 1 / Math.max(0.12, Math.abs(viewDotN));
    const grooveScale = Math.max(0.05, cfg.scale);

    // Compute exact foreshortened cycles-per-pixel of the concentric lathe groove phase so curved
    // bezier/revolve slopes band-limit cleanly below Nyquist (zero moire wave aliasing, #6003)
    // while keeping the physical 4-quadrant butterfly anisotropic highlight at 100% strength.
    let gMag = 1;
    let rdx = 0;
    let rdy = 0;
    let rdz = 0;
    if (rDist > 1e-4) {
      const invR = 1 / rDist;
      rdx = radX * invR;
      rdy = radY * invR;
      rdz = radZ * invR;
      // 3D gradient of (rDist + along / 1.4) projected onto the local tangent plane.
      const dfx = rdx + cfg.ax * 0.7142857;
      const dfy = rdy + cfg.ay * 0.7142857;
      const dfz = rdz + cfg.az * 0.7142857;
      const dfDotN = dfx * wnX + dfy * wnY + dfz * wnZ;
      const tgx = dfx - dfDotN * wnX;
      const tgy = dfy - dfDotN * wnY;
      const tgz = dfz - dfDotN * wnZ;
      gMag = Math.max(0.35, Math.sqrt(tgx * tgx + tgy * tgy + tgz * tgz));
    }
    const cyclesPerPx = (gMag * pixelWorldSize * invForeshorten) / grooveScale;
    const atten1 = 1 - smoothstep(0.15, 0.36, cyclesPerPx);
    const atten2 = 1 - smoothstep(0.14, 0.32, cyclesPerPx * 2.3);

    let h0 = 0.5;
    let slope = 0;
    if (atten1 > 1e-4) {
      const phase = 6.2831853 * (rDist / grooveScale + along / (grooveScale * 1.4));
      const groove = 0.5 + 0.5 * Math.cos(phase) * atten1;
      const fineGroove = atten2 > 1e-4 ? 0.5 + 0.5 * Math.cos(phase * 2.3 + 1.1) * atten2 : 0.5;
      h0 = groove * 0.68 + fineGroove * 0.32;
      slope = -Math.sin(phase) * 0.65 * atten1 - (atten2 > 1e-4 ? Math.sin(phase * 2.3 + 1.1) * 0.30 * atten2 : 0);
    }

    if (rDist > 1e-4) {
      if (Math.abs(slope) > 1e-4) {
        // Project radial slope perpendicular to wn for concentric lathe groove normal relief.
        const rDotN = rdx * wnX + rdy * wnY + rdz * wnZ;
        const gx = rdx - rDotN * wnX;
        const gy = rdy - rDotN * wnY;
        const gz = rdz - rDotN * wnZ;
        const gLen = Math.sqrt(gx * gx + gy * gy + gz * gz);
        if (gLen > 1e-5) {
          const bf = (-0.26 * k * slope) / gLen;
          writePerturbedNormal(wnX, wnY, wnZ, gx * bf, gy * bf, gz * bf, out);
        }
      }
      // Circumferential groove tangent T = cross(axis, rad) projected perpendicular to wn -> 4-quadrant butterfly sheen!
      const rawTx = cfg.ay * rdz - cfg.az * rdy;
      const rawTy = cfg.az * rdx - cfg.ax * rdz;
      const rawTz = cfg.ax * rdy - cfg.ay * rdx;
      const tDotN = rawTx * out.nx + rawTy * out.ny + rawTz * out.nz;
      const tx = rawTx - tDotN * out.nx;
      const ty = rawTy - tDotN * out.ny;
      const tz = rawTz - tDotN * out.nz;
      const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tLen > 1e-5) {
        const centerFade = smoothstep(0, Math.max(grooveScale, pixelWorldSize) * 0.45, rDist);
        out.alongX = tx / tLen;
        out.alongY = ty / tLen;
        out.alongZ = tz / tLen;
        out.aniso = 0.86 * k * centerFade;
      }
    }
    out.albedoScale = 1 + (0.84 + 0.28 * h0 - 1) * k;
    out.roughness = Math.min(1, Math.max(0.03, rough0 + (0.04 - 0.08 * h0) * k));
    return;
  }

  if (cfg.kind === 'wood_grain') {
    const s = Math.max(cfg.scale, pixelWorldSize * 0.9);
    const wd = evalWoodGrain(wx, wy, wz, gnX, gnY, gnZ, cfg, s);
    const ring0 = wd.ring;
    const pore0 = wd.pore;
    const e = s * 0.35;
    const h0 = ring0 - pore0 * 0.35;
    const wdu = evalWoodGrain(wx + cfg.ux * e, wy + cfg.uy * e, wz + cfg.uz * e, gnX, gnY, gnZ, cfg, s);
    const du = wdu.ring - wdu.pore * 0.35 - h0;
    const wdv = evalWoodGrain(wx + cfg.vx * e, wy + cfg.vy * e, wz + cfg.vz * e, gnX, gnY, gnZ, cfg, s);
    const dv = wdv.ring - wdv.pore * 0.35 - h0;
    const gx = cfg.ux * du + cfg.vx * dv;
    const gy = cfg.uy * du + cfg.vy * dv;
    const gz = cfg.uz * du + cfg.vz * dv;
    const gDotN = gx * wnX + gy * wnY + gz * wnZ;
    // Adaptive luminance modulation (#6007, #6185):
    // - Medium hardwoods (baseLuma ~0.05) retain rich growth-ring grain contrast.
    // - Light woods (e.g. oak_natural #8c6239, baseLuma ~0.146, tLight -> 1) relax contrast to warm earlywood/latewood bands (#6007).
    // - Very dark oiled woods (e.g. walnut_oiled #381606, baseLuma ~0.014, tDark -> 1) lift the shadow floor (ringLo)
    //   and cap ringSpan/poreDark so deep walnut renders with smooth 2.4-2.8x natural grain instead of 4x+ black/orange zebra stripes (#6185).
    const tLight = smoothstep(0.04, 0.125, baseLuma);
    const tDark = 1 - smoothstep(0.018, 0.045, baseLuma);
    const bf = -(0.18 - 0.08 * tLight - 0.04 * tDark) * k;
    writePerturbedNormal(wnX, wnY, wnZ, (gx - gDotN * wnX) * bf, (gy - gDotN * wnY) * bf, (gz - gDotN * wnZ) * bf, out);
    const ringLo = 0.30 + 0.68 * tLight + 0.56 * tDark;
    const ringSpan = 1.68 - 0.94 * tLight - 0.66 * tDark;
    const ringPow = 0.86 - 0.30 * tLight - 0.22 * tDark;
    const poreDark = 0.48 - 0.34 * tLight - 0.26 * tDark;
    const woodAlb = (ringLo + ringSpan * Math.pow(ring0, ringPow)) * (1 - pore0 * poreDark);
    out.albedoScale = 1 + (woodAlb - 1) * k;
    const roughAmp = 1 - 0.42 * tLight - 0.22 * tDark;
    out.roughness = Math.min(1, Math.max(0.04, rough0 + (0.18 - 0.26 * ring0 + pore0 * 0.20) * roughAmp * k));
    return;
  }

  // Softly prevent sub-pixel finishes from disappearing completely at contact-sheet scale.
  const s = cfg.kind === 'bead_blasted' || cfg.kind === 'leather_grain' || cfg.kind === 'brushed_metal'
    ? Math.max(cfg.scale, pixelWorldSize * 1.45)
    : cfg.scale;
  const qx = wx / s;
  const qy = wy / s;
  const qz = wz / s;
  const plane = dominantPlaneFrame(gnX, gnY, gnZ);
  const pu = plane === 0 ? qy : qx;
  const pv = plane === 2 ? qy : qz;

  const addPlaneBump = (du: number, dv: number, scaleBump: number): void => {
    const f = -scaleBump * k;
    if (plane === 0) writePerturbedNormal(wnX, wnY, wnZ, 0, du * f, dv * f, out);
    else if (plane === 1) writePerturbedNormal(wnX, wnY, wnZ, du * f, 0, dv * f, out);
    else writePerturbedNormal(wnX, wnY, wnZ, du * f, dv * f, 0, out);
  };

  switch (cfg.kind) {
    case 'knurled': {
      // Orient diamond knurl cylindrically around finish axis on curved side walls (matching horizontal/vertical knobs),
      // while keeping triplanar knurl on planar faces.
      const dotA = Math.abs(wnX * cfg.ax + wnY * cfg.ay + wnZ * cfg.az);
      const sideMask = 1 - smoothstep(0.55, 0.85, dotA);
      if (cfg.hasExplicitAxis && sideMask > 1e-4) {
        const relX = wx - cfg.ox;
        const relY = wy - cfg.oy;
        const relZ = wz - cfg.oz;
        const along = relX * cfg.ax + relY * cfg.ay + relZ * cfg.az;
        const radX = relX - along * cfg.ax;
        const radY = relY - along * cfg.ay;
        const radZ = relZ - along * cfg.az;
        const rDist = Math.hypot(radX, radY, radZ);
        if (rDist > 1e-4) {
          const ru = radX * cfg.ux + radY * cfg.uy + radZ * cfg.uz;
          const rv = radX * cfg.vx + radY * cfg.vy + radZ * cfg.vz;
          const theta = Math.atan2(rv, ru);
          const circCount = Math.max(8, Math.round((2 * Math.PI * rDist) / Math.max(s, 0.25)));
          const ku = (theta / (2 * Math.PI)) * circCount;
          const kv = along / Math.max(s, 0.25);
          const e = 0.08;
          const h0 = knurlHeight2D(ku, kv);
          const du = (knurlHeight2D(ku + e, kv) - h0) / e;
          const dv = (knurlHeight2D(ku, kv + e) - h0) / e;
          const tx = cfg.ay * wnZ - cfg.az * wnY;
          const ty = cfg.az * wnX - cfg.ax * wnZ;
          const tz = cfg.ax * wnY - cfg.ay * wnX;
          const tLen = Math.hypot(tx, ty, tz);
          const eff = k * sideMask;
          if (tLen > 1e-6) {
            const invT = (-0.48 * eff * du) / tLen;
            const aDotN = cfg.ax * wnX + cfg.ay * wnY + cfg.az * wnZ;
            const axT = cfg.ax - aDotN * wnX;
            const ayT = cfg.ay - aDotN * wnY;
            const azT = cfg.az - aDotN * wnZ;
            const aLen = Math.hypot(axT, ayT, azT);
            const invA = aLen > 1e-6 ? (-0.48 * eff * dv) / aLen : 0;
            writePerturbedNormal(wnX, wnY, wnZ, tx * invT + axT * invA, ty * invT + ayT * invA, tz * invT + azT * invA, out);
          }
          out.albedoScale = 1 + (0.78 + 0.34 * h0 - 1) * eff;
          out.roughness = Math.min(1, Math.max(0.02, rough0 + (0.04 + (1 - h0) * 0.14) * eff));
          return;
        }
      }
      const e = 0.08;
      const h0 = knurlHeight2D(pu, pv);
      const du = (knurlHeight2D(pu + e, pv) - h0) / e;
      const dv = (knurlHeight2D(pu, pv + e) - h0) / e;
      addPlaneBump(du, dv, 0.48);
      out.albedoScale = 1 + (0.78 + 0.34 * h0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.02, rough0 + (0.04 + (1 - h0) * 0.14) * k));
      return;
    }
    case 'brushed_metal': {
      let h0: number;
      if (cfg.hasExplicitAxis) {
        const along = wx * cfg.ax + wy * cfg.ay + wz * cfg.az;
        const cu = wx * cfg.ux + wy * cfg.uy + wz * cfg.uz;
        const cv = wx * cfg.vx + wy * cfg.vy + wz * cfg.vz;
        const sa = s;
        const g1 = vnoise3((along / sa) * 0.06, (cu / sa) * 2.6, (cv / sa) * 2.6 + 1.7);
        const g2 = vnoise3((along / sa) * 0.03, (cu / sa) * 6.0, (cv / sa) * 6.0 + 4.9);
        h0 = g1 * 0.6 + g2 * 0.4;
        const du = (vnoise3((along / sa) * 0.06, ((cu + 0.22 * sa) / sa) * 2.6, (cv / sa) * 2.6 + 1.7) - g1) * 0.9;
        const dv = (vnoise3((along / sa) * 0.06, (cu / sa) * 2.6, ((cv + 0.22 * sa) / sa) * 2.6 + 1.7) - g1) * 0.9;
        const gx = cfg.ux * du + cfg.vx * dv;
        const gy = cfg.uy * du + cfg.vy * dv;
        const gz = cfg.uz * du + cfg.vz * dv;
        const gDotN = gx * wnX + gy * wnY + gz * wnZ;
        const bf = -0.36 * k;
        writePerturbedNormal(wnX, wnY, wnZ, (gx - gDotN * wnX) * bf, (gy - gDotN * wnY) * bf, (gz - gDotN * wnZ) * bf, out);
        // Set anisotropic brush tangent along finish axis projected onto tangent plane.
        const aDotN = cfg.ax * out.nx + cfg.ay * out.ny + cfg.az * out.nz;
        const tx = cfg.ax - aDotN * out.nx;
        const ty = cfg.ay - aDotN * out.ny;
        const tz = cfg.az - aDotN * out.nz;
        const tLen = Math.hypot(tx, ty, tz);
        if (tLen > 1e-4) {
          out.alongX = tx / tLen;
          out.alongY = ty / tLen;
          out.alongZ = tz / tLen;
          out.aniso = 0.56 * k;
        }
      } else {
        const g1 = vnoise3(pu * 0.055, pv * 3.0, 1.3 + plane * 2.1);
        const g2 = vnoise3(pu * 0.03, pv * 6.8, 4.7 + plane * 1.9);
        h0 = g1 * 0.6 + g2 * 0.4;
        const dv = (vnoise3(pu * 0.055, (pv + 0.12) * 3.0, 1.3 + plane * 2.1) - g1) / 0.12;
        addPlaneBump(0, dv, 0.22);
      }
      out.albedoScale = 1 + (0.87 + 0.24 * h0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.02, rough0 + (-0.05 + 0.18 * (1 - h0)) * k));
      return;
    }
    case 'leather_grain': {
      const e = 0.14;
      const c0 = leatherHeight2D(pu, pv);
      const h0 = c0.h;
      const crev0 = c0.crevice;
      const du = (leatherHeight2D(pu + e, pv).h - h0) / e;
      const dv = (leatherHeight2D(pu, pv + e).h - h0) / e;
      addPlaneBump(du, dv, 0.34);
      const shade = 0.90 + 0.15 * clamp01(h0 * 0.6 + crev0 * 0.4);
      out.albedoScale = 1 + (shade - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.12 - 0.14 * h0) * k));
      return;
    }
    case 'bead_blasted': {
      // Fine isotropic 2-octave rotated micro-bead grain with dark-anodized micro-facet contrast (#5856)
      // while keeping light bead-blasted aluminum smooth and noise-free.
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return;
      const safeBaseLuma = Number.isFinite(baseLuma) ? baseLuma : 0.25;
      const sFine = Math.max(cfg.scale * 0.92, pixelWorldSize * 1.15);
      const invB = 1 / sFine;
      const bx = wx * invB;
      const by = wy * invB;
      const bz = wz * invB;
      const g1 = vnoise3(bx, by, bz);
      const rx = (0.76 * bx - 0.48 * by + 0.44 * bz) * 2.15 + 7.3;
      const ry = (0.56 * bx + 0.80 * by - 0.22 * bz) * 2.15 + 13.1;
      const rz = (-0.33 * bx + 0.36 * by + 0.87 * bz) * 2.15 + 4.7;
      const g2 = vnoise3(rx, ry, rz);
      const h0 = g1 * 0.56 + g2 * 0.44;
      const sparkle = Math.pow(clamp01(g2), 2.6);
      const darkBoost = 1 - smoothstep(0.04, 0.24, safeBaseLuma);

      const e = 0.22;
      const g1x = (vnoise3(bx + e, by, bz) - g1) / e;
      const g1y = (vnoise3(bx, by + e, bz) - g1) / e;
      const g1z = (vnoise3(bx, by, bz + e) - g1) / e;
      const dfx = (vnoise3(rx + e, ry, rz) - g2) / e;
      const dfy = (vnoise3(rx, ry + e, rz) - g2) / e;
      const dfz = (vnoise3(rx, ry, rz + e) - g2) / e;
      const gx = g1x * 0.56 + (0.76 * dfx + 0.56 * dfy - 0.33 * dfz) * 0.44;
      const gy = g1y * 0.56 + (-0.48 * dfx + 0.80 * dfy + 0.36 * dfz) * 0.44;
      const gz = g1z * 0.56 + (0.44 * dfx - 0.22 * dfy + 0.87 * dfz) * 0.44;
      const dotG = gx * wnX + gy * wnY + gz * wnZ;
      const bf = -(0.24 + 0.36 * darkBoost) * k;
      writePerturbedNormal(wnX, wnY, wnZ, (gx - dotG * wnX) * bf, (gy - dotG * wnY) * bf, (gz - dotG * wnZ) * bf, out);

      const albLo = 0.92 - 0.18 * darkBoost;
      const albSpan = 0.16 + 0.42 * darkBoost;
      const albMod = albLo + albSpan * h0 + sparkle * 0.34 * darkBoost;
      out.albedoScale = 1 + (albMod - 1) * k;
      out.roughness = Math.min(0.96, Math.max(0.12, rough0 + (0.03 + (0.5 - h0) * (0.12 + 0.20 * darkBoost) - sparkle * 0.20 * darkBoost) * k));
      return;
    }
    case 'carbon_weave': {
      // Fine 3K 2x2 twill carbon fiber with seamless curved cylindrical wrap or smooth C5 triplanar blending (#6090)
      // and foreshortening-aware AA + dark-centered tow modulation (#6013).
      const towScale = Math.max(0.20, cfg.scale * 0.56);
      const invTow = 1 / towScale;
      const surfaceStep = pixelWorldSize / Math.max(0.12, Math.abs(viewDotN));
      const aa = 1 - smoothstep(0.45, 1.15, surfaceStep / towScale);
      const effK = k * aa;
      if (effK <= 1e-4) {
        out.albedoScale = 1 - 0.14 * k;
        out.roughness = Math.min(1, Math.max(0.08, rough0 + 0.04 * k));
        return;
      }
      const e = 0.12;
      let albBlend = 0;
      let warpBlend = 0;
      let gx = 0;
      let gy = 0;
      let gz = 0;

      if (cfg.wrapRadius > 1e-4) {
        // Principal-axis cylindrical arc-length wrap on curved side walls + smooth blend to planar end-caps.
        const relX = wx - cfg.ox;
        const relY = wy - cfg.oy;
        const relZ = wz - cfg.oz;
        const along = relX * cfg.ax + relY * cfg.ay + relZ * cfg.az;
        const radX = relX - along * cfg.ax;
        const radY = relY - along * cfg.ay;
        const radZ = relZ - along * cfg.az;
        const ru = radX * cfg.ux + radY * cfg.uy + radZ * cfg.uz;
        const rv = radX * cfg.vx + radY * cfg.vy + radZ * cfg.vz;
        const rDist = Math.hypot(ru, rv);
        const dotA = Math.abs(wnX * cfg.ax + wnY * cfg.ay + wnZ * cfg.az);
        const capW = rDist > 1e-4 ? smoothstep(0.55, 0.85, dotA) : 1;
        const sideW = 1 - capW;

        if (sideW > 1e-4) {
          const circTows = 4 * Math.max(4, Math.round((2 * Math.PI * cfg.wrapRadius) / (4 * towScale)));
          const theta = Math.atan2(rv, ru);
          const uCyl = (theta / (2 * Math.PI)) * circTows;
          const vCyl = along * invTow;
          const c0 = twillHeight2D(uCyl, vCyl);
          const h0 = c0.h;
          const alb0 = c0.albedo;
          const warp0 = c0.isWarp;
          const du = (twillHeight2D(uCyl + e, vCyl).h - h0) / e;
          const dv = (twillHeight2D(uCyl, vCyl + e).h - h0) / e;
          albBlend += alb0 * sideW;
          warpBlend += warp0 * sideW;

          const rawTx = cfg.ay * radZ - cfg.az * radY;
          const rawTy = cfg.az * radX - cfg.ax * radZ;
          const rawTz = cfg.ax * radY - cfg.ay * radX;
          const tDotN = rawTx * wnX + rawTy * wnY + rawTz * wnZ;
          const tx = rawTx - tDotN * wnX;
          const ty = rawTy - tDotN * wnY;
          const tz = rawTz - tDotN * wnZ;
          const tLen = Math.hypot(tx, ty, tz);
          if (tLen > 1e-5) {
            const invT = (du * sideW) / tLen;
            gx += tx * invT;
            gy += ty * invT;
            gz += tz * invT;
          }

          const aDotN = cfg.ax * wnX + cfg.ay * wnY + cfg.az * wnZ;
          const axT = cfg.ax - aDotN * wnX;
          const ayT = cfg.ay - aDotN * wnY;
          const azT = cfg.az - aDotN * wnZ;
          const aLen = Math.hypot(axT, ayT, azT);
          if (aLen > 1e-5) {
            const invA = (dv * sideW) / aLen;
            gx += axT * invA;
            gy += ayT * invA;
            gz += azT * invA;
          }
        }
        if (capW > 1e-4) {
          const uCap = ru * invTow;
          const vCap = rv * invTow;
          const c0 = twillHeight2D(uCap, vCap);
          const h0 = c0.h;
          const alb0 = c0.albedo;
          const warp0 = c0.isWarp;
          const du = (twillHeight2D(uCap + e, vCap).h - h0) / e;
          const dv = (twillHeight2D(uCap, vCap + e).h - h0) / e;
          albBlend += alb0 * capW;
          warpBlend += warp0 * capW;
          gx += (cfg.ux * du + cfg.vx * dv) * capW;
          gy += (cfg.uy * du + cfg.vy * dv) * capW;
          gz += (cfg.uz * du + cfg.vz * dv) * capW;
        }
      } else {
        // Smooth C5 triplanar (nx^2, ny^2, nz^2)^3 weighted blend using smooth vertex normals (zero +/-45 deg hard seam).
        const nx2 = wnX * wnX;
        const ny2 = wnY * wnY;
        const nz2 = wnZ * wnZ;
        let wxW = nx2 * nx2 * nx2;
        let wyW = ny2 * ny2 * ny2;
        let wzW = nz2 * nz2 * nz2;
        const wSum = wxW + wyW + wzW;
        if (!(wSum > 1e-12)) return;
        const invW = 1 / wSum;
        wxW *= invW;
        wyW *= invW;
        wzW *= invW;

        if (wxW > 1e-3) {
          const sgnX = wnX >= 0 ? 1 : -1;
          const cu = sgnX * wy * invTow;
          const cv = wz * invTow;
          const c0 = twillHeight2D(cu, cv);
          const h0 = c0.h;
          const alb0 = c0.albedo;
          const warp0 = c0.isWarp;
          const du = (twillHeight2D(cu + e, cv).h - h0) / e;
          const dv = (twillHeight2D(cu, cv + e).h - h0) / e;
          albBlend += alb0 * wxW;
          warpBlend += warp0 * wxW;
          gy += sgnX * du * wxW;
          gz += dv * wxW;
        }
        if (wyW > 1e-3) {
          const sgnY = wnY >= 0 ? 1 : -1;
          const cu = -sgnY * wx * invTow;
          const cv = wz * invTow;
          const c0 = twillHeight2D(cu, cv);
          const h0 = c0.h;
          const alb0 = c0.albedo;
          const warp0 = c0.isWarp;
          const du = (twillHeight2D(cu + e, cv).h - h0) / e;
          const dv = (twillHeight2D(cu, cv + e).h - h0) / e;
          albBlend += alb0 * wyW;
          warpBlend += warp0 * wyW;
          gx += -sgnY * du * wyW;
          gz += dv * wyW;
        }
        if (wzW > 1e-3) {
          const sgnZ = wnZ >= 0 ? 1 : -1;
          const cu = wx * invTow;
          const cv = sgnZ * wy * invTow;
          const c0 = twillHeight2D(cu, cv);
          const h0 = c0.h;
          const alb0 = c0.albedo;
          const warp0 = c0.isWarp;
          const du = (twillHeight2D(cu + e, cv).h - h0) / e;
          const dv = (twillHeight2D(cu, cv + e).h - h0) / e;
          albBlend += alb0 * wzW;
          warpBlend += warp0 * wzW;
          gx += du * wzW;
          gy += sgnZ * dv * wzW;
        }
      }

      const gDotN = gx * wnX + gy * wnY + gz * wnZ;
      const bf = -0.14 * aa * k;
      writePerturbedNormal(wnX, wnY, wnZ, (gx - gDotN * wnX) * bf, (gy - gDotN * wnY) * bf, (gz - gDotN * wnZ) * bf, out);
      out.albedoScale = 1 + (albBlend - 1) * effK - 0.14 * k * (1 - aa);
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (-0.03 * warpBlend + 0.12 * (1 - warpBlend)) * effK + 0.04 * k * (1 - aa)));
      return;
    }
    case 'cast_grain': {
      // Fine isotropic 3D rotated-octave sand-cast micro-grain without coarse black/white blotches or curved stretching (#6036).
      const sFine = Math.max(0.06, cfg.scale * 0.30);
      const sMid = Math.max(0.15, cfg.scale * 0.65);
      const surfaceStep = pixelWorldSize / Math.max(0.22, Math.abs(viewDotN));
      const aaFine = 1 - smoothstep(0.75, 1.85, surfaceStep / sFine);
      const aaMid = 1 - smoothstep(0.90, 2.20, surfaceStep / sMid);
      const invF = 1 / sFine;
      const invM = 1 / sMid;
      // Rotate fine octave by an orthonormal 3D matrix so curved arches show zero axis-aligned lattice stretching.
      const fx = (0.76 * wx - 0.48 * wy + 0.44 * wz) * invF + 3.1;
      const fy = (0.56 * wx + 0.80 * wy - 0.22 * wz) * invF - 1.9;
      const fz = (-0.33 * wx + 0.36 * wy + 0.87 * wz) * invF + 5.7;
      const mx = wx * invM + 2.3;
      const my = wy * invM - 4.1;
      const mz = wz * invM + 1.7;
      const gFine = aaFine > 1e-4 ? vnoise3(fx, fy, fz) : 0.5;
      const gFine2 = aaFine > 0.2 ? vnoise3(fx * 2.07 + 9.4, fy * 2.07 + 3.2, fz * 2.07 + 6.8) : 0.5;
      const gMid = aaMid > 1e-4 ? vnoise3(mx, my, mz) : 0.5;
      const hFine = gFine * 0.64 + gFine2 * 0.36;
      const h0 = 0.5 + (hFine - 0.5) * 0.68 * aaFine + (gMid - 0.5) * 0.32 * aaMid;
      const e = 0.22;
      let gx = 0;
      let gy = 0;
      let gz = 0;
      if (aaFine > 1e-4) {
        const dfx = (vnoise3(fx + e, fy, fz) - gFine) / e;
        const dfy = (vnoise3(fx, fy + e, fz) - gFine) / e;
        const dfz = (vnoise3(fx, fy, fz + e) - gFine) / e;
        // Map fine gradient back to world space via transpose of the rotation matrix.
        gx += (0.76 * dfx + 0.56 * dfy - 0.33 * dfz) * 0.72 * aaFine;
        gy += (-0.48 * dfx + 0.80 * dfy + 0.36 * dfz) * 0.72 * aaFine;
        gz += (0.44 * dfx - 0.22 * dfy + 0.87 * dfz) * 0.72 * aaFine;
      }
      if (aaMid > 1e-4) {
        gx += ((vnoise3(mx + e, my, mz) - gMid) / e) * 0.28 * aaMid;
        gy += ((vnoise3(mx, my + e, mz) - gMid) / e) * 0.28 * aaMid;
        gz += ((vnoise3(mx, my, mz + e) - gMid) / e) * 0.28 * aaMid;
      }
      const dotG = gx * wnX + gy * wnY + gz * wnZ;
      const bf = -0.22 * k;
      writePerturbedNormal(wnX, wnY, wnZ, (gx - dotG * wnX) * bf, (gy - dotG * wnY) * bf, (gz - dotG * wnZ) * bf, out);
      out.albedoScale = 1 + (h0 - 0.5) * 0.17 * k;
      out.roughness = Math.min(0.92, Math.max(0.24, rough0 + (0.04 + (0.5 - h0) * 0.11) * k));
      return;
    }
    case 'wire_mesh': {
      const e = 0.08;
      const m0 = wireMesh2D(pu, pv);
      const h0 = m0.h;
      const alb0 = m0.albedo;
      const du = (wireMesh2D(pu + e, pv).h - h0) / e;
      const dv = (wireMesh2D(pu, pv + e).h - h0) / e;
      addPlaneBump(du, dv, 0.42);
      out.albedoScale = 1 + (alb0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.28 - 0.30 * h0) * k));
      return;
    }
  }
}
