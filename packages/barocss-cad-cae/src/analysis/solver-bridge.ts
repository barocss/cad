// Pure-TS External Solver Bridge SPI (#3371 P1 #4):
// Deterministic in-memory case-file exporters for CalculiX (.inp), OpenFOAM (dictionary tree + STL),
// and Elmer (.sif + ElmerGrid mesh), plus deterministic result parsers for Legacy ASCII VTK (.vtk)
// and CalculiX (.dat / .frd) outputting normalized ExternalSolverResult ready for renderEngineeringReportPdf.
// Zero node:* imports, zero Docker/shell dependencies — runs identically in browser, Web Worker, and Node.
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import {
  FEA_MATERIALS,
  type FeaFixedConstraint,
  type FeaMaterialId,
  type FeaMaterialSpec,
  type FeaMesh3D,
  type FeaNodalLoad,
} from './structural-fea.js';

export type ExternalSolverKind = 'calculix' | 'openfoam' | 'elmer';

export interface ExternalSolverMeshStats {
  readonly nodeCount: number;
  readonly elementCount: number;
  readonly elementKind: string;
  readonly triangleCount?: number;
  /** Axis-aligned bounding box in millimetres: [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly boundingBoxMm: readonly [number, number, number, number, number, number];
}

export interface ExternalSolverCaseBundle {
  readonly solver: ExternalSolverKind;
  readonly entryFile: string;
  readonly files: Readonly<Record<string, string>>;
  readonly meshStats: ExternalSolverMeshStats;
  readonly unitSystem: string;
  readonly warnings: readonly string[];
}

export interface CalculixSurfacePressureLoad {
  /** 0-based element indices receiving the face pressure. */
  readonly elementIndices: readonly number[];
  /** Local Abaqus/CalculiX face identifier (e.g. 'P1'..'P6' for C3D8, 'P1'..'P4' for C3D4). */
  readonly faceLabel: string;
  /** Pressure magnitude in MPa (N/mm^2). */
  readonly pressureMPa: number;
}

export interface CalculixDeckInput {
  readonly jobName?: string;
  readonly mesh: FeaMesh3D;
  readonly material: FeaMaterialId | FeaMaterialSpec;
  readonly fixedConstraints: readonly FeaFixedConstraint[];
  readonly nodalLoads?: readonly FeaNodalLoad[];
  readonly pressureLoads?: readonly CalculixSurfacePressureLoad[];
  /** Optional gravity acceleration vector in mm/s^2 (e.g. [0, 0, -9806.65]). */
  readonly gravityMmPerS2?: readonly [number, number, number];
  readonly analysisType?: 'static' | 'frequency';
  /** Number of eigenmodes when `analysisType === 'frequency'` (default: 6). */
  readonly eigenmodes?: number;
}

export interface SurfaceTriangleMeshInput {
  /** Flat XYZ vertex coordinates in millimetres. */
  readonly positions: ArrayLike<number>;
  /** Flat triangle indices (length = 3 * triangleCount). */
  readonly indices: ArrayLike<number>;
}

export interface OpenFoamCaseInput {
  readonly partName?: string;
  /** Solid B-rep (tessellated deterministically) or explicit surface triangle mesh in mm. */
  readonly geometry: Brep | SurfaceTriangleMeshInput;
  /** Uniform inlet velocity vector in m/s (default: [5, 0, 0]). */
  readonly inletVelocityMPerS?: readonly [number, number, number];
  /** Kinematic viscosity nu in m^2/s (default: 1.5e-5 for air at 20 C). */
  readonly kinematicViscosityM2PerS?: number;
  /** Solver application (default: 'simpleFoam'). */
  readonly application?: 'simpleFoam' | 'icoFoam' | 'pimpleFoam';
  /** Domain padding multipliers around part extent: [xMinus, xPlus, yMinus, yPlus, zMinus, zPlus]. */
  readonly domainPaddingFactor?: readonly [number, number, number, number, number, number];
  /** Background blockMesh cell counts [nx, ny, nz] (default: [32, 20, 20]). */
  readonly cellResolution?: readonly [number, number, number];
  readonly endTime?: number;
  readonly deltaT?: number;
  readonly writeInterval?: number;
  /** Coordinate scale factor from input units to metres (default: 0.001 for mm -> m). */
  readonly scaleToMeters?: number;
}

export interface ElmerBoundaryCondition {
  readonly id: number;
  readonly name: string;
  readonly targetBoundaries: readonly number[];
  readonly displacementX?: number;
  readonly displacementY?: number;
  readonly displacementZ?: number;
  /** Surface traction / pressure in Pa (N/m^2). */
  readonly normalForcePa?: number;
  readonly forceX?: number;
  readonly forceY?: number;
  readonly forceZ?: number;
  readonly temperatureC?: number;
  readonly heatFluxWPerM2?: number;
}

export interface ElmerSifInput {
  readonly jobName?: string;
  readonly mesh?: FeaMesh3D;
  readonly meshDirectory?: string;
  readonly material: FeaMaterialId | FeaMaterialSpec;
  readonly thermalConductivityWPerMK?: number;
  readonly specificHeatJPerKgK?: number;
  readonly physics?: 'linear-elastic' | 'heat-equation' | 'thermo-mechanical';
  readonly boundaryConditions: readonly ElmerBoundaryCondition[];
  readonly scaleToMeters?: number;
  readonly steadyStateMaxIterations?: number;
}

export interface ExternalSolverFieldSummary {
  readonly name: string;
  readonly location: 'point' | 'cell' | 'global';
  readonly kind: 'scalar' | 'vector' | 'tensor';
  readonly count: number;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly peakIndex: number;
  /** Scalar values or vector/von-Mises magnitudes for downstream post-processing. */
  readonly magnitudes: readonly number[];
}

export interface ExternalSolverEigenmode {
  readonly mode: number;
  readonly frequencyHz: number;
  readonly eigenvalue?: number;
}

export interface ExternalSolverResult {
  readonly format: 'vtk-ascii' | 'calculix-dat' | 'calculix-frd';
  readonly title: string;
  readonly nodeCount: number;
  readonly cellCount: number;
  readonly converged: boolean;
  readonly maxDisplacementMM?: number;
  readonly maxDisplacementNodeId?: number;
  readonly maxVonMisesMPa?: number;
  readonly maxVonMisesLocationId?: number;
  readonly yieldStrengthMPa?: number;
  readonly minSafetyFactor?: number;
  readonly minTemperatureC?: number;
  readonly maxTemperatureC?: number;
  readonly meanTemperatureC?: number;
  readonly maxVelocityMPerS?: number;
  readonly eigenmodes: readonly ExternalSolverEigenmode[];
  readonly fields: readonly ExternalSolverFieldSummary[];
  readonly warnings: readonly string[];
}

export interface ExternalSolverReportBridgeOptions {
  readonly yieldStrengthMPa?: number;
  readonly targetSafetyFactor?: number;
  readonly maxDisplacementLimitMM?: number;
  readonly maxTemperatureLimitC?: number;
}

export interface ExternalSolverReportStressBin {
  readonly label: string;
  readonly fraction: number;
  readonly colorHex: string;
}

export interface ExternalSolverReportStressSummary {
  readonly maxVonMisesMPa: number;
  readonly yieldStrengthMPa?: number;
  readonly minSafetyFactor: number;
  readonly maxDisplacementMM: number;
  readonly converged: boolean;
  readonly bins?: readonly ExternalSolverReportStressBin[];
}

export interface ExternalSolverReportThermalSummary {
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly meanTempC: number;
  readonly converged: boolean;
  readonly mode: 'steady';
}

export interface ExternalSolverReportKpiRow {
  readonly category: string;
  readonly metric: string;
  readonly measured: string;
  readonly limit: string;
  readonly status: 'PASS' | 'WARN' | 'FAIL' | 'INFO';
}

export interface ExternalSolverEngineeringReportFragment {
  readonly fea?: ExternalSolverReportStressSummary;
  readonly thermal?: ExternalSolverReportThermalSummary;
  readonly kpis: readonly ExternalSolverReportKpiRow[];
}

