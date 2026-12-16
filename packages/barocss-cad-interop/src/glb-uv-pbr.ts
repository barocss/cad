/**
 * Pure face-level UV unwrapping, deterministic shelf atlas packing, exact distortion/overlap
 * quality analysis, and glTF 2.0 PBR material mapping for BaroCSS CAD GLB exports (#4066).
 *
 * Keeps standard normalized `TEXCOORD_0` texture UVs strictly separate from `_CAD_UV`
 * (raw native surface parameters) while preserving `_CAD_UV` and `COLOR_0` across seam splits.
 */

export type GlbVec3 = readonly [number, number, number];
export type GlbRgba = readonly [number, number, number, number];
export type GlbRgb = readonly [number, number, number];

export type GlbUvFaceHint = {
  readonly kind?: 'plane' | 'curved';
  readonly exact?:
    | { readonly kind: 'plane'; readonly o: GlbVec3; readonly n: GlbVec3 }
    | { readonly kind: 'cylinder'; readonly c: GlbVec3; readonly a: GlbVec3; readonly r: number; readonly out?: 1 | -1 };
};

export interface GlbUvUnwrapInput {
  readonly positions: ArrayLike<number>;
  readonly normals?: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** Optional per-vertex face index (`DisplayMesh.faceOfVertex`) for face-aligned UV charts. */
  readonly faceOfVertex?: ArrayLike<number>;
  /** Optional per-face analytic geometry hints (`DisplayMesh.faces`) enabling exact cylindrical unfolding. */
  readonly faceHints?: readonly GlbUvFaceHint[];
  /** Optional native CAD surface parameters (`_CAD_UV`, 2 floats per vertex) preserved across seam splits. */
  readonly cadUv?: ArrayLike<number>;
  /** Optional per-vertex linear RGBA colors (`COLOR_0`, 4 floats per vertex) preserved across seam splits. */
  readonly vertexColors?: ArrayLike<number>;
  /** Optional per-triangle linear RGBA colors (4 floats per triangle) baked into `COLOR_0` with clean seam splits. */
  readonly triangleColors?: ArrayLike<number>;
  /** UV atlas gutter margin in normalized [0, 0.05] UV units (default 0.005). */
  readonly padding?: number;
  /** Maximum normal deviation (degrees, default 45) within a non-cylindrical chart before splitting. */
  readonly maxChartAngleDeg?: number;
}

export interface GlbUvReport {
  readonly schema: 'barocss-glb-uv-report';
  readonly version: 1;
  readonly chartCount: number;
  readonly triangleCount: number;
  readonly vertexCountBeforeSplit: number;
  readonly vertexCountAfterSplit: number;
  readonly seamSplitCount: number;
  readonly atlasCoverage: number;
  readonly meanStretchDistortion: number;
  readonly maxStretchDistortion: number;
  readonly maxAreaDistortion: number;
  readonly flippedTriangleCount: number;
  readonly overlappingTrianglePairs: number;
  readonly hasOverlap: boolean;
}

export interface GlbUvAtlasResult {
  readonly positions: Float32Array;
  /** Exact unrounded Float64 seam-split positions (avoids double Float32 rounding when rescaling units, #4066). */
  readonly positions64: Float64Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly uvMin: readonly [number, number];
  readonly uvMax: readonly [number, number];
  readonly cadUvs?: Float32Array;
  readonly vertexColors?: Float32Array;
  readonly indices: Uint32Array;
  readonly report: GlbUvReport;
}

export type GlbAlphaMode = 'OPAQUE' | 'MASK' | 'BLEND';

export interface GlbPbrMaterialInput {
  readonly name?: string;
  /** Hex sRGB color (`#RRGGBB` or `#RGB`), converted to linear RGB per glTF 2.0 §3.9.1. */
  readonly color?: string;
  /** Explicit linear RGBA `baseColorFactor` (takes precedence over `color` when finite). */
  readonly baseColorFactor?: GlbRgba;
  /** Metallic factor in [0, 1] (alias for `metallicFactor`). */
  readonly metallic?: number;
  readonly metallicFactor?: number;
  /** Roughness factor in [0, 1] (alias for `roughnessFactor`). */
  readonly roughness?: number;
  readonly roughnessFactor?: number;
  /** Surface opacity in [0, 1]; values `< 1` enable `alphaMode: 'BLEND'` unless `alphaMode` is overridden. */
  readonly opacity?: number;
  readonly alphaMode?: GlbAlphaMode;
  readonly alphaCutoff?: number;
  /** Optional hex sRGB emissive color, converted to linear RGB. */
  readonly emissiveColor?: string;
  /** Explicit linear RGB `emissiveFactor`. */
  readonly emissiveFactor?: GlbRgb;
  readonly doubleSided?: boolean;
}

export interface GlbPbrMaterialOutput {
  readonly name: string;
  readonly pbrMetallicRoughness: {
    readonly baseColorFactor: [number, number, number, number];
    readonly metallicFactor: number;
    readonly roughnessFactor: number;
  };
  readonly doubleSided?: boolean;
  readonly alphaMode?: GlbAlphaMode;
  readonly alphaCutoff?: number;
  readonly emissiveFactor?: [number, number, number];
}

export const DEFAULT_INTEROP_GLB_MATERIAL: GlbPbrMaterialOutput = Object.freeze({
  name: 'CAD preview',
  doubleSided: true,
  pbrMetallicRoughness: Object.freeze({
    baseColorFactor: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
    metallicFactor: 0,
    roughnessFactor: 1,
  }),
});

export const DEFAULT_STUDIO_GLB_MATERIAL: GlbPbrMaterialOutput = Object.freeze({
  name: 'CAD body',
  pbrMetallicRoughness: Object.freeze({
    baseColorFactor: [0.72, 0.75, 0.79, 1] as [number, number, number, number],
    metallicFactor: 0.2,
    roughnessFactor: 0.55,
  }),
});

const EPS = 1e-12;
const SAT_EPS = 1e-7;

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 1 ? 1 : v;
}

/** Exact IEC 61966-2-1 sRGB channel `[0, 1]` → linear light `[0, 1]` (glTF 2.0 §3.9.1). */
export function srgbChannelToLinear(c: number): number {
  const s = clamp01(Number.isFinite(c) ? c : 0);
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Parse `#RRGGBB` or `#RGB` sRGB hex into glTF 2.0 linear RGBA. */
export function hexToLinearRgba(hex: string | undefined, alpha = 1): [number, number, number, number] | null {
  if (typeof hex !== 'string') return null;
  const cleaned = hex.trim().replace(/^#/, '');
  let r8: number;
  let g8: number;
  let b8: number;
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    r8 = parseInt(cleaned.slice(0, 2), 16);
    g8 = parseInt(cleaned.slice(2, 4), 16);
    b8 = parseInt(cleaned.slice(4, 6), 16);
  } else if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    r8 = parseInt(cleaned[0] + cleaned[0], 16);
    g8 = parseInt(cleaned[1] + cleaned[1], 16);
    b8 = parseInt(cleaned[2] + cleaned[2], 16);
  } else {
    return null;
  }
  const a = clamp01(Number.isFinite(alpha) ? alpha : 1);
  return [
    srgbChannelToLinear(r8 / 255),
    srgbChannelToLinear(g8 / 255),
    srgbChannelToLinear(b8 / 255),
    a,
  ];
}

