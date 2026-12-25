// Fornjot / Truck-inspired Topological-Geometric Contract & Silent Tolerance Growth Audit Gate (#2192 Item 6).
// Enforces strict Euler-Poincare manifold topology, watertight coedge pairing, vertex-edge geometric gap bounds,
// and blocks unjustified silent tolerance growth across B-rep creation, boolean, and healing pipelines.
import { checkBrep, BrepError, type Brep, type BrepCheckReport } from './brep-core.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { dist } from '../core/vec3.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export interface BrepContractAuditOptions {
  /** Require explicit toleranceGrowth reason on any vertex/edge above this tolerance in mm (default: 1e-4). */
  readonly baselineToleranceMM?: number;
  /** Hard upper ceiling for any vertex or edge tolerance in mm (default: 0.05). */
  readonly maxAllowedToleranceMM?: number;
  /** Minimum allowable edge chord length in mm before flagging degenerate micro-edge (default: 1e-6). */
  readonly minEdgeLengthMM?: number;
  /** Maximum allowable vertex-to-edge-endpoint geometric gap in mm (default: 1e-3). */
  readonly maxVertexEdgeGapMM?: number;
  /** Optional prior B-rep to detect silent tolerance inflation across an operation (`after > before * maxSilentGrowthRatio`). */
  readonly beforeBrep?: Brep;
  /** Maximum unrecorded tolerance inflation factor relative to `beforeBrep` (default: 2.0). */
  readonly maxSilentGrowthRatio?: number;
  /** Require strict checkBrep mode (default: true). */
  readonly strictCheckBrep?: boolean;
}

export interface BrepEulerAudit {
  readonly bodies: number;
  readonly shells: number;
  readonly faces: number;
  readonly loops: number;
  readonly edges: number;
  readonly vertices: number;
  readonly innerLoops: number;
  readonly nonManifoldEdges: readonly string[];
  readonly degenerateEdges: readonly string[];
  /** Generalized Euler-Poincare genus g = (2*S - (V - E + F - innerLoops)) / 2 for closed solids. */
  readonly genus: number | null;
  readonly watertight: boolean;
}

export interface SilentToleranceGrowthEntry {
  readonly kind: 'vertex' | 'edge';
  readonly id: string;
  readonly toleranceMM: number;
  readonly thresholdMM: number;
}

export interface ToleranceLedgerAudit {
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly maxEntityToleranceMM: number;
  readonly p95ToleranceMM: number;
  readonly justifiedGrowthRecordCount: number;
  readonly silentGrowthEntities: readonly SilentToleranceGrowthEntry[];
  readonly overCeilingEntities: readonly SilentToleranceGrowthEntry[];
  readonly beforeMaxToleranceMM?: number;
  readonly growthRatio?: number;
}

export interface GeometryGapAudit {
  readonly maxVertexEdgeGapMM: number;
  readonly worstEdgeId?: string;
  readonly gapViolations: readonly { readonly edgeId: string; readonly vertexId: string; readonly gapMM: number }[];
}

export interface BrepContractAuditReport {
  readonly passed: boolean;
  readonly violations: readonly string[];
  readonly warnings: readonly string[];
  readonly euler: BrepEulerAudit;
  readonly toleranceLedger: ToleranceLedgerAudit;
  readonly geometryGaps: GeometryGapAudit;
  readonly checkReport: BrepCheckReport;
}

/**
 * Audit a B-rep against strict Fornjot/Truck topological-geometric invariants and tolerance ledger discipline.
 */
