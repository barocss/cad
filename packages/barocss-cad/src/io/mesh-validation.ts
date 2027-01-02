// Post-tessellation mesh export validation report (#4069).
// Validates exported triangle meshes (STL & GLB) independently of B-rep checkBrep:
// open boundary edges, non-manifold edges, inverted/inconsistent normals, and degenerate triangles.
// Pure TypeScript, zero external dependencies (browser / Worker / Node safe).

import { KernelError, type KernelDiagnostic } from '../core/barocss-error.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { computeExportSha256 } from './export-determinism.js';

export type MeshExportFormat = 'stl' | 'glb';
export type MeshValidationMode = 'refuse' | 'warn' | 'off';

export type MeshValidationIssueCode =
  | 'MESH_EMPTY'
  | 'MESH_INVALID_FORMAT'
  | 'MESH_INVALID_INDEX'
  | 'MESH_NON_FINITE_COORDINATE'
  | 'MESH_OPEN_BOUNDARY_EDGES'
  | 'MESH_NON_MANIFOLD_EDGES'
  | 'MESH_INVERTED_NORMALS'
  | 'MESH_DEGENERATE_TRIANGLES';

export interface MeshValidationIssue {
  readonly code: MeshValidationIssueCode;
  readonly severity: 'error' | 'warning';
  readonly metric: 'format' | 'triangles' | 'coordinates' | 'openBoundaryEdges' | 'nonManifoldEdges' | 'invertedNormals' | 'degenerateTriangles';
  readonly count: number;
  readonly message: string;
}

export interface MeshValidationMetrics {
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly weldedVertexCount: number;
  readonly edgeCount: number;
  readonly componentCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly inconsistentWindingEdgeCount: number;
  readonly storedNormalMismatchCount: number;
  readonly globallyInvertedComponentCount: number;
  readonly invertedNormalCount: number;
  readonly degenerateTriangleCount: number;
  readonly signedVolume?: number;
}

export interface MeshValidationReport {
  readonly schema: 'barocss-mesh-export-validation';
  readonly version: 1;
  readonly format: MeshExportFormat;
  readonly policy: MeshValidationMode;
  readonly ok: boolean;
  readonly status: 'passed' | 'warning' | 'failed' | 'skipped';
  readonly isManifold: boolean;
  readonly isWatertight: boolean;
  readonly hasConsistentNormals: boolean;
  readonly hasNoDegenerateTriangles: boolean;
  readonly metrics: MeshValidationMetrics;
  readonly issues: readonly MeshValidationIssue[];
  readonly sha256?: string;
}

export interface MeshValidationOptions {
  /** Target export format for policy defaults and report metadata (default: `'stl'`). */
  readonly format?: MeshExportFormat;
  /** Failure policy: `'refuse'` (strict error), `'warn'` (non-blocking warning), or `'off'` (skip). */
  readonly policy?: MeshValidationMode;
  /**
   * Spatial vertex welding tolerance in mesh coordinate units.
   * `0` (default) welds exact coordinate matches (with `-0` canonicalized to `0`).
   */
  readonly weldTolerance?: number;
  /** Minimum non-degenerate triangle area in mesh units² (default: `1e-12` for mm / STL, `1e-18` for m / GLB). */
  readonly areaTolerance?: number;
  /** Minimum absolute signed volume for globally-inverted closed-shell detection (default: `1e-9` mm³ / `1e-18` m³). */
  readonly signedVolumeTolerance?: number;
  /** Optional per-triangle stored facet normals (`3 * triangleCount`), e.g. from binary STL. */
  readonly facetNormals?: ArrayLike<number>;
  /** Optional per-vertex stored normals (`3 * vertexCount`), e.g. from GLB NORMAL attribute. */
  readonly vertexNormals?: ArrayLike<number>;
  /** Optional SHA-256 digest of the exported payload to bind into the validation report. */
  readonly sha256?: string;
}

/**
 * Default per-format mesh validation policy:
 * - `stl`: `'refuse'` — 3D printing & manufacturing slicers require watertight, manifold, consistently wound meshes without degenerate triangles.
 * - `glb`: `'warn'` — display/visualization exports attach full mesh diagnostics and warn on defects without blocking visual preview.
 */
export const DEFAULT_MESH_EXPORT_VALIDATION_POLICY: Readonly<Record<MeshExportFormat, Exclude<MeshValidationMode, 'off'>>> = Object.freeze({
  stl: 'refuse',
  glb: 'warn',
});

export class MeshExportValidationError extends KernelError {
  readonly diagnosticCode: MeshValidationIssueCode;
  readonly diagnostic: KernelDiagnostic;
  readonly report: MeshValidationReport;

  constructor(code: MeshValidationIssueCode, message: string, report: MeshValidationReport) {
    const tagged = message.includes(`[${code}]`) ? message : `[${code}] ${message}`;
    const diagnostic: KernelDiagnostic = { diagnosticCode: code };
    super(tagged, {
      code: code === 'MESH_INVALID_FORMAT' || code === 'MESH_INVALID_INDEX' ? 'INPUT' : 'GEOMETRY',
      details: { diagnostic, report },
    });
    this.name = 'MeshExportValidationError';
    this.diagnosticCode = code;
    this.diagnostic = diagnostic;
    this.report = report;
  }
}

