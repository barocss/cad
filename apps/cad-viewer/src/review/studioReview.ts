/**
 * BaroCSS Review — Pure `.bcad` Studio document & review bundle loader,
 * proposal before/after geometry diff engine, live requirement & approval evidence
 * inspector, read-only quick-fit parameter configurator, and Studio handoff builder.
 */
import { tessellateBrep, type Brep } from '@barocss/cad';
import {
  encodeStudioFile,
  isContainer,
  readStudioFile,
} from '@barocss/cad-model/engine/container';
import { readStudioDoc } from '@barocss/cad-model/engine/migrate';
import {
  featureLabel,
  type StudioDoc,
} from '@barocss/cad-model/engine/doc';
import {
  brepsFor,
  evaluateDoc,
  type BodyResult,
  type EvalResult,
} from '@barocss/cad-model/engine/evaluate';
import { featureId } from '@barocss/cad-model/engine/ids';
import type {
  AcceptanceEvidence,
  ChecksDelta,
  HistoryEntry,
  Op,
  Proposal,
  Risk,
} from '@barocss/cad-model/engine/schema/proposals';
import type {
  Evaluate,
  Predicate,
  Requirement,
} from '@barocss/cad-model/engine/schema/spec';
import {
  diffLine,
  proposalIsStale,
  proposalRevisionOf,
} from '@barocss/cad-model/chat/proposals';
import { checkSpec } from '@barocss/cad-model/chat/spec';
import { previewProposal } from '@barocss/cad-model/chat/tools';
import { treeDiff, type TreeDiff } from '@barocss/cad-model/chat/transactions';
import {
  digestOf,
  requirementEvidenceRevision,
} from '@barocss/cad-model/util/digest';
import { APPROVAL_EVIDENCE_FORMAT } from '@barocss/cad-model/versions/approvalEvidenceReport';
import { parseApprovalEvidenceFile } from '@barocss/cad-model/versions/savedApprovalEvidence';
import type { ProjectionItem } from '@barocss/cad-react/sdk';
import type { ViewerDisplayMeshInputV0 } from '@barocss/viewer';

export const DEFAULT_STUDIO_URL = 'https://studio.barocss.dev/';
export const REVIEW_BUNDLE_FORMAT = 'barocss-review-bundle';

export interface StudioBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface StudioBodyMetric {
  readonly key: string;
  readonly label: string;
  readonly volume: number | null;
  readonly mass: number | null;
  readonly area: number | null;
  readonly bounds: StudioBounds;
}

export interface StudioEvaluationSnapshot {
  readonly ok: boolean;
  readonly error?: string;
  readonly bodies: readonly BodyResult[];
  readonly bodyMetrics: readonly StudioBodyMetric[];
  readonly totalVolumeMM3: number;
  readonly totalMassG: number;
  readonly bounds: StudioBounds | null;
  readonly projectionItems: readonly ProjectionItem[];
  readonly displayMeshes: ViewerDisplayMeshInputV0 | null;
}

export interface StudioReviewMetadata {
  readonly name: string;
  readonly units: 'mm';
  readonly schema: number;
  readonly featureCount: number;
  readonly activeFeatureCount: number;
  readonly bodyCount: number;
  readonly instanceCount: number;
  readonly parameterCount: number;
  readonly documentDigest: string;
  readonly evidenceRevision: string;
}

export interface StudioFeatureItem {
  readonly index: number;
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly suppressed: boolean;
}