const DEFAULT_OPENFOAM_PADDING = Object.freeze([2, 4, 2, 2, 2, 2] as const);
const DEFAULT_OPENFOAM_VELOCITY = Object.freeze([5, 0, 0] as const);
const DEFAULT_OPENFOAM_CELLS = Object.freeze([32, 20, 20] as const);
const STRESS_BIN_COLORS = Object.freeze(['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#dc2626'] as const);
const STRESS_BIN_LABELS = Object.freeze(['0-20%', '20-40%', '40-60%', '60-80%', '80-100%'] as const);
const EMPTY_EIGENMODES: readonly ExternalSolverEigenmode[] = Object.freeze([]);

function sanitizeIdentifier(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? fallback).trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

function fmtNum(v: number, digits = 6): string {
  if (!Number.isFinite(v)) return '0';
  const clean = Math.abs(v) < 1e-15 ? 0 : v;
  const fixed = Number(clean.toFixed(digits));
  return Object.is(fixed, -0) ? '0' : String(fixed);
}

function fmtSci(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-30) return '0.000000e+00';
  return v.toExponential(6);
}

function resolveMaterial(mat: FeaMaterialId | FeaMaterialSpec): FeaMaterialSpec {
  if (typeof mat === 'string') {
    const found = FEA_MATERIALS[mat];
    if (!found) throw new Error(`solver-bridge: unknown FEA material id "${mat}"`);
    return found;
  }
  if (!Number.isFinite(mat.youngsModulusMPa) || mat.youngsModulusMPa <= 0) {
    throw new Error(`solver-bridge: material youngsModulusMPa must be finite and > 0`);
  }
  if (!Number.isFinite(mat.poissonsRatio) || mat.poissonsRatio <= -1 || mat.poissonsRatio >= 0.5) {
    throw new Error(`solver-bridge: material poissonsRatio must be in (-1, 0.5)`);
  }
  return mat;
}

function computePointsBbox(coords: ArrayLike<number>): readonly [number, number, number, number, number, number] {
  if (coords.length < 3) return [0, 0, 0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < coords.length; i += 3) {
    const x = coords[i];
    const y = coords[i + 1];
    const z = coords[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function vonMises6(sxx: number, syy: number, szz: number, sxy: number, syz: number, szx: number): number {
  const d1 = sxx - syy;
  const d2 = syy - szz;
  const d3 = szz - sxx;
  const val = 0.5 * (d1 * d1 + d2 * d2 + d3 * d3) + 3 * (sxy * sxy + syz * syz + szx * szx);
  return Math.sqrt(Math.max(0, val));
}

function summarizeMagnitudes(
  name: string,
  location: 'point' | 'cell' | 'global',
  kind: 'scalar' | 'vector' | 'tensor',
  values: readonly number[],
  indexIds?: readonly number[],
): ExternalSolverFieldSummary {
  if (values.length === 0) {
    return { name, location, kind, count: 0, min: 0, max: 0, mean: 0, peakIndex: -1, magnitudes: [] };
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let peakIdx = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) {
      max = v;
      peakIdx = indexIds ? indexIds[i] : i;
    }
    sum += v;
  }
  return {
    name,
    location,
    kind,
    count: values.length,
    min,
    max,
    mean: sum / values.length,
    peakIndex: peakIdx,
    magnitudes: values,
  };
}

function isBrepInput(g: Brep | SurfaceTriangleMeshInput): g is Brep {
  return 'faces' in g && 'vertices' in g && Array.isArray((g as Brep).faces);
}

// ============================================================================
// 1. CalculiX (.inp) Pure-TS Exporter
// ============================================================================

/**
 * Exports a deterministic CalculiX / Abaqus-compatible `.inp` deck in memory
 * using the standard mechanical mm-tonne-s-N-MPa unit system.
 */
export function exportCalculixDeck(input: CalculixDeckInput): ExternalSolverCaseBundle {
  const { mesh } = input;
  const job = sanitizeIdentifier(input.jobName, 'barocss_fea');
  const mat = resolveMaterial(input.material);
  const analysisType = input.analysisType ?? 'static';
  const warnings: string[] = [];

  if (mesh.nodeCount <= 0 || mesh.elementCount <= 0) {
    throw new Error('exportCalculixDeck: mesh must contain at least 1 node and 1 element');
  }
  const nodesPerElem = mesh.elementKind === 'hex8' ? 8 : 4;
  const ccxElemType = mesh.elementKind === 'hex8' ? 'C3D8' : 'C3D4';
  if (mesh.elements.length < mesh.elementCount * nodesPerElem) {
    throw new Error(`exportCalculixDeck: elements array too short for ${mesh.elementCount} ${mesh.elementKind} elements`);
  }

  const lines: string[] = [];
  lines.push('*HEADING');
  lines.push(`BaroCSS CAD-CAE CalculiX Deck — ${job} (Units: mm, N, MPa, tonne, s)`);
  lines.push('** Generated deterministically by @barocss/cad-cae/solver-bridge');

  // Nodes (1-based)
  lines.push('*NODE, NSET=NALL');
  for (let i = 0; i < mesh.nodeCount; i++) {
    const x = mesh.nodes[i * 3];
    const y = mesh.nodes[i * 3 + 1];
    const z = mesh.nodes[i * 3 + 2];
    lines.push(`${i + 1}, ${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}`);
  }

  // Elements (1-based connectivity)
  lines.push(`*ELEMENT, TYPE=${ccxElemType}, ELSET=EALL`);
  for (let e = 0; e < mesh.elementCount; e++) {
    const base = e * nodesPerElem;
    const conn: number[] = [];
    for (let k = 0; k < nodesPerElem; k++) {
      conn.push(mesh.elements[base + k] + 1);
    }
    lines.push(`${e + 1}, ${conn.join(', ')}`);
  }

  // Material (density converted from kg/m^3 -> tonne/mm^3 = kg/m^3 * 1e-12)
  const matName = sanitizeIdentifier(mat.id, 'MAT1').toUpperCase();
  const densityTonnePerMm3 = mat.densityKgPerM3 * 1e-12;
  lines.push(`*MATERIAL, NAME=${matName}`);
  lines.push('*ELASTIC');
  lines.push(`${fmtNum(mat.youngsModulusMPa, 4)}, ${fmtNum(mat.poissonsRatio, 6)}`);
  lines.push('*DENSITY');
  lines.push(`${fmtSci(densityTonnePerMm3)}`);
  lines.push(`*SOLID SECTION, ELSET=EALL, MATERIAL=${matName}`);

  // Boundary conditions
  const sortedFixes = [...input.fixedConstraints].sort((a, b) => a.nodeIndex - b.nodeIndex);
  if (sortedFixes.length === 0 && analysisType === 'static') {
    warnings.push('No fixed boundary constraints specified for static analysis; rigid body modes may occur.');
  }
  if (sortedFixes.length > 0) {
    lines.push('*BOUNDARY');
    for (const c of sortedFixes) {
      if (c.nodeIndex < 0 || c.nodeIndex >= mesh.nodeCount) {
        throw new Error(`exportCalculixDeck: fixed constraint nodeIndex ${c.nodeIndex} out of bounds [0, ${mesh.nodeCount - 1}]`);
      }
      const nodeId = c.nodeIndex + 1;
      const fx = c.fixX !== false;
      const fy = c.fixY !== false;
      const fz = c.fixZ !== false;
      if (fx && fy && fz) {
        lines.push(`${nodeId}, 1, 3, 0.0`);
      } else {
        if (fx) lines.push(`${nodeId}, 1, 1, 0.0`);
        if (fy) lines.push(`${nodeId}, 2, 2, 0.0`);
        if (fz) lines.push(`${nodeId}, 3, 3, 0.0`);
      }
    }
  }

  // Step definition
  lines.push('*STEP');
  if (analysisType === 'frequency') {
    const modes = Math.max(1, Math.floor(input.eigenmodes ?? 6));
    lines.push('*FREQUENCY');
    lines.push(`${modes}`);
  } else {
    lines.push('*STATIC');
  }

  // Nodal loads (*CLOAD)
  const loads = [...(input.nodalLoads ?? [])].sort((a, b) => a.nodeIndex - b.nodeIndex);
  if (analysisType === 'static' && loads.length > 0) {
    lines.push('*CLOAD');
    for (const l of loads) {
      if (l.nodeIndex < 0 || l.nodeIndex >= mesh.nodeCount) {
        throw new Error(`exportCalculixDeck: nodal load nodeIndex ${l.nodeIndex} out of bounds [0, ${mesh.nodeCount - 1}]`);
      }
      const nodeId = l.nodeIndex + 1;
      if (Math.abs(l.forceN[0]) > 1e-15) lines.push(`${nodeId}, 1, ${fmtNum(l.forceN[0])}`);
      if (Math.abs(l.forceN[1]) > 1e-15) lines.push(`${nodeId}, 2, ${fmtNum(l.forceN[1])}`);
      if (Math.abs(l.forceN[2]) > 1e-15) lines.push(`${nodeId}, 3, ${fmtNum(l.forceN[2])}`);
    }
  }

  // Distributed loads (*DLOAD): pressure & gravity
  const pressureLoads = input.pressureLoads ?? [];
  const grav = input.gravityMmPerS2;
  if (analysisType === 'static' && (pressureLoads.length > 0 || grav !== undefined)) {
    lines.push('*DLOAD');
    if (grav) {
      const mag = Math.hypot(grav[0], grav[1], grav[2]);
      if (mag > 1e-15) {
        lines.push(`EALL, GRAV, ${fmtNum(mag)}, ${fmtNum(grav[0] / mag)}, ${fmtNum(grav[1] / mag)}, ${fmtNum(grav[2] / mag)}`);
      }
    }
    for (const p of pressureLoads) {
      const sortedElems = [...p.elementIndices].sort((a, b) => a - b);
      for (const eIdx of sortedElems) {
        if (eIdx < 0 || eIdx >= mesh.elementCount) {
          throw new Error(`exportCalculixDeck: pressure load element index ${eIdx} out of bounds`);
        }
        lines.push(`${eIdx + 1}, ${p.faceLabel}, ${fmtNum(p.pressureMPa)}`);
      }
    }
  }

  // Result output requests (both .frd and .dat)
  lines.push('*NODE FILE');
  lines.push('U');
  lines.push('*EL FILE');
  lines.push('S');
  lines.push('*NODE PRINT, NSET=NALL');
  lines.push('U');
  lines.push('*EL PRINT, ELSET=EALL');
  lines.push('S');
  lines.push('*END STEP');

  const entryFile = `${job}.inp`;
  const bbox = computePointsBbox(mesh.nodes);
  const metaJson = JSON.stringify(
    {
      solver: 'calculix',
      jobName: job,
      entryFile,
      analysisType,
      unitSystem: 'mm-tonne-s-N-MPa',
      material: {
        id: mat.id,
        name: mat.name,
        youngsModulusMPa: mat.youngsModulusMPa,
        poissonsRatio: mat.poissonsRatio,
        yieldStrengthMPa: mat.yieldStrengthMPa,
        densityKgPerM3: mat.densityKgPerM3,
      },
      meshStats: {
        nodeCount: mesh.nodeCount,
        elementCount: mesh.elementCount,
        elementKind: ccxElemType,
        boundingBoxMm: bbox,
      },
    },
    null,
    2,
  ) + '\n';

  return {
    solver: 'calculix',
    entryFile,
    files: {
      [entryFile]: lines.join('\n') + '\n',
      [`${job}.meta.json`]: metaJson,
    },
    meshStats: {
      nodeCount: mesh.nodeCount,
      elementCount: mesh.elementCount,
      elementKind: ccxElemType,
      boundingBoxMm: bbox,
    },
    unitSystem: 'mm-tonne-s-N-MPa',
    warnings,
  };
}

// ============================================================================
// 2. OpenFOAM Case Dictionary Tree + ASCII STL Pure-TS Exporter
// ============================================================================

function foamHeader(cls: string, location: string, objectName: string): string {
  return [
    '/*--------------------------------*- C++ -*----------------------------------*\\',
    '| =========                 |                                                 |',
    '| \\\\      /  F ield         | OpenFOAM: The Open Source CFD Toolbox           |',
    '|  \\\\    /   O peration     | Generated by @barocss/cad-cae/solver-bridge     |',
    '|   \\\\  /    A nd           | Deterministic Pure-TS Case Exporter             |',
    '|    \\\\/     M anipulation  |                                                 |',
    '\\*---------------------------------------------------------------------------*/',
    'FoamFile',
    '{',
    '    version     2.0;',
    '    format      ascii;',
    `    class       ${cls};`,
    `    location    "${location}";`,
    `    object      ${objectName};`,
    '}',
    '// * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * //',
    '',
  ].join('\n');
}

function buildAsciiStl(
  solidName: string,
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  scale: number,
): { readonly stl: string; readonly triangleCount: number } {
  const triCount = Math.floor(indices.length / 3);
  const lines: string[] = [`solid ${solidName}`];
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0] * scale;
    const ay = positions[i0 + 1] * scale;
    const az = positions[i0 + 2] * scale;
    const bx = positions[i1] * scale;
    const by = positions[i1 + 1] * scale;
    const bz = positions[i1 + 2] * scale;
    const cx = positions[i2] * scale;
    const cy = positions[i2 + 1] * scale;
    const cz = positions[i2 + 2] * scale;

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-18) {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }

    lines.push(`  facet normal ${fmtSci(nx)} ${fmtSci(ny)} ${fmtSci(nz)}`);
    lines.push('    outer loop');
    lines.push(`      vertex ${fmtSci(ax)} ${fmtSci(ay)} ${fmtSci(az)}`);
    lines.push(`      vertex ${fmtSci(bx)} ${fmtSci(by)} ${fmtSci(bz)}`);
    lines.push(`      vertex ${fmtSci(cx)} ${fmtSci(cy)} ${fmtSci(cz)}`);
    lines.push('    endloop');
    lines.push('  endfacet');
  }
  lines.push(`endsolid ${solidName}`);
  return { stl: lines.join('\n') + '\n', triangleCount: triCount };
}

