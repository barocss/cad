// Slicer-Grade Multi-Body `.3mf` & Tessellation Quality Presets (Bambu Studio / PrusaSlicer / OrcaSlicer) (#3482).
//
// Ensures 3D-printed parts never suffer from faceted circular bores or missing units/colors in slicers:
// - Exposes `coarse`, `fine` (0.01 mm), and `ultra-smooth` (0.002 mm) chordal + angular tessellation presets.
// - Verifies watertight manifold edges and strictly outward-facing normals (auto-flipping inverted shells).
// - Exports multi-body `.3mf` with `<model unit="millimeter">`, per-body names, and RGB colors for AMS/MMU.
//
// Pure TypeScript with zero `node:*` or DOM globals; delegates ZIP/XML packaging to `write3mf`.

import { tessellateBrep, type Brep, type BrepMesh } from '@barocss/cad';
import { colorOf, write3mf, type ThreeMfModel, type ThreeMfObject, type ThreeMfStats } from './threemf';

export const SLICER_3MF_CONTRACT = 'barocss-slicer-3mf-v1' as const;

export type SlicerTessellationPresetName = 'coarse' | 'fine' | 'ultra-smooth';

export interface SlicerTessellationSpec {
  readonly name: SlicerTessellationPresetName | 'custom';
  readonly label: string;
  /** Maximum chordal sagitta deviation in millimetres (e.g. 0.01 mm for Fine, 0.002 mm for Ultra-Smooth). */
  readonly chordToleranceMm: number;
  /** Maximum angular step per facet in degrees. */
  readonly angularToleranceDeg: number;
  readonly minSegmentsPerQuarter: number;
  readonly maxSegmentsPerQuarter: number;
}

/** Curated chordal + angular tessellation presets for 3D printing slicers (#3482). */
export const SLICER_TESSELLATION_PRESETS: Readonly<Record<SlicerTessellationPresetName, SlicerTessellationSpec>> = {
  coarse: {
    name: 'coarse',
    label: 'Coarse (0.05 mm)',
    chordToleranceMm: 0.05,
    angularToleranceDeg: 15,
    minSegmentsPerQuarter: 8,
    maxSegmentsPerQuarter: 24,
  },
  fine: {
    name: 'fine',
    label: 'Fine (0.01 mm)',
    chordToleranceMm: 0.01,
    angularToleranceDeg: 6,
    minSegmentsPerQuarter: 16,
    maxSegmentsPerQuarter: 48,
  },
  'ultra-smooth': {
    name: 'ultra-smooth',
    label: 'Ultra-Smooth (0.002 mm)',
    chordToleranceMm: 0.002,
    angularToleranceDeg: 2.5,
    minSegmentsPerQuarter: 32,
    maxSegmentsPerQuarter: 64,
  },
};

export interface SlicerTessellationOverride {
  readonly chordToleranceMm: number;
  readonly angularToleranceDeg?: number;
  readonly minSegmentsPerQuarter?: number;
  readonly maxSegmentsPerQuarter?: number;
}

export type SlicerTessellationOption = SlicerTessellationPresetName | SlicerTessellationOverride;

export interface SlicerManifoldCheck {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly signedVolumeMm3: number;
  readonly flippedInwardNormals: boolean;
  readonly outwardNormalsVerified: boolean;
  readonly openEdges: number;
  readonly nonManifoldEdges: number;
  readonly watertightManifold: boolean;
}

export interface SlicerTessellationResult {
  readonly mesh: BrepMesh;
  readonly preset: SlicerTessellationSpec;
  readonly segmentsPerQuarter: number;
  readonly estimatedChordErrorMm: number;
}

