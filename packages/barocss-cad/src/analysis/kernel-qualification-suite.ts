// #1664: Fail-closed structural qualification gate for multi-agent WebMCP CAD benchmark delivery.
// Enforces a pinned scenario manifest (ID, scope, revision), rejects empty/missing/duplicate/unexpected
// or mismatched-revision outcomes with explicit reasons, and keeps live provider execution and
// independent geometry/native-file verification strictly separate from structural qualification.

import {
  buildEvidenceReport,
  type EvidenceCheckInput,
  type EvidenceInputBindings,
  type EvidenceReport,
} from './evidence-vocabulary.js';

export type AgentScenarioScope = 'part' | 'assembly' | 'drawing' | 'automation';

const VALID_SCOPES = new Set<string>(['part', 'assembly', 'drawing', 'automation']);

export interface AgentScenarioManifestEntry {
  readonly scenarioId: string;
  readonly scope: AgentScenarioScope;
  readonly revision: string;
}

export interface AgentQualificationManifest {
  readonly scenarios: readonly AgentScenarioManifestEntry[];
  readonly pinnedRevision?: string;
}

export interface AgentScenarioOutcome {
  readonly scenarioId: string;
  readonly scope: AgentScenarioScope;
  /** Pinned model/document revision evaluated (supports `revision` or legacy `version` field). */
  readonly revision?: string;
  readonly version?: string;
  readonly webMcpL2Parity: boolean;
  readonly passed: boolean;
  /** Separate verification evidence flags; never assumed true by structural manifest checks. */
  readonly liveProviderExecuted?: boolean;
  readonly independentGeometryChecked?: boolean;
  readonly nativeFileChecked?: boolean;
}

export interface AgentScopeMismatch {
  readonly scenarioId: string;
  readonly expected: AgentScenarioScope;
  readonly actual: string;
}

export interface AgentRevisionMismatch {
  readonly scenarioId: string;
  readonly expected: string;
  readonly actual: string;
}

export interface AgentExternalVerificationReport {
  readonly liveProviderVerified: boolean;
  readonly independentGeometryVerified: boolean;
  readonly nativeFileVerified: boolean;
  readonly liveProviderScenarioIds: readonly string[];
  readonly independentGeometryScenarioIds: readonly string[];
  readonly nativeFileScenarioIds: readonly string[];
}

export interface MultiAgentQualificationResult {
  readonly qualified: boolean;
  readonly structureQualified: boolean;
  readonly passRate: number;
  readonly l2ParityRate: number;
  readonly scopesCovered: readonly AgentScenarioScope[];
  readonly expectedScenarioIds: readonly string[];
  readonly matchedScenarioIds: readonly string[];
  readonly missingScenarioIds: readonly string[];
  readonly duplicateScenarioIds: readonly string[];
  readonly unexpectedScenarioIds: readonly string[];
  readonly scopeMismatches: readonly AgentScopeMismatch[];
  readonly revisionMismatches: readonly AgentRevisionMismatch[];
  readonly failedScenarioIds: readonly string[];
  readonly l2ParityFailedScenarioIds: readonly string[];
  readonly reasons: readonly string[];
  readonly externalVerification: AgentExternalVerificationReport;
}

/**
 * Builds the frozen B01/B05/B06/B09 qualification manifest pinned to a specific revision.
 */
export function createFrozenB01B05B06B09Manifest(
  revision: string,
  options: { readonly b09Scope?: AgentScenarioScope } = {},
): AgentQualificationManifest {
  const rev = revision.trim();
  const b09Scope = options.b09Scope ?? 'automation';
  return {
    pinnedRevision: rev,
    scenarios: [
      { scenarioId: 'B01', scope: 'part', revision: rev },
      { scenarioId: 'B05', scope: 'assembly', revision: rev },
      { scenarioId: 'B06', scope: 'drawing', revision: rev },
      { scenarioId: 'B09', scope: b09Scope, revision: rev },
    ],
  };
}

/**
 * Verifies multi-agent WebMCP scenario outcomes against an explicit pinned manifest.
 * Fails closed on omitted/invalid manifests, empty results, missing/duplicate/unexpected IDs,
 * scope or revision mismatches, failed checks, or missing WebMCP L2 parity.
 */