/**
 * Exports a deterministic in-memory OpenFOAM case directory map (`constant/triSurface/<part>.stl`,
 * `constant/transportProperties`, `system/{controlDict,fvSchemes,fvSolution,blockMeshDict}`, `0/{U,p}`).
 */
export function exportOpenFoamCase(input: OpenFoamCaseInput): ExternalSolverCaseBundle {
  const partName = sanitizeIdentifier(input.partName, 'part');
  const scale = input.scaleToMeters ?? 0.001;
  const velocity = input.inletVelocityMPerS ?? DEFAULT_OPENFOAM_VELOCITY;
  const nu = input.kinematicViscosityM2PerS ?? 1.5e-5;
  const app = input.application ?? 'simpleFoam';
  const padding = input.domainPaddingFactor ?? DEFAULT_OPENFOAM_PADDING;
  const cells = input.cellResolution ?? DEFAULT_OPENFOAM_CELLS;
  const endTime = input.endTime ?? (app === 'simpleFoam' ? 500 : 1.0);
  const deltaT = input.deltaT ?? (app === 'simpleFoam' ? 1 : 0.005);
  const writeInterval = input.writeInterval ?? (app === 'simpleFoam' ? 100 : 50);
  const warnings: string[] = [];

  if (!Number.isFinite(nu) || nu <= 0) {
    throw new Error(`exportOpenFoamCase: kinematicViscosityM2PerS must be finite and > 0 (got ${nu})`);
  }

  let positions: ArrayLike<number>;
  let indices: ArrayLike<number>;
  if (isBrepInput(input.geometry)) {
    const mesh = tessellateBrep(input.geometry);
    positions = mesh.positions;
    indices = mesh.indices;
  } else {
    positions = input.geometry.positions;
    indices = input.geometry.indices;
  }

  const nodeCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);
  if (nodeCount < 3 || triCount < 1) {
    throw new Error('exportOpenFoamCase: geometry produced no surface triangles');
  }

  const bboxMm = computePointsBbox(positions);
  const dxMm = Math.max(1e-3, bboxMm[3] - bboxMm[0]);
  const dyMm = Math.max(1e-3, bboxMm[4] - bboxMm[1]);
  const dzMm = Math.max(1e-3, bboxMm[5] - bboxMm[2]);
  const charLenM = Math.max(dxMm, dyMm, dzMm) * scale;
  const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
  const reynolds = (speed * charLenM) / nu;
  if (reynolds > 2300) {
    warnings.push(`Estimated Reynolds number Re=${Math.round(reynolds)} > 2300; enable a turbulence model (e.g. kOmegaSST) for production runs.`);
  }

  // Domain bounds in metres
  const x0 = (bboxMm[0] - padding[0] * dxMm) * scale;
  const x1 = (bboxMm[3] + padding[1] * dxMm) * scale;
  const y0 = (bboxMm[1] - padding[2] * dyMm) * scale;
  const y1 = (bboxMm[4] + padding[3] * dyMm) * scale;
  const z0 = (bboxMm[2] - padding[4] * dzMm) * scale;
  const z1 = (bboxMm[5] + padding[5] * dzMm) * scale;

  const { stl } = buildAsciiStl(partName, positions, indices, scale);

  const controlDict = [
    foamHeader('dictionary', 'system', 'controlDict'),
    `application     ${app};`,
    'startFrom       startTime;',
    'startTime       0;',
    'stopAt          endTime;',
    `endTime         ${fmtNum(endTime)};`,
    `deltaT          ${fmtNum(deltaT)};`,
    'writeControl    timeStep;',
    `writeInterval   ${Math.max(1, Math.round(writeInterval))};`,
    'purgeWrite      0;',
    'writeFormat     ascii;',
    'writePrecision  6;',
    'writeCompression off;',
    'timeFormat      general;',
    'timePrecision   6;',
    'runTimeModifiable true;',
    '',
  ].join('\n');

  const ddtScheme = app === 'simpleFoam' ? 'steadyState' : 'Euler';
  const fvSchemes = [
    foamHeader('dictionary', 'system', 'fvSchemes'),
    'ddtSchemes',
    '{',
    `    default         ${ddtScheme};`,
    '}',
    'gradSchemes',
    '{',
    '    default         Gauss linear;',
    '}',
    'divSchemes',
    '{',
    '    default         none;',
    '    div(phi,U)      bounded Gauss linearUpwind grad(U);',
    '    div((nuEff*dev2(T(grad(U))))) Gauss linear;',
    '}',
    'laplacianSchemes',
    '{',
    '    default         Gauss linear corrected;',
    '}',
    'interpolationSchemes',
    '{',
    '    default         linear;',
    '}',
    'snGradSchemes',
    '{',
    '    default         corrected;',
    '}',
    '',
  ].join('\n');

  const fvSolution = [
    foamHeader('dictionary', 'system', 'fvSolution'),
    'solvers',
    '{',
    '    p',
    '    {',
    '        solver          GAMG;',
    '        tolerance       1e-06;',
    '        relTol          0.01;',
    '        smoother        GaussSeidel;',
    '    }',
    '    U',
    '    {',
    '        solver          smoothSolver;',
    '        smoother        symGaussSeidel;',
    '        tolerance       1e-06;',
    '        relTol          0.1;',
    '    }',
    '}',
    'SIMPLE',
    '{',
    '    nNonOrthogonalCorrectors 0;',
    '    consistent      yes;',
    '    residualControl',
    '    {',
    '        p               1e-4;',
    '        U               1e-4;',
    '    }',
    '}',
    'relaxationFactors',
    '{',
    '    fields',
    '    {',
    '        p               0.3;',
    '    }',
    '    equations',
    '    {',
    '        U               0.7;',
    '    }',
    '}',
    '',
  ].join('\n');

  const nx = Math.max(4, Math.round(cells[0]));
  const ny = Math.max(4, Math.round(cells[1]));
  const nz = Math.max(4, Math.round(cells[2]));

  const blockMeshDict = [
    foamHeader('dictionary', 'system', 'blockMeshDict'),
    'scale   1.0;',
    '',
    'vertices',
    '(',
    `    (${fmtNum(x0)} ${fmtNum(y0)} ${fmtNum(z0)})`,
    `    (${fmtNum(x1)} ${fmtNum(y0)} ${fmtNum(z0)})`,
    `    (${fmtNum(x1)} ${fmtNum(y1)} ${fmtNum(z0)})`,
    `    (${fmtNum(x0)} ${fmtNum(y1)} ${fmtNum(z0)})`,
    `    (${fmtNum(x0)} ${fmtNum(y0)} ${fmtNum(z1)})`,
    `    (${fmtNum(x1)} ${fmtNum(y0)} ${fmtNum(z1)})`,
    `    (${fmtNum(x1)} ${fmtNum(y1)} ${fmtNum(z1)})`,
    `    (${fmtNum(x0)} ${fmtNum(y1)} ${fmtNum(z1)})`,
    ');',
    '',
    'blocks',
    '(',
    `    hex (0 1 2 3 4 5 6 7) (${nx} ${ny} ${nz}) simpleGrading (1 1 1)`,
    ');',
    '',
    'edges',
    '(',
    ');',
    '',
    'boundary',
    '(',
    '    inlet',
    '    {',
    '        type patch;',
    '        faces ((0 4 7 3));',
    '    }',
    '    outlet',
    '    {',
    '        type patch;',
    '        faces ((1 2 6 5));',
    '    }',
    '    walls',
    '    {',
    '        type slip;',
    '        faces',
    '        (',
    '            (0 1 5 4)',
    '            (3 7 6 2)',
    '            (0 3 2 1)',
    '            (4 5 6 7)',
    '        );',
    '    }',
    ');',
    '',
  ].join('\n');

  const transportProperties = [
    foamHeader('dictionary', 'constant', 'transportProperties'),
    'transportModel  Newtonian;',
    `nu              [0 2 -1 0 0 0 0] ${fmtSci(nu)};`,
    '',
  ].join('\n');

  const uVec = `(${fmtNum(velocity[0])} ${fmtNum(velocity[1])} ${fmtNum(velocity[2])})`;
  const fieldU = [
    foamHeader('volVectorField', '0', 'U'),
    'dimensions      [0 1 -1 0 0 0 0];',
    `internalField   uniform ${uVec};`,
    '',
    'boundaryField',
    '{',
    '    inlet',
    '    {',
    '        type            fixedValue;',
    `        value           uniform ${uVec};`,
    '    }',
    '    outlet',
    '    {',
    '        type            zeroGradient;',
    '    }',
    '    walls',
    '    {',
    '        type            slip;',
    '    }',
    `    ${partName}`,
    '    {',
    '        type            noSlip;',
    '    }',
    '}',
    '',
  ].join('\n');

  const fieldP = [
    foamHeader('volScalarField', '0', 'p'),
    'dimensions      [0 2 -2 0 0 0 0];',
    'internalField   uniform 0;',
    '',
    'boundaryField',
    '{',
    '    inlet',
    '    {',
    '        type            zeroGradient;',
    '    }',
    '    outlet',
    '    {',
    '        type            fixedValue;',
    '        value           uniform 0;',
    '    }',
    '    walls',
    '    {',
    '        type            zeroGradient;',
    '    }',
    `    ${partName}`,
    '    {',
    '        type            zeroGradient;',
    '    }',
    '}',
    '',
  ].join('\n');

  const stlPath = `constant/triSurface/${partName}.stl`;
  return {
    solver: 'openfoam',
    entryFile: 'system/controlDict',
    files: {
      [stlPath]: stl,
      'constant/transportProperties': transportProperties,
      'system/controlDict': controlDict,
      'system/fvSchemes': fvSchemes,
      'system/fvSolution': fvSolution,
      'system/blockMeshDict': blockMeshDict,
      '0/U': fieldU,
      '0/p': fieldP,
    },
    meshStats: {
      nodeCount,
      elementCount: nx * ny * nz,
      elementKind: 'triSurface+hexBlockMesh',
      triangleCount: triCount,
      boundingBoxMm: bboxMm,
    },
    unitSystem: 'SI (m-kg-s)',
    warnings,
  };
}

