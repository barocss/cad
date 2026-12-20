import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import {
  DEFAULT_REPAIR,
  diagnoseMesh,
  encodeBinaryStl,
  repairMesh,
  type MeshDiagnosis,
  type MeshRepairReport,
  type MeshRepairSteps,
} from '@barocss/cad';
import {
  MESH_UNITS,
  meshInMM,
  readMeshFile,
  type MeshUnit,
} from '@barocss/cad-model/engine/meshImport';
import { CliRefusalError, writeAtomicBytes } from './refusal.ts';

export interface MeshDefectCounts {
  readonly degenerate: number;
  readonly duplicates: number;
  readonly nonManifoldEdges: number;
  readonly inconsistentEdges: number;
  readonly holes: number;
  readonly floaters: number;
  readonly selfIntersections: number;
}

export interface MeshCheckFileReport {
  readonly schema: 'barocss-cad-mesh-check';
  readonly version: 1;
  readonly path: string;
  readonly format: 'stl' | 'obj';
  readonly unit: MeshUnit;
  readonly strict: boolean;
  readonly sizeMM: readonly [number, number, number];
  readonly diagnosis: MeshDiagnosis;
  readonly defects: MeshDefectCounts;
  readonly repairableDefectCount: number;
  readonly unrepairableDefectCount: number;
  readonly totalDefectCount: number;
  readonly unrepairableDefects: readonly string[];
  readonly needsHumanReview: boolean;
  readonly passed: boolean;
}

export interface MeshRepairFileReport {
  readonly schema: 'barocss-cad-mesh-repair';
  readonly version: 1;
  readonly inputPath: string;
  readonly out: string;
  readonly format: 'stl' | 'obj';
  readonly unit: MeshUnit;
  readonly strict: boolean;
  readonly bytes: number;
  readonly sha256: string;
  readonly steps: MeshRepairSteps;
  readonly before: MeshCheckFileReport;
  readonly repairReport: MeshRepairReport;
  readonly after: MeshCheckFileReport;
  readonly repairableDefectsRemaining: number;
  readonly unrepairableDefectsRemaining: number;
  readonly unrepairableDefects: readonly string[];
  readonly needsHumanReview: boolean;
  readonly passed: boolean;
}

function parseMeshUnit(unit: string | undefined): MeshUnit {
  if (unit === undefined) return 'mm';
  const found = MESH_UNITS.find(u => u.value === unit);
  if (!found) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `Unsupported mesh unit "${unit}". Expected one of: mm, cm, m, in.`,
    });
  }
  return found.value;
}

function detectMeshFileFormat(filePath: string): 'stl' | 'obj' {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.obj') return 'obj';
  if (ext === '.stl' || ext === '') return 'stl';
  throw new CliRefusalError({
    code: 'UNSUPPORTED_MESH_FORMAT',
    message: `Unsupported mesh file format "${ext}". Only STL (.stl) and OBJ (.obj) are supported.`,
  });
}

function loadMeshTrianglesInMM(filePath: string, unit: MeshUnit): {
  absPath: string;
  format: 'stl' | 'obj';
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  sizeMM: readonly [number, number, number];
} {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new CliRefusalError({
      code: 'FILE_NOT_FOUND',
      message: `Mesh file not found: ${absPath}`,
      details: { path: absPath },
    });
  }
  const format = detectMeshFileFormat(absPath);
  const bytes = new Uint8Array(readFileSync(absPath));
  const raw = readMeshFile(basename(absPath), bytes);
  if (raw.indices !== null) {
    const scaleFactor = MESH_UNITS.find(u => u.value === unit)!.to;
    const P = raw.positions;
    const n = P.length / 3;
    const scaled = new Float64Array(P.length);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      const x = P[3 * i] * scaleFactor;
      const y = P[3 * i + 1] * scaleFactor;
      const z = P[3 * i + 2] * scaleFactor;
      scaled[3 * i] = x;
      scaled[3 * i + 1] = y;
      scaled[3 * i + 2] = z;
      if (x < lo[0]) lo[0] = x;
      if (x > hi[0]) hi[0] = x;
      if (y < lo[1]) lo[1] = y;
      if (y > hi[1]) hi[1] = y;
      if (z < lo[2]) lo[2] = z;
      if (z > hi[2]) hi[2] = z;
    }
    const sizeMM: [number, number, number] = [
      Math.round((hi[0] - lo[0]) * 1000) / 1000,
      Math.round((hi[1] - lo[1]) * 1000) / 1000,
      Math.round((hi[2] - lo[2]) * 1000) / 1000,
    ];
    return { absPath: realpathSync(absPath), format, positions: scaled, indices: raw.indices, sizeMM };
  }
  const welded = meshInMM(raw, unit);
  return {
    absPath: realpathSync(absPath),
    format,
    positions: welded.positions,
    indices: welded.indices,
    sizeMM: welded.size,
  };
}

