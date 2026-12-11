// Issue #793: Versioned multi-agent CAD delivery across part, assembly, 1:1 SVG drawing,
// and STEP AP214 exchange — built on top of D583–D586 (`taskPlan`, `taskExecution`, `taskDrawing`),
// `checkAssembly` (`PARTS_MEET`), `projectViews` + `sheetSvg`, and `@barocss/cad` STEP AP214 export/import.
import {
  checkOutput,
  evaluateCadPart,
  exportStepAssembly,
  importStepAssembly,
  massPropertiesOf,
  STEP_IDENTITY_PLACEMENT,
  type Brep,
  type StepAssemblyDefinition,
  type StepAssemblyOccurrence,
} from '@barocss/cad';
import {
  buildMultiAgentAssemblyFixtureDoc,
  buildMultiAgentConflictFixtureDoc,
} from '../app/multiAgentDeliveryFixtures';
import { withHistory } from '../chat/proposals';
import { checkSpec, modelHash } from '../chat/spec';
import type { ChatState, Evaluate } from '../chat/toolKit';
import type { StudioDoc } from '../doc/types';
import { projectViews } from '../drawing/project';
import { buildSheets } from '../drawing/sheetSet';
import { defaultDrawing, readDrawing } from '../drawing/types';
import { encodeStudioFile, readStudioFile } from '../engine/container';
import { evaluateDoc, evaluatePart } from '../engine/evaluate';
import { toPartDocument } from '../engine/part';
import { sheetSvg } from '../io/svg';
import { digestOf } from '../util/digest';
import { checkAssembly } from './assembly';
import { userToken } from './ecr';
import { interfacesRevision } from './interfaces';
import type { Lease } from './parts';
import {
  applyTaskDecision,
  bindTaskDecision,
  buildTaskCandidate,
  taskCandidateImpact,
  taskSubmissionForDimension,
  type TaskCandidate,
  type TaskContext,
  type TaskWorkerContext,
} from './taskExecution';
import {
  compileTaskPlan,
  taskHeightEdit,
  type TaskPlan,
  type TaskPlanRequest,
} from './taskPlan';

export type MultiAgentDeliveryProfileId =
  | 'part-assembly-drawing-svg'
  | 'dual-candidate-pair-approval'
  | 'step-ap214-exchange'
  | 'conflict-parts-meet-control';

export interface MultiAgentDeliveryProfile {
  readonly id: MultiAgentDeliveryProfileId;
  readonly scope: string;
  readonly localWorkers: number;
  readonly providerCalls: 0;
  readonly providerCostUsd: 0;
  readonly requiresUserApproval: boolean;
  readonly exchangeFormats: readonly ('bcad' | 'svg-1to1' | 'step-ap214')[];
}

export const MULTI_AGENT_DELIVERY_PROFILES: readonly MultiAgentDeliveryProfile[] = Object.freeze([
  Object.freeze<MultiAgentDeliveryProfile>({
    id: 'part-assembly-drawing-svg',
    scope: 'Single-approval integration from typed spec through isolated candidate, native Save, fresh Open, driving edit, and 1:1 SVG drawing',
    localWorkers: 2,
    providerCalls: 0,
    providerCostUsd: 0,
    requiresUserApproval: true,
    exchangeFormats: ['bcad', 'svg-1to1'],
  }),
  Object.freeze<MultiAgentDeliveryProfile>({
    id: 'dual-candidate-pair-approval',
    scope: 'Two independently owned occurrence edits integrated under one user approval into one idempotent checkpoint',
    localWorkers: 2,
    providerCalls: 0,
    providerCostUsd: 0,
    requiresUserApproval: true,
    exchangeFormats: ['bcad', 'svg-1to1'],
  }),
  Object.freeze<MultiAgentDeliveryProfile>({
    id: 'step-ap214-exchange',
    scope: 'STEP AP214 assembly exchange preserving shared product definitions, occurrence names, placements, and exact mm³ volumes',
    localWorkers: 2,
    providerCalls: 0,
    providerCostUsd: 0,
    requiresUserApproval: true,
    exchangeFormats: ['bcad', 'step-ap214'],
  }),
  Object.freeze<MultiAgentDeliveryProfile>({
    id: 'conflict-parts-meet-control',
    scope: 'Pre-approval combined interference (PARTS_MEET), stale spec/interface, conflicting ownership, required unknown, rejection, and Stop controls',
    localWorkers: 2,
    providerCalls: 0,
    providerCostUsd: 0,
    requiresUserApproval: true,
    exchangeFormats: ['bcad'],
  }),
]);

/** Explicit separation of geometric CAD feature dependencies vs multi-agent scheduling dependencies (#793). */
export interface CadFeatureDependencyEdge {
  readonly occurrence: string;
  readonly childFeature: string;
  readonly parentFeature: string;
  readonly relation: 'sketch-to-extrude' | 'boolean-operand' | 'feature-parent';
}

export interface AgentWorkDependencyEdge {
  readonly taskId: string;
  readonly dependsOnTaskId: string;
  readonly holder: string;
  readonly upstreamHolder: string;
}

export interface DependencySeparationReport {
  readonly cadFeatureDependencies: readonly CadFeatureDependencyEdge[];
  readonly agentWorkDependencies: readonly AgentWorkDependencyEdge[];
  readonly distinctCategories: true;
}