export interface Slicer3mfBodyInput {
  readonly name: string;
  /** RGB hex color (`#RRGGBB` or `#RGB`) for AMS / MMU multi-material assignment. */
  readonly color?: string;
  /** Filament/material label (defaults to `'PLA'`). */
  readonly material?: string;
  /** Optional 1-based AMS filament slot number (1..16). */
  readonly amsSlot?: number;
  /** Source B-Rep solid to tessellate using the selected quality preset (mutually exclusive with `positions`/`indices`). */
  readonly brep?: Brep;
  /** Reference curved feature radius in mm (used to size chordal tessellation when tessellating `brep`). */
  readonly referenceRadiusMm?: number;
  /** Pre-tessellated triangle mesh positions in mm (mutually exclusive with `brep`). */
  readonly positions?: ArrayLike<number>;
  /** Pre-tessellated triangle vertex indices (mutually exclusive with `brep`). */
  readonly indices?: ArrayLike<number>;
  /** Optional per-triangle RGB overrides. */
  readonly triangleColors?: readonly (string | null)[];
}

export interface Slicer3mfOptions {
  readonly title?: string;
  /** Tessellation quality preset (`'coarse' | 'fine' | 'ultra-smooth'`) or custom tolerances. Defaults to `'fine'` (0.01 mm). */
  readonly quality?: SlicerTessellationOption;
  /** Group 2+ bodies into a single aligned multi-material composite object for Bambu Studio / PrusaSlicer / OrcaSlicer AMS (default `true`). */
  readonly groupAsMultiMaterialComposite?: boolean;
  /** If true, refuse export if any body has open or non-manifold edges (default `false`). */
  readonly strictManifold?: boolean;
  /** Optional deterministic UUID generator (useful in tests). */
  readonly uuid?: () => string;
  /** Optional fixed timestamp for deterministic archive bytes. */
  readonly date?: Date;
  /** Optional PNG thumbnail bytes embedded at `/Metadata/thumbnail.png`. */
  readonly thumbnail?: Uint8Array;
}

export interface Slicer3mfBodyReport {
  readonly name: string;
  readonly material: string;
  readonly color: string;
  readonly amsSlot?: number;
  readonly triangles: number;
  readonly vertices: number;
  readonly signedVolumeMm3: number;
  readonly flippedInwardNormals: boolean;
  readonly outwardNormalsVerified: boolean;
  readonly openEdges: number;
  readonly nonManifoldEdges: number;
  readonly watertightManifold: boolean;
  readonly segmentsPerQuarter?: number;
}

export interface Slicer3mfResult {
  readonly contract: typeof SLICER_3MF_CONTRACT;
  readonly bytes: Uint8Array;
  readonly unit: 'millimeter';
  readonly preset: SlicerTessellationSpec;
  readonly bodies: readonly Slicer3mfBodyReport[];
  readonly allWatertightManifold: boolean;
  readonly allOutwardNormalsVerified: boolean;
  readonly stats: ThreeMfStats;
}

const S3MF_AMS_PALETTE: readonly string[] = [
  '#E63946',
  '#457B9D',
  '#2A9D8F',
  '#E9C46A',
  '#F4A261',
  '#8338EC',
  '#3A86FF',
  '#FB5607',
];

// ---- Internal Top-Level Helpers (Zero Nested Named Block Closures) ------------------------------------

function s3mf_clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.ceil(v)));
}

function s3mf_signedVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let vol6 = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    const ax = positions[i0];
    const ay = positions[i0 + 1];
    const az = positions[i0 + 2];
    const bx = positions[i1];
    const by = positions[i1 + 1];
    const bz = positions[i1 + 2];
    const cx = positions[i2];
    const cy = positions[i2 + 1];
    const cz = positions[i2 + 2];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return vol6 / 6;
}