export interface StudioParameterDescriptor {
  readonly name: string;
  readonly baselineValue: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export interface StudioProposalOpSummary {
  readonly index: number;
  readonly tool: string;
  readonly label: string;
  readonly detail: string;
}

export interface StudioProposalItem {
  readonly id: string;
  readonly title: string;
  readonly status: 'open' | 'accepted' | 'rejected';
  readonly risk: Risk;
  readonly summary: string;
  readonly plan?: string;
  readonly prompt?: string;
  readonly requirements: readonly string[];
  readonly by: { readonly agent: string; readonly model?: string };
  readonly at: string;
  readonly base: string;
  readonly baseEvidenceRevision?: string;
  readonly proposalRevision: string;
  readonly stale: boolean;
  readonly checks?: ChecksDelta;
  readonly decided?: {
    readonly by: string;
    readonly at: string;
    readonly note?: string;
    readonly leftOut: readonly string[];
    readonly modelHash?: string;
    readonly evidenceRevisions?: AcceptanceEvidence;
  };
  readonly rebased?: Proposal['rebased'];
  readonly ops: readonly StudioProposalOpSummary[];
}

export interface StudioRequirementItem {
  readonly id: string;
  readonly source: string;
  readonly subject?: string;
  readonly hard: boolean;
  readonly basis?: 'stated' | 'assumed' | 'ambiguous';
  readonly confirmed?: { readonly by: string; readonly at: string };
  readonly said?: 'verified' | 'unverified';
  readonly queryFn: string;
  readonly expected: string;
  readonly status: 'pass' | 'fail' | 'unknown';
  readonly measured?: unknown;
  readonly delta?: number;
  readonly why?: string;
  readonly hint?: string;
  readonly entities?: readonly string[];
  readonly feature?: string;
}

export interface StudioRequirementsSummary {
  readonly total: number;
  readonly pass: number;
  readonly fail: number;
  readonly unknown: number;
  readonly hardFailing: number;
  readonly modelHash: string;
  readonly evidenceRevision: string;
}

export interface StudioHistoryItem {
  readonly id: string;
  readonly at: string;
  readonly kind: HistoryEntry['kind'];
  readonly by: { readonly agent: string; readonly model?: string };
  readonly summary?: string;
  readonly plan?: string;
  readonly prompt?: string;
  readonly proposal?: string;
  readonly risk?: Risk;
  readonly modelHash?: string;
  readonly evidenceRevisions?: AcceptanceEvidence;
  readonly proposedBy?: { readonly agent: string; readonly model?: string };
  readonly baseWas?: string;
  readonly compacted?: HistoryEntry['compacted'];
}

export interface SavedApprovalEvidenceSummary {
  readonly format: string;
  readonly part: string;
  readonly proposal: string;
  readonly fromVersion?: string;
  readonly toVersion?: string;
  readonly fromRevision?: string;
  readonly toRevision?: string;
  readonly recoveriesCount: number;
  readonly changedCount: number;
  readonly recoveredIds: readonly string[];
  readonly changedIds: readonly string[];
  readonly followUpStatus?: string;
  readonly sha256?: string;
}

export interface StudioReviewDocument {
  readonly doc: StudioDoc;
  readonly label: string;
  readonly metadata: StudioReviewMetadata;
  readonly features: readonly StudioFeatureItem[];
  readonly parameters: readonly StudioParameterDescriptor[];
  readonly proposals: readonly StudioProposalItem[];
  readonly requirements: readonly StudioRequirementItem[];
  readonly requirementsSummary: StudioRequirementsSummary;
  readonly history: readonly StudioHistoryItem[];
  readonly savedApprovalEvidence: SavedApprovalEvidenceSummary | null;
  readonly evaluation: StudioEvaluationSnapshot;
  readonly notes: readonly string[];
}

export interface ProposalFeatureDiffSummary {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly deleted: readonly string[];
  readonly moved: readonly string[];
  readonly parameters: Readonly<Record<string, { readonly before?: number; readonly after?: number }>>;
  readonly summaryLine: string;
}

export interface ProposalGeometryDelta {
  readonly proposalId: string;
  readonly status: Proposal['status'];
  readonly afterDoc: StudioDoc | null;
  readonly afterEvaluation: StudioEvaluationSnapshot | null;
  readonly replayError?: string;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number | null;
  readonly volumeDeltaMM3: number | null;
  readonly volumeDeltaPercent: number | null;
  readonly massBeforeG: number;
  readonly massAfterG: number | null;
  readonly massDeltaG: number | null;
  readonly bodyCountBefore: number;
  readonly bodyCountAfter: number | null;
  readonly bboxBefore: StudioBounds | null;
  readonly bboxAfter: StudioBounds | null;
  readonly bboxSizeDelta: readonly [number, number, number] | null;
  readonly featureDiff: ProposalFeatureDiffSummary | null;
  readonly afterRequirements: readonly StudioRequirementItem[];
  readonly afterRequirementsSummary: StudioRequirementsSummary | null;
}

export interface ParameterPreviewResult {
  readonly doc: StudioDoc;
  readonly overrides: Readonly<Record<string, number>>;
  readonly evaluation: StudioEvaluationSnapshot;
  readonly requirements: readonly StudioRequirementItem[];
  readonly requirementsSummary: StudioRequirementsSummary;
  readonly volumeDeltaMM3: number;
  readonly volumeDeltaPercent: number | null;
  readonly massDeltaG: number;
  readonly bboxSizeDelta: readonly [number, number, number] | null;
}

export interface StudioHandoffPayload {
  readonly url: string;
  readonly fileName: string;
  readonly documentDigest: string;
  readonly evidenceRevision: string;
  readonly selectedProposalId: string | null;
  readonly previewMode: 'before' | 'after';
  readonly parameterOverrides: Readonly<Record<string, number>>;
  readonly summary: string;
}

export interface StudioHandoffOptions {
  readonly review: StudioReviewDocument;
  readonly selectedProposalId?: string | null;
  readonly previewMode?: 'before' | 'after';
  readonly parameterOverrides?: Readonly<Record<string, number>>;
  readonly studioBaseUrl?: string;
}

let evaluationRevisionCounter = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function roundNumber(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function makeBounds(min: readonly [number, number, number], max: readonly [number, number, number]): StudioBounds {
  return {
    min: [min[0], min[1], min[2]],
    max: [max[0], max[1], max[2]],
    size: [
      Math.max(0, max[0] - min[0]),
      Math.max(0, max[1] - min[1]),
      Math.max(0, max[2] - min[2]),
    ],
  };
}

function unionBounds(list: readonly StudioBounds[]): StudioBounds | null {
  if (list.length === 0) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of list) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], b.min[k]);
      max[k] = Math.max(max[k], b.max[k]);
    }
  }
  if (!Number.isFinite(min[0]) || !Number.isFinite(max[0])) return null;
  return makeBounds(min, max);
}

function meshBounds(positions: ArrayLike<number>): StudioBounds | null {
  if (positions.length < 3) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  if (!Number.isFinite(min[0]) || !Number.isFinite(max[0])) return null;
  return makeBounds(min, max);
}

/** Detect whether raw UTF-8 text represents a BaroCSS Studio `.bcad` document or review bundle. */
export function isStudioReviewText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) return false;
    if (parsed.format === 'barocss-cad-model') return true;
    if (parsed.format === REVIEW_BUNDLE_FORMAT && isRecord(parsed.doc) && parsed.doc.format === 'barocss-cad-model') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Detect whether raw bytes represent a binary `BCADPACK` container or JSON `.bcad` Studio document/bundle. */
export function isStudioReviewBytes(bytes: Uint8Array, fileName?: string): boolean {
  if (isContainer(bytes)) return true;
  if (typeof fileName === 'string' && /\.bcad$/i.test(fileName.trim())) return true;
  try {
    return isStudioReviewText(new TextDecoder().decode(bytes));
  } catch {
    return false;
  }
}