/** Extract CAD feature-graph dependencies separately from agent task scheduling dependencies. */
export function classifyCadAndAgentDependencies(doc: StudioDoc, plan: TaskPlan): DependencySeparationReport {
  const cadFeatureDependencies: CadFeatureDependencyEdge[] = [];
  for (const inst of doc.instances ?? []) {
    inst.doc.nodes.forEach((node, idx) => {
      const childId = node.id ?? `n${idx}`;
      if (node.kind === 'extrude' && typeof node.sketch === 'number') {
        const parentId = inst.doc.nodes[node.sketch]?.id ?? `n${node.sketch}`;
        cadFeatureDependencies.push({
          occurrence: inst.id,
          childFeature: childId,
          parentFeature: parentId,
          relation: 'sketch-to-extrude',
        });
      } else if ('parent' in node && node.parent && typeof node.parent === 'object' && 'node' in node.parent) {
        const pIdx = Number(node.parent.node);
        const parentId = inst.doc.nodes[pIdx]?.id ?? `n${pIdx}`;
        cadFeatureDependencies.push({
          occurrence: inst.id,
          childFeature: childId,
          parentFeature: parentId,
          relation: 'feature-parent',
        });
      }
    });
  }

  const holderByTask = new Map(plan.tasks.map(t => [t.id, t.holder]));
  const agentWorkDependencies: AgentWorkDependencyEdge[] = [];
  for (const task of plan.tasks) {
    for (const depId of task.dependsOn) {
      agentWorkDependencies.push({
        taskId: task.id,
        dependsOnTaskId: depId,
        holder: task.holder,
        upstreamHolder: holderByTask.get(depId) ?? 'unknown',
      });
    }
  }
  return {
    cadFeatureDependencies,
    agentWorkDependencies,
    distinctCategories: true,
  };
}

export interface CommittedPairCheckpoint {
  readonly operationId: string;
  readonly checkpointId: string;
  readonly nativeSha256: string;
  readonly specRevision: string;
  readonly taskIds: readonly string[];
  readonly doc: StudioDoc;
  readonly acceptanceCount: number;
}

export interface PairIntegrationLedger {
  readonly committedByOperationId: Map<string, CommittedPairCheckpoint>;
  checkpointCount: number;
}

export function createPairIntegrationLedger(): PairIntegrationLedger {
  return { committedByOperationId: new Map(), checkpointCount: 0 };
}

export interface IntegrateMultiAgentPairResult {
  readonly ok: true;
  readonly idempotentReplay: boolean;
  readonly checkpoint: CommittedPairCheckpoint;
}

export interface IntegrateMultiAgentPairRefusal {
  readonly ok: false;
  readonly code: 'PARTS_MEET' | 'TASK_STOPPED' | 'TASK_STALE_BASELINE' | 'TASK_CANDIDATE_INVALID' | 'TASK_DECISION_UNTRUSTED';
  readonly message: string;
  readonly findings?: readonly string[];
}

const evalPart: Evaluate = async doc => evaluatePart(doc, 1);

const ERR_TASK_STOPPED_BEFORE_APPROVAL: IntegrateMultiAgentPairRefusal = {
  ok: false,
  code: 'TASK_STOPPED',
  message: 'Multi-agent integration stopped before approval.',
};
const ERR_TASK_STALE_BASELINE: IntegrateMultiAgentPairRefusal = {
  ok: false,
  code: 'TASK_STALE_BASELINE',
  message: 'Base assembly or spec revision moved before integration.',
};
const ERR_TASK_CANDIDATE_INVALID: IntegrateMultiAgentPairRefusal = {
  ok: false,
  code: 'TASK_CANDIDATE_INVALID',
  message: 'Pair candidates must share spec revision and own distinct occurrences.',
};
const ERR_TASK_STOPPED_DURING_REPLAY: IntegrateMultiAgentPairRefusal = {
  ok: false,
  code: 'TASK_STOPPED',
  message: 'Multi-agent integration stopped during candidate replay.',
};
const ERR_TASK_STOPPED_BEFORE_CHECKPOINT: IntegrateMultiAgentPairRefusal = {
  ok: false,
  code: 'TASK_STOPPED',
  message: 'Multi-agent integration stopped right before checkpoint publication.',
};
const ASSEMBLY_PROJECT_VIEWS_OPTS = { views: ['front', 'top', 'right'] as const };
const EMPTY_STEP_OCCURRENCES: StepAssemblyOccurrence[] = [];
const EMPTY_STEP_BREPS: Brep[] = [];

/**
 * Integrate two independently verified isolated worker candidates under ONE Studio user approval
 * into ONE idempotent checkpoint, enforcing pre-approval `PARTS_MEET` conflict checks and Stop control.
 */
