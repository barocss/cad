import { bodyName } from '@barocss/cad-model/app/bodies';
import { mateLabel, type Mate, type Problem as AssemblyProblem } from '@barocss/cad-model/assembly/mates';
import { expectedOf } from '@barocss/cad-model/chat/spec';
import { featureLabel, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { featureId } from '@barocss/cad-model/engine/ids';
import type { Problem as RefProblem } from '@barocss/cad-model/engine/references';
import type { Outcome, Requirement } from '@barocss/cad-model/engine/schema/spec';
import type { DfmSpatialPin } from '@barocss/cad-model/mfg';
import type { InterferenceReport } from './checkInterference';

export type HealthStatus = 'ok' | 'warn' | 'fail' | 'idle';
export type HealthItemCategory = 'spec' | 'interference' | 'dfm' | 'evaluation' | 'reference' | 'assembly' | 'stability';
export type HealthItemSeverity = 'fail' | 'warn';

export interface StabilityHealthInput {
  readonly status: 'stable' | 'marginal' | 'tipping';
  readonly marginMm: number;
  readonly totalMassKg?: number;
  readonly bodyIds?: readonly string[];
  /**
   * When true, stability comes from Studio's automatic background check without an explicit
   * stability requirement in the document, so tipping is reported as a warning instead of a hard fail.
   */
  readonly advisory?: boolean;
}

export interface HealthQuickFixBinding {
  /** Stable proposal identifier from `extractDfmSpatialPins`. */
  readonly id: string;
  /** Exact DFM rule identifier (`hole`, `wall`, `inside-radius`, etc.). */
  readonly ruleId: string;
  /** Human-readable action label shown for this specific warning. */
  readonly label: string;
  /** Target body key owning this warning, when resolved. */
  readonly bodyKey?: string;
  /** Target entity names owning this warning. */
  readonly entities: readonly string[];
  /** Document revision against which this warning and proposal were computed. */
  readonly revision: string;
}

export interface HealthCheckItem {
  id: string;
  category: HealthItemCategory;
  severity: HealthItemSeverity;
  label: string;
  detail: string;
  /** Persistent face/edge names or body keys to highlight in 3D when clicked. */
  entities?: string[];
  /** Optional direct body indices (e.g., for colliding body pairs). */
  bodyIndices?: number[];
  /** Target-bound deterministic quick fix, present ONLY when this exact warning has a matching non-advisory fix. */
  quickFix?: HealthQuickFixBinding;
}

export interface SpecSummaryReport {
  summary: { pass: number; fail: number; unknown: number };
  outcomes: Record<string, Outcome>;
}

export interface DesignHealthInput {
  doc?: Pick<StudioDoc, 'nodes' | 'bodies' | 'requirements' | 'mates'>;
  requirements?: readonly Requirement[];
  spec?: SpecSummaryReport | null;
  specRunning?: boolean;
  specStale?: boolean;
  interference?: InterferenceReport | 'busy' | null;
  bodies?: readonly BodyResult[];
  printWarnings?: readonly string[];
  /** Evaluated spatial DFM pins (from `extractDfmSpatialPins`) for the current document revision. */
  dfmPins?: readonly DfmSpatialPin[];
  /** Current document revision used to bind deterministic quick-fix proposals without cross-revision staleness. */
  docRevision?: string;
  modelUnavailable?: boolean;
  refProblems?: readonly RefProblem[];
  assemblyProblems?: readonly AssemblyProblem[];
  stability?: StabilityHealthInput | null;
}

export interface DesignHealthCounts {
  specTotal: number;
  specPass: number;
  specFail: number;
  specUnknown: number;
  clashes: number;
  interferenceFailures: number;
  printWarnings: number;
  refProblems: number;
  assemblyProblems: number;
  stabilityIssues: number;
  evaluationFailed: number;
  failTotal: number;
  warnTotal: number;
  issueTotal: number;
}

export interface DesignHealthReport {
  status: HealthStatus;
  badgeText: string;
  counts: DesignHealthCounts;
  items: HealthCheckItem[];
}

function formatVolumeMm3(volume: number): string {
  if (!Number.isFinite(volume)) return String(volume);
  const rounded = Math.round(volume * 10) / 10;
  return rounded === 0 && volume > 0 ? `${volume.toPrecision(2)} mm³` : `${rounded} mm³`;
}

function formatMarginMm(marginMm: number): string {
  if (!Number.isFinite(marginMm)) return String(marginMm);
  const abs = Math.abs(marginMm);
  const rounded = Math.round(abs * 10) / 10;
  return rounded === 0 && abs > 0 ? abs.toPrecision(2) : String(rounded);
}

function formatMassKg(massKg: number): string {
  if (!Number.isFinite(massKg)) return String(massKg);
  return massKg < 0.1 ? `${Math.round(massKg * 1000 * 10) / 10} g` : `${Math.round(massKg * 1000) / 1000} kg`;
}

function bodyLabelFor(doc: DesignHealthInput['doc'], bodies: readonly BodyResult[], key: string): { index: number; name: string } {
  const index = bodies.findIndex(body => body.key === key);
  if (index < 0) return { index: -1, name: key };
  const body = bodies[index];
  if (!doc) return { index, name: body.key };
  const names = bodies.map(item => bodyName(doc as StudioDoc, item));
  const own = names[index];
  if (!own) return { index, name: body.key };
  const unique = names.indexOf(own) === names.lastIndexOf(own);
  return { index, name: unique ? own : `${own} (${key})` };
}

function refProblemCaption(doc: DesignHealthInput['doc'], problem: RefProblem): string {
  if (problem.node !== null && doc?.nodes?.[problem.node]) {
    return `${featureLabel(doc.nodes[problem.node], problem.node, doc.nodes)} (${featureId(doc.nodes, problem.node)})`;
  }
  return problem.where;
}

function refProblemReason(problem: RefProblem): string {
  if (problem.candidates.length) return `Needs a reference choice (${problem.candidates.length} candidates)`;
  if (problem.reason === 'ambiguous-fillet-endpoints') return 'Fillet endpoints cannot be matched';
  if (problem.reason === 'ambiguous-split-cap') return 'Reference ambiguous';
  return 'Reference missing';
}

function mateCaption(mates: readonly Mate[] | undefined, mateId: string): string {
  if (!mates?.length) return mateId;
  const index = mates.findIndex(m => m.id === mateId);
  return index >= 0 ? mateLabel(mates[index], index) : mateId;
}

/** Pure aggregator for real-time studio design health (spec, interference, DFM, evaluation, references, assembly). */
export function computeDesignHealth(input: DesignHealthInput): DesignHealthReport {
  const doc = input.doc;
  const bodies = input.bodies ?? [];
  const requirements = input.requirements ?? doc?.requirements ?? [];
  const activeSpec = input.specStale ? null : (input.spec ?? null);
  const interference = input.interference && input.interference !== 'busy' ? input.interference : null;
  const printWarnings = input.printWarnings ?? [];
  const refProblems = input.refProblems ?? [];
  const assemblyProblems = input.assemblyProblems ?? [];

  const failItems: HealthCheckItem[] = [];
  const warnItems: HealthCheckItem[] = [];

  // 1. Model evaluation availability
  const evaluationFailed = input.modelUnavailable ? 1 : 0;
  if (input.modelUnavailable) {
    failItems.push({
      id: 'eval:unavailable',
      category: 'evaluation',
      severity: 'fail',
      label: 'Model evaluation failed',
      detail: 'The current feature history failed to rebuild. Inspect recent features or ask AI to repair it.',
    });
  }

  // 2. Requirements / Spec outcomes
  const specPass = activeSpec?.summary.pass ?? 0;
  const specFail = activeSpec?.summary.fail ?? 0;
  const specUnknown = activeSpec?.summary.unknown ?? 0;
  const specTotal = Math.max(
    requirements.length,
    activeSpec ? specPass + specFail + specUnknown : 0,
  );

  if (activeSpec) {
    const seen = new Set<string>();
    for (const req of requirements) {
      seen.add(req.id);
      const outcome = activeSpec.outcomes[req.id];
      if (!outcome || outcome.status === 'pass') continue;
      const entities = outcome.entities?.length ? [...outcome.entities] : undefined;
      if (outcome.status === 'fail') {
        const expected = expectedOf(req.check);
        const measured = outcome.measured === undefined ? 'n/a' : String(outcome.measured);
        const hint = outcome.hint ? ` — ${outcome.hint}` : '';
        failItems.push({
          id: `spec:${req.id}`,
          category: 'spec',
          severity: 'fail',
          label: `${req.id}: ${req.source}`,
          detail: `Measured ${measured} (want ${expected})${hint}`,
          entities,
        });
      } else if (outcome.status === 'unknown') {
        warnItems.push({
          id: `spec:${req.id}`,
          category: 'spec',
          severity: 'warn',
          label: `${req.id}: ${req.source}`,
          detail: outcome.why || outcome.hint || 'Requirement could not be verified yet.',
          entities,
        });
      }
    }
    // Also surface any outcomes supplied directly without matching doc.requirements metadata.
    for (const [reqId, outcome] of Object.entries(activeSpec.outcomes)) {
      if (seen.has(reqId) || outcome.status === 'pass') continue;
      const entities = outcome.entities?.length ? [...outcome.entities] : undefined;
      if (outcome.status === 'fail') {
        const measured = outcome.measured === undefined ? '' : `Measured ${String(outcome.measured)}`;
        const detail = [measured, outcome.hint || outcome.why].filter(Boolean).join(' — ') || 'Requirement failed.';
        failItems.push({
          id: `spec:${reqId}`,
          category: 'spec',
          severity: 'fail',
          label: `Requirement ${reqId}`,
          detail,
          entities,
        });
      } else if (outcome.status === 'unknown') {
        warnItems.push({
          id: `spec:${reqId}`,
          category: 'spec',
          severity: 'warn',
          label: `Requirement ${reqId}`,
          detail: outcome.why || outcome.hint || 'Requirement could not be verified yet.',
          entities,
        });
      }
    }
  }

  // 3. Interference clashes & check failures
  const clashes = interference?.clashes.length ?? 0;
  const interferenceFailures = interference?.failures.length ?? 0;
  if (interference) {
    interference.clashes.forEach((clash, idx) => {
      const a = bodyLabelFor(doc, bodies, clash.a);
      const b = bodyLabelFor(doc, bodies, clash.b);
      const bodyIndices = [a.index, b.index].filter(i => i >= 0);
      failItems.push({
        id: `clash:${clash.a}:${clash.b}:${idx}`,
        category: 'interference',
        severity: 'fail',
        label: `Interference: ${a.name} ∩ ${b.name}`,
        detail: `Bodies overlap by ${formatVolumeMm3(clash.volume)}.`,
        entities: [clash.a, clash.b],
        bodyIndices: bodyIndices.length ? bodyIndices : undefined,
      });
    });
    interference.failures.forEach((failure, idx) => {
      const a = bodyLabelFor(doc, bodies, failure.a);
      const b = bodyLabelFor(doc, bodies, failure.b);
      const bodyIndices = [a.index, b.index].filter(i => i >= 0);
      warnItems.push({
        id: `clash-fail:${failure.a}:${failure.b}:${idx}`,
        category: 'interference',
        severity: 'warn',
        label: `Interference check incomplete: ${a.name} & ${b.name}`,
        detail: failure.error.hint || failure.error.detail || failure.error.title,
        entities: [failure.a, failure.b],
        bodyIndices: bodyIndices.length ? bodyIndices : undefined,
      });
    });
  }

  // 4. Assembly mate problems
  assemblyProblems.forEach((problem, idx) => {
    failItems.push({
      id: `assembly:${problem.mate}:${idx}`,
      category: 'assembly',
      severity: 'fail',
      label: `Assembly mate: ${mateCaption(doc?.mates, problem.mate)}`,
      detail: problem.reason,
    });
  });

  // 5. Reference problems
  refProblems.forEach((problem, idx) => {
    const caption = refProblemCaption(doc, problem);
    const held = problem.node !== null ? ' · Feature held' : '';
    const entities = problem.name ? [problem.name] : undefined;
    warnItems.push({
      id: `ref:${problem.index}:${idx}`,
      category: 'reference',
      severity: 'warn',
      label: `Reference: ${caption}`,
      detail: `${refProblemReason(problem)}${held}`,
      entities,
    });
  });

  // 6. Print / DFM warnings (advisory / open-surface warnings have no deterministic quick fix)
  printWarnings.forEach((warning, idx) => {
    const keyMatch = warning.match(/\((b\d+(?:_[^)]+)?)\)/);
    const bodyKey = keyMatch?.[1];
    const entities = bodyKey ? [bodyKey] : undefined;
    const bodyIndex = bodyKey ? bodies.findIndex(body => body.key === bodyKey) : -1;
    warnItems.push({
      id: `dfm:open-surface:${bodyKey ?? idx}`,
      category: 'dfm',
      severity: 'warn',
      label: /open surface/i.test(warning) ? 'Open surface included' : 'Print / DFM warning',
      detail: warning,
      entities,
      bodyIndices: bodyIndex >= 0 ? [bodyIndex] : undefined,
    });
  });

  // 6b. Spatial DFM rule pins (bound strictly by ruleId + target + revision; quickFix attached ONLY when a non-advisory fix matches this pin)
  const dfmPins = input.dfmPins ?? [];
  const docRevision = input.docRevision ?? '';
  dfmPins.forEach((pin, idx) => {
    const targetKey = pin.bodyKey ?? (pin.entities.length ? pin.entities.join(',') : String(idx));
    const bodyIndex = pin.bodyKey ? bodies.findIndex(body => body.key === pin.bodyKey) : -1;
    const entities = pin.entities.length
      ? [...pin.entities]
      : (pin.bodyKey ? [pin.bodyKey] : undefined);
    const deterministicFix = pin.fixes.find(fix => !fix.advisoryOnly);
    const item: HealthCheckItem = {
      id: `dfm:${pin.ruleId}:${targetKey}:${docRevision || '0'}`,
      category: 'dfm',
      severity: pin.severity,
      label: pin.title,
      detail: pin.detail,
      entities,
      bodyIndices: bodyIndex >= 0 ? [bodyIndex] : undefined,
      ...(deterministicFix ? {
        quickFix: {
          id: deterministicFix.id,
          ruleId: pin.ruleId,
          label: deterministicFix.label,
          ...(pin.bodyKey ? { bodyKey: pin.bodyKey } : {}),
          entities: [...pin.entities],
          revision: docRevision,
        },
      } : {}),
    };
    if (pin.severity === 'fail') failItems.push(item);
    else warnItems.push(item);
  });

  // 7. Static tipping stability
  let stabilityIssues = 0;
  const stability = input.stability ?? null;
  const hasActiveStabilitySpec = activeSpec !== null && requirements.some(
    req => req.check && 'kind' in req.check && req.check.kind === 'stability' && activeSpec.outcomes[req.id] !== undefined,
  );
  if (stability && !hasActiveStabilitySpec && (stability.status === 'tipping' || stability.status === 'marginal')) {
    stabilityIssues = 1;
    const entities = stability.bodyIds?.length ? [...stability.bodyIds] : undefined;
    const bodyIndices = entities
      ? entities.map(key => bodies.findIndex(body => body.key === key)).filter(idx => idx >= 0)
      : [];
    const marginText = formatMarginMm(stability.marginMm);
    const massSuffix = stability.totalMassKg !== undefined ? ` (total mass ${formatMassKg(stability.totalMassKg)})` : '';
    if (stability.status === 'tipping') {
      const targetList = stability.advisory ? warnItems : failItems;
      targetList.push({
        id: 'stability:tipping',
        category: 'stability',
        severity: stability.advisory ? 'warn' : 'fail',
        label: `Tipping risk: CoM outside support by ${marginText} mm`,
        detail: `Center of mass projects ${marginText} mm outside the support footprint${massSuffix}. Widen the base or shift mass over the support.`,
        entities,
        bodyIndices: bodyIndices.length ? bodyIndices : undefined,
      });
    } else {
      warnItems.push({
        id: 'stability:marginal',
        category: 'stability',
        severity: 'warn',
        label: `Low tipping margin: ${marginText} mm`,
        detail: `Center of mass is within ${marginText} mm of the support polygon edge${massSuffix}. Consider widening the base or centering mass.`,
        entities,
        bodyIndices: bodyIndices.length ? bodyIndices : undefined,
      });
    }
  }

  const items = [...failItems, ...warnItems];
  const failTotal = failItems.length;
  const warnTotal = warnItems.length;
  const issueTotal = items.length;

  let status: HealthStatus;
  if (failTotal > 0) {
    status = 'fail';
  } else if (warnTotal > 0) {
    status = 'warn';
  } else if (
    (specTotal > 0 && activeSpec !== null && specPass === specTotal)
    || (interference !== null && interference.pairs > 0 && clashes === 0 && interferenceFailures === 0)
  ) {
    status = 'ok';
  } else {
    status = 'idle';
  }

  let badgeText: string;
  if (status === 'fail') {
    badgeText = `✗ ${failTotal} ${failTotal === 1 ? 'fail' : 'fails'}`;
  } else if (status === 'warn') {
    badgeText = `⚠ ${warnTotal} ${warnTotal === 1 ? 'check' : 'checks'}`;
  } else if (status === 'ok') {
    badgeText = specTotal > 0 ? `✓ Spec ${specPass}/${specTotal}` : '✓ Checks ok';
  } else if (input.specRunning || input.interference === 'busy') {
    badgeText = 'Checking…';
  } else if (specTotal > 0) {
    badgeText = `Spec ${specTotal}`;
  } else {
    badgeText = 'Checks';
  }

  return {
    status,
    badgeText,
    counts: {
      specTotal,
      specPass,
      specFail,
      specUnknown,
      clashes,
      interferenceFailures,
      printWarnings: printWarnings.length + dfmPins.length,
      refProblems: refProblems.length,
      assemblyProblems: assemblyProblems.length,
      stabilityIssues,
      evaluationFailed,
      failTotal,
      warnTotal,
      issueTotal,
    },
    items,
  };
}

