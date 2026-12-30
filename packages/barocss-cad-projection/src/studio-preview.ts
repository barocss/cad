import type { Brep } from '@barocss/cad';
import { preparedMeshFor } from './fill-visibility.js';
import { encodePng } from './png.js';
import { clipMeshWithSectionCap } from './section-cap.js';
import {
  SRGB_TO_LINEAR_LUT,
  applyThinFilmTint,
  clamp01,
  evaluateProceduralFinish,
  ggxAniso,
  inferCarbonWrapGeometry,
  inferRotationalFinishAxis,
  inferWoodGrainAxis,
  isRotationalCpuFinish,
  isTransparentParams,
  linearToSrgbByte,
  resolveCpuFinish,
  resolveFilm,
  resolveIor,
  resolveOpacity,
  resolveTransmission,
  sampleStudioEnv,
  toneMapAcesSrgb,
  toneMapHdrRgb,
  type FinishEvalOutput,
  type HdrSrgbOut,
  type ResolvedCpuFinish,
  type StudioEnvSample,
  type ThinFilmOutput,
} from './studio-preview-materials.js';

export type StudioPreviewTheme = 'dark' | 'light';

export interface StudioPreviewSectionPlane {
  /** Half-space inward normal: points with `dot(normal, p) >= offset` are kept. */
  readonly normal: readonly [number, number, number];
  /** Signed plane offset along `normal`. */
  readonly offset: number;
  /** Optional linear RGB color for generated solid cutaway cap polygons (defaults to CAD amber `#f5b938`). */
  readonly capColor?: readonly [number, number, number];
  /** Optional linear RGB color for cut-edge contour outline along section cap boundaries. */
  readonly outlineColor?: readonly [number, number, number];
  /** Optional section outline stroke width in output pixels (`0.5..8`, default `1.8`). */
  readonly outlineWidth?: number;
}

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
  /** Roughness factor in `[0.02, 1]` (default `0.34`). */
  readonly roughness?: number;
  /** Optional clearcoat intensity in `[0, 1]` (default `0`). */
  readonly clearcoat?: number;
  /** Optional clearcoat roughness in `[0.02, 1]` (default `0.08`). */
  readonly clearcoatRoughness?: number;
  /** Optional linear RGB emissive color in `[0, 1]`. */
  readonly emissive?: readonly [number, number, number];
  /** Optional emissive intensity multiplier (`>= 0`, default `0`). */
  readonly emissiveStrength?: number;
  /** Opacity factor in `[0, 1]` (default `1`). Values `< 0.999` use the 2-pass transparent renderer. */
  readonly opacity?: number;
  /** Dielectric glass transmission in `[0, 1]` (default `0`). Values `> 0.01` use the 2-pass glass renderer. */
  readonly transmission?: number;
  /** Dielectric index of refraction in `[1, 3]` (default `1.5`). */
  readonly ior?: number;
  /** Thin-film optical AR coating intensity in `[0, 1]` (default `0`). */
  readonly film?: number;
  /** Procedural surface finish name (e.g. `'straight_knurl'`, `'knurled'`, `'brushed_metal'`, `'turned'`, `'wood_grain'`, `'leather_grain'`, `'bead_blasted'`, `'carbon_weave'`, `'cast_grain'`, `'wire_mesh'`). */
  readonly finish?: string;
  /** Procedural finish feature scale in world mm (`> 0`). */
  readonly finishScale?: number;
  /** Procedural finish modulation strength in `[0, 1]`. */
  readonly finishStrength?: number;
  /** Optional world-space axis for directional finishes (`straight_knurl`, `brushed_metal`, `turned`, `wood_grain`). */
  readonly finishAxis?: readonly [number, number, number];
  /** Optional world-space origin for concentric finishes (`turned`; defaults to mesh bbox center). */
  readonly finishOrigin?: readonly [number, number, number];
  /** Optional stable integer body identifier for multi-body silhouette/crease isolation. */
  readonly bodyId?: number;
  /** Render as translucent Fresnel ghost isolate shell without casting ground shadows (#6063). */
  readonly ghost?: boolean;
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
  /** Camera projection mode (`'perspective'` or `'orthographic'`, default `'perspective'`). */
  readonly projection?: 'perspective' | 'orthographic';
  /** Vertical field of view in degrees (`10..90`, default `34`). Ignored when `projection === 'orthographic'`. */
  readonly fovDeg?: number;
  /** Camera distance multiplier relative to tight bounding sphere (`> 0.2`, default `1.16`). */
  readonly zoom?: number;
  /** Optional viewport fill fraction in `(0, 1]` (overrides default padding/zoom for 1:1 WebGPU/CPU framing parity). */
  readonly fill?: number;
  /** Normal crease threshold in degrees between distinct B-Rep faces (`0..180`, default `18`). */
  readonly creaseAngleDeg?: number;
  /** Render soft studio contact shadow under the assembly minimum Z plane (default `true`). */
  readonly groundShadow?: boolean;
  /** Render screen-space B-Rep feature creases and outer silhouettes (default `true`). */
  readonly edges?: boolean;
  /** Optional radial assembly explode factor (`>= 0`, default `0`). Does not mutate input meshes. */
  readonly explode?: number;
  /** Optional half-space section cutaway plane with watertight solid cap generation. */
  readonly section?: StudioPreviewSectionPlane | null;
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

const DEFAULT_SECTION_CAP_LINEAR: readonly [number, number, number] = [0.916, 0.493, 0.039];

function applySectionMeshes(
  meshes: readonly StudioPreviewMesh[],
  section: StudioPreviewSectionPlane,
  capMeshSet: Set<StudioPreviewMesh>,
): StudioPreviewMesh[] {
  const capColor = section.capColor ?? DEFAULT_SECTION_CAP_LINEAR;
  const out: StudioPreviewMesh[] = [];
  // Group meshes sharing a bodyId so multi-material bodies (e.g. paint_face) form a single watertight cap loop.
  const bodyGroups = new Map<number, number[]>();
  const ungrouped: number[] = [];
  for (let i = 0; i < meshes.length; i++) {
    const bid = meshes[i].bodyId;
    if (typeof bid === 'number' && Number.isFinite(bid)) {
      let arr = bodyGroups.get(bid);
      if (!arr) {
        arr = [];
        bodyGroups.set(bid, arr);
      }
      arr.push(i);
    } else {
      ungrouped.push(i);
    }
  }

  const clipSingle = (m: StudioPreviewMesh): { clipped: StudioPreviewMesh | null; cap: StudioPreviewMesh | null } => {
    const res = clipMeshWithSectionCap(
      { positions: m.positions, indices: m.indices, normals: m.normals, faceOfVertex: m.faceOfVertex },
      section,
    );
    const clipped: StudioPreviewMesh | null = res.indices.length >= 3
      ? {
          ...m,
          positions: res.positions,
          indices: res.indices,
          normals: res.normals ?? null,
          faceOfVertex: res.faceOfVertex,
          faceRanges: undefined,
        }
      : null;
    const cap: StudioPreviewMesh | null = res.cap.triangleCount > 0
      ? {
          positions: res.cap.positions,
          normals: res.cap.normals,
          indices: res.cap.indices,
          faceOfVertex: new Int32Array(res.cap.positions.length / 3).fill(res.capFaceIndex),
          color: capColor,
          metallic: 0.06,
          roughness: 0.56,
          clearcoat: 0,
          bodyId: m.bodyId,
        }
      : null;
    if (cap) capMeshSet.add(cap);
    return { clipped, cap };
  };

  for (const idx of ungrouped) {
    const { clipped, cap } = clipSingle(meshes[idx]);
    if (clipped) out.push(clipped);
    if (cap) out.push(cap);
  }

  for (const [bid, groupIndices] of bodyGroups.entries()) {
    if (groupIndices.length === 1) {
      const { clipped, cap } = clipSingle(meshes[groupIndices[0]]);
      if (clipped) out.push(clipped);
      if (cap) out.push(cap);
      continue;
    }
    // Clip each sub-mesh individually to preserve its material, and run combined body geometry for watertight capping.
    const combPos: number[] = [];
    const combIdx: number[] = [];
    let maxFace = 0;
    for (let gi = 0; gi < groupIndices.length; gi++) {
      const m = meshes[groupIndices[gi]];
      const res = clipMeshWithSectionCap(
        { positions: m.positions, indices: m.indices, normals: m.normals, faceOfVertex: m.faceOfVertex },
        section,
      );
      if (res.capFaceIndex > maxFace) maxFace = res.capFaceIndex;
      if (res.indices.length >= 3) {
        out.push({
          ...m,
          positions: res.positions,
          indices: res.indices,
          normals: res.normals ?? null,
          faceOfVertex: res.faceOfVertex,
          faceRanges: undefined,
        });
      }
      const vOff = combPos.length / 3;
      for (let k = 0; k < m.positions.length; k++) combPos.push(m.positions[k]);
      for (let k = 0; k < m.indices.length; k++) combIdx.push(m.indices[k] + vOff);
    }
    const capRes = clipMeshWithSectionCap(
      { positions: combPos, indices: combIdx },
      { normal: section.normal, offset: section.offset, capFaceIndex: maxFace + 1 },
    );
    if (capRes.cap.triangleCount > 0) {
      const capMesh: StudioPreviewMesh = {
        positions: capRes.cap.positions,
        normals: capRes.cap.normals,
        indices: capRes.cap.indices,
        faceOfVertex: new Int32Array(capRes.cap.positions.length / 3).fill(capRes.capFaceIndex),
        color: capColor,
        metallic: 0.06,
        roughness: 0.56,
        clearcoat: 0,
        bodyId: bid,
      };
      capMeshSet.add(capMesh);
      out.push(capMesh);
    }
  }
  return out;
}

const STUDIO_KEY_X = -0.4789;
const STUDIO_KEY_Y = -0.6186;
const STUDIO_KEY_Z = 0.6230;
const STUDIO_FILL_X = 0.6793;
const STUDIO_FILL_Y = 0.2497;
const STUDIO_FILL_Z = 0.6893;
const STUDIO_RIM_X = 0.1508;
const STUDIO_RIM_Y = 0.8543;
const STUDIO_RIM_Z = 0.4975;
const STUDIO_SMOOTH_COS_THRESHOLD = 0.788;

interface EmissiveSourceProxy {
  readonly pointsFlat: Float32Array;
  readonly pointCount: number;
  readonly bodyTagBase: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly strength: number;
  readonly invFalloffSq: number;
}

interface TransparentMeshData {
  readonly order: number;
  readonly pos: ArrayLike<number>;
  readonly ind: ArrayLike<number>;
  readonly proj: Float32Array;
  readonly vNorm: Float32Array;
  readonly triFace: Int32Array;
  readonly hasExplicitNormals: boolean;
  readonly baseR: number;
  readonly baseG: number;
  readonly baseB: number;
  readonly baseLuma: number;
  readonly metallic: number;
  readonly roughness: number;
  readonly clearcoat: number;
  readonly emR: number;
  readonly emG: number;
  readonly emB: number;
  readonly emStr: number;
  readonly opacity: number;
  readonly transmission: number;
  readonly ior: number;
  readonly film: number;
  readonly finish: ResolvedCpuFinish | null;
  readonly bodyTagBase: number;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly ghost: boolean;
  nestDepth: number;
  hasNestedChild: boolean;
  isColoredLiquid: boolean;
}

interface TransparentTriRef {
  readonly meshData: TransparentMeshData;
  readonly triIndex: number;
  readonly avgZ: number;
  readonly isFront: boolean;
  readonly isInwardFace: boolean;
}

interface FrameCameraContext {
  isOrtho: boolean;
  darkTheme: boolean;
  radius: number;
  focal: number;
  orthoPixelWorldSize: number;
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  orthoViewX: number;
  orthoViewY: number;
  orthoViewZ: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fx: number;
  fy: number;
  fz: number;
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
  private readonly linR: Float32Array;
  private readonly linG: Float32Array;
  private readonly linB: Float32Array;
  private readonly emMask: Uint8Array;
  private readonly rBuf: Uint8Array;
  private readonly gBuf: Uint8Array;
  private readonly bBuf: Uint8Array;
  private readonly rgbaOut: Uint8ClampedArray;
  private readonly frostedFrontZ: Float32Array;
  private readonly frostedFrontTag: Int32Array;
  private frostedTagSeq = 0;
  private bloomR: Float32Array | null = null;
  private bloomG: Float32Array | null = null;
  private bloomB: Float32Array | null = null;
  private bloomTmpR: Float32Array | null = null;
  private bloomTmpG: Float32Array | null = null;
  private bloomTmpB: Float32Array | null = null;
  private bloomEmZ: Float32Array | null = null;
  private bloomEmZTmp: Float32Array | null = null;
  private projScratch: Float32Array;
  private smoothNormalScratch: Float32Array;
  private triFaceScratch: Int32Array;
  private readonly frameCtx: FrameCameraContext = {
    isOrtho: false,
    darkTheme: true,
    radius: 1,
    focal: 1,
    orthoPixelWorldSize: 1,
    eyeX: 0,
    eyeY: 0,
    eyeZ: 0,
    orthoViewX: 0,
    orthoViewY: 0,
    orthoViewZ: 1,
    rx: 1,
    ry: 0,
    rz: 0,
    ux: 0,
    uy: 1,
    uz: 0,
    fx: 0,
    fy: 0,
    fz: -1,
  };
  private readonly finishOut: FinishEvalOutput = {
    nx: 0,
    ny: 0,
    nz: 1,
    albedoScale: 1,
    roughness: 0.34,
    aniso: 0,
    alongX: 1,
    alongY: 0,
    alongZ: 0,
  };
  private readonly envOut: StudioEnvSample = { r: 0, g: 0, b: 0 };
  private readonly ccEnvOut: StudioEnvSample = { r: 0, g: 0, b: 0 };
  private readonly filmOut: ThinFilmOutput = { r: 1, g: 1, b: 1, sheen: 0 };
  private readonly hdrOut: HdrSrgbOut = { r: 0, g: 0, b: 0 };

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
    this.linR = new Float32Array(total);
    this.linG = new Float32Array(total);
    this.linB = new Float32Array(total);
    this.emMask = new Uint8Array(total);
    this.rBuf = new Uint8Array(total);
    this.gBuf = new Uint8Array(total);
    this.bBuf = new Uint8Array(total);
    this.rgbaOut = new Uint8ClampedArray(width * height * 4);
    this.frostedFrontZ = new Float32Array(total);
    this.frostedFrontTag = new Int32Array(total);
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
    const explodedMeshes = options.explode && options.explode > 0
      ? applyExplodeMeshes(rawMeshes, options.explode)
      : rawMeshes;
    const capMeshSet = new Set<StudioPreviewMesh>();
    const meshes = options.section
      ? applySectionMeshes(explodedMeshes, options.section, capMeshSet)
      : explodedMeshes;
    const capFaceTags = new Set<number>();