/** Derive safe, ergonomic slider bounds for a numeric parameter. */
export function deriveParameterBounds(baselineValue: number): { min: number; max: number; step: number } {
  if (!Number.isFinite(baselineValue)) {
    return { min: 0, max: 100, step: 1 };
  }
  if (baselineValue > 0) {
    const step = baselineValue < 2 ? 0.1 : baselineValue < 20 ? 0.5 : 1;
    const min = roundNumber(Math.max(step, baselineValue * 0.25), 3);
    const max = roundNumber(Math.max(baselineValue * 2, baselineValue + step * 20), 3);
    return { min, max, step };
  }
  if (baselineValue < 0) {
    const abs = Math.abs(baselineValue);
    const step = abs < 2 ? 0.1 : abs < 20 ? 0.5 : 1;
    return {
      min: roundNumber(baselineValue * 2, 3),
      max: roundNumber(Math.min(-step, baselineValue * 0.25), 3),
      step,
    };
  }
  return { min: -50, max: 50, step: 1 };
}

/** Human-readable expected predicate description for Requirements inspection. */
export function formatPredicateExpected(predicate: Predicate): string {
  const unit = predicate.unit ? ` ${predicate.unit}` : '';
  if (predicate.op === 'between') {
    return `${predicate.min ?? '?'} .. ${predicate.max ?? '?'}${unit}`;
  }
  const tol = predicate.tol !== undefined ? ` ± ${predicate.tol}` : '';
  return `${predicate.op} ${predicate.value ?? '?'}${tol}${unit}`;
}

function summarizeOp(op: Op, index: number): StudioProposalOpSummary {
  const args = isRecord(op.args) ? op.args : {};
  if (op.tool === 'set_parameters' && isRecord(args.set)) {
    const changes = Object.entries(args.set).map(([k, v]) => `${k} = ${String(v)}`);
    return {
      index,
      tool: op.tool,
      label: `Set parameters (${changes.length})`,
      detail: changes.join(', '),
    };
  }
  if (op.tool === 'features' && typeof args.action === 'string') {
    const command = typeof args.command === 'string' ? ` ${args.command}` : '';
    const detail = isRecord(args.values)
      ? Object.entries(args.values).map(([k, v]) => `${k}=${String(v)}`).join(', ')
      : '';
    return {
      index,
      tool: op.tool,
      label: `${args.action}${command}`,
      detail,
    };
  }
  const detail = Object.keys(args).length > 0 ? JSON.stringify(args) : '';
  return {
    index,
    tool: op.tool,
    label: op.tool,
    detail: detail.length > 120 ? `${detail.slice(0, 117)}...` : detail,
  };
}

function extractSavedApprovalEvidence(raw: unknown): SavedApprovalEvidenceSummary | null {
  if (!raw) return null;
  const wrapped = parseApprovalEvidenceFile(raw);
  const report = wrapped ? wrapped.report : isRecord(raw) && raw.format === APPROVAL_EVIDENCE_FORMAT ? raw : null;
  if (!report) return null;

  const from = isRecord(report.from) ? report.from : null;
  const to = isRecord(report.to) ? report.to : null;
  const recoveries = Array.isArray(report.recoveries) ? report.recoveries : [];
  const changed = Array.isArray(report.changed) ? report.changed : [];
  const followUp = isRecord(report.followUp) ? report.followUp : null;

  const readIds = (items: readonly unknown[]): string[] =>
    items
      .map(item => (isRecord(item) && typeof item.id === 'string' ? item.id : null))
      .filter((id): id is string => id !== null);

  return {
    format: String(report.format),
    part: typeof report.part === 'string' ? report.part : 'base',
    proposal: typeof report.proposal === 'string' ? report.proposal : '',
    ...(typeof from?.id === 'string' ? { fromVersion: from.id } : {}),
    ...(typeof to?.id === 'string' ? { toVersion: to.id } : {}),
    ...(typeof from?.revision === 'string' ? { fromRevision: from.revision } : {}),
    ...(typeof to?.revision === 'string' ? { toRevision: to.revision } : {}),
    recoveriesCount: recoveries.length,
    changedCount: changed.length,
    recoveredIds: readIds(recoveries),
    changedIds: readIds(changed),
    ...(typeof followUp?.status === 'string' ? { followUpStatus: followUp.status } : {}),
    ...(wrapped ? { sha256: wrapped.file.sha256 } : {}),
  };
}

function createEvalAdapter(): Evaluate {
  return async (doc: StudioDoc, screwWinding?: number): Promise<EvalResult | null> => {
    const rev = ++evaluationRevisionCounter;
    return evaluateDoc(doc, rev, 8, false, screwWinding);
  };
}

function projectionItemsFromBreps(breps: readonly Brep[], prefixes: readonly string[]): ProjectionItem[] {
  const items: ProjectionItem[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < breps.length; i++) {
    const brep = breps[i];
    const prefix = prefixes[i] ?? '';
    const baseId = brep.bodies[0]?.id ?? `body_${i + 1}`;
    let id = `${prefix}${baseId}`;
    if (seen.has(id)) {
      id = `${id}_${i + 1}`;
    }
    seen.add(id);
    items.push({ kind: 'brep', id, brep });
  }
  return items;
}

/**
 * Evaluates a `StudioDoc` into B-Rep solids (`ProjectionItem[]`), tessellated display meshes
 * (`ViewerDisplayMeshInputV0` for `<CadViewport />`), and mass/volume/bounding-box metrics.
 */
