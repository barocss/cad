// Hash-bound EvidenceReport wrappers for CAE analysis reports (FEA, thermal, DFM, tolerance) (#4443).
// Reuses the shared 5-state evidence vocabulary and SHA-256 freshness verifier from `@barocss/cad`.
import {
  buildEvidenceReport,
  verifyEvidenceReportFreshness,
  type EvidenceCheckInput,
  type EvidenceFreshnessResult,
  type EvidenceGapKind,
  type EvidenceInputBindings,
  type EvidenceObservation,
  type EvidenceReport,
  type EvidenceStatus,
  type EvidenceSurface,
} from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';

export const ANALYSIS_KINDS = Object.freeze([
  'fea',
  'dfm',
  'thermal',
  'tolerance',
  'interference',
  'clearance',
] as const);
export type AnalysisKind = (typeof ANALYSIS_KINDS)[number];

export const ANALYSIS_EVIDENCE_CHECKER_VERSION = 'barocss-cad-cae-v1';

export interface MeshConvergencePolicy {
  /** Default relative change threshold (%) above which a mesh is marked unconverged. */
  readonly defaultThresholdPct: number;
  /** Whether a multi-level mesh refinement sweep runs automatically by default. */
  readonly runSweepByDefault: boolean;
  /** Policy when a sweep ran and reported `meshConverged: false`. */
  readonly whenUnconverged: 'warn' | 'fail';
  /** Gap classification recorded when no mesh refinement sweep was run. */
  readonly whenNotRun: 'not_attempted';
  /** Human-readable explanation of the policy defaults. */
  readonly rationale: string;
}

/** Explicit default mesh convergence policy for FEA and thermal analyses (#4443). */
export const DEFAULT_MESH_CONVERGENCE_POLICY: MeshConvergencePolicy = Object.freeze({
  defaultThresholdPct: 5,
  runSweepByDefault: false,
  whenUnconverged: 'warn',
  whenNotRun: 'not_attempted',
  rationale:
    'Single-resolution voxel solves run by default for bounded latency; enable meshConvergenceSweep to verify discretization error within the 5% threshold. Unverified sweeps remain NOT_RUN under strict evidence gates.',
});

const ANALYSIS_DISPLAY_NAMES: Readonly<Record<AnalysisKind, string>> = Object.freeze({
  fea: 'FEA Structural Analysis',
  dfm: 'DFM Manufacturability Analysis',
  thermal: 'Thermal Conduction Analysis',
  tolerance: 'Tolerance Stack-Up Analysis',
  interference: 'Assembly Interference Check',
  clearance: 'Assembly Clearance Check',
});

/** Canonical doc + spec input bindings matching `checkDocument` verbatim. */
export function buildDocEvidenceInputs(
  doc?: StudioDoc,
  overrides?: { readonly docCanonical?: string; readonly specCanonical?: string; readonly artifactCanonical?: string },
): EvidenceInputBindings {
  const docCanonical = overrides?.docCanonical ?? (doc ? `${revisionOf(doc)}:${digestOf(doc)}` : undefined);
  const specCanonical =
    overrides?.specCanonical ?? (doc?.requirements?.length ? JSON.stringify(doc.requirements) : undefined);
  return {
    ...(docCanonical !== undefined ? { docCanonical } : {}),
    ...(specCanonical !== undefined ? { specCanonical } : {}),
    ...(overrides?.artifactCanonical !== undefined ? { artifactCanonical: overrides.artifactCanonical } : {}),
  };
}

export interface BuildAnalysisEvidenceInput {
  readonly kind: AnalysisKind;
  readonly passed: boolean;
  readonly status?: EvidenceStatus;
  readonly observation?: EvidenceObservation;
  readonly reason?: string;
  readonly gap?: EvidenceGapKind;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly doc?: StudioDoc;
  readonly docCanonical?: string;
  readonly specCanonical?: string;
  readonly artifactCanonical?: string;
  readonly surface?: EvidenceSurface;
  readonly strict?: boolean;
  readonly checkerVersion?: string;
  /** Applicable to FEA and thermal solves. */
  readonly convergenceSweepRun?: boolean;
  readonly meshConverged?: boolean;
  readonly convergenceThresholdPct?: number;
  readonly convergencePolicy?: MeshConvergencePolicy;
}

