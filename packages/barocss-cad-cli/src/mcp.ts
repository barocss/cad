import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  createCommandStack,
  currentDoc,
  stackDepth,
  type CommandStackState,
} from '@barocss/cad-model/history/commandStack';
import { withNode } from '@barocss/cad-model/doc/graph';
import { featureId, nodeIndexOf } from '@barocss/cad-model/doc/ids';
import type { Vec3 } from '@barocss/cad-model/doc/refTypes';
import type { BodyRef } from '@barocss/cad-model/doc/types';
import {
  applyInstant3dEdit,
  classifyDocEdgeDrag,
  directMoveEdge,
  directMoveFace,
  directResizeCylinder,
  resolveEntityProvenance,
  type DirectMoveEdgeInput,
  type Instant3dParameter,
} from '@barocss/cad-model/engine/directManipulation';
import { evaluateDoc, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { applyDesignForm, listDesignForms } from '@barocss/cad-model/engine/designForms';
import {
  insertLinkedDesign,
  refreshLinkedDesigns,
  relinkOccurrence,
  setOccurrenceConfiguration,
  type RefreshLinkedDesignSource,
} from '@barocss/cad-model/assembly/linkedDesign';
import {
  clearBodyCollisionOverride,
  clearBodyPhysicalOverride,
  clearInstanceCollisionOverride,
  clearInstancePhysicalOverride,
  computeAssemblyPhysicalReport,
  listPhysicalOverrides,
  setBodyCollisionOverride,
  setBodyPhysicalOverride,
  setInstanceCollisionOverride,
  setInstancePhysicalOverride,
} from '@barocss/cad-model/assembly/physicalProperties';
import type { CollisionOverride, PhysicalOverride } from '@barocss/cad-model/doc/physicalOverride';
import { applyInlineParamDefinition, parseInlineParamDefinition } from '@barocss/cad-model/engine/inlineParameter';
import { resolveShopTree } from '@barocss/cad-model/engine/shopRows';
import {
  auditContinuumExportHonesty,
  checkContinuumInterference,
  CONTINUUM_REFUSAL_CODES,
  CONTINUUM_REPORT_SCHEMA,
  evaluateContinuumFk,
  exportContinuumMjcf,
  solveContinuumIk,
  type ContinuumIkTarget,
  type ContinuumMechanismSpec,
  type ContinuumObstacle,
  type ContinuumPoseInput,
} from '@barocss/cad-model/robot';
import { dispatchTool, type ChatState } from '@barocss/cad-agent/tools';
import {
  acceptProposal,
  agentMayNotAccept,
  changeOf,
  checkSpec,
  documentRevision,
  executeModelScript,
  factsOf,
  isEmptyDiff,
  newTransactions,
  previewProposal,
  proposalIsStale,
  proposalRevisionOf,
  rebaseProposal,
  rejectProposal,
  requirementEvidenceRevision,
  treeDiff,
  verifyReferences,
  type Transactions,
} from '@barocss/cad-model/chat';
import {
  COOPERATIVE_SEQUENCE_REFUSAL_CODES,
  applyTo,
  composeInto,
  declareCooperativeSequence,
  frameTarget,
  invert,
  jointValuesIn,
  jointValuesOut,
  readMjcf,
  readRobot,
  readUrdf,
  solveIk,
  verifyCooperativeSequence,
  type CooperativeTaskSequence,
  type CooperativeWorkcellSpec,
  type IkTarget,
  type RigidMotion,
} from '@barocss/cad-model/robot';
import { mjcfOf, robotViewOf, treeOf, urdfOf } from '@barocss/cad-model/robot/verbs';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { rotationMatrix } from '@barocss/cad-model/engine/placement';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import {
  exportTimelineScript,
  replayTimelineScript,
  type TimelineScriptDocument,
  type TimelineScriptFormat,
} from '@barocss/cad-agent/timeline';
import { renderViews, type PictureCamera, type PictureViewId } from '@barocss/cad-agent/views';
import {
  executeDeleteFaceHealAction,
  executeInverseEditAction,
  executePromoteAction,
  type PromoteActionInput,
} from '@barocss/cad-model/app/vefbAgentActions';
import {
  pickViewRay,
  type ViewPickCustomCamera,
  type ViewPickPreset,
} from '@barocss/cad-model/app/viewPick';
import {
  cadCommandRegistry,
  type CadCommandCategory,
} from '@barocss/cad-model/commands/commandRegistry';
import {
  COMMAND_SCRIPT_SCHEMA,
  exportDocumentToCommandScript,
  runCommandScript,
  type ExportCommandScriptOptions,
} from '@barocss/cad-model/commands/commandScript';
import { digestOf } from '@barocss/cad-model/util/digest';
import {
  deletePluginNamespaceEntry,
  getPluginNamespaceEntry,
  isValidCacheSaveMode,
  listPluginNamespaceEntries,
  openDesignContainerWithTrustedCache,
  saveDesignContainerZipWithTrustedCache,
  saveStudioFileWithTrustedCache,
  setPluginNamespaceEntry,
  type CacheSaveMode,
} from '@barocss/cad-model/doc';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { FileSystemTrustedCacheStore, defaultTrustedCacheStoreDir } from './cacheStore.ts';
import {
  analyzeDfmForDoc,
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  analyzeToleranceStackUp,
  type AnalyzeDfmInput,
  type AnalyzeFeaInput,
  type AnalyzeThermalInput,
  type AnalyzeToleranceInput,
} from './cae.ts';
import { buildEvidenceReport, classifyMcpEvidenceEnvelope, type EvidenceCheckInput } from '@barocss/cad';
import { checkDocument } from './check.ts';
import { evaluateDocDesignRules, type DocDesignRulesOptions } from './designRules.ts';
import { executeBomSourcingAction, type BomSourcingAction, type BomSourcingRequest } from './bomSourcing.ts';
import { SourcingApprovalError } from '@barocss/cad-model/api';
import {
  loadBodyFromFile,
  resolveBodyFromDoc,
  runBodyComparison,
} from './compareBodies.ts';
import { checkMeshFile, quadGateMeshFile, repairMeshFileToPath } from './meshCheckRepair.ts';
import type { MeshRepairSteps } from '@barocss/cad';
import {
  compareImageCrops,
  comparePictureAgainstModel,
  type BinaryMaskInput,
  type CropCoordinateMode,
  type CropRoiSpec,
  type PictureAlignMode,
  type SegmentationMode,
} from './comparePicture.ts';
import { inspectPart } from './inspectPart.ts';
import { measureJoints, type JointPairSpec } from './measureJoints.ts';
import {
  queryKernelLimits,
  type KernelLimitDomain,
  type KernelLimitStatus,
} from './kernelLimits.ts';
import {
  DRAWING_EXPORT_FORMATS,
  exportDocument,
  buildDocumentStlBytes,
  EXPORT_FORMATS,
  isValidDrawingView,
  isValidSheetSizeName,
  parseBreakViewOptions,
  parseVerifyTolerances,
  type DrawingExportFormat,
  type ExportFormat,
  type ExportVerifyMode,
} from './export.ts';
import {
  exportVariants,
  parseVariantExportFormats,
} from './exportVariants.ts';
import { normalizeMcpFeatures } from './mcpNormalize.ts';
import { buildCommandsSchemas, STRUCTURED_MCP_TOOLS } from './schemas.ts';
import { listMcpScriptSpecResources, readMcpScriptSpecResource } from './dslSpec.ts';
import { evaluateSinglePass } from './evalLoop.ts';
import { isRunScriptExposed, validateRunScriptRequest } from './runScriptContract.ts';
import { listDomainSkills, readDomainSkill, readMasterSkillIndex } from './skills.ts';
import { buildDocSnapshot } from './snapshot.ts';
import {
  defaultSelectionSidecarPath,
  normalizeSelectionPayload,
  readSidecarSelection,
  type StudioSelectionSnapshot,
} from './studioBridge.ts';
import {
  CliRefusalError,
  loadBcadDocument,
  saveBcadDocument,
  saveBcadDocumentSafe,
  toCliRefusal,
  writeAtomicBytes,
  type CliRefusal,
} from './refusal.ts';
import type { DefinedCadPlugin } from '@barocss/cad/spi';
import {
  WasmPluginApprovalStore,
  WasmPluginError,
  inspectWasmPluginArchive,
  runWasmPluginTransaction,
} from '@barocss/plugin-runtime';
import { createAllowedFileReader, loadWasmPluginArchiveFromPath } from './wasm-plugin-cli.ts';
import {
  discoverPluginMcpTools,
  executePluginMcpTool,
  loadCadPluginFromSpecifier,
  parsePluginSpecifiersFromEnv,
} from './mcp-plugins.ts';
import {
  compactMcpPayload,
  filterToolsForExposure,
  isHiddenEntryName,
  resolveScopedFilePath,
  validateToolArguments,
  type McpFileScopePolicy,
  type McpParamCheckMode,
  type McpToolExposureTier,
} from './mcpHardening.ts';
import {
  cancelRenderJob,
  exportRenderJobPng,
  getRenderJobStatus,
  startRenderJob,
} from './renderJobs.ts';
import { runAssemblyTool } from '@barocss/cad-model/chat/assembly';
import { runRobotTool } from '@barocss/cad-model/chat/robot';
import type { OutcomeLedgerRecord } from '@barocss/cad-model/analysis/outcomeLedger';
import {
  PCB_REFUSAL_CODES,
  handlePcbLifecycleTool,
  runPcbFitCheck,
} from './pcbLifecycle.ts';
import {
  OPERATOR_TICKET_REFUSAL_CODES,
  loadOperatorTicketStore,
  readOperatorCollectionFile,
  runCollectOperatorTicket,
  runGetOperatorTicket,
  runIssueOperatorTicket,
  runListOperatorTickets,
  runTransitionOperatorTicket,
  saveOperatorTicketStore,
  toOperatorTicketRefusal,
  writeOperatorCollectionTemplate,
  type OperatorAttachment,
  type OperatorExecutionOutcome,
  type OperatorExpectedInput,
  type OperatorMeasurementPoint,
  type OperatorOperatingParams,
  type OperatorSafetyLimits,
  type OperatorTicketActionKind,
  type OperatorTicketActor,
  type OperatorTicketStatus,
  type OperatorTicketTransitionKind,
} from './operatorTicketLifecycle.ts';
import {
  ROBOT_MCP_REFUSAL_CODES,
  handleRobotMcpTool,
  validateRobotInputSafety,
  type RobotExportBinaryFile,
  type RobotMcpToolName,
} from './robotMcpTools.ts';
import {
  handleOptimizationLifecycleTool,
  type OptimizationMetricProvider,
} from './optimizationLifecycle.ts';

export interface McpOptions {
  structured?: boolean;
  docPath?: string;
  workspaceDir?: string;
  bridgeUrl?: string;
  /** Optional path to a JSONL file appending 1 structured audit entry per MCP tool call (#29050). */
  stepLogPath?: string;
  /** Optional plugin paths or package specifiers to load & register (`--plugin`). */
  pluginSpecifiers?: readonly string[];
  /** Optional programmatic `@barocss/cad/spi` v2 definitions to register on startup. */
  plugins?: readonly DefinedCadPlugin[];
  /** Whether to also load specifiers from `BAROCSS_CAD_PLUGINS` env var (default `true`). */
  loadEnvPlugins?: boolean;
  /** Tool catalog exposure tier (`'core'` default exposes 10 essential tools + plugins; `'full'` exposes all built-ins, `#3606`). */
  toolExposure?: McpToolExposureTier;
  /** Emit compacted JSON summaries for snapshot/body/sketch outputs (`--compact`, `#3606`). */
  compact?: boolean;
  /** Parameter schema validation mode (`'off' | 'warn' | 'strict'`, default `'warn'`, `#3606`). */
  paramCheck?: McpParamCheckMode;
  /** Explicit allowlisted directories for file reads/writes/exports (`--allow-dir`, `#3606`). Defaults to `[workspaceDir]` when `workspaceDir` is passed. */
  allowedDirs?: readonly string[];
  /** Reject hidden path segments (`.env`, `.git`, etc., default `true`, `#3606`). */
  denyHidden?: boolean;
  /** Optional directory for persistent async render job records and PNG artifacts (`#3605`). */
  renderJobDir?: string;
  /** Server-configured autonomy level (`1`–`4`) governing proposal self-commit gates (`#4794`). Defaults to `CAD_AUTONOMY` env or `3`. */
  autonomyLevel?: 1 | 2 | 3 | 4;
  /** Optional custom `OptimizationMetricProvider` instances (FEA, thermal, aero, CFD, etc.) for optimization tools (`#4787`). */
  metricProviders?: readonly OptimizationMetricProvider[];
}

export interface McpStepLogEntry {
  readonly ts: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly revBefore: string;
  readonly revAfter: string;
  readonly ok: boolean;
  readonly refusalCode: string | null;
  readonly elapsedMs: number;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpSession {
  doc: StudioDoc;
  docPath: string | null;
  workspaceDir: string | null;
  bridgeUrl: string | null;
  chatState: ChatState;
  localPlugins: Map<string, DefinedCadPlugin>;
  wasmPluginStore: WasmPluginApprovalStore;
  wasmPluginPaths: Map<string, string>;
  history: CommandStackState<StudioDoc>;
  toolExposure: McpToolExposureTier;
  compact: boolean;
  paramCheck: McpParamCheckMode;
  fileScope: McpFileScopePolicy;
  renderJobDir: string | undefined;
  inBatch: boolean;
  tx: Transactions;
  autonomyLevel: 1 | 2 | 3 | 4;
  metricProviders: readonly OptimizationMetricProvider[];
  outcomeLedger: OutcomeLedgerRecord[];
}

const MAX_SESSION_CHECKPOINTS = 16;

function resolveServerAutonomyLevel(explicit?: 1 | 2 | 3 | 4): 1 | 2 | 3 | 4 {
  if (explicit === 1 || explicit === 2 || explicit === 3 || explicit === 4) return explicit;
  const envVal = typeof process !== 'undefined' ? Number(process.env?.CAD_AUTONOMY) : NaN;
  if (envVal === 1 || envVal === 2 || envVal === 3 || envVal === 4) return envVal;
  return 3;
}

function summarizeBodiesVolume(bodies: readonly BodyResult[]): { bodyCount: number; volumeMm3: number | null } {
  let sum = 0;
  let found = false;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
      found = true;
    }
  }
  return {
    bodyCount: bodies.length,
    volumeMm3: found ? Math.round(sum * 1e6) / 1e6 : null,
  };
}

const SUPPORTED_VERSIONS = new Set(['2025-03-26', '2024-11-05']);
const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set(STRUCTURED_MCP_TOOLS.map(t => t.name));

export interface DiskFileMeta {
  readonly path: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

function readCliPackageVersion(): string {
  const candidates: string[] = [];
  if (typeof import.meta.dirname === 'string' && import.meta.dirname.length > 0) {
    candidates.push(resolve(import.meta.dirname, '..', 'package.json'));
  }
  try {
    candidates.push(fileURLToPath(new URL('../package.json', import.meta.url)));
  } catch {
    // Ignore non-file import.meta.url schemes.
  }
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown };
      if (raw.name === '@barocss/cad-cli' && typeof raw.version === 'string' && raw.version.length > 0) {
        return raw.version;
      }
    } catch {
      // Try next candidate path.
    }
  }
  return '0.5.147';
}

const CLI_PACKAGE_VERSION = readCliPackageVersion();

function statDiskMeta(filePath: string | null | undefined): DiskFileMeta | undefined {
  if (!filePath) return undefined;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return undefined;
    return {
      path: filePath,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
    };
  } catch {
    return undefined;
  }
}

function makeChatState(doc: StudioDoc, bodies: readonly BodyResult[] = []): ChatState {
  return {
    doc,
    bodies: [...bodies],
    turns: [],
    turnBase: doc,
  };
}

interface CommitSessionOptions {
  /**
   * Target path behavior:
   * - `undefined`: preserve `session.docPath` and persist to it if bound
   * - `string`: bind to this path and persist to it (unless `persist === false`)
   * - `null`: unbind `session.docPath` (in-memory only; no disk write)
   */
  docPath?: string | null;
  /** Whether to write to disk when the resolved path is non-null (default: true). */
  persist?: boolean;
  /** Optional pre-evaluated bodies for `doc` to avoid duplicate evaluation. */
  bodies?: readonly BodyResult[];
}

interface CommittedSession {
  path: string | null;
  bodies: readonly BodyResult[];
  revision: string;
  digest: string;
  saved?: { path: string; bytes: number; sha256: string };
}

/**
 * Transactionally prepares, validates, and (when applicable) persists a document
 * before replacing the active session's document, bound path, and chat state.
 */
function commitSessionDoc(
  session: McpSession,
  doc: StudioDoc,
  options: CommitSessionOptions = {},
): CommittedSession {
  const bodies = options.bodies ?? (() => {
    const ev = evaluateDoc(doc, 0, 8, false);
    return ev.ok ? ev.bodies : [];
  })();
  const nextChatState = makeChatState(doc, bodies);
  const revision = revisionOf(doc);
  const digest = digestOf(doc);
  const targetPath = options.docPath !== undefined ? options.docPath : session.docPath;
  const shouldPersist = options.persist !== false && !session.inBatch;
  const saved = targetPath && shouldPersist ? saveBcadDocument(targetPath, doc) : undefined;
  const nextPath = saved ? saved.path : targetPath;

  session.doc = doc;
  session.docPath = nextPath;
  session.chatState = nextChatState;

  return {
    path: nextPath,
    bodies,
    revision,
    digest,
    ...(saved ? { saved } : {}),
  };
}

/** Commits `doc` when modified or projects the unchanged session state for tool replies. */
function finalizeSessionDoc(session: McpSession, doc: StudioDoc, changed: boolean): CommittedSession {
  if (changed) {
    return commitSessionDoc(session, doc);
  }
  const bodies = doc === session.doc
    ? session.chatState.bodies
    : (() => {
        const ev = evaluateDoc(doc, 0, 8, false);
        return ev.ok ? ev.bodies : [];
      })();
  return {
    path: session.docPath,
    bodies,
    revision: revisionOf(doc),
    digest: digestOf(doc),
  };
}

function evalForSession(): (d: StudioDoc) => Promise<EvalResult | null> {
  return async (d: StudioDoc) => evaluateDoc(d, 0, 8, false);
}

function makeSessionBaseState(session: McpSession): ChatState {
  const currentEv = evaluateDoc(session.doc, 0, 8, false);
  return makeChatState(session.doc, currentEv.ok ? currentEv.bodies : []);
}

type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

function toolOk(
  structured: Record<string, unknown>,
  options?: { textSummary?: Record<string, unknown>; images?: readonly { data: string; mimeType?: string }[] },
) {
  const textPayload = options?.textSummary ?? structured;
  const content: McpContentBlock[] = [{ type: 'text', text: JSON.stringify(textPayload) }];
  for (const img of options?.images ?? []) {
    if (img.data) {
      content.push({ type: 'image', data: img.data, mimeType: img.mimeType ?? 'image/png' });
    }
  }
  return {
    content,
    structuredContent: structured,
    isError: false,
  };
}

function toolRefusal(refusal: CliRefusal) {
  const structured = { ok: false, refusal };
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalVec3(value: unknown, name: string): Vec3 | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value)
    || value.length !== 3
    || value.some(v => typeof v !== 'number' || !Number.isFinite(v))
  ) {
    throw new CliRefusalError({ code: 'VALUE', message: `${name} must be a finite [x, y, z] array.` });
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

function readOptionalBodyRef(value: unknown): BodyRef | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.node !== 'number' || !Number.isInteger(value.node) || value.node < 0) {
    throw new CliRefusalError({ code: 'VALUE', message: 'body must be { node: <non-negative integer>, side?: string }.' });
  }
  const side = value.side === undefined ? 'solid' : value.side;
  if (typeof side !== 'string' || !side.trim()) {
    throw new CliRefusalError({ code: 'VALUE', message: 'body.side must be a non-empty string (e.g. "solid").' });
  }
  return { node: value.node, side: side.trim() as BodyRef['side'] };
}

function applyScopedPartDoc(rootDoc: StudioDoc, partId: string | undefined, nextPartDoc: StudioDoc): StudioDoc {
  if (!partId) return nextPartDoc;
  return {
    ...rootDoc,
    instances: (rootDoc.instances ?? []).map(inst => (inst.id === partId ? { ...inst, doc: nextPartDoc } : inst)),
  };
}

function firstBodyVolume(bodies: readonly BodyResult[]): number | null {
  const solid = bodies.find(b => typeof b.volume === 'number' && Number.isFinite(b.volume));
  return solid?.volume ?? null;
}

const DIRECT_REVISION_COMMANDS = new Set(['direct-ruled', 'direct-guided-fill', 'direct-thicken']);
const MODEL_REVISION_RE = /^[a-f0-9]{16}$/;

function resolvePartScope(
  doc: StudioDoc,
  partArg: unknown,
): { doc: StudioDoc; part?: string } | { refusal: CliRefusal } {
  if (partArg === undefined || partArg === 'base') {
    return { doc };
  }
  if (typeof partArg !== 'string') {
    return {
      refusal: {
        code: 'VALUE',
        message: '`part` must be a string instance id (or "base").',
      },
    };
  }
  const inst = doc.instances?.find(i => i.id === partArg);
  if (!inst) {
    const available = ['base', ...(doc.instances ?? []).map(i => i.id)].join(', ');
    return {
      refusal: {
        code: 'NO_PART',
        message: `No part "${partArg}"; parts: ${available}.`,
        details: { part: partArg },
      },
    };
  }
  return {
    doc: resolveShopTree(inst.doc, doc, inst.id),
    part: inst.id,
  };
}

function checkExpectedRevision(
  targetDoc: StudioDoc,
  expectedRevision: unknown,
  action: 'COMMAND' | 'EDIT',
  part?: string,
): CliRefusal | null {
  if (expectedRevision === undefined) return null;
  const currentRevision = revisionOf(targetDoc);
  if (typeof expectedRevision !== 'string' || !MODEL_REVISION_RE.test(expectedRevision)) {
    return {
      code: `${action}_INPUT`,
      message: 'Set expectedRevision to the 16-digit revision from the current document or part.',
      details: {
        expectedRevision,
        currentRevision,
        ...(part ? { part } : {}),
      },
    };
  }
  if (expectedRevision !== currentRevision) {
    return {
      code: `${action}_STALE`,
      message: action === 'COMMAND'
        ? 'The part changed since the requested revision. Review the current part again before adding features.'
        : 'The part changed since the requested revision. Review the current part again before editing.',
      details: {
        expectedRevision,
        currentRevision,
        ...(part ? { part } : {}),
      },
    };
  }
  return null;
}

function toOutcomeRefusal(
  parsed: Record<string, unknown>,
  fallbackCode: string,
  fallbackMessage: string,
  extraDetails?: Record<string, unknown>,
): CliRefusal {
  const msg = typeof parsed.error === 'string' ? parsed.error : fallbackMessage;
  const code = typeof parsed.code === 'string' && parsed.code ? parsed.code : fallbackCode;
  const base = toCliRefusal(new Error(msg), code);
  const details: Record<string, unknown> = { ...(base.details ?? {}), ...(extraDetails ?? {}) };
  if (Object.hasOwn(parsed, 'expectedRevision') && parsed.expectedRevision !== undefined) {
    details.expectedRevision = parsed.expectedRevision;
  }
  if (typeof parsed.revision === 'string') {
    details.currentRevision = parsed.revision;
  }
  if (typeof parsed.part === 'string') {
    details.part = parsed.part;
  }
  if (typeof parsed.detail === 'string' && parsed.detail) {
    details.detail = parsed.detail;
  }
  return Object.keys(details).length > 0 ? { ...base, details } : base;
}

const LOOPBACK_BRIDGE_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isAllowedLoopbackBridgeUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.search !== '' || parsed.hash !== '') return false;
    return LOOPBACK_BRIDGE_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isInsideRootDir(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

const MAX_MCP_PLUGIN_ENTRY_BYTES = 16 * 1024 * 1024; // 16 MiB per entry (#4073)
const MAX_MCP_PLUGIN_BASE64_CHARS = Math.ceil(MAX_MCP_PLUGIN_ENTRY_BYTES / 3) * 4;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function scopePath(session: McpSession, rawPath: string): string {
  return resolveScopedFilePath(rawPath, session.fileScope, session.workspaceDir);
}

/**
 * Resolve trusted geometry cache store directory for an MCP session (#4074):
 * - Explicit `cacheDir` is validated & scoped through `scopePath`.
 * - Omitted `cacheDir` stays strictly inside `--workspace` / `allowedDirs` whenever the session is
 *   scoped (never escaping to host `~/.barocss-cad/cache`), falling back to `defaultTrustedCacheStoreDir()`
 *   only for completely unscoped local sessions.
 */
function resolveSessionCacheDir(session: McpSession, rawCacheDir: unknown): string {
  if (rawCacheDir !== undefined) {
    if (typeof rawCacheDir !== 'string' || !rawCacheDir.trim()) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: '`cacheDir` must be a non-empty string when provided.',
      });
    }
    return scopePath(session, rawCacheDir.trim());
  }
  const allowedDirs = (session.fileScope?.allowedDirs ?? []).map(d => d.trim()).filter(Boolean);
  if (session.workspaceDir || allowedDirs.length > 0) {
    return scopePath(session, 'barocss-cad-cache');
  }
  return defaultTrustedCacheStoreDir();
}

function decodeStrictPluginBase64(raw: string): Uint8Array | { readonly error: string } {
  // Fast upfront guard before allocating a whitespace-stripped copy for adversarial huge payloads.
  if (raw.length > MAX_MCP_PLUGIN_BASE64_CHARS * 2) {
    return {
      error: `plugin_namespace_data base64 payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes.`,
    };
  }
  const cleaned = raw.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length > MAX_MCP_PLUGIN_BASE64_CHARS) {
    return {
      error: `plugin_namespace_data base64 payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes.`,
    };
  }
  if (!STRICT_BASE64_RE.test(cleaned)) {
    return {
      error: 'plugin_namespace_data `base64` must be valid standard RFC 4648 Base64.',
    };
  }
  const decoded = new Uint8Array(Buffer.from(cleaned, 'base64'));
  if (decoded.byteLength > MAX_MCP_PLUGIN_ENTRY_BYTES) {
    return {
      error: `plugin_namespace_data decoded payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes (got ${decoded.byteLength}).`,
    };
  }
  return decoded;
}

async function resolveTargetDoc(session: McpSession, pathArg: unknown): Promise<{ doc: StudioDoc; path?: string }> {
  if (typeof pathArg === 'string' && pathArg.length > 0) {
    const safePath = scopePath(session, pathArg);
    const loaded = await loadBcadDocument(safePath);
    if (!loaded.ok) throw new CliRefusalError(loaded.refusal);
    return { doc: loaded.doc, path: loaded.path };
  }
  return { doc: session.doc, ...(session.docPath ? { path: session.docPath } : {}) };
}