export function evaluateStudioDoc(doc: StudioDoc, revision = ++evaluationRevisionCounter): StudioEvaluationSnapshot {
  const evalResult = evaluateDoc(doc, revision, 8, false);
  const brepResult = brepsFor(doc);

  const bodies: readonly BodyResult[] = evalResult.ok ? evalResult.bodies : [];
  const projectionItems: ProjectionItem[] = 'error' in brepResult
    ? []
    : projectionItemsFromBreps(brepResult.breps, brepResult.prefixes);

  const displayBodies: ViewerDisplayMeshInputV0['bodies'][number][] = [];
  const bodyMetrics: StudioBodyMetric[] = [];
  const boundsList: StudioBounds[] = [];
  let totalVolumeMM3 = 0;
  let totalMassG = 0;

  for (const body of bodies) {
    const label = doc.bodies?.[body.key]?.name || body.key;
    const b = makeBounds(body.mesh.bounds.min, body.mesh.bounds.max);
    boundsList.push(b);
    if (typeof body.volume === 'number' && Number.isFinite(body.volume)) {
      totalVolumeMM3 += body.volume;
    }
    if (typeof body.mass === 'number' && Number.isFinite(body.mass)) {
      totalMassG += body.mass;
    }
    bodyMetrics.push({
      key: body.key,
      label,
      volume: body.volume,
      mass: body.mass,
      area: body.area ?? null,
      bounds: b,
    });
    if (body.mesh.positions.length > 0 && body.mesh.indices.length > 0) {
      displayBodies.push({
        bodyId: body.key,
        positions: new Float32Array(body.mesh.positions),
        normals: new Float32Array(body.mesh.normals),
        indices: body.mesh.indices,
      });
    }
  }

  // Include placed assembly instances from `brepsFor(doc)` so multi-body `.bcad` assemblies
  // render completely in both 3D `<CadViewport />` and 2D `<CadDrawing />`.
  if (!('error' in brepResult)) {
    for (let i = 0; i < brepResult.breps.length; i++) {
      const prefix = brepResult.prefixes[i] ?? '';
      if (!prefix) continue; // Root bodies already included from `evaluateDoc`
      const brep = brepResult.breps[i];
      const baseId = brep.bodies[0]?.id ?? `part_${i + 1}`;
      const bodyId = `${prefix}${baseId}`;
      try {
        const mesh = tessellateBrep(brep);
        if (mesh.positions.length > 0 && mesh.indices.length > 0) {
          const positions = new Float32Array(mesh.positions);
          const normals = new Float32Array(mesh.normals);
          displayBodies.push({ bodyId, positions, normals, indices: mesh.indices });
          const b = meshBounds(positions);
          if (b) {
            boundsList.push(b);
            bodyMetrics.push({
              key: bodyId,
              label: bodyId,
              volume: null,
              mass: null,
              area: null,
              bounds: b,
            });
          }
        }
      } catch {
        // Skip instance tessellation errors gracefully; B-Rep projection remains available.
      }
    }
  }

  const displayMeshes: ViewerDisplayMeshInputV0 | null = displayBodies.length > 0
    ? {
      version: 0,
      sourceFrame: 'right-handed-z-up',
      sourceUnit: 'mm',
      revision,
      bodies: displayBodies,
    }
    : null;

  return {
    ok: evalResult.ok,
    ...(!evalResult.ok ? { error: evalResult.error.title } : {}),
    bodies,
    bodyMetrics,
    totalVolumeMM3: roundNumber(totalVolumeMM3, 3),
    totalMassG: roundNumber(totalMassG, 4),
    bounds: unionBounds(boundsList),
    projectionItems,
    displayMeshes,
  };
}

/** Runs live `checkSpec` over `doc.requirements` and merges metadata + outcomes. */
export async function summarizeRequirements(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: Evaluate = createEvalAdapter(),
): Promise<{
  readonly requirements: readonly StudioRequirementItem[];
  readonly summary: StudioRequirementsSummary;
}> {
  const evidenceRevision = requirementEvidenceRevision(doc);
  const report = await checkSpec(doc, bodies, evaluate);
  const failuresById = new Map(report.failures.map(f => [f.req_id, f]));
  const unknownsById = new Map(report.unknowns.map(u => [u.req_id, u]));

  const items: StudioRequirementItem[] = (doc.requirements ?? []).map((req: Requirement) => {
    const outcome = report.outcomes.get(req.id);
    const failure = failuresById.get(req.id);
    const unknown = unknownsById.get(req.id);
    return {
      id: req.id,
      source: req.source,
      ...(req.subject !== undefined ? { subject: req.subject } : {}),
      hard: req.hard,
      ...(req.basis !== undefined ? { basis: req.basis } : {}),
      ...(req.confirmed !== undefined ? { confirmed: req.confirmed } : {}),
      ...(req.said !== undefined ? { said: req.said } : {}),
      queryFn: 'kind' in req.check ? req.check.kind : req.check.query.fn,
      expected: failure?.expected ?? ('kind' in req.check ? `stable (margin >= ${req.check.minMarginMm ?? 0} mm)` : formatPredicateExpected(req.check)),
      status: outcome?.status ?? 'unknown',
      ...(outcome?.measured !== undefined ? { measured: outcome.measured } : {}),
      ...(outcome?.delta !== undefined ? { delta: outcome.delta } : {}),
      ...(outcome?.why || unknown?.why ? { why: outcome?.why ?? unknown?.why } : {}),
      ...(failure?.hint || outcome?.hint ? { hint: failure?.hint ?? outcome?.hint } : {}),
      ...(failure?.entities || outcome?.entities ? { entities: failure?.entities ?? outcome?.entities } : {}),
      ...(failure?.feature ? { feature: failure.feature } : {}),
    };
  });

  return {
    requirements: items,
    summary: {
      total: items.length,
      pass: report.summary.pass,
      fail: report.summary.fail,
      unknown: report.summary.unknown,
      hardFailing: report.summary.hard_failing,
      modelHash: report.model_hash,
      evidenceRevision,
    },
  };
}