export async function integrateMultiAgentPair(params: {
  operationId: string;
  baseDoc: StudioDoc;
  plan: TaskPlan;
  candidates: readonly [TaskCandidate, TaskCandidate];
  context: TaskContext;
  ledger: PairIntegrationLedger;
  approvedAt?: string;
  signal?: AbortSignal;
}): Promise<IntegrateMultiAgentPairResult | IntegrateMultiAgentPairRefusal> {
  const { operationId, baseDoc, plan, candidates: [c1, c2], context, ledger, signal } = params;
  const existing = ledger.committedByOperationId.get(operationId);
  if (existing) {
    return { ok: true, idempotentReplay: true, checkpoint: existing };
  }

  if (signal?.aborted) {
    return ERR_TASK_STOPPED_BEFORE_APPROVAL;
  }
  if (digestOf(baseDoc) !== plan.baselineDigest || context.activePlan.specRevision !== plan.specRevision) {
    return ERR_TASK_STALE_BASELINE;
  }
  if (c1.specRevision !== plan.specRevision || c2.specRevision !== plan.specRevision || c1.scope.occurrence === c2.scope.occurrence) {
    return ERR_TASK_CANDIDATE_INVALID;
  }

  // Reconstruct combined candidate assembly on an isolated copy BEFORE user acceptance to detect `PARTS_MEET`.
  const at = params.approvedAt ?? new Date().toISOString();
  const state0: ChatState = { doc: structuredClone(baseDoc), bodies: [] };
  const dec1 = bindTaskDecision(c1, true, userToken(at));
  if ('error' in dec1) {
    return { ok: false, code: 'TASK_DECISION_UNTRUSTED', message: dec1.error.message };
  }
  const applied1 = await applyTaskDecision(dec1, state0, context, evalPart);
  if ('error' in applied1) {
    return { ok: false, code: 'TASK_CANDIDATE_INVALID', message: applied1.error.message };
  }

  const dec2 = bindTaskDecision(c2, true, userToken(at));
  if ('error' in dec2) {
    return { ok: false, code: 'TASK_DECISION_UNTRUSTED', message: dec2.error.message };
  }
  const applied2 = await applyTaskDecision(dec2, state0, context, evalPart);
  if ('error' in applied2) {
    return { ok: false, code: 'TASK_CANDIDATE_INVALID', message: applied2.error.message };
  }

  if (signal?.aborted) {
    return ERR_TASK_STOPPED_DURING_REPLAY;
  }

  // Merge the two disjoint occurrence updates into one combined candidate assembly.
  const occ1 = applied1.doc.instances!.find(i => i.id === c1.scope.occurrence)!;
  const occ2 = applied2.doc.instances!.find(i => i.id === c2.scope.occurrence)!;
  const combinedCandidate: StudioDoc = {
    ...structuredClone(baseDoc),
    instances: baseDoc.instances!.map(inst =>
      inst.id === occ1.id ? structuredClone(occ1) : inst.id === occ2.id ? structuredClone(occ2) : structuredClone(inst),
    ),
  };

  // Pre-approval assembly interference check (`PARTS_MEET`) — refuses BEFORE writing any History acceptance or checkpoint!
  const assemblyCheck = await checkAssembly(combinedCandidate, evalPart, { requireComplete: true });
  const meetFindings = assemblyCheck.findings.filter(f => f.code === 'PARTS_MEET');
  if (meetFindings.length > 0) {
    return {
      ok: false,
      code: 'PARTS_MEET',
      message: `Combined candidates interpenetrate before approval: ${meetFindings.map(f => f.message).join('; ')}`,
      findings: meetFindings.map(f => f.message),
    };
  }

  if (signal?.aborted) {
    return ERR_TASK_STOPPED_BEFORE_CHECKPOINT;
  }

  // Record ONE Studio approval acceptance in History and publish ONE committed checkpoint.
  const committedDoc = withHistory(combinedCandidate, {
    kind: 'accept',
    by: { agent: 'user' },
    at,
    model_hash: modelHash(combinedCandidate),
    summary: `Approve both candidates (${c1.taskId}, ${c2.taskId}) under operation ${operationId}`,
  });

  const nativeBytes = encodeStudioFile(committedDoc);
  const nativeSha256 = digestOf(Array.from(nativeBytes));
  ledger.checkpointCount += 1;
  const checkpoint: CommittedPairCheckpoint = Object.freeze({
    operationId,
    checkpointId: `ckpt-${ledger.checkpointCount}`,
    nativeSha256,
    specRevision: plan.specRevision,
    taskIds: [c1.taskId, c2.taskId],
    doc: committedDoc,
    acceptanceCount: (committedDoc.history ?? []).filter(h => h.kind === 'accept').length,
  });
  ledger.committedByOperationId.set(operationId, checkpoint);
  return { ok: true, idempotentReplay: false, checkpoint };
}

export interface AssemblyDrawingExchangeReceipt {
  readonly svgLength: number;
  readonly frontViewEdgeCount: number;
  readonly stepLength: number;
  readonly stepOccurrenceCount: number;
  readonly stepTotalVolumeMm3: number;
  readonly stepPartVolumesMm3: Readonly<Record<string, number>>;
  readonly stepOccurrenceNames: readonly string[];
}