    const W = this.internalW;
    const H = this.internalH;
    const outW = this.width;
    const outH = this.height;
    const ssaa = this.ssaa;
    const total = W * H;
    const { depth, faceBuf, linR, linG, linB, emMask, rBuf, gBuf, bBuf, rgbaOut } = this;

    depth.fill(1e30);
    faceBuf.fill(-1);
    emMask.fill(0);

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
    const isOrtho = options.projection === 'orthographic';
    const fovDeg = Math.min(90, Math.max(10, options.fovDeg ?? 34));
    const fov = (fovDeg * Math.PI) / 180;
    const aspect = W / H;
    const halfMinFov = aspect < 1
      ? Math.atan(Math.tan(fov * 0.5) * aspect)
      : fov * 0.5;
    const zoom = Math.max(0.2, options.zoom ?? (isOrtho ? 1.28 : 1.16));
    const fill = options.fill !== undefined && Number.isFinite(options.fill) && options.fill > 0
      ? Math.min(1, Math.max(0.05, options.fill))
      : undefined;
    let dist = isOrtho ? Math.max(radius * 4, 1) : (radius / Math.sin(halfMinFov)) * zoom;

    const cosEl = Math.cos(elevation);
    let eyeX = cx + dist * cosEl * Math.cos(azimuth);
    let eyeY = cy + dist * cosEl * Math.sin(azimuth);
    let eyeZ = cz + dist * Math.sin(elevation);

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
    const hxB = (maxX - minX) * 0.5;
    const hyB = (maxY - minY) * 0.5;
    const hzB = (maxZ - minZ) * 0.5;
    let orthoMidU = cx * rx + cy * ry + cz * rz;
    let orthoMidV = cx * ux + cy * uy + cz * uz;
    let halfProjX = Math.max(1e-3, Math.abs(rx) * hxB + Math.abs(ry) * hyB + Math.abs(rz) * hzB);
    let halfProjY = Math.max(1e-3, Math.abs(ux) * hxB + Math.abs(uy) * hyB + Math.abs(uz) * hzB);
    const halfProjD = Math.max(1e-3, Math.abs(fx) * hxB + Math.abs(fy) * hyB + Math.abs(fz) * hzB);
    if (!isOrtho && fill !== undefined && options.zoom === undefined) {
      const tanY = Math.tan(fov * 0.5);
      const tanX = tanY * Math.max(1e-3, aspect);
      dist = Math.max(halfProjY / (tanY * fill), halfProjX / (tanX * fill)) + halfProjD * 0.55;
      eyeX = cx - fx * dist;
      eyeY = cy - fy * dist;
      eyeZ = cz - fz * dist;
    }
    let orthoScale = Math.min(halfW / (halfProjX * zoom), halfH / (halfProjY * zoom));
    if (isOrtho) {
      // Compute exact projected 2D extents matching `renderInspectionSheet` (`--cpu-mode flat --mask`, padding = 28px)
      // so orthographic `studio` views align 1:1 with `flat --mask` without ~14% scale drift (#6034).
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (const m of meshes) {
        const p = m.positions;
        for (let i = 0; i + 2 < p.length; i += 3) {
          const x = p[i];
          const y = p[i + 1];
          const z = p[i + 2];
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
          const u = x * rx + y * ry + z * rz;
          const v = x * ux + y * uy + z * uz;
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
      if (Number.isFinite(minU) && Number.isFinite(minV)) {
        orthoMidU = (minU + maxU) * 0.5;
        orthoMidV = (minV + maxV) * 0.5;
        halfProjX = Math.max(1e-3, (maxU - minU) * 0.5);
        halfProjY = Math.max(1e-3, (maxV - minV) * 0.5);
      }
      if (fill !== undefined) {
        orthoScale = Math.min((W * fill) / (halfProjX * 2), (H * fill) / (halfProjY * 2));
      } else if (options.zoom === undefined) {
        const padPx = Math.min(28, Math.floor(Math.min(outW, outH) * 0.14)) * ssaa;
        const availW = Math.max(1, W - 2 * padPx);
        const availH = Math.max(1, H - 2 * padPx);
        orthoScale = Math.min(availW / (halfProjX * 2), availH / (halfProjY * 2));
      } else {
        orthoScale = Math.min(halfW / (halfProjX * zoom), halfH / (halfProjY * zoom));
      }
    }
    const orthoPixelWorldSize = 1 / Math.max(1e-9, orthoScale);
    const orthoViewX = -fx;
    const orthoViewY = -fy;
    const orthoViewZ = -fz;

    // Soft studio ground contact shadow under (cx, cy, minZ)
    if (options.groundShadow !== false) {
      const dx = cx - eyeX;
      const dy = cy - eyeY;
      const dz = minZ - eyeZ;
      const vz = dx * fx + dy * fy + dz * fz;
      if (vz > 1e-3) {
        const su = cx * rx + cy * ry + minZ * rz;
        const sv = cx * ux + cy * uy + minZ * uz;
        const sx = isOrtho
          ? halfW + (su - orthoMidU) * orthoScale
          : halfW + ((dx * rx + dy * ry + dz * rz) / vz) * focal;
        const sy = isOrtho
          ? halfH - (sv - orthoMidV) * orthoScale
          : halfH - ((dx * ux + dy * uy + dz * uz) / vz) * focal;
        const srX = isOrtho
          ? Math.max(8, halfProjX * 1.15 * orthoScale)
          : Math.max(8, ((radius * 0.92) / vz) * focal);
        const srY = isOrtho
          ? Math.max(5, Math.min(halfProjY * 1.15 * orthoScale, srX * Math.max(0.28, Math.abs(Math.sin(elevation)))))
          : Math.max(5, srX * Math.max(0.28, Math.abs(Math.sin(elevation))));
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

    // Populate reusable monomorphic frame camera context for TurboFan-compiled pass methods.
    const fctx = this.frameCtx;
    fctx.isOrtho = isOrtho;
    fctx.darkTheme = darkTheme;
    fctx.radius = radius;
    fctx.focal = focal;
    fctx.orthoPixelWorldSize = orthoPixelWorldSize;
    fctx.eyeX = eyeX;
    fctx.eyeY = eyeY;
    fctx.eyeZ = eyeZ;
    fctx.orthoViewX = orthoViewX;
    fctx.orthoViewY = orthoViewY;
    fctx.orthoViewZ = orthoViewZ;
    fctx.rx = rx;
    fctx.ry = ry;
    fctx.rz = rz;
    fctx.ux = ux;
    fctx.uy = uy;
    fctx.uz = uz;
    fctx.fx = fx;
    fctx.fy = fy;
    fctx.fz = fz;

    const emissiveSources: EmissiveSourceProxy[] = [];
    let hasEmissive = false;
    const transMeshes: TransparentMeshData[] = [];
    const transTris: TransparentTriRef[] = [];

    // Order opaque meshes front-to-back by nearest bounding-box depth so closer bodies depth-cull occluded
    // rear bodies before shading (#6003), while preserving original `mi` indices for deterministic palette/bodyTagBase.
    const meshOrder = new Int32Array(meshes.length);
    const meshNearZ = new Float64Array(meshes.length);
    for (let mi = 0; mi < meshes.length; mi++) {
      meshOrder[mi] = mi;
      const p = meshes[mi].positions;
      let bMinX = Infinity;
      let bMinY = Infinity;
      let bMinZ = Infinity;
      let bMaxX = -Infinity;
      let bMaxY = -Infinity;
      let bMaxZ = -Infinity;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const x = p[i];
        const y = p[i + 1];
        const z = p[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (x < bMinX) bMinX = x;
        if (x > bMaxX) bMaxX = x;
        if (y < bMinY) bMinY = y;
        if (y > bMaxY) bMaxY = y;
        if (z < bMinZ) bMinZ = z;
        if (z > bMaxZ) bMaxZ = z;
      }
      if (Number.isFinite(bMinX)) {
        const nearX = fx >= 0 ? bMinX : bMaxX;
        const nearY = fy >= 0 ? bMinY : bMaxY;
        const nearZ = fz >= 0 ? bMinZ : bMaxZ;
        meshNearZ[mi] = (nearX - eyeX) * fx + (nearY - eyeY) * fy + (nearZ - eyeZ) * fz;
      } else {
        meshNearZ[mi] = 1e30;
      }
    }
    meshOrder.sort((a, b) => (meshNearZ[a] - meshNearZ[b]) || (a - b));

    for (let mo = 0; mo < meshes.length; mo++) {
      const mi = meshOrder[mo];
      const mesh = meshes[mi];
      const pos = mesh.positions;
      const ind = mesh.indices;
      const vCount = Math.floor(pos.length / 3);
      const triCount = Math.floor(ind.length / 3);
      if (vCount === 0 || triCount === 0) continue;

      let mMinX = Infinity;
      let mMinY = Infinity;
      let mMinZ = Infinity;
      let mMaxX = -Infinity;
      let mMaxY = -Infinity;
      let mMaxZ = -Infinity;
      for (let v = 0; v < vCount; v++) {
        const px = pos[v * 3];
        const py = pos[v * 3 + 1];
        const pz = pos[v * 3 + 2];
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
        if (px < mMinX) mMinX = px;
        if (px > mMaxX) mMaxX = px;
        if (py < mMinY) mMinY = py;
        if (py > mMaxY) mMaxY = py;
        if (pz < mMinZ) mMinZ = pz;
        if (pz > mMaxZ) mMaxZ = pz;
      }
      const meshCenter: readonly [number, number, number] = Number.isFinite(mMinX)
        ? [(mMinX + mMaxX) * 0.5, (mMinY + mMaxY) * 0.5, (mMinZ + mMaxZ) * 0.5]
        : [0, 0, 0];

      const opacity = resolveOpacity(mesh.opacity);
      const transmission = resolveTransmission(mesh.transmission);
      const ior = resolveIor(mesh.ior);
      const film = resolveFilm(mesh.film);
      const clearcoat = Number.isFinite(mesh.clearcoat) ? clamp01(mesh.clearcoat!) : 0;
      const clearcoatRoughness = Number.isFinite(mesh.clearcoatRoughness)
        ? Math.min(1, Math.max(0.02, mesh.clearcoatRoughness!))
        : 0.08;
      const emStr = mesh.emissive && Number.isFinite(mesh.emissiveStrength) && mesh.emissiveStrength! > 0
        ? Math.min(20, mesh.emissiveStrength!)
        : 0;
      const emR = emStr > 0 && mesh.emissive ? clamp01(mesh.emissive[0]) * emStr : 0;
      const emG = emStr > 0 && mesh.emissive ? clamp01(mesh.emissive[1]) * emStr : 0;
      const emB = emStr > 0 && mesh.emissive ? clamp01(mesh.emissive[2]) * emStr : 0;
      const bodyTagBase = ((mesh.bodyId ?? (mi + 1)) & 0x3fff) * 65536;
      if (emStr > 0.05 && mesh.emissive) {
        hasEmissive = true;
        const pts: number[] = [];
        const step = Math.max(1, Math.floor(vCount / 16));
        for (let v = 0; v < vCount && pts.length < 48; v += step) {
          const px = pos[v * 3];
          const py = pos[v * 3 + 1];
          const pz = pos[v * 3 + 2];
          if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
            pts.push(px, py, pz);
          }
        }
        if (pts.length === 0) {
          pts.push(meshCenter[0], meshCenter[1], meshCenter[2]);
        }
        const mDiag = Number.isFinite(mMinX) ? Math.hypot(mMaxX - mMinX, mMaxY - mMinY, mMaxZ - mMinZ) : 10;
        const falloff = Math.max(11, mDiag * 0.32);
        emissiveSources.push({
          pointsFlat: new Float32Array(pts),
          pointCount: pts.length / 3,
          bodyTagBase,
          r: clamp01(mesh.emissive[0]),
          g: clamp01(mesh.emissive[1]),
          b: clamp01(mesh.emissive[2]),
          strength: emStr,
          invFalloffSq: 1 / (falloff * falloff),
        });
      }

      const isGhost = Boolean(mesh.ghost);
      const isTransparent = isGhost || isTransparentParams(opacity, transmission);

      this.ensureScratch(vCount, triCount);
      const scr = isTransparent ? new Float32Array(vCount * 4) : this.projScratch;
      const vNorm = isTransparent ? new Float32Array(vCount * 3) : this.smoothNormalScratch;
      const triFace = isTransparent ? new Int32Array(triCount) : this.triFaceScratch;

      // Resolve per-triangle B-Rep faceId
      const fovMap = mesh.faceOfVertex;
      const hasFaceIds = Boolean((mesh.faceRanges && mesh.faceRanges.length > 0) || (fovMap && fovMap.length >= vCount));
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
      if (capMeshSet.has(mesh) && triCount > 0) {
        capFaceTags.add(bodyTagBase + (triFace[0] & 0xffff));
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

      // Resolve procedural finish axis:
      // - For rotational finishes (turned / straight_knurl / knurled / diamond_knurl / radial_brush),
      //   infer the dominant planar-cap or cylindrical symmetry axis when finishAxis is omitted (#5976).
      // - For wood_grain, infer the extrusion/end-cap axis on curved capsules/cylinders, or longest bbox axis on boards (#6007).
      let resolvedFinishAxis = mesh.finishAxis;
      let resolvedWrapRadius = 0;
      if (typeof mesh.finish === 'string') {
        const finKey = mesh.finish.trim().toLowerCase();
        if (finKey === 'carbon_weave') {
          const wrap = inferCarbonWrapGeometry(
            pos,
            ind,
            vNorm,
            triFace,
            hasExplicitNormals,
            hasFaceIds,
            mesh.finishOrigin ?? meshCenter,
            resolvedFinishAxis,
          );
          if (wrap) {
            resolvedFinishAxis = wrap.axis;
            resolvedWrapRadius = wrap.wrapRadius;
          }
        } else if (!resolvedFinishAxis) {
          if (finKey === 'wood_grain' && Number.isFinite(mMinX)) {
            resolvedFinishAxis = inferWoodGrainAxis(
              pos,
              ind,
              vNorm,
              triFace,
              hasExplicitNormals,
              hasFaceIds,
              mMaxX - mMinX,
              mMaxY - mMinY,
              mMaxZ - mMinZ,
            );
          } else if (isRotationalCpuFinish(finKey)) {
            resolvedFinishAxis = inferRotationalFinishAxis(pos, ind, vNorm, triFace, hasExplicitNormals, hasFaceIds);
          }
        }
      }
      const finishCfg = resolveCpuFinish(
        mesh.finish,
        mesh.finishScale,
        mesh.finishStrength,
        resolvedFinishAxis,
        mesh.finishOrigin ?? meshCenter,
        resolvedWrapRadius,
      );

      // Project vertices into screen space (parallel orthographic or perspective)
      if (isOrtho) {
        for (let v = 0; v < vCount; v++) {
          const px = pos[v * 3];
          const py = pos[v * 3 + 1];
          const pz = pos[v * 3 + 2];
          const vz = (px - eyeX) * fx + (py - eyeY) * fy + (pz - eyeZ) * fz;
          scr[v * 4] = halfW + (px * rx + py * ry + pz * rz - orthoMidU) * orthoScale;
          scr[v * 4 + 1] = halfH - (px * ux + py * uy + pz * uz - orthoMidV) * orthoScale;
          scr[v * 4 + 2] = vz;
          scr[v * 4 + 3] = 1;
        }
      } else {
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
      }

      const color = mesh.color ?? DEFAULT_STUDIO_PREVIEW_PALETTE[mi % DEFAULT_STUDIO_PREVIEW_PALETTE.length];
      const baseR = color[0];
      const baseG = color[1];
      const baseB = color[2];
      const baseLuma = 0.2126 * baseR + 0.7152 * baseG + 0.0722 * baseB;
      const metallic = Number.isFinite(mesh.metallic) ? clamp01(mesh.metallic!) : 0.35;
      const roughness = Number.isFinite(mesh.roughness) ? Math.min(1, Math.max(0.02, mesh.roughness!)) : 0.34;
      const alpha = roughness * roughness;
      const diffuseScale = 1 - metallic * 0.86;
      const triSmoothCos = hasExplicitNormals ? 0.15 : STUDIO_SMOOTH_COS_THRESHOLD;

      if (isTransparent) {
        if (opacity <= 1e-3 && transmission <= 0.01) continue;
        const meshData: TransparentMeshData = {
          order: mi,
          pos,
          ind,
          proj: scr,
          vNorm,
          triFace,
          hasExplicitNormals,
          baseR,
          baseG,
          baseB,
          baseLuma,
          metallic,
          roughness,
          clearcoat,
          emR,
          emG,
          emB,
          emStr,
          opacity,
          transmission,
          ior,
          film,
          finish: finishCfg,
          bodyTagBase,
          minX: mMinX,
          minY: mMinY,
          minZ: mMinZ,
          maxX: mMaxX,
          maxY: mMaxY,
          maxZ: mMaxZ,
          ghost: isGhost,
          nestDepth: 0,
          hasNestedChild: false,
          isColoredLiquid: false,
        };
        transMeshes.push(meshData);
        for (let t = 0; t < triCount; t++) {
          const base = t * 3;
          const i0 = ind[base];
          const i1 = ind[base + 1];
          const i2 = ind[base + 2];
          const z0 = scr[i0 * 4 + 2];
          const z1 = scr[i1 * 4 + 2];
          const z2 = scr[i2 * 4 + 2];
          if (z0 <= 1e-3 || z1 <= 1e-3 || z2 <= 1e-3) continue;
          const p0x = pos[i0 * 3];
          const p0y = pos[i0 * 3 + 1];
          const p0z = pos[i0 * 3 + 2];
          const e1x = pos[i1 * 3] - p0x;
          const e1y = pos[i1 * 3 + 1] - p0y;
          const e1z = pos[i1 * 3 + 2] - p0z;
          const e2x = pos[i2 * 3] - p0x;
          const e2y = pos[i2 * 3 + 1] - p0y;
          const e2z = pos[i2 * 3 + 2] - p0z;
          const fnX = e1y * e2z - e1z * e2y;
          const fnY = e1z * e2x - e1x * e2z;
          const fnZ = e1x * e2y - e1y * e2x;
          const fnLen = Math.hypot(fnX, fnY, fnZ);
          const mX = (p0x + pos[i1 * 3] + pos[i2 * 3]) / 3;
          const mY = (p0y + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3;
          const mZ = (p0z + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;
          const isFront = isOrtho
            ? (fnX * orthoViewX + fnY * orthoViewY + fnZ * orthoViewZ >= 0)
            : (fnX * (eyeX - mX) + fnY * (eyeY - mY) + fnZ * (eyeZ - mZ) >= 0);
          // Aspect-ratio & view-angle invariant geometric inward-bore test: inner cavity walls point toward meshCenter.
          const isInwardFace = fnLen > 1e-12 &&
            ((mX - meshCenter[0]) * fnX + (mY - meshCenter[1]) * fnY + (mZ - meshCenter[2]) * fnZ) < -1e-4 * fnLen;
          transTris.push({ meshData, triIndex: t, avgZ: (z0 + z1 + z2) / 3, isFront, isInwardFace });
        }
        continue;
      }

      // Z-prepass for this opaque mesh: records nearest winning pixels so occluded self-overdraw
      // (back walls & inner shells of curved domes/cylinders) skips expensive PBR/finish/env shading (#6003).
      this.frostedTagSeq = (this.frostedTagSeq + 1) & 0x3fffffff;
      if (this.frostedTagSeq === 0) {
        this.frostedFrontTag.fill(0);
        this.frostedTagSeq = 1;
      }
      const opaqueTag = this.frostedTagSeq;
      if (this.rasterizeOpaqueZPrepass(ind, scr, triCount, opaqueTag) > 0) {
        this.rasterizeOpaqueMesh(
          pos,
          ind,
          scr,
          vNorm,
          triFace,
          triCount,
          opaqueTag,
          bodyTagBase,
          triSmoothCos,
          baseR,
          baseG,
          baseB,
          baseLuma,
          metallic,
          roughness,
          alpha,
          diffuseScale,
          clearcoat,
          clearcoatRoughness,
          film,
          emR,
          emG,
          emB,
          emStr,
          finishCfg,
        );
      }
    }

    // Seal 1px subpixel interior seam cracks between adjacent NURBS/loft patches before edge crease detection (#6065).
    this.sealInteriorSeamCracks();

    // Screen-space B-Rep feature crease, silhouette, and stepped-cliff / pocket cavity pass (in linear space before Pass 2 glass!)
    if (options.edges !== false) {
      this.applyEdgeCreasePass(options.creaseAngleDeg ?? 18);
    }

    // Crisp cut-edge contour outline along generated section cap boundaries (parity with WebGPU clipOutline).
    if (options.section?.outlineColor && capFaceTags.size > 0) {
      this.applySectionOutlinePass(capFaceTags, options.section.outlineColor, options.section.outlineWidth ?? 1.8);
    }

    // Pass 2: Optical glass / frosted translucent acrylic / nested bubble compositing in linear HDR space.
    if (transTris.length > 0) {
      // Populate linear background ONLY for non-opaque pixels when transparent glass actually exists (#6003).
      for (let i = 0; i < total; i++) {
        if (faceBuf[i] < 0) {
          linR[i] = SRGB_TO_LINEAR_LUT[rBuf[i]];
          linG[i] = SRGB_TO_LINEAR_LUT[gBuf[i]];
          linB[i] = SRGB_TO_LINEAR_LUT[bBuf[i]];
        }
      }
      this.rasterizeTransparentPass(transMeshes, transTris, emissiveSources);
    }

    // Emissive-only HDR bloom for filaments / backlit displays / LED rings (never blooms non-emissive chrome speculars!)
    if (hasEmissive) {
      this.applyEmissiveBloomPass();
    }

    // ACES filmic tone-map for PBR surfaces + chroma-preserving HDR tone-map for emissive/glow pixels.
    const hdrOut = this.hdrOut;
    let visibleInternal = 0;
    for (let i = 0; i < total; i++) {
      if (faceBuf[i] >= 0) {
        visibleInternal++;
        if (hasEmissive && emMask[i] !== 0) {
          toneMapHdrRgb(linR[i], linG[i], linB[i], hdrOut);
          rBuf[i] = hdrOut.r;
          gBuf[i] = hdrOut.g;
          bBuf[i] = hdrOut.b;
        } else {
          rBuf[i] = toneMapAcesSrgb(linR[i]);
          gBuf[i] = toneMapAcesSrgb(linG[i]);
          bBuf[i] = toneMapAcesSrgb(linB[i]);
        }
      }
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

  private rasterizeOpaqueZPrepass(
    ind: ArrayLike<number>,
    scr: Float32Array,
    triCount: number,
    tag: number,
  ): number {
    const W = this.internalW;
    const H = this.internalH;
    const { depth, frostedFrontTag } = this;
    const isOrtho = this.frameCtx.isOrtho;
    let visibleCount = 0;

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
      const signedInvArea = sign / area;
      const dw2 = -e01y * sign;
      const dw0 = -e12y * sign;
      const dw1 = -e20y * sign;
      const edgeEps = -1e-6 * Math.abs(area);

      for (let py = yMin; py <= yMax; py++) {
        const sampleY = py + 0.5;
        const rowOff = py * W;
        const sampleX0 = xMin + 0.5;
        let w2 = (e01x * (sampleY - ay) - e01y * (sampleX0 - ax)) * sign;
        let w0 = (e12x * (sampleY - by) - e12y * (sampleX0 - bx)) * sign;
        let w1 = (e20x * (sampleY - cyS) - e20y * (sampleX0 - cxS)) * sign;
        let entered = false;

        for (let px = xMin; px <= xMax; px++) {
          if (w0 >= edgeEps && w1 >= edgeEps && w2 >= edgeEps) {
            entered = true;
            const b0 = w0 * signedInvArea;
            const b1 = w1 * signedInvArea;
            const b2 = 1 - b0 - b1;
            let z: number;
            if (isOrtho) {
              z = b0 * z0 + b1 * z1 + b2 * z2;
            } else {
              const interpInvZ = b0 * invZ0 + b1 * invZ1 + b2 * invZ2;
              z = interpInvZ > 0 ? 1 / interpInvZ : 1e30;
            }
            const idx = rowOff + px;
            if (z < depth[idx]) {
              depth[idx] = z;
              frostedFrontTag[idx] = tag;
              visibleCount++;
            }
          } else if (entered) {
            break;
          }
          w0 += dw0;
          w1 += dw1;
          w2 += dw2;
        }
      }
    }
    return visibleCount;
  }

  private rasterizeOpaqueMesh(
    pos: ArrayLike<number>,
    ind: ArrayLike<number>,
    scr: Float32Array,
    vNorm: Float32Array,
    triFace: Int32Array,
    triCount: number,
    opaqueTag: number,
    bodyTagBase: number,
    triSmoothCos: number,
    baseR: number,
    baseG: number,
    baseB: number,
    baseLuma: number,
    metallic: number,
    roughness: number,
    alpha: number,
    diffuseScale: number,
    clearcoat: number,
    clearcoatRoughness: number,
    film: number,
    emR: number,
    emG: number,
    emB: number,
    emStr: number,
    finishCfg: ResolvedCpuFinish | null,
  ): void {
    const W = this.internalW;
    const H = this.internalH;
    const ssaaScale = this.ssaa;
    const { depth, faceBuf, frostedFrontTag, nxBuf, nyBuf, nzBuf, linR, linG, linB, emMask, finishOut, envOut, ccEnvOut, filmOut } = this;
    const { isOrtho, darkTheme, focal, orthoPixelWorldSize, eyeX, eyeY, eyeZ, orthoViewX, orthoViewY, orthoViewZ } = this.frameCtx;
    const keyX = STUDIO_KEY_X;
    const keyY = STUDIO_KEY_Y;
    const keyZ = STUDIO_KEY_Z;
    const fillX = STUDIO_FILL_X;
    const fillY = STUDIO_FILL_Y;
    const fillZ = STUDIO_FILL_Z;
    const rimX = STUDIO_RIM_X;
    const rimY = STUDIO_RIM_Y;
    const rimZ = STUDIO_RIM_Z;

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
      const fnLen = Math.sqrt(fnX * fnX + fnY * fnY + fnZ * fnZ);
      if (fnLen < 1e-12) continue;
      const invFn = 1 / fnLen;
      fnX *= invFn;
      fnY *= invFn;
      fnZ *= invFn;

      // Centroid view direction for two-sided orientation
      let viewX: number;
      let viewY: number;
      let viewZ: number;
      if (isOrtho) {
        viewX = orthoViewX;
        viewY = orthoViewY;
        viewZ = orthoViewZ;
      } else {
        const midX = (p0x + p1x + p2x) / 3;
        const midY = (p0y + p1y + p2y) / 3;
        const midZ = (p0z + p1z + p2z) / 3;
        viewX = eyeX - midX;
        viewY = eyeY - midY;
        viewZ = eyeZ - midZ;
        const invV = 1 / (Math.sqrt(viewX * viewX + viewY * viewY + viewZ * viewZ) || 1);
        viewX *= invV;
        viewY *= invV;
        viewZ *= invV;
      }

      const flip = fnX * viewX + fnY * viewY + fnZ * viewZ < 0 ? -1 : 1;
      const gNx = fnX * flip;
      const gNy = fnY * flip;
      const gNz = fnZ * flip;

      // Corner normals: preserve explicit B-Rep analytic vertex normals on high-curvature smooth lofts (#6005)
      // while keeping strict 38-deg crease clamping for averaged normals without explicit normals.
      let n0x = vNorm[i0 * 3] * flip;
      let n0y = vNorm[i0 * 3 + 1] * flip;
      let n0z = vNorm[i0 * 3 + 2] * flip;
      if (n0x * gNx + n0y * gNy + n0z * gNz < triSmoothCos) { n0x = gNx; n0y = gNy; n0z = gNz; }
      let n1x = vNorm[i1 * 3] * flip;
      let n1y = vNorm[i1 * 3 + 1] * flip;
      let n1z = vNorm[i1 * 3 + 2] * flip;
      if (n1x * gNx + n1y * gNy + n1z * gNz < triSmoothCos) { n1x = gNx; n1y = gNy; n1z = gNz; }
      let n2x = vNorm[i2 * 3] * flip;
      let n2y = vNorm[i2 * 3 + 1] * flip;
      let n2z = vNorm[i2 * 3 + 2] * flip;
      if (n2x * gNx + n2y * gNy + n2z * gNz < triSmoothCos) { n2x = gNx; n2y = gNy; n2z = gNz; }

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
      const edgeEps = -1e-6 * Math.abs(area);

      for (let py = yMin; py <= yMax; py++) {
        const sampleY = py + 0.5;
        const rowOff = py * W;
        const sampleX0 = xMin + 0.5;
        let w2 = (e01x * (sampleY - ay) - e01y * (sampleX0 - ax)) * sign;
        let w0 = (e12x * (sampleY - by) - e12y * (sampleX0 - bx)) * sign;
        let w1 = (e20x * (sampleY - cyS) - e20y * (sampleX0 - cxS)) * sign;
        let entered = false;

        for (let px = xMin; px <= xMax; px++) {
          if (w0 >= edgeEps && w1 >= edgeEps && w2 >= edgeEps) {
            entered = true;
            const idx = rowOff + px;
            if (frostedFrontTag[idx] === opaqueTag) {
              const b0 = w0 * signedInvArea;
              const b1 = w1 * signedInvArea;
              const b2 = 1 - b0 - b1;
              let z: number;
              if (isOrtho) {
                z = b0 * z0 + b1 * z1 + b2 * z2;
              } else {
                const interpInvZ = b0 * invZ0 + b1 * invZ1 + b2 * invZ2;
                z = interpInvZ > 0 ? 1 / interpInvZ : 1e30;
              }
              const zEps = Math.max(1e-5, Math.abs(z) * 1e-5);
              if (z <= depth[idx] + zEps) {
                frostedFrontTag[idx] = -opaqueTag;
                faceBuf[idx] = faceId;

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

              const smoothNx = wnX;
              const smoothNy = wnY;
              const smoothNz = wnZ;
              nxBuf[idx] = smoothNx;
              nyBuf[idx] = smoothNy;
              nzBuf[idx] = smoothNz;

              const pb0 = isOrtho ? b0 : b0 * invZ0 * z;
              const pb1 = isOrtho ? b1 : b1 * invZ1 * z;
              const pb2 = 1 - pb0 - pb1;
              const wx = pb0 * p0x + pb1 * p1x + pb2 * p2x;
              const wy = pb0 * p0y + pb1 * p1y + pb2 * p2y;
              const wz = pb0 * p0z + pb1 * p1z + pb2 * p2z;

              let pvX: number;
              let pvY: number;
              let pvZ: number;
              if (isOrtho) {
                pvX = orthoViewX;
                pvY = orthoViewY;
                pvZ = orthoViewZ;
              } else {
                pvX = eyeX - wx;
                pvY = eyeY - wy;
                pvZ = eyeZ - wz;
                const invPv = 1 / (Math.sqrt(pvX * pvX + pvY * pvY + pvZ * pvZ) || 1);
                pvX *= invPv;
                pvY *= invPv;
                pvZ *= invPv;
              }

              let effBaseR = baseR;
              let effBaseG = baseG;
              let effBaseB = baseB;
              let effRough = roughness;
              let effAlpha = alpha;
              let effAniso = 0;
              if (finishCfg) {
                const macroNdotV = Math.abs(smoothNx * pvX + smoothNy * pvY + smoothNz * pvZ);
                const outPixWorld = (isOrtho ? orthoPixelWorldSize : z / focal) * ssaaScale;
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
                  outPixWorld,
                  finishOut,
                  macroNdotV,
                  baseLuma,
                );
                wnX = finishOut.nx;
                wnY = finishOut.ny;
                wnZ = finishOut.nz;
                effBaseR = baseR * finishOut.albedoScale;
                effBaseG = baseG * finishOut.albedoScale;
                effBaseB = baseB * finishOut.albedoScale;
                if (finishCfg.kind === 'wood_grain' && baseLuma < 0.08 && finishOut.albedoScale > 0.95) {
                  const darkBoost = ((0.08 - baseLuma) / 0.08) * finishCfg.strength;
                  const warmAmt = clamp01((finishOut.albedoScale - 0.95) * 1.15) * darkBoost;
                  effBaseR += warmAmt * 0.078;
                  effBaseG += warmAmt * 0.028;
                  effBaseB += warmAmt * 0.009;
                }
                effRough = finishOut.roughness;
                effAlpha = effRough * effRough;
                effAniso = finishOut.aniso;
              }

              const ndotlKey = wnX * keyX + wnY * keyY + wnZ * keyZ;
              const kDiff = ndotlKey > 0 ? ndotlKey : 0;
              const fDot = wnX * fillX + wnY * fillY + wnZ * fillZ;
              const fDiff = fDot > 0 ? fDot : 0;
              const rDot = wnX * rimX + wnY * rimY + wnZ * rimZ;
              const rDiff = rDot > 0 ? rDot : 0;
              const vDot = wnX * pvX + wnY * pvY + wnZ * pvZ;
              const ndotv = vDot > 0 ? vDot : 0;

              let hx = keyX + pvX;
              let hy = keyY + pvY;
              let hz = keyZ + pvZ;
              const invH = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
              hx *= invH;
              hy *= invH;
              hz *= invH;

              const isGlossyDielectric = metallic < 0.35 && effRough < 0.25;
              const needFillRimHalf = effAniso > 0.01 || isGlossyDielectric || (metallic >= 0.9 && effRough <= 0.14) || clearcoat > 0.01;
              let hfx = 0;
              let hfy = 0;
              let hfz = 0;
              let hrx = 0;
              let hry = 0;
              let hrz = 0;
              if (needFillRimHalf) {
                hfx = fillX + pvX;
                hfy = fillY + pvY;
                hfz = fillZ + pvZ;
                const invHf = 1 / (Math.sqrt(hfx * hfx + hfy * hfy + hfz * hfz) || 1);
                hfx *= invHf;
                hfy *= invHf;
                hfz *= invHf;

                hrx = rimX + pvX;
                hry = rimY + pvY;
                hrz = rimZ + pvZ;
                const invHr = 1 / (Math.sqrt(hrx * hrx + hry * hry + hrz * hrz) || 1);
                hrx *= invHr;
                hry *= invHr;
                hrz *= invHr;
              }

              const oneMinusV = 1 - ndotv;
              const om2 = oneMinusV * oneMinusV;
              const schlick = om2 * om2 * oneMinusV;
              const f0R = 0.04 * (1 - metallic) + effBaseR * metallic;
              const f0G = 0.04 * (1 - metallic) + effBaseG * metallic;
              const f0B = 0.04 * (1 - metallic) + effBaseB * metallic;
              const frR = f0R + (1 - f0R) * schlick;
              const frG = f0G + (1 - f0G) * schlick;
              const frB = f0B + (1 - f0B) * schlick;
              const fresnelAvg = (frR + frG + frB) / 3;

              let specR_ch = 0;
              let specG_ch = 0;
              let specB_ch = 0;
              let anisoButterfly = 1;
              if (effAniso > 0.01) {
                const specK = ggxAniso(wnX, wnY, wnZ, hx, hy, hz, finishOut.alongX, finishOut.alongY, finishOut.alongZ, effAlpha, effAniso) * kDiff * 0.38;
                const specF = ggxAniso(wnX, wnY, wnZ, hfx, hfy, hfz, finishOut.alongX, finishOut.alongY, finishOut.alongZ, effAlpha, effAniso) * fDiff * 0.26;
                const specR = ggxAniso(wnX, wnY, wnZ, hrx, hry, hrz, finishOut.alongX, finishOut.alongY, finishOut.alongZ, effAlpha, effAniso) * rDiff * 0.18;
                const specTotal = Math.min(2.4, specK + specF + specR);
                specR_ch = specTotal * frR;
                specG_ch = specTotal * frG;
                specB_ch = specTotal * frB * 1.03;
                // Project half-vector onto surface tangent plane so 4-quadrant lathe-turned butterfly sheen spans full [0..1] azimuth contrast.
                const hDotN = wnX * hx + wnY * hy + wnZ * hz;
                const hTanLen = Math.sqrt(Math.max(0, 1 - hDotN * hDotN));
                const tDotK = finishOut.alongX * hx + finishOut.alongY * hy + finishOut.alongZ * hz;
                const tDotV = finishOut.alongX * pvX + finishOut.alongY * pvY + finishOut.alongZ * pvZ;
                const crossAlign = 1 - Math.min(1, Math.abs(tDotK) / Math.max(0.22, hTanLen));
                const viewAlign = 1 - Math.abs(tDotV);
                const butterflyLobe = Math.pow(clamp01(crossAlign * 0.85 + viewAlign * 0.15), 2.2);
                anisoButterfly = (1 - effAniso * 0.56) + effAniso * 1.18 * butterflyLobe;
              } else {
                const specAlpha = isGlossyDielectric ? Math.max(effAlpha, 0.028) : effAlpha;
                const specA2 = specAlpha * specAlpha;
                const ndothK = wnX * hx + wnY * hy + wnZ * hz;
                let rawSpec = 0;
                if (ndothK > 0 && kDiff > 0) {
                  const dK = ndothK * ndothK * (specA2 - 1) + 1;
                  rawSpec += (specA2 / (Math.PI * dK * dK)) * kDiff * 0.30;
                }
                if (isGlossyDielectric || (metallic >= 0.9 && effRough <= 0.14)) {
                  const ndothF = wnX * hfx + wnY * hfy + wnZ * hfz;
                  const ndothR = wnX * hrx + wnY * hry + wnZ * hrz;
                  if (ndothF > 0 && fDiff > 0) {
                    const dF = ndothF * ndothF * (specA2 - 1) + 1;
                    rawSpec += (specA2 / (Math.PI * dF * dF)) * fDiff * 0.24;
                  }
                  if (ndothR > 0 && rDiff > 0) {
                    const dR = ndothR * ndothR * (specA2 - 1) + 1;
                    rawSpec += (specA2 / (Math.PI * dR * dR)) * rDiff * 0.16;
                  }
                }
                specR_ch = Math.min(2.2, rawSpec * frR);
                specG_ch = Math.min(2.2, rawSpec * frG);
                specB_ch = Math.min(2.2, rawSpec * frB * 1.03);
              }

              const refX = 2 * ndotv * wnX - pvX;
              const refY = 2 * ndotv * wnY - pvY;
              const refZ = 2 * ndotv * wnZ - pvZ;
              sampleStudioEnv(refX, refY, refZ, effRough, darkTheme, envOut);
              const dielecGloss = Math.pow(clamp01(1 - effRough), 2.4);
              const metalEnvBoost = metallic >= 0.9 && effRough <= 0.14 ? 1.14 : 1.0;
              const envWeight = (metallic * (0.94 - effRough * 0.42) * metalEnvBoost + (1 - metallic) * (0.03 + dielecGloss * 0.34)) * anisoButterfly;
              let outR = envOut.r * frR * envWeight;
              let outG = envOut.g * frG * envWeight;
              let outB = envOut.b * frB * envWeight;
              // Soft grazing-angle velvet rim sheen on dark matte elastomers/rubbers (#5856) so rubber pads
              // remain distinct from dark studio backgrounds & dark metal bases without adding center gloss.
              if (metallic < 0.15 && effRough >= 0.72 && baseLuma < 0.05) {
                const rubberMask = (1 - metallic / 0.15) * clamp01((effRough - 0.70) / 0.20) * (1 - clamp01((baseLuma - 0.025) / 0.03));
                const velvetRim = Math.pow(oneMinusV, 2.6) * (0.026 + 0.050 * (rDiff + fDiff * 0.65)) * rubberMask;
                outR += velvetRim * 0.94;
                outG += velvetRim * 0.97;
                outB += velvetRim * 1.04;
              }

              if (clearcoat > 0.01) {
                const useSmoothCoat = finishCfg !== null && clearcoat > 0.25;
                const ccNx = useSmoothCoat ? smoothNx : wnX;
                const ccNy = useSmoothCoat ? smoothNy : wnY;
                const ccNz = useSmoothCoat ? smoothNz : wnZ;
                const ccVdot = useSmoothCoat ? Math.max(0, ccNx * pvX + ccNy * pvY + ccNz * pvZ) : ndotv;
                const ccOm = 1 - ccVdot;
                const ccOm2 = ccOm * ccOm;
                const ccSchlick = useSmoothCoat ? ccOm2 * ccOm2 * ccOm : schlick;
                const ccKdiff = useSmoothCoat ? Math.max(0, ccNx * keyX + ccNy * keyY + ccNz * keyZ) : kDiff;
                const ccFdiff = useSmoothCoat ? Math.max(0, ccNx * fillX + ccNy * fillY + ccNz * fillZ) : fDiff;
                const ccRdiff = useSmoothCoat ? Math.max(0, ccNx * rimX + ccNy * rimY + ccNz * rimZ) : rDiff;
                const ccAlpha = clearcoatRoughness <= 0.08
                  ? Math.max(0.012, 0.030 * (clearcoatRoughness / 0.08))
                  : Math.min(1.0, 0.030 + (clearcoatRoughness - 0.08) * (clearcoatRoughness - 0.08) * 1.15 + (clearcoatRoughness - 0.08) * 0.12);
                const ccAlpha2 = ccAlpha * ccAlpha;
                const ccFr = 0.04 + 0.96 * ccSchlick;
                const ndothK = ccNx * hx + ccNy * hy + ccNz * hz;
                const ndothF = ccNx * hfx + ccNy * hfy + ccNz * hfz;
                const ndothR = ccNx * hrx + ccNy * hry + ccNz * hrz;
                let ccRaw = 0;
                if (ndothK > 0 && ccKdiff > 0) {
                  const dK = ndothK * ndothK * (ccAlpha2 - 1) + 1;
                  ccRaw += (ccAlpha2 / (Math.PI * dK * dK)) * ccKdiff * 0.44;
                }
                if (ndothF > 0 && ccFdiff > 0) {
                  const dF = ndothF * ndothF * (ccAlpha2 - 1) + 1;
                  ccRaw += (ccAlpha2 / (Math.PI * dF * dF)) * ccFdiff * 0.28;
                }
                if (ndothR > 0 && ccRdiff > 0) {
                  const dR = ndothR * ndothR * (ccAlpha2 - 1) + 1;
                  ccRaw += (ccAlpha2 / (Math.PI * dR * dR)) * ccRdiff * 0.20;
                }
                const ccSpec = Math.min(2.1, ccRaw * ccFr);
                const ccRefX = useSmoothCoat ? 2 * ccVdot * ccNx - pvX : refX;
                const ccRefY = useSmoothCoat ? 2 * ccVdot * ccNy - pvY : refY;
                const ccRefZ = useSmoothCoat ? 2 * ccVdot * ccNz - pvZ : refZ;
                const ccEnvRough = clearcoatRoughness <= 0.08
                  ? Math.max(0.02, clearcoatRoughness * 0.625)
                  : Math.min(0.95, 0.05 + (clearcoatRoughness - 0.08) * (0.90 / 0.92));
                sampleStudioEnv(ccRefX, ccRefY, ccRefZ, ccEnvRough, darkTheme, ccEnvOut);
                const ccEnvLuma = 0.2126 * ccEnvOut.r + 0.7152 * ccEnvOut.g + 0.0722 * ccEnvOut.b;
                const softboxMask = ccEnvLuma > 1.05 ? Math.min(1, (ccEnvLuma - 1.05) * 1.15) : 0;
                const ccSoftboxR = Math.max(0, ccEnvOut.r - 0.95) * softboxMask;
                const ccSoftboxG = Math.max(0, ccEnvOut.g - 0.95) * softboxMask;
                const ccSoftboxB = Math.max(0, ccEnvOut.b - 0.95) * softboxMask;
                const ccCardAtten = clearcoatRoughness <= 0.08
                  ? 1
                  : Math.pow(clamp01(1 - (clearcoatRoughness - 0.08) / 0.55), 1.6);
                const ccBaseGain = (0.018 + 0.34 * ccSchlick) * clearcoat;
                const ccCardGain = (0.14 + 0.42 * ccSchlick) * clearcoat * ccCardAtten;
                outR += ccSpec * clearcoat + ccEnvOut.r * ccBaseGain + ccSoftboxR * ccCardGain;
                outG += ccSpec * clearcoat + ccEnvOut.g * ccBaseGain + ccSoftboxG * ccCardGain;
                outB += ccSpec * clearcoat + (ccEnvOut.b * ccBaseGain + ccSoftboxB * ccCardGain) * 1.04;
              }

              const hemi = 0.24 + 0.14 * (wnZ * 0.5 + 0.5);
              const diff = (hemi + kDiff * 0.78 + fDiff * 0.28 + rDiff * 0.18) * diffuseScale;
              if (emStr > 0.05) {
                emMask[idx] = 1;
              }

              if (film > 1e-4) {
                applyThinFilmTint(film, ndotv, filmOut);
                const sheen = fresnelAvg * filmOut.sheen * 0.35;
                linR[idx] = effBaseR * diff + outR + specR_ch * filmOut.r + sheen * 0.28 + emR;
                linG[idx] = effBaseG * diff + outG + specG_ch * filmOut.g + sheen * 0.78 + emG;
                linB[idx] = effBaseB * diff + outB + specB_ch * 1.02 * filmOut.b + sheen + emB;
              } else {
                linR[idx] = effBaseR * diff + outR + specR_ch + emR;
                linG[idx] = effBaseG * diff + outG + specG_ch + emG;
                linB[idx] = effBaseB * diff + outB + specB_ch + emB;
              }
              }
            }
          } else if (entered) {
            break;
          }
          w0 += dw0;
          w1 += dw1;
          w2 += dw2;
        }
      }
    }
  }

  /**
   * Seals 1px subpixel interior seam cracks between adjacent curved NURBS/loft patches where an
   * uncovered pixel (`faceBuf < 0`) is tightly bracketed on opposite sides by the same opaque body
   * at continuous depth (#6065). Never fills real holes, slits, or exterior silhouettes.
   */
  private sealInteriorSeamCracks(): void {
    const W = this.internalW;
    const H = this.internalH;
    const { depth, faceBuf, nxBuf, nyBuf, nzBuf, linR, linG, linB } = this;
    const { radius, isOrtho, orthoPixelWorldSize } = this.frameCtx;
    // Clamp strictly to 1 internal pixel so genuine narrow through-slots (e.g. 1mm slot in 200mm plate) are never sealed (#6065).
    const maxSpan = 1;
    const depthTol = Math.max(radius * 0.04, isOrtho ? orthoPixelWorldSize * 6 : radius * 0.04);
    const fillIdx: number[] = [];
    const fillA: number[] = [];
    const fillB: number[] = [];

    for (let y = maxSpan; y < H - maxSpan; y++) {
      const row = y * W;
      for (let x = maxSpan; x < W - maxSpan; x++) {
        const idx = row + x;
        if (faceBuf[idx] >= 0) continue;
        let pairA = -1;
        let pairB = -1;
        for (let d = 1; d <= maxSpan && pairA < 0; d++) {
          const iL = idx - d;
          const iR = idx + d;
          const fL = faceBuf[iL];
          const fR = faceBuf[iR];
          if (fL >= 0 && fR >= 0 && (fL >> 16) === (fR >> 16) && Math.abs(depth[iL] - depth[iR]) <= depthTol) {
            pairA = iL;
            pairB = iR;
            break;
          }
          const iU = idx - d * W;
          const iD = idx + d * W;
          const fU = faceBuf[iU];
          const fD = faceBuf[iD];
          if (fU >= 0 && fD >= 0 && (fU >> 16) === (fD >> 16) && Math.abs(depth[iU] - depth[iD]) <= depthTol) {
            pairA = iU;
            pairB = iD;
            break;
          }
        }
        if (pairA >= 0) {
          fillIdx.push(idx);
          fillA.push(pairA);
          fillB.push(pairB);
        }
      }
    }

    for (let k = 0; k < fillIdx.length; k++) {
      const idx = fillIdx[k];
      const a = fillA[k];
      const b = fillB[k];
      depth[idx] = 0.5 * (depth[a] + depth[b]);
      faceBuf[idx] = faceBuf[a];
      let nx = nxBuf[a] + nxBuf[b];
      let ny = nyBuf[a] + nyBuf[b];
      let nz = nzBuf[a] + nzBuf[b];
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-6) { nx /= nLen; ny /= nLen; nz /= nLen; }
      nxBuf[idx] = nx;
      nyBuf[idx] = ny;
      nzBuf[idx] = nz;
      linR[idx] = 0.5 * (linR[a] + linR[b]);
      linG[idx] = 0.5 * (linG[a] + linG[b]);
      linB[idx] = 0.5 * (linB[a] + linB[b]);
    }
  }

  private applyEdgeCreasePass(rawCreaseAngleDeg: number): void {
    const W = this.internalW;
    const H = this.internalH;
    const { depth, faceBuf, nxBuf, nyBuf, nzBuf, linR, linG, linB } = this;
    const { darkTheme, radius, isOrtho, orthoPixelWorldSize, focal, rx, ry, rz, ux, uy, uz, fx, fy, fz } = this.frameCtx;
    const halfW = W * 0.5;
    const halfH = H * 0.5;
    const invFocal = focal > 1e-6 ? 1 / focal : 0;
    const creaseDeg = Math.min(180, Math.max(0, rawCreaseAngleDeg));
    const creaseCos = Math.cos((creaseDeg * Math.PI) / 180);
    const edgeLinR = darkTheme ? 0.008 : 0.015;
    const edgeLinG = darkTheme ? 0.012 : 0.022;
    const edgeLinB = darkTheme ? 0.020 : 0.034;
    const cavMinDz = radius * 0.0012;
    const cavMaxDz = radius * 0.08;
    const rimMaxDz = radius * 0.025;
    const stepCliffMinDz = Math.max(radius * 0.004, isOrtho ? orthoPixelWorldSize * 1.5 : radius * 0.006);
    const stride = this.ssaa === 2 ? 2 : 1;
    const sOff0 = -stride;
    const sOff1 = stride;
    const sOff2 = -stride * W;
    const sOff3 = stride * W;
    const wallReach = stride * 3;

    // Exact 3D midpoint tangent-plane perpendicular gap: `(PN - P0) · normalize(N0 + NN)`.
    // Vanishes to O(ds^3) on smooth convex/concave multi-strip lofts even at grazing angles (#6130),
    // while measuring the exact perpendicular step height on parallel vertical steps/slits (#6042).
    let stepGap = 0;
    let stepChord = 0;
    let stepAbsMF = 0;
    const evalMidPlaneStep = (
      x: number,
      y: number,
      z0: number,
      n0x: number,
      n0y: number,
      n0z: number,
      dxPx: number,
      dyPx: number,
      ni: number,
    ): void => {
      const zN = depth[ni];
      const dZc = zN - z0;
      const dXc = isOrtho
        ? dxPx * orthoPixelWorldSize
        : ((x + dxPx - halfW) * zN - (x - halfW) * z0) * invFocal;
      const dYc = isOrtho
        ? -dyPx * orthoPixelWorldSize
        : -((y + dyPx - halfH) * zN - (y - halfH) * z0) * invFocal;
      const mx = n0x + nxBuf[ni];
      const my = n0y + nyBuf[ni];
      const mz = n0z + nzBuf[ni];
      const mLen = Math.hypot(mx, my, mz);
      if (mLen < 1e-6) {
        stepGap = 0;
        stepChord = 0;
        stepAbsMF = 0;
        return;
      }
      const invM = 1 / mLen;
      const mR = (mx * rx + my * ry + mz * rz) * invM;
      const mU = (mx * ux + my * uy + mz * uz) * invM;
      const mF = (mx * fx + my * fy + mz * fz) * invM;
      stepGap = dXc * mR + dYc * mU + dZc * mF;
      stepChord = Math.hypot(dXc, dYc, dZc);
      stepAbsMF = Math.abs(mF);
    };

    for (let y = stride; y < H - stride; y++) {
      const row = y * W;
      for (let x = stride; x < W - stride; x++) {
        const idx = row + x;
        const f0 = faceBuf[idx];
        if (f0 < 0) continue;
        const fR = faceBuf[idx + 1];
        const fD = faceBuf[idx + W];
        const isSilhouette = fR < 0 || fD < 0 || faceBuf[idx - 1] < 0 || faceBuf[idx - W] < 0;
        const body0 = f0 >> 16;
        const n0x = nxBuf[idx];
        const n0y = nyBuf[idx];
        const n0z = nzBuf[idx];
        const z0 = depth[idx];
        let isCrease = false;
        let isBodyBoundary = false;
        let isDepthCliff = false;
        let bodyBoundaryCloser = false;
        if (!isSilhouette && (fR !== f0 || fD !== f0)) {
          if (fR !== f0 && fR >= 0) {
            const ndot = n0x * nxBuf[idx + 1] + n0y * nyBuf[idx + 1] + n0z * nzBuf[idx + 1];
            if ((fR >> 16) !== body0) {
              isCrease = true;
              isBodyBoundary = true;
              if (z0 <= depth[idx + 1]) bodyBoundaryCloser = true;
            } else if (ndot < creaseCos) {
              isCrease = true;
            } else if (ndot > 0.70) {
              // Parallel coplanar-normal faces separated by a vertical step/slit wall seen edge-on (#6042, #6130).
              evalMidPlaneStep(x, y, z0, n0x, n0y, n0z, 1, 0, idx + 1);
              if (stepAbsMF > 0.22 && Math.abs(stepGap) > Math.max(stepCliffMinDz, stepChord * 0.14)) {
                isCrease = true;
                isDepthCliff = true;
              }
            }
          }
          if (!isCrease && fD !== f0 && fD >= 0) {
            const ndot = n0x * nxBuf[idx + W] + n0y * nyBuf[idx + W] + n0z * nzBuf[idx + W];
            if ((fD >> 16) !== body0) {
              isCrease = true;
              isBodyBoundary = true;
              if (z0 <= depth[idx + W]) bodyBoundaryCloser = true;
            } else if (ndot < creaseCos) {
              isCrease = true;
            } else if (ndot > 0.70) {
              evalMidPlaneStep(x, y, z0, n0x, n0y, n0z, 0, 1, idx + W);
              if (stepAbsMF > 0.22 && Math.abs(stepGap) > Math.max(stepCliffMinDz, stepChord * 0.14)) {
                isCrease = true;
                isDepthCliff = true;
              }
            }
          }
        }

        let deeperCount = 0;
        let shallowerCount = 0;
        let cliffRecessCount = 0;
        for (let k = 0; k < 4; k++) {
          const dOff = k === 0 ? sOff0 : k === 1 ? sOff1 : k === 2 ? sOff2 : sOff3;
          const ni = idx + dOff;
          const fn = faceBuf[ni];
          if (fn < 0 || fn === f0 || (fn >> 16) !== body0) continue;
          if (n0x * nxBuf[ni] + n0y * nyBuf[ni] + n0z * nzBuf[ni] < 0.70) continue;
          const dxPx = k === 0 ? -stride : k === 1 ? stride : 0;
          const dyPx = k === 2 ? -stride : k === 3 ? stride : 0;
          evalMidPlaneStep(x, y, z0, n0x, n0y, n0z, dxPx, dyPx, ni);
          const cavThresh = Math.max(cavMinDz, stepChord * 0.14);
          if (stepGap > cavThresh && stepGap < cavMaxDz) deeperCount++;
          else if (-stepGap > cavThresh && -stepGap < rimMaxDz) shallowerCount++;
          if (stepAbsMF > 0.22 && stepGap > Math.max(stepCliffMinDz, stepChord * 0.14)) cliffRecessCount++;
        }
        // Check wider 3-stride neighborhood so narrow recessed slits/steps read distinctly darker than raised noses (#6042).
        if (cliffRecessCount === 0 && x >= wallReach && x < W - wallReach && y >= wallReach && y < H - wallReach) {
          let tallWalls = 0;
          for (let k = 0; k < 4; k++) {
            const dOff = k === 0 ? -wallReach : k === 1 ? wallReach : k === 2 ? -wallReach * W : wallReach * W;
            const ni = idx + dOff;
            const fn = faceBuf[ni];
            if (fn < 0 || fn === f0 || (fn >> 16) !== body0) continue;
            if (n0x * nxBuf[ni] + n0y * nyBuf[ni] + n0z * nzBuf[ni] < 0.70) continue;
            const dxPx = k === 0 ? -wallReach : k === 1 ? wallReach : 0;
            const dyPx = k === 2 ? -wallReach : k === 3 ? wallReach : 0;
            evalMidPlaneStep(x, y, z0, n0x, n0y, n0z, dxPx, dyPx, ni);
            if (stepAbsMF > 0.22 && stepGap > Math.max(stepCliffMinDz, stepChord * 0.18)) {
              tallWalls++;
            }
          }
          if (tallWalls >= 2) cliffRecessCount = tallWalls;
        }
        if (cliffRecessCount > 0) {
          const cliffKeep = Math.max(0.42, 1 - cliffRecessCount * 0.20);
          linR[idx] *= cliffKeep;
          linG[idx] *= cliffKeep;
          linB[idx] *= cliffKeep;
        } else if (deeperCount > 0) {
          const cavKeep = 1 - deeperCount * 0.14;
          linR[idx] *= cavKeep;
          linG[idx] *= cavKeep;
          linB[idx] *= cavKeep;
        } else if (shallowerCount > 0 && isCrease) {
          const luma = 0.2126 * linR[idx] + 0.7152 * linG[idx] + 0.0722 * linB[idx];
          if (luma < 0.045) {
            const rimLift = 0.085 + shallowerCount * 0.025;
            linR[idx] += rimLift;
            linG[idx] += rimLift * 1.03;
            linB[idx] += rimLift * 1.08;
            continue;
          }
        }

        if (isSilhouette || isCrease) {
          const luma = 0.2126 * linR[idx] + 0.7152 * linG[idx] + 0.0722 * linB[idx];
          if (luma > 1.25 && !isDepthCliff) continue;
          // Dark-on-dark multi-body seam separation (#5856): a dark contact line on two black/charcoal parts
          // (e.g. dark anodized metal base resting on dark rubber pad) disappears unless the nearer body's bevel
          // catches a subtle chamfer rim highlight.
          if (isBodyBoundary && bodyBoundaryCloser && luma < 0.045) {
            const sepLift = darkTheme ? 0.042 : 0.040;
            linR[idx] += sepLift;
            linG[idx] += sepLift * 1.04;
            linB[idx] += sepLift * 1.12;
            continue;
          }
          if (isSilhouette && darkTheme && luma < 0.030) {
            const silLift = 0.018;
            linR[idx] += silLift;
            linG[idx] += silLift * 1.05;
            linB[idx] += silLift * 1.14;
            continue;
          }
          const k = isSilhouette ? 0.74 : isDepthCliff ? 0.62 : 0.46;
          const keep = 1 - k;
          linR[idx] = linR[idx] * keep + edgeLinR * k;
          linG[idx] = linG[idx] * keep + edgeLinG * k;
          linB[idx] = linB[idx] * keep + edgeLinB * k;
        }
      }
    }
  }

  private applySectionOutlinePass(
    capFaceTags: ReadonlySet<number>,
    outlineColor: readonly [number, number, number],
    rawWidth: number,
  ): void {
    const widthPx = Number.isFinite(rawWidth) ? Math.min(8, Math.max(0.5, rawWidth)) : 1.8;
    if (!(widthPx > 0)) return;
    const W = this.internalW;
    const H = this.internalH;
    const { faceBuf, linR, linG, linB } = this;
    const rPx = Math.max(1, Math.min(16, Math.round(widthPx * this.ssaa)));
    const r2 = rPx * rPx;
    const outR = clamp01(outlineColor[0]);
    const outG = clamp01(outlineColor[1]);
    const outB = clamp01(outlineColor[2]);
    // Precompute circular neighborhood offsets once per call (small disk, <= ~200 taps).
    const offX: number[] = [];
    const offY: number[] = [];
    for (let dy = -rPx; dy <= rPx; dy++) {
      for (let dx = -rPx; dx <= rPx; dx++) {
        if (dx === 0 && dy === 0) continue;
        if (dx * dx + dy * dy <= r2) {
          offX.push(dx);
          offY.push(dy);
        }
      }
    }
    const nOff = offX.length;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const idx = row + x;
        const f0 = faceBuf[idx];
        if (f0 < 0 || !capFaceTags.has(f0)) continue;
        let isBorder = false;
        for (let k = 0; k < nOff; k++) {
          const nx = x + offX[k];
          const ny = y + offY[k];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H || faceBuf[ny * W + nx] !== f0) {
            isBorder = true;
            break;
          }
        }
        if (isBorder) {
          linR[idx] = outR;
          linG[idx] = outG;
          linB[idx] = outB;
        }
      }
    }
  }