async function handleToolCall(session: McpSession, name: string, rawArgs: unknown) {
  const args = isRecord(rawArgs) ? rawArgs : {};
  const evaluate = evalForSession();

  try {
    switch (name) {
      case 'doc_create': {
        if (args.units !== undefined && args.units !== 'mm') {
          return toolRefusal({ code: 'VALUE', message: 'Studio native documents use "mm" model units.' });
        }
        if (args.path !== undefined && args.path !== null && typeof args.path !== 'string') {
          return toolRefusal({ code: 'VALUE', message: 'doc_create `path` must be a string.' });
        }
        const doc = emptyDoc();
        const pathArg = typeof args.path === 'string' && args.path.trim() ? scopePath(session, args.path) : null;
        if (pathArg && existsSync(pathArg) && args.overwrite !== true) {
          return toolRefusal({
            code: 'FILE_EXISTS',
            message: `Refusing to overwrite existing file without overwrite: true: ${pathArg}`,
            details: { path: pathArg },
          });
        }
        const committed = commitSessionDoc(session, doc, {
          docPath: pathArg,
          persist: Boolean(pathArg),
          bodies: [],
        });
        return toolOk({
          ok: true,
          path: committed.path,
          units: doc.units,
          revision: committed.revision,
          digest: committed.digest,
          featureCount: doc.nodes.length,
          ...(committed.saved ? { bytes: committed.saved.bytes, sha256: committed.saved.sha256 } : {}),
        });
      }

      case 'doc_open': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'doc_open requires a non-empty file path.' });
        }
        const safeOpenPath = scopePath(session, args.path);
        const loaded = await loadBcadDocument(safeOpenPath);
        if (!loaded.ok) return toolRefusal(loaded.refusal);
        const units = loaded.doc.units ?? 'mm';
        const featureCount = loaded.doc.nodes.length;
        const parameterCount = Object.keys(loaded.doc.parameters ?? {}).length;
        const instanceCount = loaded.doc.instances?.length ?? 0;
        const committed = commitSessionDoc(session, loaded.doc, {
          docPath: loaded.path,
          persist: false,
        });
        const disk = statDiskMeta(committed.path);
        return toolOk({
          ok: true,
          path: committed.path,
          units,
          revision: committed.revision,
          digest: committed.digest,
          featureCount,
          parameterCount,
          instanceCount,
          notes: loaded.notes,
          sdkVersion: CLI_PACKAGE_VERSION,
          ...(disk ? { disk } : {}),
        });
      }

      case 'doc_save': {
        if (args.path !== undefined && args.path !== null && typeof args.path !== 'string') {
          return toolRefusal({ code: 'VALUE', message: 'doc_save `path` must be a string.' });
        }
        const rawDest = typeof args.path === 'string' && args.path.trim() ? args.path : session.docPath;
        if (!rawDest) {
          return toolRefusal({ code: 'NO_PATH', message: 'No destination path specified and no session document path is bound.' });
        }
        const dest = scopePath(session, rawDest);
        const revision = revisionOf(session.doc);
        const digest = digestOf(session.doc);
        if (session.inBatch) {
          session.docPath = dest;
          return toolOk({
            ok: true,
            path: dest,
            deferredUntilBatchCommit: true,
            revision,
            digest,
          });
        }
        const saved = await saveBcadDocumentSafe(dest, session.doc);
        session.docPath = saved.path;
        return toolOk({
          ok: true,
          path: saved.path,
          bytes: saved.bytes,
          sha256: saved.sha256,
          revision,
          digest,
          safeSave: saved.safeSave,
        });
      }

      case 'feature_add': {
        const commandName = typeof args.command === 'string' ? args.command.trim() : '';
        let outcome;
        if (commandName) {
          const scope = resolvePartScope(session.doc, args.part);
          if ('refusal' in scope) return toolRefusal(scope.refusal);
          if (!DIRECT_REVISION_COMMANDS.has(commandName)) {
            const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
            if (revRefusal) return toolRefusal(revRefusal);
          }
          const baseState = makeSessionBaseState(session);
          const sel = isRecord(args.selection) ? args.selection : {};
          const faces = Array.isArray(args.faces) ? args.faces : Array.isArray(sel.faces) ? sel.faces : undefined;
          const edges = Array.isArray(args.edges) ? args.edges : Array.isArray(sel.edges) ? sel.edges : undefined;
          const bodies = Array.isArray(args.bodies) ? args.bodies : Array.isArray(sel.bodies) ? sel.bodies : undefined;
          const sketches = Array.isArray(args.sketches) ? args.sketches : Array.isArray(sel.sketches) ? sel.sketches : undefined;
          const rawValues = isRecord(args.values) ? { ...args.values } : {};
          if (rawValues.overflow === true) rawValues.overflow = 'auto';
          else if (rawValues.overflow === false) rawValues.overflow = 'none';
          outcome = await dispatchTool(
            baseState,
            'run_command',
            {
              command: args.command,
              values: rawValues,
              ...(faces ? { faces } : {}),
              ...(edges ? { edges } : {}),
              ...(bodies ? { bodies } : {}),
              ...(sketches ? { sketches } : {}),
              ...(Array.isArray(args.point) ? { point: args.point } : {}),
              ...(typeof args.part === 'string' ? { part: args.part } : {}),
              ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
            },
            evaluate,
          );
        } else {
          const features = Array.isArray(args.features)
            ? args.features
            : isRecord(args.feature)
              ? [args.feature]
              : null;
          if (!features || features.length === 0) {
            return toolRefusal({ code: 'VALUE', message: 'Provide either `command` (+ optional `values`) or `feature`/`features`.' });
          }
          const scope = resolvePartScope(session.doc, args.part);
          if ('refusal' in scope) return toolRefusal(scope.refusal);
          const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
          if (revRefusal) return toolRefusal(revRefusal);
          const baseState = makeSessionBaseState(session);
          const normalizedFeatures = normalizeMcpFeatures(
            features,
            scope.doc.nodes,
            scope.doc.parameters ?? {},
          );
          outcome = await dispatchTool(
            baseState,
            'add_features',
            {
              features: normalizedFeatures,
              ...(typeof args.part === 'string' ? { part: args.part } : {}),
            },
            evaluate,
          );
        }

        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          return toolRefusal(
            toOutcomeRefusal(
              parsed,
              'FEATURE_REFUSED',
              'Feature operation refused.',
              args.expectedRevision !== undefined && typeof parsed.revision === 'string'
                ? { expectedRevision: args.expectedRevision }
                : undefined,
            ),
          );
        }
        const finalized = finalizeSessionDoc(session, outcome.state.doc, outcome.changed);
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          featureCount: outcome.state.doc.nodes.length,
          bodyKeys: finalized.bodies.map(b => b.key),
          result: parsed,
          savedPath: finalized.path,
        });
      }

      case 'feature_modify': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'EDIT', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const ref = args.feature;
        const resolvedIndex = typeof ref === 'number'
          ? ref
          : typeof ref === 'string'
            ? nodeIndexOf(scope.doc.nodes, ref)
            : -1;
        if (!Number.isInteger(resolvedIndex) || resolvedIndex < 0 || resolvedIndex >= scope.doc.nodes.length) {
          return toolRefusal({
            code: 'NO_FEATURE',
            message: `Feature "${String(ref)}" not found in document (node count: ${scope.doc.nodes.length}).`,
          });
        }
        const baseState = makeSessionBaseState(session);
        const outcome = await dispatchTool(
          baseState,
          'edit_feature',
          {
            index: resolvedIndex,
            ...(isRecord(args.values) ? { values: args.values } : {}),
            ...(isRecord(args.node) ? { feature: args.node } : {}),
            ...(typeof args.retainBoxCommand === 'boolean' ? { retainBoxCommand: args.retainBoxCommand } : {}),
            ...(typeof args.part === 'string' ? { part: args.part } : {}),
            ...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
          },
          evaluate,
        );
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          return toolRefusal(toOutcomeRefusal(parsed, 'EDIT_REFUSED', 'Feature modification refused.'));
        }
        const finalized = finalizeSessionDoc(session, outcome.state.doc, outcome.changed);
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          result: parsed,
          savedPath: finalized.path,
        });
      }

      case 'parameter_set': {
        if (args.inline !== undefined) {
          const inlineList = typeof args.inline === 'string'
            ? [args.inline]
            : Array.isArray(args.inline) && args.inline.every(s => typeof s === 'string')
              ? (args.inline as string[])
              : null;
          if (!inlineList || inlineList.length === 0) {
            return toolRefusal({ code: 'VALUE', message: 'parameter_set `inline` must be a non-empty string or array of strings.' });
          }
          let nextDoc = session.doc;
          const applied: Record<string, unknown>[] = [];
          const owned = typeof args.ownedParameterName === 'string' ? args.ownedParameterName : null;
          for (let i = 0; i < inlineList.length; i++) {
            const rawExpr = inlineList[i];
            const parsed = parseInlineParamDefinition(rawExpr, {
              doc: nextDoc,
              unitKind: 'auto',
              ownedParameterName: i === 0 ? owned : null,
            });
            if (parsed.kind === 'error') {
              return toolRefusal({ code: parsed.code, message: parsed.error, details: { input: rawExpr, index: i } });
            }
            if (parsed.kind !== 'assign') {
              return toolRefusal({
                code: 'SYNTAX',
                message: `Inline parameter input must be "<name> = <expression>" (got ${JSON.stringify(rawExpr)}).`,
                details: { input: rawExpr, index: i },
              });
            }
            nextDoc = applyInlineParamDefinition(nextDoc, parsed);
            applied.push({
              name: parsed.name,
              action: parsed.action,
              ...(parsed.renameFrom ? { renamedFrom: parsed.renameFrom } : {}),
              value: nextDoc.parameters[parsed.name],
              expr: parsed.expr,
              inferredUnit: parsed.inferredUnit,
            });
          }
          const ev = evaluateDoc(nextDoc, 0, 8, false);
          if (!ev.ok) {
            return toolRefusal(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
          }
          const finalized = commitSessionDoc(session, nextDoc, { bodies: ev.bodies });
          return toolOk({
            ok: true,
            revision: finalized.revision,
            digest: finalized.digest,
            parameters: { ...(nextDoc.parameters ?? {}) },
            result: { applied, parameterExpressions: nextDoc.parameterExpressions ?? {} },
            savedPath: finalized.path,
          });
        }

        const baseState = makeSessionBaseState(session);

        const toolInput: Record<string, unknown> = {};
        if (typeof args.name === 'string' && typeof args.value === 'number') {
          const exists = Object.hasOwn(session.doc.parameters ?? {}, args.name);
          if (exists) toolInput.set = { [args.name]: args.value };
          else toolInput.add = { [args.name]: args.value };
        }
        if (args.add !== undefined) toolInput.add = args.add;
        if (args.set !== undefined) toolInput.set = args.set;
        if (args.rename !== undefined) toolInput.rename = args.rename;
        if (args.bind !== undefined) toolInput.bind = args.bind;
        if (args.remove !== undefined) toolInput.remove = args.remove;
        if (typeof args.part === 'string') toolInput.part = args.part;

        const outcome = await dispatchTool(baseState, 'set_parameters', toolInput, evaluate);
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          return toolRefusal(toOutcomeRefusal(parsed, 'PARAMETER_REFUSED', 'Parameter update refused.'));
        }
        const finalized = finalizeSessionDoc(session, outcome.state.doc, outcome.changed);
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          parameters: { ...(outcome.state.doc.parameters ?? {}) },
          result: parsed,
          savedPath: finalized.path,
        });
      }

      case 'check': {
        if (args.strict !== undefined && typeof args.strict !== 'boolean') {
          return toolRefusal({ code: 'VALUE', message: '`strict` must be a boolean.' });
        }
        let designRulesOpt: boolean | DocDesignRulesOptions | undefined;
        if (args.designRules !== undefined) {
          if (typeof args.designRules === 'boolean') {
            designRulesOpt = args.designRules;
          } else if (isRecord(args.designRules)) {
            designRulesOpt = args.designRules as unknown as DocDesignRulesOptions;
          } else {
            return toolRefusal({ code: 'VALUE', message: '`designRules` must be a boolean or an options object.' });
          }
        }
        const target = await resolveTargetDoc(session, args.path);
        const report = await checkDocument(target.doc, target.path, {
          strict: args.strict === true,
          surface: 'mcp',
          ...(designRulesOpt !== undefined ? { designRules: designRulesOpt } : {}),
        });
        const mcpEnvelope = classifyMcpEvidenceEnvelope(report.evidence);
        const payload = { ...report, mcpEnvelope };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
          isError: mcpEnvelope.isError,
        };
      }

      case 'check_design_rules': {
        if (args.strict !== undefined && typeof args.strict !== 'boolean') {
          return toolRefusal({ code: 'VALUE', message: '`strict` must be a boolean.' });
        }
        const strict = args.strict === true;
        const target = await resolveTargetDoc(session, args.path);
        const options: DocDesignRulesOptions = {
          ...(Array.isArray(args.tolerancePairs)
            ? { tolerancePairs: args.tolerancePairs as DocDesignRulesOptions['tolerancePairs'] }
            : {}),
          ...(typeof args.defaultToleranceStackMm === 'number'
            ? { defaultToleranceStackMm: args.defaultToleranceStackMm }
            : {}),
          ...(Array.isArray(args.fasteners)
            ? { fasteners: args.fasteners as DocDesignRulesOptions['fasteners'] }
            : {}),
          ...(Array.isArray(args.fastenerEvidence)
            ? { fastenerEvidence: args.fastenerEvidence as DocDesignRulesOptions['fastenerEvidence'] }
            : {}),
          ...(isRecord(args.processSequence)
            ? { processSequence: args.processSequence as unknown as DocDesignRulesOptions['processSequence'] }
            : {}),
          ...(typeof args.baseComponentId === 'string'
            ? { baseComponentId: args.baseComponentId }
            : {}),
          ...(typeof args.slidingToleranceMM === 'number'
            ? { slidingToleranceMM: args.slidingToleranceMM }
            : {}),
          ...(typeof args.minClearanceMM === 'number'
            ? { minClearanceMM: args.minClearanceMM }
            : {}),
          ...(Array.isArray(args.ignoreClearancePairs)
            ? { ignoreClearancePairs: args.ignoreClearancePairs as DocDesignRulesOptions['ignoreClearancePairs'] }
            : {}),
          ...(Array.isArray(args.allowedFreeDofParts)
            ? { allowedFreeDofParts: args.allowedFreeDofParts as readonly string[] }
            : {}),
          ...(isRecord(args.evidenceOverride)
            ? { evidenceOverride: args.evidenceOverride as unknown as DocDesignRulesOptions['evidenceOverride'] }
            : {}),
        };

        let report: ReturnType<typeof evaluateDocDesignRules>;
        try {
          report = evaluateDocDesignRules(target.doc, options);
        } catch (err) {
          return toolRefusal(toCliRefusal(err, 'DESIGN_RULES_INVALID'));
        }

        const evidenceChecks: EvidenceCheckInput[] = report.checks.map((c) =>
          c.status === 'PASS'
            ? {
                id: `design_rule:${c.ruleId}`,
                name: `Design Rule: ${c.ruleId}`,
                status: 'PASS',
                observation: {
                  metric: c.ruleId,
                  observed: 0,
                  expected: 0,
                  detail: c.summary,
                },
              }
            : c.status === 'FAIL'
              ? {
                  id: `design_rule:${c.ruleId}`,
                  name: `Design Rule: ${c.ruleId}`,
                  status: 'FAIL',
                  gap: 'failed',
                  observation: {
                    metric: c.ruleId,
                    observed: Math.max(1, c.details.length),
                    expected: 0,
                    detail: c.details.join(', ') || c.summary,
                  },
                  reason: c.remediation ?? c.summary,
                }
              : {
                  id: `design_rule:${c.ruleId}`,
                  name: `Design Rule: ${c.ruleId}`,
                  status: 'NOT_RUN',
                  gap: 'cannot_measure',
                  reason: c.remediation ?? c.summary,
                },
        );
        const evidence = buildEvidenceReport({
          checkerVersion: 'barocss-cad-design-rules-v1',
          surface: 'mcp',
          strict,
          inputs: {
            docCanonical: `${report.revision}:${report.digest}`,
          },
          checks: evidenceChecks,
        });
        const mcpEnvelope = classifyMcpEvidenceEnvelope(evidence);
        const payload = { ...report, evidence, mcpEnvelope };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
          isError: mcpEnvelope.isError,
        };
      }

      case 'bom_sourcing': {
        const action = typeof args.action === 'string' ? args.action.trim() as BomSourcingAction : ('' as BomSourcingAction);
        const scopedLedgerPath = typeof args.ledgerPath === 'string' && args.ledgerPath.trim()
          ? scopePath(session, args.ledgerPath)
          : undefined;
        const scopedOutCsvPath = typeof args.outCsvPath === 'string' && args.outCsvPath.trim()
          ? scopePath(session, args.outCsvPath)
          : undefined;
        try {
          const result = executeBomSourcingAction({
            action,
            surface: 'mcp',
            ...(scopedLedgerPath ? { ledgerPath: scopedLedgerPath } : {}),
            ...(isRecord(args.record) ? { record: args.record as unknown as BomSourcingRequest['record'] } : {}),
            ...(typeof args.partId === 'string' ? { partId: args.partId } : {}),
            ...(isRecord(args.requiredSpecs) ? { requiredSpecs: args.requiredSpecs as BomSourcingRequest['requiredSpecs'] } : {}),
            ...(isRecord(args.statedSpecs) ? { statedSpecs: args.statedSpecs as BomSourcingRequest['statedSpecs'] } : {}),
            ...(Array.isArray(args.lines) ? { lines: args.lines as unknown as BomSourcingRequest['lines'] } : {}),
            ...(typeof args.targetCurrency === 'string' ? { targetCurrency: args.targetCurrency } : {}),
            ...(isRecord(args.budgetLimit) ? { budgetLimit: args.budgetLimit as unknown as BomSourcingRequest['budgetLimit'] } : {}),
            ...(typeof args.now === 'string' ? { now: args.now } : {}),
            ...(typeof args.staleAfterDays === 'number' ? { staleAfterDays: args.staleAfterDays } : {}),
            ...(scopedOutCsvPath ? { outCsvPath: scopedOutCsvPath } : {}),
          });
          return toolOk(result as unknown as Record<string, unknown>);
        } catch (err) {
          if (err instanceof SourcingApprovalError) {
            return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
          }
          return toolRefusal(toCliRefusal(err, 'BOM_SOURCING_INVALID'));
        }
      }

      case 'export_snapshot': {
        const target = await resolveTargetDoc(session, args.path);
        const snapshot = buildDocSnapshot(target.doc, target.path);
        if (!snapshot.ok && snapshot.bodies.length === 0 && snapshot.refusals.length > 0) {
          return toolRefusal(snapshot.refusals[0]);
        }
        const disk = statDiskMeta(target.path);
        return toolOk({
          ...snapshot,
          sdkVersion: CLI_PACKAGE_VERSION,
          ...(disk ? { disk } : {}),
        });
      }

      case 'export_step': {
        const target = await resolveTargetDoc(session, args.path);
        const outPath = typeof args.out === 'string' && args.out.trim() ? scopePath(session, args.out) : null;
        if (args.verify !== undefined && typeof args.verify !== 'boolean') {
          return toolRefusal({ code: 'VALUE', message: '`verify` must be a boolean.' });
        }
        const verify = args.verify !== false;
        let verifyMode: ExportVerifyMode = 'refuse';
        if (args.verifyMode !== undefined) {
          if (args.verifyMode !== 'refuse' && args.verifyMode !== 'warn') {
            return toolRefusal({ code: 'VALUE', message: '`verifyMode` must be "refuse" or "warn".' });
          }
          verifyMode = args.verifyMode;
        }
        const verifyTolerances = args.verifyTolerances !== undefined
          ? parseVerifyTolerances(args.verifyTolerances)
          : undefined;
        if (outPath) {
          const res = exportDocument(target.doc, {
            format: 'step',
            out: outPath,
            verify,
            verifyMode,
            ...(verifyTolerances ? { verifyTolerances } : {}),
            ...(typeof args.name === 'string' ? { name: args.name } : {}),
          });
          const { readFileSync } = await import('node:fs');
          return toolOk({
            ok: true,
            format: 'step',
            out: res.out,
            bytes: res.bytes,
            sha256: res.sha256,
            ...(typeof res.metadata?.sourceRevision === 'string' ? { sourceRevision: res.metadata.sourceRevision } : {}),
            ...(res.metadata?.verification ? { verification: res.metadata.verification } : {}),
            ...(res.metadata?.determinism ? { determinism: res.metadata.determinism } : {}),
            ...(args.includeContent === true ? { content: readFileSync(res.out, 'utf8') } : {}),
            scope: res.metadata?.scope ?? {},
          });
        }
        const evaluated = evaluateDoc(target.doc, 0, 8, false);
        if (!evaluated.ok) return toolRefusal(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
        const { exportStudioStep } = await import('@barocss/cad-model/engine/evaluate');
        const { sha256Text } = await import('@barocss/cad-model/util/digest');
        const { DETERMINISTIC_STEP_TIMESTAMP, buildExportDeterminismReport } = await import('@barocss/cad/io');
        const step = exportStudioStep(target.doc, {
          name: typeof args.name === 'string' ? args.name : 'part',
          timestamp: DETERMINISTIC_STEP_TIMESTAMP,
          verify,
          verifyMode,
          ...(verifyTolerances ? { verifyTolerances } : {}),
        });
        const sha256 = step.sha256 ?? sha256Text(step.text);
        if (verify && step.verification && !step.verification.ok && verifyMode !== 'warn') {
          const primary = step.verification.issues[0];
          return toolRefusal({
            code: primary?.code ?? 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED',
            message: primary?.message ?? 'STEP export failed self cross-validation.',
            details: {
              sourceRevision: step.source,
              sha256,
              verification: step.verification,
            },
          });
        }
        const verification = verify && step.verification
          ? step.verification
          : {
              schema: 'barocss-export-cross-validation' as const,
              version: 1 as const,
              format: 'step' as const,
              enabled: false as const,
              ok: true as const,
              status: 'skipped' as const,
              sourceRevision: step.source,
              sha256,
            };
        const stepBytes = Buffer.byteLength(step.text, 'utf8');
        const determinism = buildExportDeterminismReport({
          format: 'step',
          bytes: stepBytes,
          sha256,
          pinnedParameters: {
            timestamp: DETERMINISTIC_STEP_TIMESTAMP,
            timestampSource: 'pinned-default',
            floatZeroCanonicalized: true,
            entityOrdering: 'deterministic',
          },
        });
        return toolOk({
          ok: true,
          format: 'step',
          out: null,
          bytes: stepBytes,
          sha256,
          sourceRevision: step.source,
          verification,
          determinism,
          content: step.text,
          scope: step.scope,
        });
      }

      case 'import_step': {
        const { readFileSync } = await import('node:fs');
        let stepText: string | null = typeof args.content === 'string' && args.content.trim() ? args.content : null;
        if (!stepText && typeof args.path === 'string' && args.path.trim()) {
          const abs = scopePath(session, args.path);
          if (!existsSync(abs)) {
            return toolRefusal({ code: 'DOCUMENT_NOT_FOUND', message: `STEP file does not exist: ${args.path}` });
          }
          stepText = readFileSync(abs, 'utf8');
        }
        if (!stepText) {
          return toolRefusal({ code: 'VALUE', message: 'import_step requires either `path` or `content`.' });
        }
        const importedName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'step-import';
        const importedDoc = withNode(emptyDoc(), { kind: 'import', name: importedName, step: stepText });
        const ev = evaluateDoc(importedDoc, 0, 8, false);
        if (!ev.ok) {
          return toolRefusal(toCliRefusal(ev.error, 'STEP_IMPORT_FAILED'));
        }
        if (ev.bodies.length === 0) {
          return toolRefusal({ code: 'STEP_EMPTY', message: 'Imported STEP produced zero solid bodies.' });
        }
        const committed = commitSessionDoc(session, importedDoc, { bodies: ev.bodies });
        return toolOk({
          ok: true,
          revision: committed.revision,
          digest: committed.digest,
          bodyKeys: committed.bodies.map(b => b.key),
          savedPath: committed.path,
        });
      }

      case 'export_stl': {
        const target = await resolveTargetDoc(session, args.path);
        const outPath = typeof args.out === 'string' && args.out.trim() ? scopePath(session, args.out) : null;
        if (args.meshValidationMode !== undefined && args.meshValidationMode !== 'refuse' && args.meshValidationMode !== 'warn' && args.meshValidationMode !== 'off') {
          return toolRefusal({ code: 'VALUE', message: '`meshValidationMode` must be "refuse", "warn", or "off".' });
        }
        const meshValidationMode = args.meshValidationMode as ('refuse' | 'warn' | 'off' | undefined);
        if (outPath) {
          const res = exportDocument(target.doc, {
            format: 'stl',
            out: outPath,
            ...(typeof args.body === 'string' ? { body: args.body } : {}),
            ...(meshValidationMode !== undefined ? { meshValidationMode } : {}),
          });
          const { readFileSync } = await import('node:fs');
          return toolOk({
            ok: true,
            format: 'stl',
            out: res.out,
            bytes: res.bytes,
            sha256: res.sha256,
            triangles: res.metadata?.triangles ?? 0,
            ...(res.metadata?.meshValidation ? { meshValidation: res.metadata.meshValidation } : {}),
            ...(res.metadata?.determinism ? { determinism: res.metadata.determinism } : {}),
            ...(args.includeBase64 === true ? { base64: readFileSync(res.out).toString('base64') } : {}),
          });
        }
        const { bytes, triangles } = buildDocumentStlBytes(target.doc, {
          ...(typeof args.body === 'string' && args.body.trim() ? { body: args.body } : {}),
        });
        const { sha256Hex } = await import('@barocss/cad-model/util/digest');
        const {
          DEFAULT_MESH_EXPORT_VALIDATION_POLICY,
          buildExportDeterminismReport,
          validateBinaryStlMesh,
        } = await import('@barocss/cad/io');
        const sha256 = sha256Hex(bytes);
        const policy = meshValidationMode ?? DEFAULT_MESH_EXPORT_VALIDATION_POLICY.stl;
        const meshValidation = validateBinaryStlMesh(bytes, { policy, sha256 });
        if (policy === 'refuse' && !meshValidation.ok) {
          const primary = meshValidation.issues[0];
          return toolRefusal({
            code: primary?.code ?? 'MESH_VALIDATION_FAILED',
            message: primary?.message ?? 'Exported STL mesh failed post-tessellation validation.',
            details: { sha256, meshValidation },
          });
        }
        const determinism = buildExportDeterminismReport({
          format: 'stl',
          bytes: bytes.byteLength,
          sha256,
          pinnedParameters: {
            floatZeroCanonicalized: true,
            bodyOrder: 'sorted-by-key',
            headerTimestamp: false,
          },
        });
        return toolOk({
          ok: true,
          format: 'stl',
          out: null,
          bytes: bytes.byteLength,
          sha256,
          triangles,
          meshValidation,
          determinism,
          base64: Buffer.from(bytes).toString('base64'),
        });
      }

      case 'export_asset': {
        if (typeof args.format !== 'string' || !EXPORT_FORMATS.includes(args.format as ExportFormat)) {
          return toolRefusal({ code: 'VALUE', message: `format must be one of: ${EXPORT_FORMATS.join(', ')}` });
        }
        if (typeof args.out !== 'string' || !args.out.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'export_asset requires non-empty `out` path.' });
        }
        if (args.meshValidationMode !== undefined && args.meshValidationMode !== 'refuse' && args.meshValidationMode !== 'warn' && args.meshValidationMode !== 'off') {
          return toolRefusal({ code: 'VALUE', message: '`meshValidationMode` must be "refuse", "warn", or "off".' });
        }
        if (args.theme !== undefined && args.theme !== 'dark' && args.theme !== 'light') {
          return toolRefusal({ code: 'VALUE', message: '`theme` must be "dark" or "light".' });
        }
        if (args.ssaa !== undefined && args.ssaa !== 1 && args.ssaa !== 2) {
          return toolRefusal({ code: 'VALUE', message: '`ssaa` must be 1 or 2.' });
        }
        const target = await resolveTargetDoc(session, args.path);
        const safeOut = scopePath(session, args.out);
        const breakView = args.breakView !== undefined ? parseBreakViewOptions(args.breakView) : undefined;
        const res = exportDocument(target.doc, {
          format: args.format as ExportFormat,
          out: safeOut,
          ...(typeof args.body === 'string' ? { body: args.body } : {}),
          ...(typeof args.sheet === 'number' ? { sheet: args.sheet } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(args.meshValidationMode !== undefined ? { meshValidationMode: args.meshValidationMode as 'refuse' | 'warn' | 'off' } : {}),
          ...(args.theme === 'dark' || args.theme === 'light' ? { theme: args.theme } : {}),
          ...(typeof args.width === 'number' ? { width: args.width } : {}),
          ...(typeof args.height === 'number' ? { height: args.height } : {}),
          ...(args.ssaa === 1 || args.ssaa === 2 ? { ssaa: args.ssaa } : {}),
          ...(typeof args.frames === 'number' ? { frames: args.frames } : {}),
          ...(typeof args.fps === 'number' ? { fps: args.fps } : {}),
          ...(typeof args.explode === 'number' ? { explode: args.explode } : {}),
          ...(typeof args.azimuthDeg === 'number' ? { azimuthDeg: args.azimuthDeg } : {}),
          ...(typeof args.elevationDeg === 'number' ? { elevationDeg: args.elevationDeg } : {}),
          ...(breakView ? { breakView } : {}),
        });
        return toolOk({ ...res });
      }

      case 'export_drawing': {
        if (typeof args.format !== 'string' || !DRAWING_EXPORT_FORMATS.includes(args.format as DrawingExportFormat)) {
          return toolRefusal({ code: 'VALUE', message: `export_drawing format must be one of: ${DRAWING_EXPORT_FORMATS.join(', ')}` });
        }
        if (typeof args.out !== 'string' || !args.out.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'export_drawing requires non-empty `out` path.' });
        }
        if (args.view !== undefined && (typeof args.view !== 'string' || !isValidDrawingView(args.view))) {
          return toolRefusal({ code: 'VALUE', message: 'export_drawing view must be one of: front, back, top, bottom, right, left, iso.' });
        }
        if (args.sheetSize !== undefined && (typeof args.sheetSize !== 'string' || !isValidSheetSizeName(args.sheetSize))) {
          return toolRefusal({ code: 'VALUE', message: 'export_drawing sheetSize must be A4..A0 or ANSI-A..ANSI-D.' });
        }
        if (args.orientation !== undefined && args.orientation !== 'landscape' && args.orientation !== 'portrait') {
          return toolRefusal({ code: 'VALUE', message: 'export_drawing orientation must be "landscape" or "portrait".' });
        }
        const target = await resolveTargetDoc(session, args.path);
        const safeDrawingOut = scopePath(session, args.out);
        const breakView = args.breakView !== undefined ? parseBreakViewOptions(args.breakView) : undefined;
        const res = exportDocument(target.doc, {
          format: args.format as DrawingExportFormat,
          out: safeDrawingOut,
          ...(typeof args.body === 'string' ? { body: args.body } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.view === 'string' && isValidDrawingView(args.view) ? { view: args.view } : {}),
          ...(typeof args.fourViews === 'boolean' ? { fourViews: args.fourViews } : {}),
          ...(typeof args.sheetSize === 'string' && isValidSheetSizeName(args.sheetSize) ? { sheetSize: args.sheetSize } : {}),
          ...(args.orientation === 'landscape' || args.orientation === 'portrait' ? { orientation: args.orientation } : {}),
          ...(typeof args.hiddenLines === 'boolean' ? { hiddenLines: args.hiddenLines } : {}),
          ...(breakView ? { breakView } : {}),
          ...(args.view === undefined && args.fourViews === undefined && !breakView ? { view: 'iso' } : {}),
        });
        return toolOk({ ...res });
      }

      case 'commands_schemas': {
        const catalog = buildCommandsSchemas({
          ...(typeof args.group === 'string' ? { group: args.group } : {}),
          ...(typeof args.id === 'string' ? { id: args.id } : {}),
        });
        return toolOk({ ok: true, ...catalog });
      }

      case 'render_preview': {
        const ev = evaluateDoc(session.doc, 0, 8, false);
        if (!ev.ok) return toolRefusal(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
        if (ev.bodies.length === 0) return toolRefusal({ code: 'NO_BODY', message: 'There is no body to render.' });
        const rendered = await renderViews(
          session.doc,
          ev.bodies,
          evaluate,
          {
            ...(Array.isArray(args.highlight) ? { highlight: args.highlight.filter((x): x is string => typeof x === 'string') } : {}),
            ...(typeof args.labels === 'string' && ['none', 'faces', 'edges', 'both'].includes(args.labels)
              ? { labels: args.labels as 'none' | 'faces' | 'edges' | 'both' }
              : {}),
          },
        );
        if (typeof rendered === 'string') {
          return toolRefusal({ code: 'RENDER_FAILED', message: rendered });
        }
        let savedPath: string | null = null;
        const pngBytes = Buffer.from(rendered.image, 'base64');
        if (typeof args.out === 'string' && args.out.trim()) {
          const safePngOut = scopePath(session, args.out);
          savedPath = writeAtomicBytes(safePngOut, pngBytes).path;
        }
        const includeInline = !savedPath || args.includeInline === true;
        const summaryPayload = {
          ok: true,
          imageSha256: rendered.imageSha256,
          bytes: pngBytes.byteLength,
          out: savedPath,
          views: rendered.views,
          notes: rendered.notes,
        };
        return toolOk(
          {
            ...summaryPayload,
            ...(includeInline ? { image: rendered.image } : {}),
          },
          includeInline
            ? { textSummary: summaryPayload, images: [{ data: rendered.image, mimeType: 'image/png' }] }
            : undefined,
        );
      }

      case 'export_script': {
        const target = await resolveTargetDoc(session, args.path);
        const formatRaw = typeof args.format === 'string' ? args.format.toLowerCase() : 'json';
        if (formatRaw !== 'json' && formatRaw !== 'js' && formatRaw !== 'cli') {
          return toolRefusal({ code: 'VALUE', message: `Unsupported export format "${formatRaw}". Expected json, js, or cli.` });
        }
        const res = exportTimelineScript(target.doc, {
          format: formatRaw as TimelineScriptFormat,
          ...(typeof args.preferCommands === 'boolean' ? { preferCommands: args.preferCommands } : {}),
          ...(typeof args.includeComments === 'boolean' ? { includeComments: args.includeComments } : {}),
          ...(target.path ? { sourceFile: target.path } : {}),
          ...(typeof args.outDocPath === 'string' && args.outDocPath.trim() ? { outDocPath: args.outDocPath.trim() } : {}),
        });
        let savedPath: string | null = null;
        if (typeof args.out === 'string' && args.out.trim()) {
          const safeScriptOut = scopePath(session, args.out);
          savedPath = writeAtomicBytes(safeScriptOut, res.text).path;
        }
        const includeInline = !savedPath || args.includeInline === true;
        return toolOk({
          ok: true,
          format: res.format,
          sha256: res.sha256,
          bytes: Buffer.byteLength(res.text, 'utf8'),
          out: savedPath,
          metadata: res.metadata,
          ...(includeInline ? { script: res.script, text: res.text } : {}),
        });
      }

      case 'replay_script': {
        let scriptInput: string | TimelineScriptDocument;
        if (typeof args.source === 'string') {
          scriptInput = args.source;
        } else if (isRecord(args.source)) {
          scriptInput = args.source as unknown as TimelineScriptDocument;
        } else if (typeof args.path === 'string' && args.path.trim()) {
          const absScript = scopePath(session, args.path);
          if (!existsSync(absScript)) {
            return toolRefusal({ code: 'SCRIPT_NOT_FOUND', message: `Script file not found: ${absScript}` });
          }
          scriptInput = readFileSync(absScript, 'utf8');
        } else {
          return toolRefusal({ code: 'VALUE', message: 'Pass either `source` (string or timeline JSON object) or `path`.' });
        }

        let baseDoc: StudioDoc = emptyDoc();
        if (typeof args.basePath === 'string' && args.basePath.trim()) {
          const safeBasePath = scopePath(session, args.basePath);
          const loadedBase = await loadBcadDocument(safeBasePath);
          if (!loadedBase.ok) return toolRefusal(loadedBase.refusal);
          baseDoc = loadedBase.doc;
        }

        const formatOpt = typeof args.format === 'string'
          ? (args.format === 'json' || args.format === 'js' ? args.format : null)
          : undefined;
        if (formatOpt === null) {
          return toolRefusal({ code: 'VALUE', message: '`format` must be "json" or "js".' });
        }

        const dryRun = args.dryRun === true;
        const replayed = await replayTimelineScript(scriptInput, evaluate, {
          baseDoc,
          ...(formatOpt ? { format: formatOpt } : {}),
        });

        let savedPath: string | null = null;
        if (!dryRun) {
          if (typeof args.savePath === 'string' && args.savePath.trim()) {
            const safeReplaySave = scopePath(session, args.savePath);
            const saved = await saveBcadDocumentSafe(safeReplaySave, replayed.doc);
            savedPath = saved.path;
            commitSessionDoc(session, replayed.doc, { bodies: replayed.state.bodies, docPath: saved.path, persist: false });
          } else {
            const committed = commitSessionDoc(session, replayed.doc, { bodies: replayed.state.bodies });
            savedPath = committed.saved?.path ?? null;
          }
        }

        return toolOk({
          ok: true,
          dryRun,
          stepsExecuted: replayed.stepsExecuted,
          revision: replayed.revision,
          digest: digestOf(replayed.doc),
          featureCount: replayed.doc.nodes.length,
          instanceCount: replayed.doc.instances?.length ?? 0,
          mateCount: replayed.doc.mates?.length ?? 0,
          parameterCount: Object.keys(replayed.doc.parameters ?? {}).length,
          partIdMap: replayed.partIdMap,
          featureIdMaps: replayed.featureIdMaps,
          savedPath,
        });
      }

      case 'compare_picture': {
        const target = await resolveTargetDoc(session, args.path);
        const ev = evaluateDoc(target.doc, 0, 8, false);
        if (!ev.ok) return toolRefusal(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
        if (!ev.bodies.length) return toolRefusal({ code: 'NO_BODY', message: 'There is no body to render and compare.' });

        let referenceBytes: Uint8Array;
        if (typeof args.referencePath === 'string' && args.referencePath.trim()) {
          const absRef = scopePath(session, args.referencePath);
          if (!existsSync(absRef)) {
            return toolRefusal({ code: 'IMAGE_NOT_FOUND', message: `Reference image not found: ${absRef}`, details: { path: absRef } });
          }
          referenceBytes = new Uint8Array(readFileSync(absRef));
        } else if (typeof args.referenceImage === 'string' && args.referenceImage.trim()) {
          const rawStr = args.referenceImage.trim();
          const dataMatch = /^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawStr);
          const b64 = dataMatch ? dataMatch[1] : rawStr;
          referenceBytes = new Uint8Array(Buffer.from(b64, 'base64'));
        } else {
          return toolRefusal({ code: 'NO_REFERENCE', message: 'Pass either `referencePath` or `referenceImage` (PNG/JPEG).' });
        }

        const allowedViews = new Set(['front', 'top', 'right', 'isometric', 'back', 'left', 'opposite-isometric', 'sheet']);
        let view: PictureViewId | undefined;
        if (args.view !== undefined) {
          if (typeof args.view !== 'string' || !allowedViews.has(args.view)) {
            return toolRefusal({ code: 'VALUE', message: `Invalid view "${String(args.view)}".` });
          }
          view = args.view as PictureViewId;
        }

        const isVec3Tuple = (v: unknown): v is [number, number, number] => (
          Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n))
        );
        let camera: PictureCamera | undefined;
        if (args.camera !== undefined) {
          if (!isRecord(args.camera) || !isVec3Tuple(args.camera.position)) {
            return toolRefusal({ code: 'VALUE', message: '`camera.position` must be a finite [x, y, z] triple.' });
          }
          if (args.camera.target !== undefined && !isVec3Tuple(args.camera.target)) {
            return toolRefusal({ code: 'VALUE', message: '`camera.target` must be a finite [x, y, z] triple.' });
          }
          if (args.camera.up !== undefined && !isVec3Tuple(args.camera.up)) {
            return toolRefusal({ code: 'VALUE', message: '`camera.up` must be a finite [x, y, z] triple.' });
          }
          camera = {
            position: args.camera.position,
            ...(args.camera.target ? { target: args.camera.target } : {}),
            ...(args.camera.up ? { up: args.camera.up } : {}),
          };
        }

        const alignMode = args.alignMode === undefined ? undefined
          : args.alignMode === 'bbox-fit' || args.alignMode === 'pixel'
            ? args.alignMode as PictureAlignMode
            : null;
        if (alignMode === null) {
          return toolRefusal({ code: 'VALUE', message: '`alignMode` must be "bbox-fit" or "pixel".' });
        }

        const segmentationMode = args.segmentationMode === undefined ? undefined
          : args.segmentationMode === 'auto' || args.segmentationMode === 'alpha' || args.segmentationMode === 'color' || args.segmentationMode === 'mask'
            ? args.segmentationMode as SegmentationMode
            : null;
        if (segmentationMode === null) {
          return toolRefusal({ code: 'VALUE', message: '`segmentationMode` must be "auto", "alpha", "color", or "mask".' });
        }

        let backgroundColor: [number, number, number] | undefined;
        if (args.backgroundColor !== undefined) {
          if (
            !Array.isArray(args.backgroundColor) ||
            args.backgroundColor.length !== 3 ||
            args.backgroundColor.some(c => typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 255)
          ) {
            return toolRefusal({
              code: 'VALUE',
              message: '`backgroundColor` must be an [r, g, b] triple of finite numbers between 0 and 255.',
            });
          }
          backgroundColor = [args.backgroundColor[0], args.backgroundColor[1], args.backgroundColor[2]];
        }

        let threshold: number | undefined;
        if (args.threshold !== undefined) {
          if (typeof args.threshold !== 'number' || !Number.isFinite(args.threshold) || args.threshold < 0 || args.threshold > 255) {
            return toolRefusal({
              code: 'VALUE',
              message: '`threshold` must be a finite number between 0 and 255.',
            });
          }
          threshold = args.threshold;
        }

        let mask: BinaryMaskInput | undefined;
        if (args.mask !== undefined) {
          if (!Array.isArray(args.mask) && !isRecord(args.mask)) {
            return toolRefusal({
              code: 'INVALID_MASK',
              message: '`mask` must be a binary array or mask object ({ width, height, rle | data | rows | base64 }).',
            });
          }
          mask = args.mask as BinaryMaskInput;
        }

        const hasDiffOut = typeof args.diffOut === 'string' && args.diffOut.trim().length > 0;
        const includeDiffImage = typeof args.includeDiffImage === 'boolean' ? args.includeDiffImage : !hasDiffOut;
        const report = await comparePictureAgainstModel(target.doc, ev.bodies, {
          referenceBytes,
          ...(view ? { view } : {}),
          ...(camera ? { camera } : {}),
          ...(typeof args.size === 'number' ? { size: args.size } : {}),
          ...(typeof args.padding === 'number' ? { padding: args.padding } : {}),
          ...(typeof args.hiddenLines === 'boolean' ? { hiddenLines: args.hiddenLines } : {}),
          ...(alignMode ? { alignMode } : {}),
          ...(threshold !== undefined ? { threshold } : {}),
          ...(segmentationMode ? { segmentationMode } : {}),
          ...(backgroundColor ? { backgroundColor } : {}),
          ...(mask !== undefined ? { mask } : {}),
          ...(hasDiffOut ? { diffOut: scopePath(session, args.diffOut as string) } : {}),
          includeDiffImage,
        });
        const reportRecord = report as unknown as Record<string, unknown>;
        if (typeof report.diffImage === 'string' && report.diffImage.length > 0) {
          const { diffImage: _omittedBase64, ...textSummary } = reportRecord;
          void _omittedBase64;
          return toolOk(reportRecord, {
            textSummary,
            images: [{ data: report.diffImage, mimeType: 'image/png' }],
          });
        }
        return toolOk(reportRecord);
      }

      case 'workspace_list': {
        const dirArg = typeof args.dir === 'string' && args.dir.trim() ? scopePath(session, args.dir.trim()) : null;
        const rawTargetDir = dirArg ?? session.workspaceDir ?? (session.docPath ? dirname(session.docPath) : null);
        const targetDir = rawTargetDir ? scopePath(session, rawTargetDir) : null;
        const files: Array<{ name: string; path: string; sizeBytes: number; mtimeMs: number; active: boolean }> = [];
        if (targetDir && existsSync(targetDir)) {
          const targetDirReal = realpathSync(targetDir);
          for (const entry of readdirSync(targetDir)) {
            if (isHiddenEntryName(entry)) continue;
            if (!entry.toLowerCase().endsWith('.bcad')) continue;
            const full = join(targetDir, entry);
            try {
              const fullReal = realpathSync(full);
              if (!isInsideRootDir(targetDirReal, fullReal)) continue;
              const st = statSync(fullReal);
              if (!st.isFile()) continue;
              files.push({
                name: entry,
                path: full,
                sizeBytes: st.size,
                mtimeMs: st.mtimeMs,
                active: session.docPath === full,
              });
            } catch {
              // Ignore unreadable or broken entries.
            }
          }
          files.sort((a, b) => a.name.localeCompare(b.name));
        }
        return toolOk({
          ok: true,
          workspaceDir: targetDir,
          activeDocPath: session.docPath,
          files,
        });
      }

      case 'studio_selection': {
        const bridgeBase =
          (typeof args.bridgeUrl === 'string' && args.bridgeUrl.trim() ? args.bridgeUrl.trim() : null) ??
          session.bridgeUrl ??
          process.env.BAROCSS_STUDIO_BRIDGE_URL ??
          null;
        if (bridgeBase) {
          if (!isAllowedLoopbackBridgeUrl(bridgeBase)) {
            return toolRefusal({
              code: 'BRIDGE_URL_DENIED',
              message: `Refusing non-loopback or malformed Studio bridgeUrl "${bridgeBase}". Only local loopback http://127.0.0.1, http://localhost, or http://[::1] URLs are allowed.`,
              details: { bridgeUrl: bridgeBase },
            });
          }
          try {
            const url = `${bridgeBase.replace(/\/+$/, '')}/api/mcp-live-selection`;
            const res = await fetch(url, { cache: 'no-store' });
            if (res.ok) {
              const data = (await res.json()) as { selection?: unknown };
              const selection: StudioSelectionSnapshot | null = data.selection
                ? normalizeSelectionPayload(data.selection)
                : null;
              return toolOk({ ok: true, source: 'bridge-http', selection });
            }
          } catch {
            // Fall back to sidecar file if local loopback HTTP bridge is offline.
          }
        }
        const sidecarPath = defaultSelectionSidecarPath(session.docPath, session.workspaceDir);
        const sidecar = readSidecarSelection(sidecarPath);
        if (sidecar) {
          return toolOk({ ok: true, source: 'sidecar', selection: sidecar });
        }
        return toolOk({ ok: true, source: 'none', selection: null });
      }

      case 'analyze_fea': {
        const target = await resolveTargetDoc(session, args.path);
        const report = analyzeFeaForDoc(target.doc, args as unknown as AnalyzeFeaInput);
        return toolOk(report as unknown as Record<string, unknown>);
      }

      case 'analyze_thermal': {
        const target = await resolveTargetDoc(session, args.path);
        const report = analyzeThermalForDoc(target.doc, args as unknown as AnalyzeThermalInput);
        return toolOk(report as unknown as Record<string, unknown>);
      }

      case 'analyze_dfm': {
        const target = await resolveTargetDoc(session, args.path);
        const report = analyzeDfmForDoc(target.doc, args as unknown as AnalyzeDfmInput);
        return toolOk(report as unknown as Record<string, unknown>);
      }

      case 'analyze_tolerance': {
        const report = analyzeToleranceStackUp(args as unknown as AnalyzeToleranceInput);
        return toolOk(report as unknown as Record<string, unknown>);
      }

      case 'move_edge': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const rawEdge = typeof args.edge === 'string' && args.edge.trim() ? args.edge.trim() : undefined;
        const rawEdges = Array.isArray(args.edges)
          ? args.edges.filter((e): e is string => typeof e === 'string' && e.trim().length > 0).map(e => e.trim())
          : undefined;
        if (!rawEdge && (!rawEdges || rawEdges.length === 0)) {
          return toolRefusal({ code: 'VALUE', message: 'move_edge requires "edge" or a non-empty "edges" array.' });
        }

        const dragVector = readOptionalVec3(args.dragVector, 'dragVector');
        const offset = readOptionalVec3(args.offset, 'offset');
        const along = readOptionalVec3(args.along, 'along');
        const pivot = readOptionalVec3(args.pivot, 'pivot');
        const axis = readOptionalVec3(args.axis, 'axis');
        const body = readOptionalBodyRef(args.body);
        const rawShape = isRecord(args.shape) && args.shape.kind === 'g2'
          ? { kind: 'g2' as const, ...(typeof args.shape.tension === 'number' ? { tension: args.shape.tension } : {}) }
          : undefined;

        const input: DirectMoveEdgeInput = {
          ...(rawEdge ? { edge: rawEdge } : {}),
          ...(rawEdges ? { edges: rawEdges } : {}),
          ...(body ? { body } : {}),
          ...(dragVector ? { dragVector } : {}),
          ...(typeof args.mode === 'string' ? { mode: args.mode as DirectMoveEdgeInput['mode'] } : {}),
          ...(typeof args.intent === 'string' ? { intent: args.intent as DirectMoveEdgeInput['intent'] } : {}),
          ...(typeof args.amount === 'number' ? { amount: args.amount } : {}),
          ...(offset ? { offset } : {}),
          ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
          ...(typeof args.distanceMM === 'number' ? { distanceMM: args.distanceMM } : {}),
          ...(typeof args.distance2 === 'number' ? { distance2: args.distance2 } : {}),
          ...(typeof args.distance2MM === 'number' ? { distance2MM: args.distance2MM } : {}),
          ...(typeof args.angle === 'number' ? { angle: args.angle } : {}),
          ...(typeof args.angleDeg === 'number' ? { angleDeg: args.angleDeg } : {}),
          ...(typeof args.radius === 'number' ? { radius: args.radius } : {}),
          ...(typeof args.radiusMM === 'number' ? { radiusMM: args.radiusMM } : {}),
          ...(typeof args.targetFace === 'string' && args.targetFace.trim() ? { targetFace: args.targetFace.trim() } : {}),
          ...(along ? { along } : {}),
          ...(pivot ? { pivot } : {}),
          ...(axis ? { axis } : {}),
          ...(typeof args.propagation === 'string' ? { propagation: args.propagation as DirectMoveEdgeInput['propagation'] } : {}),
          ...(args.autoReblend === true ? { autoReblend: true } : {}),
          ...(rawShape ? { shape: rawShape } : {}),
          ...(args.preferChamfer === true ? { preferChamfer: true } : {}),
          ...(args.clamp === true ? { clamp: true } : {}),
        };

        const edited = directMoveEdge(scope.doc, input);
        const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
        if (!candidateEv.ok) {
          return toolRefusal(toCliRefusal(candidateEv.error, 'DIRECT_EDGE_FAILED'));
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
        const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
        const nodeMode = edited.node.kind === 'direct-move-edge' ? edited.node.mode : edited.intent;
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          nodeIndex: edited.nodeIndex,
          featureId: featureId(edited.doc.nodes, edited.nodeIndex),
          mode: nodeMode,
          intent: edited.intent,
          amount: edited.amount,
          ...(edited.classification ? { classification: edited.classification } : {}),
          bodyCount: candidateEv.bodies.length,
          volume: firstBodyVolume(candidateEv.bodies),
          savedPath: finalized.path,
        });
      }

      case 'move_face': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const faces = Array.isArray(args.faces)
          ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim())
          : [];
        if (faces.length === 0) {
          return toolRefusal({ code: 'VALUE', message: 'move_face requires a non-empty "faces" array.' });
        }
        const offset = readOptionalVec3(args.offset, 'offset');
        const body = readOptionalBodyRef(args.body);
        const edited = directMoveFace(scope.doc, {
          faces,
          ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
          ...(offset ? { offset } : {}),
          ...(body ? { body } : {}),
        });
        const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
        if (!candidateEv.ok) {
          return toolRefusal(toCliRefusal(candidateEv.error, 'DIRECT_FACE_FAILED'));
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
        const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          nodeIndex: edited.nodeIndex,
          featureId: featureId(edited.doc.nodes, edited.nodeIndex),
          nodeKind: edited.node.kind,
          amount: edited.amount,
          bodyCount: candidateEv.bodies.length,
          volume: firstBodyVolume(candidateEv.bodies),
          savedPath: finalized.path,
        });
      }

      case 'resize_cylinder': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const faces = Array.isArray(args.faces)
          ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map(f => f.trim())
          : [];
        if (faces.length === 0) {
          return toolRefusal({ code: 'VALUE', message: 'resize_cylinder requires a non-empty "faces" array.' });
        }
        if (typeof args.radius !== 'number' || !Number.isFinite(args.radius) || args.radius <= 0) {
          return toolRefusal({ code: 'VALUE', message: 'resize_cylinder requires a positive numeric "radius" in mm.' });
        }
        const body = readOptionalBodyRef(args.body);
        const edited = directResizeCylinder(scope.doc, {
          faces,
          radius: args.radius,
          ...(body ? { body } : {}),
        });
        const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
        if (!candidateEv.ok) {
          return toolRefusal(toCliRefusal(candidateEv.error, 'RESIZE_CYLINDER_FAILED'));
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
        const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          nodeIndex: edited.nodeIndex,
          featureId: featureId(edited.doc.nodes, edited.nodeIndex),
          radius: edited.amount,
          bodyCount: candidateEv.bodies.length,
          volume: firstBodyVolume(candidateEv.bodies),
          savedPath: finalized.path,
        });
      }

      case 'inspect_entity_provenance': {
        const target = await resolveTargetDoc(session, args.path);
        const scope = resolvePartScope(target.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);

        const face = typeof args.face === 'string' && args.face.trim() ? args.face.trim() : undefined;
        const edge = typeof args.edge === 'string' && args.edge.trim() ? args.edge.trim() : undefined;
        if (!face && !edge) {
          return toolRefusal({ code: 'VALUE', message: 'inspect_entity_provenance requires "face" or "edge".' });
        }
        const evaluated = evaluateDoc(scope.doc, 0, 8, false);
        const provenance = resolveEntityProvenance(
          scope.doc,
          evaluated.ok ? evaluated : undefined,
          face ? { face } : { edge: edge! },
        );
        const dragVector = readOptionalVec3(args.dragVector, 'dragVector');
        let dragClassification: Record<string, unknown> | undefined;
        if (edge && dragVector) {
          const classified = classifyDocEdgeDrag(scope.doc, {
            edge,
            dragVector,
            ...(args.preferChamfer === true ? { preferChamfer: true } : {}),
          });
          dragClassification = classified.classification as unknown as Record<string, unknown>;
        }
        return toolOk({
          ok: true,
          revision: revisionOf(scope.doc),
          entity: {
            ...(provenance.face ? { face: provenance.face } : {}),
            ...(provenance.edge ? { edge: provenance.edge } : {}),
          },
          sources: provenance.sources,
          parameters: provenance.parameters,
          editable: provenance.editable,
          ...(provenance.reason ? { reason: provenance.reason } : {}),
          ...(dragClassification ? { dragClassification } : {}),
        });
      }

      case 'edit_upstream_feature': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'EDIT', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const hasValue = typeof args.value === 'number' && Number.isFinite(args.value);
        const hasDelta = typeof args.delta === 'number' && Number.isFinite(args.delta);
        if (hasValue === hasDelta) {
          return toolRefusal({ code: 'VALUE', message: 'edit_upstream_feature requires exactly one of "value" or "delta".' });
        }

        let targetParam: Instant3dParameter | { readonly nodeIndex: number; readonly path: readonly (string | number)[] };
        const face = typeof args.face === 'string' && args.face.trim() ? args.face.trim() : undefined;
        const edge = typeof args.edge === 'string' && args.edge.trim() ? args.edge.trim() : undefined;

        if (typeof args.nodeIndex === 'number' && Array.isArray(args.path) && args.path.length > 0) {
          if (!Number.isInteger(args.nodeIndex) || args.nodeIndex < 0) {
            return toolRefusal({ code: 'VALUE', message: 'nodeIndex must be a non-negative integer.' });
          }
          const path = args.path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number');
          if (path.length !== args.path.length) {
            return toolRefusal({ code: 'VALUE', message: 'path entries must be strings or integers.' });
          }
          targetParam = { nodeIndex: args.nodeIndex, path };
        } else if (face || edge) {
          const evaluated = evaluateDoc(scope.doc, 0, 8, false);
          const prov = resolveEntityProvenance(
            scope.doc,
            evaluated.ok ? evaluated : undefined,
            face ? { face } : { edge: edge! },
          );
          if (!prov.editable || prov.parameters.length === 0) {
            return toolRefusal({
              code: 'NOT_EDITABLE',
              message: prov.reason ?? `No editable upstream parameter found for ${face ?? edge}.`,
            });
          }
          const wantedKey = typeof args.parameterKey === 'string' && args.parameterKey.trim()
            ? args.parameterKey.trim()
            : undefined;
          const chosen = wantedKey
            ? prov.parameters.find(p => p.key === wantedKey)
            : prov.parameters[0];
          if (!chosen) {
            return toolRefusal({
              code: 'UNKNOWN_PARAMETER',
              message: `Parameter "${wantedKey}" not found on ${face ?? edge}. Available: ${prov.parameters.map(p => p.key).join(', ')}.`,
            });
          }
          targetParam = chosen;
        } else {
          return toolRefusal({
            code: 'VALUE',
            message: 'edit_upstream_feature requires either "face"/"edge" or explicit "nodeIndex" + "path".',
          });
        }

        const edited = applyInstant3dEdit(
          scope.doc,
          targetParam,
          hasValue ? { value: args.value as number } : { delta: args.delta as number },
        );
        const candidateEv = evaluateDoc(edited.doc, 0, 8, false);
        if (!candidateEv.ok) {
          return toolRefusal(toCliRefusal(candidateEv.error, 'INSTANT3D_EDIT_FAILED'));
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, edited.doc);
        const finalized = commitSessionDoc(session, nextRoot, scope.part ? {} : { bodies: candidateEv.bodies });
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          nodeCount: edited.doc.nodes.length,
          target: edited.target,
          ...(edited.parameterName ? { parameterName: edited.parameterName } : {}),
          parameter: edited.parameter,
          previous: edited.previous,
          next: edited.next,
          bodyCount: candidateEv.bodies.length,
          volume: firstBodyVolume(candidateEv.bodies),
          savedPath: finalized.path,
        });
      }

      case 'promote_entity': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const body = readOptionalBodyRef(args.body);
        const dryRun = args.dryRun === true;
        const receipt = executePromoteAction(scope.doc, {
          mode: args.mode as PromoteActionInput['mode'],
          ...(typeof args.edge === 'string' ? { edge: args.edge } : {}),
          ...(typeof args.face === 'string' ? { face: args.face } : {}),
          ...(typeof args.radius === 'number' ? { radius: args.radius } : {}),
          ...(typeof args.distance === 'number' ? { distance: args.distance } : {}),
          ...(typeof args.symmetric === 'boolean' ? { symmetric: args.symmetric } : {}),
          ...(typeof args.angle === 'number' ? { angle: args.angle } : {}),
          ...(args.axis === 'x' || args.axis === 'y' ? { axis: args.axis } : {}),
          ...(Array.isArray(args.axisOrigin) && args.axisOrigin.length === 2
            ? { axisOrigin: [Number(args.axisOrigin[0]), Number(args.axisOrigin[1])] as const }
            : {}),
          ...(typeof args.axisOffsetMm === 'number' ? { axisOffsetMm: args.axisOffsetMm } : {}),
          ...(body ? { body } : {}),
          ...(args.booleanOp === 'new' || args.booleanOp === 'union' || args.booleanOp === 'difference'
            ? { booleanOp: args.booleanOp }
            : {}),
          ...(Array.isArray(args.viewSketches) ? { viewSketches: args.viewSketches.map(Number) } : {}),
          ...(Array.isArray(args.views) ? { views: args.views as PromoteActionInput['views'] } : {}),
          ...(typeof args.autoAlignCenters === 'boolean' ? { autoAlignCenters: args.autoAlignCenters } : {}),
          ...(typeof args.extrusionMarginMM === 'number' ? { extrusionMarginMM: args.extrusionMarginMM } : {}),
          ...(typeof args.softFilletRadius === 'number' ? { softFilletRadius: args.softFilletRadius } : {}),
          dryRun,
        });
        if (!receipt.ok) {
          return toolRefusal(receipt.refusal ?? { code: 'PROMOTE_FAILED', message: 'Promote action refused.' });
        }
        const { doc: nextPartDoc, ...publicReceipt } = receipt;
        if (dryRun) {
          return toolOk({
            ...publicReceipt,
            revision: revisionOf(session.doc),
            digest: digestOf(session.doc),
            savedPath: session.docPath,
          });
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, nextPartDoc);
        const finalized = commitSessionDoc(session, nextRoot);
        return toolOk({
          ...publicReceipt,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'inverse_edit': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'EDIT', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const body = readOptionalBodyRef(args.body);
        const dryRun = args.dryRun === true;
        const receipt = executeInverseEditAction(scope.doc, {
          ...(typeof args.face === 'string' ? { face: args.face } : {}),
          ...(typeof args.edge === 'string' ? { edge: args.edge } : {}),
          ...(typeof args.delta === 'number' ? { delta: args.delta } : {}),
          ...(typeof args.value === 'number' ? { value: args.value } : {}),
          ...(args.unit === 'mm' || args.unit === 'deg' ? { unit: args.unit } : {}),
          ...(body ? { body } : {}),
          ...(args.includeDirectAlternative === true ? { includeDirectAlternative: true } : {}),
          ...(typeof args.candidateId === 'string' ? { candidateId: args.candidateId } : {}),
          dryRun,
        });
        if (!receipt.ok) {
          return toolRefusal(receipt.refusal ?? { code: 'INVERSE_EDIT_FAILED', message: 'Inverse edit refused.' });
        }
        const { doc: nextPartDoc, ...publicReceipt } = receipt;
        if (dryRun) {
          return toolOk({
            ...publicReceipt,
            revision: revisionOf(session.doc),
            digest: digestOf(session.doc),
            savedPath: session.docPath,
          });
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, nextPartDoc);
        const finalized = commitSessionDoc(session, nextRoot);
        return toolOk({
          ...publicReceipt,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'delete_face_heal': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const faces = Array.isArray(args.faces)
          ? args.faces.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          : [];
        const body = readOptionalBodyRef(args.body);
        const dryRun = args.dryRun === true;
        const receipt = executeDeleteFaceHealAction(scope.doc, {
          faces,
          ...(body ? { body } : {}),
          ...(typeof args.expandCoaxial === 'boolean' ? { expandCoaxial: args.expandCoaxial } : {}),
          dryRun,
        });
        if (!receipt.ok) {
          return toolRefusal(receipt.refusal ?? { code: 'DELETE_FACE_HEAL_FAILED', message: 'Delete face heal refused.' });
        }
        const { doc: nextPartDoc, ...publicReceipt } = receipt;
        if (dryRun) {
          return toolOk({
            ...publicReceipt,
            revision: revisionOf(session.doc),
            digest: digestOf(session.doc),
            savedPath: session.docPath,
          });
        }
        const nextRoot = applyScopedPartDoc(session.doc, scope.part, nextPartDoc);
        const finalized = commitSessionDoc(session, nextRoot);
        return toolOk({
          ...publicReceipt,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'list_registered_commands': {
        const category = typeof args.category === 'string' ? (args.category as CadCommandCategory) : undefined;
        const commands = category ? cadCommandRegistry.listByCategory(category) : cadCommandRegistry.list();
        return toolOk({
          ok: true,
          commandCount: commands.length,
          commands,
        });
      }

      case 'run_script': {
        if (!isRunScriptExposed(session.toolExposure)) {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `run_script is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: {
              tool: 'run_script',
              profile: session.toolExposure,
              line: null,
              atomic: true,
              applied: false,
              rolledBack: true,
            },
          });
        }

        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const allowAssembly = args.allowAssembly === true;
        if (allowAssembly && scope.part !== undefined) {
          return toolRefusal({
            code: 'ASSEMBLY_SCOPE_DISABLED',
            message: 'allowAssembly: true is only permitted on the root document (omit `part` or pass part: "base").',
            details: { part: scope.part, line: null, atomic: true, applied: false, rolledBack: true },
          });
        }

        const revBefore = revisionOf(scope.doc);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) {
          return toolRefusal({
            ...revRefusal,
            details: {
              ...(revRefusal.details ?? {}),
              line: null,
              atomic: true,
              applied: false,
              rolledBack: true,
            },
          });
        }

        const source = typeof args.source === 'string' ? args.source : '';
        const dryRun = args.dryRun === true;
        const validation = validateRunScriptRequest(
          {
            source,
            dryRun,
            profile: session.toolExposure,
            allowAssembly,
          },
          revBefore,
        );
        if (!validation.ok && validation.rejection) {
          return toolRefusal({
            code: validation.rejection.code.toUpperCase(),
            message: validation.rejection.message,
            details: {
              line: validation.rejection.line,
              atomic: validation.rejection.atomic,
              applied: validation.rejection.applied,
              rolledBack: true,
            },
          });
        }

        const initEval = evaluateDoc(scope.doc, 0, 8, false);
        const initBodies = initEval.ok ? initEval.bodies : [];
        const chatState: ChatState = { doc: scope.doc, bodies: initBodies };
        const result = await executeModelScript(dispatchTool, chatState, source, evaluate, {
          dryRun,
          allowAssembly,
        });
        if (!result.ok) {
          return toolRefusal({
            code: result.code.toUpperCase(),
            message: result.message,
            details: {
              line: result.line,
              col: result.col,
              atomic: true,
              applied: false,
              rolledBack: true,
            },
          });
        }

        if (!dryRun) {
          const nextRoot = applyScopedPartDoc(session.doc, scope.part, result.state.doc);
          const finalized = commitSessionDoc(session, nextRoot);
          return toolOk({
            ok: true,
            dryRun: false,
            rolledBack: false,
            script: result.script,
            revisionBefore: revBefore,
            revisionAfter: finalized.revision,
            digest: finalized.digest,
            bodyCount: result.bodyCount,
            volumeMm3: result.volumeMm3,
            calls: result.calls,
            names: result.names,
            queriesUsed: result.queriesUsed,
            diff: result.diff,
            change: result.change,
            brokenReferences: result.broken,
            savedPath: finalized.path,
          });
        }

        return toolOk({
          ok: true,
          dryRun: true,
          rolledBack: false,
          script: result.script,
          revisionBefore: revBefore,
          revisionAfter: revBefore,
          digest: digestOf(session.doc),
          bodyCount: result.bodyCount,
          volumeMm3: result.volumeMm3,
          calls: result.calls,
          names: result.names,
          queriesUsed: result.queriesUsed,
          diff: result.diff,
          change: result.change,
          brokenReferences: result.broken,
          savedPath: session.docPath,
        });
      }

      case 'eval_script': {
        if (!isRunScriptExposed(session.toolExposure)) {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `eval_script is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: {
              tool: 'eval_script',
              profile: session.toolExposure,
              atomic: true,
              applied: false,
            },
          });
        }
        if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
          return toolRefusal({
            code: 'INVALID_INPUT',
            message: 'eval_script arguments must be a plain object.',
            details: { atomic: true, applied: false },
          });
        }
        const findForbiddenKey = (value: unknown, path = 'arguments'): string | null => {
          if (value === null || typeof value !== 'object') return null;
          if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
              const hit = findForbiddenKey(value[i], `${path}[${i}]`);
              if (hit) return hit;
            }
            return null;
          }
          for (const key of Object.getOwnPropertyNames(value)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
              return `${path}.${key}`;
            }
            const hit = findForbiddenKey((value as Record<string, unknown>)[key], `${path}.${key}`);
            if (hit) return hit;
          }
          return null;
        };
        const badKeyPath = findForbiddenKey(rawArgs);
        if (badKeyPath) {
          return toolRefusal({
            code: 'INVALID_INPUT',
            message: `Forbidden prototype-polluting key at ${badKeyPath}.`,
            details: { path: badKeyPath, atomic: true, applied: false },
          });
        }
        if (typeof args.source !== 'string') {
          return toolRefusal({
            code: 'INVALID_INPUT',
            message: 'eval_script requires a string `source`.',
            details: { field: 'source', atomic: true, applied: false },
          });
        }
        for (const boolField of ['dryRun', 'allowAssembly', 'allowInterference'] as const) {
          const val = args[boolField];
          if (val !== undefined && typeof val !== 'boolean') {
            return toolRefusal({
              code: 'INVALID_INPUT',
              message: `eval_script \`${boolField}\` must be a boolean.`,
              details: { field: boolField, atomic: true, applied: false },
            });
          }
        }
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const allowAssembly = args.allowAssembly === true;
        if (allowAssembly && scope.part !== undefined) {
          return toolRefusal({
            code: 'ASSEMBLY_SCOPE_DISABLED',
            message: 'allowAssembly: true is only permitted on the root document (omit `part` or pass part: "base").',
            details: { part: scope.part, atomic: true, applied: false },
          });
        }
        const revBefore = revisionOf(scope.doc);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) {
          return toolRefusal({
            ...revRefusal,
            details: { ...(revRefusal.details ?? {}), atomic: true, applied: false },
          });
        }
        const source = args.source;
        const dryRun = args.dryRun !== false;
        const allowInterference = args.allowInterference === true;
        const evalResult = await evaluateSinglePass({
          source,
          doc: scope.doc,
          allowAssembly,
          allowInterference,
          routedVia: 'in-process',
        });

        let applied = false;
        let revisionAfter = revBefore;
        let savedPath = session.docPath;
        if (!dryRun && evalResult.verdict.ok) {
          const nextRoot = applyScopedPartDoc(session.doc, scope.part, evalResult.doc);
          const finalized = commitSessionDoc(session, nextRoot);
          applied = true;
          revisionAfter = finalized.revision;
          savedPath = finalized.path;
        }
        return toolOk({
          ok: evalResult.verdict.ok,
          dryRun,
          applied,
          revisionBefore: revBefore,
          revisionAfter,
          bodies: evalResult.bodies,
          hints: evalResult.hints,
          verdict: evalResult.verdict,
          ndjson: evalResult.ndjson,
          savedPath,
        });
      }

      case 'proposal_create': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `proposal_create is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'proposal_create', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        if (!title) {
          return toolRefusal({ code: 'VALUE', message: 'proposal_create requires a non-empty string "title".' });
        }
        const revBefore = revisionOf(session.doc);
        const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
        if (revRefusal) {
          return toolRefusal({
            ...revRefusal,
            details: { ...(revRefusal.details ?? {}), atomic: true, applied: false },
          });
        }

        const allowAssembly = args.allowAssembly === true;
        const validateScriptSource = (src: string) => {
          const check = validateRunScriptRequest(
            { source: src, dryRun: false, profile: session.toolExposure, allowAssembly },
            revBefore,
          );
          if (!check.ok && check.rejection) {
            return toolRefusal({
              code: check.rejection.code.toUpperCase(),
              message: check.rejection.message,
              details: { line: check.rejection.line, atomic: true, applied: false, rolledBack: true },
            });
          }
          return null;
        };
        const opsList: Array<Record<string, unknown>> = [];
        if (Array.isArray(args.ops)) {
          for (const op of args.ops) {
            if (!isRecord(op)) {
              return toolRefusal({ code: 'VALUE', message: 'Each item in `ops` must be an object { tool, args, opId? }.' });
            }
            let parsedOpArgs: Record<string, unknown> | null = isRecord(op.args) ? op.args : null;
            if (!parsedOpArgs && typeof op.args === 'string' && op.args.trim().startsWith('{')) {
              try {
                const candidate: unknown = JSON.parse(op.args.trim());
                if (isRecord(candidate)) parsedOpArgs = candidate;
              } catch { /* let runOps report invalid JSON */ }
            }
            const isScriptOp =
              op.tool === 'run_script' ||
              op.tool === 'model' ||
              (op.tool === 'history' &&
                (parsedOpArgs?.action === 'run' || parsedOpArgs?.action === 'run_script'));
            if (isScriptOp) {
              if (typeof parsedOpArgs?.source === 'string') {
                const bad = validateScriptSource(parsedOpArgs.source);
                if (bad) return bad;
              }
              opsList.push({
                ...op,
                args: {
                  ...(parsedOpArgs ?? {}),
                  allowAssembly,
                },
              });
              continue;
            }
            opsList.push(op);
          }
        }
        if (typeof args.source === 'string' && args.source.trim().length > 0) {
          const bad = validateScriptSource(args.source);
          if (bad) return bad;
          opsList.push({ tool: 'run_script', args: { source: args.source, allowAssembly } });
        }
        if (opsList.length === 0) {
          return toolRefusal({ code: 'VALUE', message: 'proposal_create requires non-empty `ops` and/or `source`.' });
        }

        const baseState = makeSessionBaseState(session);
        const proposeArgs: Record<string, unknown> = {
          title,
          ops: opsList,
          ...(typeof args.plan === 'string' ? { plan: args.plan } : {}),
          ...(Array.isArray(args.requirements) ? { requirements: args.requirements } : {}),
        };
        const out = await dispatchTool(baseState, 'propose', proposeArgs, evaluate);
        let payload: Record<string, unknown> = {};
        try { payload = JSON.parse(out.content) as Record<string, unknown>; } catch { /* plain text */ }
        if (out.isError) {
          return toolRefusal({
            code: 'PROPOSAL_CREATE_FAILED',
            message: typeof payload.error === 'string' ? payload.error : out.content,
            details: { atomic: true, applied: false, rolledBack: true },
          });
        }
        const proposalId = String(payload.proposal ?? '');
        const stored = out.state.doc.proposals?.find(p => p.id === proposalId);
        if (!stored) {
          return toolRefusal({ code: 'PROPOSAL_CREATE_FAILED', message: 'Proposal was not recorded on document.' });
        }

        // Stage proposal in session memory only — live geometry, revisionOf(doc), and on-disk .bcad stay untouched.
        session.doc = out.state.doc;
        session.chatState = out.state;

        const approvalReason = agentMayNotAccept(stored, session.autonomyLevel);
        return toolOk({
          ok: true,
          proposalId: stored.id,
          proposalRevision: proposalRevisionOf(stored),
          baseRevision: revBefore,
          baseDocumentRevision: documentRevision(session.doc),
          status: stored.status,
          applied: false,
          summary: stored.summary,
          diff: payload.diff ?? {},
          change: payload.change ?? {},
          checks: (payload.checks as Record<string, unknown> | undefined) ?? stored.checks ?? null,
          brokenReferences: Array.isArray(payload.broken_references) ? payload.broken_references : [],
          risk: stored.risk,
          requiresApproval: approvalReason !== null,
          approvalReason,
        });
      }

      case 'proposal_preview': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `proposal_preview is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'proposal_preview', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const liveEvidenceRev = requirementEvidenceRevision(session.doc);
        const liveRev = revisionOf(session.doc);
        const targetId = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : null;

        if (!targetId) {
          const list = (session.doc.proposals ?? []).filter(p => args.all === true || p.status === 'open');
          return toolOk({
            ok: true,
            currentRevision: liveRev,
            proposals: list.map(p => {
              const reason = p.status === 'open' ? agentMayNotAccept(p, session.autonomyLevel) : null;
              return {
                proposalId: p.id,
                title: p.title,
                status: p.status,
                stale: proposalIsStale(p, liveEvidenceRev),
                summary: p.summary,
                opsCount: p.ops.length,
                risk: p.risk,
                checks: p.checks ?? null,
                requiresApproval: reason !== null,
                approvalReason: reason,
                ...(p.status === 'open' ? { proposalRevision: proposalRevisionOf(p) } : {}),
              };
            }),
          });
        }

        // Enforce file-scope sandbox BEFORE any evaluation or rendering when render.out is requested.
        const renderOpts = isRecord(args.render) ? args.render : null;
        let safeRenderOut: string | null = null;
        if (renderOpts && typeof renderOpts.out === 'string' && renderOpts.out.trim()) {
          safeRenderOut = scopePath(session, renderOpts.out.trim());
        }

        const proposal = session.doc.proposals?.find(p => p.id === targetId);
        if (!proposal) {
          return toolRefusal({
            code: 'PROPOSAL_NOT_FOUND',
            message: `No proposal "${targetId}" in active document.`,
            details: { proposalId: targetId },
          });
        }

        const stale = proposalIsStale(proposal, liveEvidenceRev);
        const approvalReason = proposal.status === 'open' ? agentMayNotAccept(proposal, session.autonomyLevel) : null;
        if (proposal.status !== 'open' || stale) {
          return toolOk({
            ok: true,
            proposalId: proposal.id,
            status: proposal.status,
            stale,
            baseRevision: proposal.base,
            currentRevision: liveRev,
            summary: proposal.summary,
            diff: {},
            change: {},
            checks: proposal.checks ?? null,
            brokenReferences: [],
            risk: proposal.risk,
            requiresApproval: approvalReason !== null,
            approvalReason,
            bodyCount: 0,
            volumeMm3: null,
            render: null,
          });
        }

        const baseState = makeSessionBaseState(session);
        const preview = await previewProposal(baseState, targetId, evaluate);
        if ('error' in preview) {
          return toolRefusal({
            code: 'PROPOSAL_PREVIEW_FAILED',
            message: preview.error,
            details: { proposalId: targetId },
          });
        }

        const diff = treeDiff(session.doc, preview.doc);
        const change = changeOf(factsOf(session.doc, baseState.bodies), factsOf(preview.doc, preview.bodies));
        const refs = await verifyReferences(preview.doc, preview.bodies, evaluate);
        const brokenReferences = [
          ...refs.problems.map(pr => ({
            where: pr.where,
            name: pr.name,
            ...(pr.candidates.length ? { could_be: pr.candidates } : { gone: true }),
          })),
          ...refs.changes.map(ch => ({ where: ch.where, name: ch.was, now: ch.now })),
        ];

        let checks: Record<string, unknown> | null = (proposal.checks as unknown as Record<string, unknown> | undefined) ?? null;
        if (session.doc.requirements?.length || preview.doc.requirements?.length) {
          const beforeCheck = await checkSpec(session.doc, baseState.bodies, evaluate);
          const afterCheck = await checkSpec(preview.doc, preview.bodies, evaluate);
          const flipped = [...afterCheck.outcomes].filter(
            ([reqId, o]) => (beforeCheck.outcomes.get(reqId)?.status ?? 'unknown') !== o.status,
          );
          checks = {
            before: { pass: beforeCheck.summary.pass, fail: beforeCheck.summary.fail, unknown: beforeCheck.summary.unknown },
            after: { pass: afterCheck.summary.pass, fail: afterCheck.summary.fail, unknown: afterCheck.summary.unknown },
            newly_failing: flipped.filter(([, o]) => o.status === 'fail').map(([reqId]) => reqId),
            newly_passing: flipped.filter(([, o]) => o.status === 'pass').map(([reqId]) => reqId),
          };
        }

        const stats = summarizeBodiesVolume(preview.bodies);
        let renderSummary: Record<string, unknown> | null = null;
        let inlineImages: Array<{ data: string; mimeType?: string }> | undefined;
        if (renderOpts && preview.bodies.length > 0) {
          const rendered = await renderViews(preview.doc, preview.bodies, evaluate, {
            ...(Array.isArray(renderOpts.highlight)
              ? { highlight: renderOpts.highlight.filter((x): x is string => typeof x === 'string') }
              : {}),
            ...(typeof renderOpts.labels === 'string' && ['none', 'faces', 'edges', 'both'].includes(renderOpts.labels)
              ? { labels: renderOpts.labels as 'none' | 'faces' | 'edges' | 'both' }
              : {}),
          });
          if (typeof rendered === 'string') {
            return toolRefusal({ code: 'RENDER_FAILED', message: rendered, details: { proposalId: targetId } });
          }
          const pngBytes = Buffer.from(rendered.image, 'base64');
          const savedRenderPath = safeRenderOut ? writeAtomicBytes(safeRenderOut, pngBytes).path : null;
          const includeInline = !savedRenderPath || renderOpts.includeInline === true;
          renderSummary = {
            imageSha256: rendered.imageSha256,
            bytes: pngBytes.byteLength,
            out: savedRenderPath,
            views: rendered.views,
          };
          if (includeInline) {
            inlineImages = [{ data: rendered.image, mimeType: 'image/png' }];
          }
        }

        const payload = {
          ok: true,
          proposalId: proposal.id,
          status: proposal.status,
          stale: false,
          baseRevision: proposal.base,
          currentRevision: liveRev,
          summary: proposal.summary,
          diff,
          change,
          checks,
          brokenReferences,
          risk: proposal.risk,
          requiresApproval: approvalReason !== null,
          approvalReason,
          bodyCount: stats.bodyCount,
          volumeMm3: stats.volumeMm3,
          render: renderSummary,
        };
        return toolOk(payload, inlineImages ? { textSummary: payload, images: inlineImages } : undefined);
      }

      case 'proposal_commit': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `proposal_commit is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'proposal_commit', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const targetId = typeof args.id === 'string' ? args.id.trim() : '';
        if (!targetId) {
          return toolRefusal({ code: 'VALUE', message: 'proposal_commit requires a non-empty string "id".' });
        }
        const revBefore = revisionOf(session.doc);
        const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
        if (revRefusal) {
          return toolRefusal({
            ...revRefusal,
            details: { ...(revRefusal.details ?? {}), proposalId: targetId, atomic: true, applied: false, rolledBack: true },
          });
        }

        const proposal = session.doc.proposals?.find(p => p.id === targetId);
        if (!proposal) {
          return toolRefusal({
            code: 'PROPOSAL_NOT_FOUND',
            message: `No proposal "${targetId}" in active document.`,
            details: { proposalId: targetId, atomic: true, applied: false },
          });
        }
        if (proposal.status !== 'open') {
          return toolRefusal({
            code: 'PROPOSAL_NOT_OPEN',
            message: `Proposal "${targetId}" is already ${proposal.status}.`,
            details: { proposalId: targetId, status: proposal.status, atomic: true, applied: false },
          });
        }

        const baseState = makeSessionBaseState(session);
        const approved = args.approved === true;
        const stale = proposalIsStale(proposal, requirementEvidenceRevision(session.doc));
        if (stale) {
          if (args.rebase !== true) {
            return toolRefusal({
              code: 'STALE_PROPOSAL',
              message: `Proposal "${targetId}" is stale because the live document changed after staging. Rebase it with rebase: true (or create a fresh proposal) and inspect proposal_preview before committing.`,
              details: {
                proposalId: targetId,
                stale: true,
                baseRevision: proposal.base,
                currentRevision: revBefore,
                atomic: true,
                applied: false,
                rolledBack: true,
              },
            });
          }
          const rebased = await rebaseProposal(
            baseState,
            targetId,
            evaluate,
            { agent: approved ? 'user' : 'mcp' },
          );
          if ('error' in rebased) {
            return toolRefusal({
              code: 'REBASE_FAILED',
              message: rebased.error,
              details: { proposalId: targetId, stale: true, atomic: true, applied: false, rolledBack: true },
            });
          }
          // Rebase refreshes proposal metadata in memory only; live geometry stays untouched until explicit commit.
          session.doc = rebased.state.doc;
          session.chatState = rebased.state;
          const updated = rebased.state.doc.proposals!.find(p => p.id === targetId)!;
          const rebasedApproval = agentMayNotAccept(updated, session.autonomyLevel);
          return toolOk({
            ok: true,
            proposalId: targetId,
            accepted: false,
            rebased: true,
            revisionBefore: revBefore,
            revisionAfter: revBefore,
            digest: digestOf(session.doc),
            diff: rebased.made.diff,
            change: rebased.made.change,
            checks: updated.checks ?? null,
            brokenReferences: rebased.made.broken,
            risk: updated.risk,
            requiresApproval: rebasedApproval !== null,
            approvalReason: rebasedApproval,
            savedPath: session.docPath,
          });
        }

        const approvalReason = agentMayNotAccept(proposal, session.autonomyLevel);
        if (approvalReason !== null && !approved) {
          return toolRefusal({
            code: 'APPROVAL_REQUIRED',
            message: approvalReason,
            details: {
              proposalId: targetId,
              autonomyLevel: session.autonomyLevel,
              risk: proposal.risk,
              atomic: true,
              applied: false,
              rolledBack: true,
            },
          });
        }

        const leaveOut = Array.isArray(args.leaveOut)
          ? args.leaveOut.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];
        const accepted = await acceptProposal(baseState, targetId, evaluate, {
          by: { agent: approved ? 'user' : 'mcp' },
          ...(leaveOut.length ? { leaveOut } : {}),
        });
        if ('error' in accepted) {
          return toolRefusal({
            code: accepted.stale ? 'STALE_PROPOSAL' : 'PROPOSAL_COMMIT_FAILED',
            message: accepted.error,
            details: { proposalId: targetId, stale: Boolean(accepted.stale), atomic: true, applied: false, rolledBack: true },
          });
        }

        const finalized = commitSessionDoc(session, accepted.state.doc, { bodies: accepted.state.bodies });
        const stats = summarizeBodiesVolume(finalized.bodies);
        return toolOk({
          ok: true,
          proposalId: targetId,
          accepted: true,
          rebased: false,
          revisionBefore: revBefore,
          revisionAfter: finalized.revision,
          digest: finalized.digest,
          bodyCount: stats.bodyCount,
          volumeMm3: stats.volumeMm3,
          leftOut: accepted.leftOut,
          savedPath: finalized.path,
        });
      }

      case 'proposal_discard': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `proposal_discard is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'proposal_discard', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const targetId = typeof args.id === 'string' ? args.id.trim() : '';
        if (!targetId) {
          return toolRefusal({ code: 'VALUE', message: 'proposal_discard requires a non-empty string "id".' });
        }
        const note = typeof args.note === 'string' ? args.note : undefined;
        const discarded = rejectProposal(session.doc, targetId, note, 'mcp');
        if ('error' in discarded) {
          return toolRefusal({
            code: 'PROPOSAL_DISCARD_FAILED',
            message: discarded.error,
            details: { proposalId: targetId, atomic: true, applied: false },
          });
        }
        // Record rejection in session memory only — live geometry, revisionOf(doc), and on-disk .bcad stay untouched.
        session.doc = discarded;
        session.chatState = { ...session.chatState, doc: discarded };
        return toolOk({
          ok: true,
          proposalId: targetId,
          status: 'rejected',
          discarded: true,
          revision: revisionOf(session.doc),
        });
      }

      case 'checkpoint_create': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `checkpoint_create is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'checkpoint_create', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const cpName = typeof args.name === 'string' ? args.name.trim() : '';
        if (!cpName || cpName === 'current' || cpName === '__proto__' || cpName === 'constructor' || cpName === 'prototype') {
          return toolRefusal({
            code: 'VALUE',
            message: 'checkpoint_create requires a valid non-empty name (cannot be "current" or a reserved prototype key).',
          });
        }
        const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
        if (revRefusal) return toolRefusal(revRefusal);

        const existingKeys = Object.keys(session.tx.checkpoints).filter(k => k !== cpName);
        const kept = existingKeys.slice(-(MAX_SESSION_CHECKPOINTS - 1));
        const nextCheckpoints = Object.create(null) as Record<string, StudioDoc>;
        for (const k of kept) nextCheckpoints[k] = session.tx.checkpoints[k];
        nextCheckpoints[cpName] = session.doc;
        session.tx = { ...session.tx, checkpoints: nextCheckpoints };

        return toolOk({
          ok: true,
          name: cpName,
          revision: revisionOf(session.doc),
          documentRevision: documentRevision(session.doc),
          featureCount: session.doc.nodes.length,
          checkpoints: Object.keys(session.tx.checkpoints),
        });
      }

      case 'checkpoint_diff': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `checkpoint_diff is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'checkpoint_diff', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const fromName = typeof args.from === 'string' && args.from.trim() ? args.from.trim() : 'current';
        const toName = typeof args.to === 'string' && args.to.trim() ? args.to.trim() : 'current';
        const resolveCp = (label: string): StudioDoc | undefined => {
          if (label === 'current') return session.doc;
          return Object.prototype.hasOwnProperty.call(session.tx.checkpoints, label)
            ? session.tx.checkpoints[label]
            : undefined;
        };
        const fromDoc = resolveCp(fromName);
        const toDoc = resolveCp(toName);
        if (!fromDoc || !toDoc) {
          const missing = !fromDoc ? fromName : toName;
          return toolRefusal({
            code: 'CHECKPOINT_NOT_FOUND',
            message: `No checkpoint "${missing}". Available: ${Object.keys(session.tx.checkpoints).join(', ') || 'none'}.`,
            details: { missing, checkpoints: Object.keys(session.tx.checkpoints) },
          });
        }
        const fromEv = evaluateDoc(fromDoc, 0, 8, false);
        const toEv = evaluateDoc(toDoc, 0, 8, false);
        const diff = treeDiff(fromDoc, toDoc);
        const change = changeOf(
          factsOf(fromDoc, fromEv.ok ? fromEv.bodies : []),
          factsOf(toDoc, toEv.ok ? toEv.bodies : []),
        );
        return toolOk({
          ok: true,
          from: fromName,
          to: toName,
          fromRevision: revisionOf(fromDoc),
          toRevision: revisionOf(toDoc),
          empty: isEmptyDiff(diff),
          diff,
          change,
        });
      }

      case 'checkpoint_restore': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `checkpoint_restore is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'checkpoint_restore', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const cpName = typeof args.name === 'string' ? args.name.trim() : '';
        if (!cpName) {
          return toolRefusal({ code: 'VALUE', message: 'checkpoint_restore requires a non-empty checkpoint "name".' });
        }
        const targetDoc = Object.prototype.hasOwnProperty.call(session.tx.checkpoints, cpName)
          ? session.tx.checkpoints[cpName]
          : undefined;
        if (!targetDoc) {
          return toolRefusal({
            code: 'CHECKPOINT_NOT_FOUND',
            message: `No checkpoint "${cpName}". Available: ${Object.keys(session.tx.checkpoints).join(', ') || 'none'}.`,
            details: { name: cpName, checkpoints: Object.keys(session.tx.checkpoints) },
          });
        }
        const revBefore = revisionOf(session.doc);
        const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
        if (revRefusal) {
          return toolRefusal({
            ...revRefusal,
            details: { ...(revRefusal.details ?? {}), name: cpName, atomic: true, applied: false },
          });
        }
        const dryRun = args.dryRun === true;
        const diff = treeDiff(session.doc, targetDoc);
        if (dryRun) {
          return toolOk({
            ok: true,
            name: cpName,
            dryRun: true,
            restored: false,
            revisionBefore: revBefore,
            revisionAfter: revBefore,
            digest: digestOf(session.doc),
            diff,
            savedPath: session.docPath,
          });
        }
        const finalized = commitSessionDoc(session, targetDoc);
        return toolOk({
          ok: true,
          name: cpName,
          dryRun: false,
          restored: true,
          revisionBefore: revBefore,
          revisionAfter: finalized.revision,
          digest: finalized.digest,
          diff,
          savedPath: finalized.path,
        });
      }

      case 'robot_sequence_declare': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `robot_sequence_declare is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'robot_sequence_declare', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        const revBefore = revisionOf(session.doc);
        const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND', 'base');
        if (revRefusal) {
          return toolRefusal({
            ...revRefusal,
            details: { ...(revRefusal.details ?? {}), atomic: true, applied: false },
          });
        }
        const seqInput = args.sequence as CooperativeTaskSequence;
        const declared = declareCooperativeSequence(session.doc, seqInput);
        if (!declared.ok) {
          return toolRefusal({
            code: declared.refusal.code,
            message: declared.refusal.message,
            details: {
              ...(declared.refusal.stepId ? { stepId: declared.refusal.stepId } : {}),
              ...(declared.refusal.details ?? {}),
              atomic: true,
              applied: false,
            },
          });
        }
        const finalized = commitSessionDoc(session, declared.doc);
        const robotsUsed = [...new Set(declared.sequence.steps.map(s => s.robot))];
        return toolOk({
          ok: true,
          sequenceId: declared.sequence.id,
          stepCount: declared.sequence.steps.length,
          robots: robotsUsed,
          revisionBefore: revBefore,
          revisionAfter: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'robot_sequence_verify': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `robot_sequence_verify is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'robot_sequence_verify', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        let targetSeq: CooperativeTaskSequence | undefined;
        if (isRecord(args.sequence)) {
          targetSeq = args.sequence as unknown as CooperativeTaskSequence;
        } else if (typeof args.sequenceId === 'string' && args.sequenceId.trim()) {
          const wanted = args.sequenceId.trim();
          const stored = readRobot(session.doc.robot).cooperativeSequences ?? [];
          targetSeq = stored.find(s => s.id === wanted);
          if (!targetSeq) {
            return toolRefusal({
              code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.SEQUENCE_NOT_FOUND,
              message: `No cooperative sequence "${wanted}" in active document (available: ${stored.map(s => s.id).join(', ') || 'none'}).`,
              details: { sequenceId: wanted, available: stored.map(s => s.id) },
            });
          }
        } else {
          return toolRefusal({
            code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
            message: 'robot_sequence_verify requires either `sequence` or `sequenceId`.',
          });
        }
        if (!isRecord(args.workcell)) {
          return toolRefusal({
            code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
            message: 'robot_sequence_verify requires a `workcell` object with `robots`.',
          });
        }
        const workcell = args.workcell as unknown as CooperativeWorkcellSpec;
        const report = verifyCooperativeSequence(targetSeq, workcell, {
          ...(typeof args.samplesPerStep === 'number' ? { samplesPerStep: args.samplesPerStep } : {}),
          ...(typeof args.handoffConsistencyTolMm === 'number'
            ? { handoffConsistencyTolMm: args.handoffConsistencyTolMm }
            : {}),
          ...(args.allowConcurrentIndependentSteps === true ? { allowConcurrentIndependentSteps: true } : {}),
        });
        if (report.status === 'REFUSED' && report.refusal) {
          return toolRefusal({
            code: report.refusal.code,
            message: report.refusal.message,
            details: {
              ...(report.refusal.stepId ? { stepId: report.refusal.stepId } : {}),
              ...(report.refusal.details ?? {}),
            },
          });
        }
        return toolOk(report as unknown as Record<string, unknown>);
      }

      case 'run_command_script': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const revRefusal = checkExpectedRevision(scope.doc, args.expectedRevision, 'COMMAND', scope.part);
        if (revRefusal) return toolRefusal(revRefusal);

        const dryRun = args.dryRun === true;
        const result = runCommandScript(args.script, {
          initialDoc: scope.doc,
          registry: cadCommandRegistry,
          dryRun,
        });
        if (!result.ok) {
          return toolRefusal(result.refusal ?? { code: 'COMMAND_SCRIPT_FAILED', message: 'Command script failed.' });
        }

        const wrote: string[] = [];
        if (!dryRun) {
          for (const art of result.artifacts) {
            if (art.out) {
              const safeOut = scopePath(session, art.out);
              if (art.text !== undefined) {
                wrote.push(writeAtomicBytes(safeOut, art.text).path);
              } else if (art.bytesBase64 !== undefined) {
                wrote.push(writeAtomicBytes(safeOut, Buffer.from(art.bytesBase64, 'base64')).path);
              }
            }
          }
          const nextRoot = applyScopedPartDoc(session.doc, scope.part, result.doc);
          const finalized = commitSessionDoc(session, nextRoot);
          return toolOk({
            ok: true,
            dryRun: false,
            rolledBack: false,
            totalSteps: result.totalSteps,
            completedSteps: result.completedSteps,
            revisionBefore: result.revisionBefore,
            revisionAfter: finalized.revision,
            digest: finalized.digest,
            bodyCount: result.bodyCount,
            volumeMm3: result.volumeMm3,
            wrote,
            steps: result.steps.map(s => ({
              stepIndex: s.stepIndex,
              id: s.id,
              ...(s.label ? { label: s.label } : {}),
              ok: s.ok,
              historyDelta: s.historyDelta,
              addedFeatureIds: s.addedFeatureIds,
              bodyCount: s.bodyCount,
              volumeMm3: s.volumeMm3,
              ...(s.receipt ? { receipt: s.receipt } : {}),
              warnings: s.warnings,
            })),
            savedPath: finalized.path,
          });
        }

        return toolOk({
          ok: true,
          dryRun: true,
          rolledBack: false,
          totalSteps: result.totalSteps,
          completedSteps: result.completedSteps,
          revisionBefore: result.revisionBefore,
          revisionAfter: result.revisionAfter,
          digest: digestOf(session.doc),
          bodyCount: result.bodyCount,
          volumeMm3: result.volumeMm3,
          wrote,
          steps: result.steps.map(s => ({
            stepIndex: s.stepIndex,
            id: s.id,
            ...(s.label ? { label: s.label } : {}),
            ok: s.ok,
            historyDelta: s.historyDelta,
            addedFeatureIds: s.addedFeatureIds,
            bodyCount: s.bodyCount,
            volumeMm3: s.volumeMm3,
            ...(s.receipt ? { receipt: s.receipt } : {}),
            warnings: s.warnings,
          })),
          savedPath: session.docPath,
        });
      }

      case 'export_command_script': {
        const target = await resolveTargetDoc(session, args.path);
        const includeStep: ExportCommandScriptOptions['includeExportStep'] = isRecord(args.includeExportStep)
          ? {
              ...(typeof args.includeExportStep.name === 'string' ? { name: args.includeExportStep.name } : {}),
              ...(typeof args.includeExportStep.out === 'string' ? { out: args.includeExportStep.out } : {}),
              ...(args.includeExportStep.schema === 'ap214' || args.includeExportStep.schema === 'ap242'
                ? { schema: args.includeExportStep.schema as 'ap214' | 'ap242' }
                : {}),
            }
          : undefined;
        const opts: ExportCommandScriptOptions = {
          ...(typeof args.name === 'string' && args.name.trim() ? { name: args.name.trim() } : {}),
          ...(includeStep ? { includeExportStep: includeStep } : {}),
        };
        const exported = exportDocumentToCommandScript(target.doc, opts);
        const text = `${JSON.stringify(exported.script, null, 2)}\n`;
        let savedPath: string | null = null;
        if (typeof args.out === 'string' && args.out.trim()) {
          const safeOut = scopePath(session, args.out);
          savedPath = writeAtomicBytes(safeOut, text).path;
        }
        const includeInline = !savedPath || args.includeInline === true;
        return toolOk({
          ok: true,
          schema: COMMAND_SCRIPT_SCHEMA,
          schemaVersion: exported.script.schemaVersion,
          commandCount: exported.script.commands.length,
          bytes: Buffer.byteLength(text, 'utf8'),
          out: savedPath,
          unsupportedNodes: exported.unsupportedNodes,
          warnings: exported.warnings,
          ...(includeInline ? { script: exported.script } : {}),
        });
      }

      case 'render_job_start': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const labels =
          typeof args.labels === 'string' && ['none', 'faces', 'edges', 'both'].includes(args.labels)
            ? (args.labels as 'none' | 'faces' | 'edges' | 'both')
            : 'faces';
        const highlight = Array.isArray(args.highlight)
          ? args.highlight.filter((x): x is string => typeof x === 'string')
          : undefined;
        const job = startRenderJob(scope.doc, {
          ...(session.renderJobDir ? { jobDir: session.renderJobDir } : {}),
          labels,
          ...(highlight ? { highlight } : {}),
        });
        return toolOk({
          ok: true,
          jobId: job.jobId,
          status: job.status,
          progress: job.progress,
          backend: job.backend,
          fallbackActive: job.fallbackActive,
          rendererCapability: job.rendererCapability,
          docRevision: job.docRevision,
          createdAt: job.createdAt,
        });
      }

      case 'render_job_status': {
        const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
        if (!jobId) return toolRefusal({ code: 'VALUE', message: 'render_job_status requires a non-empty "jobId".' });
        const waitMs = typeof args.waitMs === 'number' && Number.isFinite(args.waitMs) ? args.waitMs : 0;
        let job;
        try {
          job = await getRenderJobStatus(jobId, {
            ...(session.renderJobDir ? { jobDir: session.renderJobDir } : {}),
            waitMs,
          });
        } catch (err) {
          return toolRefusal(toCliRefusal(err, 'INVALID_JOB_ID'));
        }
        if (!job) {
          return toolRefusal({ code: 'JOB_NOT_FOUND', message: `Render job "${jobId}" not found.` });
        }
        return toolOk({
          ok: true,
          jobId: job.jobId,
          status: job.status,
          progress: job.progress,
          backend: job.backend,
          fallbackActive: job.fallbackActive,
          rendererCapability: job.rendererCapability,
          docRevision: job.docRevision,
          elapsedMs: job.elapsedMs,
          bytes: job.bytes,
          sha256: job.sha256,
          error: job.error,
        });
      }

      case 'render_job_cancel': {
        const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
        if (!jobId) return toolRefusal({ code: 'VALUE', message: 'render_job_cancel requires a non-empty "jobId".' });
        let job;
        try {
          job = cancelRenderJob(jobId, {
            ...(session.renderJobDir ? { jobDir: session.renderJobDir } : {}),
          });
        } catch (err) {
          return toolRefusal(toCliRefusal(err, 'INVALID_JOB_ID'));
        }
        if (!job) {
          return toolRefusal({ code: 'JOB_NOT_FOUND', message: `Render job "${jobId}" not found.` });
        }
        return toolOk({
          ok: true,
          jobId: job.jobId,
          status: job.status,
          backend: job.backend,
          fallbackActive: job.fallbackActive,
        });
      }

      case 'render_job_export': {
        const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
        if (!jobId) return toolRefusal({ code: 'VALUE', message: 'render_job_export requires a non-empty "jobId".' });
        const safeOut = typeof args.out === 'string' && args.out.trim() ? scopePath(session, args.out) : undefined;
        let exported;
        try {
          exported = exportRenderJobPng(jobId, {
            ...(session.renderJobDir ? { jobDir: session.renderJobDir } : {}),
            ...(safeOut ? { out: safeOut } : {}),
            ...(args.includeInline === true ? { includeInline: true } : {}),
          });
        } catch (err) {
          return toolRefusal(toCliRefusal(err, 'INVALID_JOB_ID'));
        }
        if (!exported.ok) {
          return toolRefusal({ code: exported.code, message: exported.message });
        }
        return toolOk({ ...exported });
      }

      case 'view_pick': {
        const scope = resolvePartScope(session.doc, args.part);
        if ('refusal' in scope) return toolRefusal(scope.refusal);
        const origin = readOptionalVec3(args.origin, 'origin');
        const direction = readOptionalVec3(args.direction, 'direction');
        const pickRes = pickViewRay(scope.doc, {
          ...(origin ? { origin } : {}),
          ...(direction ? { direction } : {}),
          ...(typeof args.view === 'string' ? { view: args.view as ViewPickPreset } : {}),
          ...(isRecord(args.camera) ? { camera: args.camera as unknown as ViewPickCustomCamera } : {}),
          ...(typeof args.u === 'number' ? { u: args.u } : {}),
          ...(typeof args.v === 'number' ? { v: args.v } : {}),
          ...(typeof args.bodyIndex === 'number' ? { bodyIndex: args.bodyIndex } : {}),
        });
        if (!pickRes.ok) {
          return toolRefusal(pickRes.refusal);
        }
        return toolOk({ ...pickRes });
      }

      case 'skill_reference': {
        const topicRaw = typeof args.topic === 'string' ? args.topic.trim() : '';
        if (!topicRaw || topicRaw.toLowerCase() === 'index') {
          return toolOk({
            ok: true,
            mode: 'index',
            skills: listDomainSkills().map(s => ({
              topic: s.topic,
              title: s.title,
              summary: s.summary,
              tags: [...s.tags],
            })),
            indexMarkdown: readMasterSkillIndex(),
          });
        }
        const loaded = readDomainSkill(topicRaw);
        if (!loaded.ok) return toolRefusal(loaded.refusal);
        return toolOk({
          ok: true,
          mode: 'topic',
          topic: loaded.meta.topic,
          title: loaded.meta.title,
          summary: loaded.meta.summary,
          tags: [...loaded.meta.tags],
          markdown: loaded.markdown,
        });
      }

      case 'batch': {
        if (session.inBatch) {
          return toolRefusal({
            code: 'NESTED_BATCH_REFUSED',
            message: 'Nested `batch` tool calls are not allowed.',
          });
        }
        if (!Array.isArray(args.steps) || args.steps.length === 0) {
          return toolRefusal({
            code: 'VALUE',
            message: '`batch` requires a non-empty `steps` array.',
          });
        }
        if (args.steps.length > 64) {
          return toolRefusal({
            code: 'VALUE',
            message: '`batch` supports at most 64 steps per atomic transaction.',
          });
        }
        const revRefusal = checkExpectedRevision(session.doc, args.expectedRevision, 'COMMAND');
        if (revRefusal) return toolRefusal(revRefusal);

        const prevDoc = structuredClone(session.doc);
        const prevDocPath = session.docPath;
        const prevChatState = makeChatState(prevDoc, [...session.chatState.bodies]);
        const revisionBefore = revisionOf(prevDoc);
        const stepResults: Array<Record<string, unknown>> = [];

        session.inBatch = true;
        try {
          for (let i = 0; i < args.steps.length; i++) {
            const rawStep = args.steps[i];
            if (!isRecord(rawStep) || typeof rawStep.tool !== 'string' || !rawStep.tool.trim()) {
              throw new CliRefusalError({
                code: 'VALUE',
                message: `batch step[${i}] must be an object with a non-empty string "tool".`,
                details: { failedStepIndex: i },
              });
            }
            const stepTool = rawStep.tool.trim();
            const stepId = typeof rawStep.id === 'string' ? rawStep.id : undefined;
            if (stepTool === 'batch') {
              throw new CliRefusalError({
                code: 'NESTED_BATCH_REFUSED',
                message: `batch step[${i}] cannot invoke nested "batch".`,
                details: { failedStepIndex: i },
              });
            }
            const stepArgs = rawStep.arguments === undefined ? {} : rawStep.arguments;
            const stepSpec = STRUCTURED_MCP_TOOLS.find(t => t.name === stepTool);
            const stepPluginSpec = !stepSpec
              ? discoverPluginMcpTools(BUILTIN_TOOL_NAMES, session.localPlugins.values()).find(
                  pt => pt.name === stepTool,
                )
              : undefined;
            const paramValidation = validateToolArguments(
              stepTool,
              (stepSpec?.inputSchema ?? stepPluginSpec?.inputSchema) as Readonly<Record<string, unknown>> | undefined,
              stepArgs,
              session.paramCheck,
            );
            if (!paramValidation.ok) {
              session.doc = prevDoc;
              session.docPath = prevDocPath;
              session.chatState = prevChatState;
              const structuredFail = {
                ok: false,
                committed: false,
                rolledBack: true,
                totalSteps: args.steps.length,
                completedCount: i,
                failedStepIndex: i,
                ...(stepId ? { failedStepId: stepId } : {}),
                failedTool: stepTool,
                revisionBefore,
                revisionAfter: revisionBefore,
                steps: stepResults,
                refusal: {
                  code: 'BATCH_ROLLED_BACK',
                  message: `Batch rolled back at step[${i}] ("${stepTool}"): ${paramValidation.warnings[0] ?? 'invalid parameters'}`,
                  details: {
                    failedStepIndex: i,
                    failedTool: stepTool,
                    issues: paramValidation.issues,
                  },
                },
              };
              return {
                content: [{ type: 'text', text: JSON.stringify(structuredFail) }],
                structuredContent: structuredFail,
                isError: true,
              };
            }

            const res = await handleToolCall(session, stepTool, stepArgs);
            if (res.isError) {
              // Full atomic rollback: restore exact pre-batch session doc, path, and chat state
              session.doc = prevDoc;
              session.docPath = prevDocPath;
              session.chatState = prevChatState;
              const failedPayload = res.structuredContent as { refusal?: CliRefusal } | undefined;
              const causeMessage = failedPayload?.refusal?.message ?? `Step "${stepTool}" returned an error.`;
              const structuredFail = {
                ok: false,
                committed: false,
                rolledBack: true,
                totalSteps: args.steps.length,
                completedCount: i,
                failedStepIndex: i,
                ...(stepId ? { failedStepId: stepId } : {}),
                failedTool: stepTool,
                revisionBefore,
                revisionAfter: revisionBefore,
                steps: stepResults,
                refusal: {
                  code: 'BATCH_ROLLED_BACK',
                  message: `Batch rolled back at step[${i}] ("${stepTool}"): ${causeMessage}`,
                  details: {
                    failedStepIndex: i,
                    failedTool: stepTool,
                    cause: failedPayload?.refusal ?? null,
                  },
                },
              };
              return {
                content: [{ type: 'text', text: JSON.stringify(structuredFail) }],
                structuredContent: structuredFail,
                isError: true,
              };
            }
            stepResults.push({
              index: i,
              ...(stepId ? { id: stepId } : {}),
              tool: stepTool,
              ok: true,
              result: res.structuredContent,
            });
          }
        } catch (batchErr) {
          session.doc = prevDoc;
          session.docPath = prevDocPath;
          session.chatState = prevChatState;
          const cause = toCliRefusal(batchErr, 'BATCH_STEP_ERROR');
          const structuredFail = {
            ok: false,
            committed: false,
            rolledBack: true,
            totalSteps: args.steps.length,
            completedCount: stepResults.length,
            failedStepIndex: stepResults.length,
            failedTool: null,
            revisionBefore,
            revisionAfter: revisionBefore,
            steps: stepResults,
            refusal: {
              code: 'BATCH_ROLLED_BACK',
              message: `Batch rolled back: ${cause.message}`,
              details: { cause },
            },
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(structuredFail) }],
            structuredContent: structuredFail,
            isError: true,
          };
        } finally {
          session.inBatch = false;
        }

        // All steps succeeded -> persist atomically once if a document path is bound
        const finalCommitted = commitSessionDoc(session, session.doc, {
          docPath: session.docPath,
          persist: Boolean(session.docPath),
        });
        return toolOk({
          ok: true,
          committed: true,
          rolledBack: false,
          totalSteps: args.steps.length,
          completedCount: stepResults.length,
          failedStepIndex: null,
          failedTool: null,
          revisionBefore,
          revisionAfter: finalCommitted.revision,
          ...(finalCommitted.saved ? { saved: finalCommitted.saved } : {}),
          steps: stepResults,
        });
      }

      case 'inspect_design_forms': {
        const target = await resolveTargetDoc(session, args.path);
        const formId = typeof args.formId === 'string' && args.formId.trim() ? args.formId.trim() : undefined;
        const feature = typeof args.feature === 'number' || typeof args.feature === 'string'
          ? args.feature
          : undefined;
        const forms = listDesignForms(target.doc, {
          ...(formId ? { formId } : {}),
          ...(feature !== undefined ? { feature } : {}),
        });
        return toolOk({
          ok: true,
          revision: revisionOf(target.doc),
          digest: digestOf(target.doc),
          count: forms.length,
          forms,
        });
      }

      case 'apply_design_form': {
        const formId = typeof args.formId === 'string' ? args.formId.trim() : '';
        if (!formId) {
          return toolRefusal({ code: 'VALUE', message: 'apply_design_form requires a non-empty `formId`.' });
        }
        if (!args.values || typeof args.values !== 'object' || Array.isArray(args.values)) {
          return toolRefusal({ code: 'VALUE', message: 'apply_design_form requires a `values` object.' });
        }
        const feature = typeof args.feature === 'number' || typeof args.feature === 'string'
          ? args.feature
          : undefined;
        const applied = applyDesignForm(
          session.doc,
          formId,
          args.values as Readonly<Record<string, unknown>>,
          {
            ...(feature !== undefined ? { feature } : {}),
            ...(typeof args.validateTopology === 'boolean' ? { validateTopology: args.validateTopology } : {}),
            evaluate: true,
          },
        );
        if (!applied.ok) {
          return toolRefusal({
            code: applied.code,
            message: applied.message,
            details: { formId, issues: applied.issues },
          });
        }
        const finalized = commitSessionDoc(session, applied.doc);
        return toolOk({
          ok: true,
          formId: applied.formId,
          revision: finalized.revision,
          digest: finalized.digest,
          appliedFields: applied.appliedFields,
          changedParameters: applied.changedParameters,
          parameters: { ...(applied.doc.parameters ?? {}) },
          ...(applied.activeConfigurationId ? { activeConfigurationId: applied.activeConfigurationId } : {}),
          ...(applied.updatedFeatureId ? { updatedFeatureId: applied.updatedFeatureId } : {}),
          values: applied.values,
          visibility: applied.visibility,
          bodyCount: applied.bodyCount ?? finalized.bodies.length,
          savedPath: finalized.path,
        });
      }

      case 'export_variants': {
        const outDirRaw = typeof args.outDir === 'string' ? args.outDir.trim() : '';
        if (!outDirRaw) {
          return toolRefusal({ code: 'VALUE', message: 'export_variants requires a non-empty `outDir`.' });
        }
        const safeOutDir = scopePath(session, outDirRaw);
        const target = await resolveTargetDoc(session, args.path);
        const rawFormats = Array.isArray(args.formats)
          ? args.formats.filter((x): x is string => typeof x === 'string')
          : undefined;
        const formats = parseVariantExportFormats(rawFormats);
        let rowIds: string[] | undefined;
        if (args.rowIds !== undefined) {
          if (!Array.isArray(args.rowIds)) {
            return toolRefusal({
              code: 'VALUE',
              message: 'export_variants `rowIds` must be an array of non-empty configuration selectors.',
            });
          }
          rowIds = args.rowIds
            .filter((x): x is string => typeof x === 'string')
            .map(s => s.trim())
            .filter(Boolean);
          if (rowIds.length === 0) {
            return toolRefusal({
              code: 'VALUE',
              message: 'export_variants `rowIds` must contain at least one non-empty configuration selector.',
            });
          }
        }
        let verifyMode: 'refuse' | 'warn' | undefined;
        if (args.verifyMode !== undefined) {
          if (args.verifyMode !== 'warn' && args.verifyMode !== 'refuse') {
            return toolRefusal({
              code: 'VALUE',
              message: `export_variants \`verifyMode\` must be "refuse" or "warn" (got ${JSON.stringify(args.verifyMode)}).`,
            });
          }
          verifyMode = args.verifyMode;
        }
        if (args.quality !== undefined && (typeof args.quality !== 'number' || !Number.isInteger(args.quality) || args.quality < 1 || args.quality > 64)) {
          return toolRefusal({
            code: 'VALUE',
            message: `export_variants \`quality\` must be an integer in [1, 64] (got ${JSON.stringify(args.quality)}).`,
          });
        }
        const manifest = await exportVariants(target.doc, {
          outDir: safeOutDir,
          formats,
          ...(rowIds ? { rowIds } : {}),
          ...(typeof args.filter === 'string' && args.filter.trim() ? { filter: args.filter.trim() } : {}),
          ...(typeof args.template === 'string' && args.template.trim() ? { template: args.template.trim() } : {}),
          ...(typeof args.design === 'string' && args.design.trim() ? { design: args.design.trim() } : {}),
          ...(typeof args.failFast === 'boolean' ? { failFast: args.failFast } : {}),
          ...(typeof args.verify === 'boolean' ? { verify: args.verify } : {}),
          ...(verifyMode ? { verifyMode } : {}),
          ...(typeof args.quality === 'number' ? { quality: args.quality } : {}),
        });
        return toolOk({ ok: manifest.allPassed, ...manifest });
      }

      case 'get_physical_overrides': {
        const target = await resolveTargetDoc(session, args.path);
        const overrides = listPhysicalOverrides(target.doc);
        const includeReport = args.includeReport !== false;
        let report: ReturnType<typeof computeAssemblyPhysicalReport> | undefined;
        if (includeReport) {
          const evalRes = evaluateDoc(target.doc, 0, 8, false);
          if (!evalRes.ok) {
            return toolRefusal({
              code: evalRes.error.code ?? 'EVALUATION_FAILED',
              message: evalRes.error.detail || evalRes.error.title,
            });
          }
          report = computeAssemblyPhysicalReport(target.doc, evalRes.bodies);
        }
        return toolOk({
          ok: true,
          overrides,
          ...(report ? { report } : {}),
        });
      }

      case 'set_physical_override': {
        const targetKind = args.targetKind;
        const targetId = typeof args.targetId === 'string' ? args.targetId.trim() : '';
        if ((targetKind !== 'body' && targetKind !== 'instance') || !targetId) {
          return toolRefusal({
            code: 'INPUT_TARGET',
            message: 'set_physical_override requires targetKind ("body" | "instance") and non-empty targetId.',
          });
        }
        const clearPhysical = args.clearPhysical === true || args.physicalOverride === null;
        const clearCollision = args.clearCollision === true || args.collisionOverride === null;
        const hasPhysicalSet = !clearPhysical && args.physicalOverride !== undefined;
        const hasCollisionSet = !clearCollision && args.collisionOverride !== undefined;
        if (!clearPhysical && !clearCollision && !hasPhysicalSet && !hasCollisionSet) {
          return toolRefusal({
            code: 'VALUE',
            message: 'set_physical_override requires at least one of physicalOverride, collisionOverride, clearPhysical, or clearCollision.',
          });
        }
        let nextDoc = session.doc;
        if (targetKind === 'body') {
          if (clearPhysical) nextDoc = clearBodyPhysicalOverride(nextDoc, targetId);
          else if (hasPhysicalSet) nextDoc = setBodyPhysicalOverride(nextDoc, targetId, args.physicalOverride as PhysicalOverride);
          if (clearCollision) nextDoc = clearBodyCollisionOverride(nextDoc, targetId);
          else if (hasCollisionSet) nextDoc = setBodyCollisionOverride(nextDoc, targetId, args.collisionOverride as CollisionOverride);
        } else {
          if (clearPhysical) nextDoc = clearInstancePhysicalOverride(nextDoc, targetId);
          else if (hasPhysicalSet) nextDoc = setInstancePhysicalOverride(nextDoc, targetId, args.physicalOverride as PhysicalOverride);
          if (clearCollision) nextDoc = clearInstanceCollisionOverride(nextDoc, targetId);
          else if (hasCollisionSet) nextDoc = setInstanceCollisionOverride(nextDoc, targetId, args.collisionOverride as CollisionOverride);
        }
        const finalized = commitSessionDoc(session, nextDoc);
        return toolOk({
          ok: true,
          targetKind,
          targetId,
          revision: finalized.revision,
          digest: finalized.digest,
          overrides: listPhysicalOverrides(nextDoc),
          savedPath: finalized.path,
        });
      }

      case 'contact.enable_sets': {
        const res = cadCommandRegistry.execute({ doc: session.doc }, 'contact.enable_sets', args);
        if (!res.ok) {
          return toolRefusal({ code: res.refusal.code, message: res.refusal.message, details: res.refusal.details });
        }
        const finalized = commitSessionDoc(session, res.doc);
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          ...(res.receipt ?? {}),
          savedPath: finalized.path,
        });
      }

      case 'contact.add_pair': {
        const res = cadCommandRegistry.execute({ doc: session.doc }, 'contact.add_pair', args);
        if (!res.ok) {
          return toolRefusal({ code: res.refusal.code, message: res.refusal.message, details: res.refusal.details });
        }
        const finalized = commitSessionDoc(session, res.doc);
        return toolOk({
          ok: true,
          revision: finalized.revision,
          digest: finalized.digest,
          ...(res.receipt ?? {}),
          savedPath: finalized.path,
        });
      }

      case 'contact.list': {
        const target = await resolveTargetDoc(session, args.path);
        const res = cadCommandRegistry.execute({ doc: target.doc }, 'contact.list', {});
        if (!res.ok) {
          return toolRefusal({ code: res.refusal.code, message: res.refusal.message, details: res.refusal.details });
        }
        return toolOk({
          ok: true,
          revision: revisionOf(target.doc),
          digest: digestOf(target.doc),
          ...(res.receipt ?? {}),
        });
      }

      case 'insert_linked_design': {
        let sourceDoc: StudioDoc | undefined;
        let resolvedSourcePath = typeof args.sourcePath === 'string' && args.sourcePath.trim() ? args.sourcePath.trim() : undefined;
        if (resolvedSourcePath) {
          const safePath = scopePath(session, resolvedSourcePath);
          const loaded = await loadBcadDocument(safePath);
          if (!loaded.ok) return toolRefusal(loaded.refusal);
          sourceDoc = loaded.doc;
          resolvedSourcePath = args.sourcePath as string;
        } else if (isRecord(args.doc)) {
          sourceDoc = args.doc as unknown as StudioDoc;
        }
        const inserted = insertLinkedDesign(session.doc, {
          ...(sourceDoc ? { doc: sourceDoc } : {}),
          ...(typeof args.sourceId === 'string' ? { sourceId: args.sourceId } : {}),
          ...(resolvedSourcePath ? { sourcePath: resolvedSourcePath } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.rev === 'string' ? { rev: args.rev } : {}),
          ...(typeof args.configurationRowId === 'string' ? { configurationRowId: args.configurationRowId } : {}),
          ...(typeof args.configurationId === 'string' ? { configurationId: args.configurationId } : {}),
          ...(isRecord(args.parameterOverrides) ? { parameterOverrides: args.parameterOverrides as Record<string, number> } : {}),
          ...(Array.isArray(args.position) && args.position.length === 3 ? { position: args.position as [number, number, number] } : {}),
          ...(Array.isArray(args.rotation) && args.rotation.length === 3 ? { rotation: args.rotation as [number, number, number] } : {}),
          ...(typeof args.grounded === 'boolean' ? { grounded: args.grounded } : {}),
          ...(args.frameIsolation === 'shared' || args.frameIsolation === 'local-only' ? { frameIsolation: args.frameIsolation } : {}),
        });
        const finalized = commitSessionDoc(session, inserted.doc);
        return toolOk({
          ok: true,
          occurrenceId: inserted.occurrenceId,
          sourceId: inserted.sourceId,
          sourceDigest: inserted.sourceDigest,
          ...(inserted.configurationRowId ? { configurationRowId: inserted.configurationRowId } : {}),
          ...(inserted.configurationId ? { configurationId: inserted.configurationId } : {}),
          ...(inserted.partNumber ? { partNumber: inserted.partNumber } : {}),
          problems: inserted.problems,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'set_occurrence_configuration': {
        const occurrenceId = typeof args.occurrenceId === 'string' ? args.occurrenceId.trim() : '';
        if (!occurrenceId) {
          return toolRefusal({ code: 'INPUT_TARGET', message: 'set_occurrence_configuration requires a non-empty occurrenceId.' });
        }
        const updated = setOccurrenceConfiguration(session.doc, occurrenceId, {
          ...(args.configurationRowId !== undefined ? { configurationRowId: args.configurationRowId as string | null } : {}),
          ...(args.configurationId !== undefined ? { configurationId: args.configurationId as string | null } : {}),
          ...(args.parameterOverrides !== undefined ? { parameterOverrides: args.parameterOverrides as Record<string, number> | null } : {}),
        });
        const finalized = commitSessionDoc(session, updated.doc);
        return toolOk({
          ok: true,
          occurrenceId: updated.occurrenceId,
          ...(updated.configurationRowId ? { configurationRowId: updated.configurationRowId } : {}),
          ...(updated.configurationId ? { configurationId: updated.configurationId } : {}),
          ...(updated.partNumber ? { partNumber: updated.partNumber } : {}),
          problems: updated.problems,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'relink_occurrence': {
        const occurrenceId = typeof args.occurrenceId === 'string' ? args.occurrenceId.trim() : '';
        if (!occurrenceId) {
          return toolRefusal({ code: 'INPUT_TARGET', message: 'relink_occurrence requires a non-empty occurrenceId.' });
        }
        let replacementDoc: StudioDoc | undefined;
        const sourcePath = typeof args.sourcePath === 'string' && args.sourcePath.trim() ? args.sourcePath.trim() : undefined;
        if (sourcePath) {
          const safePath = scopePath(session, sourcePath);
          const loaded = await loadBcadDocument(safePath);
          if (!loaded.ok) return toolRefusal(loaded.refusal);
          replacementDoc = loaded.doc;
        } else if (isRecord(args.doc)) {
          replacementDoc = args.doc as unknown as StudioDoc;
        }
        if (!replacementDoc) {
          return toolRefusal({ code: 'RELINK_INVALID', message: 'relink_occurrence requires either sourcePath or doc.' });
        }
        const relinked = relinkOccurrence(session.doc, occurrenceId, {
          doc: replacementDoc,
          ...(typeof args.sourceId === 'string' ? { sourceId: args.sourceId } : {}),
          ...(sourcePath ? { sourcePath } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.rev === 'string' ? { rev: args.rev } : {}),
          ...(args.configurationRowId !== undefined ? { configurationRowId: args.configurationRowId as string | null } : {}),
          ...(args.configurationId !== undefined ? { configurationId: args.configurationId as string | null } : {}),
          ...(args.parameterOverrides !== undefined ? { parameterOverrides: args.parameterOverrides as Record<string, number> | null } : {}),
        });
        const finalized = commitSessionDoc(session, relinked.doc);
        return toolOk({
          ok: true,
          occurrenceId: relinked.occurrenceId,
          ...(relinked.oldSourceId ? { oldSourceId: relinked.oldSourceId } : {}),
          newSourceId: relinked.newSourceId,
          timelineOrderPreserved: relinked.timelineOrderPreserved,
          retargetedCounts: relinked.retargetedCounts,
          relinkDiagnostics: relinked.relinkDiagnostics,
          problems: relinked.problems,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }

      case 'refresh_linked_designs': {
        const refreshSources: RefreshLinkedDesignSource[] = [];
        if (Array.isArray(args.sources) && args.sources.length > 0) {
          for (const entry of args.sources) {
            if (!isRecord(entry)) {
              return toolRefusal({ code: 'LINKED_DESIGN_INVALID', message: 'refresh_linked_designs sources entries must be objects.' });
            }
            const sourcePath = typeof entry.sourcePath === 'string' && entry.sourcePath.trim() ? entry.sourcePath.trim() : undefined;
            let loadedDoc: StudioDoc | undefined;
            if (isRecord(entry.doc)) {
              loadedDoc = entry.doc as unknown as StudioDoc;
            } else if (sourcePath) {
              const safePath = scopePath(session, sourcePath);
              const loaded = await loadBcadDocument(safePath);
              if (!loaded.ok) return toolRefusal(loaded.refusal);
              loadedDoc = loaded.doc;
            } else if (typeof entry.sourceId === 'string' && session.doc.linkedDesigns?.[entry.sourceId]?.sourcePath) {
              const defPath = session.doc.linkedDesigns[entry.sourceId].sourcePath!;
              const safePath = scopePath(session, defPath);
              const loaded = await loadBcadDocument(safePath);
              if (!loaded.ok) return toolRefusal(loaded.refusal);
              loadedDoc = loaded.doc;
            }
            if (!loadedDoc) {
              return toolRefusal({ code: 'LINKED_DESIGN_INVALID', message: 'Each refresh_linked_designs source requires doc or a readable sourcePath.' });
            }
            refreshSources.push({
              ...(typeof entry.sourceId === 'string' ? { sourceId: entry.sourceId } : {}),
              ...(sourcePath ? { sourcePath } : {}),
              doc: loadedDoc,
              ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
              ...(typeof entry.rev === 'string' ? { rev: entry.rev } : {}),
            });
          }
        } else {
          for (const def of Object.values(session.doc.linkedDesigns ?? {})) {
            if (!def.sourcePath) continue;
            const safePath = scopePath(session, def.sourcePath);
            const loaded = await loadBcadDocument(safePath);
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            refreshSources.push({ sourceId: def.id, sourcePath: def.sourcePath, doc: loaded.doc });
          }
        }
        const refreshed = refreshLinkedDesigns(session.doc, refreshSources);
        const finalized = commitSessionDoc(session, refreshed.doc);
        return toolOk({
          ok: true,
          refreshedDesignIds: refreshed.refreshedDesignIds,
          updatedOccurrences: refreshed.updatedOccurrences,
          relinkDiagnostics: refreshed.relinkDiagnostics,
          problems: refreshed.problems,
          revision: finalized.revision,
          digest: finalized.digest,
          savedPath: finalized.path,
        });
      }
      case 'save_with_cache': {
        const rawMode = args.cache;
        if (!isValidCacheSaveMode(rawMode)) {
          return toolRefusal({
            code: 'VALUE',
            message: `save_with_cache \`cache\` must be "embedded", "store", or "none" (got ${JSON.stringify(rawMode)}).`,
          });
        }
        const rawOut = typeof args.out === 'string' && args.out.trim() ? args.out.trim() : session.docPath;
        if (!rawOut) {
          return toolRefusal({
            code: 'INPUT_PATH',
            message: 'save_with_cache requires `out` when the session has no active docPath.',
          });
        }
        const safeOut = scopePath(session, rawOut);
        const fmt = args.containerFormat === undefined ? 'bcadpack' : args.containerFormat;
        if (fmt !== 'bcadpack' && fmt !== 'zip') {
          return toolRefusal({ code: 'VALUE', message: `containerFormat must be "bcadpack" or "zip" (got ${JSON.stringify(fmt)}).` });
        }
        const cacheDir = rawMode === 'store' || args.cacheDir !== undefined
          ? resolveSessionCacheDir(session, args.cacheDir)
          : undefined;
        const store = rawMode === 'store' && cacheDir ? new FileSystemTrustedCacheStore(cacheDir) : undefined;
        const trustIdentity = typeof args.buildCommitSha === 'string' && args.buildCommitSha.trim()
          ? { buildCommitSha: args.buildCommitSha.trim() }
          : undefined;
        const saved = fmt === 'zip'
          ? await saveDesignContainerZipWithTrustedCache(session.doc, { cache: rawMode as CacheSaveMode, cacheStore: store, trustIdentity })
          : await saveStudioFileWithTrustedCache(session.doc, { cache: rawMode as CacheSaveMode, cacheStore: store, trustIdentity });
        const written = writeAtomicBytes(safeOut, saved.bytes);
        return toolOk({
          ok: true,
          out: written.path,
          fileSha256: written.sha256,
          bytes: written.bytes,
          cacheMode: saved.cacheMode,
          containerFormat: saved.containerFormat,
          cachedBodyCount: saved.cachedBodyCount,
          adoptable: saved.adoptable,
          ...(saved.nonAdoptableReason ? { nonAdoptableReason: saved.nonAdoptableReason } : {}),
          trustKey: saved.trustKey,
          pluginEntries: saved.pluginEntries,
        });
      }

      case 'inspect_trusted_cache': {
        const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
        if (!rawPath) {
          return toolRefusal({ code: 'INPUT_PATH', message: 'inspect_trusted_cache requires a non-empty `path`.' });
        }
        const safePath = scopePath(session, rawPath);
        if (!existsSync(safePath)) {
          return toolRefusal({ code: 'DOCUMENT_NOT_FOUND', message: `Document file does not exist: ${rawPath}` });
        }
        const buf = readFileSync(safePath);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        const cacheDir = resolveSessionCacheDir(session, args.cacheDir);
        const store = new FileSystemTrustedCacheStore(cacheDir);
        const trustIdentity = typeof args.buildCommitSha === 'string' && args.buildCommitSha.trim()
          ? { buildCommitSha: args.buildCommitSha.trim() }
          : undefined;
        const opened = await openDesignContainerWithTrustedCache(bytes, { cacheStore: store, trustIdentity });
        if (!opened.ok) {
          return toolRefusal({ code: 'INVALID_DOCUMENT', message: opened.error });
        }
        return toolOk({
          ok: true,
          path: safePath,
          adopted: opened.state.adopted,
          cacheSource: opened.state.cacheSource,
          ...(opened.state.fallbackReason ? { fallbackReason: opened.state.fallbackReason } : {}),
          evaluatedFeatures: opened.state.evaluatedFeatures,
          reusedFeatures: opened.state.reusedFeatures,
          stepReparsedCount: opened.state.stepReparsedCount,
          outputCount: opened.state.outputs.length,
          trustKey: opened.state.trustKey,
          pluginEntries: opened.pluginEntries,
        });
      }

      case 'plugin_namespace_data': {
        const action = args.action;
        if (action !== 'list' && action !== 'get' && action !== 'set' && action !== 'delete') {
          return toolRefusal({ code: 'VALUE', message: 'plugin_namespace_data `action` must be list | get | set | delete.' });
        }
        if (action === 'list') {
          const pid = typeof args.pluginId === 'string' && args.pluginId.trim() ? args.pluginId.trim() : undefined;
          return toolOk({
            ok: true,
            action,
            entries: listPluginNamespaceEntries(session.doc, pid),
            revision: revisionOf(session.doc),
          });
        }
        const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : '';
        const relativePath = typeof args.relativePath === 'string' ? args.relativePath.trim() : '';
        if (!pluginId || !relativePath) {
          return toolRefusal({ code: 'VALUE', message: `plugin_namespace_data action "${action}" requires non-empty pluginId and relativePath.` });
        }
        if (action === 'get') {
          const entry = getPluginNamespaceEntry(session.doc, pluginId, relativePath);
          if (!entry) {
            return toolRefusal({ code: 'NOT_FOUND', message: `Plugin namespace entry plugins/${pluginId}/${relativePath} not found.` });
          }
          return toolOk({
            ok: true,
            action,
            entry: {
              pluginId: entry.pluginId,
              relativePath: entry.relativePath,
              fullPath: entry.fullPath,
              byteLength: entry.bytes.byteLength,
              sha256: entry.sha256,
              base64: Buffer.from(entry.bytes).toString('base64'),
            },
            revision: revisionOf(session.doc),
          });
        }
        if (action === 'set') {
          const hasText = typeof args.text === 'string';
          const hasBase64 = typeof args.base64 === 'string';
          if (hasText === hasBase64) {
            return toolRefusal({ code: 'VALUE', message: 'plugin_namespace_data action "set" requires exactly one of `text` or `base64`.' });
          }
          let payload: string | Uint8Array;
          if (hasText) {
            const text = args.text as string;
            const byteLen = Buffer.byteLength(text, 'utf8');
            if (byteLen > MAX_MCP_PLUGIN_ENTRY_BYTES) {
              return toolRefusal({
                code: 'VALUE',
                message: `plugin_namespace_data text payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes (got ${byteLen}).`,
              });
            }
            payload = text;
          } else {
            const decoded = decodeStrictPluginBase64(args.base64 as string);
            if (!(decoded instanceof Uint8Array)) {
              return toolRefusal({ code: 'VALUE', message: decoded.error });
            }
            payload = decoded;
          }
          const nextDoc = setPluginNamespaceEntry(session.doc, pluginId, relativePath, payload);
          const finalized = commitSessionDoc(session, nextDoc);
          return toolOk({
            ok: true,
            action,
            entries: listPluginNamespaceEntries(nextDoc, pluginId),
            revision: finalized.revision,
            savedPath: finalized.path,
          });
        }
        const nextDoc = deletePluginNamespaceEntry(session.doc, pluginId, relativePath);
        const finalized = commitSessionDoc(session, nextDoc);
        return toolOk({
          ok: true,
          action,
          entries: listPluginNamespaceEntries(nextDoc, pluginId),
          revision: finalized.revision,
          savedPath: finalized.path,
        });
      }
      case 'compare_bodies': {
        if (args.pathA !== undefined && (typeof args.pathA !== 'string' || !args.pathA.trim())) {
          return toolRefusal({ code: 'VALUE', message: 'compare_bodies `pathA` must be a non-empty string when provided.' });
        }
        if (args.pathB !== undefined && (typeof args.pathB !== 'string' || !args.pathB.trim())) {
          return toolRefusal({ code: 'VALUE', message: 'compare_bodies `pathB` must be a non-empty string when provided.' });
        }
        if (args.bodyA !== undefined && (typeof args.bodyA !== 'string' || !args.bodyA.trim())) {
          return toolRefusal({ code: 'VALUE', message: 'compare_bodies `bodyA` must be a non-empty string when provided.' });
        }
        if (args.bodyB !== undefined && (typeof args.bodyB !== 'string' || !args.bodyB.trim())) {
          return toolRefusal({ code: 'VALUE', message: 'compare_bodies `bodyB` must be a non-empty string when provided.' });
        }
        const pathARaw = typeof args.pathA === 'string' ? args.pathA.trim() : undefined;
        const pathBRaw = typeof args.pathB === 'string' ? args.pathB.trim() : undefined;
        const bodyA = typeof args.bodyA === 'string' ? args.bodyA.trim() : undefined;
        const bodyB = typeof args.bodyB === 'string' ? args.bodyB.trim() : undefined;
        if (!pathARaw && !pathBRaw && !bodyA && !bodyB) {
          return toolRefusal({
            code: 'VALUE',
            message: 'compare_bodies requires at least one file path (pathA/pathB) or distinct body selectors (bodyA/bodyB) within the active session.',
          });
        }
        for (const [k, v] of [
          ['tolerance', args.tolerance],
          ['spacing', args.spacing],
          ['maxPoints', args.maxPoints],
          ['segmentsPerQuarter', args.segmentsPerQuarter],
          ['clusterRadiusFactor', args.clusterRadiusFactor],
        ] as const) {
          if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
            return toolRefusal({ code: 'VALUE', message: `compare_bodies \`${k}\` must be a finite number.` });
          }
        }
        if (args.measureRegionVolume !== undefined && typeof args.measureRegionVolume !== 'boolean') {
          return toolRefusal({ code: 'VALUE', message: 'compare_bodies `measureRegionVolume` must be a boolean.' });
        }
        const safePathA = pathARaw ? scopePath(session, pathARaw) : undefined;
        const safePathB = pathBRaw ? scopePath(session, pathBRaw) : undefined;
        const sourceA = safePathA
          ? await loadBodyFromFile(safePathA, bodyA)
          : resolveBodyFromDoc(session.doc, bodyA, 'session', session.docPath);
        const sourceB = safePathB
          ? await loadBodyFromFile(safePathB, bodyB)
          : resolveBodyFromDoc(session.doc, bodyB, 'session', session.docPath);
        const report = runBodyComparison(sourceA, sourceB, {
          ...(args.tolerance !== undefined ? { tolerance: args.tolerance as number } : {}),
          ...(args.spacing !== undefined ? { spacing: args.spacing as number } : {}),
          ...(args.maxPoints !== undefined ? { maxPoints: args.maxPoints as number } : {}),
          ...(args.segmentsPerQuarter !== undefined ? { segmentsPerQuarter: args.segmentsPerQuarter as number } : {}),
          ...(args.measureRegionVolume !== undefined ? { measureRegionVolume: args.measureRegionVolume as boolean } : {}),
          ...(args.clusterRadiusFactor !== undefined ? { clusterRadiusFactor: args.clusterRadiusFactor as number } : {}),
        });
        return toolOk({ ok: true, ...report });
      }
      case 'plugin_inspect': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'plugin_inspect requires `path` (string).' });
        }
        const safePath = scopePath(session, args.path);
        try {
          const loaded = loadWasmPluginArchiveFromPath(safePath);
          const inspection = await inspectWasmPluginArchive(loaded.archiveBytes);
          return toolOk({
            pluginId: inspection.pluginId,
            pluginVersion: inspection.pluginVersion,
            name: inspection.name,
            approvalHash: inspection.approvalHash,
            archiveHash: inspection.archiveHash,
            requestedPermissions: inspection.requestedPermissions,
            requestedBudget: inspection.requestedBudget,
            uiSlots: inspection.uiSlots,
            wasmSummary: inspection.wasmSummary,
          });
        } catch (err) {
          if (err instanceof WasmPluginError) {
            return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
          }
          throw err;
        }
      }
      case 'plugin_install': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'plugin_install requires `path` (string).' });
        }
        const safePath = scopePath(session, args.path);
        const dryRun = args.dryRun === true || args.dry_run === true;
        const hasApproval = args.approvalHash !== undefined || args.archiveHash !== undefined;
        if (hasApproval && (typeof args.approvalHash !== 'string' || !args.approvalHash.trim() || typeof args.archiveHash !== 'string' || !args.archiveHash.trim())) {
          return toolRefusal({
            code: 'VALUE',
            message: 'plugin_install requires BOTH non-empty `approvalHash` and `archiveHash` to approve a plugin.',
          });
        }
        try {
          const loaded = loadWasmPluginArchiveFromPath(safePath);
          const res = await session.wasmPluginStore.install(loaded.archiveBytes, {
            dryRun,
            ...(hasApproval
              ? {
                  approve: {
                    approvalHash: String(args.approvalHash).trim(),
                    archiveHash: String(args.archiveHash).trim(),
                  },
                }
              : {}),
            ...(Array.isArray(args.grantedCommandGroups)
              ? { grantedCommandGroups: args.grantedCommandGroups.filter((g): g is string => typeof g === 'string') }
              : {}),
            ...(Array.isArray(args.grantedDirs)
              ? { grantedDirs: args.grantedDirs.filter((d): d is string => typeof d === 'string') }
              : {}),
          });
          if (res.installed) {
            session.wasmPluginPaths.set(res.inspection.pluginId, safePath);
          }
          return toolOk({
            dryRun: res.dryRun,
            installed: res.installed,
            approved: res.approved,
            pluginId: res.inspection.pluginId,
            approvalHash: res.inspection.approvalHash,
            archiveHash: res.inspection.archiveHash,
            grantedCommandGroups: res.record?.grantedCommandGroups ?? [],
            uiSlots: res.inspection.uiSlots,
          });
        } catch (err) {
          if (err instanceof WasmPluginError) {
            return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
          }
          throw err;
        }
      }
      case 'plugin_run': {
        if (typeof args.pluginId !== 'string' || !args.pluginId.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'plugin_run requires `pluginId` (string).' });
        }
        if (typeof args.entryId !== 'string' || !args.entryId.trim()) {
          return toolRefusal({ code: 'VALUE', message: 'plugin_run requires `entryId` (string).' });
        }
        const pluginId = args.pluginId.trim();
        const entryId = args.entryId.trim();
        const rawTargetPath = typeof args.path === 'string' && args.path.trim()
          ? scopePath(session, args.path)
          : session.wasmPluginPaths.get(pluginId);
        if (!rawTargetPath) {
          return toolRefusal({
            code: 'approval_required',
            message: `Plugin "${pluginId}" is not installed in this session (install with explicit approvalHash + archiveHash first).`,
          });
        }
        let loaded: ReturnType<typeof loadWasmPluginArchiveFromPath>;
        try {
          loaded = loadWasmPluginArchiveFromPath(rawTargetPath);
        } catch (err) {
          if (err instanceof WasmPluginError) {
            return toolRefusal({ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
          }
          throw err;
        }

        const record = session.wasmPluginStore.get(pluginId);
        const approvedDirs = record?.grantedDirs ?? [];
        const fileBaseDir = loaded.baseDir ?? session.workspaceDir;
        const readAllowedFile = createAllowedFileReader(fileBaseDir, approvedDirs, {
          resolveCandidate: (abs) => scopePath(session, abs),
        });

        const baseHistory = currentDoc(session.history) === session.doc
          ? session.history
          : createCommandStack(session.doc);

        const tx = await runWasmPluginTransaction(
          baseHistory,
          session.wasmPluginStore,
          {
            pluginId,
            entryId,
            ...(args.input && typeof args.input === 'object' && !Array.isArray(args.input)
              ? { input: args.input as Record<string, unknown> }
              : {}),
            archiveBytes: loaded.archiveBytes,
          },
          { ...(readAllowedFile ? { readAllowedFile } : {}) },
        );

        if (!tx.ok) {
          return toolRefusal({
            code: tx.error.code,
            message: tx.error.message,
            ...(tx.error.details ? { details: tx.error.details } : {}),
          });
        }

        if (tx.stack) {
          session.history = tx.stack;
        }
        const committed = commitSessionDoc(session, tx.doc, { bodies: tx.evaluation.bodies });
        return toolOk({
          pluginId,
          entryId,
          adopted: true,
          addedNodes: tx.addedNodes,
          modifiedNodes: tx.modifiedNodes,
          bodyCount: tx.bodyCount,
          undoDepth: stackDepth(session.history).undo,
          output: tx.execution.output,
          metrics: tx.execution.metrics,
          revision: committed.revision,
          savedPath: committed.path,
        });
      }
      case 'mesh_check': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: '`path` is required and must point to an .stl or .obj file.' });
        }
        const safePath = scopePath(session, args.path.trim());
        const report = checkMeshFile(safePath, {
          ...(typeof args.unit === 'string' ? { unit: args.unit } : {}),
          strict: args.strict === true,
        });
        return toolOk({ ok: true, ...report });
      }
      case 'mesh_repair': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: '`path` is required and must point to an .stl or .obj file.' });
        }
        if (typeof args.out !== 'string' || !args.out.trim()) {
          return toolRefusal({ code: 'VALUE', message: '`out` is required and must be a distinct output .stl or .obj file path.' });
        }
        const safeIn = scopePath(session, args.path.trim());
        const safeOut = scopePath(session, args.out.trim());
        let steps: MeshRepairSteps | undefined;
        if (isRecord(args.steps)) {
          const s = args.steps;
          steps = {
            ...(typeof s.weld === 'boolean' ? { weld: s.weld } : {}),
            ...(typeof s.degenerate === 'boolean' ? { degenerate: s.degenerate } : {}),
            ...(typeof s.fins === 'boolean' ? { fins: s.fins } : {}),
            ...(typeof s.orient === 'boolean' ? { orient: s.orient } : {}),
            ...(typeof s.fill === 'boolean'
              ? { fill: s.fill }
              : isRecord(s.fill)
                ? {
                    fill: {
                      ...(Array.isArray(s.fill.skip) ? { skip: s.fill.skip.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0) } : {}),
                      ...(typeof s.fill.coarseness === 'number' ? { coarseness: s.fill.coarseness } : {}),
                    },
                  }
                : {}),
            ...(s.floaters === false
              ? { floaters: false }
              : isRecord(s.floaters) && typeof s.floaters.minFraction === 'number'
                ? { floaters: { minFraction: s.floaters.minFraction } }
                : {}),
            ...(typeof s.weldDistance === 'number' ? { weldDistance: s.weldDistance } : {}),
          };
        }
        const report = repairMeshFileToPath(safeIn, safeOut, {
          ...(typeof args.unit === 'string' ? { unit: args.unit } : {}),
          strict: args.strict === true,
          ...(steps ? { steps } : {}),
        });
        return toolOk({ ok: true, ...report });
      }
      case 'mesh_quad_gate': {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          return toolRefusal({ code: 'VALUE', message: '`path` is required and must point to an .stl or .obj file.' });
        }
        const safeIn = scopePath(session, args.path.trim());
        const safeOut = typeof args.out === 'string' && args.out.trim()
          ? scopePath(session, args.out.trim())
          : undefined;
        const report = quadGateMeshFile(safeIn, {
          ...(typeof args.unit === 'string' ? { unit: args.unit } : {}),
          autoRepair: args.autoRepair === true,
          ...(safeOut ? { out: safeOut } : {}),
          ...(typeof args.weldDistance === 'number' ? { weldDistance: args.weldDistance } : {}),
          ...(typeof args.maxDihedralDeg === 'number' ? { maxDihedralDeg: args.maxDihedralDeg } : {}),
        });
        return toolOk({ ok: true, ...report });
      }
      case 'robot_continuum_query': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (!['fk', 'ik', 'interference', 'export_audit', 'export_mjcf'].includes(action)) {
          return toolRefusal({
            code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT,
            message: '`action` must be one of fk | ik | interference | export_audit | export_mjcf.',
          });
        }
        let continuumSpec: ContinuumMechanismSpec | undefined;
        if (isRecord(args.continuum)) {
          continuumSpec = args.continuum as unknown as ContinuumMechanismSpec;
        } else if (typeof args.docPath === 'string' && args.docPath.trim()) {
          const safeDoc = scopePath(session, args.docPath.trim());
          if (!existsSync(safeDoc)) {
            return toolRefusal({ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: `Document not found: ${args.docPath}` });
          }
          const parsed = JSON.parse(readFileSync(safeDoc, 'utf8')) as StudioDoc & { continuum?: ContinuumMechanismSpec };
          continuumSpec = parsed.robot?.continuum ?? parsed.continuum;
        } else {
          continuumSpec = session.doc.robot?.continuum;
        }
        if (!continuumSpec) {
          return toolRefusal({
            code: CONTINUUM_REFUSAL_CODES.INVALID_SPEC,
            message: 'No continuum mechanism found (pass `continuum`, `docPath`, or load a document with `robot.continuum`).',
          });
        }
        const poseInput: ContinuumPoseInput = {
          ...(isRecord(args.tensionsN) ? { tensionsN: args.tensionsN as Record<string, number> } : {}),
          ...(isRecord(args.displacementsMm) ? { displacementsMm: args.displacementsMm as Record<string, number> } : {}),
          ...(isRecord(args.spoolAnglesDeg) ? { spoolAnglesDeg: args.spoolAnglesDeg as Record<string, number> } : {}),
        };
        if (action === 'fk') {
          const fk = evaluateContinuumFk(continuumSpec, poseInput);
          if (!fk.ok) return toolRefusal({ code: fk.code, message: fk.message, details: { violations: fk.violations } });
          return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: fk });
        }
        if (action === 'ik') {
          if (!isRecord(args.target)) {
            return toolRefusal({ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: '`target` with `positionMm` is required for action="ik".' });
          }
          const ik = solveContinuumIk(continuumSpec, args.target as unknown as ContinuumIkTarget);
          if (!ik.ok) {
            return toolRefusal({
              code: ik.code,
              message: ik.message,
              details: {
                reached: false,
                bestPositionErrorMm: ik.bestPositionErrorMm,
                bestAngleErrorDeg: ik.bestAngleErrorDeg,
                violations: ik.violations,
              },
            });
          }
          return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: ik });
        }
        if (action === 'interference') {
          const obstacles = Array.isArray(args.obstacles) ? (args.obstacles as ContinuumObstacle[]) : [];
          const rep = checkContinuumInterference(continuumSpec, poseInput, obstacles);
          if (!rep.ok) return toolRefusal({ code: rep.code, message: rep.message, details: { violations: rep.violations } });
          return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: rep });
        }
        if (action === 'export_audit') {
          const fmtRaw = typeof args.format === 'string' ? args.format.trim().toLowerCase() : 'urdf';
          if (fmtRaw !== 'urdf' && fmtRaw !== 'mjcf' && fmtRaw !== 'sdf' && fmtRaw !== 'usd') {
            return toolRefusal({ code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: '`format` must be urdf | mjcf | sdf | usd.' });
          }
          const audit = auditContinuumExportHonesty(continuumSpec, fmtRaw);
          return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: audit });
        }
        const modelName = typeof args.modelName === 'string' && args.modelName.trim() ? args.modelName.trim() : 'continuum_robot';
        const mjcf = exportContinuumMjcf(continuumSpec, modelName);
        if (!mjcf.ok) return toolRefusal({ code: mjcf.code, message: mjcf.message, details: { violations: mjcf.violations } });
        return toolOk({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: mjcf });
      }
      case 'pcb_import': {
        let sourceText = typeof args.source === 'string' ? args.source : '';
        let inferredName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined;
        if (!sourceText.trim() && typeof args.path === 'string' && args.path.trim()) {
          const safePath = scopePath(session, args.path.trim());
          if (!existsSync(safePath)) {
            return toolRefusal({ code: PCB_REFUSAL_CODES.IMPORT_EMPTY_SOURCE, message: `KiCad PCB file not found: ${args.path}` });
          }
          sourceText = readFileSync(safePath, 'utf8');
          if (!inferredName) inferredName = args.path.trim();
        }
        const res = handlePcbLifecycleTool('pcb_import', {
          source: sourceText,
          ...(inferredName ? { name: inferredName } : {}),
        });
        if (!res.ok) return toolRefusal(res.refusal);
        let savedOut: string | undefined;
        if (typeof args.out === 'string' && args.out.trim() && 'doc' in res) {
          savedOut = scopePath(session, args.out.trim());
          writeAtomicBytes(savedOut, Buffer.from(JSON.stringify(res.doc, null, 2) + '\n', 'utf8'));
        }
        return toolOk({ ...res, ...(savedOut ? { out: savedOut } : {}) });
      }
      case 'pcb_fit_check': {
        let docObj: StudioDoc | undefined = isRecord(args.doc) ? (args.doc as unknown as StudioDoc) : undefined;
        if (!docObj && typeof args.docPath === 'string' && args.docPath.trim()) {
          const safeDocPath = scopePath(session, args.docPath.trim());
          if (!existsSync(safeDocPath)) {
            return toolRefusal({ code: PCB_REFUSAL_CODES.FIT_NO_PCB_DATA, message: `StudioDoc file not found: ${args.docPath}` });
          }
          const loaded = await loadBcadDocument(safeDocPath, { writeBackupOnMigrate: false });
          if (!loaded.ok) return toolRefusal(loaded.refusal);
          docObj = loaded.doc;
        }
        let fitSpecVal: unknown = args.fitSpec;
        if (fitSpecVal === undefined && typeof args.fitSpecPath === 'string' && args.fitSpecPath.trim()) {
          const safeSpecPath = scopePath(session, args.fitSpecPath.trim());
          if (!existsSync(safeSpecPath)) {
            return toolRefusal({ code: PCB_REFUSAL_CODES.FIT_INVALID_SPEC, message: `Fit spec file not found: ${args.fitSpecPath}` });
          }
          try {
            fitSpecVal = JSON.parse(readFileSync(safeSpecPath, 'utf8'));
          } catch (err) {
            return toolRefusal(toCliRefusal(err, PCB_REFUSAL_CODES.FIT_INVALID_SPEC));
          }
        }
        let manifestVal: unknown = args.manifest;
        if (manifestVal === undefined && typeof args.manifestPath === 'string' && args.manifestPath.trim()) {
          const safeManifestPath = scopePath(session, args.manifestPath.trim());
          if (!existsSync(safeManifestPath)) {
            return toolRefusal({ code: PCB_REFUSAL_CODES.FIT_INVALID_SPEC, message: `PCB manifest file not found: ${args.manifestPath}` });
          }
          try {
            manifestVal = JSON.parse(readFileSync(safeManifestPath, 'utf8'));
          } catch (err) {
            return toolRefusal(toCliRefusal(err, PCB_REFUSAL_CODES.FIT_INVALID_SPEC));
          }
        }
        const rootBodies: readonly BodyResult[] | undefined = Array.isArray(args.rootBodies)
          ? (args.rootBodies as BodyResult[])
          : undefined;
        const res = runPcbFitCheck({
          doc: docObj as StudioDoc,
          fitSpec: fitSpecVal,
          ...(manifestVal !== undefined ? { manifest: manifestVal } : {}),
          ...(args.evaluateBodies === true ? { evaluateBodies: true } : {}),
          ...(rootBodies ? { rootBodies } : {}),
        });
        if (!res.ok) return toolRefusal(res.refusal);
        let savedOut: string | undefined;
        if (typeof args.out === 'string' && args.out.trim()) {
          savedOut = scopePath(session, args.out.trim());
          writeAtomicBytes(savedOut, Buffer.from(JSON.stringify(res, null, 2) + '\n', 'utf8'));
        }
        return toolOk({ ...res, ...(savedOut ? { out: savedOut } : {}) });
      }
      case 'pcb_revision_diff': {
        let currentDocObj: StudioDoc | undefined = isRecord(args.currentDoc) ? (args.currentDoc as unknown as StudioDoc) : undefined;
        if (!currentDocObj && typeof args.currentPath === 'string' && args.currentPath.trim()) {
          const safeCur = scopePath(session, args.currentPath.trim());
          if (!existsSync(safeCur)) {
            return toolRefusal({ code: PCB_REFUSAL_CODES.REVISION_DIFF_FAILED, message: `Baseline StudioDoc file not found: ${args.currentPath}` });
          }
          const loadedCur = await loadBcadDocument(safeCur, { writeBackupOnMigrate: false });
          if (!loadedCur.ok) return toolRefusal(loadedCur.refusal);
          currentDocObj = loadedCur.doc;
        }
        let candidateDocObj: StudioDoc | undefined = isRecord(args.candidateDoc) ? (args.candidateDoc as unknown as StudioDoc) : undefined;
        if (!candidateDocObj && typeof args.candidatePath === 'string' && args.candidatePath.trim()) {
          const safeCand = scopePath(session, args.candidatePath.trim());
          if (!existsSync(safeCand)) {
            return toolRefusal({ code: PCB_REFUSAL_CODES.REVISION_DIFF_FAILED, message: `Candidate StudioDoc file not found: ${args.candidatePath}` });
          }
          const loadedCand = await loadBcadDocument(safeCand, { writeBackupOnMigrate: false });
          if (!loadedCand.ok) return toolRefusal(loadedCand.refusal);
          candidateDocObj = loadedCand.doc;
        }
        const res = handlePcbLifecycleTool('pcb_revision_diff', {
          currentDoc: currentDocObj,
          candidateDoc: candidateDocObj,
          ...(typeof args.currentRevision === 'string' ? { currentRevision: args.currentRevision } : {}),
          ...(typeof args.candidateRevision === 'string' ? { candidateRevision: args.candidateRevision } : {}),
          ...(typeof args.toleranceMM === 'number' ? { toleranceMM: args.toleranceMM } : {}),
        });
        if (!res.ok) return toolRefusal(res.refusal);
        let savedOut: string | undefined;
        if (typeof args.out === 'string' && args.out.trim()) {
          savedOut = scopePath(session, args.out.trim());
          writeAtomicBytes(savedOut, Buffer.from(JSON.stringify(res, null, 2) + '\n', 'utf8'));
        }
        return toolOk({ ...res, ...(savedOut ? { out: savedOut } : {}) });
      }
      case 'ticket_issue': {
        try {
          let targetDoc = session.doc;
          let targetDocPath = session.docPath;
          const usingExternalDoc = typeof args.docPath === 'string' && args.docPath.trim().length > 0;
          if (usingExternalDoc) {
            const safeDoc = scopePath(session, (args.docPath as string).trim());
            const loaded = await loadBcadDocument(safeDoc, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
            targetDocPath = safeDoc;
          }
          const safeStore =
            typeof args.storePath === 'string' && args.storePath.trim().length > 0
              ? scopePath(session, args.storePath.trim())
              : null;
          const safeTemplate =
            typeof args.templateOut === 'string' && args.templateOut.trim().length > 0
              ? scopePath(session, args.templateOut.trim())
              : null;
          const existingTickets = safeStore
            ? loadOperatorTicketStore(safeStore)
            : targetDoc.operatorTickets ?? [];

          const issued = runIssueOperatorTicket({
            doc: targetDoc,
            existingTickets,
            input: {
              ...(typeof args.id === 'string' ? { id: args.id } : {}),
              action: args.action as OperatorTicketActionKind,
              doc: targetDoc,
              ...(typeof args.partId === 'string' ? { partId: args.partId } : {}),
              ...(typeof args.instanceId === 'string' ? { instanceId: args.instanceId } : {}),
              measurementPoint: args.measurementPoint as string | OperatorMeasurementPoint,
              instruction: args.instruction as string,
              expected: args.expected as OperatorExpectedInput,
              ...(isRecord(args.operatingParams)
                ? { operatingParams: args.operatingParams as OperatorOperatingParams }
                : {}),
              ...(isRecord(args.safetyLimits)
                ? { safetyLimits: args.safetyLimits as Partial<OperatorSafetyLimits> }
                : {}),
              ...(typeof args.dueAt === 'string' ? { dueAt: args.dueAt } : {}),
              ...(typeof args.issuedAt === 'string' ? { issuedAt: args.issuedAt } : {}),
              ...(isRecord(args.issuedBy) ? { issuedBy: args.issuedBy as unknown as OperatorTicketActor } : {}),
              ...(isRecord(args.metadata)
                ? { metadata: args.metadata as Record<string, string | number | boolean> }
                : {}),
            },
          });

          let savedPath: string | null = null;
          let savedStorePath: string | null = null;
          let templatePath: string | null = null;

          if (safeTemplate) {
            templatePath = writeOperatorCollectionTemplate(safeTemplate, issued.ticket).path;
          }

          if (safeStore) {
            savedStorePath = saveOperatorTicketStore(safeStore, issued.nextTickets);
          } else if (issued.nextDoc) {
            if (usingExternalDoc && targetDocPath) {
              await saveBcadDocumentSafe(targetDocPath, issued.nextDoc);
              savedPath = targetDocPath;
            } else {
              if (session.docPath) {
                await saveBcadDocumentSafe(session.docPath, issued.nextDoc);
                savedPath = session.docPath;
              }
              session.doc = issued.nextDoc;
            }
          }

          return toolOk({
            ok: true,
            ticket: issued.ticket,
            template: issued.template,
            savedPath,
            storePath: savedStorePath,
            templatePath,
          });
        } catch (err) {
          return toolRefusal(toOperatorTicketRefusal(err));
        }
      }
      case 'ticket_list': {
        try {
          let targetDoc = session.doc;
          if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
            const safeDoc = scopePath(session, args.docPath.trim());
            const loaded = await loadBcadDocument(safeDoc, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
          }
          const safeStore =
            typeof args.storePath === 'string' && args.storePath.trim().length > 0
              ? scopePath(session, args.storePath.trim())
              : null;
          const tickets = safeStore ? loadOperatorTicketStore(safeStore) : targetDoc.operatorTickets ?? [];
          const res = runListOperatorTickets({
            tickets,
            currentDoc: targetDoc,
            ...(typeof args.status === 'string' ? { status: args.status as OperatorTicketStatus } : {}),
            ...(typeof args.effectiveStatus === 'string'
              ? { effectiveStatus: args.effectiveStatus as OperatorTicketStatus }
              : {}),
            ...(typeof args.action === 'string' ? { action: args.action as OperatorTicketActionKind } : {}),
            ...(typeof args.partId === 'string' ? { partId: args.partId } : {}),
            ...(typeof args.instanceId === 'string' ? { instanceId: args.instanceId } : {}),
            ...(typeof args.designRevision === 'string' ? { designRevision: args.designRevision } : {}),
            ...(typeof args.verdictStatus === 'string'
              ? { verdictStatus: args.verdictStatus as never }
              : {}),
            ...(args.overdueOnly === true ? { overdueOnly: true } : {}),
            ...(args.staleOnly === true ? { staleOnly: true } : {}),
            ...(typeof args.now === 'string' ? { now: args.now } : {}),
          });
          return toolOk({ ...res });
        } catch (err) {
          return toolRefusal(toOperatorTicketRefusal(err));
        }
      }
      case 'ticket_get': {
        try {
          let targetDoc = session.doc;
          if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
            const safeDoc = scopePath(session, args.docPath.trim());
            const loaded = await loadBcadDocument(safeDoc, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
          }
          const safeStore =
            typeof args.storePath === 'string' && args.storePath.trim().length > 0
              ? scopePath(session, args.storePath.trim())
              : null;
          const tickets = safeStore ? loadOperatorTicketStore(safeStore) : targetDoc.operatorTickets ?? [];
          const res = runGetOperatorTicket({
            tickets,
            ticketId: String(args.ticketId ?? ''),
            currentDoc: targetDoc,
            ...(typeof args.now === 'string' ? { now: args.now } : {}),
            ...(args.includeTemplate === true ? { includeTemplate: true } : {}),
          });
          return toolOk({ ...res });
        } catch (err) {
          return toolRefusal(toOperatorTicketRefusal(err));
        }
      }
      case 'ticket_collect': {
        try {
          let targetDoc = session.doc;
          let targetDocPath = session.docPath;
          const usingExternalDoc = typeof args.docPath === 'string' && args.docPath.trim().length > 0;
          if (usingExternalDoc) {
            const safeDoc = scopePath(session, (args.docPath as string).trim());
            const loaded = await loadBcadDocument(safeDoc, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
            targetDocPath = safeDoc;
          }
          const safeStore =
            typeof args.storePath === 'string' && args.storePath.trim().length > 0
              ? scopePath(session, args.storePath.trim())
              : null;
          const tickets = safeStore ? loadOperatorTicketStore(safeStore) : targetDoc.operatorTickets ?? [];

          let ticketId = typeof args.ticketId === 'string' ? args.ticketId.trim() : '';
          let collectInput: Parameters<typeof runCollectOperatorTicket>[0]['input'];

          if (typeof args.inputPath === 'string' && args.inputPath.trim().length > 0) {
            const safeInput = scopePath(session, args.inputPath.trim());
            const submission = readOperatorCollectionFile(safeInput);
            if (!ticketId) ticketId = submission.ticketId;
            else if (ticketId !== submission.ticketId) {
              return toolRefusal({
                code: OPERATOR_TICKET_REFUSAL_CODES.PIN_MISMATCH,
                message: `Provided ticketId ("${ticketId}") does not match collection file ticketId ("${submission.ticketId}").`,
              });
            }
            collectInput = {
              collectedBy: submission.collectedBy,
              ...(submission.collectedAt ? { collectedAt: submission.collectedAt } : {}),
              executionOutcome: submission.executionOutcome,
              ...(submission.measuredValue !== undefined ? { measuredValue: submission.measuredValue } : {}),
              ...(submission.measuredUnit ? { measuredUnit: submission.measuredUnit } : {}),
              ...(submission.instrument ? { instrument: submission.instrument } : {}),
              ...(submission.notes ? { notes: submission.notes } : {}),
              attachments: submission.attachments,
              ...(submission.pinnedDesignRevision !== undefined
                ? { pinnedDesignRevision: submission.pinnedDesignRevision }
                : {}),
              ...(submission.pinDigest !== undefined ? { pinDigest: submission.pinDigest } : {}),
            };
          } else {
            if (!ticketId) {
              return toolRefusal({
                code: OPERATOR_TICKET_REFUSAL_CODES.CLI_MISSING_ARG,
                message: 'ticket_collect requires either ticketId (for inline collection) or inputPath.',
              });
            }
            collectInput = {
              collectedBy: isRecord(args.collectedBy)
                ? (args.collectedBy as unknown as OperatorTicketActor)
                : { kind: 'human', id: 'operator' },
              ...(typeof args.collectedAt === 'string' ? { collectedAt: args.collectedAt } : {}),
              ...(typeof args.executionOutcome === 'string'
                ? { executionOutcome: args.executionOutcome as OperatorExecutionOutcome }
                : {}),
              ...(args.measuredValue !== undefined
                ? { measuredValue: args.measuredValue as number | boolean }
                : {}),
              ...(typeof args.measuredUnit === 'string' ? { measuredUnit: args.measuredUnit } : {}),
              ...(typeof args.instrument === 'string' ? { instrument: args.instrument } : {}),
              ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
              ...(Array.isArray(args.attachments)
                ? { attachments: args.attachments as OperatorAttachment[] }
                : {}),
              ...(typeof args.pinnedDesignRevision === 'string'
                ? { pinnedDesignRevision: args.pinnedDesignRevision }
                : {}),
              ...(typeof args.pinDigest === 'string' ? { pinDigest: args.pinDigest } : {}),
            };
          }

          const res = runCollectOperatorTicket({
            doc: targetDoc,
            tickets,
            ticketId,
            input: collectInput,
          });

          let savedPath: string | null = null;
          let savedStorePath: string | null = null;
          if (safeStore) {
            savedStorePath = saveOperatorTicketStore(safeStore, res.nextTickets);
          } else if (res.nextDoc) {
            if (usingExternalDoc && targetDocPath) {
              await saveBcadDocumentSafe(targetDocPath, res.nextDoc);
              savedPath = targetDocPath;
            } else {
              if (session.docPath) {
                await saveBcadDocumentSafe(session.docPath, res.nextDoc);
                savedPath = session.docPath;
              }
              session.doc = res.nextDoc;
            }
          }

          return toolOk({
            ok: true,
            ticket: res.ticket,
            verdictReport: res.verdictReport,
            trace: res.trace,
            savedPath,
            storePath: savedStorePath,
          });
        } catch (err) {
          return toolRefusal(toOperatorTicketRefusal(err));
        }
      }
      case 'ticket_verdict': {
        try {
          let targetDoc = session.doc;
          if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
            const safeDoc = scopePath(session, args.docPath.trim());
            const loaded = await loadBcadDocument(safeDoc, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
          }
          const safeStore =
            typeof args.storePath === 'string' && args.storePath.trim().length > 0
              ? scopePath(session, args.storePath.trim())
              : null;
          const tickets = safeStore ? loadOperatorTicketStore(safeStore) : targetDoc.operatorTickets ?? [];
          const res = runGetOperatorTicket({
            tickets,
            ticketId: String(args.ticketId ?? ''),
            currentDoc: targetDoc,
            ...(typeof args.now === 'string' ? { now: args.now } : {}),
          });
          return toolOk({
            ok: true,
            verdictReport: res.verdictReport,
            trace: res.trace,
          });
        } catch (err) {
          return toolRefusal(toOperatorTicketRefusal(err));
        }
      }
      case 'ticket_transition': {
        try {
          let targetDoc = session.doc;
          let targetDocPath = session.docPath;
          const usingExternalDoc = typeof args.docPath === 'string' && args.docPath.trim().length > 0;
          if (usingExternalDoc) {
            const safeDoc = scopePath(session, (args.docPath as string).trim());
            const loaded = await loadBcadDocument(safeDoc, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
            targetDocPath = safeDoc;
          }
          const safeStore =
            typeof args.storePath === 'string' && args.storePath.trim().length > 0
              ? scopePath(session, args.storePath.trim())
              : null;
          const tickets = safeStore ? loadOperatorTicketStore(safeStore) : targetDoc.operatorTickets ?? [];
          const res = runTransitionOperatorTicket({
            doc: targetDoc,
            tickets,
            ticketId: String(args.ticketId ?? ''),
            transition: args.transition as OperatorTicketTransitionKind,
            ...(isRecord(args.actor) ? { actor: args.actor as unknown as OperatorTicketActor } : {}),
            ...(typeof args.reason === 'string' ? { reason: args.reason } : {}),
            ...(typeof args.note === 'string' ? { note: args.note } : {}),
            ...(typeof args.at === 'string' ? { at: args.at } : {}),
          });

          let savedPath: string | null = null;
          let savedStorePath: string | null = null;
          if (safeStore) {
            savedStorePath = saveOperatorTicketStore(safeStore, res.nextTickets);
          } else if (res.nextDoc) {
            if (usingExternalDoc && targetDocPath) {
              await saveBcadDocumentSafe(targetDocPath, res.nextDoc);
              savedPath = targetDocPath;
            } else {
              if (session.docPath) {
                await saveBcadDocumentSafe(session.docPath, res.nextDoc);
                savedPath = session.docPath;
              }
              session.doc = res.nextDoc;
            }
          }
          return toolOk({
            ok: true,
            ticket: res.ticket,
            verdictReport: res.verdictReport,
            trace: res.trace,
            savedPath,
            storePath: savedStorePath,
          });
        } catch (err) {
          return toolRefusal(toOperatorTicketRefusal(err));
        }
      }
      case 'assembly_list_mates': {
        const baseState = makeSessionBaseState(session);
        const listArgs: Record<string, unknown> = {};
        if (args.faces_of !== undefined) listArgs.faces_of = args.faces_of;
        if (args.include_steps !== undefined) listArgs.include_steps = args.include_steps;
        if (args.step_index !== undefined) listArgs.step_index = args.step_index;
        const outcome = await runAssemblyTool(baseState, 'get_assembly', listArgs, evaluate);
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          return toolRefusal(toOutcomeRefusal(parsed, 'ASSEMBLY_REFUSED', 'Failed to list assembly parts and mates.'));
        }
        return toolOk({
          ok: true,
          ...parsed,
          revision: revisionOf(session.doc),
        });
      }
      case 'assembly_insert_instance': {
        const baseState = makeSessionBaseState(session);
        const insertArgs: Record<string, unknown> = { name: args.name };
        if (args.copy_of !== undefined) insertArgs.copy_of = args.copy_of;
        if (args.position !== undefined) insertArgs.position = args.position;
        if (args.rotation !== undefined) insertArgs.rotation = args.rotation;
        if (args.grounded !== undefined) insertArgs.grounded = args.grounded;
        const outcome = await runAssemblyTool(baseState, 'add_part', insertArgs, evaluate);
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          return toolRefusal(toOutcomeRefusal(parsed, 'ASSEMBLY_REFUSED', 'Failed to insert assembly part instance.'));
        }
        let nextDoc = outcome.doc;
        let featureResult: Record<string, unknown> | undefined;
        if (Array.isArray(args.features) && args.features.length > 0) {
          const partId = typeof parsed.part === 'string' ? parsed.part : '';
          const inst = (nextDoc.instances ?? []).find(i => i.id === partId);
          if (!inst) {
            return toolRefusal({ code: 'ASSEMBLY_REFUSED', message: `Inserted instance "${partId}" not found in document.` });
          }
          const partState = makeChatState(nextDoc, baseState.bodies);
          const normalized = normalizeMcpFeatures(
            args.features,
            inst.doc.nodes,
            inst.doc.parameters ?? {},
          );
          const featOutcome = await dispatchTool(
            partState,
            'add_features',
            { features: normalized, part: partId },
            evaluate,
          );
          const featParsed = JSON.parse(featOutcome.content) as Record<string, unknown>;
          if (featOutcome.isError) {
            return toolRefusal(toOutcomeRefusal(featParsed, 'FEATURE_REFUSED', 'Failed to build inline features for assembly instance.'));
          }
          nextDoc = featOutcome.state.doc;
          featureResult = featParsed;
        }
        const committed = commitSessionDoc(session, nextDoc);
        return toolOk({
          ok: true,
          ...parsed,
          ...(featureResult ? { features: featureResult } : {}),
          revision: committed.revision,
          digest: committed.digest,
          savedPath: committed.path,
        });
      }
      case 'assembly_add_mate': {
        const baseState = makeSessionBaseState(session);
        const outcome = await runAssemblyTool(baseState, 'add_mate', args, evaluate);
        const parsed = JSON.parse(outcome.content) as Record<string, unknown>;
        if (outcome.isError) {
          return toolRefusal(toOutcomeRefusal(parsed, 'ASSEMBLY_MATE_REFUSED', 'Failed to add assembly mate.'));
        }
        const committed = commitSessionDoc(session, outcome.doc);
        return toolOk({
          ok: true,
          ...parsed,
          revision: committed.revision,
          digest: committed.digest,
          savedPath: committed.path,
        });
      }
      case 'robot_list_joints':
      case 'robot_export_urdf':
      case 'get_joints':
      case 'set_joints':
      case 'set_frames':
      case 'forward_kinematics':
      case 'link_inertia':
      case 'export_urdf':
      case 'export_mjcf':
      case 'sweep_path':
      case 'gravity_torques':
      case 'motion_torques':
      case 'size_actuators':
      case 'set_pose':
      case 'set_waypoint':
      case 'check_path':
      case 'play_motion': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `${name} is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: name, profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: `${name}: arguments must be a JSON object.`,
          });
        }
        const safetyErr = validateRobotInputSafety(rawArgs ?? {}, name);
        if (safetyErr) {
          return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
        }
        const canonicalTool: RobotMcpToolName =
          name === 'robot_list_joints'
            ? 'get_joints'
            : name === 'robot_export_urdf'
              ? 'export_urdf'
              : name;
        const canWriteOut = name === 'robot_export_urdf' || name === 'export_urdf' || name === 'export_mjcf';
        if (canWriteOut && args.out !== undefined && (typeof args.out !== 'string' || !args.out.trim())) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: `${name}: "out" must be a non-empty string file path.`,
          });
        }
        if (canWriteOut && args.writeMeshes !== undefined && typeof args.writeMeshes !== 'boolean') {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: `${name}: "writeMeshes" must be a boolean.`,
          });
        }
        const outPathRaw = canWriteOut && typeof args.out === 'string' && args.out.trim() ? args.out.trim() : undefined;
        const writeMeshes = canWriteOut ? args.writeMeshes !== false : false;
        // Validate file-scope sandbox fail-fast before running URDF/MJCF generation.
        const scopedOutPath = outPathRaw ? scopePath(session, outPathRaw) : null;
        const robotArgs: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args)) {
          if (canWriteOut && (k === 'out' || k === 'writeMeshes')) continue;
          robotArgs[k] = v;
        }
        const baseState = makeSessionBaseState(session);
        let nextDoc: StudioDoc | null = null;
        let capturedExportFiles: readonly RobotExportBinaryFile[] = [];
        const res = await handleRobotMcpTool(canonicalTool, robotArgs, {
          runRobotTool: async (rName, rArgs) => {
            if (rName === 'export_urdf' || rName === 'export_mjcf') {
              const view = await robotViewOf(session.doc, baseState.bodies, evaluate);
              const exportName = typeof rArgs.name === 'string' ? rArgs.name : 'robot';
              const leaveOut: 'cam'[] =
                Array.isArray(rArgs.leave_out) && rArgs.leave_out.includes('cam') ? ['cam'] : [];
              if (rName === 'export_mjcf') {
                const r = mjcfOf(view, exportName, treeOf(view), { leaveOut });
                if (!r.ok) return { error: `MJCF refused: ${r.refusals.map(x => `[${x.code}] ${x.message}`).join(' ')}` };
                const check = readMjcf(r.xml, new Set(r.files.map(f => f.path)));
                capturedExportFiles = r.files;
                return {
                  content: {
                    mjcf: r.xml,
                    files: r.files.map(f => ({ path: f.path, bytes: f.data.length })),
                    notes: r.notes,
                    check: check.issues,
                  },
                  exportFiles: r.files,
                  changed: false,
                  summary: `MJCF: ${check.model.bodies.length} bodies${check.issues.length ? `, ${check.issues.length} issues` : ''}`,
                };
              }
              const r = urdfOf(view, exportName, treeOf(view), { leaveOut });
              if (!r.ok) return { error: `URDF refused: ${r.refusals.map(x => `[${x.code}] ${x.message}`).join(' ')}` };
              const check = readUrdf(r.urdf, new Set(r.files.map(f => f.path)));
              capturedExportFiles = r.files;
              return {
                content: {
                  urdf: r.urdf,
                  files: r.files.map(f => ({ path: f.path, bytes: f.data.length })),
                  notes: r.notes,
                  check: check.issues,
                },
                exportFiles: r.files,
                changed: false,
                summary: `URDF: ${check.model.links.length} links, ${check.model.joints.length} joints${check.issues.length ? `, ${check.issues.length} issues` : ''}`,
              };
            }
            const out = await runRobotTool(session.doc, baseState.bodies, rName, rArgs, evaluate);
            if ('error' in out) return { error: out.error };
            if (out.changed) nextDoc = out.doc;
            return { content: out.content, changed: out.changed, summary: out.summary };
          },
        });
        if (!res.ok) {
          return toolRefusal({
            code: res.refusal.code,
            message: res.refusal.message,
            ...(res.refusal.hint ? { hint: res.refusal.hint } : {}),
          });
        }
        let savedOut: string | null = null;
        const writtenFiles: Array<{ path: string; outPath: string; bytes: number; sha256: string }> = [];
        if (scopedOutPath && res.content && typeof res.content === 'object') {
          const rec = res.content as Record<string, unknown>;
          const xml = canonicalTool === 'export_urdf' ? rec.urdf : rec.mjcf;
          if (typeof xml === 'string') {
            const outDir = dirname(scopedOutPath);
            // Pre-validate every mesh target path inside the workspace sandbox before writing any file.
            const validatedMeshTargets: Array<{ file: RobotExportBinaryFile; targetPath: string }> = [];
            if (writeMeshes) {
              for (const f of capturedExportFiles) {
                const rel = f.path.trim();
                const segs = rel.split(/[\\/]+/);
                if (
                  !rel ||
                  rel.includes('\0') ||
                  isAbsolute(rel) ||
                  segs.some(seg => !seg || seg === '.' || seg === '..' || isHiddenEntryName(seg))
                ) {
                  return toolRefusal({
                    code: 'FILE_SCOPE_DENIED',
                    message: `Refusing unsafe mesh bundle path "${f.path}" during ${name} export.`,
                    details: { path: f.path },
                  });
                }
                const scopedMeshPath = scopePath(session, join(outDir, rel));
                validatedMeshTargets.push({ file: f, targetPath: scopedMeshPath });
              }
            }
            const writtenXml = writeAtomicBytes(scopedOutPath, Buffer.from(xml, 'utf8'));
            savedOut = writtenXml.path;
            for (const { file, targetPath } of validatedMeshTargets) {
              const writtenMesh = writeAtomicBytes(targetPath, file.data);
              writtenFiles.push({
                path: file.path,
                outPath: writtenMesh.path,
                bytes: writtenMesh.bytes,
                sha256: writtenMesh.sha256,
              });
            }
          }
        }
        const committed = res.changed && nextDoc ? commitSessionDoc(session, nextDoc) : null;
        return toolOk({
          ok: true,
          tool: name,
          canonicalTool: res.tool,
          category: res.category,
          content: res.content,
          changed: res.changed,
          summary: res.summary,
          ...(res.exportHashes ? { exportHashes: res.exportHashes } : {}),
          ...(canWriteOut ? { out: savedOut, writtenFiles } : {}),
          revision: committed ? committed.revision : revisionOf(session.doc),
          ...(res.category === 'write'
            ? {
                digest: committed ? committed.digest : digestOf(session.doc),
                savedPath: committed ? committed.path : session.docPath,
              }
            : {}),
        });
      }
      case 'robot_ik': {
        if (session.toolExposure !== 'full') {
          return toolRefusal({
            code: 'PROFILE_RESTRICTED',
            message: `robot_ik is not exposed in profile "${session.toolExposure}". Start MCP with --tools full.`,
            details: { tool: 'robot_ik', profile: session.toolExposure, atomic: true, applied: false },
          });
        }
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: arguments must be a JSON object.',
          });
        }
        const safetyErr = validateRobotInputSafety(rawArgs ?? {}, 'robot_ik');
        if (safetyErr) {
          return toolRefusal({ code: safetyErr.code, message: safetyErr.message });
        }
        const allowedKeys = new Set(['link', 'frame', 'position', 'rotation', 'tool', 'mode', 'start']);
        const extraKeys = Object.keys(args).filter(k => !allowedKeys.has(k));
        if (extraKeys.length > 0) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: `robot_ik: unexpected parameter(s) ${extraKeys.join(', ')}.`,
          });
        }
        const hasLink = typeof args.link === 'string' && args.link.trim().length > 0;
        const hasFrame = typeof args.frame === 'string' && args.frame.trim().length > 0;
        if (args.link !== undefined && !hasLink) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "link" must be a non-empty string.',
          });
        }
        if (args.frame !== undefined && !hasFrame) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "frame" must be a non-empty string.',
          });
        }
        if (hasLink === hasFrame) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: specify exactly one of "link" or "frame".',
          });
        }
        if (hasFrame && args.tool !== undefined) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "tool" cannot be combined with "frame".',
          });
        }
        const isVec3 = (v: unknown): v is [number, number, number] =>
          Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));
        if (!isVec3(args.position)) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "position" must be [x, y, z] finite numbers in mm.',
          });
        }
        if (args.rotation !== undefined && !isVec3(args.rotation)) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "rotation" must be [rx, ry, rz] finite Euler degrees.',
          });
        }
        if (args.tool !== undefined && !isVec3(args.tool)) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "tool" must be [tx, ty, tz] finite numbers in mm.',
          });
        }
        if (args.mode !== undefined && args.mode !== 'pose' && args.mode !== 'position') {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "mode" must be "pose" or "position".',
          });
        }
        if (
          args.start !== undefined &&
          (!isRecord(args.start) || !Object.values(args.start).every(v => typeof v === 'number' && Number.isFinite(v)))
        ) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
            message: 'robot_ik: "start" must be an object mapping joint keys to finite numbers.',
          });
        }
        const effectiveMode: 'pose' | 'position' =
          args.mode === 'pose' || args.mode === 'position'
            ? args.mode
            : args.rotation !== undefined
              ? 'pose'
              : 'position';
        const rotDeg: [number, number, number] = args.rotation ?? [0, 0, 0];
        const poseWant: RigidMotion = {
          R: Float64Array.from(rotationMatrix(rotDeg)),
          t: Float64Array.from(args.position),
        };
        const baseState = makeSessionBaseState(session);
        const view = await robotViewOf(session.doc, baseState.bodies, evaluate);
        const tree = treeOf(view);
        const startPublic = (args.start ?? {}) as Record<string, number>;
        const knownJointKeys = new Set(tree.joints.map(j => j.key));
        const unknownStartKeys = Object.keys(startPublic).filter(k => !knownJointKeys.has(k));
        if (unknownStartKeys.length > 0) {
          return toolRefusal({
            code: ROBOT_MCP_REFUSAL_CODES.JOINT_UNKNOWN,
            message: `robot_ik: unknown start joint key(s) ${unknownStartKeys.join(', ')}; joints: ${[...knownJointKeys].join(', ') || 'none'}.`,
          });
        }
        const startCore = jointValuesIn(tree, startPublic);
        try {
          let target: IkTarget;
          if (hasFrame) {
            target = frameTarget(tree, (args.frame as string).trim(), poseWant, effectiveMode);
          } else {
            const linkId = (args.link as string).trim();
            const solved = solveDoc(session.doc).doc;
            const inst = solved.instances?.find(i => i.id === linkId);
            const M: RigidMotion = {
              R: Float64Array.from(inst ? rotationMatrix(inst.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1]),
              t: Float64Array.from(inst ? inst.position : [0, 0, 0]),
            };
            const toolWorld = args.tool ? applyTo(M, args.tool) : [M.t[0], M.t[1], M.t[2]];
            const mTool: RigidMotion = { R: M.R, t: Float64Array.from(toolWorld) };
            const motion = composeInto({ R: new Float64Array(9), t: new Float64Array(3) }, poseWant, invert(mTool));
            target = { link: linkId, motion, tool: toolWorld, mode: effectiveMode };
          }
          const ikRes = solveIk(tree, target, startCore);
          const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
          const valuesOut = jointValuesOut(tree, ikRes.q);
          const errorMm = r6(ikRes.errorM * 1000);
          const errorDeg = r6(ikRes.errorRad * (180 / Math.PI));
          return toolOk({
            ok: true,
            tool: 'robot_ik',
            category: 'read',
            content: {
              target: {
                ...(hasFrame ? { frame: (args.frame as string).trim() } : { link: (args.link as string).trim() }),
                mode: effectiveMode,
                position: args.position,
                ...(args.rotation ? { rotation: args.rotation } : {}),
                ...(args.tool ? { tool: args.tool } : {}),
              },
              reached: ikRes.reached,
              values: valuesOut,
              errorMm,
              errorDeg,
              singular: ikRes.singular,
              sigmaMin: r6(ikRes.sigmaMin),
              sigmaMax: r6(ikRes.sigmaMax),
              iterations: ikRes.iterations,
              restarts: ikRes.restarts,
            },
            changed: false,
            summary: `robot_ik: ${ikRes.reached ? 'reached' : 'unreached'} (err ${errorMm} mm, ${errorDeg} deg)`,
            revision: revisionOf(session.doc),
          });
        } catch (err) {
          if (isRefusal(err)) {
            return toolRefusal({ code: err.code, message: err.message });
          }
          throw err;
        }
      }
      case 'optimize_goal_seek':
      case 'optimize_multivariate':
      case 'optimize_pareto_sweep': {
        if (name === 'optimize_pareto_sweep') {
          if (
            args.applyRecommended !== undefined &&
            typeof args.applyRecommended !== 'boolean'
          ) {
            return toolRefusal({
              code: 'OPT_INVALID_INPUT',
              message: 'applyRecommended must be a boolean.',
            });
          }
          if (
            args.applyCandidateIndex !== undefined &&
            (typeof args.applyCandidateIndex !== 'number' ||
              !Number.isInteger(args.applyCandidateIndex) ||
              args.applyCandidateIndex < 0)
          ) {
            return toolRefusal({
              code: 'OPT_INVALID_INPUT',
              message: 'applyCandidateIndex must be a non-negative integer.',
            });
          }
        }
        const hasExplicitDoc = isRecord(args.doc);
        const targetDoc: StudioDoc = hasExplicitDoc ? (args.doc as unknown as StudioDoc) : session.doc;
        const optOutcome = await handleOptimizationLifecycleTool(
          name,
          { ...args, doc: targetDoc },
          evaluate,
          { metricProviders: session.metricProviders },
        );
        if (!optOutcome.ok) {
          return toolRefusal(optOutcome.refusal);
        }
        session.outcomeLedger.push(optOutcome.outcomeLedgerEntry);

        if (name === 'optimize_goal_seek' && 'result' in optOutcome && 'parameter' in optOutcome.result) {
          const shouldApply = !hasExplicitDoc && args.apply !== false;
          const committed = shouldApply ? commitSessionDoc(session, optOutcome.result.doc) : null;
          const resultSummary = Object.fromEntries(
            Object.entries(optOutcome.result).filter(([k]) => k !== 'doc'),
          );
          return toolOk({
            ok: true,
            applied: shouldApply,
            result: resultSummary,
            delta: optOutcome.delta,
            evidence: optOutcome.evidence,
            outcomeLedgerEntry: optOutcome.outcomeLedgerEntry,
            sweepLedgerEntry: optOutcome.sweepLedgerEntry,
            outcomeLedgerCount: session.outcomeLedger.length,
            revision: committed ? committed.revision : revisionOf(session.doc),
            ...(committed ? { digest: committed.digest, savedPath: committed.path } : {}),
          });
        }

        if (name === 'optimize_multivariate' && 'result' in optOutcome && 'variables' in optOutcome.result) {
          const shouldApply = !hasExplicitDoc && args.apply !== false;
          const committed = shouldApply ? commitSessionDoc(session, optOutcome.result.doc) : null;
          const resultSummary = Object.fromEntries(
            Object.entries(optOutcome.result).filter(([k]) => k !== 'doc'),
          );
          return toolOk({
            ok: true,
            applied: shouldApply,
            result: resultSummary,
            delta: optOutcome.delta,
            evidence: optOutcome.evidence,
            outcomeLedgerEntry: optOutcome.outcomeLedgerEntry,
            sweepLedgerEntry: optOutcome.sweepLedgerEntry,
            outcomeLedgerCount: session.outcomeLedger.length,
            revision: committed ? committed.revision : revisionOf(session.doc),
            ...(committed ? { digest: committed.digest, savedPath: committed.path } : {}),
          });
        }

        if (name === 'optimize_pareto_sweep' && 'frontier' in optOutcome) {
          const shouldApply = !hasExplicitDoc && (args.applyRecommended === true || args.applyCandidateIndex !== undefined);
          const committed = shouldApply ? commitSessionDoc(session, optOutcome.bestDoc) : null;
          return toolOk({
            ok: true,
            strategy: optOutcome.strategy,
            ...(optOutcome.seed !== undefined ? { seed: optOutcome.seed } : {}),
            totalSamples: optOutcome.totalSamples,
            feasibleSamples: optOutcome.feasibleSamples,
            failedSamples: optOutcome.failedSamples,
            samples: optOutcome.samples,
            frontier: optOutcome.frontier,
            recommended: optOutcome.recommended,
            selectedCandidate: optOutcome.selectedCandidate,
            selectedCandidateIndex: optOutcome.selectedCandidateIndex,
            applied: shouldApply,
            appliedParameters: shouldApply && optOutcome.selectedCandidate ? optOutcome.selectedCandidate.variables : null,
            deltas: optOutcome.deltas,
            evidence: optOutcome.evidence,
            outcomeLedgerEntry: optOutcome.outcomeLedgerEntry,
            sweepLedgerEntry: optOutcome.sweepLedgerEntry,
            outcomeLedgerCount: session.outcomeLedger.length,
            revision: committed ? committed.revision : revisionOf(session.doc),
            ...(committed ? { digest: committed.digest, savedPath: committed.path } : {}),
          });
        }

        return toolRefusal({ code: 'OPT_TOOL_UNKNOWN', message: `Unexpected optimization outcome for "${name}".` });
      }
      case 'query': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action !== 'inspect_part') {
          return toolRefusal({
            code: 'UNKNOWN_ACTION',
            message: `Unknown query action "${action}". Supported actions: inspect_part.`,
          });
        }
        if (args.volRelErrMax !== undefined && (typeof args.volRelErrMax !== 'number' || !Number.isFinite(args.volRelErrMax))) {
          return toolRefusal({
            code: 'INVALID_PARAMS',
            message: 'query.inspect_part `volRelErrMax` must be a finite number.',
          });
        }
        let targetDoc: StudioDoc | undefined;
        let sourceText: string | undefined;
        if (typeof args.source === 'string' && args.source.trim().length > 0) {
          sourceText = args.source;
        } else if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
          const safeDocPath = scopePath(session, args.docPath.trim());
          if (!existsSync(safeDocPath)) {
            return toolRefusal({ code: 'FILE_NOT_FOUND', message: `Document not found: ${args.docPath}` });
          }
          if (safeDocPath.toLowerCase().endsWith('.barocad')) {
            sourceText = readFileSync(safeDocPath, 'utf8');
          } else {
            const loaded = await loadBcadDocument(safeDocPath, { writeBackupOnMigrate: false });
            if (!loaded.ok) return toolRefusal(loaded.refusal);
            targetDoc = loaded.doc;
          }
        } else {
          targetDoc = session.doc;
        }
        const report = await inspectPart({
          ...(targetDoc ? { doc: targetDoc } : {}),
          ...(sourceText ? { source: sourceText } : {}),
          ...(typeof args.partName === 'string' ? { partName: args.partName } : {}),
          ...(typeof args.bodyId === 'string' ? { bodyId: args.bodyId } : {}),
          ...(typeof args.volRelErrMax === 'number' ? { volRelErrMax: args.volRelErrMax } : {}),
          surface: 'mcp',
        });
        return toolOk({ ...report });
      }
      case 'assembly': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action !== 'measure_joints') {
          return toolRefusal({
            code: 'UNKNOWN_ACTION',
            message: `Unknown assembly action "${action}". Supported actions: measure_joints.`,
          });
        }
        if (args.pairs !== undefined && !Array.isArray(args.pairs)) {
          return toolRefusal({
            code: 'INVALID_PARAMS',
            message: 'assembly.measure_joints `pairs` must be an array of { a, b, ... } specs.',
          });
        }
        for (const numField of ['defaultMaxAirGapMm', 'defaultMaxOverlapMm3', 'strictG1OverlapMm3', 'autoAdjacencyMm'] as const) {
          const v = args[numField];
          if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
            return toolRefusal({
              code: 'INVALID_PARAMS',
              message: `assembly.measure_joints \`${numField}\` must be a finite number.`,
            });
          }
        }
        let targetDoc: StudioDoc = session.doc;
        if (typeof args.docPath === 'string' && args.docPath.trim().length > 0) {
          const safeDocPath = scopePath(session, args.docPath.trim());
          if (!existsSync(safeDocPath)) {
            return toolRefusal({ code: 'FILE_NOT_FOUND', message: `Document not found: ${args.docPath}` });
          }
          const loaded = await loadBcadDocument(safeDocPath, { writeBackupOnMigrate: false });
          if (!loaded.ok) return toolRefusal(loaded.refusal);
          targetDoc = loaded.doc;
        }
        const report = measureJoints({
          doc: targetDoc,
          ...(Array.isArray(args.pairs) ? { pairs: args.pairs as readonly JointPairSpec[] } : {}),
          ...(typeof args.defaultMaxAirGapMm === 'number' ? { defaultMaxAirGapMm: args.defaultMaxAirGapMm } : {}),
          ...(typeof args.defaultMaxOverlapMm3 === 'number' ? { defaultMaxOverlapMm3: args.defaultMaxOverlapMm3 } : {}),
          ...(typeof args.strictG1OverlapMm3 === 'number' ? { strictG1OverlapMm3: args.strictG1OverlapMm3 } : {}),
          ...(typeof args.autoAdjacencyMm === 'number' ? { autoAdjacencyMm: args.autoAdjacencyMm } : {}),
          surface: 'mcp',
        });
        return toolOk({ ...report });
      }
      case 'image': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action !== 'compare_crops') {
          return toolRefusal({
            code: 'UNKNOWN_ACTION',
            message: `Unknown image action "${action}". Supported actions: compare_crops.`,
          });
        }
        if (typeof args.rtPath !== 'string' || !args.rtPath.trim() || typeof args.ptPath !== 'string' || !args.ptPath.trim()) {
          return toolRefusal({
            code: 'INVALID_PARAMS',
            message: 'image.compare_crops requires non-empty string `rtPath` and `ptPath`.',
          });
        }
        if (args.excludeBackground !== undefined && typeof args.excludeBackground !== 'boolean') {
          return toolRefusal({
            code: 'INVALID_PARAMS',
            message: 'image.compare_crops `excludeBackground` must be a boolean.',
          });
        }
        if (
          args.coordinateMode !== undefined &&
          (typeof args.coordinateMode !== 'string' || !['auto', 'normalized', 'pixel'].includes(args.coordinateMode))
        ) {
          return toolRefusal({
            code: 'INVALID_PARAMS',
            message: 'image.compare_crops `coordinateMode` must be one of: auto, normalized, pixel.',
          });
        }
        for (const numField of ['backgroundWhiteThreshold', 'maxLumaDiff', 'maxHfRatio', 'hfEps', 'contactSheetTilePx'] as const) {
          const v = args[numField];
          if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
            return toolRefusal({
              code: 'INVALID_PARAMS',
              message: `image.compare_crops \`${numField}\` must be a finite number.`,
            });
          }
        }
        const safeRt = scopePath(session, args.rtPath.trim());
        const safePt = scopePath(session, args.ptPath.trim());
        const safeRef =
          typeof args.refPath === 'string' && args.refPath.trim().length > 0
            ? scopePath(session, args.refPath.trim())
            : null;
        const safeSheetOut =
          typeof args.contactSheetOut === 'string' && args.contactSheetOut.trim().length > 0
            ? scopePath(session, args.contactSheetOut.trim())
            : undefined;
        if (!existsSync(safeRt)) {
          return toolRefusal({ code: 'FILE_NOT_FOUND', message: `RT image not found: ${args.rtPath}` });
        }
        if (!existsSync(safePt)) {
          return toolRefusal({ code: 'FILE_NOT_FOUND', message: `PT image not found: ${args.ptPath}` });
        }
        if (safeRef && !existsSync(safeRef)) {
          return toolRefusal({ code: 'FILE_NOT_FOUND', message: `REF image not found: ${args.refPath}` });
        }
        const report = await compareImageCrops({
          rtBytes: readFileSync(safeRt),
          ptBytes: readFileSync(safePt),
          ...(safeRef ? { refBytes: readFileSync(safeRef) } : {}),
          rois: args.rois as readonly CropRoiSpec[],
          ...(typeof args.coordinateMode === 'string' ? { coordinateMode: args.coordinateMode as CropCoordinateMode } : {}),
          ...(typeof args.excludeBackground === 'boolean' ? { excludeBackground: args.excludeBackground } : {}),
          ...(typeof args.backgroundWhiteThreshold === 'number' ? { backgroundWhiteThreshold: args.backgroundWhiteThreshold } : {}),
          ...(typeof args.maxLumaDiff === 'number' ? { maxLumaDiff: args.maxLumaDiff } : {}),
          ...(typeof args.maxHfRatio === 'number' ? { maxHfRatio: args.maxHfRatio } : {}),
          ...(typeof args.hfEps === 'number' ? { hfEps: args.hfEps } : {}),
          ...(safeSheetOut ? { contactSheetOut: safeSheetOut } : {}),
          ...(typeof args.contactSheetTilePx === 'number' ? { contactSheetTilePx: args.contactSheetTilePx } : {}),
        });
        return toolOk({ ...report });
      }
      case 'describe': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action !== 'query_limits') {
          return toolRefusal({
            code: 'UNKNOWN_ACTION',
            message: `Unknown describe action "${action}". Supported actions: query_limits.`,
          });
        }
        const report = queryKernelLimits({
          ...(typeof args.query === 'string' ? { query: args.query } : {}),
          ...(typeof args.domain === 'string' ? { domain: args.domain as KernelLimitDomain } : {}),
          ...(typeof args.status === 'string' ? { status: args.status as KernelLimitStatus } : {}),
        });
        return toolOk({ ...report });
      }
      default: {
        const pluginRes = executePluginMcpTool(name, rawArgs, session.localPlugins.values());
        if (pluginRes) return pluginRes;
        return toolRefusal({ code: 'UNKNOWN_TOOL', message: `Unknown structured MCP tool "${name}".` });
      }
    }
  } catch (error) {
    return toolRefusal(toCliRefusal(error, 'MCP_TOOL_ERROR'));
  }
}

