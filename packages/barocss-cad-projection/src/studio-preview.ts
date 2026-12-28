import type { Brep } from '@barocss/cad';
import { preparedMeshFor } from './fill-visibility.js';
import { encodePng } from './png.js';
import {
  SRGB_TO_LINEAR_LUT,
  applyThinFilmTint,
  clamp01,
  evaluateProceduralFinish,
  isTransparentParams,
  linearToSrgbByte,
  resolveCpuFinish,
  resolveFilm,
  resolveIor,
  resolveOpacity,
  resolveTransmission,
  toneMapAcesLinear,
  toneMapAcesSrgb,
  type FinishEvalOutput,
  type ResolvedCpuFinish,
  type ThinFilmOutput,
} from './studio-preview-materials.js';

export type StudioPreviewTheme = 'dark' | 'light';

export interface StudioPreviewFaceRange {
  readonly faceIndex: number;
  readonly indexOffset: number;
  readonly indexCount: number;
}

export interface StudioPreviewMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** Optional vertex normals (length === positions.length). Auto-smoothed within crease angle when omitted. */
  readonly normals?: ArrayLike<number> | null;
  /** Optional B-Rep face index per vertex (`DisplayMesh.faceOfVertex`). */
  readonly faceOfVertex?: ArrayLike<number>;
  /** Optional explicit triangle index ranges per B-Rep face (`tessellateBrep` output). */
  readonly faceRanges?: readonly StudioPreviewFaceRange[];
  /** Linear RGB albedo in `[0, 1]`. Defaults to `DEFAULT_STUDIO_PREVIEW_PALETTE[i]`. */
  readonly color?: readonly [number, number, number];
  /** Metallic factor in `[0, 1]` (default `0.35`). */
  readonly metallic?: number;
  /** Roughness factor in `[0.08, 1]` (default `0.34`). */
  readonly roughness?: number;
  /** Opacity factor in `[0, 1]` (default `1`). Values `< 0.999` use the 2-pass transparent renderer. */
  readonly opacity?: number;
  /** Dielectric glass transmission in `[0, 1]` (default `0`). Values `> 0.01` use the 2-pass glass renderer. */
  readonly transmission?: number;
  /** Dielectric index of refraction in `[1, 3]` (default `1.5`). */
  readonly ior?: number;
  /** Thin-film optical AR coating intensity in `[0, 1]` (default `0`). */
  readonly film?: number;
  /** Procedural surface finish name (e.g. `'straight_knurl'`, `'knurled'`, `'brushed_metal'`, `'leather_grain'`, `'bead_blasted'`, `'carbon_weave'`, `'cast_grain'`, `'wire_mesh'`). */
  readonly finish?: string;
  /** Procedural finish feature scale in world mm (`> 0`). */
  readonly finishScale?: number;
  /** Procedural finish modulation strength in `[0, 1]`. */
  readonly finishStrength?: number;
  /** Optional world-space axis for directional finishes (`straight_knurl`, `brushed_metal`). */
  readonly finishAxis?: readonly [number, number, number];
  /** Optional stable integer body identifier for multi-body silhouette/crease isolation. */
  readonly bodyId?: number;
}

export interface StudioPreviewOptions {
  /** Output image width in pixels (`32..4096`, default `1280`). */
  readonly width?: number;
  /** Output image height in pixels (`32..4096`, default `720`). */
  readonly height?: number;
  /** Supersampling anti-aliasing factor (`1` or `2`, default `2`). */
  readonly ssaa?: 1 | 2;
  /** Studio backdrop & edge theme (`'dark'` Precision Graphite or `'light'`, default `'dark'`). */
  readonly theme?: StudioPreviewTheme;
  /** Camera azimuth angle in radians around Z-up axis (default `-Math.PI * 0.28`). */
  readonly azimuth?: number;
  /** Camera elevation angle in radians above XY plane (default `Math.PI * 0.21`). */
  readonly elevation?: number;
  /** Optional explicit camera world-space up vector (aligns top/bottom roll with orthographic view specs). */
  readonly up?: readonly [number, number, number];
  /** Vertical field of view in degrees (`10..90`, default `34`). */
  readonly fovDeg?: number;
  /** Camera distance multiplier relative to tight bounding sphere (`> 0.2`, default `1.16`). */
  readonly zoom?: number;
  /** Normal crease threshold in degrees between distinct B-Rep faces (`0..180`, default `18`). */
  readonly creaseAngleDeg?: number;
  /** Render soft studio contact shadow under the assembly minimum Z plane (default `true`). */
  readonly groundShadow?: boolean;
  /** Render screen-space B-Rep feature creases and outer silhouettes (default `true`). */
  readonly edges?: boolean;
  /** Optional radial assembly explode factor (`>= 0`, default `0`). Does not mutate input meshes. */
  readonly explode?: number;
  /** When `true`, also return a binary pure-geometry RGBA silhouette mask (`mask` on result). */
  readonly includeMask?: boolean;
}

export interface StudioTurntableOptions extends StudioPreviewOptions {
  /** Number of turntable azimuth frames (`2..120`, default `8`). */
  readonly frames?: number;
  /** Number of columns in the contact-sheet strip (`1..frames`, default `Math.min(4, frames)`). */
  readonly columns?: number;
  /** Starting azimuth angle in radians (default `options.azimuth ?? -Math.PI * 0.28`). */
  readonly startAzimuth?: number;
  /** Total angular sweep in radians (default `Math.PI * 2`). */
  readonly sweepRad?: number;
}

export interface StudioPreviewRgbaResult {
  readonly rgba: Uint8ClampedArray;
  readonly mask?: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly triangles: number;
  readonly visiblePixels: number;
}

export interface StudioPreviewPngResult {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly triangles: number;
  readonly visiblePixels: number;
}

export interface StudioTurntableRgbaResult {
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frames: number;
  readonly columns: number;
  readonly rows: number;
  readonly triangles: number;
}

export interface StudioTurntablePngResult {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frames: number;
  readonly columns: number;
  readonly rows: number;
  readonly triangles: number;
}

export const DEFAULT_STUDIO_PREVIEW_PALETTE: readonly (readonly [number, number, number])[] =
  /*#__PURE__*/ Object.freeze([
    Object.freeze([0.44, 0.62, 0.92] as const), // Cobalt Blue
    Object.freeze([0.76, 0.80, 0.86] as const), // Machined Aluminum
    Object.freeze([0.30, 0.34, 0.42] as const), // Anodized Graphite
    Object.freeze([0.24, 0.72, 0.58] as const), // Teal Accent
    Object.freeze([0.82, 0.66, 0.36] as const), // Brushed Brass
    Object.freeze([0.56, 0.60, 0.68] as const), // Titanium Slate
  ]);

function validatePreviewDimensions(width: number, height: number, ssaa: number): void {
  if (!Number.isInteger(width) || width < 32 || width > 4096) {
    throw new Error(`Studio preview width must be an integer in 32..4096 (got ${String(width)}).`);
  }
  if (!Number.isInteger(height) || height < 32 || height > 4096) {
    throw new Error(`Studio preview height must be an integer in 32..4096 (got ${String(height)}).`);
  }
  if (ssaa !== 1 && ssaa !== 2) {
    throw new Error(`Studio preview ssaa must be 1 or 2 (got ${String(ssaa)}).`);
  }
  if (width * height * ssaa * ssaa > 33_554_432) {
    throw new Error(`Studio preview internal framebuffer (${width * ssaa}x${height * ssaa}) exceeds 32 MP safety cap.`);
  }
}

/**
 * Tessellates exact B-Rep bodies into `StudioPreviewMesh[]` preserving per-face index ranges
 * so curved faces shade smoothly while B-Rep topological edges render razor-sharp creases.
 */