function isFiniteTuple(arr: unknown, len: number): arr is readonly number[] {
  return Array.isArray(arr) && arr.length === len && arr.every(v => typeof v === 'number' && Number.isFinite(v));
}

function hasAnyMaterialField(spec: GlbPbrMaterialInput | null | undefined): boolean {
  if (!spec || typeof spec !== 'object') return false;
  return (
    spec.color !== undefined
    || spec.baseColorFactor !== undefined
    || spec.metallic !== undefined
    || spec.metallicFactor !== undefined
    || spec.roughness !== undefined
    || spec.roughnessFactor !== undefined
    || spec.opacity !== undefined
    || spec.alphaMode !== undefined
    || spec.alphaCutoff !== undefined
    || spec.emissiveColor !== undefined
    || spec.emissiveFactor !== undefined
    || spec.doubleSided !== undefined
  );
}

/**
 * Resolve a glTF 2.0 `material` entry from optional document PBR parameters.
 * When `spec` is absent or specifies no material fields, preserves `fallback` unchanged.
 */
export function resolveGlbPbrMaterial(
  spec: GlbPbrMaterialInput | null | undefined,
  fallback: GlbPbrMaterialOutput = DEFAULT_INTEROP_GLB_MATERIAL,
  defaultName?: string,
): GlbPbrMaterialOutput {
  if (!spec || !hasAnyMaterialField(spec)) {
    return {
      name: spec?.name ?? defaultName ?? fallback.name,
      ...(fallback.doubleSided !== undefined ? { doubleSided: fallback.doubleSided } : {}),
      ...(fallback.alphaMode !== undefined ? { alphaMode: fallback.alphaMode } : {}),
      ...(fallback.alphaCutoff !== undefined ? { alphaCutoff: fallback.alphaCutoff } : {}),
      ...(fallback.emissiveFactor ? { emissiveFactor: [...fallback.emissiveFactor] as [number, number, number] } : {}),
      pbrMetallicRoughness: {
        baseColorFactor: [...fallback.pbrMetallicRoughness.baseColorFactor] as [number, number, number, number],
        metallicFactor: fallback.pbrMetallicRoughness.metallicFactor,
        roughnessFactor: fallback.pbrMetallicRoughness.roughnessFactor,
      },
    };
  }

  let baseColor: [number, number, number, number] = [
    ...fallback.pbrMetallicRoughness.baseColorFactor,
  ] as [number, number, number, number];

  if (isFiniteTuple(spec.baseColorFactor, 4)) {
    baseColor = [
      clamp01(spec.baseColorFactor[0]),
      clamp01(spec.baseColorFactor[1]),
      clamp01(spec.baseColorFactor[2]),
      clamp01(spec.baseColorFactor[3]),
    ];
  } else if (spec.color !== undefined) {
    const parsed = hexToLinearRgba(spec.color, baseColor[3]);
    if (parsed) baseColor = parsed;
  }

  if (typeof spec.opacity === 'number' && Number.isFinite(spec.opacity)) {
    baseColor = [baseColor[0], baseColor[1], baseColor[2], clamp01(spec.opacity)];
  }

  const rawMetallic = spec.metallicFactor ?? spec.metallic;
  const metallicFactor = typeof rawMetallic === 'number' && Number.isFinite(rawMetallic)
    ? clamp01(rawMetallic)
    : fallback.pbrMetallicRoughness.metallicFactor;

  const rawRoughness = spec.roughnessFactor ?? spec.roughness;
  const roughnessFactor = typeof rawRoughness === 'number' && Number.isFinite(rawRoughness)
    ? clamp01(rawRoughness)
    : fallback.pbrMetallicRoughness.roughnessFactor;

  let alphaMode: GlbAlphaMode | undefined = spec.alphaMode;
  let alphaCutoff: number | undefined;
  if (alphaMode === 'MASK') {
    const rawCut = spec.alphaCutoff;
    alphaCutoff = typeof rawCut === 'number' && Number.isFinite(rawCut) ? clamp01(rawCut) : 0.5;
  } else if (alphaMode === undefined && baseColor[3] < 1 - 1e-4) {
    alphaMode = 'BLEND';
  } else if (alphaMode === 'OPAQUE') {
    alphaMode = undefined;
  }

  let emissiveFactor: [number, number, number] | undefined;
  if (isFiniteTuple(spec.emissiveFactor, 3)) {
    emissiveFactor = [
      clamp01(spec.emissiveFactor[0]),
      clamp01(spec.emissiveFactor[1]),
      clamp01(spec.emissiveFactor[2]),
    ];
  } else if (spec.emissiveColor !== undefined) {
    const parsedEmissive = hexToLinearRgba(spec.emissiveColor, 1);
    if (parsedEmissive) {
      emissiveFactor = [parsedEmissive[0], parsedEmissive[1], parsedEmissive[2]];
    }
  }

  const doubleSided = spec.doubleSided ?? fallback.doubleSided;

  return {
    name: spec.name ?? defaultName ?? fallback.name,
    pbrMetallicRoughness: {
      baseColorFactor: baseColor,
      metallicFactor,
      roughnessFactor,
    },
    ...(doubleSided !== undefined ? { doubleSided } : {}),
    ...(alphaMode ? { alphaMode } : {}),
    ...(alphaCutoff !== undefined ? { alphaCutoff } : {}),
    ...(emissiveFactor ? { emissiveFactor } : {}),
  };
}

// ---------------------------------------------------------------------------
// Vector math helpers
// ---------------------------------------------------------------------------

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= EPS) return [0, 0, 1];
  return [x / len, y / len, z / len];
}

function cross3(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): [number, number, number] {
  return [
    ay * bz - az * by,
    az * bx - ax * bz,
    ax * by - ay * bx,
  ];
}

function orthoBasisFromNormal(
  nx: number, ny: number, nz: number,
  preferredU?: readonly [number, number, number] | null,
): { u: [number, number, number]; v: [number, number, number] } {
  let ux = 0, uy = 0, uz = 0;
  if (preferredU) {
    const d = preferredU[0] * nx + preferredU[1] * ny + preferredU[2] * nz;
    const px = preferredU[0] - d * nx;
    const py = preferredU[1] - d * ny;
    const pz = preferredU[2] - d * nz;
    const plen = Math.hypot(px, py, pz);
    if (Number.isFinite(plen) && plen > 1e-8) {
      ux = px / plen;
      uy = py / plen;
      uz = pz / plen;
    }
  }
  if (ux === 0 && uy === 0 && uz === 0) {
    const rx = Math.abs(nz) < 0.9 ? 0 : 1;
    const ry = 0;
    const rz = Math.abs(nz) < 0.9 ? 1 : 0;
    const [cx, cy, cz] = cross3(rx, ry, rz, nx, ny, nz);
    [ux, uy, uz] = normalize3(cx, cy, cz);
  }
  const [vx, vy, vz] = normalize3(...cross3(nx, ny, nz, ux, uy, uz));
  return { u: [ux, uy, uz], v: [vx, vy, vz] };
}

// ---------------------------------------------------------------------------
// Exact 2D triangle-triangle overlap (Separating Axis Theorem, strict interior)
// ---------------------------------------------------------------------------