/** Builds a SHA-256 hash-bound `EvidenceReport` wrapping a CAE analysis result. */
export function buildAnalysisEvidenceReport(input: BuildAnalysisEvidenceInput): EvidenceReport {
  const status: EvidenceStatus = input.status ?? (input.passed ? 'PASS' : 'FAIL');
  const primaryCheck: EvidenceCheckInput = {
    id: `analysis:${input.kind}`,
    name: ANALYSIS_DISPLAY_NAMES[input.kind],
    status,
    ...(status === 'PASS' ? {} : { gap: input.gap ?? (status === 'NOT_RUN' ? 'not_attempted' : 'failed') }),
    ...(input.observation ? { observation: input.observation } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.meta ? { meta: input.meta } : {}),
  };

  const checks: EvidenceCheckInput[] = [primaryCheck];
  if (input.kind === 'fea' || input.kind === 'thermal') {
    const policy = input.convergencePolicy ?? DEFAULT_MESH_CONVERGENCE_POLICY;
    const threshold = input.convergenceThresholdPct ?? policy.defaultThresholdPct;
    if (input.convergenceSweepRun === true) {
      checks.push(
        input.meshConverged === true
          ? {
              id: `mesh-convergence:${input.kind}`,
              name: `${ANALYSIS_DISPLAY_NAMES[input.kind]} Mesh Convergence`,
              status: 'PASS',
              observation: {
                metric: 'mesh_converged',
                observed: true,
                expected: true,
                unit: `%<=${threshold}`,
              },
            }
          : {
              id: `mesh-convergence:${input.kind}`,
              name: `${ANALYSIS_DISPLAY_NAMES[input.kind]} Mesh Convergence`,
              status: 'FAIL',
              gap: 'failed',
              reason: `Mesh refinement sweep did not converge within ${threshold}% threshold.`,
              observation: {
                metric: 'mesh_converged',
                observed: false,
                expected: true,
                unit: `%<=${threshold}`,
              },
            },
      );
    } else {
      checks.push({
        id: `mesh-convergence:${input.kind}`,
        name: `${ANALYSIS_DISPLAY_NAMES[input.kind]} Mesh Convergence`,
        status: 'NOT_RUN',
        gap: policy.whenNotRun,
        reason: `Mesh convergence sweep was not run (default threshold policy: ${threshold}%).`,
      });
    }
  }

  return buildEvidenceReport({
    checkerVersion: input.checkerVersion ?? ANALYSIS_EVIDENCE_CHECKER_VERSION,
    surface: input.surface ?? 'cli',
    strict: input.strict ?? false,
    inputs: buildDocEvidenceInputs(input.doc, {
      docCanonical: input.docCanonical,
      specCanonical: input.specCanonical,
      artifactCanonical: input.artifactCanonical,
    }),
    checks,
  });
}

/** Verifies whether a previously captured analysis `EvidenceReport` is still fresh for `doc`. */
export function verifyAnalysisEvidenceFreshness(
  report: EvidenceReport,
  doc?: StudioDoc,
  options?: { readonly docCanonical?: string; readonly specCanonical?: string; readonly checkerVersion?: string },
): EvidenceFreshnessResult {
  return verifyEvidenceReportFreshness(report, {
    ...(options?.checkerVersion !== undefined ? { checkerVersion: options.checkerVersion } : {}),
    inputs: buildDocEvidenceInputs(doc, {
      docCanonical: options?.docCanonical,
      specCanonical: options?.specCanonical,
    }),
  });
}