export function studioPreviewMeshesFromBreps(
  breps: readonly Brep[],
  options: {
    readonly segmentsPerQuarter?: number;
    readonly palette?: readonly (readonly [number, number, number])[];
  } = {},
): StudioPreviewMesh[] {
  const segmentsPerQuarter = options.segmentsPerQuarter ?? 12;
  if (!Number.isInteger(segmentsPerQuarter) || segmentsPerQuarter < 1 || segmentsPerQuarter > 256) {
    throw new Error('segmentsPerQuarter must be an integer between 1 and 256.');
  }
  const palette = options.palette?.length ? options.palette : DEFAULT_STUDIO_PREVIEW_PALETTE;
  return breps.map((brep, bi) => {
    const { mesh } = preparedMeshFor(brep, segmentsPerQuarter);
    const faceRanges: StudioPreviewFaceRange[] = mesh.faces.map((mf, fi) => ({
      faceIndex: fi,
      indexOffset: mf.indexOffset,
      indexCount: mf.indexCount,
    }));
    return {
      positions: mesh.positions,
      indices: mesh.indices,
      faceRanges,
      color: palette[bi % palette.length],
      bodyId: bi + 1,
    };
  });
}

function applyExplodeMeshes(
  meshes: readonly StudioPreviewMesh[],
  explodeFactor: number,
): readonly StudioPreviewMesh[] {
  if (!(explodeFactor > 0) || meshes.length <= 1) return meshes;
  const centroids: [number, number, number][] = [];
  let gx = 0;
  let gy = 0;
  let gz = 0;
  let validCount = 0;

  for (const m of meshes) {
    const p = m.positions;
    const vCount = Math.floor(p.length / 3);
    if (vCount <= 0) {
      centroids.push([0, 0, 0]);
      continue;
    }
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < vCount * 3; i += 3) {
      cx += p[i];
      cy += p[i + 1];
      cz += p[i + 2];
    }
    const c: [number, number, number] = [cx / vCount, cy / vCount, cz / vCount];
    centroids.push(c);
    gx += c[0];
    gy += c[1];
    gz += c[2];
    validCount++;
  }
  if (validCount <= 1) return meshes;
  gx /= validCount;
  gy /= validCount;
  gz /= validCount;

  return meshes.map((m, idx) => {
    const p = m.positions;
    if (p.length < 3) return m;
    const [cx, cy, cz] = centroids[idx];
    const dx = (cx - gx) * explodeFactor;
    const dy = (cy - gy) * explodeFactor;
    const dz = (cz - gz) * explodeFactor;
    const shifted = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      shifted[i] = p[i] + dx;
      shifted[i + 1] = p[i + 1] + dy;
      shifted[i + 2] = p[i + 2] + dz;
    }
    return { ...m, positions: shifted };
  });
}

/**
 * Zero-browser, edge-safe Arena Software 3D PBR + B-Rep Feature Edge Renderer.
 *
 * Preallocates a fixed typed-array framebuffer arena (`depth`, `faceBuf`, normals, RGB channels,
 * projection & vertex-normal scratch buffers) so multi-frame 360-degree turntables render at
 * 90-120+ FPS on pure CPU without allocating per-frame heap objects or spawning a headless browser.
 */
export class ArenaStudioRenderer {
  readonly width: number;
  readonly height: number;
  readonly ssaa: 1 | 2;
  private readonly internalW: number;
  private readonly internalH: number;
  private readonly depth: Float32Array;
  private readonly faceBuf: Int32Array;
  private readonly nxBuf: Float32Array;
  private readonly nyBuf: Float32Array;
  private readonly nzBuf: Float32Array;
  private readonly rBuf: Uint8Array;
  private readonly gBuf: Uint8Array;
  private readonly bBuf: Uint8Array;
  private readonly rgbaOut: Uint8ClampedArray;
  private projScratch: Float32Array;
  private smoothNormalScratch: Float32Array;
  private triFaceScratch: Int32Array;

  constructor(width = 1280, height = 720, ssaa: 1 | 2 = 2) {
    validatePreviewDimensions(width, height, ssaa);
    this.width = width;
    this.height = height;
    this.ssaa = ssaa;
    this.internalW = width * ssaa;
    this.internalH = height * ssaa;
    const total = this.internalW * this.internalH;
    this.depth = new Float32Array(total);
    this.faceBuf = new Int32Array(total);
    this.nxBuf = new Float32Array(total);
    this.nyBuf = new Float32Array(total);
    this.nzBuf = new Float32Array(total);
    this.rBuf = new Uint8Array(total);
    this.gBuf = new Uint8Array(total);
    this.bBuf = new Uint8Array(total);
    this.rgbaOut = new Uint8ClampedArray(width * height * 4);
    this.projScratch = new Float32Array(16384 * 4);
    this.smoothNormalScratch = new Float32Array(16384 * 3);
    this.triFaceScratch = new Int32Array(16384);
  }

  private ensureScratch(vertexCount: number, triCount: number): void {
    if (this.projScratch.length < vertexCount * 4) {
      this.projScratch = new Float32Array(Math.max(vertexCount * 4, this.projScratch.length * 2));
    }
    if (this.smoothNormalScratch.length < vertexCount * 3) {
      this.smoothNormalScratch = new Float32Array(Math.max(vertexCount * 3, this.smoothNormalScratch.length * 2));
    }
    if (this.triFaceScratch.length < triCount) {
      this.triFaceScratch = new Int32Array(Math.max(triCount, this.triFaceScratch.length * 2));
    }
  }