/** Generate real 1:1 Assembly SVG + STEP AP214 assembly exchange and independently read both back. */
export function exportAndVerifyAssemblyExchange(doc: StudioDoc): AssemblyDrawingExchangeReceipt {
  const instances = doc.instances ?? [];
  const breps: Brep[] = [];
  const prefixes: string[] = [];
  const definitions: StepAssemblyDefinition[] = [];
  const occurrences: StepAssemblyOccurrence[] = [];

  for (const inst of instances) {
    const partRes = evaluateCadPart(toPartDocument(inst.doc));
    if (partRes.outputs.length !== 1) throw new Error(`Expected 1 native solid for ${inst.id}`);
    const out = partRes.outputs[0];
    const check = checkOutput(out);
    if (!check.valid) throw new Error(`Invalid native B-Rep on ${inst.id}`);

    // Translate B-Rep into world assembly coordinates for 1:1 assembly projection.
    const [tx, ty, tz] = inst.position;
    const translatedBrep: Brep = {
      ...out.brep,
      vertices: out.brep.vertices.map(v => ({
        ...v,
        point: [v.point[0] + tx, v.point[1] + ty, v.point[2] + tz] as [number, number, number],
      })),
    };
    breps.push(translatedBrep);
    prefixes.push(`${inst.id}/`);

    const defId = `def-${inst.id}`;
    definitions.push({
      id: defId,
      name: inst.name,
      revision: 'rev-1',
      breps: [out.brep],
      occurrences: EMPTY_STEP_OCCURRENCES,
    });
    occurrences.push({
      id: inst.id,
      name: inst.name,
      definitionId: defId,
      placement: {
        ...STEP_IDENTITY_PLACEMENT,
        offset: [tx, ty, tz],
      },
      referenceDesignator: inst.id,
    });
  }

  // 1. Real 1:1 Assembly SVG export (`projectViews` + `buildSheets` + `sheetSvg`).
  const drawingSettings = readDrawing(doc.drawing ?? { ...defaultDrawing(), scope: { kind: 'assembly' }, scale: 1, title: 'Riser and gauge block' });
  const projected = projectViews(breps, prefixes, ASSEMBLY_PROJECT_VIEWS_OPTS);
  if (!projected.ok) throw new Error(`Assembly drawing projection failed: ${projected.error}`);
  const sheets = buildSheets(projected.views, drawingSettings, {
    title: drawingSettings.title || 'Riser and gauge block',
    date: '2026-12-06',
    doc,
  });
  const svg = sheetSvg(sheets[0].sheet, drawingSettings.title || 'Riser and gauge block');
  // Parse actual emitted `<g class="view" data-view="front">` `<line>` segments (matching the #793 SVG oracle).
  const frontMatch = /<g[^>]*class="view"[^>]*data-view="front"[^>]*>([\s\S]*?)<\/g>/.exec(svg);
  const frontLines = frontMatch ? [...frontMatch[1].matchAll(/<line\b[^>]*x1="([^"]+)"[^>]*y1="([^"]+)"[^>]*x2="([^"]+)"[^>]*y2="([^"]+)"/g)] : [];
  const uniqueFrontEdges = new Set(
    frontLines.map(([, x1, y1, x2, y2]) => {
      const a = `${Number(x1).toFixed(3)},${Number(y1).toFixed(3)}`;
      const b = `${Number(x2).toFixed(3)},${Number(y2).toFixed(3)}`;
      return a < b ? `${a}|${b}` : `${b}|${a}`;
    }),
  );
  const frontViewEdgeCount = uniqueFrontEdges.size;

  // 2. Real STEP AP214 Assembly export + independent `importStepAssembly` readback!
  const stepText = exportStepAssembly(
    {
      rootId: 'asm-root',
      definitions: [
        {
          id: 'asm-root',
          name: 'Riser and gauge block assembly',
          revision: 'rev-1',
          breps: EMPTY_STEP_BREPS,
          occurrences,
        },
        ...definitions,
      ],
    },
    { schema: 'AP214', name: 'Riser and gauge block assembly' },
  );
  const imported = importStepAssembly(stepText);
  const defById = new Map(imported.definitions.map(d => [d.id, d]));
  const rootDef = defById.get(imported.rootId);
  const importedOccurrences = rootDef?.occurrences ?? [];
  const stepPartVolumesMm3: Record<string, number> = {};
  let stepTotalVolumeMm3 = 0;
  const stepOccurrenceNames: string[] = [];
  for (const occ of importedOccurrences) {
    stepOccurrenceNames.push(occ.name);
    const childDef = defById.get(occ.definitionId);
    const vol = (childDef?.breps ?? []).reduce(
      (sum, b) => sum + massPropertiesOf({ id: occ.id, feature: occ.id, representation: 'planar', bodyCount: 1, brep: b }).volume,
      0,
    );
    stepPartVolumesMm3[occ.name] = vol;
    stepTotalVolumeMm3 += vol;
  }

  return {
    svgLength: svg.length,
    frontViewEdgeCount,
    stepLength: stepText.length,
    stepOccurrenceCount: importedOccurrences.length,
    stepTotalVolumeMm3,
    stepPartVolumesMm3,
    stepOccurrenceNames,
  };
}

