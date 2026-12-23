// Tree-shakeable direct B-rep primitive constructors and exporters for `@barocss/cad/api` (#3362).
// Deliberately avoids importing `part-model.ts` so lightweight consumers (box/cylinder/extrude + mesh + STEP/STL)
// stay ~100 KB gzipped instead of pulling in all 60+ universal feature evaluators.
import { BrepError, type Brep } from '../brep/brep-core.js';
import { extrudeProfileWithHoles, type ProfileWithHolesInput } from '../brep/brep-sweep.js';
import { tessellateBrep, type BrepTessellationOptions } from '../brep/brep-tessellate.js';
import { exportStep, type StepExportOptions } from '../io/step.js';
import { encodeBinaryStl, encodeNamedFaceAsciiStl } from '../io/stl.js';
import type { MeshData } from './core.js';
import { brepLines } from './select.js';

export interface BoxBrepOptions {
  /** Minimum corner `[x, y, z]` in millimetres. Default: `[0, 0, 0]`. */
  readonly origin?: readonly [number, number, number];
  readonly id?: string;
}

export interface CylinderBrepOptions {
  /** Base center `[x, y, z]` in millimetres. Default: `[0, 0, 0]`. */
  readonly center?: readonly [number, number, number];
  readonly id?: string;
}

export interface BrepMeshDataOptions extends BrepTessellationOptions {
  readonly key?: string;
  /** Include selectable display edge lines (`lines`). Default: `true`. */
  readonly includeLines?: boolean;
}

export interface BrepStlExportOptions extends BrepTessellationOptions {
  readonly format?: 'binary' | 'ascii-named-faces';
  readonly name?: string;
}

/**
 * Constructs an exact analytic 6-face B-rep box without loading the full `evaluateCadPart` feature engine.
 */
const MIN_PRIMITIVE_DIM_MM = 1e-6;

function withPrimitivePersistentFaceNames(brep: Brep): Brep {
  if (brep.faces.every(f => typeof f.name === 'string' && f.name.trim().length > 0)) {
    return brep;
  }
  return {
    ...brep,
    faces: brep.faces.map(f => (f.name && f.name.trim().length > 0 ? f : { ...f, name: f.id })),
  };
}


export function createBoxBrep(
  width: number,
  depth: number,
  height: number,
  options: BoxBrepOptions = {},
): Brep {
  if (!Number.isFinite(width) || width < MIN_PRIMITIVE_DIM_MM || !Number.isFinite(depth) || depth < MIN_PRIMITIVE_DIM_MM || !Number.isFinite(height) || height < MIN_PRIMITIVE_DIM_MM) {
    throw new BrepError('INPUT', `createBoxBrep: width, depth, and height must be finite positive numbers >= ${MIN_PRIMITIVE_DIM_MM} mm (got ${width}, ${depth}, ${height})`);
  }
  const [x0, y0, z0] = options.origin ?? [0, 0, 0];
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0)) {
    throw new BrepError('INPUT', `createBoxBrep: origin coordinates must be finite`);
  }
  const x1 = x0 + width;
  const y1 = y0 + depth;
  return withPrimitivePersistentFaceNames(extrudeProfileWithHoles({
    id: options.id ?? 'box',
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    height,
    ...(z0 !== 0 ? { from: z0 } : {}),
  }));
}

/**
 * Constructs an exact analytic rational-NURBS cylinder B-rep without loading `evaluateCadPart`.
 */
export function createCylinderBrep(
  radius: number,
  height: number,
  options: CylinderBrepOptions = {},
): Brep {
  if (!Number.isFinite(radius) || radius < MIN_PRIMITIVE_DIM_MM || !Number.isFinite(height) || height < MIN_PRIMITIVE_DIM_MM) {
    throw new BrepError('INPUT', `createCylinderBrep: radius and height must be finite positive numbers >= ${MIN_PRIMITIVE_DIM_MM} mm (got ${radius}, ${height})`);
  }
  const [cx, cy, z0] = options.center ?? [0, 0, 0];
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(z0)) {
    throw new BrepError('INPUT', `createCylinderBrep: center coordinates must be finite`);
  }
  return withPrimitivePersistentFaceNames(extrudeProfileWithHoles({
    id: options.id ?? 'cylinder',
    outer: [
      { kind: 'arc', start: [cx + radius, cy], center: [cx, cy], direction: 'ccw' },
      { kind: 'arc', start: [cx - radius, cy], center: [cx, cy], direction: 'ccw' },
    ],
    height,
    ...(z0 !== 0 ? { from: z0 } : {}),
  }));
}

/**
 * Extrudes a closed line+arc 2D profile (with optional holes) into an exact B-rep solid
 * without loading `evaluateCadPart`.
 */
export function createExtrudedBrep(input: ProfileWithHolesInput): Brep {
  return withPrimitivePersistentFaceNames(extrudeProfileWithHoles(input));
}

/**
 * Tessellates a `Brep` directly into GPU-ready `MeshData` (`Float32Array` positions/normals, `Uint32Array` indices,
 * and optional selectable display lines) without loading `evaluateCadPart`.
 */
export function tessellateBrepToMeshData(
  brep: Brep,
  options: BrepMeshDataOptions = {},
): MeshData {
  const { key, includeLines = true, ...tessOpts } = options;
  const mesh = tessellateBrep(brep, tessOpts);
  return {
    key: key ?? brep.bodies[0]?.id ?? brep.source.id ?? 'body',
    positions: Float32Array.from(mesh.positions),
    normals: Float32Array.from(mesh.normals),
    indices: mesh.indices,
    ...(includeLines ? { lines: brepLines(brep, mesh) } : {}),
  };
}

/**
 * Exports one or more `Brep` bodies directly to ISO 10303-21 STEP without loading `evaluateCadPart`.
 */
export function exportBrepToStep(
  brep: Brep | readonly Brep[],
  options: StepExportOptions = {},
): string {
  return exportStep(brep, options);
}

/**
 * Exports a `Brep` directly to binary or named-face ASCII STL without loading `evaluateCadPart`.
 */
export function exportBrepToStl(
  brep: Brep,
  options: BrepStlExportOptions = {},
): Uint8Array {
  const { format = 'binary', name, ...tessOpts } = options;
  const mesh = tessellateBrep(brep, tessOpts);
  if (format === 'ascii-named-faces') {
    const faceNames = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
    const groups = mesh.faces.map(mf => ({
      name: faceNames.get(mf.faceId) ?? mf.faceId,
      indices: mesh.indices.subarray(mf.indexOffset, mf.indexOffset + mf.indexCount),
    }));
    return encodeNamedFaceAsciiStl(mesh.positions, groups);
  }
  return encodeBinaryStl(mesh.positions, mesh.indices, name ?? brep.source.id ?? 'BaroCSS CAD');
}