function satSeparated(
  ax: number, ay: number,
  a0x: number, a0y: number, a1x: number, a1y: number, a2x: number, a2y: number,
  b0x: number, b0y: number, b1x: number, b1y: number, b2x: number, b2y: number,
): boolean {
  const len = Math.hypot(ax, ay);
  if (!(len > EPS)) return false;
  const nx = ax / len;
  const ny = ay / len;

  const pa0 = a0x * nx + a0y * ny;
  const pa1 = a1x * nx + a1y * ny;
  const pa2 = a2x * nx + a2y * ny;
  const minA = Math.min(pa0, pa1, pa2);
  const maxA = Math.max(pa0, pa1, pa2);

  const pb0 = b0x * nx + b0y * ny;
  const pb1 = b1x * nx + b1y * ny;
  const pb2 = b2x * nx + b2y * ny;
  const minB = Math.min(pb0, pb1, pb2);
  const maxB = Math.max(pb0, pb1, pb2);

  return maxA <= minB + SAT_EPS || maxB <= minA + SAT_EPS;
}

function trianglesOverlapStrict2D(
  a0x: number, a0y: number, a1x: number, a1y: number, a2x: number, a2y: number,
  b0x: number, b0y: number, b1x: number, b1y: number, b2x: number, b2y: number,
): boolean {
  const areaA = Math.abs((a1x - a0x) * (a2y - a0y) - (a1y - a0y) * (a2x - a0x));
  const areaB = Math.abs((b1x - b0x) * (b2y - b0y) - (b1y - b0y) * (b2x - b0x));
  if (!(areaA > 1e-14 && areaB > 1e-14)) return false;

  // Test the 3 edge normals of triangle A and 3 edge normals of triangle B.
  if (satSeparated(-(a1y - a0y), a1x - a0x, a0x, a0y, a1x, a1y, a2x, a2y, b0x, b0y, b1x, b1y, b2x, b2y)) return false;
  if (satSeparated(-(a2y - a1y), a2x - a1x, a0x, a0y, a1x, a1y, a2x, a2y, b0x, b0y, b1x, b1y, b2x, b2y)) return false;
  if (satSeparated(-(a0y - a2y), a0x - a2x, a0x, a0y, a1x, a1y, a2x, a2y, b0x, b0y, b1x, b1y, b2x, b2y)) return false;
  if (satSeparated(-(b1y - b0y), b1x - b0x, a0x, a0y, a1x, a1y, a2x, a2y, b0x, b0y, b1x, b1y, b2x, b2y)) return false;
  if (satSeparated(-(b2y - b1y), b2x - b1x, a0x, a0y, a1x, a1y, a2x, a2y, b0x, b0y, b1x, b1y, b2x, b2y)) return false;
  if (satSeparated(-(b0y - b2y), b0x - b2x, a0x, a0y, a1x, a1y, a2x, a2y, b0x, b0y, b1x, b1y, b2x, b2y)) return false;
  return true;
}

function countOverlappingUvTrianglePairs(uvs: ArrayLike<number>, indices: ArrayLike<number>): number {
  const triCount = Math.floor(indices.length / 3);
  if (triCount < 2) return 0;

  const minU = new Float64Array(triCount);
  const maxU = new Float64Array(triCount);
  const minV = new Float64Array(triCount);
  const maxV = new Float64Array(triCount);
  let gMinU = Infinity, gMaxU = -Infinity, gMinV = Infinity, gMaxV = -Infinity;

  for (let t = 0; t < triCount; t++) {
    const i0 = Number(indices[t * 3]) * 2;
    const i1 = Number(indices[t * 3 + 1]) * 2;
    const i2 = Number(indices[t * 3 + 2]) * 2;
    const u0 = Number(uvs[i0]), v0 = Number(uvs[i0 + 1]);
    const u1 = Number(uvs[i1]), v1 = Number(uvs[i1 + 1]);
    const u2 = Number(uvs[i2]), v2 = Number(uvs[i2 + 1]);
    const loU = Math.min(u0, u1, u2);
    const hiU = Math.max(u0, u1, u2);
    const loV = Math.min(v0, v1, v2);
    const hiV = Math.max(v0, v1, v2);
    minU[t] = loU;
    maxU[t] = hiU;
    minV[t] = loV;
    maxV[t] = hiV;
    if (loU < gMinU) gMinU = loU;
    if (hiU > gMaxU) gMaxU = hiU;
    if (loV < gMinV) gMinV = loV;
    if (hiV > gMaxV) gMaxV = hiV;
  }

  const spanU = Math.max(1e-9, gMaxU - gMinU);
  const spanV = Math.max(1e-9, gMaxV - gMinV);
  const gridN = Math.max(8, Math.min(48, Math.ceil(Math.sqrt(triCount))));
  const cells = new Map<number, number[]>();

  for (let t = 0; t < triCount; t++) {
    const cx0 = Math.max(0, Math.min(gridN - 1, Math.floor(((minU[t] - gMinU) / spanU) * gridN)));
    const cx1 = Math.max(0, Math.min(gridN - 1, Math.floor(((maxU[t] - gMinU) / spanU) * gridN)));
    const cy0 = Math.max(0, Math.min(gridN - 1, Math.floor(((minV[t] - gMinV) / spanV) * gridN)));
    const cy1 = Math.max(0, Math.min(gridN - 1, Math.floor(((maxV[t] - gMinV) / spanV) * gridN)));
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const cellKey = cy * gridN + cx;
        let bucket = cells.get(cellKey);
        if (!bucket) {
          bucket = [];
          cells.set(cellKey, bucket);
        }
        bucket.push(t);
      }
    }
  }

  const checked = new Set<string>();
  let overlaps = 0;
  for (const bucket of cells.values()) {
    const len = bucket.length;
    for (let aIdx = 0; aIdx < len; aIdx++) {
      const ta = bucket[aIdx];
      for (let bIdx = aIdx + 1; bIdx < len; bIdx++) {
        const tb = bucket[bIdx];
        const lo = ta < tb ? ta : tb;
        const hi = ta < tb ? tb : ta;
        if (maxU[lo] <= minU[hi] + SAT_EPS || maxU[hi] <= minU[lo] + SAT_EPS) continue;
        if (maxV[lo] <= minV[hi] + SAT_EPS || maxV[hi] <= minV[lo] + SAT_EPS) continue;
        const pairKey = `${lo}:${hi}`;
        if (checked.has(pairKey)) continue;
        checked.add(pairKey);

        const a0 = Number(indices[lo * 3]) * 2;
        const a1 = Number(indices[lo * 3 + 1]) * 2;
        const a2 = Number(indices[lo * 3 + 2]) * 2;
        const b0 = Number(indices[hi * 3]) * 2;
        const b1 = Number(indices[hi * 3 + 1]) * 2;
        const b2 = Number(indices[hi * 3 + 2]) * 2;

        if (trianglesOverlapStrict2D(
          Number(uvs[a0]), Number(uvs[a0 + 1]),
          Number(uvs[a1]), Number(uvs[a1 + 1]),
          Number(uvs[a2]), Number(uvs[a2 + 1]),
          Number(uvs[b0]), Number(uvs[b0 + 1]),
          Number(uvs[b1]), Number(uvs[b1 + 1]),
          Number(uvs[b2]), Number(uvs[b2 + 1]),
        )) {
          overlaps++;
        }
      }
    }
  }
  return overlaps;
}

/**
 * Analyze UV distortion (symmetric L2 Jacobian singular-value stretch & area ratio),
 * flipped triangles, atlas coverage, and exact 2D triangle overlaps for any mesh + UV buffer.
 */