export interface McpDispatcher {
  handleMessage(req: JsonRpcRequest): Promise<JsonRpcResponse | null>;
  getSessionState(): { docPath: string | null; workspaceDir: string | null; bridgeUrl: string | null; revision: string };
  registerPlugin(plugin: DefinedCadPlugin, options?: { readonly replace?: boolean }): () => void;
  dispose(): void;
}

/**
 * Creates a transport-agnostic JSON-RPC 2.0 MCP session dispatcher.
 * Shared across stdio (`serveStructuredMcp`), desktop daemons, and HTTP MCP gateways.
 */
export async function createMcpDispatcher(options: McpOptions = {}): Promise<McpDispatcher> {
  let doc: StudioDoc = emptyDoc();
  let docPath: string | null = null;
  const workspaceDir = options.workspaceDir
    ? resolve(options.workspaceDir)
    : options.docPath
      ? dirname(resolve(options.docPath))
      : null;
  const bridgeUrl = options.bridgeUrl?.trim() || null;
  const stepLogPath = options.stepLogPath?.trim() ? resolve(options.stepLogPath.trim()) : null;
  let stepLogDirReady = false;

  const appendStepLog = (entry: McpStepLogEntry): void => {
    if (!stepLogPath) return;
    try {
      const st = lstatSync(stepLogPath);
      if (st.isSymbolicLink()) {
        throw new CliRefusalError({
          code: 'SYMLINK_WRITE_DENIED',
          message: `Refusing to append step log to symbolic link target: ${stepLogPath}`,
          details: { path: stepLogPath },
        });
      }
    } catch (err) {
      if (err instanceof CliRefusalError) throw err;
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
    if (!stepLogDirReady) {
      mkdirSync(dirname(stepLogPath), { recursive: true });
      stepLogDirReady = true;
    }
    appendFileSync(stepLogPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  };

  const toolExposure: McpToolExposureTier = options.toolExposure ?? 'core';
  const compact = options.compact === true;
  const paramCheck: McpParamCheckMode = options.paramCheck ?? 'warn';
  const explicitAllowedDirs = (options.allowedDirs ?? []).map(d => resolve(d));
  const scopedDirs =
    explicitAllowedDirs.length > 0
      ? Array.from(new Set([...explicitAllowedDirs, ...(options.workspaceDir ? [resolve(options.workspaceDir)] : [])]))
      : options.workspaceDir
        ? [resolve(options.workspaceDir)]
        : [];
  const fileScope: McpFileScopePolicy = {
    ...(scopedDirs.length > 0 ? { allowedDirs: scopedDirs } : {}),
    denyHidden: options.denyHidden ?? true,
  };

  if (options.docPath) {
    const abs = resolveScopedFilePath(options.docPath, fileScope, workspaceDir);
    docPath = abs;
    if (existsSync(abs)) {
      const loaded = await loadBcadDocument(abs);
      if (!loaded.ok) {
        throw new CliRefusalError(loaded.refusal);
      }
      doc = loaded.doc;
      docPath = loaded.path;
    }
  }

  const localPlugins = new Map<string, DefinedCadPlugin>();
  const ev = evaluateDoc(doc, 0, 8, false);
  const session: McpSession = {
    doc,
    docPath,
    workspaceDir,
    bridgeUrl,
    chatState: makeChatState(doc, ev.ok ? ev.bodies : []),
    localPlugins,
    wasmPluginStore: new WasmPluginApprovalStore(),
    wasmPluginPaths: new Map<string, string>(),
    history: createCommandStack(doc),
    toolExposure,
    compact,
    paramCheck,
    fileScope,
    renderJobDir: options.renderJobDir,
    inBatch: false,
    tx: newTransactions(),
    autonomyLevel: resolveServerAutonomyLevel(options.autonomyLevel),
    metricProviders: options.metricProviders ?? [],
    outcomeLedger: [],
  };

  const pluginDisposers: Array<() => void> = [];
  const registerPlugin = (
    plugin: DefinedCadPlugin,
    regOpts?: { readonly replace?: boolean },
  ): (() => void) => {
    const rawDispose = plugin.register(regOpts);
    localPlugins.set(plugin.manifest.id, plugin);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (localPlugins.get(plugin.manifest.id) === plugin) {
        localPlugins.delete(plugin.manifest.id);
      }
      rawDispose();
    };
    pluginDisposers.push(dispose);
    return dispose;
  };

  try {
    for (const plugin of options.plugins ?? []) {
      registerPlugin(plugin, { replace: true });
    }
    const specifiers = [
      ...(options.loadEnvPlugins !== false ? parsePluginSpecifiersFromEnv() : []),
      ...(options.pluginSpecifiers ?? []),
    ];
    const resolveBase = workspaceDir ?? process.cwd();
    for (const spec of specifiers) {
      const loadedPlugin = await loadCadPluginFromSpecifier(spec, resolveBase);
      registerPlugin(loadedPlugin, { replace: true });
    }
  } catch (err) {
    for (let i = pluginDisposers.length - 1; i >= 0; i--) {
      pluginDisposers[i]();
    }
    throw err;
  }

  const builtinToolNames = new Set(STRUCTURED_MCP_TOOLS.map((t) => t.name));

  const handleMessage = async (req: JsonRpcRequest): Promise<JsonRpcResponse | null> => {
    const id = req.id;
    const isNotification = id === undefined || id === null;
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return isNotification
        ? null
        : { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
    }

    switch (req.method) {
      case 'initialize': {
        const reqVersion = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '2025-03-26';
        const protocolVersion = SUPPORTED_VERSIONS.has(reqVersion) ? reqVersion : '2025-03-26';
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            protocolVersion,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'barocss-cad-mcp', version: CLI_PACKAGE_VERSION },
          },
        };
      }

      case 'notifications/initialized':
      case 'initialized':
        return null;

      case 'ping':
        return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

      case 'resources/list': {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: listMcpScriptSpecResources(),
          },
        };
      }

      case 'resources/read': {
        if (isNotification) return null;
        const uri = req.params?.uri;
        if (typeof uri !== 'string' || !uri.trim()) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: resources/read requires a non-empty string "uri".' },
          };
        }
        try {
          const content = readMcpScriptSpecResource(uri);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [content],
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: msg },
          };
        }
      }

      case 'tools/list': {
        if (isNotification) return null;
        const requestedTier = req.params?.tier;
        const activeTier: McpToolExposureTier =
          requestedTier === 'core' || requestedTier === 'full' ? requestedTier : session.toolExposure;
        const exposedBuiltins = filterToolsForExposure(STRUCTURED_MCP_TOOLS, activeTier);
        const pluginTools = discoverPluginMcpTools(builtinToolNames, localPlugins.values()).map((pt) => ({
          name: pt.name,
          title: pt.title,
          description: pt.description,
          inputSchema: pt.inputSchema,
          annotations: pt.annotations,
        }));
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              ...exposedBuiltins.map(t => ({
                name: t.name,
                title: t.title,
                description: t.description,
                inputSchema: t.inputSchema,
                outputSchema: t.outputSchema,
                annotations: t.annotations,
              })),
              ...pluginTools,
            ],
          },
        };
      }

      case 'tools/call': {
        if (isNotification) return null;
        const toolName = req.params?.name;
        if (typeof toolName !== 'string' || !toolName) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: tools/call requires "name".' } };
        }
        const rawArgs = req.params?.arguments;
        const safeArgs: Record<string, unknown> =
          rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        const revBefore = revisionOf(session.doc);
        const startMs = performance.now();

        // Parameter validation (`--param-check off|warn|strict`, `#3606`)
        const builtinSpec = STRUCTURED_MCP_TOOLS.find(t => t.name === toolName);
        const pluginSpec = !builtinSpec
          ? discoverPluginMcpTools(builtinToolNames, localPlugins.values()).find(pt => pt.name === toolName)
          : undefined;
        const paramCheckResult = validateToolArguments(
          toolName,
          (builtinSpec?.inputSchema ?? pluginSpec?.inputSchema) as Readonly<Record<string, unknown>> | undefined,
          rawArgs,
          session.paramCheck,
        );

        let callResult: Awaited<ReturnType<typeof handleToolCall>>;
        if (!paramCheckResult.ok) {
          callResult = toolRefusal({
            code: 'INVALID_PARAMS',
            message: paramCheckResult.warnings.join(' '),
            details: {
              tool: toolName,
              mode: session.paramCheck,
              issues: paramCheckResult.issues,
            },
          });
        } else {
          callResult = await handleToolCall(session, toolName, rawArgs);
          if (callResult.isError !== true) {
            let finalStructured = callResult.structuredContent as Record<string, unknown>;
            const mutated = paramCheckResult.warnings.length > 0 || session.compact;
            if (paramCheckResult.warnings.length > 0) {
              finalStructured = {
                ...finalStructured,
                paramWarnings: [...paramCheckResult.warnings],
              };
            }
            if (session.compact) {
              finalStructured = compactMcpPayload(finalStructured) as Record<string, unknown>;
            }
            if (mutated) {
              const extraBlocks = (callResult.content as readonly McpContentBlock[]).filter(
                (block): block is Extract<McpContentBlock, { type: 'image' }> => block.type === 'image',
              );
              let nextText = JSON.stringify(finalStructured);
              if (extraBlocks.length > 0 && callResult.content[0]?.type === 'text') {
                try {
                  let parsedSummary = JSON.parse(callResult.content[0].text) as Record<string, unknown>;
                  if (paramCheckResult.warnings.length > 0) {
                    parsedSummary = { ...parsedSummary, paramWarnings: [...paramCheckResult.warnings] };
                  }
                  if (session.compact) {
                    parsedSummary = compactMcpPayload(parsedSummary) as Record<string, unknown>;
                  }
                  nextText = JSON.stringify(parsedSummary);
                } catch {
                  // fall back to nextText
                }
              }
              const nextContent: McpContentBlock[] = [{ type: 'text', text: nextText }, ...extraBlocks];
              callResult = {
                content: nextContent,
                structuredContent: finalStructured,
                isError: false,
              };
            }
          }
        }
        const elapsedMs = Number((performance.now() - startMs).toFixed(3));
        const revAfter = revisionOf(session.doc);
        const ok = callResult.isError !== true;
        const structured = callResult.structuredContent as { refusal?: { code?: unknown } } | undefined;
        const refusalCode =
          !ok && typeof structured?.refusal?.code === 'string' && structured.refusal.code.length > 0
            ? structured.refusal.code
            : null;
        appendStepLog({
          ts: new Date().toISOString(),
          tool: toolName,
          args: safeArgs,
          revBefore,
          revAfter,
          ok,
          refusalCode,
          elapsedMs,
        });
        return { jsonrpc: '2.0', id, result: callResult };
      }

      default:
        return isNotification
          ? null
          : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } };
    }
  };

  return {
    handleMessage,
    getSessionState: () => ({
      docPath: session.docPath,
      workspaceDir: session.workspaceDir,
      bridgeUrl: session.bridgeUrl,
      revision: revisionOf(session.doc),
    }),
    registerPlugin,
    dispose: () => {
      for (let i = pluginDisposers.length - 1; i >= 0; i--) {
        pluginDisposers[i]();
      }
      pluginDisposers.length = 0;
    },
  };
}

function sendJson(obj: Record<string, unknown> | JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

/** Runs the stdio JSON-RPC 2.0 structured MCP server (`barocss-cad mcp [--structured]`). */
export async function serveStructuredMcp(options: McpOptions = {}): Promise<number> {
  let dispatcher: McpDispatcher;
  try {
    dispatcher = await createMcpDispatcher(options);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, refusal: toCliRefusal(error, 'MCP_INIT_ERROR') })}\n`);
    return 1;
  }

  let chain = Promise.resolve();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  await new Promise<void>(resolveDone => {
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let req: JsonRpcRequest;
        try {
          req = JSON.parse(trimmed) as JsonRpcRequest;
        } catch {
          sendJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
          return;
        }
        const response = await dispatcher.handleMessage(req);
        if (response) sendJson(response);
      });
    });
    rl.on('close', () => {
      void chain.then(() => resolveDone());
    });
  });

  dispatcher.dispose();
  return 0;
}
