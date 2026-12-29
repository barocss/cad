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
  type FeaMaterialSpecInput,
  type FeaMesh3D,
  type FeaNodalLoad,
} from './structural-fea.js';
import { resolveOptionalPoissonsRatio, resolvePoissonsRatio } from './material-input.js';
import {
  SHEET_FORMING_MATERIALS,
  type SheetFormingMaterial,
  type SheetFormingMaterialId,
} from '../manufacturing/sheet-metal-forming.js';
import { assertOwnKey } from '../internal/validation.js';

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
  readonly material: FeaMaterialId | FeaMaterialSpecInput;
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
  readonly material: FeaMaterialId | FeaMaterialSpecInput;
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

function resolveMaterial(mat: FeaMaterialId | FeaMaterialSpecInput): FeaMaterialSpec {
  if (typeof mat === 'string') {
    return assertOwnKey(FEA_MATERIALS, mat, 'material');
  }
  if (!mat || typeof mat !== 'object' || Array.isArray(mat)) {
    throw new RangeError('solver-bridge: material must be a known material ID or object');
  }
  if (!Number.isFinite(mat.youngsModulusMPa) || mat.youngsModulusMPa <= 0) {
    throw new Error(`solver-bridge: material youngsModulusMPa must be finite and > 0`);
  }
  const nu = resolvePoissonsRatio(mat);
  return {
    id: mat.id ?? 'custom',
    name: mat.name ?? 'Custom Material',
    youngsModulusMPa: mat.youngsModulusMPa,
    poissonsRatio: nu,
    yieldStrengthMPa: mat.yieldStrengthMPa,
    densityKgPerM3: mat.densityKgPerM3,
  };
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

// ============================================================================
// 6. Nonlinear Elasto-Plastic Sheet-Metal Forming & Springback CalculiX Bridge (#5239)
// ============================================================================

export interface PlasticHardeningPoint {
  /** True yield / flow stress in MPa. */
  readonly stressMPa: number;
  /** Equivalent plastic strain (dimensionless, >= 0, starting at 0). */
  readonly plasticStrain: number;
}

export interface HollomonMaterialInput {
  readonly id?: string;
  readonly name?: string;
  readonly elasticModulusMPa: number;
  readonly poissonsRatio?: number;
  readonly poissonRatio?: number;
  readonly yieldStrengthMPa: number;
  readonly ultimateTensileMPa: number;
  readonly strainHardeningN: number;
}

export interface HollomonPlasticCurveOptions {
  /** Number of hardening points to generate (default: 12, integer in [2, 256]). */
  readonly pointCount?: number;
  /** Maximum equivalent plastic strain to sample (default: 0.35, in (0, 5]). */
  readonly maxPlasticStrain?: number;
  /** Optional explicit hardening curve; validated for strict monotonicity in plastic strain and non-decreasing stress. */
  readonly customPoints?: readonly PlasticHardeningPoint[];
}

export type CalculixFormingElementType = 'S4R' | 'S3' | 'C3D8R' | 'C3D4';
export type CalculixFormingBodyRole = 'strip' | 'punch' | 'die' | 'rocker' | 'holder' | 'rigid-tool';

export interface CalculixFormingBodySpec {
  readonly id: string;
  readonly role: CalculixFormingBodyRole;
  /** Rigid tool bodies emit *RIGID BODY tied to a reference node. */
  readonly rigid?: boolean;
  readonly elementType: CalculixFormingElementType;
  /** Flat XYZ node coordinates in mm (length = 3 * nodeCount). */
  readonly nodes: ArrayLike<number>;
  /** Flat 0-based local node indices (length = nodesPerElement * elementCount). */
  readonly elements: ArrayLike<number>;
  /** Optional explicit shell thickness in mm (positive finite). */
  readonly thicknessMm?: number;
  /** Optional reference node coordinates [x, y, z] in mm for rigid bodies. */
  readonly refNodeMm?: readonly [number, number, number];
  /** Optional elastic modulus in MPa for non-strip tooling (default: 210000). */
  readonly elasticModulusMPa?: number;
  /** Optional Poisson's ratio for non-strip tooling (default: 0.3). */
  readonly poissonsRatio?: number;
}

export interface CalculixFormingSurfaceSpec {
  readonly name: string;
  readonly bodyId: string;
  /** 0-based local element indices within the target body. */
  readonly elementIndices: readonly number[];
  /** CalculiX face identifier (e.g. 'SPOS', 'SNEG', 'S1'..'S6'). */
  readonly faceLabel: string;
}

export interface CalculixFormingContactPairSpec {
  readonly name?: string;
  readonly masterSurface: string;
  readonly slaveSurface: string;
  /** Optional per-pair Coulomb friction coefficient >= 0 (defaults to spec.frictionMu). */
  readonly frictionMu?: number;
  /** True when modeling strip self-contact (e.g. ring closure). */
  readonly selfContact?: boolean;
  /** Linear pressure-overclosure penalty stiffness in N/mm^3 (default: 1e4). */
  readonly penaltyStiffness?: number;
  /** Contact discretization formulation (default: 'SURFACE TO SURFACE'). */
  readonly contactType?: 'SURFACE TO SURFACE' | 'NODE TO SURFACE';
}

export interface CalculixFormingBoundarySpec {
  readonly bodyId: string;
  /** 0-based local node indices; omitted means rigid ref node (if rigid) or all body nodes. */
  readonly nodeIndices?: readonly number[];
  readonly dofStart: 1 | 2 | 3 | 4 | 5 | 6;
  readonly dofEnd?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Prescribed displacement (mm) or rotation (rad). */
  readonly value: number;
  /** Whether to retain this boundary condition in Step 2 (springback). */
  readonly retainInSpringback?: boolean;
}

export interface CalculixNonlinearStepOptions {
  readonly initialIncrement?: number;
  readonly totalTime?: number;
  readonly minIncrement?: number;
  readonly maxIncrement?: number;
  readonly maxIncrements?: number;
}

export interface CalculixFormingDeckSpec {
  readonly jobName?: string;
  readonly bodies: readonly CalculixFormingBodySpec[];
  /** Explicit sheet strip thickness in mm (must be finite > 0). */
  readonly thicknessMm: number;
  /** Material ID from SHEET_FORMING_MATERIALS or custom material spec (default: 'dc04-mild-steel'). */
  readonly material?: SheetFormingMaterialId | HollomonMaterialInput;
  /** Optional custom elasto-plastic hardening curve overriding Hollomon generation. */
  readonly plasticCurve?: readonly PlasticHardeningPoint[];
  /** Optional Hollomon generation options when `plasticCurve` is not supplied. */
  readonly hardeningOptions?: Omit<HollomonPlasticCurveOptions, 'customPoints'>;
  /** Optional elastic modulus override in MPa (used when supplying custom plasticCurve). */
  readonly elasticModulusMPa?: number;
  /** Optional Poisson's ratio override (used when supplying custom plasticCurve). */
  readonly poissonsRatio?: number;
  readonly surfaces: readonly CalculixFormingSurfaceSpec[];
  readonly contactPairs: readonly CalculixFormingContactPairSpec[];
  /** Default Coulomb friction coefficient mu >= 0 across contact pairs. */
  readonly frictionMu: number;
  /** Prescribed punch/rocker stroke/rotation and strip stabilization BCs for Step 1 (Forming). */
  readonly formingBoundaryConditions: readonly CalculixFormingBoundarySpec[];
  /** Optional explicit rigid-body-mode support BCs for Step 2 (Springback). */
  readonly springbackSupportBoundaryConditions?: readonly CalculixFormingBoundarySpec[];
  readonly formingStep?: CalculixNonlinearStepOptions;
  readonly springbackStep?: CalculixNonlinearStepOptions;
}

export interface CalculixFormingDeckDiagnostics {
  readonly nodeCount: number;
  readonly elementCount: number;
  readonly bodyCount: number;
  readonly thicknessMm: number;
  readonly frictionMu: number;
  readonly maxPlasticStrain: number;
  readonly yieldStrengthMPa: number;
  readonly peakHardeningStressMPa: number;
  readonly stepNames: readonly ['FORMING', 'SPRINGBACK'];
  readonly warnings: readonly string[];
}

export interface CalculixFormingDeckResult {
  readonly deckText: string;
  readonly stepCount: 2;
  readonly materialName: string;
  readonly hardeningPoints: readonly PlasticHardeningPoint[];
  readonly contactPairCount: number;
  readonly hasSelfContact: boolean;
  readonly unitSystem: 'mm-N-MPa';
  readonly diagnostics: CalculixFormingDeckDiagnostics;
}

export interface SeesawFormingCalculixOptions {
  readonly jobName?: string;
  readonly material?: SheetFormingMaterialId | HollomonMaterialInput;
  readonly stripLengthMm?: number;
  readonly stripWidthMm?: number;
  readonly thicknessMm?: number;
  readonly stripSegmentsLength?: number;
  readonly stripSegmentsWidth?: number;
  readonly punchStrokeMm?: number;
  readonly rockerSwingDeg?: number;
  readonly frictionMu?: number;
  readonly enableSelfContact?: boolean;
  readonly punchRadiusMm?: number;
  readonly rockerSpanMm?: number;
  readonly hardeningPointCount?: number;
}

function resolveSheetFormingMaterial(
  mat: SheetFormingMaterialId | HollomonMaterialInput,
): {
  readonly id: string;
  readonly name: string;
  readonly elasticModulusMPa: number;
  readonly poissonsRatio: number;
  readonly yieldStrengthMPa: number;
  readonly ultimateTensileMPa: number;
  readonly strainHardeningN: number;
} {
  if (typeof mat === 'string') {
    if (!Object.prototype.hasOwnProperty.call(SHEET_FORMING_MATERIALS, mat)) {
      throw new RangeError(`generateHollomonPlasticCurve: unknown sheet forming material "${mat}"`);
    }
    const found: SheetFormingMaterial = SHEET_FORMING_MATERIALS[mat];
    return {
      id: found.id,
      name: found.name,
      elasticModulusMPa: found.elasticModulusMPa,
      poissonsRatio: found.poissonsRatio,
      yieldStrengthMPa: found.yieldStrengthMPa,
      ultimateTensileMPa: found.ultimateTensileMPa,
      strainHardeningN: found.strainHardeningN,
    };
  }
  if (!mat || typeof mat !== 'object') {
    throw new RangeError('generateHollomonPlasticCurve: material must be a known material ID or valid material spec object');
  }
  const E = mat.elasticModulusMPa;
  const nu = resolveOptionalPoissonsRatio(mat, 0.3);
  const sy = mat.yieldStrengthMPa;
  const su = mat.ultimateTensileMPa;
  const n = mat.strainHardeningN;

  if (!Number.isFinite(E) || !(E > 0)) {
    throw new RangeError(`generateHollomonPlasticCurve: elasticModulusMPa must be finite and > 0 (got ${E})`);
  }
  if (!Number.isFinite(nu) || !(nu > -1 && nu < 0.5)) {
    throw new RangeError(`generateHollomonPlasticCurve: poissonsRatio must be finite in (-1, 0.5) (got ${nu})`);
  }
  if (!Number.isFinite(sy) || !(sy > 0)) {
    throw new RangeError(`generateHollomonPlasticCurve: yieldStrengthMPa must be finite and > 0 (got ${sy})`);
  }
  if (!Number.isFinite(su) || su < sy) {
    throw new RangeError(`generateHollomonPlasticCurve: ultimateTensileMPa (${su}) must be finite and >= yieldStrengthMPa (${sy})`);
  }
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new RangeError(`generateHollomonPlasticCurve: strainHardeningN must be finite in [0, 1] (got ${n})`);
  }

  return {
    id: sanitizeIdentifier(mat.id, 'SHEET_MAT'),
    name: mat.name && mat.name.trim().length > 0 ? mat.name.trim() : sanitizeIdentifier(mat.id, 'SHEET_MAT'),
    elasticModulusMPa: E,
    poissonsRatio: nu,
    yieldStrengthMPa: sy,
    ultimateTensileMPa: su,
    strainHardeningN: n,
  };
}

