// Unified Manufacturing / Print Readiness Verdict aggregator (#4947) integrated with
// Check Evidence Provenance Metadata (#4971) and 5-state Evidence Vocabulary (#3705).
// Pure TypeScript, zero Node.js imports (edge-runtime safe); intentionally kept outside `@barocss/cad/api#part`.

import type { MeshDiagnosis } from '../mesh/mesh-repair.js';
import {
  EVIDENCE_PROVENANCE_CLASSES,
  normalizeCheckProvenance,
  type CitedApplicabilityRange,
  type EvidenceProvenance,
  type EvidenceProvenanceClass,
  type EvidenceProvenanceInput,
} from './evidence-provenance.js';
import {
  buildEvidenceReport,
  evidenceError,
  type EvidenceCheckInput,
  type EvidenceInputBindings,
  type EvidenceReport,
  type EvidenceSurface,
} from './evidence-vocabulary.js';

export const READINESS_CONTRACT_VERSION = 'barocss-readiness-v1' as const;

export const READINESS_CHECK_STATUSES = Object.freeze([
  'pass',
  'fail',
  'not_run',
  'not_applicable',
  'out_of_scope',
] as const);
export type ReadinessCheckStatus = (typeof READINESS_CHECK_STATUSES)[number];

export const READINESS_CATEGORIES = Object.freeze([
  'mesh',
  'brep',
  'dfm',
  'export',
  'custom',
] as const);
export type ReadinessCategory = (typeof READINESS_CATEGORIES)[number];

export const READINESS_VERDICTS = Object.freeze([
  'ready',
  'not_ready',
  'incomplete',
  'unverified_heuristics_only',
] as const);
export type ReadinessVerdict = (typeof READINESS_VERDICTS)[number];

export interface ReadinessCheckEvidence {
  readonly metrics: Readonly<Record<string, number | string | boolean>>;
  /** Direct navigation identifier to jump to the failing body, mesh, face, feature, or defect. */
  readonly targetId: string;
  /** Optional granular defect/entity IDs (e.g. `['hole:0', 'non_manifold_edge:0']`). */
  readonly defectIds?: readonly string[];
  readonly detail?: string;
}

export interface ReadinessCheckInput {
  readonly id: string;
  readonly name: string;
  readonly category: ReadinessCategory;
  readonly status: ReadinessCheckStatus;
  /** Defaults to true; advisory checks may set `required: false`. */
  readonly required?: boolean;
  /** Provenance metadata (#4971); omitted defaults to `'heuristic'` and is explicitly flagged. */
  readonly provenance?: EvidenceProvenanceInput;
  readonly evidence: ReadinessCheckEvidence;
  /** Max penalty points deducted when this check fails/is not run/is out of scope. */
  readonly maxDeduction?: number;
  readonly reason?: string;
}

export interface ReadinessCheckResult {
  readonly id: string;
  readonly name: string;
  readonly category: ReadinessCategory;
  readonly status: ReadinessCheckStatus;
  readonly required: boolean;
  readonly provenance: EvidenceProvenance;
  readonly provenanceDeclared: boolean;
  readonly evidence: ReadinessCheckEvidence;
  readonly scoreDeduction: number;
  readonly reason?: string;
}

export interface ReadinessProvenanceBucket {
  readonly total: number;
  readonly pass: number;
  readonly fail: number;
  readonly not_run: number;
  readonly not_applicable: number;
  readonly out_of_scope: number;
}

export interface ReadinessScoreDeduction {
  readonly checkId: string;
  readonly checkName: string;
  readonly category: ReadinessCategory;
  readonly status: ReadinessCheckStatus;
  readonly provenance: EvidenceProvenanceClass;
  readonly pointsDeducted: number;
  readonly reason: string;
  readonly targetId: string;
  readonly defectIds?: readonly string[];
}

export interface ReadinessScoreBreakdown {
  readonly baseScore: 100;
  readonly finalScore: number;
  readonly totalDeducted: number;
  readonly deductions: readonly ReadinessScoreDeduction[];
}

export interface ReadinessBlockingItem {
  readonly checkId: string;
  readonly name: string;
  readonly category: ReadinessCategory;
  readonly status: 'fail' | 'not_run' | 'out_of_scope';
  readonly provenance: EvidenceProvenanceClass;
  readonly targetId: string;
  readonly defectIds?: readonly string[];
  readonly reason: string;
}