export function analyzeGlbUvQuality(
  positions: ArrayLike<number>,
  uvs: ArrayLike<number>,
  indices: ArrayLike<number>,
  meta: {
    readonly chartCount?: number;
    readonly vertexCountBeforeSplit?: number;
    readonly vertexCountAfterSplit?: number;
  } = {},
): GlbUvReport {
  const triCount = Math.floor(indices.length / 3);
  const posVerts = Math.floor(positions.length / 3);
  const uvVerts = Math.floor(uvs.length / 2);
  const maxVert = Math.min(posVerts, uvVerts);
  const vAfter = meta.vertexCountAfterSplit ?? posVerts;
  const vBefore = meta.vertexCountBeforeSplit ?? vAfter;
  const chartCount = meta.chartCount ?? 1;

  for (let t = 0; t < triCount; t++) {
    for (let c = 0; c < 3; c++) {
      const idx = Number(indices[t * 3 + c]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= maxVert) {
        throw new RangeError(`analyzeGlbUvQuality: triangle ${t} index ${idx} out of bounds for ${maxVert} vertices`);
      }
      if (
        !Number.isFinite(Number(positions[idx * 3]))
        || !Number.isFinite(Number(positions[idx * 3 + 1]))
        || !Number.isFinite(Number(positions[idx * 3 + 2]))
        || !Number.isFinite(Number(uvs[idx * 2]))
        || !Number.isFinite(Number(uvs[idx * 2 + 1]))
      ) {
        throw new RangeError(`analyzeGlbUvQuality: non-finite position or UV at vertex ${idx}`);
      }
    }
  }

  let totalArea3D = 0;
  let totalAreaUV = 0;
  let flippedTriangleCount = 0;

  const triArea3D = new Float64Array(triCount);
  const triAreaUVSigned = new Float64Array(triCount);

  for (let t = 0; t < triCount; t++) {
    const i0 = Number(indices[t * 3]);
    const i1 = Number(indices[t * 3 + 1]);
    const i2 = Number(indices[t * 3 + 2]);
    const p0x = Number(positions[i0 * 3]), p0y = Number(positions[i0 * 3 + 1]), p0z = Number(positions[i0 * 3 + 2]);
    const e1x = Number(positions[i1 * 3]) - p0x, e1y = Number(positions[i1 * 3 + 1]) - p0y, e1z = Number(positions[i1 * 3 + 2]) - p0z;
    const e2x = Number(positions[i2 * 3]) - p0x, e2y = Number(positions[i2 * 3 + 1]) - p0y, e2z = Number(positions[i2 * 3 + 2]) - p0z;
    const [cx, cy, cz] = cross3(e1x, e1y, e1z, e2x, e2y, e2z);
    const a3 = 0.5 * Math.hypot(cx, cy, cz);
    triArea3D[t] = a3;
    totalArea3D += a3;

    const u0 = Number(uvs[i0 * 2]), v0 = Number(uvs[i0 * 2 + 1]);
    const du1 = Number(uvs[i1 * 2]) - u0, dv1 = Number(uvs[i1 * 2 + 1]) - v0;
    const du2 = Number(uvs[i2 * 2]) - u0, dv2 = Number(uvs[i2 * 2 + 1]) - v0;
    const a2Signed = 0.5 * (du1 * dv2 - dv1 * du2);
    triAreaUVSigned[t] = a2Signed;
    if (a2Signed < -1e-12) flippedTriangleCount++;
    totalAreaUV += Math.abs(a2Signed);
  }

  const globalScale = totalAreaUV > 1e-16 && totalArea3D > 1e-16
    ? Math.sqrt(totalArea3D / totalAreaUV)
    : 1;
  const globalAreaRatio = totalArea3D > 1e-16 && totalAreaUV > 1e-16
    ? totalAreaUV / totalArea3D
    : 1;

  let weightedStretchSum = 0;
  let weightedAreaSum = 0;
  let maxStretch = 1;
  let maxAreaDist = 1;

  for (let t = 0; t < triCount; t++) {
    const a3 = triArea3D[t];
    const a2Signed = triAreaUVSigned[t];
    const a2Abs = Math.abs(a2Signed);
    if (!(a3 > 1e-16 && a2Abs > 1e-16)) continue;

    const i0 = Number(indices[t * 3]);
    const i1 = Number(indices[t * 3 + 1]);
    const i2 = Number(indices[t * 3 + 2]);
    const p0x = Number(positions[i0 * 3]), p0y = Number(positions[i0 * 3 + 1]), p0z = Number(positions[i0 * 3 + 2]);
    const e1x = Number(positions[i1 * 3]) - p0x, e1y = Number(positions[i1 * 3 + 1]) - p0y, e1z = Number(positions[i1 * 3 + 2]) - p0z;
    const e2x = Number(positions[i2 * 3]) - p0x, e2y = Number(positions[i2 * 3 + 1]) - p0y, e2z = Number(positions[i2 * 3 + 2]) - p0z;

    const u0 = Number(uvs[i0 * 2]), v0 = Number(uvs[i0 * 2 + 1]);
    const du1 = Number(uvs[i1 * 2]) - u0, dv1 = Number(uvs[i1 * 2 + 1]) - v0;
    const du2 = Number(uvs[i2 * 2]) - u0, dv2 = Number(uvs[i2 * 2 + 1]) - v0;

    const inv2A = 1 / (2 * a2Signed);
    const ssx = (e1x * dv2 - e2x * dv1) * inv2A;
    const ssy = (e1y * dv2 - e2y * dv1) * inv2A;
    const ssz = (e1z * dv2 - e2z * dv1) * inv2A;
    const stx = (e2x * du1 - e1x * du2) * inv2A;
    const sty = (e2y * du1 - e1y * du2) * inv2A;
    const stz = (e2z * du1 - e1z * du2) * inv2A;

    const a = ssx * ssx + ssy * ssy + ssz * ssz;
    const b = ssx * stx + ssy * sty + ssz * stz;
    const c = stx * stx + sty * sty + stz * stz;
    const disc = Math.sqrt(Math.max(0, (a - c) * (a - c) + 4 * b * b));
    const sMax = Math.sqrt(Math.max(0, 0.5 * (a + c + disc))) / globalScale;
    const sMin = Math.sqrt(Math.max(0, 0.5 * (a + c - disc))) / globalScale;

    const l2Fwd = Math.sqrt(0.5 * (sMax * sMax + sMin * sMin));
    const l2Inv = sMin > 1e-8 ? Math.sqrt(0.5 * (1 / (sMax * sMax) + 1 / (sMin * sMin))) : 1e6;
    const stretch = Math.max(1, l2Fwd, l2Inv);

    if (Number.isFinite(stretch)) {
      weightedStretchSum += stretch * a3;
      weightedAreaSum += a3;
      if (stretch > maxStretch) maxStretch = stretch;
    }

    const ratio = (a2Abs / a3) / globalAreaRatio;
    const areaDist = ratio > 1e-12 ? Math.max(1, ratio, 1 / ratio) : 1e6;
    if (Number.isFinite(areaDist) && areaDist > maxAreaDist) {
      maxAreaDist = areaDist;
    }
  }

  const meanStretchDistortion = weightedAreaSum > 1e-16
    ? Math.max(1, weightedStretchSum / weightedAreaSum)
    : 1;
  const overlappingTrianglePairs = countOverlappingUvTrianglePairs(uvs, indices);

  return Object.freeze({
    schema: 'barocss-glb-uv-report',
    version: 1,
    chartCount,
    triangleCount: triCount,
    vertexCountBeforeSplit: vBefore,
    vertexCountAfterSplit: vAfter,
    seamSplitCount: Math.max(0, vAfter - vBefore),
    atlasCoverage: clamp01(totalAreaUV),
    meanStretchDistortion,
    maxStretchDistortion: maxStretch,
    maxAreaDistortion: maxAreaDist,
    flippedTriangleCount,
    overlappingTrianglePairs,
    hasOverlap: overlappingTrianglePairs > 0,
  });
}