function validatePlasticCurvePoints(points: readonly PlasticHardeningPoint[], context: string): PlasticHardeningPoint[] {
  if (!Array.isArray(points) || points.length < 2) {
    throw new RangeError(`${context}: plastic hardening curve must contain at least 2 points`);
  }
  const out: PlasticHardeningPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || !Number.isFinite(pt.stressMPa) || !Number.isFinite(pt.plasticStrain)) {
      throw new RangeError(`${context}: point[${i}] must have finite stressMPa and plasticStrain`);
    }
    if (!(pt.stressMPa > 0)) {
      throw new RangeError(`${context}: point[${i}].stressMPa must be > 0 (got ${pt.stressMPa})`);
    }
    if (i === 0) {
      if (pt.plasticStrain !== 0) {
        throw new RangeError(`${context}: first hardening point must have plasticStrain === 0 (got ${pt.plasticStrain})`);
      }
    } else {
      const prev = out[i - 1];
      if (!(pt.plasticStrain > prev.plasticStrain)) {
        throw new RangeError(
          `${context}: plasticStrain must be strictly increasing (point[${i}]=${pt.plasticStrain} <= point[${i - 1}]=${prev.plasticStrain})`,
        );
      }
      if (pt.stressMPa < prev.stressMPa) {
        throw new RangeError(
          `${context}: stressMPa must be monotonically non-decreasing (point[${i}]=${pt.stressMPa} < point[${i - 1}]=${prev.stressMPa})`,
        );
      }
    }
    out.push({ stressMPa: pt.stressMPa, plasticStrain: pt.plasticStrain });
  }
  return out;
}