function buildCheckReportFromDiagnosis(
  absPath: string,
  format: 'stl' | 'obj',
  unit: MeshUnit,
  strict: boolean,
  sizeMM: readonly [number, number, number],
  diagnosis: MeshDiagnosis,
): MeshCheckFileReport {
  const defects: MeshDefectCounts = {
    degenerate: diagnosis.degenerate,
    duplicates: diagnosis.duplicates,
    nonManifoldEdges: diagnosis.nonManifoldEdges,
    inconsistentEdges: diagnosis.inconsistentEdges,
    holes: diagnosis.holes.length,
    floaters: diagnosis.floaters,
    selfIntersections: diagnosis.selfIntersections,
  };
  const repairableDefectCount =
    defects.degenerate
    + defects.duplicates
    + defects.nonManifoldEdges
    + defects.inconsistentEdges
    + defects.holes
    + defects.floaters;
  const unrepairableDefectCount = defects.selfIntersections;
  const totalDefectCount = repairableDefectCount + unrepairableDefectCount;
  const unrepairableDefects = defects.selfIntersections > 0 ? ['selfIntersections'] : [];
  const topologicalPass =
    diagnosis.closed
    && defects.nonManifoldEdges === 0
    && defects.inconsistentEdges === 0
    && defects.holes === 0
    && defects.selfIntersections === 0;
  const passed = strict ? (topologicalPass && totalDefectCount === 0) : topologicalPass;
  return {
    schema: 'barocss-cad-mesh-check',
    version: 1,
    path: absPath,
    format,
    unit,
    strict,
    sizeMM,
    diagnosis,
    defects,
    repairableDefectCount,
    unrepairableDefectCount,
    totalDefectCount,
    unrepairableDefects,
    needsHumanReview: unrepairableDefectCount > 0,
    passed,
  };
}

function encodeAsciiObj(positions: ArrayLike<number>, indices: ArrayLike<number>): Uint8Array {
  const lines: string[] = ['# BaroCSS CAD repaired mesh'];
  for (let i = 0; i < positions.length; i += 3) {
    lines.push(`v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}`);
  }
  for (let t = 0; t < indices.length; t += 3) {
    lines.push(`f ${indices[t] + 1} ${indices[t + 1] + 1} ${indices[t + 2] + 1}`);
  }
  return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

export function checkMeshFile(
  filePath: string,
  options: { unit?: string; strict?: boolean } = {},
): MeshCheckFileReport {
  const unit = parseMeshUnit(options.unit);
  const strict = options.strict === true;
  const loaded = loadMeshTrianglesInMM(filePath, unit);
  const diagnosis = diagnoseMesh(loaded.positions, loaded.indices);
  return buildCheckReportFromDiagnosis(loaded.absPath, loaded.format, unit, strict, loaded.sizeMM, diagnosis);
}

export function repairMeshFileToPath(
  filePath: string,
  outPath: string,
  options: { unit?: string; strict?: boolean; steps?: MeshRepairSteps } = {},
): MeshRepairFileReport {
  const unit = parseMeshUnit(options.unit);
  const strict = options.strict === true;
  const loaded = loadMeshTrianglesInMM(filePath, unit);
  const resolvedOut = resolve(outPath);
  if (existsSync(resolvedOut) && realpathSync(resolvedOut) === loaded.absPath) {
    throw new CliRefusalError({
      code: 'OVERWRITE_FORBIDDEN',
      message: 'mesh-repair refuses to overwrite the source mesh file in place; pass a distinct --out path.',
      details: { inputPath: loaded.absPath, outPath: resolvedOut },
    });
  }
  if (resolvedOut === loaded.absPath) {
    throw new CliRefusalError({
      code: 'OVERWRITE_FORBIDDEN',
      message: 'mesh-repair refuses to overwrite the source mesh file in place; pass a distinct --out path.',
      details: { inputPath: loaded.absPath, outPath: resolvedOut },
    });
  }
  const outFormat = detectMeshFileFormat(resolvedOut);
  const beforeDiag = diagnoseMesh(loaded.positions, loaded.indices);
  const before = buildCheckReportFromDiagnosis(loaded.absPath, loaded.format, unit, strict, loaded.sizeMM, beforeDiag);

  const mergedSteps: MeshRepairSteps = {
    ...DEFAULT_REPAIR,
    ...(options.steps ?? {}),
  };
  const repaired = repairMesh(loaded.positions, loaded.indices, mergedSteps);
  const outBytes = outFormat === 'obj'
    ? encodeAsciiObj(repaired.positions, repaired.indices)
    : encodeBinaryStl(repaired.positions, repaired.indices, 'BaroCSS CAD repaired mesh');
  const saved = writeAtomicBytes(resolvedOut, outBytes);
  const sha256 = createHash('sha256').update(outBytes).digest('hex');

  // Re-diagnose the written output file to guarantee honest post-repair disk verification
  const after = checkMeshFile(saved.path, { unit: 'mm', strict });
  return {
    schema: 'barocss-cad-mesh-repair',
    version: 1,
    inputPath: loaded.absPath,
    out: saved.path,
    format: outFormat,
    unit,
    strict,
    bytes: outBytes.byteLength,
    sha256,
    steps: mergedSteps,
    before,
    repairReport: repaired.report,
    after,
    repairableDefectsRemaining: after.repairableDefectCount,
    unrepairableDefectsRemaining: after.unrepairableDefectCount,
    unrepairableDefects: after.unrepairableDefects,
    needsHumanReview: after.needsHumanReview || after.repairableDefectCount > 0 || !after.diagnosis.closed,
    passed: after.passed,
  };
}