function extractProposals(doc: StudioDoc, evidenceRevision: string): StudioProposalItem[] {
  return (doc.proposals ?? []).map(p => ({
    id: p.id,
    title: p.title,
    status: p.status,
    risk: p.risk,
    summary: p.summary,
    ...(p.plan !== undefined ? { plan: p.plan } : {}),
    ...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
    requirements: p.requirements ?? [],
    by: { agent: p.by.agent, ...(p.by.model ? { model: p.by.model } : {}) },
    at: p.at,
    base: p.base,
    ...(p.base_evidence_revision !== undefined ? { baseEvidenceRevision: p.base_evidence_revision } : {}),
    proposalRevision: proposalRevisionOf(p),
    stale: proposalIsStale(p, evidenceRevision),
    ...(p.checks !== undefined ? { checks: p.checks } : {}),
    ...(p.decided !== undefined
      ? {
        decided: {
          by: p.decided.by,
          at: p.decided.at,
          ...(p.decided.note !== undefined ? { note: p.decided.note } : {}),
          leftOut: p.decided.left_out ?? [],
          ...(p.decided.model_hash !== undefined ? { modelHash: p.decided.model_hash } : {}),
          ...(p.decided.evidence_revisions !== undefined ? { evidenceRevisions: p.decided.evidence_revisions } : {}),
        },
      }
      : {}),
    ...(p.rebased !== undefined ? { rebased: p.rebased } : {}),
    ops: (p.ops ?? []).map((op, index) => summarizeOp(op, index)),
  }));
}

function extractHistory(doc: StudioDoc): StudioHistoryItem[] {
  return (doc.history ?? []).map(entry => ({
    id: entry.id,
    at: entry.at,
    kind: entry.kind,
    by: { agent: entry.by.agent, ...(entry.by.model ? { model: entry.by.model } : {}) },
    ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
    ...(entry.plan !== undefined ? { plan: entry.plan } : {}),
    ...(entry.prompt !== undefined ? { prompt: entry.prompt } : {}),
    ...(entry.proposal !== undefined ? { proposal: entry.proposal } : {}),
    ...(entry.risk !== undefined ? { risk: entry.risk } : {}),
    ...(entry.model_hash !== undefined ? { modelHash: entry.model_hash } : {}),
    ...(entry.evidence_revisions !== undefined ? { evidenceRevisions: entry.evidence_revisions } : {}),
    ...(entry.proposed_by !== undefined ? { proposedBy: entry.proposed_by } : {}),
    ...(entry.base_was !== undefined ? { baseWas: entry.base_was } : {}),
    ...(entry.compacted !== undefined ? { compacted: entry.compacted } : {}),
  }));
}

function extractParameters(doc: StudioDoc): StudioParameterDescriptor[] {
  return Object.entries(doc.parameters ?? {})
    .filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
    .map(([name, baselineValue]) => {
      const { min, max, step } = deriveParameterBounds(baselineValue);
      return { name, baselineValue, min, max, step };
    });
}

function extractFeatures(doc: StudioDoc): StudioFeatureItem[] {
  return doc.nodes.map((node, index) => ({
    index,
    id: featureId(doc.nodes, index),
    kind: node.kind,
    label: featureLabel(node, index, doc.nodes),
    suppressed: Boolean(node.suppressed),
  }));
}

function summarizeTreeDiff(diff: TreeDiff): ProposalFeatureDiffSummary {
  return {
    added: diff.added.map(item => `${item.id}: ${item.label}`),
    changed: diff.changed.map(item => `${item.id}: ${item.before} → ${item.after}`),
    deleted: diff.deleted.map(item => `${item.id}: ${item.label}`),
    moved: [...diff.moved],
    parameters: diff.parameters ?? {},
    summaryLine: diffLine(diff),
  };
}

/**
 * Loads a `.bcad` Studio document (binary `BCADPACK` container or plain JSON) or
 * a wrapped `barocss-review-bundle` JSON payload into a complete `StudioReviewDocument`.
 */
export async function loadStudioReviewBundle(
  input: Uint8Array | string,
  label = 'Studio document',
): Promise<StudioReviewDocument> {
  let bytes: Uint8Array;
  let savedApprovalEvidence: SavedApprovalEvidenceSummary | null = null;
  let resolvedLabel = label.trim() || 'Studio document';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && parsed.format === REVIEW_BUNDLE_FORMAT && isRecord(parsed.doc)) {
        if (typeof parsed.label === 'string' && parsed.label.trim()) {
          resolvedLabel = parsed.label.trim();
        }
        savedApprovalEvidence = extractSavedApprovalEvidence(parsed.approvalEvidence);
        bytes = new TextEncoder().encode(JSON.stringify(parsed.doc));
      } else {
        bytes = new TextEncoder().encode(input);
      }
    } catch {
      bytes = new TextEncoder().encode(input);
    }
  } else {
    bytes = input;
    if (!isContainer(bytes)) {
      const text = new TextDecoder().decode(bytes);
      try {
        const parsed: unknown = JSON.parse(text);
        if (isRecord(parsed) && parsed.format === REVIEW_BUNDLE_FORMAT && isRecord(parsed.doc)) {
          if (typeof parsed.label === 'string' && parsed.label.trim()) {
            resolvedLabel = parsed.label.trim();
          }
          savedApprovalEvidence = extractSavedApprovalEvidence(parsed.approvalEvidence);
          bytes = new TextEncoder().encode(JSON.stringify(parsed.doc));
        }
      } catch {
        // Defer error reporting to `readStudioFile`.
      }
    }
  }

  const read = await readStudioFile(bytes);
  if ('error' in read) {
    throw new Error(read.error);
  }

  const doc = read.doc;
  const evaluation = evaluateStudioDoc(doc);
  const evalAdapter = createEvalAdapter();
  const { requirements, summary: requirementsSummary } = await summarizeRequirements(
    doc,
    evaluation.bodies,
    evalAdapter,
  );
  const evidenceRevision = requirementsSummary.evidenceRevision;
  const documentDigest = digestOf(doc);
  const features = extractFeatures(doc);
  const parameters = extractParameters(doc);
  const proposals = extractProposals(doc, evidenceRevision);
  const history = extractHistory(doc);

  const metadata: StudioReviewMetadata = {
    name: resolvedLabel,
    units: doc.units,
    schema: doc.schema,
    featureCount: doc.nodes.length,
    activeFeatureCount: features.filter(f => !f.suppressed).length,
    bodyCount: evaluation.bodyMetrics.length,
    instanceCount: doc.instances?.length ?? 0,
    parameterCount: parameters.length,
    documentDigest,
    evidenceRevision,
  };

  return {
    doc,
    label: resolvedLabel,
    metadata,
    features,
    parameters,
    proposals,
    requirements,
    requirementsSummary,
    history,
    savedApprovalEvidence,
    evaluation,
    notes: read.notes ?? [],
  };
}