export interface ManufacturingReadinessReport {
  readonly schema: 'barocss-manufacturing-readiness';
  readonly contract: typeof READINESS_CONTRACT_VERSION;
  readonly target: string;
  readonly verdict: ReadinessVerdict;
  readonly ready: boolean;
  readonly summary: string;
  readonly checks: readonly ReadinessCheckResult[];
  readonly counts: Readonly<Record<ReadinessCheckStatus, number>>;
  readonly byProvenance: Readonly<Record<EvidenceProvenanceClass, ReadinessProvenanceBucket>>;
  readonly failedChecks: readonly ReadinessBlockingItem[];
  readonly notRunChecks: readonly ReadinessBlockingItem[];
  readonly outOfScopeChecks: readonly ReadinessBlockingItem[];
  readonly unclassifiedCheckIds: readonly string[];
  readonly score: ReadinessScoreBreakdown;
}

export interface EvaluateManufacturingReadinessInput {
  readonly target: string;
  readonly checks: readonly ReadinessCheckInput[];
}

const VALID_STATUS_SET: ReadonlySet<string> = new Set(READINESS_CHECK_STATUSES);
const VALID_CATEGORY_SET: ReadonlySet<string> = new Set(READINESS_CATEGORIES);

const DEFAULT_FAIL_DEDUCTION: Readonly<Record<ReadinessCategory, number>> = Object.freeze({
  mesh: 30,
  brep: 35,
  dfm: 20,
  export: 25,
  custom: 15,
});

function defaultDeductionFor(category: ReadinessCategory, status: ReadinessCheckStatus, maxDeduction?: number): number {
  const base = maxDeduction !== undefined && Number.isFinite(maxDeduction) && maxDeduction >= 0
    ? Math.round(maxDeduction * 100) / 100
    : DEFAULT_FAIL_DEDUCTION[category];
  if (status === 'fail') return base;
  if (status === 'not_run' || status === 'out_of_scope') return Math.round(base * 0.5 * 100) / 100;
  return 0;
}

/**
 * Evaluate a unified Manufacturing / Print Readiness Verdict across mesh, B-Rep, DFM, export,
 * and custom checks (#4947) with strict provenance accounting (#4971):
 * - Any required `'fail'` -> `'not_ready'`
 * - Any required `'not_run'` or `'out_of_scope'` (or empty suite) -> `'incomplete'` (NEVER `'ready'`)
 * - Only `'heuristic'` passes (zero `'verified_tool'`/`'cited_standard'` passes) -> `'unverified_heuristics_only'` (NEVER `'ready'`)
 * - Every score deduction is explicitly itemized in `score.deductions` (never a bare score).
 */