/**
 * Converts a `SheetFormingMaterial` (from `SHEET_FORMING_MATERIALS`) or custom hardening points
 * into a strictly monotonic `PlasticHardeningPoint[]` (`stressMPa`, `plasticStrain`) starting at
 * `(plasticStrain = 0, stressMPa = yieldStrengthMPa)` suitable for CalculiX `*PLASTIC`.
 *
 * Uses the shifted Swift-Hollomon law `sigma(eps_p) = K * (eps_0 + eps_p)^n` with
 * `K = UTS * (e / n)^n` and `eps_0 = (sigma_y / K)^(1 / n)` so yield continuity is exact
 * and hardening stress is strictly non-decreasing.
 */
export function generateHollomonPlasticCurve(
  material: SheetFormingMaterialId | HollomonMaterialInput,
  options: HollomonPlasticCurveOptions = {},
): readonly PlasticHardeningPoint[] {
  const mat = resolveSheetFormingMaterial(material);

  if (options.customPoints !== undefined) {
    return validatePlasticCurvePoints(options.customPoints, 'generateHollomonPlasticCurve');
  }

  const pointCount = options.pointCount ?? 12;
  const maxPlasticStrain = options.maxPlasticStrain ?? 0.35;

  if (!Number.isInteger(pointCount) || pointCount < 2 || pointCount > 256) {
    throw new RangeError(`generateHollomonPlasticCurve: pointCount must be an integer in [2, 256] (got ${pointCount})`);
  }
  if (!Number.isFinite(maxPlasticStrain) || !(maxPlasticStrain > 0) || maxPlasticStrain > 5) {
    throw new RangeError(`generateHollomonPlasticCurve: maxPlasticStrain must be finite in (0, 5] (got ${maxPlasticStrain})`);
  }

  const sy = mat.yieldStrengthMPa;
  const su = mat.ultimateTensileMPa;
  const n = mat.strainHardeningN;

  const points: PlasticHardeningPoint[] = [];
  if (n === 0 || su <= sy + 1e-12) {
    for (let i = 0; i < pointCount; i++) {
      const t = i / (pointCount - 1);
      const epsP = i === 0 ? 0 : maxPlasticStrain * Math.pow(t, 1.5);
      points.push({ stressMPa: sy, plasticStrain: epsP });
    }
    return points;
  }

  // Considere necking true stress sigma_u = UTS * exp(n) at true strain eps_u = n
  const K = su * Math.pow(Math.E / n, n);
  const eps0 = Math.pow(sy / K, 1 / n);

  let prevStress = sy;
  for (let i = 0; i < pointCount; i++) {
    const t = i / (pointCount - 1);
    const epsP = i === 0 ? 0 : maxPlasticStrain * Math.pow(t, 1.5);
    const rawStress = i === 0 ? sy : K * Math.pow(eps0 + epsP, n);
    const stressMPa = Math.max(prevStress, rawStress);
    prevStress = stressMPa;
    points.push({ stressMPa, plasticStrain: epsP });
  }

  return validatePlasticCurvePoints(points, 'generateHollomonPlasticCurve');
}

function formingElementNodeCount(elType: CalculixFormingElementType): number {
  switch (elType) {
    case 'S4R': return 4;
    case 'S3': return 3;
    case 'C3D8R': return 8;
    case 'C3D4': return 4;
  }
}

function isShellElementType(elType: CalculixFormingElementType): boolean {
  return elType === 'S4R' || elType === 'S3';
}

function formatStepParams(step: CalculixNonlinearStepOptions | undefined): {
  readonly initInc: number;
  readonly totalTime: number;
  readonly minInc: number;
  readonly maxIncStep: number;
  readonly maxIncrements: number;
} {
  const initInc = step?.initialIncrement ?? 0.05;
  const totalTime = step?.totalTime ?? 1.0;
  const minInc = step?.minIncrement ?? 1e-5;
  const maxIncStep = step?.maxIncrement ?? 0.1;
  const maxIncrements = step?.maxIncrements ?? 500;
  if (
    !Number.isFinite(initInc) || !(initInc > 0) ||
    !Number.isFinite(totalTime) || !(totalTime > 0) ||
    !Number.isFinite(minInc) || !(minInc > 0) ||
    !Number.isFinite(maxIncStep) || !(maxIncStep > 0) ||
    !Number.isInteger(maxIncrements) || maxIncrements < 1
  ) {
    throw new RangeError('exportCalculixFormingDeck: step increment parameters must be finite and positive');
  }
  if (minInc > initInc || initInc > totalTime) {
    throw new RangeError('exportCalculixFormingDeck: step increments must satisfy 0 < minIncrement <= initialIncrement <= totalTime');
  }
  return { initInc, totalTime, minInc, maxIncStep, maxIncrements };
}

/**
 * Exports a deterministic, syntactically valid 2-step nonlinear elasto-plastic sheet-metal forming
 * and springback CalculiX (`.inp`) deck in `mm-N-MPa` units.
 *
 * - Step 1 (`FORMING`): `*STEP, NLGEOM`, `*STATIC`, active tool-strip & optional strip self-contact
 *   with Coulomb friction, prescribed punch/rocker stroke/rotation `*BOUNDARY`, outputs `U`, `S`, `PEEQ`, `CDIS`, `CSTR`.
 * - Step 2 (`SPRINGBACK`): `*STEP, NLGEOM`, `*STATIC`, `*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE`
 *   and `*BOUNDARY, OP=NEW` retaining only strip rigid-body-mode supports for free elastic recovery.
 */