// ============================================================================
// 3. Elmer (.sif + ElmerGrid ASCII mesh) Pure-TS Exporter
// ============================================================================

/**
 * Exports a deterministic Elmer `.sif` (Solver Input File) in SI units (m, Pa, kg/m^3, K/C),
 * plus optional ElmerGrid native ASCII mesh files (`mesh.header`, `mesh.nodes`, `mesh.elements`).
 */
export function exportElmerSif(input: ElmerSifInput): ExternalSolverCaseBundle {
  const job = sanitizeIdentifier(input.jobName, 'barocss_elmer');
  const mat = resolveMaterial(input.material);
  const physics = input.physics ?? 'linear-elastic';
  const scale = input.scaleToMeters ?? 0.001;
  const maxIter = Math.max(1, Math.floor(input.steadyStateMaxIterations ?? 10));
  const meshDir = input.meshDirectory ?? 'mesh';
  const warnings: string[] = [];

  if (input.boundaryConditions.length === 0) {
    warnings.push('No Boundary Condition blocks provided in Elmer .sif.');
  }

  const elasticPa = mat.youngsModulusMPa * 1e6;
  const kCond = input.thermalConductivityWPerMK ?? (mat.id.includes('aluminum') ? 167 : mat.id.includes('steel') ? 50 : 16);
  const cp = input.specificHeatJPerKgK ?? (mat.id.includes('aluminum') ? 896 : 500);

  const activeSolvers: number[] = [];
  const solverBlocks: string[] = [];
  let solverId = 1;

  if (physics === 'linear-elastic' || physics === 'thermo-mechanical') {
    activeSolvers.push(solverId);
    solverBlocks.push([
      `Solver ${solverId}`,
      '  Equation = Linear elasticity',
      '  Procedure = "StressSolve" "StressSolver"',
      '  Variable = -dofs 3 Displacement',
      '  Calculate Stresses = Logical True',
      '  Calculate Strains = Logical True',
      '  Linear System Solver = Iterative',
      '  Linear System Iterative Method = BiCGStab',
      '  Linear System Max Iterations = 1000',
      '  Linear System Convergence Tolerance = 1.0e-8',
      '  Linear System Preconditioning = ILU0',
      '  Steady State Convergence Tolerance = 1.0e-6',
      'End',
    ].join('\n'));
    solverId++;
  }

  if (physics === 'heat-equation' || physics === 'thermo-mechanical') {
    activeSolvers.push(solverId);
    solverBlocks.push([
      `Solver ${solverId}`,
      '  Equation = Heat Equation',
      '  Procedure = "HeatSolve" "HeatSolver"',
      '  Variable = Temperature',
      '  Linear System Solver = Iterative',
      '  Linear System Iterative Method = BiCGStab',
      '  Linear System Max Iterations = 1000',
      '  Linear System Convergence Tolerance = 1.0e-8',
      '  Linear System Preconditioning = ILU0',
      '  Steady State Convergence Tolerance = 1.0e-6',
      'End',
    ].join('\n'));
    solverId++;
  }

  // Deterministic VTU/VTK post-processing output solver
  solverBlocks.push([
    `Solver ${solverId}`,
    '  Exec Solver = After Simulation',
    '  Equation = Result Output',
    '  Procedure = "ResultOutputSolve" "ResultOutputSolver"',
    `  Output File Name = "${job}"`,
    '  Output Format = VTU',
    'End',
  ].join('\n'));

  const bcBlocks = [...input.boundaryConditions]
    .sort((a, b) => a.id - b.id)
    .map(bc => {
      const bLines: string[] = [
        `Boundary Condition ${bc.id}`,
        `  Name = "${bc.name}"`,
        `  Target Boundaries(${bc.targetBoundaries.length}) = ${bc.targetBoundaries.join(' ')}`,
      ];
      if (bc.displacementX !== undefined) bLines.push(`  Displacement 1 = ${fmtNum(bc.displacementX)}`);
      if (bc.displacementY !== undefined) bLines.push(`  Displacement 2 = ${fmtNum(bc.displacementY)}`);
      if (bc.displacementZ !== undefined) bLines.push(`  Displacement 3 = ${fmtNum(bc.displacementZ)}`);
      if (bc.normalForcePa !== undefined) bLines.push(`  Normal Force = ${fmtSci(bc.normalForcePa)}`);
      if (bc.forceX !== undefined) bLines.push(`  Force 1 = ${fmtSci(bc.forceX)}`);
      if (bc.forceY !== undefined) bLines.push(`  Force 2 = ${fmtSci(bc.forceY)}`);
      if (bc.forceZ !== undefined) bLines.push(`  Force 3 = ${fmtSci(bc.forceZ)}`);
      if (bc.temperatureC !== undefined) bLines.push(`  Temperature = ${fmtNum(bc.temperatureC)}`);
      if (bc.heatFluxWPerM2 !== undefined) bLines.push(`  Heat Flux = ${fmtNum(bc.heatFluxWPerM2)}`);
      bLines.push('End');
      return bLines.join('\n');
    });

  const sif = [
    'Header',
    '  CHECK KEYWORDS Warn',
    `  Mesh DB "." "${meshDir}"`,
    '  Include Path ""',
    '  Results Directory ""',
    'End',
    '',
    'Simulation',
    '  Max Output Level = 5',
    '  Coordinate System = Cartesian 3D',
    '  Coordinate Mapping(3) = 1 2 3',
    '  Simulation Type = Steady state',
    `  Steady State Max Iterations = ${maxIter}`,
    '  Output Intervals = 1',
    `  Post File = "${job}.vtu"`,
    'End',
    '',
    'Constants',
    '  Gravity(4) = 0 0 -1 9.80665',
    '  Stefan Boltzmann = 5.670374419e-08',
    'End',
    '',
    'Body 1',
    '  Target Bodies(1) = 1',
    '  Name = "PartBody"',
    '  Equation = 1',
    '  Material = 1',
    'End',
    '',
    'Material 1',
    `  Name = "${mat.name}"`,
    `  Youngs modulus = ${fmtSci(elasticPa)}`,
    `  Poisson ratio = ${fmtNum(mat.poissonsRatio, 6)}`,
    `  Density = ${fmtNum(mat.densityKgPerM3, 4)}`,
    `  Heat Conductivity = ${fmtNum(kCond, 4)}`,
    `  Heat Capacity = ${fmtNum(cp, 4)}`,
    'End',
    '',
    'Equation 1',
    `  Name = "${physics}"`,
    `  Active Solvers(${activeSolvers.length}) = ${activeSolvers.join(' ')}`,
    'End',
    '',
    ...solverBlocks.flatMap(b => [b, '']),
    ...bcBlocks.flatMap(b => [b, '']),
  ].join('\n');

  const entryFile = `${job}.sif`;
  const files: Record<string, string> = {
    [entryFile]: sif,
  };

  let meshStats: ExternalSolverMeshStats = {
    nodeCount: 0,
    elementCount: 0,
    elementKind: 'external',
    boundingBoxMm: [0, 0, 0, 0, 0, 0],
  };

  if (input.mesh) {
    const m = input.mesh;
    const elmerCode = m.elementKind === 'hex8' ? 808 : 504;
    const nodesPerElem = m.elementKind === 'hex8' ? 8 : 4;
    const nodeLines: string[] = [];
    for (let i = 0; i < m.nodeCount; i++) {
      nodeLines.push(
        `${i + 1} -1 ${fmtSci(m.nodes[i * 3] * scale)} ${fmtSci(m.nodes[i * 3 + 1] * scale)} ${fmtSci(m.nodes[i * 3 + 2] * scale)}`,
      );
    }
    const elemLines: string[] = [];
    for (let e = 0; e < m.elementCount; e++) {
      const base = e * nodesPerElem;
      const conn: number[] = [];
      for (let k = 0; k < nodesPerElem; k++) conn.push(m.elements[base + k] + 1);
      elemLines.push(`${e + 1} 1 ${elmerCode} ${conn.join(' ')}`);
    }
    files[`${meshDir}/mesh.header`] = `${m.nodeCount} ${m.elementCount} 0\n1\n${elmerCode} ${m.elementCount}\n`;
    files[`${meshDir}/mesh.nodes`] = nodeLines.join('\n') + '\n';
    files[`${meshDir}/mesh.elements`] = elemLines.join('\n') + '\n';
    meshStats = {
      nodeCount: m.nodeCount,
      elementCount: m.elementCount,
      elementKind: `elmer-${elmerCode}`,
      boundingBoxMm: computePointsBbox(m.nodes),
    };
  }

  return {
    solver: 'elmer',
    entryFile,
    files,
    meshStats,
    unitSystem: 'SI (m-kg-s-Pa-C)',
    warnings,
  };
}