export function evaluateManufacturingReadiness(
  input: EvaluateManufacturingReadinessInput,
): ManufacturingReadinessReport {
  if (!input || typeof input !== 'object') {
    throw evidenceError('INVALID_INPUT', 'Readiness input must be an object.', undefined, 'INVALID_INPUT');
  }
  if (!Array.isArray(input.checks)) {
    throw evidenceError('INVALID_INPUT', 'Readiness input requires a checks array.', undefined, 'INVALID_INPUT');
  }
  const target = typeof input.target === 'string' && input.target.trim() ? input.target.trim() : 'unnamed';
  const seenIds = new Set<string>();
  const checks: ReadinessCheckResult[] = [];
  const counts: Record<ReadinessCheckStatus, number> = {
    pass: 0,
    fail: 0,
    not_run: 0,
    not_applicable: 0,
    out_of_scope: 0,
  };
  const byProvenance: Record<EvidenceProvenanceClass, {
    total: number;
    pass: number;
    fail: number;
    not_run: number;
    not_applicable: number;
    out_of_scope: number;
  }> = {
    verified_tool: { total: 0, pass: 0, fail: 0, not_run: 0, not_applicable: 0, out_of_scope: 0 },
    cited_standard: { total: 0, pass: 0, fail: 0, not_run: 0, not_applicable: 0, out_of_scope: 0 },
    heuristic: { total: 0, pass: 0, fail: 0, not_run: 0, not_applicable: 0, out_of_scope: 0 },
  };
  const failedChecks: ReadinessBlockingItem[] = [];
  const notRunChecks: ReadinessBlockingItem[] = [];
  const outOfScopeChecks: ReadinessBlockingItem[] = [];
  const unclassifiedCheckIds: string[] = [];
  const deductions: ReadinessScoreDeduction[] = [];

  for (const raw of input.checks) {
    if (!raw || typeof raw !== 'object') {
      throw evidenceError('INVALID_INPUT', 'Readiness check item must be an object.', undefined, 'INVALID_INPUT');
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!id || !name) {
      throw evidenceError('INVALID_INPUT', 'Readiness check item requires non-empty id and name.', undefined, 'INVALID_INPUT');
    }
    if (seenIds.has(id)) {
      throw evidenceError('INVALID_INPUT', `Duplicate readiness check id "${id}".`, undefined, 'INVALID_INPUT');
    }
    seenIds.add(id);
    if (!VALID_CATEGORY_SET.has(raw.category)) {
      throw evidenceError('INVALID_INPUT', `Invalid readiness category "${String(raw.category)}" on check "${id}".`, undefined, 'INVALID_INPUT');
    }
    if (!VALID_STATUS_SET.has(raw.status)) {
      throw evidenceError('VALUE', `Invalid readiness status "${String(raw.status)}" on check "${id}".`, undefined, 'INVALID_STATUS');
    }
    if (!raw.evidence || typeof raw.evidence !== 'object' || typeof raw.evidence.targetId !== 'string' || !raw.evidence.targetId.trim()) {
      throw evidenceError('INVALID_INPUT', `Readiness check "${id}" requires evidence with a non-empty targetId.`, undefined, 'INVALID_INPUT');
    }
    if (!raw.evidence.metrics || typeof raw.evidence.metrics !== 'object' || Array.isArray(raw.evidence.metrics)) {
      throw evidenceError('INVALID_INPUT', `Readiness check "${id}" requires evidence.metrics to be an object.`, undefined, 'INVALID_INPUT');
    }
    for (const [metricKey, metricVal] of Object.entries(raw.evidence.metrics)) {
      if (typeof metricVal === 'number' && !Number.isFinite(metricVal)) {
        throw evidenceError(
          'INVALID_INPUT',
          `Readiness check "${id}" metric "${metricKey}" must be a finite number (got ${String(metricVal)}).`,
          undefined,
          'INVALID_INPUT',
        );
      }
    }

    const normProv = normalizeCheckProvenance(raw.provenance, id);
    if (!normProv.declared) {
      unclassifiedCheckIds.push(id);
    }

    // Hard #4971 rule: a cited_standard check outside applicabilityRange MUST return out_of_scope (NEVER pass!).
    let effectiveStatus: ReadinessCheckStatus = raw.status;
    let effectiveReason = raw.reason;
    if (normProv.outOfScope && effectiveStatus !== 'not_run' && effectiveStatus !== 'not_applicable') {
      effectiveStatus = 'out_of_scope';
      effectiveReason = normProv.outOfScopeReason ?? effectiveReason ?? 'Input outside cited applicability range.';
    }

    const required = raw.required !== false;
    const scoreDeduction = required || effectiveStatus === 'fail'
      ? defaultDeductionFor(raw.category, effectiveStatus, raw.maxDeduction)
      : 0;

    const frozenEvidence: ReadinessCheckEvidence = Object.freeze({
      metrics: Object.freeze({ ...raw.evidence.metrics }),
      targetId: raw.evidence.targetId.trim(),
      ...(raw.evidence.defectIds && raw.evidence.defectIds.length > 0
        ? { defectIds: Object.freeze([...raw.evidence.defectIds]) }
        : {}),
      ...(raw.evidence.detail !== undefined ? { detail: raw.evidence.detail } : {}),
    });

    const entry: ReadinessCheckResult = Object.freeze({
      id,
      name,
      category: raw.category,
      status: effectiveStatus,
      required,
      provenance: normProv.provenance,
      provenanceDeclared: normProv.declared,
      evidence: frozenEvidence,
      scoreDeduction,
      ...(effectiveReason !== undefined ? { reason: effectiveReason } : {}),
    });
    checks.push(entry);

    counts[effectiveStatus]++;
    const bucket = byProvenance[normProv.provenance.kind];
    bucket.total++;
    bucket[effectiveStatus]++;

    if (scoreDeduction > 0) {
      deductions.push(Object.freeze({
        checkId: id,
        checkName: name,
        category: raw.category,
        status: effectiveStatus,
        provenance: normProv.provenance.kind,
        pointsDeducted: scoreDeduction,
        reason: effectiveReason ?? `${name} reported ${effectiveStatus}.`,
        targetId: frozenEvidence.targetId,
        ...(frozenEvidence.defectIds ? { defectIds: frozenEvidence.defectIds } : {}),
      }));
    }

    if (effectiveStatus === 'fail') {
      failedChecks.push(Object.freeze({
        checkId: id,
        name,
        category: raw.category,
        status: 'fail',
        provenance: normProv.provenance.kind,
        targetId: frozenEvidence.targetId,
        ...(frozenEvidence.defectIds ? { defectIds: frozenEvidence.defectIds } : {}),
        reason: effectiveReason ?? `${name} failed.`,
      }));
    } else if (effectiveStatus === 'not_run') {
      notRunChecks.push(Object.freeze({
        checkId: id,
        name,
        category: raw.category,
        status: 'not_run',
        provenance: normProv.provenance.kind,
        targetId: frozenEvidence.targetId,
        reason: effectiveReason ?? `${name} was not run.`,
      }));
    } else if (effectiveStatus === 'out_of_scope') {
      outOfScopeChecks.push(Object.freeze({
        checkId: id,
        name,
        category: raw.category,
        status: 'out_of_scope',
        provenance: normProv.provenance.kind,
        targetId: frozenEvidence.targetId,
        reason: effectiveReason ?? `${name} input is outside applicability range.`,
      }));
    }
  }

  const requiredFailed = checks.filter(c => c.required && c.status === 'fail');
  const requiredNotRun = checks.filter(c => c.required && c.status === 'not_run');
  const requiredOutOfScope = checks.filter(c => c.required && c.status === 'out_of_scope');
  const authoritativePassCount = byProvenance.verified_tool.pass + byProvenance.cited_standard.pass;

  let verdict: ReadinessVerdict;
  let summary: string;
  if (requiredFailed.length > 0) {
    verdict = 'not_ready';
    summary = `Not ready: ${requiredFailed.length} required check(s) failed (${requiredFailed.map(c => c.id).join(', ')}).`;
  } else if (checks.length === 0 || requiredNotRun.length > 0 || requiredOutOfScope.length > 0 || counts.pass === 0) {
    verdict = 'incomplete';
    const parts: string[] = [];
    if (checks.length === 0) parts.push('no checks provided');
    if (requiredNotRun.length > 0) parts.push(`${requiredNotRun.length} not_run (${requiredNotRun.map(c => c.id).join(', ')})`);
    if (requiredOutOfScope.length > 0) parts.push(`${requiredOutOfScope.length} out_of_scope (${requiredOutOfScope.map(c => c.id).join(', ')})`);
    if (parts.length === 0 && counts.pass === 0) parts.push('0 checks passed (no applicable checks executed)');
    summary = `Incomplete readiness verification: ${parts.join('; ')}.`;
  } else if (authoritativePassCount === 0) {
    verdict = 'unverified_heuristics_only';
    summary = `Cannot certify ready: ${byProvenance.heuristic.pass} heuristic check(s) passed, but 0 verified_tool or cited_standard checks passed.`;
  } else {
    verdict = 'ready';
    summary = `Ready: ${counts.pass} check(s) passed (verified_tool=${byProvenance.verified_tool.pass}, cited_standard=${byProvenance.cited_standard.pass}, heuristic=${byProvenance.heuristic.pass}).`;
  }

  const totalDeducted = Math.round(deductions.reduce((acc, d) => acc + d.pointsDeducted, 0) * 100) / 100;
  const finalScore = Math.max(0, Math.round((100 - totalDeducted) * 100) / 100);

  const frozenByProvenance = Object.freeze({
    verified_tool: Object.freeze({ ...byProvenance.verified_tool }),
    cited_standard: Object.freeze({ ...byProvenance.cited_standard }),
    heuristic: Object.freeze({ ...byProvenance.heuristic }),
  }) as Readonly<Record<EvidenceProvenanceClass, ReadinessProvenanceBucket>>;

  return Object.freeze({
    schema: 'barocss-manufacturing-readiness' as const,
    contract: READINESS_CONTRACT_VERSION,
    target,
    verdict,
    ready: verdict === 'ready',
    summary,
    checks: Object.freeze(checks),
    counts: Object.freeze(counts),
    byProvenance: frozenByProvenance,
    failedChecks: Object.freeze(failedChecks),
    notRunChecks: Object.freeze(notRunChecks),
    outOfScopeChecks: Object.freeze(outOfScopeChecks),
    unclassifiedCheckIds: Object.freeze(unclassifiedCheckIds),
    score: Object.freeze({
      baseScore: 100 as const,
      finalScore,
      totalDeducted,
      deductions: Object.freeze(deductions),
    }),
  });
}