export function exportCalculixFormingDeck(spec: CalculixFormingDeckSpec): CalculixFormingDeckResult {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('exportCalculixFormingDeck: spec must be a non-null object');
  }
  if (!Number.isFinite(spec.thicknessMm) || !(spec.thicknessMm > 0)) {
    throw new RangeError(`exportCalculixFormingDeck: thicknessMm must be finite and > 0 (got ${spec.thicknessMm})`);
  }
  if (!Number.isFinite(spec.frictionMu) || spec.frictionMu < 0) {
    throw new RangeError(`exportCalculixFormingDeck: frictionMu must be finite and >= 0 (got ${spec.frictionMu})`);
  }
  if (!Array.isArray(spec.bodies) || spec.bodies.length === 0) {
    throw new RangeError('exportCalculixFormingDeck: bodies must be a non-empty array');
  }
  if (!Array.isArray(spec.surfaces) || spec.surfaces.length === 0) {
    throw new RangeError('exportCalculixFormingDeck: surfaces must be a non-empty array');
  }
  if (!Array.isArray(spec.contactPairs) || spec.contactPairs.length === 0) {
    throw new RangeError('exportCalculixFormingDeck: contactPairs must be a non-empty array');
  }
  if (!Array.isArray(spec.formingBoundaryConditions) || spec.formingBoundaryConditions.length === 0) {
    throw new RangeError('exportCalculixFormingDeck: formingBoundaryConditions must be a non-empty array');
  }

  const job = sanitizeIdentifier(spec.jobName, 'sheet_forming_springback');
  const matResolved = resolveSheetFormingMaterial(spec.material ?? 'dc04-mild-steel');
  const stripE = spec.elasticModulusMPa ?? matResolved.elasticModulusMPa;
  const stripNu = spec.poissonsRatio ?? matResolved.poissonsRatio;
  if (!Number.isFinite(stripE) || !(stripE > 0)) {
    throw new RangeError(`exportCalculixFormingDeck: elasticModulusMPa must be finite and > 0 (got ${stripE})`);
  }
  if (!Number.isFinite(stripNu) || !(stripNu > -1 && stripNu < 0.5)) {
    throw new RangeError(`exportCalculixFormingDeck: poissonsRatio must be finite in (-1, 0.5) (got ${stripNu})`);
  }

  const hardeningPoints: readonly PlasticHardeningPoint[] = spec.plasticCurve !== undefined
    ? validatePlasticCurvePoints(spec.plasticCurve, 'exportCalculixFormingDeck')
    : generateHollomonPlasticCurve(matResolved, spec.hardeningOptions);

  const formingStepCfg = formatStepParams(spec.formingStep);
  const springbackStepCfg = formatStepParams(spec.springbackStep);

  interface IndexedBody {
    readonly spec: CalculixFormingBodySpec;
    readonly cleanId: string;
    readonly nodeCount: number;
    readonly elementCount: number;
    readonly nodesPerElem: number;
    readonly nodeOffset: number;     // 1-based first node ID
    readonly elementOffset: number;  // 1-based first element ID
    readonly refNodeId?: number;     // 1-based rigid body reference node ID
  }

  const bodyMap = new Map<string, IndexedBody>();
  const indexedBodies: IndexedBody[] = [];
  let nextNodeId = 1;
  let nextElementId = 1;
  let hasDeformableStrip = false;
  let hasRigidOrToolBody = false;

  for (const body of spec.bodies) {
    if (!body || typeof body.id !== 'string' || body.id.trim().length === 0) {
      throw new RangeError('exportCalculixFormingDeck: each body must have a non-empty id');
    }
    if (bodyMap.has(body.id)) {
      throw new RangeError(`exportCalculixFormingDeck: duplicate body id "${body.id}"`);
    }
    const nodesPerElem = formingElementNodeCount(body.elementType);
    if (!nodesPerElem) {
      throw new RangeError(`exportCalculixFormingDeck: unsupported elementType "${body.elementType}" on body "${body.id}"`);
    }
    if (body.nodes.length < 3 || body.nodes.length % 3 !== 0) {
      throw new RangeError(`exportCalculixFormingDeck: body "${body.id}" nodes array must have positive length divisible by 3`);
    }
    const nodeCount = body.nodes.length / 3;
    for (let i = 0; i < body.nodes.length; i++) {
      if (!Number.isFinite(body.nodes[i])) {
        throw new RangeError(`exportCalculixFormingDeck: body "${body.id}" contains non-finite node coordinate at index ${i}`);
      }
    }
    if (body.elements.length < nodesPerElem || body.elements.length % nodesPerElem !== 0) {
      throw new RangeError(
        `exportCalculixFormingDeck: body "${body.id}" elements array length (${body.elements.length}) must be a positive multiple of ${nodesPerElem}`,
      );
    }
    const elementCount = body.elements.length / nodesPerElem;
    for (let i = 0; i < body.elements.length; i++) {
      const idx = body.elements[i];
      if (!Number.isInteger(idx) || idx < 0 || idx >= nodeCount) {
        throw new RangeError(
          `exportCalculixFormingDeck: body "${body.id}" element node index ${idx} out of bounds [0, ${nodeCount - 1}]`,
        );
      }
    }
    if (body.thicknessMm !== undefined && (!Number.isFinite(body.thicknessMm) || !(body.thicknessMm > 0))) {
      throw new RangeError(`exportCalculixFormingDeck: body "${body.id}" thicknessMm must be finite and > 0`);
    }
    if (body.refNodeMm !== undefined) {
      if (
        body.refNodeMm.length !== 3 ||
        !Number.isFinite(body.refNodeMm[0]) ||
        !Number.isFinite(body.refNodeMm[1]) ||
        !Number.isFinite(body.refNodeMm[2])
      ) {
        throw new RangeError(`exportCalculixFormingDeck: body "${body.id}" refNodeMm must contain 3 finite numbers`);
      }
    }

    const nodeOffset = nextNodeId;
    nextNodeId += nodeCount;
    let refNodeId: number | undefined;
    if (body.rigid) {
      refNodeId = nextNodeId;
      nextNodeId += 1;
    }
    const elementOffset = nextElementId;
    nextElementId += elementCount;

    if (body.role === 'strip' && !body.rigid) {
      hasDeformableStrip = true;
    } else {
      hasRigidOrToolBody = true;
    }

    const entry: IndexedBody = {
      spec: body,
      cleanId: sanitizeIdentifier(body.id, `BODY_${indexedBodies.length + 1}`).toUpperCase(),
      nodeCount,
      elementCount,
      nodesPerElem,
      nodeOffset,
      elementOffset,
      ...(refNodeId !== undefined ? { refNodeId } : {}),
    };
    bodyMap.set(body.id, entry);
    indexedBodies.push(entry);
  }

  if (!hasDeformableStrip) {
    throw new RangeError('exportCalculixFormingDeck: at least one deformable body with role="strip" is required');
  }

  // Validate surfaces
  interface IndexedSurface {
    readonly spec: CalculixFormingSurfaceSpec;
    readonly cleanName: string;
    readonly body: IndexedBody;
  }
  const surfaceMap = new Map<string, IndexedSurface>();
  const indexedSurfaces: IndexedSurface[] = [];
  for (const surf of spec.surfaces) {
    if (!surf || typeof surf.name !== 'string' || surf.name.trim().length === 0) {
      throw new RangeError('exportCalculixFormingDeck: each surface must have a non-empty name');
    }
    if (surfaceMap.has(surf.name)) {
      throw new RangeError(`exportCalculixFormingDeck: duplicate surface name "${surf.name}"`);
    }
    const body = bodyMap.get(surf.bodyId);
    if (!body) {
      throw new RangeError(`exportCalculixFormingDeck: surface "${surf.name}" references unknown body "${surf.bodyId}"`);
    }
    if (!Array.isArray(surf.elementIndices) || surf.elementIndices.length === 0) {
      throw new RangeError(`exportCalculixFormingDeck: surface "${surf.name}" must reference at least one element`);
    }
    if (typeof surf.faceLabel !== 'string' || surf.faceLabel.trim().length === 0) {
      throw new RangeError(`exportCalculixFormingDeck: surface "${surf.name}" must specify a non-empty faceLabel`);
    }
    for (const eIdx of surf.elementIndices) {
      if (!Number.isInteger(eIdx) || eIdx < 0 || eIdx >= body.elementCount) {
        throw new RangeError(
          `exportCalculixFormingDeck: surface "${surf.name}" element index ${eIdx} out of bounds [0, ${body.elementCount - 1}]`,
        );
      }
    }
    const entry: IndexedSurface = {
      spec: surf,
      cleanName: sanitizeIdentifier(surf.name, `SURF_${indexedSurfaces.length + 1}`).toUpperCase(),
      body,
    };
    surfaceMap.set(surf.name, entry);
    indexedSurfaces.push(entry);
  }

  // Validate contact pairs
  interface ResolvedContactPair {
    readonly interactionName: string;
    readonly master: IndexedSurface;
    readonly slave: IndexedSurface;
    readonly mu: number;
    readonly penalty: number;
    readonly contactType: 'SURFACE TO SURFACE' | 'NODE TO SURFACE';
    readonly selfContact: boolean;
  }
  const resolvedPairs: ResolvedContactPair[] = [];
  let hasSelfContact = false;
  for (let i = 0; i < spec.contactPairs.length; i++) {
    const pair = spec.contactPairs[i];
    const master = surfaceMap.get(pair.masterSurface);
    const slave = surfaceMap.get(pair.slaveSurface);
    if (!master) {
      throw new RangeError(`exportCalculixFormingDeck: contactPair[${i}] references unknown masterSurface "${pair.masterSurface}"`);
    }
    if (!slave) {
      throw new RangeError(`exportCalculixFormingDeck: contactPair[${i}] references unknown slaveSurface "${pair.slaveSurface}"`);
    }
    const mu = pair.frictionMu ?? spec.frictionMu;
    if (!Number.isFinite(mu) || mu < 0) {
      throw new RangeError(`exportCalculixFormingDeck: contactPair[${i}] frictionMu must be finite and >= 0 (got ${mu})`);
    }
    const penalty = pair.penaltyStiffness ?? 1e4;
    if (!Number.isFinite(penalty) || !(penalty > 0)) {
      throw new RangeError(`exportCalculixFormingDeck: contactPair[${i}] penaltyStiffness must be finite and > 0 (got ${penalty})`);
    }
    const selfContact = Boolean(
      pair.selfContact ||
      pair.masterSurface === pair.slaveSurface ||
      (master.body.spec.id === slave.body.spec.id && master.body.spec.role === 'strip'),
    );
    if (selfContact) hasSelfContact = true;
    resolvedPairs.push({
      interactionName: `INT_${sanitizeIdentifier(pair.name, `PAIR_${i + 1}`).toUpperCase()}`,
      master,
      slave,
      mu,
      penalty,
      contactType: pair.contactType ?? 'SURFACE TO SURFACE',
      selfContact,
    });
  }

  // Validate boundary conditions helper
  const validateBcs = (bcs: readonly CalculixFormingBoundarySpec[], label: string): void => {
    for (let i = 0; i < bcs.length; i++) {
      const bc = bcs[i];
      const body = bodyMap.get(bc.bodyId);
      if (!body) {
        throw new RangeError(`exportCalculixFormingDeck: ${label}[${i}] references unknown body "${bc.bodyId}"`);
      }
      const dofEnd = bc.dofEnd ?? bc.dofStart;
      if (
        !Number.isInteger(bc.dofStart) || bc.dofStart < 1 || bc.dofStart > 6 ||
        !Number.isInteger(dofEnd) || dofEnd < bc.dofStart || dofEnd > 6
      ) {
        throw new RangeError(`exportCalculixFormingDeck: ${label}[${i}] invalid DOF range [${bc.dofStart}, ${dofEnd}]`);
      }
      if (!Number.isFinite(bc.value)) {
        throw new RangeError(`exportCalculixFormingDeck: ${label}[${i}] value must be finite (got ${bc.value})`);
      }
      if (bc.nodeIndices !== undefined) {
        if (bc.nodeIndices.length === 0) {
          throw new RangeError(`exportCalculixFormingDeck: ${label}[${i}] nodeIndices cannot be empty`);
        }
        for (const nIdx of bc.nodeIndices) {
          if (!Number.isInteger(nIdx) || nIdx < 0 || nIdx >= body.nodeCount) {
            throw new RangeError(
              `exportCalculixFormingDeck: ${label}[${i}] nodeIndex ${nIdx} out of bounds [0, ${body.nodeCount - 1}]`,
            );
          }
        }
      }
    }
  };

  validateBcs(spec.formingBoundaryConditions, 'formingBoundaryConditions');
  if (spec.springbackSupportBoundaryConditions) {
    validateBcs(spec.springbackSupportBoundaryConditions, 'springbackSupportBoundaryConditions');
  }

  const warnings: string[] = [];
  const springbackBcs: CalculixFormingBoundarySpec[] = spec.springbackSupportBoundaryConditions
    ? [...spec.springbackSupportBoundaryConditions]
    : spec.formingBoundaryConditions.filter(bc => bc.retainInSpringback === true);

  if (springbackBcs.length === 0) {
    // Auto-pin the first node of the deformable strip in Step 2 to prevent unconstrained rigid-body modes
    const stripBody = indexedBodies.find(b => b.spec.role === 'strip' && !b.spec.rigid)!;
    springbackBcs.push({
      bodyId: stripBody.spec.id,
      nodeIndices: [0],
      dofStart: 1,
      dofEnd: 6,
      value: 0,
      retainInSpringback: true,
    });
    warnings.push('No explicit springbackSupportBoundaryConditions provided; auto-pinned strip node 0 (DOF 1-6) in Step 2 to suppress rigid-body modes.');
  }

  const emitBoundaryLines = (bcs: readonly CalculixFormingBoundarySpec[]): string[] => {
    const out: string[] = [];
    for (const bc of bcs) {
      const body = bodyMap.get(bc.bodyId)!;
      const dofEnd = bc.dofEnd ?? bc.dofStart;
      if (bc.nodeIndices !== undefined) {
        const sorted = [...bc.nodeIndices].sort((a, b) => a - b);
        for (const nIdx of sorted) {
          out.push(`${body.nodeOffset + nIdx}, ${bc.dofStart}, ${dofEnd}, ${fmtNum(bc.value)}`);
        }
      } else if (body.refNodeId !== undefined) {
        out.push(`${body.refNodeId}, ${bc.dofStart}, ${dofEnd}, ${fmtNum(bc.value)}`);
      } else {
        out.push(`N_${body.cleanId}, ${bc.dofStart}, ${dofEnd}, ${fmtNum(bc.value)}`);
      }
    }
    return out;
  };

  const matName = sanitizeIdentifier(matResolved.id, 'SHEET_MAT').toUpperCase();
  const lines: string[] = [];

  // Header with explicit mm-N-MPa unit contract
  lines.push('*HEADING');
  lines.push(`BaroCSS CAD-CAE Nonlinear Sheet-Metal Forming & Springback Deck — ${job}`);
  lines.push('** UNIT SYSTEM: mm-N-MPa (length=mm, force=N, stress=MPa, mass=tonne, time=s)');
  lines.push('** Generated deterministically by @barocss/cad-cae/solver-bridge');

  // Nodes & Rigid Body reference nodes
  for (const body of indexedBodies) {
    lines.push(`*NODE, NSET=N_${body.cleanId}`);
    for (let i = 0; i < body.nodeCount; i++) {
      const x = body.spec.nodes[i * 3];
      const y = body.spec.nodes[i * 3 + 1];
      const z = body.spec.nodes[i * 3 + 2];
      lines.push(`${body.nodeOffset + i}, ${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}`);
    }
    if (body.refNodeId !== undefined) {
      const ref = body.spec.refNodeMm ?? (() => {
        const bb = computePointsBbox(body.spec.nodes);
        return [0.5 * (bb[0] + bb[3]), 0.5 * (bb[1] + bb[4]), 0.5 * (bb[2] + bb[5])] as const;
      })();
      lines.push(`*NODE, NSET=REF_${body.cleanId}`);
      lines.push(`${body.refNodeId}, ${fmtNum(ref[0])}, ${fmtNum(ref[1])}, ${fmtNum(ref[2])}`);
    }
  }

  // Elements
  for (const body of indexedBodies) {
    lines.push(`*ELEMENT, TYPE=${body.spec.elementType}, ELSET=E_${body.cleanId}`);
    for (let e = 0; e < body.elementCount; e++) {
      const base = e * body.nodesPerElem;
      const conn: number[] = [];
      for (let k = 0; k < body.nodesPerElem; k++) {
        conn.push(body.nodeOffset + body.spec.elements[base + k]);
      }
      lines.push(`${body.elementOffset + e}, ${conn.join(', ')}`);
    }
  }

  // Materials
  lines.push(`*MATERIAL, NAME=${matName}`);
  lines.push('*ELASTIC');
  lines.push(`${fmtNum(stripE, 4)}, ${fmtNum(stripNu, 6)}`);
  lines.push('*PLASTIC');
  for (const pt of hardeningPoints) {
    lines.push(`${fmtNum(pt.stressMPa, 4)}, ${fmtNum(pt.plasticStrain, 6)}`);
  }

  if (hasRigidOrToolBody) {
    lines.push('*MATERIAL, NAME=TOOL_STEEL');
    lines.push('*ELASTIC');
    lines.push('210000, 0.3');
  }

  // Sections & Rigid Body constraints
  for (const body of indexedBodies) {
    const bodyMat = body.spec.role === 'strip' && !body.spec.rigid ? matName : 'TOOL_STEEL';
    if (isShellElementType(body.spec.elementType)) {
      const thk = body.spec.thicknessMm ?? spec.thicknessMm;
      lines.push(`*SHELL SECTION, ELSET=E_${body.cleanId}, MATERIAL=${bodyMat}`);
      lines.push(`${fmtNum(thk, 6)}`);
    } else {
      lines.push(`*SOLID SECTION, ELSET=E_${body.cleanId}, MATERIAL=${bodyMat}`);
    }
    if (body.refNodeId !== undefined) {
      lines.push(`*RIGID BODY, NSET=N_${body.cleanId}, REF NODE=${body.refNodeId}`);
    }
  }

  // Contact surfaces
  for (const surf of indexedSurfaces) {
    lines.push(`*SURFACE, TYPE=ELEMENT, NAME=${surf.cleanName}`);
    const sortedElems = [...surf.spec.elementIndices].sort((a, b) => a - b);
    for (const eIdx of sortedElems) {
      lines.push(`${surf.body.elementOffset + eIdx}, ${surf.spec.faceLabel.trim().toUpperCase()}`);
    }
  }

  // Surface interactions, friction & contact pairs
  for (const pair of resolvedPairs) {
    lines.push(`*SURFACE INTERACTION, NAME=${pair.interactionName}`);
    lines.push('*SURFACE BEHAVIOR, PRESSURE-OVERCLOSURE=LINEAR');
    lines.push(`${fmtSci(pair.penalty)}`);
    lines.push('*FRICTION');
    lines.push(`${fmtNum(pair.mu, 6)}`);
    lines.push(`*CONTACT PAIR, INTERACTION=${pair.interactionName}, TYPE=${pair.contactType}`);
    lines.push(`${pair.slave.cleanName}, ${pair.master.cleanName}`);
  }

  // Step 1: Forming / Loading
  lines.push('** ============================================================================');
  lines.push('** STEP 1: FORMING / LOADING');
  lines.push('** ============================================================================');
  lines.push(`*STEP, NLGEOM, INC=${formingStepCfg.maxIncrements}`);
  lines.push('*STATIC');
  lines.push(
    `${fmtNum(formingStepCfg.initInc, 6)}, ${fmtNum(formingStepCfg.totalTime, 6)}, ${fmtSci(formingStepCfg.minInc)}, ${fmtNum(formingStepCfg.maxIncStep, 6)}`,
  );
  lines.push('*BOUNDARY');
  lines.push(...emitBoundaryLines(spec.formingBoundaryConditions));
  lines.push('*NODE FILE');
  lines.push('U');
  lines.push('*EL FILE');
  lines.push('S, PEEQ');
  lines.push('*CONTACT FILE');
  lines.push('CDIS, CSTR');
  lines.push('*END STEP');

  // Step 2: Unloading / Springback
  lines.push('** ============================================================================');
  lines.push('** STEP 2: UNLOADING / SPRINGBACK');
  lines.push('** ============================================================================');
  lines.push(`*STEP, NLGEOM, INC=${springbackStepCfg.maxIncrements}`);
  lines.push('*STATIC');
  lines.push(
    `${fmtNum(springbackStepCfg.initInc, 6)}, ${fmtNum(springbackStepCfg.totalTime, 6)}, ${fmtSci(springbackStepCfg.minInc)}, ${fmtNum(springbackStepCfg.maxIncStep, 6)}`,
  );
  lines.push('*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE');
  for (const pair of resolvedPairs) {
    lines.push(`${pair.slave.cleanName}, ${pair.master.cleanName}`);
  }
  lines.push('*BOUNDARY, OP=NEW');
  lines.push(...emitBoundaryLines(springbackBcs));
  lines.push('*NODE FILE');
  lines.push('U');
  lines.push('*EL FILE');
  lines.push('S, PEEQ');
  lines.push('*END STEP');

  const totalNodes = nextNodeId - 1;
  const totalElements = nextElementId - 1;
  const lastHardening = hardeningPoints[hardeningPoints.length - 1];

  return {
    deckText: lines.join('\n') + '\n',
    stepCount: 2,
    materialName: matResolved.name,
    hardeningPoints,
    contactPairCount: resolvedPairs.length,
    hasSelfContact,
    unitSystem: 'mm-N-MPa',
    diagnostics: {
      nodeCount: totalNodes,
      elementCount: totalElements,
      bodyCount: indexedBodies.length,
      thicknessMm: spec.thicknessMm,
      frictionMu: spec.frictionMu,
      maxPlasticStrain: lastHardening.plasticStrain,
      yieldStrengthMPa: hardeningPoints[0].stressMPa,
      peakHardeningStressMPa: lastHardening.stressMPa,
      stepNames: ['FORMING', 'SPRINGBACK'],
      warnings,
    },
  };
}