// ============================================================================
// 4. Deterministic Result Parsers (Legacy ASCII VTK, CalculiX .dat, CalculiX .frd)
// ============================================================================

/**
 * Parses a Legacy ASCII VTK (`.vtk`) dataset (`UNSTRUCTURED_GRID` or `POLYDATA`)
 * extracting scalar, vector, and symmetric/3x3 tensor fields into a normalized `ExternalSolverResult`.
 */
export function parseLegacyVtkAscii(
  source: string,
  options: { readonly yieldStrengthMPa?: number } = {},
): ExternalSolverResult {
  const rawLines = source.replace(/\r\n?/g, '\n').split('\n');
  if (rawLines.length < 4 || !rawLines[0].trim().startsWith('# vtk DataFile')) {
    throw new Error('parseLegacyVtkAscii: missing "# vtk DataFile" header');
  }
  const title = rawLines[1].trim() || 'VTK Dataset';
  const formatLine = rawLines[2].trim().toUpperCase();
  if (formatLine !== 'ASCII') {
    throw new Error(`parseLegacyVtkAscii: only ASCII legacy VTK is supported (got "${formatLine}")`);
  }

  const warnings: string[] = [];
  let nodeCount = 0;
  let cellCount = 0;
  let activeLocation: 'point' | 'cell' | null = null;
  let expectedCount = 0;
  const fields: ExternalSolverFieldSummary[] = [];

  const tokensOf = (line: string): string[] => line.trim().split(/\s+/).filter(Boolean);

  let i = 3;
  while (i < rawLines.length) {
    const line = rawLines[i].trim();
    if (!line || line.startsWith('#')) {
      i++;
      continue;
    }
    const parts = tokensOf(line);
    const kw = parts[0].toUpperCase();

    if (kw === 'DATASET') {
      i++;
      continue;
    }

    if (kw === 'POINTS') {
      nodeCount = parseInt(parts[1] ?? '0', 10) || 0;
      i++;
      let floatsRead = 0;
      const target = nodeCount * 3;
      while (i < rawLines.length && floatsRead < target) {
        const nums = tokensOf(rawLines[i]);
        if (nums.length > 0 && Number.isNaN(Number(nums[0]))) break;
        floatsRead += nums.length;
        i++;
      }
      continue;
    }

    if (kw === 'CELLS' || kw === 'POLYGONS') {
      cellCount = parseInt(parts[1] ?? '0', 10) || 0;
      const totalInts = parseInt(parts[2] ?? '0', 10) || 0;
      i++;
      let intsRead = 0;
      while (i < rawLines.length && intsRead < totalInts) {
        const nums = tokensOf(rawLines[i]);
        if (nums.length > 0 && Number.isNaN(Number(nums[0]))) break;
        intsRead += nums.length;
        i++;
      }
      continue;
    }

    if (kw === 'CELL_TYPES') {
      const n = parseInt(parts[1] ?? '0', 10) || 0;
      i++;
      let read = 0;
      while (i < rawLines.length && read < n) {
        const nums = tokensOf(rawLines[i]);
        if (nums.length > 0 && Number.isNaN(Number(nums[0]))) break;
        read += nums.length;
        i++;
      }
      continue;
    }

    if (kw === 'POINT_DATA') {
      activeLocation = 'point';
      expectedCount = parseInt(parts[1] ?? '0', 10) || nodeCount;
      if (nodeCount === 0) nodeCount = expectedCount;
      i++;
      continue;
    }

    if (kw === 'CELL_DATA') {
      activeLocation = 'cell';
      expectedCount = parseInt(parts[1] ?? '0', 10) || cellCount;
      if (cellCount === 0) cellCount = expectedCount;
      i++;
      continue;
    }

    if (kw === 'SCALARS' && activeLocation) {
      const name = parts[1] ?? 'scalar';
      const numComp = Math.max(1, parseInt(parts[3] ?? '1', 10) || 1);
      i++;
      if (i < rawLines.length && rawLines[i].trim().toUpperCase().startsWith('LOOKUP_TABLE')) {
        i++;
      }
      const nums: number[] = [];
      const target = expectedCount * numComp;
      while (i < rawLines.length && nums.length < target) {
        const row = tokensOf(rawLines[i]);
        if (row.length > 0 && Number.isNaN(Number(row[0]))) break;
        for (const t of row) nums.push(Number(t));
        i++;
      }
      const mags: number[] = [];
      if (numComp === 1) {
        for (let k = 0; k < Math.min(expectedCount, nums.length); k++) mags.push(nums[k]);
      } else {
        const count = Math.min(expectedCount, Math.floor(nums.length / numComp));
        for (let k = 0; k < count; k++) {
          let sumSq = 0;
          for (let c = 0; c < numComp; c++) sumSq += nums[k * numComp + c] ** 2;
          mags.push(Math.sqrt(sumSq));
        }
      }
      fields.push(summarizeMagnitudes(name, activeLocation, numComp === 1 ? 'scalar' : 'vector', mags));
      continue;
    }

    if (kw === 'VECTORS' && activeLocation) {
      const name = parts[1] ?? 'vector';
      i++;
      const nums: number[] = [];
      const target = expectedCount * 3;
      while (i < rawLines.length && nums.length < target) {
        const row = tokensOf(rawLines[i]);
        if (row.length > 0 && Number.isNaN(Number(row[0]))) break;
        for (const t of row) nums.push(Number(t));
        i++;
      }
      const mags: number[] = [];
      const count = Math.min(expectedCount, Math.floor(nums.length / 3));
      for (let k = 0; k < count; k++) {
        mags.push(Math.hypot(nums[k * 3], nums[k * 3 + 1], nums[k * 3 + 2]));
      }
      fields.push(summarizeMagnitudes(name, activeLocation, 'vector', mags));
      continue;
    }

    if (kw === 'TENSORS' && activeLocation) {
      const name = parts[1] ?? 'tensor';
      i++;
      const nums: number[] = [];
      const target = expectedCount * 9;
      while (i < rawLines.length && nums.length < target) {
        const row = tokensOf(rawLines[i]);
        if (row.length > 0 && Number.isNaN(Number(row[0]))) break;
        for (const t of row) nums.push(Number(t));
        i++;
      }
      const mags: number[] = [];
      const count = Math.min(expectedCount, Math.floor(nums.length / 9));
      for (let k = 0; k < count; k++) {
        const o = k * 9;
        // 3x3 symmetric Cauchy stress tensor: [sxx, sxy, sxz, sxy, syy, syz, sxz, syz, szz]
        mags.push(vonMises6(nums[o], nums[o + 4], nums[o + 8], nums[o + 1], nums[o + 5], nums[o + 2]));
      }
      fields.push(summarizeMagnitudes(name, activeLocation, 'tensor', mags));
      continue;
    }

    i++;
  }

  let maxDisplacementMM: number | undefined;
  let maxDisplacementNodeId: number | undefined;
  let maxVonMisesMPa: number | undefined;
  let maxVonMisesLocationId: number | undefined;
  let minTemperatureC: number | undefined;
  let maxTemperatureC: number | undefined;
  let meanTemperatureC: number | undefined;
  let maxVelocityMPerS: number | undefined;

  for (const f of fields) {
    const low = f.name.toLowerCase();
    if (f.kind === 'vector' && (low.includes('disp') || low === 'u_disp' || low === 'displacement')) {
      maxDisplacementMM = f.max;
      maxDisplacementNodeId = f.peakIndex;
    } else if (f.kind === 'vector' && (low.includes('vel') || low === 'u' || low === 'velocity')) {
      if (low === 'u' && maxDisplacementMM === undefined && fields.some(other => other.name.toLowerCase().includes('stress') || other.name.toLowerCase().includes('mises'))) {
        maxDisplacementMM = f.max;
        maxDisplacementNodeId = f.peakIndex;
      } else {
        maxVelocityMPerS = f.max;
      }
    } else if (low.includes('mises') || low.includes('stress') || low === 'sigma' || low === 's') {
      maxVonMisesMPa = f.max;
      maxVonMisesLocationId = f.peakIndex;
    } else if (low.includes('temp') || low === 't') {
      minTemperatureC = f.min;
      maxTemperatureC = f.max;
      meanTemperatureC = f.mean;
    }
  }

  const yieldStrengthMPa = options.yieldStrengthMPa;
  const minSafetyFactor =
    yieldStrengthMPa !== undefined && maxVonMisesMPa !== undefined && maxVonMisesMPa > 1e-12
      ? yieldStrengthMPa / maxVonMisesMPa
      : undefined;

  if (fields.length === 0) {
    warnings.push('No POINT_DATA or CELL_DATA fields found in VTK dataset.');
  }

  return {
    format: 'vtk-ascii',
    title,
    nodeCount,
    cellCount,
    converged: true,
    ...(maxDisplacementMM !== undefined ? { maxDisplacementMM, maxDisplacementNodeId } : {}),
    ...(maxVonMisesMPa !== undefined ? { maxVonMisesMPa, maxVonMisesLocationId } : {}),
    ...(yieldStrengthMPa !== undefined ? { yieldStrengthMPa } : {}),
    ...(minSafetyFactor !== undefined ? { minSafetyFactor } : {}),
    ...(minTemperatureC !== undefined ? { minTemperatureC, maxTemperatureC, meanTemperatureC } : {}),
    ...(maxVelocityMPerS !== undefined ? { maxVelocityMPerS } : {}),
    eigenmodes: EMPTY_EIGENMODES,
    fields,
    warnings,
  };
}