/** Build verified-tool readiness checks from a `MeshDiagnosis` (or `not_run` entries when disabled). */
export function buildMeshReadinessChecks(
  diagnosis: MeshDiagnosis | null,
  options: { readonly enabled?: boolean; readonly targetId?: string; readonly strict?: boolean } = {},
): readonly ReadinessCheckInput[] {
  const targetId = options.targetId ?? 'mesh:primary';
  const provenance: EvidenceProvenance = { kind: 'verified_tool', tool: 'diagnoseMesh' };
  if (options.enabled === false || diagnosis === null) {
    const reason = options.enabled === false ? 'Mesh diagnosis check was disabled.' : 'Mesh diagnosis was not executed.';
    return [
      { id: 'mesh_watertight', name: 'Mesh Watertightness (No Holes)', category: 'mesh', status: 'not_run', provenance, evidence: { metrics: { executed: false }, targetId }, reason },
      { id: 'mesh_manifold', name: 'Mesh Manifold & Winding', category: 'mesh', status: 'not_run', provenance, evidence: { metrics: { executed: false }, targetId }, reason },
      { id: 'mesh_self_intersections', name: 'Mesh Self-Intersections', category: 'mesh', status: 'not_run', provenance, evidence: { metrics: { executed: false }, targetId }, reason },
    ];
  }

  const holeIds = diagnosis.holes.map((_, i) => `${targetId}#hole:${i}`);
  const watertightPass = diagnosis.closed && diagnosis.holes.length === 0;
  const manifoldIssues = diagnosis.nonManifoldEdges + diagnosis.inconsistentEdges
    + (options.strict ? diagnosis.degenerate + diagnosis.duplicates + diagnosis.floaters : 0);
  const manifoldDefectIds: string[] = [];
  if (diagnosis.nonManifoldEdges > 0) manifoldDefectIds.push(`${targetId}#non_manifold_edges:${diagnosis.nonManifoldEdges}`);
  if (diagnosis.inconsistentEdges > 0) manifoldDefectIds.push(`${targetId}#inconsistent_edges:${diagnosis.inconsistentEdges}`);
  if (options.strict && diagnosis.degenerate > 0) manifoldDefectIds.push(`${targetId}#degenerate:${diagnosis.degenerate}`);
  if (options.strict && diagnosis.duplicates > 0) manifoldDefectIds.push(`${targetId}#duplicates:${diagnosis.duplicates}`);
  if (options.strict && diagnosis.floaters > 0) manifoldDefectIds.push(`${targetId}#floaters:${diagnosis.floaters}`);

  return [
    {
      id: 'mesh_watertight',
      name: 'Mesh Watertightness (No Holes)',
      category: 'mesh',
      status: watertightPass ? 'pass' : 'fail',
      provenance,
      evidence: {
        metrics: {
          closed: diagnosis.closed,
          holes: diagnosis.holes.length,
          triangles: diagnosis.triangles,
        },
        targetId,
        ...(holeIds.length > 0 ? { defectIds: holeIds } : {}),
        detail: watertightPass
          ? `Closed mesh (${diagnosis.triangles} triangles, 0 holes).`
          : `Open mesh with ${diagnosis.holes.length} hole loop(s).`,
      },
      ...(!watertightPass ? { reason: `Mesh is not watertight (${diagnosis.holes.length} open hole loop(s)).` } : {}),
    },
    {
      id: 'mesh_manifold',
      name: 'Mesh Manifold & Winding',
      category: 'mesh',
      status: manifoldIssues === 0 ? 'pass' : 'fail',
      provenance,
      evidence: {
        metrics: {
          nonManifoldEdges: diagnosis.nonManifoldEdges,
          inconsistentEdges: diagnosis.inconsistentEdges,
          degenerate: diagnosis.degenerate,
          duplicates: diagnosis.duplicates,
          floaters: diagnosis.floaters,
        },
        targetId,
        ...(manifoldDefectIds.length > 0 ? { defectIds: manifoldDefectIds } : {}),
      },
      ...(manifoldIssues > 0
        ? { reason: `Mesh has ${diagnosis.nonManifoldEdges} non-manifold edge(s) and ${diagnosis.inconsistentEdges} inconsistent winding edge(s).` }
        : {}),
    },
    {
      id: 'mesh_self_intersections',
      name: 'Mesh Self-Intersections',
      category: 'mesh',
      status: diagnosis.selfIntersections === 0 ? 'pass' : 'fail',
      provenance,
      evidence: {
        metrics: { selfIntersections: diagnosis.selfIntersections },
        targetId,
        ...(diagnosis.selfIntersections > 0 ? { defectIds: [`${targetId}#self_intersections:${diagnosis.selfIntersections}`] } : {}),
      },
      ...(diagnosis.selfIntersections > 0
        ? { reason: `Mesh has ${diagnosis.selfIntersections} self-intersecting triangle pair(s).` }
        : {}),
    },
  ];
}