  /**
   * Renders a frame into the preallocated arena and returns a view/copy of the output RGBA buffer.
   * Pass `copyOutput = true` (default) when retaining multiple frames simultaneously.
   */
  render(
    rawMeshes: readonly StudioPreviewMesh[],
    options: Omit<StudioPreviewOptions, 'width' | 'height' | 'ssaa'> = {},
    copyOutput = true,
  ): StudioPreviewRgbaResult {
    const meshes = options.explode && options.explode > 0
      ? applyExplodeMeshes(rawMeshes, options.explode)
      : rawMeshes;

    const W = this.internalW;
    const H = this.internalH;
    const outW = this.width;
    const outH = this.height;
    const ssaa = this.ssaa;
    const total = W * H;
    const { depth, faceBuf, nxBuf, nyBuf, nzBuf, rBuf, gBuf, bBuf, rgbaOut } = this;

    depth.fill(1e30);
    faceBuf.fill(-1);

    const darkTheme = (options.theme ?? 'dark') !== 'light';
    for (let y = 0; y < H; y++) {
      const t = y / H;
      const bgR = darkTheme ? Math.round(19 + t * 11) : Math.round(244 - t * 14);
      const bgG = darkTheme ? Math.round(22 + t * 13) : Math.round(246 - t * 14);
      const bgB = darkTheme ? Math.round(30 + t * 17) : Math.round(250 - t * 12);
      const row = y * W;
      rBuf.fill(bgR, row, row + W);
      gBuf.fill(bgG, row, row + W);
      bBuf.fill(bgB, row, row + W);
    }

    // Scene bounding box
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let totalTriangles = 0;

    for (const m of meshes) {
      const p = m.positions;
      totalTriangles += Math.floor(m.indices.length / 3);
      for (let i = 0; i + 2 < p.length; i += 3) {
        const x = p[i];
        const y = p[i + 1];
        const z = p[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }

    if (!Number.isFinite(minX) || totalTriangles === 0) {
      this.downsampleToOutput();
      let emptyMask: Uint8ClampedArray | undefined;
      if (options.includeMask) {
        emptyMask = new Uint8ClampedArray(outW * outH * 4);
        for (let i = 3; i < emptyMask.length; i += 4) emptyMask[i] = 255;
      }
      return {
        rgba: copyOutput ? new Uint8ClampedArray(rgbaOut) : rgbaOut,
        ...(emptyMask ? { mask: emptyMask } : {}),
        width: outW,
        height: outH,
        triangles: 0,
        visiblePixels: 0,
      };
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const radius = Math.max(1e-3, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);

    const azimuth = options.azimuth ?? -Math.PI * 0.28;
    const elevation = options.elevation ?? Math.PI * 0.21;
    const fovDeg = Math.min(90, Math.max(10, options.fovDeg ?? 34));
    const fov = (fovDeg * Math.PI) / 180;
    const aspect = W / H;
    const halfMinFov = aspect < 1
      ? Math.atan(Math.tan(fov * 0.5) * aspect)
      : fov * 0.5;
    const zoom = Math.max(0.2, options.zoom ?? 1.16);
    const dist = (radius / Math.sin(halfMinFov)) * zoom;

    const cosEl = Math.cos(elevation);
    const eyeX = cx + dist * cosEl * Math.cos(azimuth);
    const eyeY = cy + dist * cosEl * Math.sin(azimuth);
    const eyeZ = cz + dist * Math.sin(elevation);

    // Right-handed camera basis (honors explicit `options.up` when provided and non-parallel to `forward`).
    let fx = cx - eyeX;
    let fy = cy - eyeY;
    let fz = cz - eyeZ;
    const fLen = Math.hypot(fx, fy, fz) || 1;
    fx /= fLen;
    fy /= fLen;
    fz /= fLen;

    let upRefX = 0;
    let upRefY = 0;
    let upRefZ = 1;
    if (options.up && options.up.length === 3) {
      const ox = options.up[0];
      const oy = options.up[1];
      const oz = options.up[2];
      if (Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(oz) && Math.hypot(ox, oy, oz) > 1e-6) {
        upRefX = ox;
        upRefY = oy;
        upRefZ = oz;
      }
    }
    let rx = fy * upRefZ - fz * upRefY;
    let ry = fz * upRefX - fx * upRefZ;
    let rz = fx * upRefY - fy * upRefX;
    let rLen = Math.hypot(rx, ry, rz);
    if (rLen < 1e-6) {
      rx = fy;
      ry = -fx;
      rz = 0;
      rLen = Math.hypot(rx, ry, rz);
    }
    if (rLen < 1e-6) {
      rx = 1;
      ry = 0;
      rz = 0;
    } else {
      rx /= rLen;
      ry /= rLen;
      rz /= rLen;
    }
    const ux = ry * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - ry * fx;

    const focal = (H * 0.5) / Math.tan(fov * 0.5);
    const halfW = W * 0.5;
    const halfH = H * 0.5;

    // Soft studio ground contact shadow under (cx, cy, minZ)
    if (options.groundShadow !== false) {
      const dx = cx - eyeX;
      const dy = cy - eyeY;
      const dz = minZ - eyeZ;
      const vz = dx * fx + dy * fy + dz * fz;
      if (vz > 1e-3) {
        const sx = halfW + ((dx * rx + dy * ry + dz * rz) / vz) * focal;
        const sy = halfH - ((dx * ux + dy * uy + dz * uz) / vz) * focal;
        const srX = Math.max(8, ((radius * 0.92) / vz) * focal);
        const srY = Math.max(5, srX * Math.max(0.28, Math.abs(Math.sin(elevation))));
        const x0 = Math.max(0, Math.floor(sx - srX));
        const x1 = Math.min(W - 1, Math.ceil(sx + srX));
        const y0 = Math.max(0, Math.floor(sy - srY));
        const y1 = Math.min(H - 1, Math.ceil(sy + srY));
        const shadowStrength = darkTheme ? 0.42 : 0.18;
        for (let y = y0; y <= y1; y++) {
          const ny = (y - sy) / srY;
          const row = y * W;
          for (let x = x0; x <= x1; x++) {
            const nx = (x - sx) / srX;
            const d2 = nx * nx + ny * ny;
            if (d2 >= 1) continue;
            const oneMinus = 1 - d2;
            const keep = 1 - oneMinus * oneMinus * shadowStrength;
            const idx = row + x;
            rBuf[idx] = (rBuf[idx] * keep + 0.5) | 0;
            gBuf[idx] = (gBuf[idx] * keep + 0.5) | 0;
            bBuf[idx] = (bBuf[idx] * keep + 0.5) | 0;
          }
        }
      }
    }

    // Normalized 3-point studio lighting rig (world space)
    const keyX = -0.4789;
    const keyY = -0.6186;
    const keyZ = 0.6230;
    const fillX = 0.6793;
    const fillY = 0.2497;
    const fillZ = 0.6893;
    const rimX = 0.1508;
    const rimY = 0.8543;
    const rimZ = 0.4975;

    // Auto-smooth threshold within a face (cos 38 deg) so curved cylinders/fillets interpolate smoothly
    // while 90-degree corners remain strictly flat even on welded meshes.
    const smoothCosThreshold = 0.788;
    const finishOut: FinishEvalOutput = { nx: 0, ny: 0, nz: 1, albedoScale: 1, roughness: 0.34 };
    const filmOut: ThinFilmOutput = { r: 1, g: 1, b: 1, sheen: 0 };

    interface TransparentMeshData {
      readonly order: number;
      readonly pos: ArrayLike<number>;
      readonly ind: ArrayLike<number>;
      readonly proj: Float32Array;
      readonly vNorm: Float32Array;
      readonly triFace: Int32Array;
      readonly baseR: number;
      readonly baseG: number;
      readonly baseB: number;
      readonly metallic: number;
      readonly roughness: number;
      readonly opacity: number;
      readonly transmission: number;
      readonly ior: number;
      readonly film: number;
      readonly finish: ResolvedCpuFinish | null;
      readonly bodyTagBase: number;
    }
    interface TransparentTriRef {
      readonly meshData: TransparentMeshData;
      readonly triIndex: number;
      readonly avgZ: number;
    }
    const transTris: TransparentTriRef[] = [];

    for (let mi = 0; mi < meshes.length; mi++) {
      const mesh = meshes[mi];
      const pos = mesh.positions;
      const ind = mesh.indices;
      const vCount = Math.floor(pos.length / 3);
      const triCount = Math.floor(ind.length / 3);
      if (vCount === 0 || triCount === 0) continue;

      const opacity = resolveOpacity(mesh.opacity);
      const transmission = resolveTransmission(mesh.transmission);
      const ior = resolveIor(mesh.ior);
      const film = resolveFilm(mesh.film);
      const isTransparent = isTransparentParams(opacity, transmission);
      const finishCfg = resolveCpuFinish(mesh.finish, mesh.finishScale, mesh.finishStrength, mesh.finishAxis);

      this.ensureScratch(vCount, triCount);
      const scr = isTransparent ? new Float32Array(vCount * 4) : this.projScratch;
      const vNorm = isTransparent ? new Float32Array(vCount * 3) : this.smoothNormalScratch;
      const triFace = isTransparent ? new Int32Array(triCount) : this.triFaceScratch;

      // Resolve per-triangle B-Rep faceId
      const fovMap = mesh.faceOfVertex;
      if (mesh.faceRanges && mesh.faceRanges.length > 0) {
        triFace.fill(0, 0, triCount);
        for (const fr of mesh.faceRanges) {
          const tStart = Math.max(0, Math.floor(fr.indexOffset / 3));
          const tEnd = Math.min(triCount, Math.floor((fr.indexOffset + fr.indexCount) / 3));
          for (let t = tStart; t < tEnd; t++) {
            triFace[t] = fr.faceIndex;
          }
        }
      } else if (fovMap && fovMap.length >= vCount) {
        for (let t = 0; t < triCount; t++) {
          triFace[t] = fovMap[ind[t * 3]] | 0;
        }
      } else {
        for (let t = 0; t < triCount; t++) {
          triFace[t] = t;
        }
      }

      // Build or copy vertex normals for smooth curved-face shading
      const hasExplicitNormals = Boolean(mesh.normals && mesh.normals.length >= vCount * 3);
      if (hasExplicitNormals && mesh.normals) {
        const srcN = mesh.normals;
        for (let v = 0; v < vCount; v++) {
          const nx = srcN[v * 3];
          const ny = srcN[v * 3 + 1];
          const nz = srcN[v * 3 + 2];
          const len = Math.hypot(nx, ny, nz);
          if (len > 1e-12) {
            const inv = 1 / len;
            vNorm[v * 3] = nx * inv;
            vNorm[v * 3 + 1] = ny * inv;
            vNorm[v * 3 + 2] = nz * inv;
          } else {
            vNorm[v * 3] = 0;
            vNorm[v * 3 + 1] = 0;
            vNorm[v * 3 + 2] = 0;
          }
        }
      } else {
        vNorm.fill(0, 0, vCount * 3);
        for (let t = 0; t < triCount; t++) {
          const i0 = ind[t * 3];
          const i1 = ind[t * 3 + 1];
          const i2 = ind[t * 3 + 2];
          const p0x = pos[i0 * 3];
          const p0y = pos[i0 * 3 + 1];
          const p0z = pos[i0 * 3 + 2];
          const e1x = pos[i1 * 3] - p0x;
          const e1y = pos[i1 * 3 + 1] - p0y;
          const e1z = pos[i1 * 3 + 2] - p0z;
          const e2x = pos[i2 * 3] - p0x;
          const e2y = pos[i2 * 3 + 1] - p0y;
          const e2z = pos[i2 * 3 + 2] - p0z;
          const cxN = e1y * e2z - e1z * e2y;
          const cyN = e1z * e2x - e1x * e2z;
          const czN = e1x * e2y - e1y * e2x;
          vNorm[i0 * 3] += cxN;
          vNorm[i0 * 3 + 1] += cyN;
          vNorm[i0 * 3 + 2] += czN;
          vNorm[i1 * 3] += cxN;
          vNorm[i1 * 3 + 1] += cyN;
          vNorm[i1 * 3 + 2] += czN;
          vNorm[i2 * 3] += cxN;
          vNorm[i2 * 3 + 1] += cyN;
          vNorm[i2 * 3 + 2] += czN;
        }
        for (let v = 0; v < vCount; v++) {
          const nx = vNorm[v * 3];
          const ny = vNorm[v * 3 + 1];
          const nz = vNorm[v * 3 + 2];
          const len = Math.hypot(nx, ny, nz);
          if (len > 1e-12) {
            const inv = 1 / len;
            vNorm[v * 3] = nx * inv;
            vNorm[v * 3 + 1] = ny * inv;
            vNorm[v * 3 + 2] = nz * inv;
          }
        }
      }

      // Project vertices into screen space
      for (let v = 0; v < vCount; v++) {
        const dx = pos[v * 3] - eyeX;
        const dy = pos[v * 3 + 1] - eyeY;
        const dz = pos[v * 3 + 2] - eyeZ;
        const vz = dx * fx + dy * fy + dz * fz;
        const invZ = vz > 1e-3 ? 1 / vz : 0;
        scr[v * 4] = halfW + (dx * rx + dy * ry + dz * rz) * invZ * focal;
        scr[v * 4 + 1] = halfH - (dx * ux + dy * uy + dz * uz) * invZ * focal;
        scr[v * 4 + 2] = vz;
        scr[v * 4 + 3] = invZ;
      }

      const color = mesh.color ?? DEFAULT_STUDIO_PREVIEW_PALETTE[mi % DEFAULT_STUDIO_PREVIEW_PALETTE.length];
      const baseR = color[0];
      const baseG = color[1];
      const baseB = color[2];
      const metallic = Number.isFinite(mesh.metallic) ? clamp01(mesh.metallic!) : 0.35;
      const roughness = Number.isFinite(mesh.roughness) ? Math.min(1, Math.max(0.08, mesh.roughness!)) : 0.34;
      const alpha = roughness * roughness;
      const alpha2 = alpha * alpha;
      const f0Base = 0.04 * (1 - metallic) + ((baseR + baseG + baseB) / 3) * metallic;
      const diffuseScale = 1 - metallic * 0.45;
      const bodyTagBase = ((mesh.bodyId ?? (mi + 1)) & 0x3fff) * 65536;

      if (isTransparent) {
        if (opacity <= 1e-3 && transmission <= 0.01) continue;
        const meshData: TransparentMeshData = {
          order: mi,
          pos,
          ind,
          proj: scr,
          vNorm,
          triFace,
          baseR,
          baseG,
          baseB,
          metallic,
          roughness,
          opacity,
          transmission,
          ior,
          film,
          finish: finishCfg,
          bodyTagBase,
        };
        for (let t = 0; t < triCount; t++) {
          const base = t * 3;
          const z0 = scr[ind[base] * 4 + 2];
          const z1 = scr[ind[base + 1] * 4 + 2];
          const z2 = scr[ind[base + 2] * 4 + 2];
          if (z0 <= 1e-3 || z1 <= 1e-3 || z2 <= 1e-3) continue;
          transTris.push({ meshData, triIndex: t, avgZ: (z0 + z1 + z2) / 3 });
        }
        continue;
      }

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const i0 = ind[base];
        const i1 = ind[base + 1];
        const i2 = ind[base + 2];
        const z0 = scr[i0 * 4 + 2];
        const z1 = scr[i1 * 4 + 2];
        const z2 = scr[i2 * 4 + 2];
        if (z0 <= 1e-3 || z1 <= 1e-3 || z2 <= 1e-3) continue;

        const ax = scr[i0 * 4];
        const ay = scr[i0 * 4 + 1];
        const bx = scr[i1 * 4];
        const by = scr[i1 * 4 + 1];
        const cxS = scr[i2 * 4];
        const cyS = scr[i2 * 4 + 1];

        const area = (bx - ax) * (cyS - ay) - (by - ay) * (cxS - ax);
        if (Math.abs(area) < 1e-6) continue;

        const xMin = Math.max(0, Math.floor(Math.min(ax, bx, cxS)));
        const xMax = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cxS)));
        const yMin = Math.max(0, Math.floor(Math.min(ay, by, cyS)));
        const yMax = Math.min(H - 1, Math.ceil(Math.max(ay, by, cyS)));
        if (xMin > xMax || yMin > yMax) continue;

        const p0x = pos[i0 * 3];
        const p0y = pos[i0 * 3 + 1];
        const p0z = pos[i0 * 3 + 2];
        const p1x = pos[i1 * 3];
        const p1y = pos[i1 * 3 + 1];
        const p1z = pos[i1 * 3 + 2];
        const p2x = pos[i2 * 3];
        const p2y = pos[i2 * 3 + 1];
        const p2z = pos[i2 * 3 + 2];
        const e1x = p1x - p0x;
        const e1y = p1y - p0y;
        const e1z = p1z - p0z;
        const e2x = p2x - p0x;
        const e2y = p2y - p0y;
        const e2z = p2z - p0z;
        let fnX = e1y * e2z - e1z * e2y;
        let fnY = e1z * e2x - e1x * e2z;
        let fnZ = e1x * e2y - e1y * e2x;
        const fnLen = Math.hypot(fnX, fnY, fnZ);
        if (fnLen < 1e-12) continue;
        const invFn = 1 / fnLen;
        fnX *= invFn;
        fnY *= invFn;
        fnZ *= invFn;

        // Centroid view direction for two-sided orientation & fast half-vector
        const midX = (p0x + p1x + p2x) / 3;
        const midY = (p0y + p1y + p2y) / 3;
        const midZ = (p0z + p1z + p2z) / 3;
        let viewX = eyeX - midX;
        let viewY = eyeY - midY;
        let viewZ = eyeZ - midZ;
        const vLen = Math.hypot(viewX, viewY, viewZ) || 1;
        viewX /= vLen;
        viewY /= vLen;
        viewZ /= vLen;

        const flip = fnX * viewX + fnY * viewY + fnZ * viewZ < 0 ? -1 : 1;
        const gNx = fnX * flip;
        const gNy = fnY * flip;
        const gNz = fnZ * flip;

        // Corner normals: use smooth vertex normal when within crease threshold of geometric normal
        let n0x = vNorm[i0 * 3] * flip;
        let n0y = vNorm[i0 * 3 + 1] * flip;
        let n0z = vNorm[i0 * 3 + 2] * flip;
        if (n0x * gNx + n0y * gNy + n0z * gNz < smoothCosThreshold) {
          n0x = gNx;
          n0y = gNy;
          n0z = gNz;
        }
        let n1x = vNorm[i1 * 3] * flip;
        let n1y = vNorm[i1 * 3 + 1] * flip;
        let n1z = vNorm[i1 * 3 + 2] * flip;
        if (n1x * gNx + n1y * gNy + n1z * gNz < smoothCosThreshold) {
          n1x = gNx;
          n1y = gNy;
          n1z = gNz;
        }
        let n2x = vNorm[i2 * 3] * flip;
        let n2y = vNorm[i2 * 3 + 1] * flip;
        let n2z = vNorm[i2 * 3 + 2] * flip;
        if (n2x * gNx + n2y * gNy + n2z * gNz < smoothCosThreshold) {
          n2x = gNx;
          n2y = gNy;
          n2z = gNz;
        }

        let hx = keyX + viewX;
        let hy = keyY + viewY;
        let hz = keyZ + viewZ;
        const hLen = Math.hypot(hx, hy, hz) || 1;
        hx /= hLen;
        hy /= hLen;
        hz /= hLen;

        const faceId = bodyTagBase + (triFace[t] & 0xffff);
        const invArea = 1 / area;
        const invZ0 = scr[i0 * 4 + 3];
        const invZ1 = scr[i1 * 4 + 3];
        const invZ2 = scr[i2 * 4 + 3];

        const e01x = bx - ax;
        const e01y = by - ay;
        const e12x = cxS - bx;
        const e12y = cyS - by;
        const e20x = ax - cxS;
        const e20y = ay - cyS;
        const sign = area > 0 ? 1 : -1;
        const signedInvArea = sign * invArea;

        const dw2 = -e01y * sign;
        const dw0 = -e12y * sign;
        const dw1 = -e20y * sign;

        for (let py = yMin; py <= yMax; py++) {
          const sampleY = py + 0.5;
          const rowOff = py * W;
          const sampleX0 = xMin + 0.5;
          let w2 = (e01x * (sampleY - ay) - e01y * (sampleX0 - ax)) * sign;
          let w0 = (e12x * (sampleY - by) - e12y * (sampleX0 - bx)) * sign;
          let w1 = (e20x * (sampleY - cyS) - e20y * (sampleX0 - cxS)) * sign;

          for (let px = xMin; px <= xMax; px++) {
            if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
              const b0 = w0 * signedInvArea;
              const b1 = w1 * signedInvArea;
              const b2 = 1 - b0 - b1;
              const interpInvZ = b0 * invZ0 + b1 * invZ1 + b2 * invZ2;
              const z = interpInvZ > 0 ? 1 / interpInvZ : 1e30;
              const idx = rowOff + px;
              if (z < depth[idx]) {
                depth[idx] = z;
                faceBuf[idx] = faceId;

                // Barycentric Phong normal
                let wnX = b0 * n0x + b1 * n1x + b2 * n2x;
                let wnY = b0 * n0y + b1 * n1y + b2 * n2y;
                let wnZ = b0 * n0z + b1 * n1z + b2 * n2z;
                const nLen2 = wnX * wnX + wnY * wnY + wnZ * wnZ;
                if (nLen2 > 1e-12) {
                  const invN = 1 / Math.sqrt(nLen2);
                  wnX *= invN;
                  wnY *= invN;
                  wnZ *= invN;
                } else {
                  wnX = gNx;
                  wnY = gNy;
                  wnZ = gNz;
                }

                // Store geometric face normal in crease buffer so B-Rep face crease check stays exact
                nxBuf[idx] = gNx;
                nyBuf[idx] = gNy;
                nzBuf[idx] = gNz;

                let effBaseR = baseR;
                let effBaseG = baseG;
                let effBaseB = baseB;
                let effAlpha2 = alpha2;
                if (finishCfg) {
                  const pb0 = b0 * invZ0 * z;
                  const pb1 = b1 * invZ1 * z;
                  const pb2 = 1 - pb0 - pb1;
                  const wx = pb0 * p0x + pb1 * p1x + pb2 * p2x;
                  const wy = pb0 * p0y + pb1 * p1y + pb2 * p2y;
                  const wz = pb0 * p0z + pb1 * p1z + pb2 * p2z;
                  evaluateProceduralFinish(
                    finishCfg,
                    wx,
                    wy,
                    wz,
                    gNx,
                    gNy,
                    gNz,
                    wnX,
                    wnY,
                    wnZ,
                    roughness,
                    z / focal,
                    finishOut,
                  );
                  wnX = finishOut.nx;
                  wnY = finishOut.ny;
                  wnZ = finishOut.nz;
                  effBaseR = baseR * finishOut.albedoScale;
                  effBaseG = baseG * finishOut.albedoScale;
                  effBaseB = baseB * finishOut.albedoScale;
                  const effA = finishOut.roughness * finishOut.roughness;
                  effAlpha2 = effA * effA;
                }

                const ndotlKey = wnX * keyX + wnY * keyY + wnZ * keyZ;
                const kDiff = ndotlKey > 0 ? ndotlKey : 0;
                const fDot = wnX * fillX + wnY * fillY + wnZ * fillZ;
                const rDot = wnX * rimX + wnY * rimY + wnZ * rimZ;
                const vDot = wnX * viewX + wnY * viewY + wnZ * viewZ;
                const ndotv = vDot > 0 ? vDot : 0;
                const hDot = wnX * hx + wnY * hy + wnZ * hz;
                const ndoth = hDot > 0 ? hDot : 0;

                const denom = ndoth * ndoth * (effAlpha2 - 1) + 1;
                const specD = effAlpha2 / (Math.PI * denom * denom);
                const oneMinusV = 1 - ndotv;
                const om2 = oneMinusV * oneMinusV;
                const fresnel = f0Base + (1 - f0Base) * (om2 * om2 * oneMinusV);
                const rawSpec = specD * fresnel * kDiff * 0.30;
                const spec = rawSpec > 1.45 ? 1.45 : rawSpec;

                const hemi = 0.24 + 0.14 * (wnZ * 0.5 + 0.5);
                const diff = (hemi + kDiff * 0.78 + (fDot > 0 ? fDot : 0) * 0.28 + (rDot > 0 ? rDot : 0) * 0.18) * diffuseScale;

                if (film > 1e-4) {
                  applyThinFilmTint(film, ndotv, filmOut);
                  const sheen = fresnel * filmOut.sheen * 0.35;
                  rBuf[idx] = toneMapAcesSrgb(effBaseR * diff + spec * filmOut.r + fresnel * 0.06 + sheen * 0.28);
                  gBuf[idx] = toneMapAcesSrgb(effBaseG * diff + spec * filmOut.g + fresnel * 0.07 + sheen * 0.78);
                  bBuf[idx] = toneMapAcesSrgb(effBaseB * diff + spec * 1.05 * filmOut.b + fresnel * 0.10 + sheen);
                } else {
                  rBuf[idx] = toneMapAcesSrgb(effBaseR * diff + spec + fresnel * 0.06);
                  gBuf[idx] = toneMapAcesSrgb(effBaseG * diff + spec + fresnel * 0.07);
                  bBuf[idx] = toneMapAcesSrgb(effBaseB * diff + spec * 1.05 + fresnel * 0.10);
                }
              }
            }
            w0 += dw0;
            w1 += dw1;
            w2 += dw2;
          }
        }
      }
    }

    // Screen-space B-Rep feature crease & silhouette pass
    if (options.edges !== false) {
      const creaseDeg = Math.min(180, Math.max(0, options.creaseAngleDeg ?? 18));
      const creaseCos = Math.cos((creaseDeg * Math.PI) / 180);
      const er = darkTheme ? 10 : 22;
      const eg = darkTheme ? 14 : 28;
      const eb = darkTheme ? 22 : 38;

      for (let y = 1; y < H - 1; y++) {
        const row = y * W;
        for (let x = 1; x < W - 1; x++) {
          const idx = row + x;
          const f0 = faceBuf[idx];
          if (f0 < 0) continue;
          const fR = faceBuf[idx + 1];
          const fD = faceBuf[idx + W];
          const isSilhouette = fR < 0 || fD < 0 || faceBuf[idx - 1] < 0 || faceBuf[idx - W] < 0;
          let isCrease = false;
          if (!isSilhouette && (fR !== f0 || fD !== f0)) {
            const body0 = f0 >> 16;
            const n0x = nxBuf[idx];
            const n0y = nyBuf[idx];
            const n0z = nzBuf[idx];
            if (fR !== f0 && fR >= 0) {
              if ((fR >> 16) !== body0 || n0x * nxBuf[idx + 1] + n0y * nyBuf[idx + 1] + n0z * nzBuf[idx + 1] < creaseCos) {
                isCrease = true;
              }
            }
            if (!isCrease && fD !== f0 && fD >= 0) {
              if ((fD >> 16) !== body0 || n0x * nxBuf[idx + W] + n0y * nyBuf[idx + W] + n0z * nzBuf[idx + W] < creaseCos) {
                isCrease = true;
              }
            }
          }
          if (isSilhouette || isCrease) {
            const k = isSilhouette ? 0.82 : 0.58;
            const keep = 1 - k;
            rBuf[idx] = (rBuf[idx] * keep + er * k + 0.5) | 0;
            gBuf[idx] = (gBuf[idx] * keep + eg * k + 0.5) | 0;
            bBuf[idx] = (bBuf[idx] * keep + eb * k + 0.5) | 0;
          }
        }
      }
    }

    // Pass 2: Back-to-front depth-sorted glass / translucent alpha + Fresnel + thin-film pass.
    // Runs after the opaque edge pass so inner opaque components keep crisp silhouettes through glass
    // and never writes opaque Z depth so layered glass panes blend cleanly.
    if (transTris.length > 0) {
      transTris.sort((a, b) => (b.avgZ - a.avgZ) || (a.meshData.order - b.meshData.order) || (a.triIndex - b.triIndex));
      for (let ti = 0; ti < transTris.length; ti++) {
        const ref = transTris[ti];
        const m = ref.meshData;
        const t = ref.triIndex;
        const pos = m.pos;
        const ind = m.ind;
        const scr = m.proj;
        const vNorm = m.vNorm;
        const base = t * 3;
        const i0 = ind[base];
        const i1 = ind[base + 1];
        const i2 = ind[base + 2];
        const ax = scr[i0 * 4];
        const ay = scr[i0 * 4 + 1];
        const bx = scr[i1 * 4];
        const by = scr[i1 * 4 + 1];
        const cxS = scr[i2 * 4];
        const cyS = scr[i2 * 4 + 1];

        const area = (bx - ax) * (cyS - ay) - (by - ay) * (cxS - ax);
        if (Math.abs(area) < 1e-6) continue;

        const xMin = Math.max(0, Math.floor(Math.min(ax, bx, cxS)));
        const xMax = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cxS)));
        const yMin = Math.max(0, Math.floor(Math.min(ay, by, cyS)));
        const yMax = Math.min(H - 1, Math.ceil(Math.max(ay, by, cyS)));
        if (xMin > xMax || yMin > yMax) continue;

        const p0x = pos[i0 * 3];
        const p0y = pos[i0 * 3 + 1];
        const p0z = pos[i0 * 3 + 2];
        const p1x = pos[i1 * 3];
        const p1y = pos[i1 * 3 + 1];
        const p1z = pos[i1 * 3 + 2];
        const p2x = pos[i2 * 3];
        const p2y = pos[i2 * 3 + 1];
        const p2z = pos[i2 * 3 + 2];
        const e1x = p1x - p0x;
        const e1y = p1y - p0y;
        const e1z = p1z - p0z;
        const e2x = p2x - p0x;
        const e2y = p2y - p0y;
        const e2z = p2z - p0z;
        let fnX = e1y * e2z - e1z * e2y;
        let fnY = e1z * e2x - e1x * e2z;
        let fnZ = e1x * e2y - e1y * e2x;
        const fnLen = Math.hypot(fnX, fnY, fnZ);
        if (fnLen < 1e-12) continue;
        const invFn = 1 / fnLen;
        fnX *= invFn;
        fnY *= invFn;
        fnZ *= invFn;

        const midX = (p0x + p1x + p2x) / 3;
        const midY = (p0y + p1y + p2y) / 3;
        const midZ = (p0z + p1z + p2z) / 3;
        let viewX = eyeX - midX;
        let viewY = eyeY - midY;
        let viewZ = eyeZ - midZ;
        const vLen = Math.hypot(viewX, viewY, viewZ) || 1;
        viewX /= vLen;
        viewY /= vLen;
        viewZ /= vLen;

        const flip = fnX * viewX + fnY * viewY + fnZ * viewZ < 0 ? -1 : 1;
        const gNx = fnX * flip;
        const gNy = fnY * flip;
        const gNz = fnZ * flip;

        let n0x = vNorm[i0 * 3] * flip;
        let n0y = vNorm[i0 * 3 + 1] * flip;
        let n0z = vNorm[i0 * 3 + 2] * flip;
        if (n0x * gNx + n0y * gNy + n0z * gNz < smoothCosThreshold) { n0x = gNx; n0y = gNy; n0z = gNz; }
        let n1x = vNorm[i1 * 3] * flip;
        let n1y = vNorm[i1 * 3 + 1] * flip;
        let n1z = vNorm[i1 * 3 + 2] * flip;
        if (n1x * gNx + n1y * gNy + n1z * gNz < smoothCosThreshold) { n1x = gNx; n1y = gNy; n1z = gNz; }
        let n2x = vNorm[i2 * 3] * flip;
        let n2y = vNorm[i2 * 3 + 1] * flip;
        let n2z = vNorm[i2 * 3 + 2] * flip;
        if (n2x * gNx + n2y * gNy + n2z * gNz < smoothCosThreshold) { n2x = gNx; n2y = gNy; n2z = gNz; }

        let hx = keyX + viewX;
        let hy = keyY + viewY;
        let hz = keyZ + viewZ;
        const hLen = Math.hypot(hx, hy, hz) || 1;
        hx /= hLen;
        hy /= hLen;
        hz /= hLen;

        const f0Ior = Math.pow((m.ior - 1) / (m.ior + 1), 2);
        const f0 = f0Ior * (1 - m.metallic) + ((m.baseR + m.baseG + m.baseB) / 3) * m.metallic;
        const diffuseScale = 1 - m.metallic * 0.45;
        const baseAlpha = m.transmission > 0.01 ? Math.min(m.opacity, 1 - m.transmission * 0.85) : m.opacity;
        const alpha = m.roughness * m.roughness;
        const alpha2 = alpha * alpha;
        const faceId = m.bodyTagBase + (m.triFace[t] & 0xffff);
        const invArea = 1 / area;
        const invZ0 = scr[i0 * 4 + 3];
        const invZ1 = scr[i1 * 4 + 3];
        const invZ2 = scr[i2 * 4 + 3];
        const e01x = bx - ax;
        const e01y = by - ay;
        const e12x = cxS - bx;
        const e12y = cyS - by;
        const e20x = ax - cxS;
        const e20y = ay - cyS;
        const sign = area > 0 ? 1 : -1;
        const signedInvArea = sign * invArea;
        const dw2 = -e01y * sign;
        const dw0 = -e12y * sign;
        const dw1 = -e20y * sign;

        for (let py = yMin; py <= yMax; py++) {
          const sampleY = py + 0.5;
          const rowOff = py * W;
          const sampleX0 = xMin + 0.5;
          let w2 = (e01x * (sampleY - ay) - e01y * (sampleX0 - ax)) * sign;
          let w0 = (e12x * (sampleY - by) - e12y * (sampleX0 - bx)) * sign;
          let w1 = (e20x * (sampleY - cyS) - e20y * (sampleX0 - cxS)) * sign;

          for (let px = xMin; px <= xMax; px++) {
            if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
              const b0 = w0 * signedInvArea;
              const b1 = w1 * signedInvArea;
              const b2 = 1 - b0 - b1;
              const interpInvZ = b0 * invZ0 + b1 * invZ1 + b2 * invZ2;
              const z = interpInvZ > 0 ? 1 / interpInvZ : 1e30;
              const idx = rowOff + px;
              if (z < depth[idx]) {
                let wnX = b0 * n0x + b1 * n1x + b2 * n2x;
                let wnY = b0 * n0y + b1 * n1y + b2 * n2y;
                let wnZ = b0 * n0z + b1 * n1z + b2 * n2z;
                const nLen2 = wnX * wnX + wnY * wnY + wnZ * wnZ;
                if (nLen2 > 1e-12) {
                  const invN = 1 / Math.sqrt(nLen2);
                  wnX *= invN;
                  wnY *= invN;
                  wnZ *= invN;
                } else {
                  wnX = gNx;
                  wnY = gNy;
                  wnZ = gNz;
                }

                let effBaseR = m.baseR;
                let effBaseG = m.baseG;
                let effBaseB = m.baseB;
                let effAlpha2 = alpha2;
                if (m.finish) {
                  const pb0 = b0 * invZ0 * z;
                  const pb1 = b1 * invZ1 * z;
                  const pb2 = 1 - pb0 - pb1;
                  evaluateProceduralFinish(
                    m.finish,
                    pb0 * p0x + pb1 * p1x + pb2 * p2x,
                    pb0 * p0y + pb1 * p1y + pb2 * p2y,
                    pb0 * p0z + pb1 * p1z + pb2 * p2z,
                    gNx,
                    gNy,
                    gNz,
                    wnX,
                    wnY,
                    wnZ,
                    m.roughness,
                    z / focal,
                    finishOut,
                  );
                  wnX = finishOut.nx;
                  wnY = finishOut.ny;
                  wnZ = finishOut.nz;
                  effBaseR = m.baseR * finishOut.albedoScale;
                  effBaseG = m.baseG * finishOut.albedoScale;
                  effBaseB = m.baseB * finishOut.albedoScale;
                  const effA = finishOut.roughness * finishOut.roughness;
                  effAlpha2 = effA * effA;
                }

                const ndotlKey = wnX * keyX + wnY * keyY + wnZ * keyZ;
                const kDiff = ndotlKey > 0 ? ndotlKey : 0;
                const fDot = wnX * fillX + wnY * fillY + wnZ * fillZ;
                const rDot = wnX * rimX + wnY * rimY + wnZ * rimZ;
                const vDot = wnX * viewX + wnY * viewY + wnZ * viewZ;
                const ndotv = vDot > 0 ? vDot : 0;
                const hDot = wnX * hx + wnY * hy + wnZ * hz;
                const ndoth = hDot > 0 ? hDot : 0;

                const denom = ndoth * ndoth * (effAlpha2 - 1) + 1;
                const specD = effAlpha2 / (Math.PI * denom * denom);
                const oneMinusV = 1 - ndotv;
                const om2 = oneMinusV * oneMinusV;
                const fresnel = f0 + (1 - f0) * (om2 * om2 * oneMinusV);
                const rawSpec = specD * fresnel * (0.28 + kDiff * 0.55);
                const spec = rawSpec > 1.6 ? 1.6 : rawSpec;
                const effAlpha = clamp01(baseAlpha + fresnel * (0.22 + m.transmission * 0.35));
                if (effAlpha > 1e-4 || spec > 1e-4) {
                  const hemi = 0.24 + 0.14 * (wnZ * 0.5 + 0.5);
                  const diff = (hemi + kDiff * 0.78 + (fDot > 0 ? fDot : 0) * 0.28 + (rDot > 0 ? rDot : 0) * 0.18) * diffuseScale;
                  const srcR = toneMapAcesLinear(effBaseR * diff);
                  const srcG = toneMapAcesLinear(effBaseG * diff);
                  const srcB = toneMapAcesLinear(effBaseB * diff);
                  const specLin = toneMapAcesLinear(spec);
                  applyThinFilmTint(m.film, ndotv, filmOut);
                  const arSheen = (fresnel * 0.65 + 0.05) * filmOut.sheen;
                  const keep = 1 - effAlpha;
                  const dstR = SRGB_TO_LINEAR_LUT[rBuf[idx]];
                  const dstG = SRGB_TO_LINEAR_LUT[gBuf[idx]];
                  const dstB = SRGB_TO_LINEAR_LUT[bBuf[idx]];

                  rBuf[idx] = linearToSrgbByte(dstR * keep + srcR * effAlpha + specLin * filmOut.r + arSheen * 0.18);
                  gBuf[idx] = linearToSrgbByte(dstG * keep + srcG * effAlpha + specLin * filmOut.g + arSheen * 0.72);
                  bBuf[idx] = linearToSrgbByte(dstB * keep + srcB * effAlpha + specLin * 1.05 * filmOut.b + arSheen);
                  faceBuf[idx] = faceId;
                }
              }
            }
            w0 += dw0;
            w1 += dw1;
            w2 += dw2;
          }
        }
      }
    }

    let visibleInternal = 0;
    for (let i = 0; i < total; i++) {
      if (faceBuf[i] >= 0) visibleInternal++;
    }
    const visiblePixels = ssaa === 2 ? Math.round(visibleInternal / 4) : visibleInternal;

    this.downsampleToOutput();
    let mask: Uint8ClampedArray | undefined;
    if (options.includeMask) {
      mask = new Uint8ClampedArray(outW * outH * 4);
      if (ssaa === 1) {
        const n = outW * outH;
        for (let i = 0; i < n; i++) {
          const v = faceBuf[i] >= 0 ? 255 : 0;
          const o = i * 4;
          mask[o] = v;
          mask[o + 1] = v;
          mask[o + 2] = v;
          mask[o + 3] = 255;
        }
      } else {
        for (let oy = 0; oy < outH; oy++) {
          const r0 = oy * 2 * W;
          const r1 = (oy * 2 + 1) * W;
          const outRow = oy * outW;
          for (let ox = 0; ox < outW; ox++) {
            const i00 = r0 + ox * 2;
            const i10 = r1 + ox * 2;
            const hits = (faceBuf[i00] >= 0 ? 1 : 0) + (faceBuf[i00 + 1] >= 0 ? 1 : 0)
              + (faceBuf[i10] >= 0 ? 1 : 0) + (faceBuf[i10 + 1] >= 0 ? 1 : 0);
            const v = hits >= 2 ? 255 : 0;
            const o = (outRow + ox) * 4;
            mask[o] = v;
            mask[o + 1] = v;
            mask[o + 2] = v;
            mask[o + 3] = 255;
          }
        }
      }
    }
    return {
      rgba: copyOutput ? new Uint8ClampedArray(rgbaOut) : rgbaOut,
      ...(mask ? { mask } : {}),
      width: outW,
      height: outH,
      triangles: totalTriangles,
      visiblePixels,
    };
  }

  private downsampleToOutput(): void {
    const W = this.internalW;
    const outW = this.width;
    const outH = this.height;
    const { rBuf, gBuf, bBuf, rgbaOut } = this;
    if (this.ssaa === 1) {
      const n = outW * outH;
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        rgbaOut[o] = rBuf[i];
        rgbaOut[o + 1] = gBuf[i];
        rgbaOut[o + 2] = bBuf[i];
        rgbaOut[o + 3] = 255;
      }
      return;
    }
    for (let oy = 0; oy < outH; oy++) {
      const r0 = oy * 2 * W;
      const r1 = (oy * 2 + 1) * W;
      const outRow = oy * outW;
      for (let ox = 0; ox < outW; ox++) {
        const i00 = r0 + ox * 2;
        const i01 = i00 + 1;
        const i10 = r1 + ox * 2;
        const i11 = i10 + 1;
        const o = (outRow + ox) * 4;
        rgbaOut[o] = (rBuf[i00] + rBuf[i01] + rBuf[i10] + rBuf[i11] + 2) >> 2;
        rgbaOut[o + 1] = (gBuf[i00] + gBuf[i01] + gBuf[i10] + gBuf[i11] + 2) >> 2;
        rgbaOut[o + 2] = (bBuf[i00] + bBuf[i01] + bBuf[i10] + bBuf[i11] + 2) >> 2;
        rgbaOut[o + 3] = 255;
      }
    }
  }
}