function emptyMetrics(vertexCount = 0): MeshValidationMetrics {
  return {
    triangleCount: 0,
    vertexCount,
    weldedVertexCount: 0,
    edgeCount: 0,
    componentCount: 0,
    openBoundaryEdgeCount: 0,
    nonManifoldEdgeCount: 0,
    inconsistentWindingEdgeCount: 0,
    storedNormalMismatchCount: 0,
    globallyInvertedComponentCount: 0,
    invertedNormalCount: 0,
    degenerateTriangleCount: 0,
  };
}

function buildSkippedReport(format: MeshExportFormat, sha256?: string): MeshValidationReport {
  return {
    schema: 'barocss-mesh-export-validation',
    version: 1,
    format,
    policy: 'off',
    ok: true,
    status: 'skipped',
    isManifold: false,
    isWatertight: false,
    hasConsistentNormals: false,
    hasNoDegenerateTriangles: false,
    metrics: emptyMetrics(0),
    issues: [],
    ...(sha256 ? { sha256 } : {}),
  };
}

function makeIssues(
  metrics: MeshValidationMetrics,
  policy: Exclude<MeshValidationMode, 'off'>,
  extra: { readonly invalidFormat?: string; readonly invalidIndexCount?: number; readonly nonFiniteCount?: number } = {},
): MeshValidationIssue[] {
  const severity: 'error' | 'warning' = policy === 'warn' ? 'warning' : 'error';
  const issues: MeshValidationIssue[] = [];
  if (extra.invalidFormat) {
    issues.push({
      code: 'MESH_INVALID_FORMAT',
      severity,
      metric: 'format',
      count: 1,
      message: extra.invalidFormat,
    });
    return issues;
  }
  if (metrics.triangleCount === 0) {
    issues.push({
      code: 'MESH_EMPTY',
      severity,
      metric: 'triangles',
      count: 0,
      message: 'Exported mesh contains zero triangles.',
    });
    return issues;
  }
  if ((extra.invalidIndexCount ?? 0) > 0) {
    issues.push({
      code: 'MESH_INVALID_INDEX',
      severity,
      metric: 'triangles',
      count: extra.invalidIndexCount!,
      message: `Exported mesh contains ${extra.invalidIndexCount} out-of-range vertex index reference(s).`,
    });
  }
  if ((extra.nonFiniteCount ?? 0) > 0) {
    issues.push({
      code: 'MESH_NON_FINITE_COORDINATE',
      severity,
      metric: 'coordinates',
      count: extra.nonFiniteCount!,
      message: `Exported mesh contains ${extra.nonFiniteCount} non-finite vertex coordinate(s).`,
    });
  }
  if (metrics.nonManifoldEdgeCount > 0) {
    issues.push({
      code: 'MESH_NON_MANIFOLD_EDGES',
      severity,
      metric: 'nonManifoldEdges',
      count: metrics.nonManifoldEdgeCount,
      message: `Exported mesh has ${metrics.nonManifoldEdgeCount} non-manifold edge(s) shared by more than two triangles.`,
    });
  }
  if (metrics.openBoundaryEdgeCount > 0) {
    issues.push({
      code: 'MESH_OPEN_BOUNDARY_EDGES',
      severity,
      metric: 'openBoundaryEdges',
      count: metrics.openBoundaryEdgeCount,
      message: `Exported mesh is not watertight: ${metrics.openBoundaryEdgeCount} open boundary edge(s) detected.`,
    });
  }
  if (metrics.invertedNormalCount > 0) {
    const parts: string[] = [];
    if (metrics.inconsistentWindingEdgeCount > 0) {
      parts.push(`${metrics.inconsistentWindingEdgeCount} inconsistent-winding shared edge(s)`);
    }
    if (metrics.storedNormalMismatchCount > 0) {
      parts.push(`${metrics.storedNormalMismatchCount} triangle(s) with stored normal opposing winding`);
    }
    if (metrics.globallyInvertedComponentCount > 0) {
      parts.push(`${metrics.globallyInvertedComponentCount} closed shell component(s) with inward-facing normals (negative signed volume)`);
    }
    issues.push({
      code: 'MESH_INVERTED_NORMALS',
      severity,
      metric: 'invertedNormals',
      count: metrics.invertedNormalCount,
      message: `Exported mesh has inverted or inconsistent normals: ${parts.join(', ')}.`,
    });
  }
  if (metrics.degenerateTriangleCount > 0) {
    issues.push({
      code: 'MESH_DEGENERATE_TRIANGLES',
      severity,
      metric: 'degenerateTriangles',
      count: metrics.degenerateTriangleCount,
      message: `Exported mesh contains ${metrics.degenerateTriangleCount} degenerate (zero-area or collapsed) triangle(s).`,
    });
  }
  return issues;
}