/** Build verified-tool readiness checks from strict B-Rep validation outputs. */
export function buildBrepReadinessChecks(
  outputs: readonly {
    readonly key: string;
    readonly valid: boolean;
    readonly issueCount: number;
    readonly maximumVertexGap?: number;
    readonly issueCodes?: readonly string[];
  }[] | null,
  options: { readonly enabled?: boolean; readonly applicable?: boolean; readonly targetId?: string } = {},
): readonly ReadinessCheckInput[] {
  const provenance: EvidenceProvenance = { kind: 'verified_tool', tool: 'checkBrep(strict)' };
  const targetId = options.targetId ?? 'brep:document';
  if (options.applicable === false) {
    return [{
      id: 'brep_manifold',
      name: 'Strict B-Rep Manifold Validity',
      category: 'brep',
      status: 'not_applicable',
      provenance,
      evidence: { metrics: { applicable: false }, targetId },
      reason: 'Input is mesh-only with no analytic B-Rep solids.',
    }];
  }
  if (options.enabled === false || outputs === null) {
    return [{
      id: 'brep_manifold',
      name: 'Strict B-Rep Manifold Validity',
      category: 'brep',
      status: 'not_run',
      provenance,
      evidence: { metrics: { executed: false }, targetId },
      reason: options.enabled === false ? 'Strict B-Rep topology check was disabled.' : 'No B-Rep solids were evaluated.',
    }];
  }
  if (outputs.length === 0) {
    return [{
      id: 'brep_manifold',
      name: 'Strict B-Rep Manifold Validity',
      category: 'brep',
      status: 'not_run',
      provenance,
      evidence: { metrics: { bodyCount: 0 }, targetId },
      reason: 'Document produced 0 solid B-Rep outputs.',
    }];
  }
  const hasNonFiniteGap = (o: { readonly maximumVertexGap?: number }): boolean =>
    o.maximumVertexGap !== undefined && !Number.isFinite(o.maximumVertexGap);
  const failing = outputs.filter(o => !o.valid || hasNonFiniteGap(o));
  const totalIssues = outputs.reduce((acc, o) => acc + o.issueCount + (hasNonFiniteGap(o) ? 1 : 0), 0);
  const finiteGaps = outputs
    .map(o => o.maximumVertexGap)
    .filter((g): g is number => g !== undefined && Number.isFinite(g));
  const nonFiniteGapCount = outputs.filter(hasNonFiniteGap).length;
  const maxGap = finiteGaps.length > 0 ? Math.max(0, ...finiteGaps) : 0;
  const defectIds = failing.flatMap(f => {
    const base = f.issueCodes && f.issueCodes.length > 0
      ? f.issueCodes.map((code, idx) => `body:${f.key}#${code}:${idx}`)
      : (!f.valid ? [`body:${f.key}#brep_invalid`] : []);
    return hasNonFiniteGap(f) ? [...base, `body:${f.key}#non_finite_vertex_gap`] : base;
  });
  return [{
    id: 'brep_manifold',
    name: 'Strict B-Rep Manifold Validity',
    category: 'brep',
    status: failing.length === 0 ? 'pass' : 'fail',
    provenance,
    evidence: {
      metrics: {
        bodyCount: outputs.length,
        validBodies: outputs.length - failing.length,
        issueCount: totalIssues,
        maximumVertexGapMM: Math.round(maxGap * 1e6) / 1e6,
        ...(nonFiniteGapCount > 0 ? { nonFiniteGapCount } : {}),
      },
      targetId: failing.length > 0 ? `body:${failing[0].key}` : `body:${outputs[0].key}`,
      ...(defectIds.length > 0 ? { defectIds } : {}),
    },
    ...(failing.length > 0
      ? {
          reason: nonFiniteGapCount > 0 && failing.every(f => f.valid)
            ? `${nonFiniteGapCount} B-Rep solid(s) reported a non-finite vertex gap.`
            : `${failing.length} B-Rep solid(s) failed strict validity (${totalIssues} total issue(s)).`,
        }
      : {}),
  }];
}