/**
 * Computes a read-only Before / After geometry & requirement diff for a proposal
 * by replaying its ops via `@barocss/cad-model`'s `previewProposal`.
 */
export async function evaluateProposalDiff(
  review: StudioReviewDocument,
  proposalId: string,
): Promise<ProposalGeometryDelta> {
  const proposal = review.proposals.find(p => p.id === proposalId);
  if (!proposal) {
    throw new Error(`Proposal "${proposalId}" was not found.`);
  }

  const volumeBeforeMM3 = review.evaluation.totalVolumeMM3;
  const massBeforeG = review.evaluation.totalMassG;
  const bodyCountBefore = review.evaluation.bodyMetrics.length;
  const bboxBefore = review.evaluation.bounds;

  if (proposal.status !== 'open') {
    return {
      proposalId: proposal.id,
      status: proposal.status,
      afterDoc: null,
      afterEvaluation: null,
      replayError: `Proposal ${proposal.id} is already ${proposal.status}; replay diff applies to open proposals.`,
      volumeBeforeMM3,
      volumeAfterMM3: null,
      volumeDeltaMM3: null,
      volumeDeltaPercent: null,
      massBeforeG,
      massAfterG: null,
      massDeltaG: null,
      bodyCountBefore,
      bodyCountAfter: null,
      bboxBefore,
      bboxAfter: null,
      bboxSizeDelta: null,
      featureDiff: null,
      afterRequirements: [],
      afterRequirementsSummary: null,
    };
  }

  const evalAdapter = createEvalAdapter();
  const preview = await previewProposal(
    { doc: structuredClone(review.doc), bodies: [...review.evaluation.bodies] },
    proposal.id,
    evalAdapter,
  );

  if ('error' in preview) {
    return {
      proposalId: proposal.id,
      status: proposal.status,
      afterDoc: null,
      afterEvaluation: null,
      replayError: preview.error,
      volumeBeforeMM3,
      volumeAfterMM3: null,
      volumeDeltaMM3: null,
      volumeDeltaPercent: null,
      massBeforeG,
      massAfterG: null,
      massDeltaG: null,
      bodyCountBefore,
      bodyCountAfter: null,
      bboxBefore,
      bboxAfter: null,
      bboxSizeDelta: null,
      featureDiff: null,
      afterRequirements: [],
      afterRequirementsSummary: null,
    };
  }

  const afterDoc = preview.doc;
  const afterEvaluation = evaluateStudioDoc(afterDoc);
  const diff = treeDiff(review.doc, afterDoc);
  const { requirements: afterRequirements, summary: afterRequirementsSummary } = await summarizeRequirements(
    afterDoc,
    afterEvaluation.bodies,
    evalAdapter,
  );

  const volumeAfterMM3 = afterEvaluation.totalVolumeMM3;
  const volumeDeltaMM3 = roundNumber(volumeAfterMM3 - volumeBeforeMM3, 3);
  const volumeDeltaPercent = volumeBeforeMM3 > 0
    ? roundNumber((volumeDeltaMM3 / volumeBeforeMM3) * 100, 2)
    : null;

  const massAfterG = afterEvaluation.totalMassG;
  const massDeltaG = roundNumber(massAfterG - massBeforeG, 4);
  const bodyCountAfter = afterEvaluation.bodyMetrics.length;
  const bboxAfter = afterEvaluation.bounds;
  const bboxSizeDelta: readonly [number, number, number] | null = bboxBefore && bboxAfter
    ? [
      roundNumber(bboxAfter.size[0] - bboxBefore.size[0], 3),
      roundNumber(bboxAfter.size[1] - bboxBefore.size[1], 3),
      roundNumber(bboxAfter.size[2] - bboxBefore.size[2], 3),
    ]
    : null;

  return {
    proposalId: proposal.id,
    status: proposal.status,
    afterDoc,
    afterEvaluation,
    volumeBeforeMM3,
    volumeAfterMM3,
    volumeDeltaMM3,
    volumeDeltaPercent,
    massBeforeG,
    massAfterG,
    massDeltaG,
    bodyCountBefore,
    bodyCountAfter,
    bboxBefore,
    bboxAfter,
    bboxSizeDelta,
    featureDiff: summarizeTreeDiff(diff),
    afterRequirements,
    afterRequirementsSummary,
  };
}

/**
 * Read-only Quick-Fit Parameter Preview: evaluates modified numeric parameters on a cloned
 * document without mutating the baseline `StudioReviewDocument`.
 */