  private rasterizeFrostedZPrepass(
    transTris: readonly TransparentTriRef[],
    startTi: number,
    meshData: TransparentMeshData,
    tag: number,
  ): void {
    const W = this.internalW;
    const H = this.internalH;
    const { depth, frostedFrontZ, frostedFrontTag } = this;
    const isOrtho = this.frameCtx.isOrtho;
    const ind = meshData.ind;
    const scr = meshData.proj;
    for (let k = startTi; k < transTris.length; k++) {
      const r = transTris[k];
      if (!r.isFront || r.meshData !== meshData) break;
      const base = r.triIndex * 3;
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
      const z0 = scr[i0 * 4 + 2];
      const z1 = scr[i1 * 4 + 2];
      const z2 = scr[i2 * 4 + 2];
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
      const signedInvArea = sign / area;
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
            let z: number;
            if (isOrtho) {
              z = b0 * z0 + b1 * z1 + b2 * z2;
            } else {
              const interpInvZ = b0 * invZ0 + b1 * invZ1 + b2 * invZ2;
              z = interpInvZ > 0 ? 1 / interpInvZ : 1e30;
            }
            const idx = rowOff + px;
            if (z < depth[idx]) {
              if (frostedFrontTag[idx] !== tag || z < frostedFrontZ[idx]) {
                frostedFrontTag[idx] = tag;
                frostedFrontZ[idx] = z;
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

  private rasterizeTransparentPass(
    transMeshes: readonly TransparentMeshData[],
    transTris: TransparentTriRef[],
    emissiveSources: readonly EmissiveSourceProxy[],
  ): void {
    const W = this.internalW;
    const H = this.internalH;
    const ssaaScale = this.ssaa;
    const { depth, faceBuf, linR, linG, linB, emMask, frostedFrontZ, frostedFrontTag, finishOut, envOut, filmOut } = this;
    const { isOrtho, darkTheme, radius, focal, orthoPixelWorldSize, eyeX, eyeY, eyeZ, orthoViewX, orthoViewY, orthoViewZ } = this.frameCtx;
    const keyX = STUDIO_KEY_X;
    const keyY = STUDIO_KEY_Y;
    const keyZ = STUDIO_KEY_Z;
    const fillX = STUDIO_FILL_X;
    const fillY = STUDIO_FILL_Y;
    const fillZ = STUDIO_FILL_Z;
    const rimX = STUDIO_RIM_X;
    const rimY = STUDIO_RIM_Y;
    const rimZ = STUDIO_RIM_Z;

    for (let i = 0; i < transMeshes.length; i++) {
      const a = transMeshes[i];
      const volA = Math.max(1e-6, (a.maxX - a.minX) * (a.maxY - a.minY) * (a.maxZ - a.minZ));
      const aCx = (a.minX + a.maxX) * 0.5;
      const aCy = (a.minY + a.maxY) * 0.5;
      const aCz = (a.minZ + a.maxZ) * 0.5;
      let depthNest = 0;
      for (let j = 0; j < transMeshes.length; j++) {
        if (i === j) continue;
        const b = transMeshes[j];
        const volB = Math.max(1e-6, (b.maxX - b.minX) * (b.maxY - b.minY) * (b.maxZ - b.minZ));
        if (volB <= volA * 1.15) continue;
        const pad = Math.max(0.35, Math.cbrt(volB) * 0.12);
        const centerInside =
          aCx >= b.minX - pad && aCx <= b.maxX + pad &&
          aCy >= b.minY - pad && aCy <= b.maxY + pad &&
          aCz >= b.minZ - pad && aCz <= b.maxZ + pad;
        const overlaps =
          a.maxX >= b.minX && a.minX <= b.maxX &&
          a.maxY >= b.minY && a.minY <= b.maxY &&
          a.maxZ >= b.minZ && a.minZ <= b.maxZ;
        if (centerInside && overlaps) {
          depthNest++;
          b.hasNestedChild = true;
        }
      }
      a.nestDepth = depthNest;
      const baseChroma = Math.max(a.baseR, a.baseG, a.baseB) - Math.min(a.baseR, a.baseG, a.baseB);
      const isFrostedMesh = a.transmission > 0.01 && a.roughness >= 0.20;
      const isBubbleMesh = a.ior <= 1.02 && a.transmission > 0.3 && a.opacity > 0.05 && depthNest > 0;
      // Saturated low-roughness transmissive liquids (including amber_tea at transmission=0.85, #6095, and cyan coolant
      // at transmission=0.68, #5860) use single-hit volumetric front shading with zero hollow double-ring artifact.
      a.isColoredLiquid = a.transmission > 0.01 && !isFrostedMesh && !isBubbleMesh && a.transmission <= 0.88 && baseChroma > 0.16;
    }

    const triLayerRank = (ref: TransparentTriRef): number => {
      const m = ref.meshData;
      if (!ref.isFront) return -200 + m.nestDepth * 10;
      // On hollow enclosing shells (e.g. tall hollow sight-glass tube around coolant), inner-bore triangles point
      // inward toward meshCenter and face the camera on the far bore wall; rank them behind the nested child (#5860).
      // Never demote isColoredLiquid triangles so nested 3-layer liquids (e.g. spirit level) stay contiguous.
      if (m.hasNestedChild && !m.isColoredLiquid && ref.isInwardFace) {
        return -195 + m.nestDepth * 10;
      }
      return 100 - m.nestDepth * 10;
    };

    transTris.sort((a, b) => {
      const ra = triLayerRank(a);
      const rb = triLayerRank(b);
      return (ra - rb) || (a.meshData.order - b.meshData.order) || (b.avgZ - a.avgZ) || (a.triIndex - b.triIndex);
    });

    let activeFrontZMesh: TransparentMeshData | null = null;
    let activeFrontZTag = 0;
    const frostedZEps = radius * 2e-4;

    for (let ti = 0; ti < transTris.length; ti++) {
      const ref = transTris[ti];
      const m = ref.meshData;
      const t = ref.triIndex;
      const isFront = ref.isFront;
      const isGlass = m.transmission > 0.01;
      const isFrosted = isGlass && m.roughness >= 0.20;
      const isColoredLiquid = m.isColoredLiquid;
      if ((isFrosted && !isFront && m.emStr > 0.05) || (isColoredLiquid && !isFront)) continue;
      const useFrontZPrepass = (isFrosted || isColoredLiquid) && isFront;
      if (useFrontZPrepass) {
        if (m !== activeFrontZMesh) {
          this.frostedTagSeq = (this.frostedTagSeq + 1) & 0x3fffffff;
          if (this.frostedTagSeq === 0) {
            frostedFrontTag.fill(0);
            this.frostedTagSeq = 1;
          }
          activeFrontZMesh = m;
          activeFrontZTag = this.frostedTagSeq;
          this.rasterizeFrostedZPrepass(transTris, ti, m, activeFrontZTag);
        }
      } else {
        activeFrontZMesh = null;
      }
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
      const fnLen = Math.sqrt(fnX * fnX + fnY * fnY + fnZ * fnZ);
      if (fnLen < 1e-12) continue;
      const invFn = 1 / fnLen;
      fnX *= invFn;
      fnY *= invFn;
      fnZ *= invFn;

      const flip = isFront ? 1 : -1;
      const gNx = fnX * flip;
      const gNy = fnY * flip;
      const gNz = fnZ * flip;
      const mSmoothCos = m.hasExplicitNormals ? 0.15 : STUDIO_SMOOTH_COS_THRESHOLD;

      let n0x = vNorm[i0 * 3] * flip;
      let n0y = vNorm[i0 * 3 + 1] * flip;
      let n0z = vNorm[i0 * 3 + 2] * flip;
      if (n0x * gNx + n0y * gNy + n0z * gNz < mSmoothCos) { n0x = gNx; n0y = gNy; n0z = gNz; }
      let n1x = vNorm[i1 * 3] * flip;
      let n1y = vNorm[i1 * 3 + 1] * flip;
      let n1z = vNorm[i1 * 3 + 2] * flip;
      if (n1x * gNx + n1y * gNy + n1z * gNz < mSmoothCos) { n1x = gNx; n1y = gNy; n1z = gNz; }
      let n2x = vNorm[i2 * 3] * flip;
      let n2y = vNorm[i2 * 3 + 1] * flip;
      let n2z = vNorm[i2 * 3 + 2] * flip;
      if (n2x * gNx + n2y * gNy + n2z * gNz < mSmoothCos) { n2x = gNx; n2y = gNy; n2z = gNz; }

      const isBubble = m.ior <= 1.02 && m.transmission > 0.3 && m.opacity > 0.05 && m.nestDepth > 0;
      const effIor = isBubble ? 1.38 : m.ior;
      const f0Ior = Math.pow((effIor - 1) / (effIor + 1), 2);
      const f0 = f0Ior * (1 - m.metallic) + ((m.baseR + m.baseG + m.baseB) / 3) * m.metallic;
      const alpha = m.roughness * m.roughness;
      const alpha2 = alpha * alpha;
      const faceId = m.bodyTagBase + (m.triFace[t] & 0xffff);
      const invArea = 1 / area;
      const z0 = scr[i0 * 4 + 2];
      const z1 = scr[i1 * 4 + 2];
      const z2 = scr[i2 * 4 + 2];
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
      const glassDepthBias = isFront ? 0 : radius * 4e-4;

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
            let z: number;
            if (isOrtho) {
              z = b0 * z0 + b1 * z1 + b2 * z2;
            } else {
              const interpInvZ = b0 * invZ0 + b1 * invZ1 + b2 * invZ2;
              z = interpInvZ > 0 ? 1 / interpInvZ : 1e30;
            }
            const idx = rowOff + px;
            const passFrostedFront = !useFrontZPrepass
              || (frostedFrontTag[idx] === activeFrontZTag && z <= frostedFrontZ[idx] + frostedZEps);
            if (passFrostedFront && z < depth[idx] - glassDepthBias) {
              if (useFrontZPrepass) {
                frostedFrontTag[idx] = -activeFrontZTag;
              }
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

              const pb0 = isOrtho ? b0 : b0 * invZ0 * z;
              const pb1 = isOrtho ? b1 : b1 * invZ1 * z;
              const pb2 = 1 - pb0 - pb1;
              const wx = pb0 * p0x + pb1 * p1x + pb2 * p2x;
              const wy = pb0 * p0y + pb1 * p1y + pb2 * p2y;
              const wz = pb0 * p0z + pb1 * p1z + pb2 * p2z;

              let pvX: number;
              let pvY: number;
              let pvZ: number;
              if (isOrtho) {
                pvX = orthoViewX;
                pvY = orthoViewY;
                pvZ = orthoViewZ;
              } else {
                pvX = eyeX - wx;
                pvY = eyeY - wy;
                pvZ = eyeZ - wz;
                const invPv = 1 / (Math.sqrt(pvX * pvX + pvY * pvY + pvZ * pvZ) || 1);
                pvX *= invPv;
                pvY *= invPv;
                pvZ *= invPv;
              }

              let effBaseR = m.baseR;
              let effBaseG = m.baseG;
              let effBaseB = m.baseB;
              let effRough = m.roughness;
              let effAlpha2 = alpha2;
              if (m.finish) {
                const macroNdotV = Math.abs(wnX * pvX + wnY * pvY + wnZ * pvZ);
                const outPixWorld = (isOrtho ? orthoPixelWorldSize : z / focal) * ssaaScale;
                evaluateProceduralFinish(
                  m.finish,
                  wx,
                  wy,
                  wz,
                  gNx,
                  gNy,
                  gNz,
                  wnX,
                  wnY,
                  wnZ,
                  m.roughness,
                  outPixWorld,
                  finishOut,
                  macroNdotV,
                  m.baseLuma,
                );
                wnX = finishOut.nx;
                wnY = finishOut.ny;
                wnZ = finishOut.nz;
                effBaseR = m.baseR * finishOut.albedoScale;
                effBaseG = m.baseG * finishOut.albedoScale;
                effBaseB = m.baseB * finishOut.albedoScale;
                effRough = finishOut.roughness;
                const effA = effRough * effRough;
                effAlpha2 = effA * effA;
              }

              const ndotlKey = wnX * keyX + wnY * keyY + wnZ * keyZ;
              const kDiff = ndotlKey > 0 ? ndotlKey : 0;
              const fDot = wnX * fillX + wnY * fillY + wnZ * fillZ;
              const rDot = wnX * rimX + wnY * rimY + wnZ * rimZ;
              const vDot = wnX * pvX + wnY * pvY + wnZ * pvZ;
              const ndotv = vDot > 0 ? vDot : 0;

              let hx = keyX + pvX;
              let hy = keyY + pvY;
              let hz = keyZ + pvZ;
              const invH = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
              hx *= invH;
              hy *= invH;
              hz *= invH;
              const hDot = wnX * hx + wnY * hy + wnZ * hz;
              const ndoth = hDot > 0 ? hDot : 0;

              const denom = ndoth * ndoth * (effAlpha2 - 1) + 1;
              const specD = effAlpha2 / (Math.PI * denom * denom);
              const oneMinusV = 1 - ndotv;
              const om2 = oneMinusV * oneMinusV;
              const schlick = om2 * om2 * oneMinusV;
              const fresnel = f0 + (1 - f0) * schlick;
              const rawSpec = specD * Math.max(fresnel, 0.04) * (0.26 + kDiff * 0.58);
              const spec = rawSpec > 1.8 ? 1.8 : rawSpec;

              const refX = 2 * ndotv * wnX - pvX;
              const refY = 2 * ndotv * wnY - pvY;
              const refZ = 2 * ndotv * wnZ - pvZ;
              sampleStudioEnv(refX, refY, refZ, effRough, darkTheme, envOut);
              applyThinFilmTint(m.film, ndotv, filmOut);

              const dstR = linR[idx];
              const dstG = linG[idx];
              const dstB = linB[idx];

              if (isBubble) {
                if (!isFront) {
                  const backTint = 0.22;
                  linR[idx] = dstR * (1 - backTint) + (effBaseR * 0.94 + 0.16) * backTint;
                  linG[idx] = dstG * (1 - backTint) + (effBaseG * 0.96 + 0.16) * backTint;
                  linB[idx] = dstB * (1 - backTint) + (effBaseB * 0.99 + 0.18) * backTint;
                } else {
                  const meniscus = Math.pow(oneMinusV, 2.0);
                  const cavityClear = 0.62 * (1 - meniscus * 0.45);
                  const rimBright = meniscus * 1.15 + spec * 1.1;
                  const darkBand = Math.exp(-Math.pow((ndotv - 0.38) / 0.14, 2)) * 0.68;
                  const bodyKeep = 1 - cavityClear;
                  const airR = dstR * bodyKeep + (effBaseR * 0.95 + 0.24) * cavityClear;
                  const airG = dstG * bodyKeep + (effBaseG * 0.97 + 0.24) * cavityClear;
                  const airB = dstB * bodyKeep + (effBaseB * 1.0 + 0.26) * cavityClear;
                  linR[idx] = airR * (1 - darkBand) + rimBright * (0.90 + envOut.r * 0.16);
                  linG[idx] = airG * (1 - darkBand) + rimBright * (0.94 + envOut.g * 0.16);
                  linB[idx] = airB * (1 - darkBand) + rimBright * (1.00 + envOut.b * 0.18);
                }
                faceBuf[idx] = faceId;
              } else if (isColoredLiquid) {
                // Cohesive solid volumetric liquid shading (exponential Beer-Lambert chord depth + subtle top meniscus rim, #5860).
                const chordDepth = 0.62 + 0.38 * ndotv;
                const sigma = ((1 - m.transmission) * 2.2 + 1.85) * chordDepth;
                const transR = Math.exp(-sigma * (1 - effBaseR));
                const transG = Math.exp(-sigma * (1 - effBaseG));
                const transB = Math.exp(-sigma * (1 - effBaseB));
                const isTopMeniscus = wnZ > 0.72;
                const volScatter = clamp01((1 - m.transmission) * (isTopMeniscus ? 0.78 : 0.62) + (isTopMeniscus ? 0.14 : 0.16 * chordDepth));
                const hemi = 0.30 + 0.18 * (wnZ * 0.5 + 0.5);
                const diff = hemi + kDiff * 0.62 + (fDot > 0 ? fDot : 0) * 0.24 + (rDot > 0 ? rDot : 0) * 0.18;
                const reflWeight = clamp01((fresnel * 0.30 + schlick * 0.32) * (isTopMeniscus ? 1.15 : 0.85));
                const meniscusGlow = isTopMeniscus ? (0.04 + 0.10 * oneMinusV) : (0.05 * Math.pow(oneMinusV, 1.8));
                const keep = 1 - volScatter;
                linR[idx] = dstR * transR * keep + effBaseR * (diff * volScatter + meniscusGlow) + envOut.r * reflWeight * filmOut.r + spec * 0.82 * filmOut.r;
                linG[idx] = dstG * transG * keep + effBaseG * (diff * volScatter + meniscusGlow) + envOut.g * reflWeight * filmOut.g + spec * 0.82 * filmOut.g;
                linB[idx] = dstB * transB * keep + effBaseB * (diff * volScatter + meniscusGlow) + envOut.b * reflWeight * 1.04 * filmOut.b + spec * 0.86 * filmOut.b;
                faceBuf[idx] = faceId;
              } else if (isGlass) {
                const chroma = Math.max(effBaseR, effBaseG, effBaseB) - Math.min(effBaseR, effBaseG, effBaseB);
                const isClearOptical = (m.transmission > 0.88 || (m.transmission >= 0.72 && chroma <= 0.16)) && effRough <= 0.15;
                const wallScale = isFront ? 1.0 : (isFrosted ? 0.16 * ndotv : isClearOptical ? 0.10 : 0.20);
                const absStrength = isClearOptical
                  ? ((1 - m.transmission) * 0.42 + 0.025) * wallScale
                  : ((1 - m.transmission) * (0.72 + chroma * 0.95) + (isFrosted ? 0.18 : 0.12 + chroma * 0.35)) * wallScale;
                const transR = clamp01(1 - absStrength * (1 - effBaseR));
                const transG = clamp01(1 - absStrength * (1 - effBaseG));
                const transB = clamp01(1 - absStrength * (1 - effBaseB));

                const scatterAlpha = isFrosted
                  ? clamp01((1 - m.transmission * 0.72) * (0.26 + effRough * 0.44) * wallScale)
                  : isClearOptical
                    ? 0
                    : clamp01((1 - m.transmission) * (0.14 + chroma * 0.22) * wallScale);
                const hemi = 0.24 + 0.14 * (wnZ * 0.5 + 0.5);
                const diff = hemi + kDiff * 0.68 + (fDot > 0 ? fDot : 0) * 0.24 + (rDot > 0 ? rDot : 0) * 0.16;

                let scatterEmR = 0;
                let scatterEmG = 0;
                let scatterEmB = 0;
                if (isFront && m.emStr > 0.01) {
                  const selfEmGain = isFrosted ? (0.48 + 0.22 * ndotv) : 0.75;
                  scatterEmR += m.emR * selfEmGain;
                  scatterEmG += m.emG * selfEmGain;
                  scatterEmB += m.emB * selfEmGain;
                }
                if (isFrosted && emissiveSources.length > 0 && isFront) {
                  const frostFactor = clamp01(m.transmission * (0.55 + effRough * 1.05));
                  for (let ei = 0; ei < emissiveSources.length; ei++) {
                    const src = emissiveSources[ei];
                    if (src.bodyTagBase === m.bodyTagBase) continue;
                    const pts = src.pointsFlat;
                    const pCnt = src.pointCount;
                    let minD2 = Infinity;
                    for (let pi = 0; pi < pCnt; pi++) {
                      const po = pi * 3;
                      const dx = wx - pts[po];
                      const dy = wy - pts[po + 1];
                      const dz = wz - pts[po + 2];
                      const d2 = dx * dx + dy * dy + dz * dz;
                      if (d2 < minD2) minD2 = d2;
                    }
                    const att = 1 / (1 + minD2 * src.invFalloffSq);
                    const contrib = src.strength * att * frostFactor * 0.62;
                    scatterEmR += src.r * contrib;
                    scatterEmG += src.g * contrib;
                    scatterEmB += src.b * contrib;
                  }
                }

                const reflWeight = isFront
                  ? isClearOptical
                    ? clamp01((fresnel * 0.16 + schlick * 0.42) * (0.72 + m.clearcoat * 0.28))
                    : clamp01((fresnel * 0.48 + schlick * (isFrosted ? 0.16 : 0.28)) * (0.68 + m.clearcoat * 0.32))
                  : fresnel * 0.06;
                const arSheen = isFront ? (fresnel * 0.60 + 0.08) * filmOut.sheen : 0;
                const keep = 1 - scatterAlpha;
                const specScale = isFront ? (isFrosted ? 0.24 : 0.78) : 0.10;

                let outLinR = dstR * transR * keep + effBaseR * diff * scatterAlpha + envOut.r * reflWeight * filmOut.r + spec * specScale * filmOut.r + arSheen * 0.18 + scatterEmR;
                let outLinG = dstG * transG * keep + effBaseG * diff * scatterAlpha + envOut.g * reflWeight * filmOut.g + spec * specScale * filmOut.g + arSheen * 0.72 + scatterEmG;
                let outLinB = dstB * transB * keep + effBaseB * diff * scatterAlpha + envOut.b * reflWeight * 1.04 * filmOut.b + spec * specScale * 1.05 * filmOut.b + arSheen + scatterEmB;
                if (!darkTheme && isFront && m.transmission >= 0.80 && effRough <= 0.18) {
                  const rimCurve = Math.pow(oneMinusV, 1.85);
                  const dstLuma = 0.2126 * dstR + 0.7152 * dstG + 0.0722 * dstB;
                  const bgBright = clamp01((dstLuma - 0.15) * 1.35);
                  // Scale light-theme glass rim darkening strictly by backdrop brightness so opaque dark gauge dials/needles
                  // directly behind clear glass covers are never blackened (#5860) while light-backdrop rims stay crisp (#5968).
                  const rimDark = clamp01(rimCurve * 0.88 * bgBright);
                  outLinR = outLinR * (1 - rimDark) + 0.08 * rimDark + spec * 0.22;
                  outLinG = outLinG * (1 - rimDark * 0.94) + 0.12 * rimDark + spec * 0.22;
                  outLinB = outLinB * (1 - rimDark * 0.86) + 0.18 * rimDark + spec * 0.25;
                }
                linR[idx] = outLinR;
                linG[idx] = outLinG;
                linB[idx] = outLinB;
                if (scatterEmR + scatterEmG + scatterEmB > 0.12) emMask[idx] = 1;
                faceBuf[idx] = faceId;
              } else if (m.ghost) {
                const rimGhost = Math.pow(oneMinusV, 2.0);
                const gAlpha = clamp01(m.opacity * (0.45 + 1.45 * rimGhost)) * (isFront ? 1.0 : 0.35);
                if (gAlpha > 1e-4) {
                  const gBase = darkTheme ? (0.52 + 0.36 * rimGhost) : (0.42 - 0.16 * rimGhost);
                  const keep = 1 - gAlpha;
                  linR[idx] = dstR * keep + gBase * 0.92 * gAlpha;
                  linG[idx] = dstG * keep + gBase * 0.96 * gAlpha;
                  linB[idx] = dstB * keep + gBase * 1.04 * gAlpha;
                  faceBuf[idx] = faceId;
                }
              } else {
                const effAlpha = clamp01(m.opacity + fresnel * 0.22);
                if (effAlpha > 1e-4 || spec > 1e-4) {
                  const hemi = 0.24 + 0.14 * (wnZ * 0.5 + 0.5);
                  const diff = (hemi + kDiff * 0.78 + (fDot > 0 ? fDot : 0) * 0.28 + (rDot > 0 ? rDot : 0) * 0.18) * (1 - m.metallic * 0.80);
                  const keep = 1 - effAlpha;
                  const arSheen = (fresnel * 0.55 + 0.05) * filmOut.sheen;
                  linR[idx] = dstR * keep + (effBaseR * diff) * effAlpha + spec * 0.65 * filmOut.r + arSheen * 0.18;
                  linG[idx] = dstG * keep + (effBaseG * diff) * effAlpha + spec * 0.65 * filmOut.g + arSheen * 0.72;
                  linB[idx] = dstB * keep + (effBaseB * diff) * effAlpha + spec * 0.70 * filmOut.b + arSheen;
                  faceBuf[idx] = faceId;
                }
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

  private applyEmissiveBloomPass(): void {
    const W = this.internalW;
    const H = this.internalH;
    const { depth, faceBuf, linR, linG, linB, emMask, rBuf, gBuf, bBuf, hdrOut } = this;
    const darkTheme = this.frameCtx.darkTheme;
    const sceneRadius = this.frameCtx.radius;
    const bw = Math.max(1, W >> 1);
    const bh = Math.max(1, H >> 1);
    const bLen = bw * bh;
    if (!this.bloomR || this.bloomR.length < bLen) {
      this.bloomR = new Float32Array(bLen);
      this.bloomG = new Float32Array(bLen);
      this.bloomB = new Float32Array(bLen);
      this.bloomTmpR = new Float32Array(bLen);
      this.bloomTmpG = new Float32Array(bLen);
      this.bloomTmpB = new Float32Array(bLen);
      this.bloomEmZ = new Float32Array(bLen);
      this.bloomEmZTmp = new Float32Array(bLen);
    }
    const bR = this.bloomR;
    const bG = this.bloomG!;
    const bB = this.bloomB!;
    const tR = this.bloomTmpR!;
    const tG = this.bloomTmpG!;
    const tB = this.bloomTmpB!;
    const emZ = this.bloomEmZ!;
    const emZTmp = this.bloomEmZTmp!;
    bR.fill(0, 0, bLen);
    bG.fill(0, 0, bLen);
    bB.fill(0, 0, bLen);
    tR.fill(0, 0, bLen);
    tG.fill(0, 0, bLen);
    tB.fill(0, 0, bLen);
    emZ.fill(1e30, 0, bLen);
    emZTmp.fill(1e30, 0, bLen);

    const thresh = 0.65;
    let minBx = bw;
    let maxBx = -1;
    let minBy = bh;
    let maxBy = -1;
    for (let by = 0; by < bh; by++) {
      const sy = by << 1;
      const r0 = sy * W;
      const r1 = Math.min(H - 1, sy + 1) * W;
      const dstRow = by * bw;
      for (let bx = 0; bx < bw; bx++) {
        const sx = bx << 1;
        const sx1 = Math.min(W - 1, sx + 1);
        const i00 = r0 + sx;
        const i01 = r0 + sx1;
        const i10 = r1 + sx;
        const i11 = r1 + sx1;
        const m00 = emMask[i00];
        const m01 = emMask[i01];
        const m10 = emMask[i10];
        const m11 = emMask[i11];
        if ((m00 | m01 | m10 | m11) === 0) continue;
        const ar = 0.25 * (linR[i00] * m00 + linR[i01] * m01 + linR[i10] * m10 + linR[i11] * m11);
        const ag = 0.25 * (linG[i00] * m00 + linG[i01] * m01 + linG[i10] * m10 + linG[i11] * m11);
        const ab = 0.25 * (linB[i00] * m00 + linB[i01] * m01 + linB[i10] * m10 + linB[i11] * m11);
        const peak = Math.max(ar, ag, ab);
        if (peak > thresh) {
          const gain = Math.min(5.0, peak - thresh) / peak;
          bR[dstRow + bx] = ar * gain;
          bG[dstRow + bx] = ag * gain;
          bB[dstRow + bx] = ab * gain;
          let minZ = 1e30;
          if (m00 !== 0 && depth[i00] < minZ) minZ = depth[i00];
          if (m01 !== 0 && depth[i01] < minZ) minZ = depth[i01];
          if (m10 !== 0 && depth[i10] < minZ) minZ = depth[i10];
          if (m11 !== 0 && depth[i11] < minZ) minZ = depth[i11];
          emZ[dstRow + bx] = minZ;
          if (bx < minBx) minBx = bx;
          if (bx > maxBx) maxBx = bx;
          if (by < minBy) minBy = by;
          if (by > maxBy) maxBy = by;
        }
      }
    }
    if (maxBx < minBx || maxBy < minBy) return;

    const rad = this.ssaa === 2 ? 6 : 3;
    const invSpan = 1 / (rad * 2 + 1);
    const pad = rad * 3 + 2;
    const x0 = Math.max(0, minBx - pad);
    const x1 = Math.min(bw - 1, maxBx + pad);
    const y0 = Math.max(0, minBy - pad);
    const y1 = Math.min(bh - 1, maxBy + pad);
    for (let pass = 0; pass < 3; pass++) {
      for (let by = y0; by <= y1; by++) {
        const row = by * bw;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (let k = -rad; k <= rad; k++) {
          const cx = x0 + k;
          if (cx >= x0 && cx <= x1) {
            const idxK = row + cx;
            sr += bR[idxK];
            sg += bG[idxK];
            sb += bB[idxK];
          }
        }
        tR[row + x0] = sr > 0 ? sr * invSpan : 0;
        tG[row + x0] = sg > 0 ? sg * invSpan : 0;
        tB[row + x0] = sb > 0 ? sb * invSpan : 0;
        for (let bx = x0 + 1; bx <= x1; bx++) {
          const subX = bx - rad - 1;
          const addX = bx + rad;
          if (subX >= x0 && subX <= x1) {
            const subI = row + subX;
            sr -= bR[subI];
            sg -= bG[subI];
            sb -= bB[subI];
          }
          if (addX >= x0 && addX <= x1) {
            const addI = row + addX;
            sr += bR[addI];
            sg += bG[addI];
            sb += bB[addI];
          }
          tR[row + bx] = sr > 0 ? sr * invSpan : 0;
          tG[row + bx] = sg > 0 ? sg * invSpan : 0;
          tB[row + bx] = sb > 0 ? sb * invSpan : 0;
        }
      }
      for (let bx = x0; bx <= x1; bx++) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (let k = -rad; k <= rad; k++) {
          const cy = y0 + k;
          if (cy >= y0 && cy <= y1) {
            const oK = cy * bw + bx;
            sr += tR[oK];
            sg += tG[oK];
            sb += tB[oK];
          }
        }
        bR[y0 * bw + bx] = sr > 0 ? sr * invSpan : 0;
        bG[y0 * bw + bx] = sg > 0 ? sg * invSpan : 0;
        bB[y0 * bw + bx] = sb > 0 ? sb * invSpan : 0;
        for (let by = y0 + 1; by <= y1; by++) {
          const subY = by - rad - 1;
          const addY = by + rad;
          if (subY >= y0 && subY <= y1) {
            const subO = subY * bw + bx;
            sr -= tR[subO];
            sg -= tG[subO];
            sb -= tB[subO];
          }
          if (addY >= y0 && addY <= y1) {
            const addO = addY * bw + bx;
            sr += tR[addO];
            sg += tG[addO];
            sb += tB[addO];
          }
          const dstO = by * bw + bx;
          bR[dstO] = sr > 0 ? sr * invSpan : 0;
          bG[dstO] = sg > 0 ? sg * invSpan : 0;
          bB[dstO] = sb > 0 ? sb * invSpan : 0;
        }
      }
      // Separable min-filter on emissive emitter depth so foreground opaque occluders (e.g. needle
      // passing in front of an emissive ring) are cleanly distinguished from surfaces at/behind the emitter (#6085).
      for (let by = y0; by <= y1; by++) {
        const row = by * bw;
        for (let bx = x0; bx <= x1; bx++) {
          const kx0 = Math.max(x0, bx - rad);
          const kx1 = Math.min(x1, bx + rad);
          let mz = 1e30;
          for (let kx = kx0; kx <= kx1; kx++) {
            const zVal = emZ[row + kx];
            if (zVal < mz) mz = zVal;
          }
          emZTmp[row + bx] = mz;
        }
      }
      for (let bx = x0; bx <= x1; bx++) {
        for (let by = y0; by <= y1; by++) {
          const ky0 = Math.max(y0, by - rad);
          const ky1 = Math.min(y1, by + rad);
          let mz = 1e30;
          for (let ky = ky0; ky <= ky1; ky++) {
            const zVal = emZTmp[ky * bw + bx];
            if (zVal < mz) mz = zVal;
          }
          emZ[by * bw + bx] = mz;
        }
      }
    }
    const occludeBias = Math.max(0.15, sceneRadius * 0.0025);
    const occludeSpan = occludeBias * 1.5;
    const hy0 = Math.max(0, y0 << 1);
    const hy1 = Math.min(H - 1, (y1 << 1) + 1);
    const hx0 = Math.max(0, x0 << 1);
    const hx1 = Math.min(W - 1, (x1 << 1) + 1);
    for (let y = hy0; y <= hy1; y++) {
      const by = Math.min(bh - 1, y >> 1);
      const bRow = by * bw;
      const row = y * W;
      for (let x = hx0; x <= hx1; x++) {
        const bo = bRow + Math.min(bw - 1, x >> 1);
        const gr0 = bR[bo];
        const gg0 = bG[bo];
        const gb0 = bB[bo];
        const gPeak0 = gr0 > gg0 ? (gr0 > gb0 ? gr0 : gb0) : (gg0 > gb0 ? gg0 : gb0);
        if (gPeak0 > 1e-4) {
          const idx = row + x;
          if (faceBuf[idx] >= 0) {
            const wasEmissive = emMask[idx] !== 0;
            let fgScale = 1;
            if (!wasEmissive) {
              const pixZ = depth[idx];
              const srcZ = emZ[bo];
              if (srcZ < 1e29 && pixZ < srcZ - occludeBias) {
                const occl = clamp01((srcZ - occludeBias - pixZ) / occludeSpan);
                fgScale = 1 - occl * 0.97;
              }
            }
            const gr = gr0 * fgScale;
            const gg = gg0 * fgScale;
            const gb = gb0 * fgScale;
            const gPeak = gPeak0 * fgScale;
            if (!wasEmissive && gPeak > 0.12) emMask[idx] = 2;
            if (!darkTheme && !wasEmissive) {
              const bgLuma = 0.2126 * linR[idx] + 0.7152 * linG[idx] + 0.0722 * linB[idx];
              const tintBlend = clamp01(gPeak * 0.42) * clamp01((bgLuma - 0.30) * 1.4);
              const nr = gr0 / gPeak0;
              const ng = gg0 / gPeak0;
              const nb = gb0 / gPeak0;
              linR[idx] = linR[idx] * (1 - tintBlend * 0.45) + nr * tintBlend * 1.25 + gr * 0.36;
              linG[idx] = linG[idx] * (1 - tintBlend * 0.45) + ng * tintBlend * 1.25 + gg * 0.36;
              linB[idx] = linB[idx] * (1 - tintBlend * 0.45) + nb * tintBlend * 1.25 + gb * 0.36;
            } else {
              linR[idx] += gr * 0.48;
              linG[idx] += gg * 0.48;
              linB[idx] += gb * 0.48;
            }
          } else if (darkTheme) {
            toneMapHdrRgb(gr0 * 0.46, gg0 * 0.46, gb0 * 0.46, hdrOut);
            rBuf[idx] = linearToSrgbByte(SRGB_TO_LINEAR_LUT[rBuf[idx]] + SRGB_TO_LINEAR_LUT[hdrOut.r]);
            gBuf[idx] = linearToSrgbByte(SRGB_TO_LINEAR_LUT[gBuf[idx]] + SRGB_TO_LINEAR_LUT[hdrOut.g]);
            bBuf[idx] = linearToSrgbByte(SRGB_TO_LINEAR_LUT[bBuf[idx]] + SRGB_TO_LINEAR_LUT[hdrOut.b]);
          } else {
            const halo = (1 - Math.exp(-gPeak0 * 0.65)) * 0.34;
            const nr = linearToSrgbByte(gr0 / gPeak0);
            const ng = linearToSrgbByte(gg0 / gPeak0);
            const nb = linearToSrgbByte(gb0 / gPeak0);
            rBuf[idx] = Math.round(rBuf[idx] * (1 - halo) + nr * halo);
            gBuf[idx] = Math.round(gBuf[idx] * (1 - halo) + ng * halo);
            bBuf[idx] = Math.round(bBuf[idx] * (1 - halo) + nb * halo);
          }
        }
      }
    }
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

let cachedSingleViewRenderer: ArenaStudioRenderer | null = null;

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
  const internalPx = width * height * ssaa * ssaa;
  if (internalPx <= 8_000_000) {
    if (
      !cachedSingleViewRenderer ||
      cachedSingleViewRenderer.width !== width ||
      cachedSingleViewRenderer.height !== height ||
      cachedSingleViewRenderer.ssaa !== ssaa
    ) {
      cachedSingleViewRenderer = new ArenaStudioRenderer(width, height, ssaa);
    }
    return cachedSingleViewRenderer.render(meshes, options, true);
  }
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