/** Build DFM wall-thickness / CNC / mold readiness checks (supporting both verified_tool and cited_standard). */
export function buildDfmReadinessChecks(
  dfm: {
    readonly bodyKey: string;
    readonly minWallThresholdMM: number;
    readonly globalMinThicknessMM: number;
    readonly passedMinWall: boolean;
    readonly passedMaxWall?: boolean;
    readonly globalMaxThicknessMM?: number;
    readonly unreachableFeatureCount?: number;
    readonly criticalCncIssueCount?: number;
    readonly undercutRegionCount?: number;
  } | null,
  options: {
    readonly enabled?: boolean;
    readonly applicable?: boolean;
    readonly targetId?: string;
    readonly wallCitation?: string;
    readonly wallApplicabilityRange?: CitedApplicabilityRange;
  } = {},
): readonly ReadinessCheckInput[] {
  const targetId = options.targetId ?? (dfm ? `body:${dfm.bodyKey}` : 'dfm:primary');
  const wallProvenance: EvidenceProvenance = options.wallCitation && options.wallApplicabilityRange
    ? {
        kind: 'cited_standard',
        tool: 'analyzeWallThicknessField',
        citation: options.wallCitation,
        applicabilityRange: {
          ...options.wallApplicabilityRange,
          ...(dfm ? { observedInput: dfm.globalMinThicknessMM } : {}),
        },
      }
    : { kind: 'verified_tool', tool: 'analyzeWallThicknessField' };
  const cncProvenance: EvidenceProvenance = { kind: 'verified_tool', tool: 'analyzeCncMachinability' };

  if (options.applicable === false) {
    return [
      { id: 'dfm_wall_thickness', name: 'DFM Wall Thickness', category: 'dfm', status: 'not_applicable', provenance: wallProvenance, evidence: { metrics: { applicable: false }, targetId }, reason: 'DFM B-Rep checks are not applicable to raw triangle-only meshes.' },
    ];
  }
  if (options.enabled === false || dfm === null) {
    const reason = options.enabled === false ? 'DFM analysis check was disabled.' : 'DFM analysis was not executed.';
    return [
      { id: 'dfm_wall_thickness', name: 'DFM Wall Thickness', category: 'dfm', status: 'not_run', provenance: wallProvenance, evidence: { metrics: { executed: false }, targetId }, reason },
      { id: 'dfm_cnc_machinability', name: 'DFM CNC Machinability', category: 'dfm', status: 'not_run', provenance: cncProvenance, evidence: { metrics: { executed: false }, targetId }, reason },
    ];
  }

  const minWallFinite = Number.isFinite(dfm.globalMinThicknessMM) && Number.isFinite(dfm.minWallThresholdMM);
  const maxWallFinite = dfm.globalMaxThicknessMM === undefined || Number.isFinite(dfm.globalMaxThicknessMM);
  const wallPassed = minWallFinite && maxWallFinite && dfm.passedMinWall && (dfm.passedMaxWall !== false);
  const wallDefects: string[] = [];
  if (!minWallFinite || !maxWallFinite) wallDefects.push(`${targetId}#non_finite_wall_measurement`);
  else {
    if (!dfm.passedMinWall) wallDefects.push(`${targetId}#thin_wall:${dfm.globalMinThicknessMM}mm`);
    if (dfm.passedMaxWall === false) wallDefects.push(`${targetId}#thick_wall:${dfm.globalMaxThicknessMM ?? 0}mm`);
  }

  const unreachable = Number.isFinite(dfm.unreachableFeatureCount ?? 0) ? (dfm.unreachableFeatureCount ?? 0) : 1;
  const criticalCnc = Number.isFinite(dfm.criticalCncIssueCount ?? 0) ? (dfm.criticalCncIssueCount ?? 0) : 1;
  const cncPassed = unreachable === 0 && criticalCnc === 0;
  const cncDefects: string[] = [];
  if (unreachable > 0) cncDefects.push(`${targetId}#unreachable_features:${unreachable}`);
  if (criticalCnc > 0) cncDefects.push(`${targetId}#cnc_errors:${criticalCnc}`);

  return [
    {
      id: 'dfm_wall_thickness',
      name: 'DFM Wall Thickness',
      category: 'dfm',
      status: wallPassed ? 'pass' : 'fail',
      provenance: wallProvenance,
      evidence: {
        metrics: {
          ...(Number.isFinite(dfm.minWallThresholdMM) ? { minWallThresholdMM: dfm.minWallThresholdMM } : {}),
          ...(Number.isFinite(dfm.globalMinThicknessMM) ? { globalMinThicknessMM: dfm.globalMinThicknessMM } : {}),
          ...(dfm.globalMaxThicknessMM !== undefined && Number.isFinite(dfm.globalMaxThicknessMM)
            ? { globalMaxThicknessMM: dfm.globalMaxThicknessMM }
            : {}),
          ...(!minWallFinite || !maxWallFinite ? { validMeasurement: false } : {}),
        },
        targetId,
        ...(wallDefects.length > 0 ? { defectIds: wallDefects } : {}),
      },
      ...(!wallPassed
        ? {
            reason: !minWallFinite || !maxWallFinite
              ? 'DFM wall thickness solver produced a non-finite measurement.'
              : `Measured minimum wall thickness ${dfm.globalMinThicknessMM} mm violates threshold ${dfm.minWallThresholdMM} mm.`,
          }
        : {}),
    },
    {
      id: 'dfm_cnc_machinability',
      name: 'DFM CNC Machinability',
      category: 'dfm',
      status: cncPassed ? 'pass' : 'fail',
      provenance: cncProvenance,
      evidence: {
        metrics: {
          unreachableFeatureCount: unreachable,
          criticalCncIssueCount: criticalCnc,
          undercutRegionCount: dfm.undercutRegionCount ?? 0,
        },
        targetId,
        ...(cncDefects.length > 0 ? { defectIds: cncDefects } : {}),
      },
      ...(!cncPassed
        ? { reason: `CNC machinability found ${unreachable} unreachable feature(s) and ${criticalCnc} error(s).` }
        : {}),
    },
  ];
}