export function auditBrepContract(
  brep: Brep,
  options: BrepContractAuditOptions = {},
): BrepContractAuditReport {
  const baselineTol = options.baselineToleranceMM ?? 1e-4;
  const maxAllowedTol = options.maxAllowedToleranceMM ?? 0.05;
  const minEdgeLen = options.minEdgeLengthMM ?? 1e-6;
  const maxGap = options.maxVertexEdgeGapMM ?? 1e-3;
  const maxGrowthRatio = options.maxSilentGrowthRatio ?? 2.0;
  const strict = options.strictCheckBrep !== false;

  const violations: string[] = [];
  const warnings: string[] = [];

  // 1. Strict core B-rep check with growth-reason enforcement
  const checkReport = checkBrep(brep, {
    strict,
    requireGrowthReasonAboveMM: baselineTol,
  });
  if (!checkReport.valid) {
    for (const issue of checkReport.issues) {
      violations.push(`[CHECK_BREP] ${typeof issue === 'string' ? issue : JSON.stringify(issue)}`);
    }
  }

  // 2. Euler-Poincare manifold & coedge pairing audit
  const edgeUseCount = new Map<string, { forward: number; reversed: number }>();
  for (const e of brep.edges) edgeUseCount.set(e.id, { forward: 0, reversed: 0 });
  for (const co of brep.coedges) {
    const entry = edgeUseCount.get(co.edge);
    if (!entry) {
      violations.push(`[TOPOLOGY] coedge ${co.id} references missing edge ${co.edge}`);
      continue;
    }
    if (co.sense === 'forward') entry.forward++;
    else entry.reversed++;
  }

  const allClosedSolids = brep.bodies.length > 0 && brep.bodies.every(b => b.kind === 'solid') && brep.shells.every(s => s.closed);
  const nonManifoldEdges: string[] = [];
  if (allClosedSolids) {
    for (const [eid, counts] of edgeUseCount) {
      if (counts.forward !== 1 || counts.reversed !== 1) {
        nonManifoldEdges.push(eid);
      }
    }
    if (nonManifoldEdges.length > 0) {
      violations.push(`[TOPOLOGY] ${nonManifoldEdges.length} non-manifold or open edge(s) on closed solid: ${nonManifoldEdges.slice(0, 5).join(', ')}`);
    }
  }

  // Degenerate micro-edges + vertex-edge incidence gaps
  const vertById = indexById(brep.vertices);
  const degenerateEdges: string[] = [];
  const gapViolations: { readonly edgeId: string; readonly vertexId: string; readonly gapMM: number }[] = [];
  let maxVertexEdgeGapMM = 0;
  let worstEdgeId: string | undefined;

  for (const e of brep.edges) {
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const pMid = evaluateCurve(e.curve, (t0 + t1) / 2);
    const p1 = evaluateCurve(e.curve, t1);
    const span = Math.max(dist(p1, p0), dist(pMid, p0) + dist(p1, pMid));
    if (span < minEdgeLen) {
      degenerateEdges.push(e.id);
    }
    const v0 = vertById.get(e.vertices[0]);
    const v1 = vertById.get(e.vertices[1]);
    if (v0) {
      const g0 = dist(v0.point, p0);
      if (g0 > maxVertexEdgeGapMM) { maxVertexEdgeGapMM = g0; worstEdgeId = e.id; }
      if (g0 > Math.max(maxGap, v0.tolerance + e.tolerance)) {
        gapViolations.push({ edgeId: e.id, vertexId: v0.id, gapMM: g0 });
      }
    }
    if (v1) {
      const g1 = dist(v1.point, p1);
      if (g1 > maxVertexEdgeGapMM) { maxVertexEdgeGapMM = g1; worstEdgeId = e.id; }
      if (g1 > Math.max(maxGap, v1.tolerance + e.tolerance)) {
        gapViolations.push({ edgeId: e.id, vertexId: v1.id, gapMM: g1 });
      }
    }
  }
  if (degenerateEdges.length > 0) {
    violations.push(`[GEOMETRY] ${degenerateEdges.length} degenerate micro-edge(s) shorter than ${minEdgeLen} mm: ${degenerateEdges.slice(0, 5).join(', ')}`);
  }
  if (gapViolations.length > 0) {
    violations.push(`[GEOMETRY] ${gapViolations.length} vertex-edge gap(s) exceed bound (worst ${maxVertexEdgeGapMM.toExponential(3)} mm on ${worstEdgeId})`);
  }

  const innerLoops = brep.loops.filter(l => l.kind === 'inner').length;
  let genus: number | null = null;
  if (allClosedSolids && brep.bodies.length === 1) {
    const V = brep.vertices.length;
    const E = brep.edges.length;
    const F = brep.faces.length;
    const S = brep.shells.length;
    // Generalized Euler-Poincare for a single solid body: V - E + F - innerLoops = 2*(S - G)
    const rawG = (2 * S - (V - E + F - innerLoops)) / 2;
    genus = rawG;
    if (Math.abs(rawG - Math.round(rawG)) > 1e-9 || rawG < -1e-9) {
      violations.push(`[EULER] non-manifold Euler characteristic on solid: V=${V}, E=${E}, F=${F}, L_in=${innerLoops}, S=${S} -> genus=${rawG}`);
    }
  }

  // 3. Silent Tolerance Growth Ledger Audit
  const allTols: number[] = [];
  let maxVertexToleranceMM = 0;
  let maxEdgeToleranceMM = 0;
  let justifiedGrowthRecordCount = 0;
  const silentGrowthEntities: SilentToleranceGrowthEntry[] = [];
  const overCeilingEntities: SilentToleranceGrowthEntry[] = [];

  for (const v of brep.vertices) {
    allTols.push(v.tolerance);
    if (v.tolerance > maxVertexToleranceMM) maxVertexToleranceMM = v.tolerance;
    const hasReason = Array.isArray(v.toleranceGrowth) && v.toleranceGrowth.length > 0;
    if (hasReason) justifiedGrowthRecordCount += v.toleranceGrowth!.length;
    if (v.tolerance > baselineTol + 1e-15 && !hasReason) {
      silentGrowthEntities.push({ kind: 'vertex', id: v.id, toleranceMM: v.tolerance, thresholdMM: baselineTol });
    }
    if (v.tolerance > maxAllowedTol + 1e-15) {
      overCeilingEntities.push({ kind: 'vertex', id: v.id, toleranceMM: v.tolerance, thresholdMM: maxAllowedTol });
    }
  }
  for (const e of brep.edges) {
    allTols.push(e.tolerance);
    if (e.tolerance > maxEdgeToleranceMM) maxEdgeToleranceMM = e.tolerance;
    const hasReason = Array.isArray(e.toleranceGrowth) && e.toleranceGrowth.length > 0;
    if (hasReason) justifiedGrowthRecordCount += e.toleranceGrowth!.length;
    if (e.tolerance > baselineTol + 1e-15 && !hasReason) {
      silentGrowthEntities.push({ kind: 'edge', id: e.id, toleranceMM: e.tolerance, thresholdMM: baselineTol });
    }
    if (e.tolerance > maxAllowedTol + 1e-15) {
      overCeilingEntities.push({ kind: 'edge', id: e.id, toleranceMM: e.tolerance, thresholdMM: maxAllowedTol });
    }
  }

  allTols.sort((a, b) => a - b);
  const p95ToleranceMM = allTols.length > 0 ? allTols[Math.min(allTols.length - 1, Math.floor(allTols.length * 0.95))] : 0;
  const maxEntityToleranceMM = Math.max(maxVertexToleranceMM, maxEdgeToleranceMM);

  if (silentGrowthEntities.length > 0) {
    violations.push(`[SILENT_TOLERANCE_GROWTH] ${silentGrowthEntities.length} entity/entities exceed ${baselineTol} mm without a recorded toleranceGrowth reason`);
  }
  if (overCeilingEntities.length > 0) {
    violations.push(`[TOLERANCE_CEILING] ${overCeilingEntities.length} entity/entities exceed max allowed ceiling ${maxAllowedTol} mm (max=${maxEntityToleranceMM.toExponential(3)} mm)`);
  }

  let beforeMaxToleranceMM: number | undefined;
  let growthRatio: number | undefined;
  if (options.beforeBrep) {
    let maxBefore = 0;
    for (const v of options.beforeBrep.vertices) if (v.tolerance > maxBefore) maxBefore = v.tolerance;
    for (const e of options.beforeBrep.edges) if (e.tolerance > maxBefore) maxBefore = e.tolerance;
    beforeMaxToleranceMM = maxBefore;
    if (beforeMaxToleranceMM > 0) {
      growthRatio = maxEntityToleranceMM / beforeMaxToleranceMM;
      if (growthRatio > maxGrowthRatio && justifiedGrowthRecordCount === 0 && maxEntityToleranceMM > baselineTol) {
        violations.push(
          `[TOLERANCE_INFLATION] max tolerance grew ${growthRatio.toFixed(2)}x (${beforeMaxToleranceMM.toExponential(2)} -> ${maxEntityToleranceMM.toExponential(2)} mm) without recorded growth justification`,
        );
      } else if (growthRatio > maxGrowthRatio) {
        warnings.push(`Tolerance increased ${growthRatio.toFixed(2)}x (within ceiling and justified)`);
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
    warnings,
    euler: {
      bodies: brep.bodies.length,
      shells: brep.shells.length,
      faces: brep.faces.length,
      loops: brep.loops.length,
      edges: brep.edges.length,
      vertices: brep.vertices.length,
      innerLoops,
      nonManifoldEdges,
      degenerateEdges,
      genus,
      watertight: allClosedSolids && nonManifoldEdges.length === 0,
    },
    toleranceLedger: {
      maxVertexToleranceMM,
      maxEdgeToleranceMM,
      maxEntityToleranceMM,
      p95ToleranceMM,
      justifiedGrowthRecordCount,
      silentGrowthEntities,
      overCeilingEntities,
      ...(beforeMaxToleranceMM !== undefined ? { beforeMaxToleranceMM } : {}),
      ...(growthRatio !== undefined ? { growthRatio } : {}),
    },
    geometryGaps: {
      maxVertexEdgeGapMM,
      ...(worstEdgeId ? { worstEdgeId } : {}),
      gapViolations,
    },
    checkReport,
  };
}

/** Throw a typed BrepError if `auditBrepContract` detects any violation. */
export function assertBrepContract(brep: Brep, options: BrepContractAuditOptions = {}): BrepContractAuditReport {
  const report = auditBrepContract(brep, options);
  if (!report.passed) {
    throw new BrepError('TOPOLOGY', `B-rep contract audit failed: ${report.violations.join('; ')}`);
  }
  return report;
}