const CATEGORY_TAG: Record<HealthItemCategory, string> = {
  spec: 'SPEC',
  interference: 'INTERFERENCE',
  dfm: 'DFM',
  evaluation: 'EVALUATION',
  reference: 'REFERENCE',
  assembly: 'ASSEMBLY',
  stability: 'STABILITY',
};

function formatPromptItem(item: HealthCheckItem): string {
  const scope = item.entities?.length ? ` (entities: ${item.entities.join(', ')})` : '';
  return `[${item.severity.toUpperCase()} · ${CATEGORY_TAG[item.category]}] ${item.label} — ${item.detail}${scope}`;
}

/** Build a concise, structured AI repair prompt for a single check or all active health issues. */
export function buildDesignHealthFixPrompt(report: DesignHealthReport, item?: HealthCheckItem): string {
  if (item) {
    const guidance = item.category === 'stability'
      ? 'Inspect the center of mass and support footprint with query.stability, widen the base or rebalance mass over the support, and verify query.stability passes.'
      : 'Inspect the affected geometry, propose or apply the minimal parametric fix, and verify the check passes.';
    return [
      'Fix this design health issue in the current model:',
      `- ${formatPromptItem(item)}`,
      guidance,
    ].join('\n');
  }
  if (!report.items.length) {
    return 'Review the current model for design health, printability (DFM), and dimensional requirements.';
  }
  return [
    'Fix the following design health issues in the current model:',
    ...report.items.map((entry, idx) => `${idx + 1}. ${formatPromptItem(entry)}`),
    'Inspect the affected geometry, apply minimal parametric fixes, and verify all checks pass.',
  ].join('\n');
}