/**
 * Parses CalculiX `.dat` printed output tables for displacements (`U`),
 * element integration-point stresses (`S`, with exact von Mises invariant), and eigenvalues/frequencies.
 */
export function parseCalculixDat(
  source: string,
  options: { readonly yieldStrengthMPa?: number } = {},
): ExternalSolverResult {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const warnings: string[] = [];

  const dispIds: number[] = [];
  const dispMags: number[] = [];
  const stressElemIds: number[] = [];
  const stressMags: number[] = [];
  const eigenmodes: ExternalSolverEigenmode[] = [];
  const seenNodes = new Set<number>();
  const seenElems = new Set<number>();

  type Section = 'none' | 'disp' | 'stress' | 'eigen';
  let section: Section = 'none';

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lower = line.toLowerCase();

    if (lower.startsWith('displacements')) {
      section = 'disp';
      continue;
    }
    if (lower.startsWith('stresses')) {
      section = 'stress';
      continue;
    }
    const compact = lower.replace(/\s+/g, '');
    if (compact.includes('eigenvalueoutput') || (lower.includes('eigenvalue') && lower.includes('output'))) {
      section = 'eigen';
      continue;
    }
    if (lower.startsWith('mode no') || lower.startsWith('forces') || lower.startsWith('total force')) {
      if (!lower.startsWith('mode no')) section = 'none';
      continue;
    }

    const parts = line.split(/\s+/);
    if (section === 'disp' && parts.length >= 4) {
      const nodeId = Number(parts[0]);
      const ux = Number(parts[1]);
      const uy = Number(parts[2]);
      const uz = Number(parts[3]);
      if (Number.isInteger(nodeId) && Number.isFinite(ux) && Number.isFinite(uy) && Number.isFinite(uz)) {
        seenNodes.add(nodeId);
        dispIds.push(nodeId);
        dispMags.push(Math.hypot(ux, uy, uz));
      }
    } else if (section === 'stress' && parts.length >= 8) {
      const elemId = Number(parts[0]);
      const sxx = Number(parts[2]);
      const syy = Number(parts[3]);
      const szz = Number(parts[4]);
      const sxy = Number(parts[5]);
      const sxz = Number(parts[6]);
      const syz = Number(parts[7]);
      if (
        Number.isInteger(elemId) &&
        Number.isFinite(sxx) && Number.isFinite(syy) && Number.isFinite(szz) &&
        Number.isFinite(sxy) && Number.isFinite(sxz) && Number.isFinite(syz)
      ) {
        seenElems.add(elemId);
        stressElemIds.push(elemId);
        stressMags.push(vonMises6(sxx, syy, szz, sxy, syz, sxz));
      }
    } else if (section === 'eigen' && parts.length >= 4) {
      const mode = Number(parts[0]);
      const eigVal = Number(parts[1]);
      // Standard CalculiX columns: MODE NO | EIGENVALUE | REAL PART (rad/time) | FREQUENCY (cycles/time = Hz)
      const freqHz = Number(parts[3]);
      if (Number.isInteger(mode) && Number.isFinite(freqHz)) {
        eigenmodes.push({ mode, frequencyHz: freqHz, ...(Number.isFinite(eigVal) ? { eigenvalue: eigVal } : {}) });
      }
    }
  }

  const fields: ExternalSolverFieldSummary[] = [];
  let maxDisplacementMM: number | undefined;
  let maxDisplacementNodeId: number | undefined;
  let maxVonMisesMPa: number | undefined;
  let maxVonMisesLocationId: number | undefined;

  if (dispMags.length > 0) {
    const summary = summarizeMagnitudes('displacement', 'point', 'vector', dispMags, dispIds);
    fields.push(summary);
    maxDisplacementMM = summary.max;
    maxDisplacementNodeId = summary.peakIndex;
  }
  if (stressMags.length > 0) {
    const summary = summarizeMagnitudes('von_mises_stress', 'cell', 'tensor', stressMags, stressElemIds);
    fields.push(summary);
    maxVonMisesMPa = summary.max;
    maxVonMisesLocationId = summary.peakIndex;
  }

  if (fields.length === 0 && eigenmodes.length === 0) {
    warnings.push('No displacement, stress, or eigenvalue tables found in CalculiX .dat output.');
  }

  const yieldStrengthMPa = options.yieldStrengthMPa;
  const minSafetyFactor =
    yieldStrengthMPa !== undefined && maxVonMisesMPa !== undefined && maxVonMisesMPa > 1e-12
      ? yieldStrengthMPa / maxVonMisesMPa
      : undefined;

  return {
    format: 'calculix-dat',
    title: 'CalculiX .dat Result',
    nodeCount: seenNodes.size,
    cellCount: seenElems.size,
    converged: !/divergence|nonconvergence|error/i.test(source),
    ...(maxDisplacementMM !== undefined ? { maxDisplacementMM, maxDisplacementNodeId } : {}),
    ...(maxVonMisesMPa !== undefined ? { maxVonMisesMPa, maxVonMisesLocationId } : {}),
    ...(yieldStrengthMPa !== undefined ? { yieldStrengthMPa } : {}),
    ...(minSafetyFactor !== undefined ? { minSafetyFactor } : {}),
    eigenmodes,
    fields,
    warnings,
  };
}