export interface MultiAgentQualificationCase {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface MultiAgentDeliveryQualificationReport {
  readonly qualified: boolean;
  readonly elapsedMs: number;
  readonly providerCalls: 0;
  readonly providerCostUsd: 0;
  readonly profiles: readonly MultiAgentDeliveryProfile[];
  readonly dependencies: DependencySeparationReport;
  readonly exchange: AssemblyDrawingExchangeReceipt;
  readonly cases: readonly MultiAgentQualificationCase[];
  readonly summary: string;
}

export interface InteractivePairApprovalResult {
  readonly ok: boolean;
  readonly doc?: StudioDoc;
  readonly message: string;
  readonly exchange?: AssemblyDrawingExchangeReceipt;
}

/** Live Studio interactive action: compile plan, run both isolated local workers (6 / 4 mm), and integrate under 1 approval. */
export async function runInteractivePairApproval(baseDoc: StudioDoc): Promise<InteractivePairApprovalResult> {
  const identity = { projectId: 'studio', documentId: 'riser-gauge-assembly' };
  const policyRevision = 'user-proposal-v1';
  const planReq: TaskPlanRequest = {
    identity,
    policyRevision,
    maxTasks: 2,
    throughSequence: 8,
    tasks: [
      { id: 'riser', occurrence: 'p1', holder: 'riser-worker', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z' },
      { id: 'gauge', occurrence: 'p2', holder: 'gauge-worker', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z' },
    ],
  };
  const plan = compileTaskPlan(baseDoc, planReq);
  if ('error' in plan) return { ok: false, message: `${plan.error.code}: ${plan.error.message}` };
  const leases = new Map<string, Lease>(plan.tasks.map(t => [t.occurrence, { part: t.occurrence, holder: t.holder, contract: interfacesRevision(baseDoc), until: 5 }]));
  const baseCtx: TaskContext = { activePlan: plan, identity, policyRevision, leases, sequence: 1 };
  const state: ChatState = { doc: baseDoc, bodies: [] };

  const c1 = await buildTaskCandidate(
    plan,
    state,
    taskSubmissionForDimension({ taskId: 'riser', specRevision: plan.specRevision, inputDigest: plan.tasks.find(t => t.id === 'riser')!.inputDigest }, 'height', 6),
    { ...baseCtx, worker: 'riser-worker' },
    evalPart,
  );
  if ('error' in c1) return { ok: false, message: `riser: ${c1.error.code} — ${c1.error.message}` };

  const c2 = await buildTaskCandidate(
    plan,
    state,
    taskSubmissionForDimension({ taskId: 'gauge', specRevision: plan.specRevision, inputDigest: plan.tasks.find(t => t.id === 'gauge')!.inputDigest }, 'height', 4),
    { ...baseCtx, worker: 'gauge-worker' },
    evalPart,
  );
  if ('error' in c2) return { ok: false, message: `gauge: ${c2.error.code} — ${c2.error.message}` };

  const ledger = createPairIntegrationLedger();
  const integrated = await integrateMultiAgentPair({
    operationId: `op-${plan.specRevision.slice(0, 8)}`,
    baseDoc,
    plan,
    candidates: [c1, c2],
    context: baseCtx,
    ledger,
  });
  if (!integrated.ok) return { ok: false, message: `${integrated.code}: ${integrated.message}` };

  const exchange = exportAndVerifyAssemblyExchange(integrated.checkpoint.doc);
  return {
    ok: true,
    doc: integrated.checkpoint.doc,
    exchange,
    message: `APPROVED (${integrated.checkpoint.checkpointId}): Riser 6 mm (2352 mm³) + Gauge 4 mm (384 mm³) · SVG ${exchange.frontViewEdgeCount} front edges · STEP AP214 ${exchange.stepTotalVolumeMm3.toFixed(0)} mm³`,
  };
}

/** Live Studio interactive action: apply a manual 6 -> 8 mm driving edit on Mounting riser after open, re-evaluating requirements. */
export async function applyPostOpenRiserEdit(doc: StudioDoc, newHeightMm = 8): Promise<{ doc: StudioDoc; riserVolumeMm3: number; gaugeVolumeMm3: number; riserReqStatus: string }> {
  const riserInst = doc.instances?.find(i => i.id === 'p1');
  if (!riserInst) throw new Error('Expected p1 Mounting riser occurrence.');
  const edited = taskHeightEdit(doc, riserInst, 1, newHeightMm);
  const nextDoc = edited.doc;
  const rPart = evaluateCadPart(toPartDocument(nextDoc.instances!.find(i => i.id === 'p1')!.doc));
  const gPart = evaluateCadPart(toPartDocument(nextDoc.instances!.find(i => i.id === 'p2')!.doc));
  const riserVolumeMm3 = massPropertiesOf(rPart.outputs[0]).volume;
  const gaugeVolumeMm3 = massPropertiesOf(gPart.outputs[0]).volume;
  const evRiser = evaluatePart(edited.local, 1);
  const spec = await checkSpec(edited.local, evRiser.ok ? evRiser.bodies : [], evalPart);
  const riserReqStatus = spec.outcomes.get('height')?.status ?? 'unknown';
  return { doc: nextDoc, riserVolumeMm3, gaugeVolumeMm3, riserReqStatus };
}

/** Inspect live assembly metrics for Studio panel without deep imports. */
export function inspectMultiAgentDocState(doc: StudioDoc) {
  const ev = evaluateDoc(doc, 1);
  const instances = doc.instances ?? [];
  const parts = instances.map(inst => {
    const p = evaluateCadPart(toPartDocument(inst.doc));
    const vol = p.outputs[0] ? massPropertiesOf(p.outputs[0]).volume : 0;
    const ext = inst.doc.nodes[1];
    const h = ext && 'height' in ext && typeof ext.height === 'number' ? ext.height : 0;
    return { id: inst.id, name: inst.name, heightMm: h, volumeMm3: vol, xMm: inst.position[0] };
  });
  return {
    ok: ev.ok,
    revision: digestOf(doc).slice(0, 16),
    partCount: instances.length,
    totalVolumeMm3: parts.reduce((s, p) => s + p.volumeMm3, 0),
    parts,
    acceptCount: (doc.history ?? []).filter(h => h.kind === 'accept').length,
  };
}

/**
 * Full end-to-end #793 qualification suite across:
 * 1. Typed spec + CAD-vs-Agent dependency separation
 * 2. Dual isolated workers -> single Studio approval -> idempotent checkpoint
 * 3. Fresh native Save/Open + 1:1 SVG assembly drawing (8 front edges) + STEP AP214 readback (2,736 mm³)
 * 4. Post-open manual driving edit (Riser 6 -> 8 mm = 3,136 mm³) failing original 6 mm requirement
 * 5. PARTS_MEET conflict control before approval (0 acceptances, 0 checkpoints, bytes intact)
 * 6. Stale spec/interface, worker scope, required unknown, rejection & Stop controls
 */
export async function runMultiAgentDeliveryQualificationSuite(): Promise<MultiAgentDeliveryQualificationReport> {
  const t0 = performance.now();
  const cases: MultiAgentQualificationCase[] = [];

  const baseDoc = buildMultiAgentAssemblyFixtureDoc(5, 3, 45);
  const identity = { projectId: 'qual-793', documentId: 'riser-gauge' };
  const policyRevision = 'user-proposal-v1';
  const planReq: TaskPlanRequest = {
    identity,
    policyRevision,
    maxTasks: 2,
    throughSequence: 8,
    tasks: [
      { id: 'riser', occurrence: 'p1', holder: 'riser-worker', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z' },
      { id: 'gauge', occurrence: 'p2', holder: 'gauge-worker', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z', dependsOn: ['riser'] },
    ],
  };

  // Case 1: Typed spec compilation + explicit CAD feature vs Agent work dependency separation
  const plan = compileTaskPlan(baseDoc, planReq);
  if ('error' in plan) throw new Error(`Unexpected plan error: ${plan.error.code}: ${plan.error.message}`);
  const dependencies = classifyCadAndAgentDependencies(baseDoc, plan);
  const depOk =
    dependencies.cadFeatureDependencies.length === 2 &&
    dependencies.cadFeatureDependencies.every(e => e.relation === 'sketch-to-extrude') &&
    dependencies.agentWorkDependencies.length === 1 &&
    dependencies.agentWorkDependencies[0].taskId === 'gauge' &&
    dependencies.agentWorkDependencies[0].dependsOnTaskId === 'riser';
  cases.push({
    id: 'dependency-separation',
    label: 'Distinguish CAD feature dependencies from agent work dependencies',
    passed: depOk,
    detail: `CAD edges=${dependencies.cadFeatureDependencies.length} (sketch->extrude) · Agent edges=${dependencies.agentWorkDependencies.length} (gauge->riser)`,
  });

  // Case 2: Isolated two-worker candidates (independent parallel plan for pair integration)
  const pairPlan = compileTaskPlan(baseDoc, {
    ...planReq,
    tasks: [
      { id: 'riser', occurrence: 'p1', holder: 'riser-worker', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z' },
      { id: 'gauge', occurrence: 'p2', holder: 'gauge-worker', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z' },
    ],
  });
  if ('error' in pairPlan) throw new Error(`Pair plan failed: ${pairPlan.error.message}`);
  const leases = new Map<string, Lease>(pairPlan.tasks.map(t => [t.occurrence, { part: t.occurrence, holder: t.holder, contract: interfacesRevision(baseDoc), until: 5 }]));
  const baseCtx: TaskContext = { activePlan: pairPlan, identity, policyRevision, leases, sequence: 1 };
  const state: ChatState = { doc: baseDoc, bodies: [] };

  const riserCandidate = await buildTaskCandidate(
    pairPlan,
    state,
    taskSubmissionForDimension({ taskId: 'riser', specRevision: pairPlan.specRevision, inputDigest: pairPlan.tasks.find(t => t.id === 'riser')!.inputDigest }, 'height', 6),
    { ...baseCtx, worker: 'riser-worker' },
    evalPart,
  );
  const gaugeCandidate = await buildTaskCandidate(
    pairPlan,
    state,
    taskSubmissionForDimension({ taskId: 'gauge', specRevision: pairPlan.specRevision, inputDigest: pairPlan.tasks.find(t => t.id === 'gauge')!.inputDigest }, 'height', 4),
    { ...baseCtx, worker: 'gauge-worker' },
    evalPart,
  );
  const workersOk =
    !('error' in riserCandidate) &&
    !('error' in gaugeCandidate) &&
    Math.abs(riserCandidate.geometry.volumeMm3 - 2352) < 1e-6 &&
    Math.abs(gaugeCandidate.geometry.volumeMm3 - 384) < 1e-6;
  cases.push({
    id: 'isolated-workers',
    label: 'Isolated local workers build verified 6 mm riser (2,352 mm³) & 4 mm gauge (384 mm³)',
    passed: workersOk,
    detail: workersOk ? 'riser=2352 mm³ · gauge=384 mm³ · independent native oracles PASS' : 'worker verification failed',
  });
  if ('error' in riserCandidate || 'error' in gaugeCandidate) throw new Error('Worker candidate build failed');

  // Case 3: Single Studio user approval (`Approve both candidates`) + idempotent retry (2 repeats -> identical checkpoint SHA-256)
  const ledger = createPairIntegrationLedger();
  const opId = 'approve-pair-793-v1';
  const integrated = await integrateMultiAgentPair({
    operationId: opId,
    baseDoc,
    plan: pairPlan,
    candidates: [riserCandidate, gaugeCandidate],
    context: baseCtx,
    ledger,
    approvedAt: '2026-12-06T12:00:00.000Z',
  });
  const retry1 = await integrateMultiAgentPair({
    operationId: opId,
    baseDoc,
    plan: pairPlan,
    candidates: [riserCandidate, gaugeCandidate],
    context: baseCtx,
    ledger,
    approvedAt: '2026-12-06T12:00:01.000Z',
  });
  const retry2 = await integrateMultiAgentPair({
    operationId: opId,
    baseDoc,
    plan: pairPlan,
    candidates: [riserCandidate, gaugeCandidate],
    context: baseCtx,
    ledger,
    approvedAt: '2026-12-06T12:00:02.000Z',
  });
  const pairOk =
    integrated.ok &&
    !integrated.idempotentReplay &&
    retry1.ok && retry1.idempotentReplay &&
    retry2.ok && retry2.idempotentReplay &&
    ledger.checkpointCount === 1 &&
    integrated.checkpoint.acceptanceCount === 1 &&
    retry1.checkpoint.nativeSha256 === integrated.checkpoint.nativeSha256 &&
    retry2.checkpoint.nativeSha256 === integrated.checkpoint.nativeSha256;
  cases.push({
    id: 'dual-approval-idempotent',
    label: 'Single Studio approval + 2 idempotent retries publish 1 checkpoint',
    passed: pairOk,
    detail: integrated.ok ? `ckpt=${integrated.checkpoint.checkpointId} · acceptances=1 · retries=2 identical SHA` : 'pair approval failed',
  });
  if (!integrated.ok) throw new Error(`Pair integration failed: ${integrated.message}`);

  // Case 4: Native Save + Fresh Open + 1:1 SVG Drawing + STEP AP214 Assembly Exchange readback
  const savedBytes = encodeStudioFile(integrated.checkpoint.doc);
  const reopenedRead = await readStudioFile(savedBytes);
  if ('error' in reopenedRead) throw new Error(`Fresh Open failed: ${reopenedRead.error}`);
  const reopenedDoc = reopenedRead.doc;
  const exchange = exportAndVerifyAssemblyExchange(reopenedDoc);
  const exchangeOk =
    digestOf(Array.from(encodeStudioFile(reopenedDoc))) === integrated.checkpoint.nativeSha256 &&
    exchange.frontViewEdgeCount === 8 &&
    exchange.stepOccurrenceCount === 2 &&
    Math.abs(exchange.stepTotalVolumeMm3 - 2736) < 1e-3 &&
    Math.abs((exchange.stepPartVolumesMm3['Mounting riser'] ?? 0) - 2352) < 1e-3 &&
    Math.abs((exchange.stepPartVolumesMm3['Gauge block'] ?? 0) - 384) < 1e-3;
  cases.push({
    id: 'reopen-svg-step-exchange',
    label: 'Fresh Open + 1:1 SVG (8 front edges) + STEP AP214 readback (2,352 + 384 = 2,736 mm³)',
    passed: exchangeOk,
    detail: `SVG frontEdges=${exchange.frontViewEdgeCount} · STEP occ=${exchange.stepOccurrenceCount} · vol=${exchange.stepTotalVolumeMm3.toFixed(1)} mm³`,
  });

  // Case 5: Post-open driving edit (Riser 6 -> 8 mm = 3,136 mm³) honestly FAILS original 6 mm hard requirement
  const postEdit = await applyPostOpenRiserEdit(reopenedDoc, 8);
  const postSaved = await readStudioFile(encodeStudioFile(postEdit.doc));
  const postEditOk =
    !('error' in postSaved) &&
    Math.abs(postEdit.riserVolumeMm3 - 3136) < 1e-6 &&
    Math.abs(postEdit.gaugeVolumeMm3 - 384) < 1e-6 &&
    postEdit.riserReqStatus === 'fail';
  cases.push({
    id: 'post-open-driving-edit',
    label: 'Editable post-open Riser 6→8 mm (3,136 mm³) preserves gauge & fails original 6 mm req',
    passed: postEditOk,
    detail: `riser=${postEdit.riserVolumeMm3} mm³ · gauge=${postEdit.gaugeVolumeMm3} mm³ · heightReq=${postEdit.riserReqStatus}`,
  });

  // Case 6: PARTS_MEET interference conflict control BEFORE approval (each isolated worker passes alone, combined interpenetrates!)
  const conflictDoc = buildMultiAgentConflictFixtureDoc();
  const conflictPlan = compileTaskPlan(conflictDoc, {
    identity: { projectId: 'qual-793', documentId: 'conflict-control' },
    policyRevision,
    maxTasks: 2,
    throughSequence: 8,
    tasks: [
      { id: 'post', occurrence: 'p1', holder: 'w1', feature: 'n1', capability: 'extrusion-height', units: 'mm', frame: 'part-local-z' },
      { id: 'bridge', occurrence: 'p2', holder: 'w2', feature: 'n0', capability: 'rectangle-width', units: 'mm', frame: 'part-local-x' },
    ],
  });
  let conflictOk = false;
  let isolatedBothPassed = false;
  if (!('error' in conflictPlan)) {
    const cLeases = new Map<string, Lease>(conflictPlan.tasks.map(t => [t.occurrence, { part: t.occurrence, holder: t.holder, contract: interfacesRevision(conflictDoc), until: 5 }]));
    const cCtx: TaskContext = { activePlan: conflictPlan, identity: conflictPlan.identity, policyRevision, leases: cLeases, sequence: 1 };
    const cState: ChatState = { doc: conflictDoc, bodies: [] };
    const cPost = await buildTaskCandidate(
      conflictPlan,
      cState,
      taskSubmissionForDimension({ taskId: 'post', specRevision: conflictPlan.specRevision, inputDigest: conflictPlan.tasks.find(t => t.id === 'post')!.inputDigest }, 'height', 14),
      { ...cCtx, worker: 'w1' },
      evalPart,
    );
    const cBridge = await buildTaskCandidate(
      conflictPlan,
      cState,
      taskSubmissionForDimension({ taskId: 'bridge', specRevision: conflictPlan.specRevision, inputDigest: conflictPlan.tasks.find(t => t.id === 'bridge')!.inputDigest }, 'width', 20),
      { ...cCtx, worker: 'w2' },
      evalPart,
    );
    isolatedBothPassed = !('error' in cPost) && !('error' in cBridge);
    if (!('error' in cPost) && !('error' in cBridge)) {
      const origDigest = digestOf(conflictDoc);
      const cLedger = createPairIntegrationLedger();
      const combined = await integrateMultiAgentPair({
        operationId: 'conflict-op',
        baseDoc: conflictDoc,
        plan: conflictPlan,
        candidates: [cPost, cBridge],
        context: cCtx,
        ledger: cLedger,
      });
      conflictOk =
        !combined.ok &&
        combined.code === 'PARTS_MEET' &&
        cLedger.checkpointCount === 0 &&
        digestOf(conflictDoc) === origDigest &&
        (conflictDoc.history ?? []).length === 0;
    }
  }
  cases.push({
    id: 'parts-meet-conflict-control',
    label: 'Isolated p1/p2 pass alone; combined interpenetration blocked with PARTS_MEET before approval',
    passed: conflictOk,
    detail: conflictOk
      ? `isolatedBothPassed=${isolatedBothPassed} · combined=PARTS_MEET · 0 acceptances · 0 checkpoints`
      : `PARTS_MEET conflict not blocked (isolatedBothPassed=${isolatedBothPassed})`,
  });

  // Case 7: Governance negative controls (wrong worker ownership, stale baseline, rejection, Stop)
  const wrongWorker = await buildTaskCandidate(
    pairPlan,
    state,
    taskSubmissionForDimension({ taskId: 'riser', specRevision: pairPlan.specRevision, inputDigest: pairPlan.tasks.find(t => t.id === 'riser')!.inputDigest }, 'height', 6),
    { ...baseCtx, worker: 'gauge-worker' },
    evalPart,
  );
  const workerScopeBlocked = 'error' in wrongWorker && wrongWorker.error.code === 'TASK_WORKER_SCOPE';

  const mutatedDoc = taskHeightEdit(baseDoc, baseDoc.instances![0], 1, 5.5).doc;
  const staleImpact = taskCandidateImpact(riserCandidate, mutatedDoc, baseCtx);
  const staleDetected = staleImpact.assemblyEvidence === 'stale';

  const stopAbort = new AbortController();
  stopAbort.abort();
  const stopLedger = createPairIntegrationLedger();
  const stopRes = await integrateMultiAgentPair({
    operationId: 'stopped-op',
    baseDoc,
    plan: pairPlan,
    candidates: [riserCandidate, gaugeCandidate],
    context: baseCtx,
    ledger: stopLedger,
    signal: stopAbort.signal,
  });
  const stopBlocked = !stopRes.ok && stopRes.code === 'TASK_STOPPED' && stopLedger.checkpointCount === 0;

  // Reject a fresh candidate and verify it becomes blocked and cannot publish.
  const freshRiser = await buildTaskCandidate(
    pairPlan,
    state,
    taskSubmissionForDimension({ taskId: 'riser', specRevision: pairPlan.specRevision, inputDigest: pairPlan.tasks.find(t => t.id === 'riser')!.inputDigest }, 'height', 6),
    { ...baseCtx, worker: 'riser-worker' },
    evalPart,
  );
  let rejectBlocked = false;
  if (!('error' in freshRiser)) {
    const rejDec = bindTaskDecision(freshRiser, false, userToken('2026-12-06T12:05:00.000Z'));
    if (!('error' in rejDec)) {
      const rejOut = await applyTaskDecision(rejDec, state, baseCtx, evalPart);
      if (!('error' in rejOut)) {
        const afterImpact = taskCandidateImpact(freshRiser, baseDoc, baseCtx);
        rejectBlocked = afterImpact.localEvidence === 'blocked' && afterImpact.assemblyEvidence === 'blocked';
      }
    }
  }

  const govOk = workerScopeBlocked && staleDetected && stopBlocked && rejectBlocked;
  cases.push({
    id: 'governance-controls',
    label: 'Worker ownership, stale spec/baseline, rejection & Stop controls enforced',
    passed: govOk,
    detail: `scope=${workerScopeBlocked} · stale=${staleDetected} · stop=${stopBlocked} · reject=${rejectBlocked}`,
  });

  const elapsedMs = Math.round(performance.now() - t0);
  const passedCount = cases.filter(c => c.passed).length;
  return {
    qualified: passedCount === cases.length,
    elapsedMs,
    providerCalls: 0,
    providerCostUsd: 0,
    profiles: MULTI_AGENT_DELIVERY_PROFILES,
    dependencies,
    exchange,
    cases,
    summary: `${passedCount}/${cases.length} checks · ${MULTI_AGENT_DELIVERY_PROFILES.length} profiles · 0 provider calls ($0) · ${elapsedMs} ms`,
  };
}