// ---------------------------------------------------------------------------
// Chart segmentation, exact planar/cylindrical unwrap & deterministic shelf pack
// ---------------------------------------------------------------------------

interface ChartUvData {
  readonly id: number;
  readonly triangles: readonly number[];
  /** Local UV pairs `(u0,v0, u1,v1, u2,v2)` per triangle in `triangles`. */
  readonly triUvs: Float64Array;
  readonly width: number;
  readonly height: number;
}

function buildPlanarChart(
  chartId: number,
  triangles: readonly number[],
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  triNormals: Float64Array,
  triAreas: Float64Array,
): ChartUvData {
  let anx = 0, any = 0, anz = 0;
  for (const t of triangles) {
    const w = Math.max(triAreas[t], 1e-12);
    anx += triNormals[t * 3] * w;
    any += triNormals[t * 3 + 1] * w;
    anz += triNormals[t * 3 + 2] * w;
  }
  const [nx, ny, nz] = normalize3(anx, any, anz);

  // Pick longest edge in the chart projected onto the tangent plane for deterministic canonical alignment.
  let bestLenSq = -1;
  let prefU: [number, number, number] | null = null;
  for (const t of triangles) {
    const i0 = Number(indices[t * 3]);
    const i1 = Number(indices[t * 3 + 1]);
    const i2 = Number(indices[t * 3 + 2]);
    const edges: [number, number][] = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [a, b] of edges) {
      const ex = Number(positions[b * 3]) - Number(positions[a * 3]);
      const ey = Number(positions[b * 3 + 1]) - Number(positions[a * 3 + 1]);
      const ez = Number(positions[b * 3 + 2]) - Number(positions[a * 3 + 2]);
      const d = ex * nx + ey * ny + ez * nz;
      const px = ex - d * nx, py = ey - d * ny, pz = ez - d * nz;
      const lenSq = px * px + py * py + pz * pz;
      if (lenSq > bestLenSq + 1e-12) {
        bestLenSq = lenSq;
        prefU = [px, py, pz];
      }
    }
  }

  const { u, v } = orthoBasisFromNormal(nx, ny, nz, prefU);
  const triUvs = new Float64Array(triangles.length * 6);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;

  for (let ti = 0; ti < triangles.length; ti++) {
    const t = triangles[ti];
    for (let k = 0; k < 3; k++) {
      const vi = Number(indices[t * 3 + k]);
      const px = Number(positions[vi * 3]);
      const py = Number(positions[vi * 3 + 1]);
      const pz = Number(positions[vi * 3 + 2]);
      const cu = px * u[0] + py * u[1] + pz * u[2];
      const cv = px * v[0] + py * v[1] + pz * v[2];
      triUvs[ti * 6 + k * 2] = cu;
      triUvs[ti * 6 + k * 2 + 1] = cv;
      if (cu < minU) minU = cu;
      if (cu > maxU) maxU = cu;
      if (cv < minV) minV = cv;
      if (cv > maxV) maxV = cv;
    }
  }

  if (!Number.isFinite(minU)) {
    minU = 0; maxU = 0; minV = 0; maxV = 0;
  }
  for (let i = 0; i < triUvs.length; i += 2) {
    triUvs[i] -= minU;
    triUvs[i + 1] -= minV;
  }
  return {
    id: chartId,
    triangles,
    triUvs,
    width: Math.max(1e-7, maxU - minU),
    height: Math.max(1e-7, maxV - minV),
  };
}

function buildCylinderChart(
  chartId: number,
  triangles: readonly number[],
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  cyl: { readonly c: GlbVec3; readonly a: GlbVec3; readonly r: number; readonly out?: 1 | -1 },
): ChartUvData | null {
  if (!(Number.isFinite(cyl.r) && cyl.r > EPS)) return null;
  const [ax, ay, az] = normalize3(cyl.a[0], cyl.a[1], cyl.a[2]);
  const { u: e1, v: e2 } = orthoBasisFromNormal(ax, ay, az, null);
  let outSign: 1 | -1 = cyl.out === -1 ? -1 : 1;
  const autoOrient = cyl.out === undefined;

  const rawU = new Float64Array(triangles.length * 3);
  const rawV = new Float64Array(triangles.length * 3);
  const twoPi = 2 * Math.PI;
  let signedSum = 0;

  for (let ti = 0; ti < triangles.length; ti++) {
    const t = triangles[ti];
    const thetas: [number, number, number] = [0, 0, 0];
    const zs: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const vi = Number(indices[t * 3 + k]);
      const dx = Number(positions[vi * 3]) - cyl.c[0];
      const dy = Number(positions[vi * 3 + 1]) - cyl.c[1];
      const dz = Number(positions[vi * 3 + 2]) - cyl.c[2];
      zs[k] = dx * ax + dy * ay + dz * az;
      const rx = dx * e1[0] + dy * e1[1] + dz * e1[2];
      const ry = dx * e2[0] + dy * e2[1] + dz * e2[2];
      thetas[k] = Math.atan2(ry, rx);
    }
    const tMin = Math.min(thetas[0], thetas[1], thetas[2]);
    const tMax = Math.max(thetas[0], thetas[1], thetas[2]);
    if (tMax - tMin > Math.PI) {
      for (let k = 0; k < 3; k++) {
        if (thetas[k] < 0) thetas[k] += twoPi;
      }
    }
    const u0 = cyl.r * thetas[0], v0 = zs[0];
    const u1 = cyl.r * thetas[1], v1 = zs[1];
    const u2 = cyl.r * thetas[2], v2 = zs[2];
    rawU[ti * 3] = u0; rawU[ti * 3 + 1] = u1; rawU[ti * 3 + 2] = u2;
    rawV[ti * 3] = v0; rawV[ti * 3 + 1] = v1; rawV[ti * 3 + 2] = v2;
    signedSum += (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
  }

  if (autoOrient && signedSum < 0) outSign = -1;

  const triUvs = new Float64Array(triangles.length * 6);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let ti = 0; ti < triangles.length; ti++) {
    const u0 = outSign * rawU[ti * 3], v0 = rawV[ti * 3];
    const u1 = outSign * rawU[ti * 3 + 1], v1 = rawV[ti * 3 + 1];
    const u2 = outSign * rawU[ti * 3 + 2], v2 = rawV[ti * 3 + 2];
    const signed2 = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
    if (signed2 < -1e-10) return null;
    triUvs[ti * 6] = u0;
    triUvs[ti * 6 + 1] = v0;
    triUvs[ti * 6 + 2] = u1;
    triUvs[ti * 6 + 3] = v1;
    triUvs[ti * 6 + 4] = u2;
    triUvs[ti * 6 + 5] = v2;
    minU = Math.min(minU, u0, u1, u2);
    maxU = Math.max(maxU, u0, u1, u2);
    minV = Math.min(minV, v0, v1, v2);
    maxV = Math.max(maxV, v0, v1, v2);
  }

  for (let i = 0; i < triUvs.length; i += 2) {
    triUvs[i] -= minU;
    triUvs[i + 1] -= minV;
  }
  return {
    id: chartId,
    triangles,
    triUvs,
    width: Math.max(1e-7, maxU - minU),
    height: Math.max(1e-7, maxV - minV),
  };
}