function s3mf_weldAndCheckEdges(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): { openEdges: number; nonManifoldEdges: number } {
  const n = Math.floor(positions.length / 3);
  const f = Float32Array.from(positions);
  const u = new Uint32Array(f.buffer);
  for (let k = 0; k < f.length; k++) if (f[k] === 0) f[k] = 0;
  let size = 1;
  while (size < 2 * Math.max(1, n)) size <<= 1;
  const mask = size - 1;
  const table = new Int32Array(size).fill(-1);
  const remap = new Uint32Array(n);
  const out = new Uint32Array(3 * n);
  let m = 0;
  for (let v = 0; v < n; v++) {
    const x = u[3 * v];
    const y = u[3 * v + 1];
    const z = u[3 * v + 2];
    let h = (Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d)) & mask;
    for (;;) {
      const w = table[h];
      if (w < 0) {
        table[h] = m;
        out[3 * m] = x;
        out[3 * m + 1] = y;
        out[3 * m + 2] = z;
        remap[v] = m++;
        break;
      }
      if (out[3 * w] === x && out[3 * w + 1] === y && out[3 * w + 2] === z) {
        remap[v] = w;
        break;
      }
      h = (h + 1) & mask;
    }
  }

  const triCount = Math.floor(indices.length / 3);
  const dirKeys: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const a = remap[indices[3 * t]];
    const b = remap[indices[3 * t + 1]];
    const c = remap[indices[3 * t + 2]];
    if (a === b || b === c || a === c) continue;
    dirKeys.push(a * m + b, b * m + c, c * m + a);
  }
  const keys = Float64Array.from(dirKeys);
  keys.sort();

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (let i = 0; i < keys.length; i++) {
    if (i > 0 && keys[i] === keys[i - 1]) {
      nonManifoldEdges += 1;
      continue;
    }
    const a = Math.floor(keys[i] / m);
    const b = keys[i] - a * m;
    const rev = b * m + a;
    let lo = 0;
    let hi = keys.length - 1;
    let found = false;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid] === rev) {
        found = true;
        break;
      }
      if (keys[mid] < rev) lo = mid + 1;
      else hi = mid - 1;
    }
    if (!found) openEdges += 1;
  }
  return { openEdges, nonManifoldEdges };
}

function s3mf_estimateBrepRadiusMm(brep: Brep): number {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < brep.vertices.length; i++) {
    const p = brep.vertices[i].point;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  }
  if (!Number.isFinite(minX)) return 10;
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  return Math.max(1, diag * 0.25);
}

// ---- Public Slicer Tessellation & Multi-Body 3MF APIs (#3482) -----------------------------------------

/** Resolves a named preset (`'coarse' | 'fine' | 'ultra-smooth'`) or custom chordal/angular override. */
export function resolveSlicerTessellationPreset(
  option: SlicerTessellationOption = 'fine',
): SlicerTessellationSpec {
  if (typeof option === 'string') {
    return SLICER_TESSELLATION_PRESETS[option];
  }
  const chord = Number.isFinite(option.chordToleranceMm) && option.chordToleranceMm > 0 ? option.chordToleranceMm : 0.01;
  const angle = Number.isFinite(option.angularToleranceDeg) && (option.angularToleranceDeg ?? 0) > 0
    ? (option.angularToleranceDeg as number)
    : 6;
  return {
    name: 'custom',
    label: `Custom (${chord} mm / ${angle} deg)`,
    chordToleranceMm: chord,
    angularToleranceDeg: angle,
    minSegmentsPerQuarter: option.minSegmentsPerQuarter ?? 8,
    maxSegmentsPerQuarter: option.maxSegmentsPerQuarter ?? 64,
  };
}

/**
 * Computes deterministic `segmentsPerQuarter` (1..64) required to satisfy both chordal sagitta
 * tolerance (`chordToleranceMm`) and angular tolerance (`angularToleranceDeg`) for a curved feature
 * of radius `referenceRadiusMm`.
 */
export function segmentsPerQuarterForTolerance(
  spec: SlicerTessellationSpec,
  referenceRadiusMm = 15,
): number {
  const r = Math.max(0.5, referenceRadiusMm);
  const ratio = Math.min(0.95, Math.max(1e-7, spec.chordToleranceMm / r));
  const halfStepRad = Math.acos(1 - ratio);
  const chordStepRad = Math.max(1e-4, 2 * halfStepRad);
  const nChord = (Math.PI * 0.5) / chordStepRad;
  const nAngle = 90 / Math.max(0.5, spec.angularToleranceDeg);
  return s3mf_clampInt(Math.max(nChord, nAngle), spec.minSegmentsPerQuarter, Math.min(64, spec.maxSegmentsPerQuarter));
}