export function verifyMultiAgentWebMcpDelivery(
  outcomes: readonly AgentScenarioOutcome[],
  manifest?: AgentQualificationManifest,
): MultiAgentQualificationResult {
  const reasons: string[] = [];
  const list = Array.isArray(outcomes) ? outcomes : [];
  if (!Array.isArray(outcomes)) {
    reasons.push('Outcomes must be an array.');
  }

  const expectedById = new Map<string, AgentScenarioManifestEntry>();
  const expectedScenarioIds: string[] = [];
  let manifestValid = true;

  if (!manifest || !Array.isArray(manifest.scenarios) || manifest.scenarios.length === 0) {
    manifestValid = false;
    reasons.push('Expected scenario manifest with non-empty scenarios (scenarioId, scope, revision) is required.');
  } else {
    const pinned = manifest.pinnedRevision !== undefined ? manifest.pinnedRevision.trim() : undefined;
    if (manifest.pinnedRevision !== undefined && !pinned) {
      manifestValid = false;
      reasons.push('Manifest pinnedRevision must be non-empty when specified.');
    }
    for (let i = 0; i < manifest.scenarios.length; i++) {
      const entry = manifest.scenarios[i];
      const id = typeof entry?.scenarioId === 'string' ? entry.scenarioId.trim() : '';
      const scope = typeof entry?.scope === 'string' ? entry.scope : '';
      const rev = typeof entry?.revision === 'string' ? entry.revision.trim() : '';
      if (!id) {
        manifestValid = false;
        reasons.push(`Manifest entry #${i} is missing a non-empty scenarioId.`);
        continue;
      }
      if (expectedById.has(id)) {
        manifestValid = false;
        reasons.push(`Manifest contains duplicate expected scenarioId "${id}".`);
        continue;
      }
      if (!VALID_SCOPES.has(scope)) {
        manifestValid = false;
        reasons.push(`Manifest entry "${id}" has invalid scope "${scope}".`);
        continue;
      }
      if (!rev) {
        manifestValid = false;
        reasons.push(`Manifest entry "${id}" is missing a non-empty revision.`);
        continue;
      }
      if (pinned && rev !== pinned) {
        manifestValid = false;
        reasons.push(`Manifest entry "${id}" revision "${rev}" does not match pinnedRevision "${pinned}".`);
        continue;
      }
      expectedById.set(id, { scenarioId: id, scope: scope as AgentScenarioScope, revision: rev });
      expectedScenarioIds.push(id);
    }
  }

  if (list.length === 0) {
    reasons.push('No scenario outcomes provided (empty result set cannot qualify).');
  }

  const seenIds = new Set<string>();
  const matchedScenarioIds: string[] = [];
  const duplicateScenarioIds: string[] = [];
  const unexpectedScenarioIds: string[] = [];
  const scopeMismatches: AgentScopeMismatch[] = [];
  const revisionMismatches: AgentRevisionMismatch[] = [];
  const failedScenarioIds: string[] = [];
  const l2ParityFailedScenarioIds: string[] = [];
  const scopesCoveredSet = new Set<AgentScenarioScope>();
  const distinctRevisions = new Set<string>();

  const liveProviderScenarioIds: string[] = [];
  const independentGeometryScenarioIds: string[] = [];
  const nativeFileScenarioIds: string[] = [];

  let matchedPassedCount = 0;
  let matchedL2ParityCount = 0;

  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    const id = typeof o?.scenarioId === 'string' ? o.scenarioId.trim() : '';
    const rev = typeof o?.revision === 'string'
      ? o.revision.trim()
      : typeof o?.version === 'string'
        ? o.version.trim()
        : '';
    const scopeValid = typeof o?.scope === 'string' && VALID_SCOPES.has(o.scope);

    if (!id) {
      reasons.push(`Outcome #${i} is missing a non-empty scenarioId.`);
      continue;
    }
    if (scopeValid) {
      scopesCoveredSet.add(o.scope);
    } else {
      reasons.push(`Outcome "${id}" has invalid scope "${String(o?.scope)}".`);
    }
    if (!rev) {
      reasons.push(`Outcome "${id}" is missing a non-empty revision/version.`);
    } else {
      distinctRevisions.add(rev);
    }

    const isDuplicate = seenIds.has(id);
    seenIds.add(id);
    if (isDuplicate) {
      if (!duplicateScenarioIds.includes(id)) duplicateScenarioIds.push(id);
      reasons.push(`Duplicate outcome for scenarioId "${id}".`);
    }

    if (o.passed !== true) {
      if (!failedScenarioIds.includes(id)) failedScenarioIds.push(id);
      reasons.push(`Scenario "${id}" did not pass.`);
    }
    if (o.webMcpL2Parity !== true) {
      if (!l2ParityFailedScenarioIds.includes(id)) l2ParityFailedScenarioIds.push(id);
      reasons.push(`Scenario "${id}" failed WebMCP L2 parity.`);
    }

    if (!manifestValid) {
      continue;
    }

    const expected = expectedById.get(id);
    if (!expected) {
      if (!unexpectedScenarioIds.includes(id)) unexpectedScenarioIds.push(id);
      reasons.push(`Unexpected scenarioId "${id}" is not in the pinned manifest.`);
      continue;
    }

    let entryValid = !isDuplicate;
    if (o.scope !== expected.scope) {
      entryValid = false;
      scopeMismatches.push({ scenarioId: id, expected: expected.scope, actual: String(o.scope) });
      reasons.push(`Scenario "${id}" scope "${String(o.scope)}" does not match expected "${expected.scope}".`);
    }
    if (rev !== expected.revision) {
      entryValid = false;
      revisionMismatches.push({ scenarioId: id, expected: expected.revision, actual: rev || '(empty)' });
      reasons.push(`Scenario "${id}" revision "${rev || '(empty)'}" does not match expected "${expected.revision}".`);
    }

    if (entryValid) {
      matchedScenarioIds.push(id);
      if (o.passed === true) matchedPassedCount++;
      if (o.webMcpL2Parity === true) matchedL2ParityCount++;
      if (o.liveProviderExecuted === true) liveProviderScenarioIds.push(id);
      if (o.independentGeometryChecked === true) independentGeometryScenarioIds.push(id);
      if (o.nativeFileChecked === true) nativeFileScenarioIds.push(id);
    }
  }

  if (!manifestValid && distinctRevisions.size > 1) {
    reasons.push(`Outcomes span multiple inconsistent revisions: ${[...distinctRevisions].join(', ')}.`);
  }

  const missingScenarioIds: string[] = [];
  if (manifestValid) {
    for (const id of expectedScenarioIds) {
      if (!seenIds.has(id)) {
        missingScenarioIds.push(id);
        reasons.push(`Missing required scenarioId "${id}" from pinned manifest.`);
      }
    }
  }

  const denom = manifestValid ? expectedScenarioIds.length : list.length;
  const passRate = denom > 0
    ? (manifestValid ? matchedPassedCount : list.filter(o => o?.passed === true).length) / denom
    : 0;
  const l2ParityRate = denom > 0
    ? (manifestValid ? matchedL2ParityCount : list.filter(o => o?.webMcpL2Parity === true).length) / denom
    : 0;

  const structureQualified =
    manifestValid
    && list.length === expectedScenarioIds.length
    && matchedScenarioIds.length === expectedScenarioIds.length
    && missingScenarioIds.length === 0
    && duplicateScenarioIds.length === 0
    && unexpectedScenarioIds.length === 0
    && scopeMismatches.length === 0
    && revisionMismatches.length === 0
    && failedScenarioIds.length === 0
    && l2ParityFailedScenarioIds.length === 0
    && reasons.length === 0;

  const expectedCount = expectedScenarioIds.length;
  const externalVerification: AgentExternalVerificationReport = {
    liveProviderVerified: structureQualified && expectedCount > 0 && liveProviderScenarioIds.length === expectedCount,
    independentGeometryVerified: structureQualified && expectedCount > 0 && independentGeometryScenarioIds.length === expectedCount,
    nativeFileVerified: structureQualified && expectedCount > 0 && nativeFileScenarioIds.length === expectedCount,
    liveProviderScenarioIds,
    independentGeometryScenarioIds,
    nativeFileScenarioIds,
  };

  return {
    qualified: structureQualified,
    structureQualified,
    passRate,
    l2ParityRate,
    scopesCovered: [...scopesCoveredSet],
    expectedScenarioIds,
    matchedScenarioIds,
    missingScenarioIds,
    duplicateScenarioIds,
    unexpectedScenarioIds,
    scopeMismatches,
    revisionMismatches,
    failedScenarioIds,
    l2ParityFailedScenarioIds,
    reasons,
    externalVerification,
  };
}