interface ShelfPlacement {
  readonly chart: ChartUvData;
  readonly x: number;
  readonly y: number;
}

function packShelves(
  sortedCharts: readonly ChartUvData[],
  binWidth: number,
  gutterWorld: number,
): { placements: ShelfPlacement[]; usedW: number; usedH: number } {
  const placements: ShelfPlacement[] = [];
  let curX = 0;
  let curY = 0;
  let shelfH = 0;
  let usedW = 0;

  for (const chart of sortedCharts) {
    if (curX > 0 && curX + chart.width > binWidth + 1e-12) {
      curX = 0;
      curY += shelfH + gutterWorld;
      shelfH = 0;
    }
    placements.push({ chart, x: curX, y: curY });
    curX += chart.width + gutterWorld;
    if (curX - gutterWorld > usedW) usedW = curX - gutterWorld;
    if (chart.height > shelfH) shelfH = chart.height;
  }

  const usedH = curY + shelfH;
  return { placements, usedW: Math.max(1e-7, usedW), usedH: Math.max(1e-7, usedH) };
}

/**
 * Unwrap a triangle mesh into face-aligned, fold-free, overlap-free `[0, 1]` UV charts
 * (`TEXCOORD_0`), cleanly splitting seam vertices while preserving `POSITION`, `NORMAL`,
 * optional `_CAD_UV`, and optional `COLOR_0`.
 */