/** Tessellates a kernel `Brep` using a slicer quality preset (`coarse` / `fine` / `ultra-smooth`). */
export function tessellateBrepForSlicer(
  brep: Brep,
  quality: SlicerTessellationOption = 'fine',
  referenceRadiusMm?: number,
): SlicerTessellationResult {
  const preset = resolveSlicerTessellationPreset(quality);
  const radius = referenceRadiusMm ?? s3mf_estimateBrepRadiusMm(brep);
  const segmentsPerQuarter = segmentsPerQuarterForTolerance(preset, radius);
  const mesh = tessellateBrep(brep, { segmentsPerQuarter });
  const stepAngle = (Math.PI * 0.5) / segmentsPerQuarter;
  const estimatedChordErrorMm = radius * (1 - Math.cos(stepAngle * 0.5));
  return {
    mesh,
    preset,
    segmentsPerQuarter,
    estimatedChordErrorMm,
  };
}

/**
 * Verifies closed manifold topology and strictly outward-facing triangle normals.
 * If the signed volume is negative (inverted shell), flips every triangle's winding deterministically
 * so slicers never report inside-out normals.
 */
export function verifyAndOrientManifoldMesh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): SlicerManifoldCheck {
  const posOut = Float32Array.from(positions);
  const idxOut = Uint32Array.from(indices);
  let signedVolumeMm3 = s3mf_signedVolume(posOut, idxOut);
  let flippedInwardNormals = false;

  if (signedVolumeMm3 < -1e-9) {
    for (let t = 0; t + 2 < idxOut.length; t += 3) {
      const tmp = idxOut[t + 1];
      idxOut[t + 1] = idxOut[t + 2];
      idxOut[t + 2] = tmp;
    }
    signedVolumeMm3 = -signedVolumeMm3;
    flippedInwardNormals = true;
  }

  const edges = s3mf_weldAndCheckEdges(posOut, idxOut);
  const watertightManifold = edges.openEdges === 0 && edges.nonManifoldEdges === 0 && idxOut.length >= 12;
  const outwardNormalsVerified = signedVolumeMm3 > 0;

  return {
    positions: posOut,
    indices: idxOut,
    signedVolumeMm3,
    flippedInwardNormals,
    outwardNormalsVerified,
    openEdges: edges.openEdges,
    nonManifoldEdges: edges.nonManifoldEdges,
    watertightManifold,
  };
}

/**
 * Exports slicer-grade multi-body `.3mf` ready for Bambu Studio, PrusaSlicer, and OrcaSlicer (#3482):
 * - Always embeds `<model unit="millimeter">`.
 * - Tessellates B-Rep bodies using `coarse`, `fine` (0.01 mm), or `ultra-smooth` (0.002 mm) presets.
 * - Verifies outward-facing manifold normals (auto-correcting inverted windings).
 * - Preserves per-body names, materials, and RGB display colors for AMS multi-material printing.
 */