/**
 * Parses CalculiX ASCII `.frd` result files (`2C` nodes, `100CL` `DISP` and `STRESS` nodal datasets)
 * into a normalized `ExternalSolverResult`.
 */
export function parseCalculixFrd(
  source: string,
  options: { readonly yieldStrengthMPa?: number } = {},
): ExternalSolverResult {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const warnings: string[] = [];

  let nodeCount = 0;
  let cellCount = 0;
  let currentBlock: 'none' | 'nodes' | 'elements' | 'disp' | 'stress' = 'none';
  const dispIds: number[] = [];
  const dispMags: number[] = [];
  const stressIds: number[] = [];
  const stressMags: number[] = [];

  const parseFrdNumbers = (payload: string): number[] => {
    const matches = payload.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g);
    return matches ? matches.map(Number) : [];
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('2C')) {
      currentBlock = 'nodes';
      continue;
    }
    if (trimmed.startsWith('3C')) {
      currentBlock = 'elements';
      continue;
    }
    if (trimmed.startsWith('100CL')) {
      currentBlock = 'none';
      continue;
    }
    if (trimmed.startsWith('-3')) {
      currentBlock = 'none';
      continue;
    }
    if (trimmed.startsWith('-4')) {
      const upper = trimmed.toUpperCase();
      if (upper.includes('DISP')) currentBlock = 'disp';
      else if (upper.includes('STRESS')) currentBlock = 'stress';
      continue;
    }
    if (trimmed.startsWith('-5')) continue;

    if (trimmed.startsWith('-1')) {
      const nums = parseFrdNumbers(trimmed.slice(2));
      if (currentBlock === 'nodes' && nums.length >= 4) {
        nodeCount++;
      } else if (currentBlock === 'elements' && nums.length >= 1) {
        cellCount++;
      } else if (currentBlock === 'disp' && nums.length >= 4) {
        dispIds.push(Math.round(nums[0]));
        dispMags.push(Math.hypot(nums[1], nums[2], nums[3]));
      } else if (currentBlock === 'stress' && nums.length >= 7) {
        stressIds.push(Math.round(nums[0]));
        stressMags.push(vonMises6(nums[1], nums[2], nums[3], nums[4], nums[5], nums[6]));
      }
    }
  }

  const fields: ExternalSolverFieldSummary[] = [];
  let maxDisplacementMM: number | undefined;
  let maxDisplacementNodeId: number | undefined;
  let maxVonMisesMPa: number | undefined;
  let maxVonMisesLocationId: number | undefined;

  if (dispMags.length > 0) {
    const summary = summarizeMagnitudes('displacement', 'point', 'vector', dispMags, dispIds);
    fields.push(summary);
    maxDisplacementMM = summary.max;
    maxDisplacementNodeId = summary.peakIndex;
    if (nodeCount === 0) nodeCount = dispIds.length;
  }
  if (stressMags.length > 0) {
    const summary = summarizeMagnitudes('von_mises_stress', 'point', 'tensor', stressMags, stressIds);
    fields.push(summary);
    maxVonMisesMPa = summary.max;
    maxVonMisesLocationId = summary.peakIndex;
    if (nodeCount === 0) nodeCount = stressIds.length;
  }

  if (fields.length === 0) {
    warnings.push('No DISP or STRESS blocks parsed from CalculiX .frd output.');
  }

  const yieldStrengthMPa = options.yieldStrengthMPa;
  const minSafetyFactor =
    yieldStrengthMPa !== undefined && maxVonMisesMPa !== undefined && maxVonMisesMPa > 1e-12
      ? yieldStrengthMPa / maxVonMisesMPa
      : undefined;

  return {
    format: 'calculix-frd',
    title: 'CalculiX .frd Result',
    nodeCount,
    cellCount,
    converged: true,
    ...(maxDisplacementMM !== undefined ? { maxDisplacementMM, maxDisplacementNodeId } : {}),
    ...(maxVonMisesMPa !== undefined ? { maxVonMisesMPa, maxVonMisesLocationId } : {}),
    ...(yieldStrengthMPa !== undefined ? { yieldStrengthMPa } : {}),
    ...(minSafetyFactor !== undefined ? { minSafetyFactor } : {}),
    eigenmodes: EMPTY_EIGENMODES,
    fields,
    warnings,
  };
}