export function generateGlbUvAtlas(input: GlbUvUnwrapInput): GlbUvAtlasResult {
  const { positions, normals, indices, faceOfVertex, faceHints, cadUv, vertexColors, triangleColors } = input;
  const vertexCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);
  if (vertexCount < 3 || positions.length % 3 !== 0) {
    throw new RangeError('GLB UV unwrap requires positions with length >= 9 and a multiple of 3');
  }
  if (triCount < 1 || indices.length % 3 !== 0) {
    throw new RangeError('GLB UV unwrap requires indices with length >= 3 and a multiple of 3');
  }

  const rawPad = input.padding ?? 0.005;
  const reqPad = Number.isFinite(rawPad) ? Math.max(0, Math.min(0.05, rawPad)) : 0.005;
  const maxAngleDeg = input.maxChartAngleDeg !== undefined && Number.isFinite(input.maxChartAngleDeg)
    ? Math.max(5, Math.min(80, input.maxChartAngleDeg))
    : 45;
  const cosThreshold = Math.cos((maxAngleDeg * Math.PI) / 180);

  // 1. Validate positions & indices and compute per-triangle geometric normals & areas.
  for (let i = 0; i < vertexCount * 3; i++) {
    if (!Number.isFinite(Number(positions[i]))) {
      throw new RangeError(`GLB UV unwrap encountered non-finite position at scalar index ${i}`);
    }
  }
  const triNormals = new Float64Array(triCount * 3);
  const triAreas = new Float64Array(triCount);
  const triFace = new Int32Array(triCount);
  const hasFaceIds = faceOfVertex !== undefined && faceOfVertex.length >= vertexCount;

  for (let t = 0; t < triCount; t++) {
    const i0 = Number(indices[t * 3]);
    const i1 = Number(indices[t * 3 + 1]);
    const i2 = Number(indices[t * 3 + 2]);
    if (
      !Number.isInteger(i0) || i0 < 0 || i0 >= vertexCount
      || !Number.isInteger(i1) || i1 < 0 || i1 >= vertexCount
      || !Number.isInteger(i2) || i2 < 0 || i2 >= vertexCount
    ) {
      throw new RangeError(`GLB UV unwrap triangle ${t} has out-of-range vertex index`);
    }
    const p0x = Number(positions[i0 * 3]), p0y = Number(positions[i0 * 3 + 1]), p0z = Number(positions[i0 * 3 + 2]);
    const e1x = Number(positions[i1 * 3]) - p0x, e1y = Number(positions[i1 * 3 + 1]) - p0y, e1z = Number(positions[i1 * 3 + 2]) - p0z;
    const e2x = Number(positions[i2 * 3]) - p0x, e2y = Number(positions[i2 * 3 + 1]) - p0y, e2z = Number(positions[i2 * 3 + 2]) - p0z;
    const [cx, cy, cz] = cross3(e1x, e1y, e1z, e2x, e2y, e2z);
    const area2 = Math.hypot(cx, cy, cz);
    triAreas[t] = 0.5 * area2;
    if (area2 > EPS) {
      triNormals[t * 3] = cx / area2;
      triNormals[t * 3 + 1] = cy / area2;
      triNormals[t * 3 + 2] = cz / area2;
    } else {
      triNormals[t * 3 + 2] = 1;
    }

    if (hasFaceIds) {
      const f0 = Math.round(Number(faceOfVertex[i0]));
      const f1 = Math.round(Number(faceOfVertex[i1]));
      const f2 = Math.round(Number(faceOfVertex[i2]));
      triFace[t] = f0 === f1 || f0 === f2 ? f0 : f1 === f2 ? f1 : f0;
    }
  }

  // 2. Group triangles by face ID and build undirected edge adjacency within each face group.
  const faceBuckets = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const f = triFace[t];
    let list = faceBuckets.get(f);
    if (!list) {
      list = [];
      faceBuckets.set(f, list);
    }
    list.push(t);
  }

  const sortedFaceIds = [...faceBuckets.keys()].sort((a, b) => a - b);
  const charts: ChartUvData[] = [];
  let nextChartId = 0;

  for (const faceId of sortedFaceIds) {
    const faceTris = faceBuckets.get(faceId)!;
    const hint = faceHints && faceId >= 0 && faceId < faceHints.length ? faceHints[faceId] : undefined;

    // Exact analytic cylindrical unwrap when face carries exact cylinder geometry (zero stretch, zero overlap).
    if (hint?.exact?.kind === 'cylinder') {
      const cylChart = buildCylinderChart(nextChartId, faceTris, positions, indices, hint.exact);
      if (cylChart) {
        charts.push(cylChart);
        nextChartId++;
        continue;
      }
    }

    // Build edge adjacency map restricted to this face group.
    const edgeToTris = new Map<string, number[]>();
    for (const t of faceTris) {
      const i0 = Number(indices[t * 3]);
      const i1 = Number(indices[t * 3 + 1]);
      const i2 = Number(indices[t * 3 + 2]);
      const pairs: [number, number][] = [[i0, i1], [i1, i2], [i2, i0]];
      for (const [a, b] of pairs) {
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        let adj = edgeToTris.get(key);
        if (!adj) {
          adj = [];
          edgeToTris.set(key, adj);
        }
        adj.push(t);
      }
    }

    const triAdj = new Map<number, number[]>();
    for (const list of edgeToTris.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        const tA = list[i];
        let arr = triAdj.get(tA);
        if (!arr) {
          arr = [];
          triAdj.set(tA, arr);
        }
        for (let j = 0; j < list.length; j++) {
          if (i !== j) arr.push(list[j]);
        }
      }
    }

    const visited = new Set<number>();
    for (const seed of faceTris) {
      if (visited.has(seed)) continue;
      visited.add(seed);
      const members = [seed];
      const seedNx = triNormals[seed * 3];
      const seedNy = triNormals[seed * 3 + 1];
      const seedNz = triNormals[seed * 3 + 2];
      let sumNx = seedNx * Math.max(triAreas[seed], 1e-12);
      let sumNy = seedNy * Math.max(triAreas[seed], 1e-12);
      let sumNz = seedNz * Math.max(triAreas[seed], 1e-12);

      const queue = [seed];
      for (let q = 0; q < queue.length; q++) {
        const cur = queue[q];
        const neighbors = triAdj.get(cur);
        if (!neighbors) continue;
        const [avgNx, avgNy, avgNz] = normalize3(sumNx, sumNy, sumNz);
        for (const nb of neighbors) {
          if (visited.has(nb)) continue;
          const nbx = triNormals[nb * 3];
          const nby = triNormals[nb * 3 + 1];
          const nbz = triNormals[nb * 3 + 2];
          const dotSeed = nbx * seedNx + nby * seedNy + nbz * seedNz;
          const dotAvg = nbx * avgNx + nby * avgNy + nbz * avgNz;
          if (dotSeed >= cosThreshold && dotAvg >= cosThreshold) {
            visited.add(nb);
            members.push(nb);
            const w = Math.max(triAreas[nb], 1e-12);
            sumNx += nbx * w;
            sumNy += nby * w;
            sumNz += nbz * w;
            queue.push(nb);
          }
        }
      }

      // Final orientation verification: guarantee zero folded/flipped triangles against chart average normal.
      const [finalNx, finalNy, finalNz] = normalize3(sumNx, sumNy, sumNz);
      const validMembers: number[] = [];
      const rejected: number[] = [];
      for (const m of members) {
        const dotFinal = triNormals[m * 3] * finalNx + triNormals[m * 3 + 1] * finalNy + triNormals[m * 3 + 2] * finalNz;
        if (dotFinal > 0.15 || triAreas[m] <= EPS) {
          validMembers.push(m);
        } else {
          rejected.push(m);
        }
      }

      if (validMembers.length > 0) {
        charts.push(buildPlanarChart(nextChartId++, validMembers, positions, indices, triNormals, triAreas));
      }
      for (const r of rejected) {
        charts.push(buildPlanarChart(nextChartId++, [r], positions, indices, triNormals, triAreas));
      }
    }
  }

  // 3. Deterministic uniform-scale shelf atlas packing into [0, 1] x [0, 1].
  const sortedCharts = [...charts].sort((a, b) =>
    (b.height - a.height) || (b.width - a.width) || (a.id - b.id),
  );
  let totalChartArea = 0;
  let maxSide = 1e-7;
  for (const c of sortedCharts) {
    totalChartArea += c.width * c.height;
    if (c.width > maxSide) maxSide = c.width;
    if (c.height > maxSide) maxSide = c.height;
  }

  const effectivePad = Math.min(reqPad, 0.25 / (Math.ceil(Math.sqrt(sortedCharts.length)) + 1));
  const estWidth = Math.max(maxSide, Math.sqrt(totalChartArea * 1.15));
  const candidates = [0.85, 1.0, 1.15, 1.35, 1.6].map(f => Math.max(maxSide, estWidth * f));

  let bestPack = packShelves(sortedCharts, candidates[0], effectivePad * candidates[0]);
  let bestSpan = Math.max(bestPack.usedW, bestPack.usedH);
  for (let i = 1; i < candidates.length; i++) {
    const w = candidates[i];
    const attempt = packShelves(sortedCharts, w, effectivePad * w);
    const span = Math.max(attempt.usedW, attempt.usedH);
    if (span < bestSpan) {
      bestSpan = span;
      bestPack = attempt;
    }
  }

  const scale = (1 - 2 * effectivePad) / Math.max(1e-9, bestSpan);

  // 4. Emit seam-split vertex buffers while preserving original vertex indices 0..V-1 when unsplit.
  const hasCadUv = cadUv !== undefined && cadUv.length >= vertexCount * 2;
  if (vertexColors !== undefined) {
    if (vertexColors.length !== vertexCount * 4) {
      throw new RangeError(`GLB UV unwrap vertexColors must have length ${vertexCount * 4} (got ${vertexColors.length})`);
    }
    for (let i = 0; i < vertexColors.length; i++) {
      if (!Number.isFinite(Number(vertexColors[i]))) {
        throw new RangeError(`GLB UV unwrap vertexColors contains non-finite value at index ${i}`);
      }
    }
  }
  if (triangleColors !== undefined) {
    if (triangleColors.length !== triCount * 4) {
      throw new RangeError(`GLB UV unwrap triangleColors must have length ${triCount * 4} (got ${triangleColors.length})`);
    }
    for (let i = 0; i < triangleColors.length; i++) {
      if (!Number.isFinite(Number(triangleColors[i]))) {
        throw new RangeError(`GLB UV unwrap triangleColors contains non-finite value at index ${i}`);
      }
    }
  }
  const hasPerVertexColors = vertexColors !== undefined;
  const hasPerTriColors = triangleColors !== undefined;
  const emitColors = hasPerVertexColors || hasPerTriColors;

  const outPositions: number[] = new Array(vertexCount * 3);
  const outNormals: number[] = new Array(vertexCount * 3);
  const outUvs: number[] = new Array(vertexCount * 2).fill(0);
  const outCadUvs: number[] | null = hasCadUv ? new Array(vertexCount * 2) : null;
  const outColors: number[] | null = emitColors ? new Array(vertexCount * 4).fill(1) : null;

  for (let i = 0; i < vertexCount; i++) {
    outPositions[i * 3] = Number(positions[i * 3]);
    outPositions[i * 3 + 1] = Number(positions[i * 3 + 1]);
    outPositions[i * 3 + 2] = Number(positions[i * 3 + 2]);
    const nx = normals ? Number(normals[i * 3] ?? 0) : 0;
    const ny = normals ? Number(normals[i * 3 + 1] ?? 0) : 0;
    const nz = normals ? Number(normals[i * 3 + 2] ?? 1) : 1;
    const [unx, uny, unz] = normalize3(nx, ny, nz);
    outNormals[i * 3] = unx;
    outNormals[i * 3 + 1] = uny;
    outNormals[i * 3 + 2] = unz;
    if (outCadUvs) {
      outCadUvs[i * 2] = Number(cadUv![i * 2]);
      outCadUvs[i * 2 + 1] = Number(cadUv![i * 2 + 1]);
    }
    if (outColors && hasPerVertexColors) {
      outColors[i * 4] = clamp01(Number(vertexColors![i * 4]));
      outColors[i * 4 + 1] = clamp01(Number(vertexColors![i * 4 + 1]));
      outColors[i * 4 + 2] = clamp01(Number(vertexColors![i * 4 + 2]));
      outColors[i * 4 + 3] = clamp01(Number(vertexColors![i * 4 + 3]));
    }
  }

  const assigned = new Uint8Array(vertexCount);
  const clones = new Map<number, number[]>();
  const outIndices = new Uint32Array(triCount * 3);

  const colorMatches = (slot: number, r: number, g: number, b: number, a: number): boolean => {
    if (!outColors || !hasPerTriColors) return true;
    return (
      Math.abs(outColors[slot * 4] - r) <= 1e-5
      && Math.abs(outColors[slot * 4 + 1] - g) <= 1e-5
      && Math.abs(outColors[slot * 4 + 2] - b) <= 1e-5
      && Math.abs(outColors[slot * 4 + 3] - a) <= 1e-5
    );
  };

  for (const placement of bestPack.placements) {
    const { chart, x: ox, y: oy } = placement;
    for (let ti = 0; ti < chart.triangles.length; ti++) {
      const t = chart.triangles[ti];
      const cr = hasPerTriColors ? clamp01(Number(triangleColors![t * 4])) : 1;
      const cg = hasPerTriColors ? clamp01(Number(triangleColors![t * 4 + 1])) : 1;
      const cb = hasPerTriColors ? clamp01(Number(triangleColors![t * 4 + 2])) : 1;
      const ca = hasPerTriColors ? clamp01(Number(triangleColors![t * 4 + 3])) : 1;

      for (let k = 0; k < 3; k++) {
        const origV = Number(indices[t * 3 + k]);
        const uVal = Math.fround(clamp01(effectivePad + (ox + chart.triUvs[ti * 6 + k * 2]) * scale));
        const vVal = Math.fround(clamp01(effectivePad + (oy + chart.triUvs[ti * 6 + k * 2 + 1]) * scale));

        if (assigned[origV] === 0) {
          assigned[origV] = 1;
          outUvs[origV * 2] = uVal;
          outUvs[origV * 2 + 1] = vVal;
          if (outColors && hasPerTriColors) {
            outColors[origV * 4] = cr;
            outColors[origV * 4 + 1] = cg;
            outColors[origV * 4 + 2] = cb;
            outColors[origV * 4 + 3] = ca;
          }
          outIndices[t * 3 + k] = origV;
          continue;
        }

        if (
          Math.abs(outUvs[origV * 2] - uVal) <= 1e-6
          && Math.abs(outUvs[origV * 2 + 1] - vVal) <= 1e-6
          && colorMatches(origV, cr, cg, cb, ca)
        ) {
          outIndices[t * 3 + k] = origV;
          continue;
        }

        let cloneList = clones.get(origV);
        let foundSlot = -1;
        if (cloneList) {
          for (const slot of cloneList) {
            if (
              Math.abs(outUvs[slot * 2] - uVal) <= 1e-6
              && Math.abs(outUvs[slot * 2 + 1] - vVal) <= 1e-6
              && colorMatches(slot, cr, cg, cb, ca)
            ) {
              foundSlot = slot;
              break;
            }
          }
        }
        if (foundSlot !== -1) {
          outIndices[t * 3 + k] = foundSlot;
          continue;
        }

        const newSlot = outPositions.length / 3;
        outPositions.push(outPositions[origV * 3], outPositions[origV * 3 + 1], outPositions[origV * 3 + 2]);
        outNormals.push(outNormals[origV * 3], outNormals[origV * 3 + 1], outNormals[origV * 3 + 2]);
        outUvs.push(uVal, vVal);
        if (outCadUvs) {
          outCadUvs.push(outCadUvs[origV * 2], outCadUvs[origV * 2 + 1]);
        }
        if (outColors) {
          if (hasPerTriColors) {
            outColors.push(cr, cg, cb, ca);
          } else {
            outColors.push(
              outColors[origV * 4],
              outColors[origV * 4 + 1],
              outColors[origV * 4 + 2],
              outColors[origV * 4 + 3],
            );
          }
        }
        if (!cloneList) {
          cloneList = [];
          clones.set(origV, cloneList);
        }
        cloneList.push(newSlot);
        outIndices[t * 3 + k] = newSlot;
      }
    }
  }

  const finalPositions64 = Float64Array.from(outPositions);
  const finalPositions = Float32Array.from(outPositions);
  const finalNormals = Float32Array.from(outNormals);
  const finalUvs = Float32Array.from(outUvs);
  const finalCadUvs = outCadUvs ? Float32Array.from(outCadUvs) : undefined;
  const finalColors = outColors ? Float32Array.from(outColors) : undefined;

  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (let i = 0; i < finalUvs.length; i += 2) {
    const u = finalUvs[i] === 0 ? 0 : finalUvs[i];
    const v = finalUvs[i + 1] === 0 ? 0 : finalUvs[i + 1];
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const report = analyzeGlbUvQuality(finalPositions64, finalUvs, outIndices, {
    chartCount: sortedCharts.length,
    vertexCountBeforeSplit: vertexCount,
    vertexCountAfterSplit: finalPositions64.length / 3,
  });

  return {
    positions: finalPositions,
    positions64: finalPositions64,
    normals: finalNormals,
    uvs: finalUvs,
    uvMin: [minU, minV],
    uvMax: [maxU, maxV],
    ...(finalCadUvs ? { cadUvs: finalCadUvs } : {}),
    ...(finalColors ? { vertexColors: finalColors } : {}),
    indices: outIndices,
    report,
  };
}