function buildQuadGridShell(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zVal: number,
  nx: number,
  ny: number,
): { readonly nodes: number[]; readonly elements: number[] } {
  const nodes: number[] = [];
  for (let iy = 0; iy <= ny; iy++) {
    const y = yMin + ((yMax - yMin) * iy) / ny;
    for (let ix = 0; ix <= nx; ix++) {
      const x = xMin + ((xMax - xMin) * ix) / nx;
      nodes.push(x, y, zVal);
    }
  }
  const elements: number[] = [];
  const stride = nx + 1;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const n0 = iy * stride + ix;
      const n1 = n0 + 1;
      const n2 = n1 + stride;
      const n3 = n0 + stride;
      elements.push(n0, n1, n2, n3);
    }
  }
  return { nodes, elements };
}

/**
 * Builds a ready-to-export `CalculixFormingDeckSpec` for the seesaw bending die
 * (forming punch + left/right rockers + deformable sheet strip S4R shell mesh +
 * tool-strip sliding contact + optional strip ring-closure self-contact).
 */
export function buildSeesawFormingCalculixJob(
  options: SeesawFormingCalculixOptions = {},
): CalculixFormingDeckSpec {
  const stripLengthMm = options.stripLengthMm ?? 120;
  const stripWidthMm = options.stripWidthMm ?? 20;
  const thicknessMm = options.thicknessMm ?? 1.5;
  const nx = options.stripSegmentsLength ?? 24;
  const ny = options.stripSegmentsWidth ?? 4;
  const punchStrokeMm = options.punchStrokeMm ?? 16;
  const rockerSwingDeg = options.rockerSwingDeg ?? 28;
  const frictionMu = options.frictionMu ?? 0.12;
  const enableSelfContact = options.enableSelfContact ?? true;
  const punchRadiusMm = options.punchRadiusMm ?? 8;
  const rockerSpanMm = options.rockerSpanMm ?? 70;
  const hardeningPointCount = options.hardeningPointCount ?? 12;

  if (!Number.isFinite(stripLengthMm) || !(stripLengthMm > 0)) {
    throw new RangeError(`buildSeesawFormingCalculixJob: stripLengthMm must be finite and > 0 (got ${stripLengthMm})`);
  }
  if (!Number.isFinite(stripWidthMm) || !(stripWidthMm > 0)) {
    throw new RangeError(`buildSeesawFormingCalculixJob: stripWidthMm must be finite and > 0 (got ${stripWidthMm})`);
  }
  if (!Number.isFinite(thicknessMm) || !(thicknessMm > 0)) {
    throw new RangeError(`buildSeesawFormingCalculixJob: thicknessMm must be finite and > 0 (got ${thicknessMm})`);
  }
  if (!Number.isInteger(nx) || nx < 4) {
    throw new RangeError(`buildSeesawFormingCalculixJob: stripSegmentsLength must be an integer >= 4 (got ${nx})`);
  }
  if (!Number.isInteger(ny) || ny < 1) {
    throw new RangeError(`buildSeesawFormingCalculixJob: stripSegmentsWidth must be an integer >= 1 (got ${ny})`);
  }
  if (!Number.isFinite(punchStrokeMm) || !(punchStrokeMm > 0)) {
    throw new RangeError(`buildSeesawFormingCalculixJob: punchStrokeMm must be finite and > 0 (got ${punchStrokeMm})`);
  }
  if (!Number.isFinite(rockerSwingDeg) || rockerSwingDeg < 0 || rockerSwingDeg > 90) {
    throw new RangeError(`buildSeesawFormingCalculixJob: rockerSwingDeg must be finite in [0, 90] (got ${rockerSwingDeg})`);
  }
  if (!Number.isFinite(frictionMu) || frictionMu < 0) {
    throw new RangeError(`buildSeesawFormingCalculixJob: frictionMu must be finite and >= 0 (got ${frictionMu})`);
  }
  if (!Number.isFinite(punchRadiusMm) || !(punchRadiusMm > 0)) {
    throw new RangeError(`buildSeesawFormingCalculixJob: punchRadiusMm must be finite and > 0 (got ${punchRadiusMm})`);
  }
  if (!Number.isFinite(rockerSpanMm) || !(rockerSpanMm > 0)) {
    throw new RangeError(`buildSeesawFormingCalculixJob: rockerSpanMm must be finite and > 0 (got ${rockerSpanMm})`);
  }

  const halfL = 0.5 * stripLengthMm;
  const halfW = 0.5 * stripWidthMm;
  const halfT = 0.5 * thicknessMm;

  // 1. Deformable sheet strip (S4R shell mid-surface at Z = 0)
  const stripMesh = buildQuadGridShell(-halfL, halfL, -halfW, halfW, 0, nx, ny);
  const stripElemCount = nx * ny;
  const allStripElems = Array.from({ length: stripElemCount }, (_, i) => i);

  // 2. Rigid punch contact pad just above strip top surface
  const punchMesh = buildQuadGridShell(-punchRadiusMm, punchRadiusMm, -halfW - 2, halfW + 2, halfT + 0.05, 4, 2);
  const punchElems = Array.from({ length: 8 }, (_, i) => i);

  // 3. Left & right rigid seesaw rockers below strip bottom surface
  const rockerHalfW = Math.max(8, 0.22 * stripLengthMm);
  const rockerCenterX = 0.5 * rockerSpanMm;
  const rockerLeftMesh = buildQuadGridShell(
    -rockerCenterX - rockerHalfW * 0.5,
    -rockerCenterX + rockerHalfW * 0.5,
    -halfW - 2,
    halfW + 2,
    -halfT - 0.05,
    4,
    2,
  );
  const rockerRightMesh = buildQuadGridShell(
    rockerCenterX - rockerHalfW * 0.5,
    rockerCenterX + rockerHalfW * 0.5,
    -halfW - 2,
    halfW + 2,
    -halfT - 0.05,
    4,
    2,
  );
  const rockerElems = Array.from({ length: 8 }, (_, i) => i);

  // Center node index on the strip for rigid-body-mode stabilization
  const centerIx = Math.floor(nx / 2);
  const centerIy = Math.floor(ny / 2);
  const centerNodeIdx = centerIy * (nx + 1) + centerIx;

  const surfaces: CalculixFormingSurfaceSpec[] = [
    { name: 'SURF_PUNCH_BOTTOM', bodyId: 'punch', elementIndices: punchElems, faceLabel: 'SNEG' },
    { name: 'SURF_ROCKER_LEFT_TOP', bodyId: 'rocker_left', elementIndices: rockerElems, faceLabel: 'SPOS' },
    { name: 'SURF_ROCKER_RIGHT_TOP', bodyId: 'rocker_right', elementIndices: rockerElems, faceLabel: 'SPOS' },
    { name: 'SURF_STRIP_TOP', bodyId: 'strip', elementIndices: allStripElems, faceLabel: 'SPOS' },
    { name: 'SURF_STRIP_BOTTOM', bodyId: 'strip', elementIndices: allStripElems, faceLabel: 'SNEG' },
  ];

  const contactPairs: CalculixFormingContactPairSpec[] = [
    { name: 'PUNCH_STRIP', masterSurface: 'SURF_PUNCH_BOTTOM', slaveSurface: 'SURF_STRIP_TOP', frictionMu },
    { name: 'ROCKER_L_STRIP', masterSurface: 'SURF_ROCKER_LEFT_TOP', slaveSurface: 'SURF_STRIP_BOTTOM', frictionMu },
    { name: 'ROCKER_R_STRIP', masterSurface: 'SURF_ROCKER_RIGHT_TOP', slaveSurface: 'SURF_STRIP_BOTTOM', frictionMu },
  ];

  if (enableSelfContact) {
    const tipCols = Math.max(1, Math.min(4, Math.floor(nx / 6)));
    const leftTipElems: number[] = [];
    const rightTipElems: number[] = [];
    for (let iy = 0; iy < ny; iy++) {
      for (let c = 0; c < tipCols; c++) {
        leftTipElems.push(iy * nx + c);
        rightTipElems.push(iy * nx + (nx - 1 - c));
      }
    }
    surfaces.push(
      { name: 'SURF_STRIP_LEFT_TIP', bodyId: 'strip', elementIndices: leftTipElems, faceLabel: 'SPOS' },
      { name: 'SURF_STRIP_RIGHT_TIP', bodyId: 'strip', elementIndices: rightTipElems, faceLabel: 'SPOS' },
    );
    contactPairs.push({
      name: 'STRIP_SELF_CONTACT',
      masterSurface: 'SURF_STRIP_LEFT_TIP',
      slaveSurface: 'SURF_STRIP_RIGHT_TIP',
      frictionMu,
      selfContact: true,
    });
  }

  const rockerSwingRad = (rockerSwingDeg * Math.PI) / 180;

  return {
    jobName: options.jobName ?? 'seesaw_die_forming_springback',
    thicknessMm,
    material: options.material ?? 'dc04-mild-steel',
    hardeningOptions: { pointCount: hardeningPointCount },
    frictionMu,
    bodies: [
      {
        id: 'strip',
        role: 'strip',
        rigid: false,
        elementType: 'S4R',
        nodes: stripMesh.nodes,
        elements: stripMesh.elements,
        thicknessMm,
      },
      {
        id: 'punch',
        role: 'punch',
        rigid: true,
        elementType: 'S4R',
        nodes: punchMesh.nodes,
        elements: punchMesh.elements,
        thicknessMm: 2.0,
        refNodeMm: [0, 0, halfT + punchRadiusMm],
      },
      {
        id: 'rocker_left',
        role: 'rocker',
        rigid: true,
        elementType: 'S4R',
        nodes: rockerLeftMesh.nodes,
        elements: rockerLeftMesh.elements,
        thicknessMm: 2.0,
        refNodeMm: [-rockerCenterX, 0, -halfT - 6],
      },
      {
        id: 'rocker_right',
        role: 'rocker',
        rigid: true,
        elementType: 'S4R',
        nodes: rockerRightMesh.nodes,
        elements: rockerRightMesh.elements,
        thicknessMm: 2.0,
        refNodeMm: [rockerCenterX, 0, -halfT - 6],
      },
    ],
    surfaces,
    contactPairs,
    formingBoundaryConditions: [
      // Punch downward stroke along -Z (DOF 3), lock other 5 DOFs
      { bodyId: 'punch', dofStart: 1, dofEnd: 2, value: 0 },
      { bodyId: 'punch', dofStart: 3, dofEnd: 3, value: -punchStrokeMm },
      { bodyId: 'punch', dofStart: 4, dofEnd: 6, value: 0 },
      // Left rocker rotates inward (+Ry, DOF 5)
      { bodyId: 'rocker_left', dofStart: 1, dofEnd: 4, value: 0 },
      { bodyId: 'rocker_left', dofStart: 5, dofEnd: 5, value: rockerSwingRad },
      { bodyId: 'rocker_left', dofStart: 6, dofEnd: 6, value: 0 },
      // Right rocker rotates inward (-Ry, DOF 5)
      { bodyId: 'rocker_right', dofStart: 1, dofEnd: 4, value: 0 },
      { bodyId: 'rocker_right', dofStart: 5, dofEnd: 5, value: -rockerSwingRad },
      { bodyId: 'rocker_right', dofStart: 6, dofEnd: 6, value: 0 },
      // Strip center rigid-body-mode lateral stabilization during forming
      { bodyId: 'strip', nodeIndices: [centerNodeIdx], dofStart: 1, dofEnd: 2, value: 0, retainInSpringback: true },
    ],
    springbackSupportBoundaryConditions: [
      // Pin strip center node (DOFs 1..6) in Step 2 so both wings recover freely without rigid-body motion
      { bodyId: 'strip', nodeIndices: [centerNodeIdx], dofStart: 1, dofEnd: 6, value: 0, retainInSpringback: true },
    ],
  };
}