// ============================================================================
// 5. Bridge to @barocss/cad-projection/pdf renderEngineeringReportPdf
// ============================================================================

/**
 * Converts a normalized `ExternalSolverResult` (from VTK, CalculiX `.dat`, or CalculiX `.frd`)
 * into `{ fea?, thermal?, kpis }` directly consumable by `renderEngineeringReportPdf` from `@barocss/cad-projection/pdf`.
 */
export function externalSolverResultToEngineeringReport(
  result: ExternalSolverResult,
  options: ExternalSolverReportBridgeOptions = {},
): ExternalSolverEngineeringReportFragment {
  const yieldMPa = options.yieldStrengthMPa ?? result.yieldStrengthMPa;
  const targetSF = options.targetSafetyFactor ?? 1.5;
  const kpis: ExternalSolverReportKpiRow[] = [];

  let fea: ExternalSolverReportStressSummary | undefined;
  if (result.maxVonMisesMPa !== undefined || result.maxDisplacementMM !== undefined) {
    const maxStress = result.maxVonMisesMPa ?? 0;
    const maxDisp = result.maxDisplacementMM ?? 0;
    const minSF =
      result.minSafetyFactor ??
      (yieldMPa !== undefined && maxStress > 1e-12 ? yieldMPa / maxStress : yieldMPa !== undefined ? 999 : 0);

    // Build 5-bin stress distribution histogram from the stress field when available
    let bins: ExternalSolverReportStressBin[] | undefined;
    const stressField = result.fields.find(f => f.name.toLowerCase().includes('stress') || f.name.toLowerCase().includes('mises'));
    if (stressField && stressField.magnitudes.length > 0 && stressField.max > 1e-12) {
      const counts = [0, 0, 0, 0, 0];
      for (const v of stressField.magnitudes) {
        const idx = Math.min(4, Math.max(0, Math.floor((v / stressField.max) * 5)));
        counts[idx]++;
      }
      const total = stressField.magnitudes.length;
      bins = counts.map((c, idx) => ({
        label: STRESS_BIN_LABELS[idx],
        fraction: c / total,
        colorHex: STRESS_BIN_COLORS[idx],
      }));
    }

    fea = {
      maxVonMisesMPa: maxStress,
      ...(yieldMPa !== undefined ? { yieldStrengthMPa: yieldMPa } : {}),
      minSafetyFactor: minSF,
      maxDisplacementMM: maxDisp,
      converged: result.converged,
      ...(bins ? { bins } : {}),
    };

    if (result.maxVonMisesMPa !== undefined && yieldMPa !== undefined) {
      const status = minSF >= targetSF ? 'PASS' : minSF >= 1.0 ? 'WARN' : 'FAIL';
      kpis.push({
        category: 'FEA',
        metric: 'Peak von Mises Stress',
        measured: `${maxStress.toFixed(2)} MPa (SF ${minSF.toFixed(2)})`,
        limit: `<= ${(yieldMPa / targetSF).toFixed(1)} MPa (SF >= ${targetSF.toFixed(1)})`,
        status,
      });
    }
    if (result.maxDisplacementMM !== undefined) {
      const limitDisp = options.maxDisplacementLimitMM;
      const status = limitDisp === undefined ? 'INFO' : maxDisp <= limitDisp ? 'PASS' : 'FAIL';
      kpis.push({
        category: 'FEA',
        metric: 'Max Nodal Displacement',
        measured: `${maxDisp.toFixed(4)} mm`,
        limit: limitDisp !== undefined ? `<= ${limitDisp.toFixed(3)} mm` : 'Reported',
        status,
      });
    }
  }

  let thermal: ExternalSolverReportThermalSummary | undefined;
  if (result.maxTemperatureC !== undefined && result.minTemperatureC !== undefined) {
    const meanT = result.meanTemperatureC ?? 0.5 * (result.minTemperatureC + result.maxTemperatureC);
    thermal = {
      minTempC: result.minTemperatureC,
      maxTempC: result.maxTemperatureC,
      meanTempC: meanT,
      converged: result.converged,
      mode: 'steady',
    };
    const limitT = options.maxTemperatureLimitC;
    kpis.push({
      category: 'Thermal',
      metric: 'Peak Temperature',
      measured: `${result.maxTemperatureC.toFixed(1)} C`,
      limit: limitT !== undefined ? `<= ${limitT.toFixed(1)} C` : 'Reported',
      status: limitT === undefined ? 'INFO' : result.maxTemperatureC <= limitT ? 'PASS' : 'FAIL',
    });
  }

  if (result.maxVelocityMPerS !== undefined) {
    kpis.push({
      category: 'CFD',
      metric: 'Peak Flow Velocity',
      measured: `${result.maxVelocityMPerS.toFixed(3)} m/s`,
      limit: 'Reported',
      status: 'INFO',
    });
  }

  if (result.eigenmodes.length > 0) {
    kpis.push({
      category: 'Modal',
      metric: '1st Natural Frequency',
      measured: `${result.eigenmodes[0].frequencyHz.toFixed(2)} Hz`,
      limit: `${result.eigenmodes.length} modes`,
      status: 'INFO',
    });
  }

  return {
    ...(fea ? { fea } : {}),
    ...(thermal ? { thermal } : {}),
    kpis,
  };
}
