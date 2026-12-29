/**
 * Deterministic JSON Command Script Runner & Timeline-to-Script Exporter (`barocss/cad#3604`).
 *
 * - `runCommandScript(script, options)`: Executes `{ schemaVersion: 1, commands: [{ id, params, label? }] }`
 *   sequentially through `CadCommandRegistry` with per-step receipts and full atomic rollback on failure.
 * - `exportDocumentToCommandScript(doc, options)`: Reverse-exports a parametric `StudioDoc` timeline
 *   into a reproducible JSON command script that round-trips cleanly back through `runCommandScript`.
 */
import { dimNumber } from '../doc/dim';
import { featureId } from '../doc/ids';
import type { Dim, DocPlane, StudioDoc } from '../doc/types';
import { emptyDoc } from '../engine/doc';
import { evaluateDoc } from '../engine/evaluate';
import { revisionOf } from '../util/revision';
import {
  cadCommandRegistry,
  type CadCommandArtifact,
  type CadCommandRefusal,
  type CadCommandRegistry,
} from './commandRegistry';
import {
  buildEffectContractRefusal,
  captureGeometryEffectSnapshot,
  validateGeometryEffectContract,
  verifyGeometryEffectContract,
  type GeometryEffectContract,
  type GeometryEffectMetrics,
  type GeometryEffectSnapshot,
  type GeometryEffectViolation,
  type RequirementSnapshotEvaluator,
} from './geometryEffectContract';

export const COMMAND_SCRIPT_SCHEMA = 'barocss-cad-command-script' as const;
export const COMMAND_SCRIPT_VERSION = 1 as const;

export interface CommandScriptStep {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly label?: string;
}

export interface CommandScriptDocument {
  readonly schema: typeof COMMAND_SCRIPT_SCHEMA;
  readonly schemaVersion: typeof COMMAND_SCRIPT_VERSION;
  readonly name?: string;
  readonly commands: readonly CommandScriptStep[];
  /** Optional declarative geometry effect contract enforced atomically across the whole script (#4856). */
  readonly effectContract?: GeometryEffectContract;
}

export interface CommandScriptStepReceipt {
  readonly stepIndex: number;
  readonly id: string;
  readonly label?: string;
  readonly ok: boolean;
  readonly historyDelta: number;
  readonly addedFeatureIds: readonly string[];
  readonly bodyCount: number;
  readonly volumeMm3: number | null;
  readonly artifact?: CadCommandArtifact;
  readonly receipt?: Readonly<Record<string, unknown>>;
  readonly warnings: readonly string[];
  readonly refusal?: CadCommandRefusal;
}

export interface RunCommandScriptOptions {
  /** Initial document state (defaults to `emptyDoc()`). */
  readonly initialDoc?: StudioDoc;
  /** Registry to dispatch commands through (defaults to `cadCommandRegistry`). */
  readonly registry?: CadCommandRegistry;
  /** When true, runs all steps and computes receipts/artifacts without committing mutations to caller state. */
  readonly dryRun?: boolean;
  /** Optional artifact hook invoked whenever a step emits a STEP/STL artifact (skipped on rollback). */
  readonly onArtifact?: (artifact: CadCommandArtifact, stepIndex: number) => void;
  /** Optional declarative geometry effect contract (overrides `script.effectContract` when supplied). */
  readonly effectContract?: GeometryEffectContract;
  /** Optional custom requirement evaluator used when `effectContract.noRequirementRegression` is enabled. */
  readonly requirementEvaluator?: RequirementSnapshotEvaluator;
}

export interface RunCommandScriptResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly rolledBack: boolean;
  readonly totalSteps: number;
  readonly completedSteps: number;
  readonly failedStepIndex: number | null;
  readonly failedCommandId: string | null;
  readonly revisionBefore: string;
  readonly revisionAfter: string;
  readonly bodyCount: number;
  readonly volumeMm3: number | null;
  readonly doc: StudioDoc;
  readonly steps: readonly CommandScriptStepReceipt[];
  readonly artifacts: readonly CadCommandArtifact[];
  readonly refusal: CadCommandRefusal | null;
  /** Present only when a `GeometryEffectContract` was evaluated. */
  readonly contractVerified?: boolean;
  /** Structured violations emitted when a `GeometryEffectContract` triggered rollback. */
  readonly contractViolations?: readonly GeometryEffectViolation[];
  /** Pre/post geometric metrics captured when a `GeometryEffectContract` was evaluated. */
  readonly effectMetrics?: GeometryEffectMetrics;
}

export interface ExportCommandScriptOptions {
  readonly name?: string;
  /** Optional trailing `export.step` command step appended to the generated script. */
  readonly includeExportStep?: { readonly name?: string; readonly out?: string; readonly schema?: 'ap214' | 'ap242' };
}

export interface ExportCommandScriptResult {
  readonly script: CommandScriptDocument;
  readonly unsupportedNodes: readonly { readonly index: number; readonly id: string; readonly kind: string }[];
  readonly warnings: readonly string[];
}

const EMPTY_WARNINGS: readonly string[] = Object.freeze([]);