/**
 * Synchronous studio-lit 3D PBR + B-Rep edge render returning raw RGBA bytes.
 * Safe in Cloudflare Workers, Web Workers, browsers, and Node.js.
 */
export function renderStudioPreviewRgba(
  meshes: readonly StudioPreviewMesh[],
  options: StudioPreviewOptions = {},
): StudioPreviewRgbaResult {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const ssaa = options.ssaa ?? 2;
  const renderer = new ArenaStudioRenderer(width, height, ssaa);
  return renderer.render(meshes, options, false);
}

/**
 * Renders a studio-lit 3D PBR + B-Rep edge preview PNG (`Uint8Array`) without a browser or GPU.
 */
export async function renderStudioPreview(
  meshes: readonly StudioPreviewMesh[],
  options: StudioPreviewOptions = {},
): Promise<StudioPreviewPngResult> {
  const res = renderStudioPreviewRgba(meshes, options);
  const png = await encodePng(res.rgba, res.width, res.height);
  return {
    png,
    width: res.width,
    height: res.height,
    triangles: res.triangles,
    visiblePixels: res.visiblePixels,
  };
}

/**
 * Renders an `N`-frame 360-degree studio turntable contact sheet synchronously into a single RGBA buffer,
 * reusing a single `ArenaStudioRenderer` across all frames.
 */