function finalizeReport(
  format: MeshExportFormat,
  policy: Exclude<MeshValidationMode, 'off'>,
  metrics: MeshValidationMetrics,
  extra: { readonly invalidFormat?: string; readonly invalidIndexCount?: number; readonly nonFiniteCount?: number; readonly sha256?: string } = {},
): MeshValidationReport {
  const issues = makeIssues(metrics, policy, extra);
  const hasTopologyData = !extra.invalidFormat && metrics.triangleCount > 0 && (extra.invalidIndexCount ?? 0) === 0 && (extra.nonFiniteCount ?? 0) === 0;
  const ok = issues.length === 0;
  return {
    schema: 'barocss-mesh-export-validation',
    version: 1,
    format,
    policy,
    ok,
    status: ok ? 'passed' : policy === 'warn' ? 'warning' : 'failed',
    isManifold: hasTopologyData && metrics.nonManifoldEdgeCount === 0,
    isWatertight: hasTopologyData && metrics.openBoundaryEdgeCount === 0 && metrics.nonManifoldEdgeCount === 0,
    hasConsistentNormals: hasTopologyData && metrics.invertedNormalCount === 0,
    hasNoDegenerateTriangles: !extra.invalidFormat && metrics.degenerateTriangleCount === 0,
    metrics,
    issues,
    ...(extra.sha256 ? { sha256: extra.sha256 } : {}),
  };
}

interface EdgeRecord {
  uses: number;
  dirSum: number;
  v0: number;
}

/**
 * Validate a triangle mesh (`positions`, `indices`) for post-tessellation export integrity:
 * manifoldness, watertightness, winding/normal consistency, and degenerate triangles.
 */