function totalSolidVolume(doc: StudioDoc): { bodyCount: number; volumeMm3: number | null } {
  const ev = evaluateDoc(doc, 0, 8, false);
  if (!ev.ok) return { bodyCount: 0, volumeMm3: null };
  let sum = 0;
  let found = false;
  for (const b of ev.bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
      found = true;
    }
  }
  return { bodyCount: ev.bodies.length, volumeMm3: found ? Math.round(sum * 1e6) / 1e6 : null };
}

/**
 * Execute a declarative JSON command script (`schemaVersion: 1`) end-to-end through `CadCommandRegistry`
 * with per-step receipts and full atomic rollback on any validation or execution failure.
 */
export function runCommandScript(
  rawScript: unknown,
  options: RunCommandScriptOptions = {},
): RunCommandScriptResult {
  const initialDoc = options.initialDoc ?? emptyDoc();
  const registry = options.registry ?? cadCommandRegistry;
  const dryRun = options.dryRun === true;
  const revisionBefore = revisionOf(initialDoc);

  if (!rawScript || typeof rawScript !== 'object' || Array.isArray(rawScript)) {
    const baseStats = totalSolidVolume(initialDoc);
    return {
      ok: false,
      dryRun,
      rolledBack: true,
      totalSteps: 0,
      completedSteps: 0,
      failedStepIndex: null,
      failedCommandId: null,
      revisionBefore,
      revisionAfter: revisionBefore,
      bodyCount: baseStats.bodyCount,
      volumeMm3: baseStats.volumeMm3,
      doc: initialDoc,
      steps: [],
      artifacts: [],
      refusal: { code: 'INVALID_SCRIPT', message: 'Command script must be a JSON object.' },
    };
  }

  const scriptObj = rawScript as Partial<CommandScriptDocument>;
  if (scriptObj.schemaVersion !== 1) {
    const baseStats = totalSolidVolume(initialDoc);
    return {
      ok: false,
      dryRun,
      rolledBack: true,
      totalSteps: 0,
      completedSteps: 0,
      failedStepIndex: null,
      failedCommandId: null,
      revisionBefore,
      revisionAfter: revisionBefore,
      bodyCount: baseStats.bodyCount,
      volumeMm3: baseStats.volumeMm3,
      doc: initialDoc,
      steps: [],
      artifacts: [],
      refusal: {
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        message: `Command script schemaVersion must be 1 (got ${String(scriptObj.schemaVersion)}).`,
      },
    };
  }

  if (!Array.isArray(scriptObj.commands) || scriptObj.commands.length === 0) {
    const baseStats = totalSolidVolume(initialDoc);
    return {
      ok: false,
      dryRun,
      rolledBack: true,
      totalSteps: 0,
      completedSteps: 0,
      failedStepIndex: null,
      failedCommandId: null,
      revisionBefore,
      revisionAfter: revisionBefore,
      bodyCount: baseStats.bodyCount,
      volumeMm3: baseStats.volumeMm3,
      doc: initialDoc,
      steps: [],
      artifacts: [],
      refusal: {
        code: 'EMPTY_SCRIPT',
        message: 'Command script requires a non-empty "commands" array.',
      },
    };
  }

  const rawContract = options.effectContract !== undefined ? options.effectContract : scriptObj.effectContract;
  let validatedContract: GeometryEffectContract | undefined;
  let beforeEffectSnapshot: GeometryEffectSnapshot | undefined;
  if (rawContract !== undefined) {
    const check = validateGeometryEffectContract(rawContract);
    if (!check.ok) {
      const baseStats = totalSolidVolume(initialDoc);
      return {
        ok: false,
        dryRun,
        rolledBack: true,
        totalSteps: scriptObj.commands.length,
        completedSteps: 0,
        failedStepIndex: null,
        failedCommandId: null,
        revisionBefore,
        revisionAfter: revisionBefore,
        bodyCount: baseStats.bodyCount,
        volumeMm3: baseStats.volumeMm3,
        doc: initialDoc,
        steps: [],
        artifacts: [],
        refusal: check.refusal,
        contractVerified: false,
        contractViolations: [],
      };
    }
    validatedContract = check.contract;
    beforeEffectSnapshot = captureGeometryEffectSnapshot(initialDoc, validatedContract, {
      ...(options.requirementEvaluator ? { requirementEvaluator: options.requirementEvaluator } : {}),
    });
  }

  let currentDoc = initialDoc;
  const stepReceipts: CommandScriptStepReceipt[] = [];
  const artifacts: CadCommandArtifact[] = [];

  for (let i = 0; i < scriptObj.commands.length; i++) {
    const step = scriptObj.commands[i] as Partial<CommandScriptStep> | null | undefined;
    if (!step || typeof step !== 'object' || typeof step.id !== 'string' || !step.id.trim()) {
      const refusal: CadCommandRefusal = {
        code: 'INVALID_STEP',
        message: `Script step[${i}] must be an object with a non-empty string "id".`,
        details: { stepIndex: i },
      };
      stepReceipts.push({
        stepIndex: i,
        id: String(step?.id ?? ''),
        ok: false,
        historyDelta: 0,
        addedFeatureIds: [],
        bodyCount: 0,
        volumeMm3: null,
        warnings: EMPTY_WARNINGS,
        refusal,
      });
      const baseStats = totalSolidVolume(initialDoc);
      return {
        ok: false,
        dryRun,
        rolledBack: true,
        totalSteps: scriptObj.commands.length,
        completedSteps: i,
        failedStepIndex: i,
        failedCommandId: null,
        revisionBefore,
        revisionAfter: revisionBefore,
        bodyCount: baseStats.bodyCount,
        volumeMm3: baseStats.volumeMm3,
        doc: initialDoc,
        steps: stepReceipts,
        artifacts: [],
        refusal,
      };
    }

    const commandId = step.id.trim();
    const label = typeof step.label === 'string' ? step.label : undefined;
    const res = registry.execute({ doc: currentDoc }, commandId, step.params ?? {});

    if (!res.ok) {
      stepReceipts.push({
        stepIndex: i,
        id: commandId,
        ...(label ? { label } : {}),
        ok: false,
        historyDelta: 0,
        addedFeatureIds: [],
        bodyCount: 0,
        volumeMm3: null,
        warnings: res.warnings,
        refusal: res.refusal,
      });
      const baseStats = totalSolidVolume(initialDoc);
      return {
        ok: false,
        dryRun,
        rolledBack: true,
        totalSteps: scriptObj.commands.length,
        completedSteps: i,
        failedStepIndex: i,
        failedCommandId: commandId,
        revisionBefore,
        revisionAfter: revisionBefore,
        bodyCount: baseStats.bodyCount,
        volumeMm3: baseStats.volumeMm3,
        doc: initialDoc,
        steps: stepReceipts,
        artifacts: [],
        refusal: {
          code: res.refusal.code,
          message: `Script rolled back at step[${i}] ("${commandId}"): ${res.refusal.message}`,
          details: { stepIndex: i, commandId, cause: res.refusal },
        },
      };
    }

    currentDoc = res.doc;
    if (res.artifact) {
      artifacts.push(res.artifact);
    }
    stepReceipts.push({
      stepIndex: i,
      id: commandId,
      ...(label ? { label } : {}),
      ok: true,
      historyDelta: res.historyDelta,
      addedFeatureIds: res.addedFeatureIds,
      bodyCount: res.bodyCount,
      volumeMm3: res.volumeMm3,
      ...(res.artifact ? { artifact: res.artifact } : {}),
      ...(res.receipt ? { receipt: res.receipt } : {}),
      warnings: res.warnings,
    });
  }

  let contractResultExtras:
    | {
        readonly contractVerified: true;
        readonly effectMetrics: GeometryEffectMetrics;
      }
    | undefined;
  if (validatedContract !== undefined && beforeEffectSnapshot !== undefined) {
    const afterEffectSnapshot = captureGeometryEffectSnapshot(currentDoc, validatedContract, {
      ...(options.requirementEvaluator ? { requirementEvaluator: options.requirementEvaluator } : {}),
    });
    const verification = verifyGeometryEffectContract(
      validatedContract,
      beforeEffectSnapshot,
      afterEffectSnapshot,
    );
    if (!verification.ok) {
      const baseStats = totalSolidVolume(initialDoc);
      return {
        ok: false,
        dryRun,
        rolledBack: true,
        totalSteps: scriptObj.commands.length,
        completedSteps: scriptObj.commands.length,
        failedStepIndex: null,
        failedCommandId: null,
        revisionBefore,
        revisionAfter: revisionBefore,
        bodyCount: baseStats.bodyCount,
        volumeMm3: baseStats.volumeMm3,
        doc: initialDoc,
        steps: stepReceipts,
        artifacts: [],
        refusal: buildEffectContractRefusal(verification),
        contractVerified: false,
        contractViolations: verification.violations,
        effectMetrics: verification.metrics,
      };
    }
    contractResultExtras = {
      contractVerified: true,
      effectMetrics: verification.metrics,
    };
  }

  if (!dryRun && options.onArtifact) {
    for (const step of stepReceipts) {
      if (step.artifact) {
        options.onArtifact(step.artifact, step.stepIndex);
      }
    }
  }

  const finalStats = totalSolidVolume(currentDoc);
  return {
    ok: true,
    dryRun,
    rolledBack: false,
    totalSteps: scriptObj.commands.length,
    completedSteps: scriptObj.commands.length,
    failedStepIndex: null,
    failedCommandId: null,
    revisionBefore,
    revisionAfter: revisionOf(dryRun ? initialDoc : currentDoc),
    bodyCount: finalStats.bodyCount,
    volumeMm3: finalStats.volumeMm3,
    doc: dryRun ? initialDoc : currentDoc,
    steps: stepReceipts,
    artifacts,
    refusal: null,
    ...(contractResultExtras ?? {}),
  };
}