/**
 * Convert a `MultiAgentQualificationResult` into the canonical hash-bound 5-state `EvidenceReport`
 * separating correctness Gate (`PASS`/`FAIL`/`NOT_RUN`) from scenario Coverage.
 */
export function qualificationToEvidenceReport(
  result: MultiAgentQualificationResult,
  options: {
    readonly checkerVersion: string;
    readonly inputs: EvidenceInputBindings;
    readonly strict?: boolean;
  },
): EvidenceReport {
  const failedSet = new Set(result.failedScenarioIds);
  const parityFailedSet = new Set(result.l2ParityFailedScenarioIds);
  const missingSet = new Set(result.missingScenarioIds);
  const scopeMismatchMap = new Map(result.scopeMismatches.map(m => [m.scenarioId, m]));
  const revMismatchMap = new Map(result.revisionMismatches.map(m => [m.scenarioId, m]));

  const checks: EvidenceCheckInput[] = [];
  for (const id of result.expectedScenarioIds) {
    if (missingSet.has(id)) {
      checks.push({
        id,
        name: `Scenario ${id}`,
        status: 'NOT_RUN',
        gap: 'not_attempted',
        reason: `Missing required scenarioId "${id}" from pinned manifest.`,
      });
      continue;
    }
    const sm = scopeMismatchMap.get(id);
    const rm = revMismatchMap.get(id);
    if (sm || rm || failedSet.has(id) || parityFailedSet.has(id)) {
      const reasons: string[] = [];
      if (sm) reasons.push(`scope mismatch (${sm.actual} != ${sm.expected})`);
      if (rm) reasons.push(`revision mismatch (${rm.actual} != ${rm.expected})`);
      if (failedSet.has(id)) reasons.push('scenario failed');
      if (parityFailedSet.has(id)) reasons.push('L2 parity failed');
      checks.push({
        id,
        name: `Scenario ${id}`,
        status: 'FAIL',
        gap: 'failed',
        observation: { metric: 'qualification_scenario', observed: false, expected: true, detail: reasons.join('; ') },
        reason: reasons.join('; '),
      });
      continue;
    }
    checks.push({
      id,
      name: `Scenario ${id}`,
      status: 'PASS',
      observation: { metric: 'qualification_scenario', observed: true, expected: true },
    });
  }

  if (result.duplicateScenarioIds.length > 0) {
    checks.push({
      id: 'manifest_duplicates',
      name: 'Manifest Duplicate Scenario Check',
      status: 'FAIL',
      gap: 'failed',
      observation: {
        metric: 'duplicate_scenario_count',
        observed: result.duplicateScenarioIds.length,
        expected: 0,
        detail: result.duplicateScenarioIds.join(', '),
      },
      reason: `Duplicate scenario IDs in outcomes: ${result.duplicateScenarioIds.join(', ')}.`,
    });
  }

  if (result.unexpectedScenarioIds.length > 0) {
    checks.push({
      id: 'manifest_unexpected',
      name: 'Manifest Unexpected Scenario Check',
      status: 'FAIL',
      gap: 'failed',
      observation: {
        metric: 'unexpected_scenario_count',
        observed: result.unexpectedScenarioIds.length,
        expected: 0,
        detail: result.unexpectedScenarioIds.join(', '),
      },
      reason: `Unexpected scenario IDs outside pinned manifest: ${result.unexpectedScenarioIds.join(', ')}.`,
    });
  }

  if (!result.structureQualified && !checks.some(c => c.status === 'FAIL' || c.status === 'ERROR' || c.status === 'NOT_RUN')) {
    checks.push({
      id: 'manifest_validity',
      name: 'Manifest Structural Validity',
      status: 'ERROR',
      gap: 'cannot_measure',
      reason: result.reasons.join('; ') || 'Qualification manifest failed structural validation.',
    });
  }

  return buildEvidenceReport({
    checkerVersion: options.checkerVersion,
    surface: 'oracle',
    checks,
    inputs: options.inputs,
    strict: options.strict ?? true,
  });
}