/** Build verified-tool readiness check for export artifact validation (or `not_run` when disabled). */
export function buildExportReadinessCheck(
  validation: {
    readonly format: string;
    readonly valid: boolean;
    readonly targetId?: string;
    readonly bytes?: number;
    readonly triangleCount?: number;
    readonly error?: string;
  } | null,
  options: { readonly enabled?: boolean; readonly targetId?: string } = {},
): ReadinessCheckInput {
  const provenance: EvidenceProvenance = { kind: 'verified_tool', tool: 'exportValidation' };
  const targetId = validation?.targetId ?? options.targetId ?? 'export:artifact';
  if (options.enabled === false || validation === null) {
    return {
      id: 'export_validation',
      name: 'Export Artifact Validation',
      category: 'export',
      status: 'not_run',
      provenance,
      evidence: { metrics: { executed: false }, targetId },
      reason: options.enabled === false ? 'Export validation check was disabled.' : 'Export validation was not run.',
    };
  }
  return {
    id: 'export_validation',
    name: `Export Artifact Validation (${validation.format.toUpperCase()})`,
    category: 'export',
    status: validation.valid ? 'pass' : 'fail',
    provenance,
    evidence: {
      metrics: {
        format: validation.format,
        valid: validation.valid,
        ...(validation.bytes !== undefined ? { bytes: validation.bytes } : {}),
        ...(validation.triangleCount !== undefined ? { triangleCount: validation.triangleCount } : {}),
      },
      targetId,
      ...(!validation.valid ? { defectIds: [`${targetId}#export_invalid:${validation.format}`] } : {}),
    },
    ...(!validation.valid ? { reason: validation.error ?? `Export validation failed for ${validation.format}.` } : {}),
  };
}