export async function exportSlicer3mf(
  bodies: readonly Slicer3mfBodyInput[],
  options: Slicer3mfOptions = {},
): Promise<Slicer3mfResult | { readonly error: string }> {
  if (!bodies || bodies.length === 0) {
    return { error: 'exportSlicer3mf requires at least one body to export.' };
  }

  const preset = resolveSlicerTessellationPreset(options.quality ?? 'fine');
  const title = options.title ?? 'BaroCSS Multi-Body Print';
  const groupComposite = options.groupAsMultiMaterialComposite ?? bodies.length > 1;
  const strictManifold = options.strictManifold ?? false;

  const objects: ThreeMfObject[] = [];
  const reports: Slicer3mfBodyReport[] = [];
  let allWatertightManifold = true;
  let allOutwardNormalsVerified = true;

  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    const bodyName = body.name && body.name.trim().length > 0 ? body.name.trim() : `Body ${i + 1}`;
    const materialBase = body.material && body.material.trim().length > 0 ? body.material.trim() : 'PLA';
    const materialLabel = body.amsSlot !== undefined ? `${materialBase} (AMS ${body.amsSlot})` : materialBase;
    const rawColor = body.color ?? S3MF_AMS_PALETTE[i % S3MF_AMS_PALETTE.length];
    const resolvedColor = colorOf(rawColor) ?? S3MF_AMS_PALETTE[i % S3MF_AMS_PALETTE.length];

    let rawPositions: ArrayLike<number>;
    let rawIndices: ArrayLike<number>;
    let segsPerQuarter: number | undefined;

    if (body.brep) {
      const tess = tessellateBrepForSlicer(body.brep, preset, body.referenceRadiusMm);
      rawPositions = tess.mesh.positions;
      rawIndices = tess.mesh.indices;
      segsPerQuarter = tess.segmentsPerQuarter;
    } else if (body.positions && body.indices) {
      rawPositions = body.positions;
      rawIndices = body.indices;
    } else {
      return { error: `Body "${bodyName}" must provide either a B-Rep solid or mesh positions/indices.` };
    }

    const check = verifyAndOrientManifoldMesh(rawPositions, rawIndices);
    if (strictManifold && !check.watertightManifold) {
      return {
        error: `Body "${bodyName}" is not a watertight manifold (openEdges=${check.openEdges}, nonManifoldEdges=${check.nonManifoldEdges}).`,
      };
    }

    if (!check.watertightManifold) allWatertightManifold = false;
    if (!check.outwardNormalsVerified) allOutwardNormalsVerified = false;

    objects.push({
      name: bodyName,
      positions: check.positions,
      indices: check.indices,
      material: materialLabel,
      color: resolvedColor,
      ...(body.triangleColors ? { triangleColors: body.triangleColors } : {}),
    });

    reports.push({
      name: bodyName,
      material: materialLabel,
      color: resolvedColor,
      ...(body.amsSlot !== undefined ? { amsSlot: body.amsSlot } : {}),
      triangles: Math.floor(check.indices.length / 3),
      vertices: Math.floor(check.positions.length / 3),
      signedVolumeMm3: check.signedVolumeMm3,
      flippedInwardNormals: check.flippedInwardNormals,
      outwardNormalsVerified: check.outwardNormalsVerified,
      openEdges: check.openEdges,
      nonManifoldEdges: check.nonManifoldEdges,
      watertightManifold: check.watertightManifold,
      ...(segsPerQuarter !== undefined ? { segmentsPerQuarter: segsPerQuarter } : {}),
    });
  }

  let items: { readonly object: number; readonly name?: string }[];
  if (groupComposite && objects.length > 1) {
    const compIdx = objects.length;
    const components: { readonly object: number }[] = [];
    for (let i = 0; i < compIdx; i++) components.push({ object: i });
    objects.push({
      name: title,
      material: '',
      color: '',
      components,
    });
    items = [{ object: compIdx, name: title }];
  } else {
    items = objects.map((o, idx) => ({ object: idx, name: o.name }));
  }

  const model: ThreeMfModel = {
    title,
    unit: 'mm',
    objects,
    items,
    ...(options.uuid ? { uuid: options.uuid } : {}),
    ...(options.date ? { date: options.date } : {}),
    ...(options.thumbnail ? { thumbnail: options.thumbnail } : {}),
  };

  const written = await write3mf(model);
  if ('error' in written) return written;

  return {
    contract: SLICER_3MF_CONTRACT,
    bytes: written.bytes,
    unit: 'millimeter',
    preset,
    bodies: reports,
    allWatertightManifold,
    allOutwardNormalsVerified,
    stats: written.stats,
  };
}