function resolveDim(d: Dim, params: Readonly<Record<string, number>>): number {
  return dimNumber(d, params);
}

function serializePlane(plane: DocPlane | undefined): DocPlane | undefined {
  if (!plane) return undefined;
  return {
    origin: [plane.origin[0], plane.origin[1], plane.origin[2]],
    normal: [plane.normal[0], plane.normal[1], plane.normal[2]],
    xAxis: [plane.xAxis[0], plane.xAxis[1], plane.xAxis[2]],
  };
}

/**
 * Reverse-export an existing parametric `StudioDoc` timeline into a reproducible
 * JSON `CommandScriptDocument` (`schemaVersion: 1`) that round-trips cleanly through `runCommandScript`.
 */
export function exportDocumentToCommandScript(
  doc: StudioDoc,
  options: ExportCommandScriptOptions = {},
): ExportCommandScriptResult {
  const commands: CommandScriptStep[] = [];
  const unsupportedNodes: { index: number; id: string; kind: string }[] = [];
  const warnings: string[] = [];

  // Seed document + named parameters deterministically
  const paramEntries = Object.entries(doc.parameters ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  commands.push({
    id: 'doc.new',
    params: paramEntries.length > 0 ? { units: 'mm', parameters: Object.fromEntries(paramEntries) } : { units: 'mm' },
    label: 'Initialize document',
  });

  // Track original node index & feature ID -> replayed node index & feature ID so both
  // numeric refs and `<featureId>.<face>` / `<featureId>.<face>|<featureId>.<face>` topology refs
  // stay aligned even when preceding suppressed/unsupported nodes are skipped.
  const indexMap = new Map<number, number>();
  const featureIdMap = new Map<string, string>();
  const skippedFeatureIds = new Set<string>();
  let nextNodeIndex = 0;

  const recordMapping = (origIdx: number, origId: string): number => {
    const mapped = nextNodeIndex++;
    indexMap.set(origIdx, mapped);
    const mappedId = `n${mapped}`;
    featureIdMap.set(origId, mappedId);
    const positionalId = `n${origIdx}`;
    if (origId !== positionalId && !featureIdMap.has(positionalId)) {
      featureIdMap.set(positionalId, mappedId);
    }
    return mapped;
  };

  const recordSkipped = (origIdx: number, origId: string): void => {
    skippedFeatureIds.add(origId);
    const positionalId = `n${origIdx}`;
    if (origId !== positionalId) skippedFeatureIds.add(positionalId);
  };

  const remapFaceToken = (token: string, ownerId: string, refKind: string): string => {
    const dot = token.indexOf('.');
    if (dot <= 0) return token;
    const origPrefix = token.slice(0, dot);
    const mappedPrefix = featureIdMap.get(origPrefix);
    if (mappedPrefix !== undefined) {
      return `${mappedPrefix}${token.slice(dot)}`;
    }
    const reason = skippedFeatureIds.has(origPrefix) ? 'skipped' : 'unmapped';
    warnings.push(
      `Node ${ownerId} (${refKind}) references "${token}" targeting ${reason} feature "${origPrefix}".`,
    );
    return token;
  };

  const remapTopologyRef = (ref: string, ownerId: string, refKind: string): string =>
    ref
      .split('|')
      .map(part =>
        part
          .split('+')
          .map(tok => remapFaceToken(tok, ownerId, refKind))
          .join('+'),
      )
      .join('|');

  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    const id = featureId(doc.nodes, i);
    if (node.suppressed) {
      recordSkipped(i, id);
      warnings.push(`Skipped suppressed node ${id} (${node.kind}).`);
      continue;
    }

    const mapIdx = (orig: number): number => indexMap.get(orig) ?? orig;

    const serializeTerminationBoundary = (
      boundary:
        | { plane: 'xy' | 'xz' | 'yz' | DocPlane }
        | { planeRef: number }
        | { constructPoint: number | { node: number; point?: number } | [Dim, Dim, Dim] },
      fieldName: string,
    ): { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly reason: string } => {
      if ('plane' in boundary) {
        if (typeof boundary.plane === 'string') {
          return { ok: true, value: { plane: boundary.plane } };
        }
        const serialized = serializePlane(boundary.plane);
        if (!serialized) {
          return { ok: false, reason: `${fieldName}.plane is invalid` };
        }
        return { ok: true, value: { plane: serialized } };
      }
      if ('planeRef' in boundary) {
        if (!indexMap.has(boundary.planeRef)) {
          return { ok: false, reason: `${fieldName}.planeRef (${boundary.planeRef}) references a skipped/unmapped node` };
        }
        return { ok: true, value: { planeRef: mapIdx(boundary.planeRef) } };
      }
      const cp = boundary.constructPoint;
      if (Array.isArray(cp)) {
        const resolved = [
          resolveDim(cp[0], doc.parameters),
          resolveDim(cp[1], doc.parameters),
          resolveDim(cp[2], doc.parameters),
        ];
        if (!resolved.every(Number.isFinite)) {
          return { ok: false, reason: `${fieldName}.constructPoint resolved to non-finite coordinates` };
        }
        return { ok: true, value: { constructPoint: resolved } };
      }
      if (typeof cp === 'number') {
        if (!indexMap.has(cp)) {
          return { ok: false, reason: `${fieldName}.constructPoint (${cp}) references a skipped/unmapped node` };
        }
        return { ok: true, value: { constructPoint: mapIdx(cp) } };
      }
      if (!indexMap.has(cp.node)) {
        return { ok: false, reason: `${fieldName}.constructPoint.node (${cp.node}) references a skipped/unmapped node` };
      }
      return {
        ok: true,
        value: {
          constructPoint: {
            node: mapIdx(cp.node),
            ...(cp.point !== undefined ? { point: cp.point } : {}),
          },
        },
      };
    };

    switch (node.kind) {
      case 'sketch': {
        const plane = serializePlane(node.plane);
        if (node.profile === 'rectangle') {
          commands.push({
            id: 'sketch.rectangle',
            label: id,
            params: {
              min: [resolveDim(node.min[0], doc.parameters), resolveDim(node.min[1], doc.parameters)],
              max: [resolveDim(node.max[0], doc.parameters), resolveDim(node.max[1], doc.parameters)],
              ...(plane ? { plane } : {}),
            },
          });
          recordMapping(i, id);
        } else if (node.profile === 'circle') {
          commands.push({
            id: 'sketch.circle',
            label: id,
            params: {
              center: [resolveDim(node.center[0], doc.parameters), resolveDim(node.center[1], doc.parameters)],
              radius: resolveDim(node.radius, doc.parameters),
              ...(plane ? { plane } : {}),
            },
          });
          recordMapping(i, id);
        } else if (node.profile === 'polygon') {
          commands.push({
            id: 'sketch.polygon',
            label: id,
            params: {
              points: node.points.map(([x, y]) => [resolveDim(x, doc.parameters), resolveDim(y, doc.parameters)]),
              ...(plane ? { plane } : {}),
            },
          });
          recordMapping(i, id);
        } else {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: `sketch:${node.profile}` });
          warnings.push(`Node ${id} (sketch:${node.profile}) is not yet representable in command-script v1.`);
        }
        break;
      }

      case 'extrude': {
        const ext = node as Extract<StudioDoc['nodes'][number], { kind: 'extrude' }> & {
          symmetric?: boolean;
          flip?: boolean;
          draft?: Dim;
        };
        if (ext.thin !== undefined || ext.cutDepth !== undefined) {
          const tag = ext.thin !== undefined ? 'extrude:thin' : 'extrude:cutDepth';
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: tag });
          warnings.push(`Node ${id} (${tag}) is not yet representable in command-script v1.`);
          break;
        }
        if (ext.height === undefined && ext.to === undefined) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'extrude:incomplete' });
          warnings.push(`Node ${id} (extrude) has neither height nor termination boundary.`);
          break;
        }
        let fromObjectParam: Record<string, unknown> | undefined;
        if (ext.fromObject !== undefined) {
          const ser = serializeTerminationBoundary(ext.fromObject, 'fromObject');
          if (!ser.ok) {
            recordSkipped(i, id);
            unsupportedNodes.push({ index: i, id, kind: 'extrude:fromObject' });
            warnings.push(`Node ${id} (extrude) skipped: ${ser.reason}.`);
            break;
          }
          fromObjectParam = ser.value;
        }
        let toParam: 'next' | Record<string, unknown> | undefined;
        let toSkipped = false;
        if (ext.to !== undefined) {
          if (ext.to === 'next') {
            toParam = 'next';
          } else if ('target' in ext.to) {
            if (!indexMap.has(ext.to.target.node)) {
              recordSkipped(i, id);
              unsupportedNodes.push({ index: i, id, kind: 'extrude:to' });
              warnings.push(`Node ${id} (extrude) skipped: to.target (${ext.to.target.node}) references a skipped/unmapped node.`);
              toSkipped = true;
            } else {
              toParam = {
                targetNode: mapIdx(ext.to.target.node),
                ...(ext.to.faces?.length ? { faces: ext.to.faces.map(f => remapTopologyRef(f, id, 'extrude')) } : {}),
              };
            }
          } else {
            const ser = serializeTerminationBoundary(ext.to, 'to');
            if (!ser.ok) {
              recordSkipped(i, id);
              unsupportedNodes.push({ index: i, id, kind: 'extrude:to' });
              warnings.push(`Node ${id} (extrude) skipped: ${ser.reason}.`);
              toSkipped = true;
            } else {
              toParam = ser.value;
            }
          }
        }
        if (toSkipped) break;
        if (ext.target !== undefined && !indexMap.has(ext.target.node)) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'extrude:target' });
          warnings.push(`Node ${id} (extrude) skipped: target (${ext.target.node}) references a skipped/unmapped node.`);
          break;
        }
        const resolvedHeight = ext.height !== undefined ? resolveDim(ext.height, doc.parameters) : undefined;
        const resolvedFrom = ext.from !== undefined ? resolveDim(ext.from, doc.parameters) : undefined;
        const resolvedDraft = ext.draft !== undefined ? resolveDim(ext.draft, doc.parameters) : undefined;
        commands.push({
          id: 'extrude',
          label: id,
          params: {
            sketch: mapIdx(ext.sketch),
            ...(resolvedHeight !== undefined && Number.isFinite(resolvedHeight) ? { height: resolvedHeight } : {}),
            ...(resolvedFrom !== undefined && Number.isFinite(resolvedFrom) ? { from: resolvedFrom } : {}),
            ...(fromObjectParam !== undefined ? { fromObject: fromObjectParam } : {}),
            ...(toParam !== undefined ? { to: toParam } : {}),
            ...(ext.direction !== undefined ? { direction: ext.direction } : {}),
            ...(ext.op !== undefined ? { op: ext.op } : {}),
            ...(ext.target !== undefined ? { targetNode: mapIdx(ext.target.node) } : {}),
            ...(ext.symmetric ? { symmetric: true } : {}),
            ...(ext.flip ? { flip: true } : {}),
            ...(resolvedDraft !== undefined && Number.isFinite(resolvedDraft) ? { draft: resolvedDraft } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'revolve': {
        if (node.dir !== undefined || node.axisRef !== undefined) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'revolve:custom-axis' });
          warnings.push(`Node ${id} (revolve with custom axis dir/axisRef) is not yet representable in command-script v1.`);
          break;
        }
        if (node.angle === undefined && node.to === undefined) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'revolve:incomplete' });
          warnings.push(`Node ${id} (revolve) has neither angle nor termination boundary.`);
          break;
        }
        let fromObjectParam: Record<string, unknown> | undefined;
        if (node.fromObject !== undefined) {
          const ser = serializeTerminationBoundary(node.fromObject, 'fromObject');
          if (!ser.ok) {
            recordSkipped(i, id);
            unsupportedNodes.push({ index: i, id, kind: 'revolve:fromObject' });
            warnings.push(`Node ${id} (revolve) skipped: ${ser.reason}.`);
            break;
          }
          fromObjectParam = ser.value;
        }
        let toParam: Record<string, unknown> | undefined;
        if (node.to !== undefined) {
          const ser = serializeTerminationBoundary(node.to, 'to');
          if (!ser.ok) {
            recordSkipped(i, id);
            unsupportedNodes.push({ index: i, id, kind: 'revolve:to' });
            warnings.push(`Node ${id} (revolve) skipped: ${ser.reason}.`);
            break;
          }
          toParam = ser.value;
        }
        commands.push({
          id: 'revolve',
          label: id,
          params: {
            sketch: mapIdx(node.sketch),
            axis: node.axis,
            ...(node.angle !== undefined ? { angle: node.angle } : {}),
            ...(node.angle2 !== undefined ? { angle2: node.angle2 } : {}),
            ...(node.direction !== undefined ? { direction: node.direction } : {}),
            ...(node.origin
              ? { origin: [resolveDim(node.origin[0], doc.parameters), resolveDim(node.origin[1], doc.parameters)] }
              : {}),
            ...(fromObjectParam !== undefined ? { fromObject: fromObjectParam } : {}),
            ...(toParam !== undefined ? { to: toParam } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'rail-revolve': {
        if (!indexMap.has(node.profile) || !indexMap.has(node.rail)) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'rail-revolve:unmapped-ref' });
          warnings.push(`Node ${i} (${id}): rail-revolve references an unmapped or skipped profile/rail sketch and was skipped.`);
          break;
        }
        let axisParam:
          | { origin: [number, number, number]; direction: [number, number, number] }
          | { origin: [number, number]; direction: 'x' | 'y' | [number, number] }
          | undefined;
        let axisInvalid = false;
        if (node.axis) {
          if (node.axis.origin.length === 3) {
            const ox = resolveDim(node.axis.origin[0], doc.parameters);
            const oy = resolveDim(node.axis.origin[1], doc.parameters);
            const oz = resolveDim(node.axis.origin[2], doc.parameters);
            const dir = node.axis.direction;
            const validOrigin = Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(oz);
            const validDir =
              Array.isArray(dir)
              && dir.length === 3
              && dir.every(v => typeof v === 'number' && Number.isFinite(v))
              && Math.hypot(dir[0], dir[1], dir[2]) > 1e-12;
            if (!validOrigin || !validDir) {
              axisInvalid = true;
            } else {
              axisParam = {
                origin: [ox, oy, oz],
                direction: [dir[0], dir[1], dir[2]],
              };
            }
          } else {
            const ou = resolveDim(node.axis.origin[0], doc.parameters);
            const ov = resolveDim(node.axis.origin[1], doc.parameters);
            const dir = node.axis.direction;
            const validOrigin = Number.isFinite(ou) && Number.isFinite(ov);
            const validDir =
              dir === 'x'
              || dir === 'y'
              || (
                Array.isArray(dir)
                && dir.length === 2
                && dir.every(v => typeof v === 'number' && Number.isFinite(v))
                && Math.hypot(dir[0], dir[1]) > 1e-12
              );
            if (!validOrigin || !validDir) {
              axisInvalid = true;
            } else {
              axisParam = {
                origin: [ou, ov],
                direction: Array.isArray(dir) ? [dir[0], dir[1]] : dir,
              };
            }
          }
        }
        if (axisInvalid) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'rail-revolve:invalid-axis' });
          warnings.push(`Node ${i} (${id}): rail-revolve axis resolved to non-finite or zero-length values and was skipped.`);
          break;
        }
        const resolvedRefRadius =
          node.referenceRadius !== undefined ? resolveDim(node.referenceRadius, doc.parameters) : undefined;
        if (resolvedRefRadius !== undefined && !Number.isFinite(resolvedRefRadius)) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'rail-revolve:invalid-reference-radius' });
          warnings.push(`Node ${i} (${id}): rail-revolve referenceRadius resolved to a non-finite value and was skipped.`);
          break;
        }
        commands.push({
          id: 'rail_revolve',
          label: id,
          params: {
            profile: mapIdx(node.profile),
            rail: mapIdx(node.rail),
            ...(axisParam ? { axis: axisParam } : {}),
            ...(node.scaleMode && node.scaleMode !== 'radial-proportional' ? { scaleMode: node.scaleMode } : {}),
            ...(resolvedRefRadius !== undefined ? { referenceRadius: resolvedRefRadius } : {}),
            ...(node.capEnds === false ? { capEnds: false } : {}),
            ...(node.solid === false ? { solid: false } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'sweep-curve': {
        commands.push({
          id: 'sweep',
          label: id,
          params: {
            sketch: mapIdx(node.sketch),
            name: node.name,
            path: structuredClone(node.path),
            ...(node.mode ? { mode: node.mode } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'carve-views': {
        commands.push({
          id: 'carve',
          label: id,
          params: {
            viewSketches: node.views.map(mapIdx),
            ...(node.autoAlignCenters ? { autoAlignCenters: true } : {}),
            ...(node.extrusionMarginMM !== undefined
              ? { extrusionMarginMM: resolveDim(node.extrusionMarginMM, doc.parameters) }
              : {}),
            ...(node.softFilletRadius !== undefined
              ? { softFilletRadius: resolveDim(node.softFilletRadius, doc.parameters) }
              : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'fillet': {
        if (node.radius === undefined && !node.edgeRadii?.length) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'fillet:variable' });
          warnings.push(`Node ${id} (variable-radius fillet) is not yet mapped to command-script v1.`);
          break;
        }
        commands.push({
          id: 'fillet',
          label: id,
          params: {
            edges: node.edges.map(e => remapTopologyRef(e, id, 'fillet')),
            ...(node.edgeRadii?.length
              ? { edgeRadii: node.edgeRadii.map(r => resolveDim(r, doc.parameters)) }
              : { radius: resolveDim(node.radius!, doc.parameters) }),
            targetNode: mapIdx(node.parent.node),
            ...(node.continuity ? { continuity: node.continuity } : {}),
            ...(node.corner ? { corner: node.corner } : {}),
            ...(node.cornerSolution ? { cornerSolution: node.cornerSolution } : {}),
            ...(node.setback !== undefined ? { setback: resolveDim(node.setback, doc.parameters) } : {}),
            ...(node.overflow ? { overflow: node.overflow } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'chamfer': {
        commands.push({
          id: 'chamfer',
          label: id,
          params: {
            edges: node.edges.map(e => remapTopologyRef(e, id, 'chamfer')),
            distance: resolveDim(node.distance, doc.parameters),
            targetNode: mapIdx(node.parent.node),
            ...(node.distance2 !== undefined ? { distance2: resolveDim(node.distance2, doc.parameters) } : {}),
            ...(node.angle !== undefined ? { angle: node.angle } : {}),
            ...(node.overflow ? { overflow: node.overflow } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'hole': {
        if (
          node.thread !== undefined
          || node.face !== undefined
          || node.plane !== undefined
          || node.planeRef !== undefined
          || node.csk !== undefined
        ) {
          recordSkipped(i, id);
          unsupportedNodes.push({ index: i, id, kind: 'hole:advanced' });
          warnings.push(`Node ${id} (hole with thread/face/plane/csk) is not yet representable in command-script v1.`);
          break;
        }
        let fromObjectParam: Record<string, unknown> | undefined;
        if (node.fromObject !== undefined) {
          const ser = serializeTerminationBoundary(node.fromObject, 'fromObject');
          if (!ser.ok) {
            recordSkipped(i, id);
            unsupportedNodes.push({ index: i, id, kind: 'hole:fromObject' });
            warnings.push(`Node ${id} (hole) skipped: ${ser.reason}.`);
            break;
          }
          fromObjectParam = ser.value;
        }
        let toParam: 'through' | Record<string, unknown> | undefined;
        let holeToSkipped = false;
        if (node.to !== undefined) {
          if (node.to === 'through') {
            toParam = 'through';
          } else {
            const ser = serializeTerminationBoundary(node.to, 'to');
            if (!ser.ok) {
              recordSkipped(i, id);
              unsupportedNodes.push({ index: i, id, kind: 'hole:to' });
              warnings.push(`Node ${id} (hole) skipped: ${ser.reason}.`);
              holeToSkipped = true;
            } else {
              toParam = ser.value;
            }
          }
        }
        if (holeToSkipped) break;
        const counterboreParam = node.counterbore !== undefined
          ? {
              diameter: resolveDim(node.counterbore.diameter, doc.parameters),
              depth: resolveDim(node.counterbore.depth, doc.parameters),
            }
          : undefined;
        const farParam = node.far === undefined
          ? undefined
          : node.far === 'same'
            ? 'same'
            : node.far.type === 'counterbore'
              ? {
                  type: 'counterbore' as const,
                  diameter: resolveDim(node.far.diameter, doc.parameters),
                  depth: resolveDim(node.far.depth, doc.parameters),
                }
              : {
                  type: 'countersink' as const,
                  diameter: resolveDim(node.far.diameter, doc.parameters),
                  ...(node.far.angle !== undefined ? { angle: resolveDim(node.far.angle, doc.parameters) } : {}),
                };
        commands.push({
          id: 'hole',
          label: id,
          params: {
            center: [resolveDim(node.center[0], doc.parameters), resolveDim(node.center[1], doc.parameters)],
            radius: resolveDim(node.radius, doc.parameters),
            targetNode: mapIdx(node.parent.node),
            ...(node.depth !== undefined ? { depth: resolveDim(node.depth, doc.parameters) } : {}),
            ...(node.axis ? { axis: node.axis } : {}),
            ...(node.side ? { side: node.side } : {}),
            ...(counterboreParam !== undefined ? { counterbore: counterboreParam } : {}),
            ...(node.countersink !== undefined ? { countersink: node.countersink } : {}),
            ...(node.countersinkAngle !== undefined ? { countersinkAngle: node.countersinkAngle } : {}),
            ...(node.pattern !== undefined ? { pattern: structuredClone(node.pattern) } : {}),
            ...(fromObjectParam !== undefined ? { fromObject: fromObjectParam } : {}),
            ...(toParam !== undefined ? { to: toParam } : {}),
            ...(farParam !== undefined ? { far: farParam } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'union': {
        commands.push({
          id: 'boolean',
          label: id,
          params: {
            operation: 'union',
            targetNode: mapIdx(node.left.node),
            toolNode: mapIdx(node.right.node),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'difference': {
        const resolvedOffset = node.offset !== undefined ? resolveDim(node.offset, doc.parameters) : undefined;
        const resolvedRoundRadius = node.roundRadius !== undefined ? resolveDim(node.roundRadius, doc.parameters) : undefined;
        commands.push({
          id: 'boolean',
          label: id,
          params: {
            operation: 'difference',
            targetNode: mapIdx(node.parent.node),
            toolNode: mapIdx(node.tool.node),
            ...(node.keepTool ? { keepTool: true } : {}),
            ...(resolvedOffset !== undefined && Number.isFinite(resolvedOffset) ? { offset: resolvedOffset } : {}),
            ...(node.offsetFaces ? { offsetFaces: node.offsetFaces } : {}),
            ...(node.facesToOffset?.length ? { facesToOffset: node.facesToOffset.map(f => remapTopologyRef(f, id, 'difference')) } : {}),
            ...(node.offsetEdges ? { offsetEdges: node.offsetEdges } : {}),
            ...(resolvedRoundRadius !== undefined && Number.isFinite(resolvedRoundRadius) ? { roundRadius: resolvedRoundRadius } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'intersect': {
        commands.push({
          id: 'boolean',
          label: id,
          params: {
            operation: 'intersect',
            targetNode: mapIdx(node.left.node),
            toolNode: mapIdx(node.right.node),
            ...(node.keepTool ? { keepTool: true } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      case 'delete-face': {
        commands.push({
          id: 'delete_face_heal',
          label: id,
          params: {
            faces: node.faces.map(f => remapTopologyRef(f, id, 'delete-face')),
            ...(node.expandCoaxial !== undefined ? { expandCoaxial: node.expandCoaxial } : {}),
          },
        });
        recordMapping(i, id);
        break;
      }

      default: {
        recordSkipped(i, id);
        unsupportedNodes.push({ index: i, id, kind: node.kind });
        warnings.push(`Node ${id} (${node.kind}) is not yet mapped to a command-script v1 command.`);
        break;
      }
    }
  }

  if (options.includeExportStep) {
    commands.push({
      id: 'export.step',
      label: 'Export STEP',
      params: {
        ...(options.includeExportStep.name ? { name: options.includeExportStep.name } : {}),
        ...(options.includeExportStep.schema ? { schema: options.includeExportStep.schema } : {}),
        ...(options.includeExportStep.out ? { out: options.includeExportStep.out } : {}),
      },
    });
  }

  return {
    script: {
      schema: COMMAND_SCRIPT_SCHEMA,
      schemaVersion: COMMAND_SCRIPT_VERSION,
      ...(options.name ? { name: options.name } : {}),
      commands,
    },
    unsupportedNodes,
    warnings,
  };
}