/** Convert a `ManufacturingReadinessReport` into a hash-bound 5-state `EvidenceReport`. */
export function readinessReportToEvidenceReport(
  report: ManufacturingReadinessReport,
  options: {
    readonly checkerVersion: string;
    readonly surface: EvidenceSurface;
    readonly inputs: EvidenceInputBindings;
    readonly strict?: boolean;
  },
): EvidenceReport {
  const checks: EvidenceCheckInput[] = report.checks.map(c => {
    const isCitedOos = c.status === 'out_of_scope' && c.provenance.kind === 'cited_standard' && Boolean(c.provenance.applicabilityRange);
    const status =
      c.status === 'pass'
        ? 'PASS'
        : c.status === 'fail'
          ? 'FAIL'
          : c.status === 'not_run' || (c.status === 'out_of_scope' && !isCitedOos)
            ? 'NOT_RUN'
            : 'SKIP';
    const metricKey = Object.keys(c.evidence.metrics)[0] ?? 'status';
    const metricVal = Object.keys(c.evidence.metrics).length > 0 ? c.evidence.metrics[metricKey] : c.status;
    const provenance =
      isCitedOos
        ? {
            ...c.provenance,
            applicabilityRange: Array.isArray(c.provenance.applicabilityRange)
              ? c.provenance.applicabilityRange.map((r, i) => (i === 0 ? { ...r, outOfScope: true } : r))
              : { ...(c.provenance.applicabilityRange as CitedApplicabilityRange), outOfScope: true },
          }
        : c.provenance;
    return {
      id: c.id,
      name: c.name,
      status,
      ...(c.provenanceDeclared ? { provenance } : {}),
      ...(c.status === 'out_of_scope' && !isCitedOos ? { gap: 'cannot_measure' as const } : {}),
      ...(status === 'PASS' || status === 'FAIL'
        ? {
            observation: {
              metric: metricKey,
              observed: metricVal,
              detail: c.evidence.detail ?? `target=${c.evidence.targetId}`,
            },
          }
        : {}),
      ...(c.reason !== undefined ? { reason: c.reason } : {}),
      meta: {
        category: c.category,
        targetId: c.evidence.targetId,
        ...(c.evidence.defectIds ? { defectIds: c.evidence.defectIds } : {}),
        readinessStatus: c.status,
      },
    };
  });
  return buildEvidenceReport({
    checkerVersion: options.checkerVersion,
    surface: options.surface,
    checks,
    inputs: options.inputs,
    strict: options.strict ?? true,
  });
}

export { EVIDENCE_PROVENANCE_CLASSES };