export async function evaluateParameterPreview(
  review: StudioReviewDocument,
  overrides: Readonly<Record<string, number>>,
): Promise<ParameterPreviewResult> {
  const nextDoc: StudioDoc = structuredClone(review.doc);
  const appliedOverrides: Record<string, number> = {};

  for (const descriptor of review.parameters) {
    const raw = overrides[descriptor.name];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const clamped = Math.min(descriptor.max, Math.max(descriptor.min, raw));
    if (clamped !== descriptor.baselineValue) {
      nextDoc.parameters[descriptor.name] = clamped;
      appliedOverrides[descriptor.name] = clamped;
    }
  }

  const evaluation = evaluateStudioDoc(nextDoc);
  const evalAdapter = createEvalAdapter();
  const { requirements, summary: requirementsSummary } = await summarizeRequirements(
    nextDoc,
    evaluation.bodies,
    evalAdapter,
  );

  const volumeDeltaMM3 = roundNumber(evaluation.totalVolumeMM3 - review.evaluation.totalVolumeMM3, 3);
  const volumeDeltaPercent = review.evaluation.totalVolumeMM3 > 0
    ? roundNumber((volumeDeltaMM3 / review.evaluation.totalVolumeMM3) * 100, 2)
    : null;
  const massDeltaG = roundNumber(evaluation.totalMassG - review.evaluation.totalMassG, 4);

  const bboxBefore = review.evaluation.bounds;
  const bboxAfter = evaluation.bounds;
  const bboxSizeDelta: readonly [number, number, number] | null = bboxBefore && bboxAfter
    ? [
      roundNumber(bboxAfter.size[0] - bboxBefore.size[0], 3),
      roundNumber(bboxAfter.size[1] - bboxBefore.size[1], 3),
      roundNumber(bboxAfter.size[2] - bboxBefore.size[2], 3),
    ]
    : null;

  return {
    doc: nextDoc,
    overrides: appliedOverrides,
    evaluation,
    requirements,
    requirementsSummary,
    volumeDeltaMM3,
    volumeDeltaPercent,
    massDeltaG,
    bboxSizeDelta,
  };
}

/** Build a deterministic "Open in Studio" URL carrying the current review state query parameters. */
export function buildStudioHandoffUrl(
  baseUrl: string,
  params: {
    readonly documentName: string;
    readonly documentDigest: string;
    readonly evidenceRevision: string;
    readonly selectedProposalId?: string | null;
    readonly previewMode?: 'before' | 'after';
    readonly parameterOverrides?: Readonly<Record<string, number>>;
  },
): string {
  const url = new URL(baseUrl || DEFAULT_STUDIO_URL);
  url.searchParams.set('source', 'barocss-review');
  url.searchParams.set('doc', params.documentName);
  url.searchParams.set('digest', params.documentDigest.slice(0, 16));
  url.searchParams.set('evidence', params.evidenceRevision.slice(0, 16));
  if (params.selectedProposalId) {
    url.searchParams.set('proposal', params.selectedProposalId);
    url.searchParams.set('mode', params.previewMode ?? 'before');
  }
  const overrides = params.parameterOverrides
    ? Object.entries(params.parameterOverrides).filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
    : [];
  if (overrides.length > 0) {
    url.searchParams.set('params', JSON.stringify(Object.fromEntries(overrides)));
  }
  return url.toString();
}