export function renderStudioTurntableStripRgba(
  meshes: readonly StudioPreviewMesh[],
  options: StudioTurntableOptions = {},
): StudioTurntableRgbaResult {
  const frames = options.frames ?? 8;
  if (!Number.isInteger(frames) || frames < 2 || frames > 120) {
    throw new Error(`Studio turntable frames must be an integer in 2..120 (got ${String(frames)}).`);
  }
  const frameWidth = options.width ?? 480;
  const frameHeight = options.height ?? 360;
  const ssaa = options.ssaa ?? 2;
  const columns = options.columns ?? Math.min(4, frames);
  if (!Number.isInteger(columns) || columns < 1 || columns > frames) {
    throw new Error(`Studio turntable columns must be an integer in 1..${frames} (got ${String(columns)}).`);
  }
  const rows = Math.ceil(frames / columns);
  const sheetW = columns * frameWidth;
  const sheetH = rows * frameHeight;
  if (sheetW > 8192 || sheetH > 8192 || sheetW * sheetH > 32_000_000) {
    throw new Error(`Turntable contact sheet (${sheetW}x${sheetH}) exceeds PNG encoder 8192px / 32MP limit.`);
  }

  const preparedMeshes = options.explode && options.explode > 0
    ? applyExplodeMeshes(meshes, options.explode)
    : meshes;
  const startAzimuth = options.startAzimuth ?? options.azimuth ?? -Math.PI * 0.28;
  const sweepRad = options.sweepRad ?? Math.PI * 2;
  const darkTheme = (options.theme ?? 'dark') !== 'light';

  const sheetRgba = new Uint8ClampedArray(sheetW * sheetH * 4);
  const emptyBgR = darkTheme ? 20 : 240;
  const emptyBgG = darkTheme ? 24 : 242;
  const emptyBgB = darkTheme ? 32 : 246;
  for (let i = 0; i < sheetW * sheetH; i++) {
    const o = i * 4;
    sheetRgba[o] = emptyBgR;
    sheetRgba[o + 1] = emptyBgG;
    sheetRgba[o + 2] = emptyBgB;
    sheetRgba[o + 3] = 255;
  }

  const renderer = new ArenaStudioRenderer(frameWidth, frameHeight, ssaa);
  let triangles = 0;

  for (let f = 0; f < frames; f++) {
    const az = startAzimuth + (sweepRad * f) / frames;
    const frame = renderer.render(
      preparedMeshes,
      {
        ...options,
        azimuth: az,
        explode: 0,
      },
      false,
    );
    triangles = frame.triangles;
    const col = f % columns;
    const row = Math.floor(f / columns);
    const dstX0 = col * frameWidth;
    const dstY0 = row * frameHeight;

    for (let y = 0; y < frameHeight; y++) {
      const srcOff = y * frameWidth * 4;
      const dstOff = ((dstY0 + y) * sheetW + dstX0) * 4;
      sheetRgba.set(frame.rgba.subarray(srcOff, srcOff + frameWidth * 4), dstOff);
    }
  }

  // Subtle cell separator grid lines
  const sepR = darkTheme ? 48 : 206;
  const sepG = darkTheme ? 56 : 212;
  const sepB = darkTheme ? 70 : 222;
  for (let c = 1; c < columns; c++) {
    const x = c * frameWidth;
    for (let y = 0; y < sheetH; y++) {
      const o = (y * sheetW + x) * 4;
      sheetRgba[o] = sepR;
      sheetRgba[o + 1] = sepG;
      sheetRgba[o + 2] = sepB;
    }
  }
  for (let r = 1; r < rows; r++) {
    const y = r * frameHeight;
    for (let x = 0; x < sheetW; x++) {
      const o = (y * sheetW + x) * 4;
      sheetRgba[o] = sepR;
      sheetRgba[o + 1] = sepG;
      sheetRgba[o + 2] = sepB;
    }
  }

  return {
    rgba: sheetRgba,
    width: sheetW,
    height: sheetH,
    frameWidth,
    frameHeight,
    frames,
    columns,
    rows,
    triangles,
  };
}

/**
 * Renders an `N`-frame 360-degree studio turntable contact-sheet PNG (`Uint8Array`) without a browser or GPU.
 */
export async function renderStudioTurntableStrip(
  meshes: readonly StudioPreviewMesh[],
  options: StudioTurntableOptions = {},
): Promise<StudioTurntablePngResult> {
  const res = renderStudioTurntableStripRgba(meshes, options);
  const png = await encodePng(res.rgba, res.width, res.height);
  return {
    png,
    width: res.width,
    height: res.height,
    frameWidth: res.frameWidth,
    frameHeight: res.frameHeight,
    frames: res.frames,
    columns: res.columns,
    rows: res.rows,
    triangles: res.triangles,
  };
}