export function validateExportMesh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: MeshValidationOptions = {},
): MeshValidationReport {
  const format: MeshExportFormat = options.format ?? 'stl';
  const policy: MeshValidationMode = options.policy ?? DEFAULT_MESH_EXPORT_VALIDATION_POLICY[format];
  if (policy === 'off') return buildSkippedReport(format, options.sha256);

  const weldTol = options.weldTolerance ?? 0;
  const areaTol = options.areaTolerance ?? (format === 'glb' ? 1e-18 : 1e-12);
  const volTol = options.signedVolumeTolerance ?? (format === 'glb' ? 1e-18 : 1e-9);
  const vertexCount = Math.floor(positions.length / 3);
  const triangleCount = Math.floor(indices.length / 3);

  if (triangleCount === 0 || vertexCount < 3) {
    return finalizeReport(format, policy, emptyMetrics(vertexCount), { sha256: options.sha256 });
  }

  let nonFiniteCount = 0;
  const weldedIdOfVertex = new Int32Array(vertexCount);
  const weldMap = weldTol > 0 ? null : new Map<string, number>();
  const spatialIndex = weldTol > 0 ? new SpatialVertexIndex27(weldTol) : null;
  const weldedCoords: number[] = [];
  let weldedVertexCount = 0;

  for (let v = 0; v < vertexCount; v++) {
    const rawX = positions[v * 3];
    const rawY = positions[v * 3 + 1];
    const rawZ = positions[v * 3 + 2];
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawZ)) {
      nonFiniteCount++;
      weldedIdOfVertex[v] = -1;
      continue;
    }
    const x = rawX === 0 ? 0 : rawX;
    const y = rawY === 0 ? 0 : rawY;
    const z = rawZ === 0 ? 0 : rawZ;
    let id: number;
    if (spatialIndex) {
      id = spatialIndex.getOrInsert(x, y, z);
      if (id === weldedVertexCount) {
        weldedVertexCount++;
        weldedCoords.push(x, y, z);
      }
    } else {
      const key = `${x},${y},${z}`;
      const existing = weldMap!.get(key);
      if (existing === undefined) {
        id = weldedVertexCount++;
        weldMap!.set(key, id);
        weldedCoords.push(x, y, z);
      } else {
        id = existing;
      }
    }
    weldedIdOfVertex[v] = id;
  }

  // Union-Find over welded vertices for connected components.
  const parent = new Int32Array(weldedVertexCount);
  for (let i = 0; i < weldedVertexCount; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  let invalidIndexCount = 0;
  let degenerateTriangleCount = 0;
  let storedNormalMismatchCount = 0;
  const edges = new Map<string, EdgeRecord>();
  const validTris: Array<{ v0: number; v1: number; v2: number }> = [];
  const facetNormals = options.facetNormals;
  const vertexNormals = options.vertexNormals;

  for (let t = 0; t < triangleCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    if (
      !Number.isInteger(i0) || !Number.isInteger(i1) || !Number.isInteger(i2)
      || i0 < 0 || i0 >= vertexCount
      || i1 < 0 || i1 >= vertexCount
      || i2 < 0 || i2 >= vertexCount
    ) {
      invalidIndexCount++;
      continue;
    }
    const v0 = weldedIdOfVertex[i0];
    const v1 = weldedIdOfVertex[i1];
    const v2 = weldedIdOfVertex[i2];
    if (v0 < 0 || v1 < 0 || v2 < 0) {
      continue;
    }
    if (v0 === v1 || v1 === v2 || v2 === v0) {
      degenerateTriangleCount++;
      continue;
    }

    const ax = weldedCoords[v0 * 3];
    const ay = weldedCoords[v0 * 3 + 1];
    const az = weldedCoords[v0 * 3 + 2];
    const bx = weldedCoords[v1 * 3];
    const by = weldedCoords[v1 * 3 + 1];
    const bz = weldedCoords[v1 * 3 + 2];
    const cx = weldedCoords[v2 * 3];
    const cy = weldedCoords[v2 * 3 + 1];
    const cz = weldedCoords[v2 * 3 + 2];

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const twiceArea = Math.hypot(nx, ny, nz);
    const area = 0.5 * twiceArea;
    if (!Number.isFinite(area) || area <= areaTol) {
      degenerateTriangleCount++;
      continue;
    }

    const gnx = nx / twiceArea;
    const gny = ny / twiceArea;
    const gnz = nz / twiceArea;

    if (facetNormals && facetNormals.length >= (t + 1) * 3) {
      const fnx = facetNormals[t * 3];
      const fny = facetNormals[t * 3 + 1];
      const fnz = facetNormals[t * 3 + 2];
      if (Number.isFinite(fnx) && Number.isFinite(fny) && Number.isFinite(fnz)) {
        const flen = Math.hypot(fnx, fny, fnz);
        if (flen > 1e-6 && (fnx * gnx + fny * gny + fnz * gnz) / flen < -1e-4) {
          storedNormalMismatchCount++;
        }
      }
    } else if (vertexNormals && vertexNormals.length >= vertexCount * 3) {
      const vnx = vertexNormals[i0 * 3] + vertexNormals[i1 * 3] + vertexNormals[i2 * 3];
      const vny = vertexNormals[i0 * 3 + 1] + vertexNormals[i1 * 3 + 1] + vertexNormals[i2 * 3 + 1];
      const vnz = vertexNormals[i0 * 3 + 2] + vertexNormals[i1 * 3 + 2] + vertexNormals[i2 * 3 + 2];
      if (Number.isFinite(vnx) && Number.isFinite(vny) && Number.isFinite(vnz)) {
        const vlen = Math.hypot(vnx, vny, vnz);
        if (vlen > 1e-6 && (vnx * gnx + vny * gny + vnz * gnz) / vlen < -1e-4) {
          storedNormalMismatchCount++;
        }
      }
    }

    union(v0, v1);
    union(v1, v2);
    validTris.push({ v0, v1, v2 });

    const triEdges: readonly [number, number][] = [[v0, v1], [v1, v2], [v2, v0]];
    for (let e = 0; e < 3; e++) {
      const a = triEdges[e][0];
      const b = triEdges[e][1];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}:${hi}`;
      let rec = edges.get(key);
      if (!rec) {
        rec = { uses: 0, dirSum: 0, v0: lo };
        edges.set(key, rec);
      }
      rec.uses++;
      rec.dirSum += a < b ? 1 : -1;
    }
  }

  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let inconsistentWindingEdgeCount = 0;

  interface ComponentStats {
    openEdges: number;
    nonManifoldEdges: number;
    inconsistentEdges: number;
    originX: number;
    originY: number;
    originZ: number;
    hasOrigin: boolean;
    signedVolume6: number;
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
    sampleX: number;
    sampleY: number;
    sampleZ: number;
    hasSample: boolean;
    tris: Array<{ v0: number; v1: number; v2: number }>;
  }
  const components = new Map<number, ComponentStats>();
  const getComponent = (root: number): ComponentStats => {
    let c = components.get(root);
    if (!c) {
      c = {
        openEdges: 0,
        nonManifoldEdges: 0,
        inconsistentEdges: 0,
        originX: 0,
        originY: 0,
        originZ: 0,
        hasOrigin: false,
        signedVolume6: 0,
        minX: Infinity,
        minY: Infinity,
        minZ: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        maxZ: -Infinity,
        sampleX: 0,
        sampleY: 0,
        sampleZ: 0,
        hasSample: false,
        tris: [],
      };
      components.set(root, c);
    }
    return c;
  };

  for (const edge of edges.values()) {
    const comp = getComponent(find(edge.v0));
    if (edge.uses === 1) {
      openBoundaryEdgeCount++;
      comp.openEdges++;
    } else if (edge.uses > 2) {
      nonManifoldEdgeCount++;
      comp.nonManifoldEdges++;
    } else if (edge.dirSum !== 0) {
      inconsistentWindingEdgeCount++;
      comp.inconsistentEdges++;
    }
  }

  for (const tri of validTris) {
    const comp = getComponent(find(tri.v0));
    const ax0 = weldedCoords[tri.v0 * 3];
    const ay0 = weldedCoords[tri.v0 * 3 + 1];
    const az0 = weldedCoords[tri.v0 * 3 + 2];
    const bx0 = weldedCoords[tri.v1 * 3];
    const by0 = weldedCoords[tri.v1 * 3 + 1];
    const bz0 = weldedCoords[tri.v1 * 3 + 2];
    const cx0 = weldedCoords[tri.v2 * 3];
    const cy0 = weldedCoords[tri.v2 * 3 + 1];
    const cz0 = weldedCoords[tri.v2 * 3 + 2];
    if (!comp.hasOrigin) {
      comp.originX = ax0;
      comp.originY = ay0;
      comp.originZ = az0;
      comp.hasOrigin = true;
    }
    if (!comp.hasSample) {
      comp.sampleX = (ax0 + bx0 + cx0) / 3;
      comp.sampleY = (ay0 + by0 + cy0) / 3;
      comp.sampleZ = (az0 + bz0 + cz0) / 3;
      comp.hasSample = true;
    }
    comp.minX = Math.min(comp.minX, ax0, bx0, cx0);
    comp.minY = Math.min(comp.minY, ay0, by0, cy0);
    comp.minZ = Math.min(comp.minZ, az0, bz0, cz0);
    comp.maxX = Math.max(comp.maxX, ax0, bx0, cx0);
    comp.maxY = Math.max(comp.maxY, ay0, by0, cy0);
    comp.maxZ = Math.max(comp.maxZ, az0, bz0, cz0);
    comp.tris.push(tri);
    const ax = ax0 - comp.originX;
    const ay = ay0 - comp.originY;
    const az = az0 - comp.originZ;
    const bx = bx0 - comp.originX;
    const by = by0 - comp.originY;
    const bz = bz0 - comp.originZ;
    const cx = cx0 - comp.originX;
    const cy = cy0 - comp.originY;
    const cz = cz0 - comp.originZ;
    comp.signedVolume6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }

  // Exact Van Oosterom-Strackee solid-angle winding number of point `p` inside closed manifold shell `shell`.
  // Immune to ray/edge/vertex grazing degeneracies. Returns ~+1 inside outward shell, ~-1 inside inward shell, ~0 outside.
  const shellWindingNumber = (shell: ComponentStats, px: number, py: number, pz: number): number => {
    if (px < shell.minX || px > shell.maxX || py < shell.minY || py > shell.maxY || pz < shell.minZ || pz > shell.maxZ) {
      return 0;
    }
    let solidAngleSum = 0;
    for (let i = 0; i < shell.tris.length; i++) {
      const tri = shell.tris[i];
      const ax = weldedCoords[tri.v0 * 3] - px;
      const ay = weldedCoords[tri.v0 * 3 + 1] - py;
      const az = weldedCoords[tri.v0 * 3 + 2] - pz;
      const bx = weldedCoords[tri.v1 * 3] - px;
      const by = weldedCoords[tri.v1 * 3 + 1] - py;
      const bz = weldedCoords[tri.v1 * 3 + 2] - pz;
      const cx = weldedCoords[tri.v2 * 3] - px;
      const cy = weldedCoords[tri.v2 * 3 + 1] - py;
      const cz = weldedCoords[tri.v2 * 3 + 2] - pz;
      const la = Math.hypot(ax, ay, az);
      const lb = Math.hypot(bx, by, bz);
      const lc = Math.hypot(cx, cy, cz);
      if (la === 0 || lb === 0 || lc === 0) continue;
      const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      const denom = la * lb * lc
        + (ax * bx + ay * by + az * bz) * lc
        + (bx * cx + by * cy + bz * cz) * la
        + (cx * ax + cy * ay + cz * az) * lb;
      solidAngleSum += 2 * Math.atan2(det, denom);
    }
    return solidAngleSum / (4 * Math.PI);
  };

  let globallyInvertedComponentCount = 0;
  let totalSignedVolume = 0;
  let allComponentsClosedManifold = components.size > 0;
  const closedManifoldComps: Array<{ comp: ComponentStats; vol: number }> = [];
  for (const comp of components.values()) {
    const compVol = comp.signedVolume6 / 6;
    if (comp.openEdges === 0 && comp.nonManifoldEdges === 0 && comp.inconsistentEdges === 0) {
      totalSignedVolume += compVol;
      closedManifoldComps.push({ comp, vol: compVol });
    } else {
      allComponentsClosedManifold = false;
    }
  }
  for (const entry of closedManifoldComps) {
    if (entry.vol >= -volTol) continue;
    // A negative-volume closed shell strictly enclosed inside an outward-facing positive-volume shell
    // (net enclosing winding > 0.5) is a valid internal cavity void, not an inverted standalone solid.
    let enclosingWinding = 0;
    if (entry.comp.hasSample) {
      for (const other of closedManifoldComps) {
        if (other.comp === entry.comp || Math.abs(other.vol) <= Math.abs(entry.vol)) continue;
        enclosingWinding += shellWindingNumber(other.comp, entry.comp.sampleX, entry.comp.sampleY, entry.comp.sampleZ);
      }
    }
    if (enclosingWinding <= 0.5) {
      globallyInvertedComponentCount++;
    }
  }

  const invertedNormalCount =
    inconsistentWindingEdgeCount + storedNormalMismatchCount + globallyInvertedComponentCount;

  const metrics: MeshValidationMetrics = {
    triangleCount,
    vertexCount,
    weldedVertexCount,
    edgeCount: edges.size,
    componentCount: components.size,
    openBoundaryEdgeCount,
    nonManifoldEdgeCount,
    inconsistentWindingEdgeCount,
    storedNormalMismatchCount,
    globallyInvertedComponentCount,
    invertedNormalCount,
    degenerateTriangleCount,
    ...(allComponentsClosedManifold ? { signedVolume: totalSignedVolume } : {}),
  };

  return finalizeReport(format, policy, metrics, {
    invalidIndexCount,
    nonFiniteCount,
    sha256: options.sha256,
  });
}

function parseBinaryStlSlice(
  view: DataView,
  triStart: number,
  triCount: number,
): {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly facetNormals: Float64Array;
} {
  const positions = new Float64Array(triCount * 9);
  const indices = new Uint32Array(triCount * 3);
  const facetNormals = new Float64Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const base = 84 + 50 * (triStart + t);
    facetNormals[t * 3] = view.getFloat32(base, true);
    facetNormals[t * 3 + 1] = view.getFloat32(base + 4, true);
    facetNormals[t * 3 + 2] = view.getFloat32(base + 8, true);
    for (let v = 0; v < 3; v++) {
      const vOff = base + 12 + v * 12;
      const pIdx = (t * 3 + v) * 3;
      positions[pIdx] = view.getFloat32(vOff, true);
      positions[pIdx + 1] = view.getFloat32(vOff + 4, true);
      positions[pIdx + 2] = view.getFloat32(vOff + 8, true);
      indices[t * 3 + v] = t * 3 + v;
    }
  }
  return { positions, indices, facetNormals };
}

/**
 * Parse and validate an encoded binary STL byte buffer.
 * Validates the exact serialized Float32 triangles and stored facet normals.
 * When `bodyTriangleCounts` is provided for a multi-body STL export, each solid body slice is
 * validated independently before aggregating metrics so touching manifold bodies (e.g. mitered
 * frames) are not falsely welded across body boundaries (#6708).
 */
export function validateBinaryStlMesh(
  bytes: Uint8Array,
  options: Omit<MeshValidationOptions, 'format' | 'facetNormals' | 'vertexNormals'> & {
    readonly bodyTriangleCounts?: readonly number[];
  } = {},
): MeshValidationReport {
  const policy: MeshValidationMode = options.policy ?? DEFAULT_MESH_EXPORT_VALIDATION_POLICY.stl;
  const sha256 = options.sha256 ?? computeExportSha256(bytes);
  if (policy === 'off') return buildSkippedReport('stl', sha256);

  if (bytes.byteLength < 84) {
    return finalizeReport('stl', policy, emptyMetrics(0), {
      invalidFormat: `Binary STL buffer is too short (${bytes.byteLength} bytes; minimum 84-byte header).`,
      sha256,
    });
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const expectedLength = 84 + 50 * count;
  if (bytes.byteLength !== expectedLength) {
    return finalizeReport('stl', policy, emptyMetrics(0), {
      invalidFormat: `Binary STL length mismatch: header declares ${count} triangle(s) (${expectedLength} bytes) but buffer has ${bytes.byteLength} bytes.`,
      sha256,
    });
  }
  if (count === 0) {
    return finalizeReport('stl', policy, emptyMetrics(0), { sha256 });
  }

  const { bodyTriangleCounts, ...meshOptions } = options;
  if (bodyTriangleCounts !== undefined) {
    if (!Array.isArray(bodyTriangleCounts) || bodyTriangleCounts.length === 0) {
      return finalizeReport('stl', policy, emptyMetrics(0), {
        invalidFormat: 'bodyTriangleCounts must be a non-empty array of positive integer triangle counts.',
        sha256,
      });
    }
    let sliceSum = 0;
    for (let i = 0; i < bodyTriangleCounts.length; i++) {
      const c = bodyTriangleCounts[i];
      if (typeof c !== 'number' || !Number.isSafeInteger(c) || c <= 0) {
        return finalizeReport('stl', policy, emptyMetrics(0), {
          invalidFormat: `bodyTriangleCounts[${i}] must be a positive safe integer (got ${String(c)}).`,
          sha256,
        });
      }
      sliceSum += c;
    }
    if (sliceSum !== count) {
      return finalizeReport('stl', policy, emptyMetrics(0), {
        invalidFormat: `bodyTriangleCounts sum (${sliceSum}) does not match STL header triangle count (${count}).`,
        sha256,
      });
    }
    if (bodyTriangleCounts.length > 1) {
      let triangleCount = 0;
      let vertexCount = 0;
      let weldedVertexCount = 0;
      let edgeCount = 0;
      let componentCount = 0;
      let openBoundaryEdgeCount = 0;
      let nonManifoldEdgeCount = 0;
      let inconsistentWindingEdgeCount = 0;
      let storedNormalMismatchCount = 0;
      let globallyInvertedComponentCount = 0;
      let degenerateTriangleCount = 0;
      let invalidIndexCount = 0;
      let nonFiniteCount = 0;
      let signedVolumeSum = 0;
      let hasAllSignedVolumes = true;
      let triOffset = 0;
      for (const sliceTris of bodyTriangleCounts) {
        const { positions, indices, facetNormals } = parseBinaryStlSlice(view, triOffset, sliceTris);
        triOffset += sliceTris;
        const sub = validateExportMesh(positions, indices, {
          ...meshOptions,
          format: 'stl',
          policy,
          facetNormals,
        });
        triangleCount += sub.metrics.triangleCount;
        vertexCount += sub.metrics.vertexCount;
        weldedVertexCount += sub.metrics.weldedVertexCount;
        edgeCount += sub.metrics.edgeCount;
        componentCount += sub.metrics.componentCount;
        openBoundaryEdgeCount += sub.metrics.openBoundaryEdgeCount;
        nonManifoldEdgeCount += sub.metrics.nonManifoldEdgeCount;
        inconsistentWindingEdgeCount += sub.metrics.inconsistentWindingEdgeCount;
        storedNormalMismatchCount += sub.metrics.storedNormalMismatchCount;
        globallyInvertedComponentCount += sub.metrics.globallyInvertedComponentCount;
        degenerateTriangleCount += sub.metrics.degenerateTriangleCount;
        for (const issue of sub.issues) {
          if (issue.code === 'MESH_INVALID_INDEX') invalidIndexCount += issue.count;
          if (issue.code === 'MESH_NON_FINITE_COORDINATE') nonFiniteCount += issue.count;
        }
        if (sub.metrics.signedVolume !== undefined) {
          signedVolumeSum += sub.metrics.signedVolume;
        } else {
          hasAllSignedVolumes = false;
        }
      }
      const invertedNormalCount =
        inconsistentWindingEdgeCount + storedNormalMismatchCount + globallyInvertedComponentCount;
      const metrics: MeshValidationMetrics = {
        triangleCount,
        vertexCount,
        weldedVertexCount,
        edgeCount,
        componentCount,
        openBoundaryEdgeCount,
        nonManifoldEdgeCount,
        inconsistentWindingEdgeCount,
        storedNormalMismatchCount,
        globallyInvertedComponentCount,
        invertedNormalCount,
        degenerateTriangleCount,
        ...(hasAllSignedVolumes ? { signedVolume: signedVolumeSum } : {}),
      };
      return finalizeReport('stl', policy, metrics, {
        invalidIndexCount,
        nonFiniteCount,
        sha256,
      });
    }
  }

  const { positions, indices, facetNormals } = parseBinaryStlSlice(view, 0, count);
  return validateExportMesh(positions, indices, {
    ...meshOptions,
    format: 'stl',
    policy,
    facetNormals,
    sha256,
  });
}

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const GLB_CHUNK_JSON = 0x4e4f534a;
const GLB_CHUNK_BIN = 0x004e4942;
const GLTF_FLOAT = 5126;
const GLTF_UNSIGNED_BYTE = 5121;
const GLTF_UNSIGNED_SHORT = 5123;
const GLTF_UNSIGNED_INT = 5125;
const UTF8_DECODER = new TextDecoder();

interface GltfBufferView {
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}
interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}
interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
}
interface GltfMesh {
  primitives?: GltfPrimitive[];
}
interface GltfDocument {
  meshes?: GltfMesh[];
  bufferViews?: GltfBufferView[];
  accessors?: GltfAccessor[];
}

function readGltfVec3Accessor(doc: GltfDocument, bin: Uint8Array, accessorIdx: number): Float64Array | null {
  const acc = doc.accessors?.[accessorIdx];
  if (!acc || acc.type !== 'VEC3' || acc.componentType !== GLTF_FLOAT || acc.bufferView === undefined) return null;
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const stride = bv.byteStride ?? 12;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  if (stride < 12 || base < 0 || base + (acc.count > 0 ? (acc.count - 1) * stride + 12 : 0) > bin.byteLength) return null;
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float64Array(acc.count * 3);
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    out[i * 3] = view.getFloat32(o, true);
    out[i * 3 + 1] = view.getFloat32(o + 4, true);
    out[i * 3 + 2] = view.getFloat32(o + 8, true);
  }
  return out;
}

function readGltfIndexAccessor(doc: GltfDocument, bin: Uint8Array, accessorIdx: number): Uint32Array | null {
  const acc = doc.accessors?.[accessorIdx];
  if (!acc || acc.type !== 'SCALAR' || acc.bufferView === undefined) return null;
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const elemBytes = acc.componentType === GLTF_UNSIGNED_BYTE ? 1
    : acc.componentType === GLTF_UNSIGNED_SHORT ? 2
    : acc.componentType === GLTF_UNSIGNED_INT ? 4
    : 0;
  if (elemBytes === 0) return null;
  const stride = bv.byteStride ?? elemBytes;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  if (stride < elemBytes || base < 0 || base + (acc.count > 0 ? (acc.count - 1) * stride + elemBytes : 0) > bin.byteLength) return null;
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Uint32Array(acc.count);
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    out[i] = elemBytes === 1 ? view.getUint8(o) : elemBytes === 2 ? view.getUint16(o, true) : view.getUint32(o, true);
  }
  return out;
}

/**
 * Parse and validate an encoded binary glTF 2.0 (`.glb`) buffer.
 * Each triangle primitive is validated independently so multi-body scenes with touching parts
 * are not falsely flagged as shared non-manifold edges, then metrics are aggregated cleanly.
 */
export function validateGlbMesh(
  bytes: Uint8Array,
  options: Omit<MeshValidationOptions, 'format' | 'facetNormals' | 'vertexNormals'> = {},
): MeshValidationReport {
  const policy: MeshValidationMode = options.policy ?? DEFAULT_MESH_EXPORT_VALIDATION_POLICY.glb;
  const sha256 = options.sha256 ?? computeExportSha256(bytes);
  if (policy === 'off') return buildSkippedReport('glb', sha256);

  if (bytes.byteLength < 20) {
    return finalizeReport('glb', policy, emptyMetrics(0), {
      invalidFormat: `GLB buffer is too short (${bytes.byteLength} bytes).`,
      sha256,
    });
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== GLB_VERSION) {
    return finalizeReport('glb', policy, emptyMetrics(0), {
      invalidFormat: 'Invalid GLB header (expected glTF 2.0 magic and version 2).',
      sha256,
    });
  }
  const declaredLen = view.getUint32(8, true);
  if (declaredLen !== bytes.byteLength) {
    return finalizeReport('glb', policy, emptyMetrics(0), {
      invalidFormat: `GLB length mismatch: header declares ${declaredLen} bytes, buffer has ${bytes.byteLength} bytes.`,
      sha256,
    });
  }
  const jsonLen = view.getUint32(12, true);
  if (view.getUint32(16, true) !== GLB_CHUNK_JSON || 20 + jsonLen > bytes.byteLength) {
    return finalizeReport('glb', policy, emptyMetrics(0), {
      invalidFormat: 'GLB JSON chunk is missing or truncated.',
      sha256,
    });
  }
  let doc: GltfDocument;
  try {
    doc = JSON.parse(UTF8_DECODER.decode(bytes.subarray(20, 20 + jsonLen))) as GltfDocument;
  } catch {
    return finalizeReport('glb', policy, emptyMetrics(0), {
      invalidFormat: 'GLB JSON chunk could not be parsed.',
      sha256,
    });
  }
  const binHeader = 20 + jsonLen;
  let bin: Uint8Array = new Uint8Array(0);
  if (binHeader + 8 <= bytes.byteLength && view.getUint32(binHeader + 4, true) === GLB_CHUNK_BIN) {
    const binLen = view.getUint32(binHeader, true);
    if (binHeader + 8 + binLen > bytes.byteLength) {
      return finalizeReport('glb', policy, emptyMetrics(0), {
        invalidFormat: 'GLB BIN chunk is truncated.',
        sha256,
      });
    }
    bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLen);
  }

  let triangleCount = 0;
  let vertexCount = 0;
  let weldedVertexCount = 0;
  let edgeCount = 0;
  let componentCount = 0;
  let openBoundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let inconsistentWindingEdgeCount = 0;
  let storedNormalMismatchCount = 0;
  let globallyInvertedComponentCount = 0;
  let degenerateTriangleCount = 0;
  let invalidIndexCount = 0;
  let nonFiniteCount = 0;
  let signedVolumeSum = 0;
  let hasAllSignedVolumes = true;
  let primitiveCount = 0;

  for (const mesh of doc.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const mode = prim.mode ?? 4;
      if (mode !== 4) continue;
      const posIdx = prim.attributes?.POSITION;
      if (posIdx === undefined) continue;
      const positions = readGltfVec3Accessor(doc, bin, posIdx);
      if (!positions) {
        return finalizeReport('glb', policy, emptyMetrics(0), {
          invalidFormat: `GLB primitive references unreadable POSITION accessor ${posIdx}.`,
          sha256,
        });
      }
      let vertexNormals: Float64Array | undefined;
      if (prim.attributes?.NORMAL !== undefined) {
        const readNormals = readGltfVec3Accessor(doc, bin, prim.attributes.NORMAL);
        if (!readNormals) {
          return finalizeReport('glb', policy, emptyMetrics(0), {
            invalidFormat: `GLB primitive references unreadable NORMAL accessor ${prim.attributes.NORMAL}.`,
            sha256,
          });
        }
        vertexNormals = readNormals;
      }
      let indices: Uint32Array;
      if (prim.indices !== undefined) {
        const read = readGltfIndexAccessor(doc, bin, prim.indices);
        if (!read) {
          return finalizeReport('glb', policy, emptyMetrics(0), {
            invalidFormat: `GLB primitive references unreadable indices accessor ${prim.indices}.`,
            sha256,
          });
        }
        indices = read;
      } else {
        const vCount = Math.floor(positions.length / 3);
        indices = new Uint32Array(vCount);
        for (let i = 0; i < vCount; i++) indices[i] = i;
      }

      primitiveCount++;
      const sub = validateExportMesh(positions, indices, {
        ...options,
        format: 'glb',
        policy,
        vertexNormals,
      });
      triangleCount += sub.metrics.triangleCount;
      vertexCount += sub.metrics.vertexCount;
      weldedVertexCount += sub.metrics.weldedVertexCount;
      edgeCount += sub.metrics.edgeCount;
      componentCount += sub.metrics.componentCount;
      openBoundaryEdgeCount += sub.metrics.openBoundaryEdgeCount;
      nonManifoldEdgeCount += sub.metrics.nonManifoldEdgeCount;
      inconsistentWindingEdgeCount += sub.metrics.inconsistentWindingEdgeCount;
      storedNormalMismatchCount += sub.metrics.storedNormalMismatchCount;
      globallyInvertedComponentCount += sub.metrics.globallyInvertedComponentCount;
      degenerateTriangleCount += sub.metrics.degenerateTriangleCount;
      for (const issue of sub.issues) {
        if (issue.code === 'MESH_INVALID_INDEX') invalidIndexCount += issue.count;
        if (issue.code === 'MESH_NON_FINITE_COORDINATE') nonFiniteCount += issue.count;
      }
      if (sub.metrics.signedVolume !== undefined) {
        signedVolumeSum += sub.metrics.signedVolume;
      } else {
        hasAllSignedVolumes = false;
      }
    }
  }

  const invertedNormalCount =
    inconsistentWindingEdgeCount + storedNormalMismatchCount + globallyInvertedComponentCount;
  const metrics: MeshValidationMetrics = {
    triangleCount,
    vertexCount,
    weldedVertexCount,
    edgeCount,
    componentCount,
    openBoundaryEdgeCount,
    nonManifoldEdgeCount,
    inconsistentWindingEdgeCount,
    storedNormalMismatchCount,
    globallyInvertedComponentCount,
    invertedNormalCount,
    degenerateTriangleCount,
    ...(primitiveCount > 0 && hasAllSignedVolumes ? { signedVolume: signedVolumeSum } : {}),
  };

  return finalizeReport('glb', policy, metrics, {
    invalidIndexCount,
    nonFiniteCount,
    sha256,
  });
}