/** Package the current review selection, parameter overrides, and Studio launch URL for handoff. */
export function buildStudioHandoffPayload(options: StudioHandoffOptions): StudioHandoffPayload {
  const {
    review,
    selectedProposalId = null,
    previewMode = 'before',
    parameterOverrides = {},
    studioBaseUrl = DEFAULT_STUDIO_URL,
  } = options;

  const cleanOverrides = Object.fromEntries(
    Object.entries(parameterOverrides).filter(([, value]) => typeof value === 'number' && Number.isFinite(value)),
  );
  const safeName = review.label
    .replace(/\.bcad$/i, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'studio-review';

  const url = buildStudioHandoffUrl(studioBaseUrl, {
    documentName: review.label,
    documentDigest: review.metadata.documentDigest,
    evidenceRevision: review.metadata.evidenceRevision,
    selectedProposalId,
    previewMode,
    parameterOverrides: cleanOverrides,
  });

  const parts = [`${review.label} (${review.metadata.documentDigest.slice(0, 10)})`];
  if (selectedProposalId) parts.push(`proposal ${selectedProposalId} [${previewMode}]`);
  if (Object.keys(cleanOverrides).length > 0) {
    parts.push(`${Object.keys(cleanOverrides).length} parameter preview override(s)`);
  }

  return {
    url,
    fileName: `${safeName}.bcad`,
    documentDigest: review.metadata.documentDigest,
    evidenceRevision: review.metadata.evidenceRevision,
    selectedProposalId,
    previewMode,
    parameterOverrides: cleanOverrides,
    summary: parts.join(' · '),
  };
}

/** Encode a `StudioDoc` back to `.bcad` file bytes for download / Studio handoff. */
export function encodeStudioReviewFile(doc: StudioDoc): Uint8Array {
  try {
    return encodeStudioFile(doc);
  } catch {
    return new TextEncoder().encode(JSON.stringify(doc, null, 2) + '\n');
  }
}

/**
 * Generates a complete, self-consistent sample `.bcad` Studio review document featuring
 * parametric geometry, Hard & Soft requirements, an open replayable proposal (`P1`),
 * an accepted proposal (`P2`) with `left_out` partial acceptance, and decision history.
 */
export function createSampleReviewDocument(): StudioDoc {
  const rawBaseDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 4,
    units: 'mm',
    parameters: {
      width: 80,
      depth: 50,
      thickness: 12,
      holeRadius: 6,
    },
    nodes: [
      {
        id: 'n1',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [{ parameter: 'width' }, { parameter: 'depth' }],
      },
      {
        id: 'n2',
        kind: 'extrude',
        sketch: 0,
        height: { parameter: 'thickness' },
      },
      {
        id: 'n3',
        kind: 'hole',
        parent: { node: 1, side: 'solid' },
        center: [40, 25],
        radius: { parameter: 'holeRadius' },
      },
    ],
    outputs: {},
    bodies: {
      b1: { name: 'Mounting Plate' },
    },
    requirements: [
      {
        id: 'REQ-WIDTH',
        source: 'Mounting plate width must not exceed 90 mm.',
        subject: 'Envelope X',
        hard: true,
        basis: 'stated',
        said: 'verified',
        check: { op: '<=', query: { fn: 'bbox', axis: 'x' }, value: 90, unit: 'mm' },
      },
      {
        id: 'REQ-HEIGHT',
        source: 'Keep overall plate height at or below 15 mm for enclosure clearance.',
        subject: 'Envelope Z',
        hard: false,
        basis: 'assumed',
        check: { op: '<=', query: { fn: 'bbox', axis: 'z' }, value: 15, unit: 'mm' },
      },
      {
        id: 'REQ-SOLIDS',
        source: 'Part must remain a single contiguous solid body.',
        subject: 'Topology',
        hard: true,
        basis: 'stated',
        invariant: true,
        invariant_reason: 'Single machined plate',
        check: { op: '==', query: { fn: 'count_solids' }, value: 1 },
      },
    ],
  };

  const normalized = readStudioDoc(JSON.stringify(rawBaseDoc));
  const baseDoc = 'error' in normalized ? rawBaseDoc : normalized.doc;
  const evidenceRev = requirementEvidenceRevision(baseDoc);
  const baseDigest = digestOf(baseDoc).slice(0, 12);

  return {
    ...baseDoc,
    proposals: [
      {
        id: 'P1',
        title: 'Thicken plate to 18 mm for stiffer bolt clamp',
        status: 'open',
        by: { agent: 'design-copilot', model: 'barocss-cad-v2' },
        at: '2026-11-30T14:20:00.000Z',
        prompt: 'Increase plate thickness to improve bending stiffness under bolt preload.',
        plan: 'Raise parameter thickness from 12 mm to 18 mm while keeping mounting bore centered.',
        requirements: ['REQ-WIDTH', 'REQ-HEIGHT', 'REQ-SOLIDS'],
        base: baseDigest,
        base_evidence_revision: evidenceRev,
        ops: [
          { tool: 'set_parameters', args: { set: { thickness: 18 } } },
        ],
        risk: {
          level: 'medium',
          features_touched: 1,
          references_broken: 0,
          hard_requirements_changed: [],
          approval: [],
        },
        checks: {
          before: { pass: 3, fail: 0, unknown: 0 },
          after: { pass: 2, fail: 1, unknown: 0 },
          newly_failing: ['REQ-HEIGHT'],
          newly_passing: [],
        },
        summary: 'parameters thickness (12 → 18 mm); checks 3/0 → 2/1',
      },
      {
        id: 'P2',
        title: 'Center M12 clearance bore on plate',
        status: 'accepted',
        by: { agent: 'design-copilot', model: 'barocss-cad-v2' },
        at: '2026-11-29T09:45:00.000Z',
        plan: 'Add centered Ø12 mm through hole and optional edge chamfer.',
        requirements: ['REQ-SOLIDS'],
        base: 'baseline-0001',
        ops: [],
        risk: {
          level: 'low',
          features_touched: 1,
          references_broken: 0,
          hard_requirements_changed: [],
          approval: [],
        },
        checks: {
          before: { pass: 2, fail: 1, unknown: 0 },
          after: { pass: 3, fail: 0, unknown: 0 },
          newly_failing: [],
          newly_passing: ['REQ-SOLIDS'],
        },
        summary: '1 added (through hole); checks 2/1 → 3/0',
        decided: {
          by: 'lead-engineer',
          at: '2026-11-29T10:02:00.000Z',
          note: 'Accepted centered bore; deferred cosmetic chamfer.',
          left_out: ['edge-chamfer'],
          model_hash: baseDigest,
          evidence_revisions: { before: 'rev-prev-0001', after: evidenceRev },
        },
      },
    ],
    history: [
      {
        id: 'h1',
        at: '2026-11-29T09:45:00.000Z',
        kind: 'proposal',
        by: { agent: 'design-copilot', model: 'barocss-cad-v2' },
        proposal: 'P2',
        summary: 'P2 Center M12 clearance bore on plate',
      },
      {
        id: 'h2',
        at: '2026-11-29T10:02:00.000Z',
        kind: 'accept',
        by: { agent: 'lead-engineer' },
        proposed_by: { agent: 'design-copilot', model: 'barocss-cad-v2' },
        proposal: 'P2',
        model_hash: baseDigest,
        evidence_revisions: { before: 'rev-prev-0001', after: evidenceRev },
        summary: 'Accepted P2 (left out: edge-chamfer)',
      },
      {
        id: 'h3',
        at: '2026-11-30T14:20:00.000Z',
        kind: 'proposal',
        by: { agent: 'design-copilot', model: 'barocss-cad-v2' },
        proposal: 'P1',
        summary: 'P1 Thicken plate to 18 mm for stiffer bolt clamp',
        risk: {
          level: 'medium',
          features_touched: 1,
          references_broken: 0,
          hard_requirements_changed: [],
          approval: [],
        },
      },
    ],
  };
}