/** Combine multiple per-body/per-surface `GlbUvReport` values into an asset-level summary. */
export function aggregateGlbUvReports(reports: readonly GlbUvReport[]): GlbUvReport {
  if (reports.length === 0) {
    return Object.freeze({
      schema: 'barocss-glb-uv-report',
      version: 1,
      chartCount: 0,
      triangleCount: 0,
      vertexCountBeforeSplit: 0,
      vertexCountAfterSplit: 0,
      seamSplitCount: 0,
      atlasCoverage: 0,
      meanStretchDistortion: 1,
      maxStretchDistortion: 1,
      maxAreaDistortion: 1,
      flippedTriangleCount: 0,
      overlappingTrianglePairs: 0,
      hasOverlap: false,
    });
  }
  if (reports.length === 1) return reports[0];

  let chartCount = 0;
  let triangleCount = 0;
  let vertexCountBeforeSplit = 0;
  let vertexCountAfterSplit = 0;
  let seamSplitCount = 0;
  let coverageSum = 0;
  let weightedStretch = 0;
  let maxStretchDistortion = 1;
  let maxAreaDistortion = 1;
  let flippedTriangleCount = 0;
  let overlappingTrianglePairs = 0;

  for (const r of reports) {
    chartCount += r.chartCount;
    triangleCount += r.triangleCount;
    vertexCountBeforeSplit += r.vertexCountBeforeSplit;
    vertexCountAfterSplit += r.vertexCountAfterSplit;
    seamSplitCount += r.seamSplitCount;
    coverageSum += r.atlasCoverage;
    weightedStretch += r.meanStretchDistortion * Math.max(1, r.triangleCount);
    if (r.maxStretchDistortion > maxStretchDistortion) maxStretchDistortion = r.maxStretchDistortion;
    if (r.maxAreaDistortion > maxAreaDistortion) maxAreaDistortion = r.maxAreaDistortion;
    flippedTriangleCount += r.flippedTriangleCount;
    overlappingTrianglePairs += r.overlappingTrianglePairs;
  }

  return Object.freeze({
    schema: 'barocss-glb-uv-report',
    version: 1,
    chartCount,
    triangleCount,
    vertexCountBeforeSplit,
    vertexCountAfterSplit,
    seamSplitCount,
    atlasCoverage: clamp01(coverageSum / reports.length),
    meanStretchDistortion: weightedStretch / Math.max(1, triangleCount),
    maxStretchDistortion,
    maxAreaDistortion,
    flippedTriangleCount,
    overlappingTrianglePairs,
    hasOverlap: overlappingTrianglePairs > 0,
  });
}
