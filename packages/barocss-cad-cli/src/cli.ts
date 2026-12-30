import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  exportTimelineScript,
  replayTimelineScript,
  TIMELINE_SCRIPT_SCHEMA,
  type TimelineScriptFormat,
} from '@barocss/cad-agent/timeline';
import { cadCommandRegistry } from '@barocss/cad-model/commands/commandRegistry';
import {
  COMMAND_SCRIPT_SCHEMA,
  exportDocumentToCommandScript,
  runCommandScript,
} from '@barocss/cad-model/commands/commandScript';
import { dispatchTool } from '@barocss/cad-agent/tools';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { applyDesignForm, listDesignForms } from '@barocss/cad-model/engine/designForms';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import {
  isValidCacheSaveMode,
  openDesignContainerWithTrustedCache,
  saveDesignContainerZipWithTrustedCache,
  saveStudioFileWithTrustedCache,
  type CacheSaveMode,
} from '@barocss/cad-model/doc';
import { FileSystemTrustedCacheStore, defaultTrustedCacheStoreDir } from './cacheStore.ts';
import {
  auditAssemblyStructure,
  parseAuditAllowlistJson,
  type AssemblyStructureAuditOptions,
  type AuditAllowlistEntry,
  type AuditSeverity,
} from '@barocss/cad-model/analysis/assemblyStructureAudit';
import { bomPanelDataOf } from '@barocss/cad-model/bom/bom';
import {
  exportProcurementManifest,
  summarizeProcurement,
  syncProcurementManifest,
  type ProcurementManifestFormat,
} from '@barocss/cad-model/bom/procurementManifest';
import { checkDocument } from './check.ts';
import {
  compareImageCrops,
  type CropCoordinateMode,
  type CropRoiSpec,
} from './comparePicture.ts';
import { inspectPart } from './inspectPart.ts';
import {
  runCamBackplot,
  runCamEmitGCodeForWorkpiece,
  runCamPlanForWorkpiece,
  runCamSimulateStockForWorkpiece,
  runCamSoftJawForWorkpiece,
  type CamReleaseTier,
} from './cam.ts';
import {
  exportRobotUsdFromAssembly,
  proposeRobotAnnotationReview,
  resolveRobotAssembly,
  validateCliCollisionMode,
  verifyExternalMotionClip,
} from './robotSim2Real.ts';
import { measureJoints, type JointPairSpec } from './measureJoints.ts';
import { generateKnollingCatalog } from './knollingCatalog.ts';
import {
  queryKernelLimits,
  type KernelLimitDomain,
  type KernelLimitStatus,
} from './kernelLimits.ts';
import type { DocDesignRulesOptions } from './designRules.ts';
import { loadBodyFromFile, runBodyComparison } from './compareBodies.ts';
import { checkMeshFile, quadGateMeshFile, repairMeshFileToPath } from './meshCheckRepair.ts';
import { evaluateFileManufacturingReadiness } from './readiness.ts';
import { executeBomSourcingAction, type BomSourcingRequest } from './bomSourcing.ts';
import { SourcingApprovalError } from '@barocss/cad-model/api';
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
import type { MeshRepairSteps } from '@barocss/cad';
import {
  EXPORT_FORMATS,
  exportDocument,
  isValidDrawingView,
  isValidSheetSizeName,
  parseBreakViewOptions,
  type ExportBreakViewOptions,
  type ExportFormat,
} from './export.ts';
import {
  DEFAULT_VARIANT_FILENAME_TEMPLATE,
  exportVariants,
  parseVariantExportFormats,
} from './exportVariants.ts';
import { installCadSkillAndMcp, parseInitClients, type InitScope } from './init.ts';
import { serveStructuredMcp } from './mcp.ts';
import {
  defaultSessionDescriptorPath,
  probeWarmSessionDaemon,
  startWarmMcpHttpSession,
  stopWarmSessionDaemon,
  tryEvalViaWarmSession,
} from './mcpHttpSession.ts';
import { renderDslSpec } from './dslSpec.ts';
import { evaluateSinglePass, type EvalExportTargets } from './evalLoop.ts';
import { loadBcadDocument, saveBcadDocumentSafe, toCliRefusal, writeAtomicBytes } from './refusal.ts';
import { buildCommandsSchemas } from './schemas.ts';
import { buildMcpPrintConfig, type McpConfigClient } from './skills.ts';
import { buildDocSnapshot } from './snapshot.ts';
import { startStudioBridgeServer } from './studioBridge.ts';
import { initCadPlugin, startPluginDevServer, verifyCadPlugin } from './plugin-cli.ts';
import {
  WasmPluginApprovalStore,
  WasmPluginError,
  inspectWasmPluginArchive,
  runWasmPluginTransaction,
} from '@barocss/plugin-runtime';
import {
  checkWasmPluginPackage,
  createAllowedFileReader,
  loadWasmPluginArchiveFromPath,
  testWasmPluginPackage,
} from './wasm-plugin-cli.ts';
import {
  PCB_REFUSAL_CODES,
  executePcbCliCommand,
  runPcbFitCheck,
  runPcbImport,
  runPcbRevisionDiff,
} from './pcbLifecycle.ts';
import {
  ASSEMBLY_ROBOT_REFUSAL_CODES,
  createEmptyAssemblyRobotState,
  executeAssemblyRobotCli,
} from './assemblyRobotLifecycle.ts';
import { createStudioDocAssemblyRobotSession } from './assemblyRobotEvaluator.ts';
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
  type OperatorTicketActionKind,
  type OperatorTicketStatus,
  type OperatorTicketTransitionKind,
} from './operatorTicketLifecycle.ts';
import {
  COOPERATIVE_SEQUENCE_REFUSAL_CODES,
  declareCooperativeSequence,
  readRobot,
  verifyCooperativeSequence,
  type CooperativeTaskSequence,
  type CooperativeWorkcellSpec,
} from '@barocss/cad-model/robot';

export const CLI_USAGE = `barocss-cad — Headless CAD CLI & Structured MCP Server

Usage:
  barocss-cad check <file.bcad> [--strict] [--design-rules] [--design-rules-config <rules.json>] [--tolerance-stack <mm>] [--audit [--fail-on info|warning|error] [--allowlist <file.json>]]
      Strict B-rep validity, drawing, assembly, specification, optional assembly design-rules (disassembly/interlock, DOF/over-constraint, tolerance interference, fastener access, state carryover), optional structural audit, and 5-state evidence check (JSON).
      --strict fails non-zero (exit 1) if any check has status NOT_RUN.
      Exit codes: 0 passed, 1 refused/invalid/error/strict-not-run, 2 usage, 3 hard requirement fail.

  barocss-cad audit <file.bcad> [--fail-on info|warning|error] [--allowlist <file.json>] [--pos-tol <mm>] [--rot-tol <deg>]
      Read-only assembly structural audit (duplicate instances, placeholder names, origin-abandoned parts, floating root parts, overlapping fixtures, ambiguous motion names) with severity/exit-code gating (JSON).
      Exit codes: 0 passed, 1 blocking findings or load failure, 2 usage/invalid flag.

  barocss-cad compare-bodies <fileA.bcad|step> <fileB.bcad|step> [--body-a <key>] [--body-b <key>] [--tolerance <mm>] [--spacing <mm>] [--max-points <n>] [--no-boolean-volume] [--out <path>]
      Surface-sampling 3D B-Rep comparison with bidirectional deviation, connected onlyInA/onlyInB regions, and boolean volume provenance (JSON).

  barocss-cad inspect-part <file.bcad|barocad> [--part <name>] [--body <id>] [--vol-rel-err-max <n>] [--out <report.json>]
      Evidence-based single-part inspector returning manifold topology, bbox, fillet/chamfer skipped-edge diagnostics, compile/decompile round-trip error, matched limits, and Gate G0/G2 verdicts (JSON).

  barocss-cad cam <plan|soft-jaw|simulate-stock|backplot|emit-gcode> [file.barocad|file.bcad] [--machine <id>] [--dialect fanuc|grbl|linuxcnc] [--tier preview|verified|releasable] [--verify] [--step-out <jaws.step>] [--html-out <sheet.html>] [--gcode <file.nc>] [--stock-step <mm>] [--out <path>]
      End-to-end CNC CAM pipeline accepting .barocad or .bcad workpieces: toolpath planning, watertight B-Rep soft-jaw AP242 STEP synthesis, multi-dexel stock simulation, G-code backplotting, and release-gated G-code emission (JSON).

  barocss-cad robot <export-usd|annotate-review> <file.barocad|file.bcad|file.urdf|file.xml> [--collision-mode box|convex_hull|multi_convex|exact_mesh] [--name <robot>] [--mode propose|verify_motion] [--token <sha256>] [--waypoints <json|@file>] [--duration <sec>] [--dt <sec>] [--out <path>]
      Sim2Real UsdPhysics OpenUSD export with multi_convex collision decomposition and #4928 Stop-for-Review robot annotation / external motion-clip verification (JSON).

  barocss-cad measure-joints <file.bcad> [--pairs <json|@file>] [--max-air-gap <mm>] [--max-overlap <mm3>] [--out <report.json>]
      Evidence-based joint air-gap & interference measurer returning airGapMm, overlapMm3, airGapFailures, contactWorldPos, correctionDeltaMm, guidance, and Gate G1 verdict (JSON).

  barocss-cad knolling-catalog <file.barocad|file.bcad> [--columns <n>] [--padding <mm>] [--tile-px <px>] [--sheet-out <out.png>] [--doc-out <out.bcad>] [--out <report.json>]
      Single-part exploded Knolling catalog isolating every part on a deterministic grid with monolithic solid checks and optional PNG/BCAD export (JSON).

  barocss-cad compare-crops --rt <rt.png|jpg> --pt <pt.png|jpg> [--ref <ref.png|jpg>] --rois <json|@file> [--coord-mode auto|normalized|pixel] [--max-luma-diff <n>] [--max-hf-ratio <n>] [--no-exclude-bg] [--contact-sheet <out.png>] [--edge-overlay-out <out.png>] [--out <report.json>]
      Evidence-based RT vs PT (and optional reference) ROI crop luminance & Laplacian high-frequency variance comparator with Gate G3 verdict (JSON).

  barocss-cad query-limits [--query <text>] [--domain kernel|grammar|shader|decompile|pbr|assembly] [--status supported|limited|unsupported] [--out <report.json>]
      Query the structured kernel, grammar, shader, decompiler, PBR, and assembly capability/limits registry (JSON).

  barocss-cad mesh-check <file.stl|obj> [--unit mm|cm|m|in] [--strict] [--out <report.json>]
      Diagnose an external triangle mesh file (holes, non-manifold edges, inconsistent winding, fins, floaters, degenerate/duplicate triangles, self-intersections) with non-zero exit on failure.

  barocss-cad readiness <file.bcad|stl|obj> [--unit mm|cm|m|in] [--body <key>] [--min-wall <mm>] [--strict] [--no-brep] [--no-mesh] [--no-dfm] [--no-export] [--out <report.json>]
      Unified manufacturing / print readiness verdict aggregating B-Rep, mesh diagnosis, DFM, and export checks with provenance accounting and itemized score breakdown (JSON).
      Disabling any required check marks it not_run and prevents a ready verdict. Exit codes: 0 ready, 1 not_ready/incomplete/error, 2 usage.

  barocss-cad bom-sourcing <add|compare|status|export-csv|approve|reject> --ledger <ledger.json> [--record <record.json>] [--lines <lines.json>] [--required-specs <specs.json>] [--part <partId>] [--currency <ISO>] [--record-id <id>] [--actor <user>] [--reason <text>] [--now <iso>] [--out <path>]
      BOM vendor sourcing provenance records, structured spec diff, pack-unit cost rollup (excluding unapproved substitutes), consistent purchase CSV export, and user-only substitute approval/rejection (JSON).

  barocss-cad mesh-repair <file.stl|obj> --out <repaired.stl|obj> [--unit mm|cm|m|in] [--strict] [--no-weld] [--no-degenerate] [--no-fins] [--no-orient] [--no-fill] [--no-floaters] [--floater-min-fraction <f>] [--weld-distance <mm>]
      Repair a triangle mesh file into a separate output file (never overwrites source) and emit post-repair re-diagnosis JSON.

  barocss-cad mesh-quad-gate <file.stl|obj> [--unit mm|cm|m|in] [--auto-repair] [--out <quad.obj>] [--weld-distance <mm>] [--max-dihedral-deg <deg>]
      Run the pre-quad-conversion mesh quality gate (blocking vs warning defects, optional non-destructive auto-repair + re-diagnosis, and quad conversion quality report).

  barocss-cad pcb import <board.kicad_pcb> [--name <title>] [--out <doc.bcad>]
  barocss-cad pcb fit-check <doc.bcad|json> <fit-spec.json> [--evaluate] [--out <report.json>]
  barocss-cad pcb diff <current.bcad|json> <candidate.bcad|json> [--current-rev <rev>] [--candidate-rev <rev>] [--tolerance <mm>] [--out <report.json>]
      Import KiCad .kicad_pcb files, verify PCB-to-enclosure mechanical fit (keeping untested items distinct from pass), and compare PCB revisions.

  barocss-cad ticket issue <file.bcad> --action <print|measure|assemble|probe> --point <id> --instruction <text> --expected <val> [--unit <mm>] [--tolerance <tol> | --min <n> --max <n>] [--part <id>] [--instance <id>] [--datum <ref>] [--face <ref>] [--coords <x,y,z>] [--due <iso>] [--temp-c <n>] [--force-n <n>] [--torque-nm <n>] [--speed-mms <n>] [--store <tickets.json>] [--template-out <collect.json>] [--out <out.bcad>]
  barocss-cad ticket list <file.bcad> [--store <tickets.json>] [--status <st>] [--action <act>] [--part <id>] [--overdue] [--stale] [--now <iso>]
  barocss-cad ticket get <file.bcad> --id <ticketId> [--store <tickets.json>] [--now <iso>]
  barocss-cad ticket template <file.bcad> --id <ticketId> [--store <tickets.json>] [--out <collect.json>]
  barocss-cad ticket collect <file.bcad> [--id <ticketId>] (--input <measurement.json> | --measured <val> [--unit <mm>] [--outcome completed|failed] [--by <operatorId>] [--note <text>] [--instrument <name>]) [--store <tickets.json>] [--out <out.bcad>]
  barocss-cad ticket verdict <file.bcad> --id <ticketId> [--store <tickets.json>] [--now <iso>] [--strict]
  barocss-cad ticket <start|overdue|expire|cancel> <file.bcad> --id <ticketId> [--by <id>] [--reason <text>] [--note <text>] [--at <iso>] [--store <tickets.json>] [--out <out.bcad>]
      Delegate physical human actions pinned to design revisions, collect real measurements (CLI or JSON file), and evaluate deterministic verdicts and hash-chained traces.

  barocss-cad assembly <list|check-interference|joint-reach|bom|explode|export> <doc.bcad> [--min-clearance <mm>] [--target <x,y,z>] [--format <step-ap242|urdf|mjcf|sdf|usd>] [--factor <f>] [--summary] [--dof-free-only] [--out <path>]
      Evaluate B-Rep assembly occurrences, pairwise interference/clearance (3-state PASS/FAIL/NOT_RUN), kinematic reach, BOM, and multi-format export.

  barocss-cad robot-sequence <declare|verify> <doc.bcad> [--sequence <sequence.json>] [--sequence-id <id>] [--workcell <workcell.json>] [--samples <n>] [--out <path>]
      Declare and kinematically verify multi-robot cooperative task sequences with rigid grasp attachment tracking, synchronization checks, and swept mesh interference verdicts.

  barocss-cad continuum <fk|ik|interference|export> <doc.bcad|json> [--tensions <json>] [--displacements <json>] [--spool-angles <json>] [--target <x,y,z>] [--rotation <rx,ry,rz>] [--obstacles <json>] [--format urdf|mjcf|sdf|usd]
      Query tendon-driven / flexure continuum mechanism FK, IK, bent-pose interference, or honest simulation export (MJCF/URDF/SDF/USD).

  barocss-cad procurement <export|summary|sync> <doc.bcad> [manifest.json|csv|md] [--format json|csv|markdown] [--currency <ISO>] [--no-made] [--verify-digest] [--prune-orphaned] [--overwrite-newer] [--fail-on-conflict] [-o|--out <path>] [--dry-run]
      Export, summarize, and round-trip synchronize BOM procurement progress manifests (JSON / CSV / Markdown) with SHA-256 receipts and conflict detection.

  barocss-cad export <file.bcad> --format step|stl|glb|svg|dxf|pdf|png|turntable --out <path> [--body <key>] [--sheet <n>] [--name <title>]
                     [--no-verify] [--verify-mode refuse|warn] [--mesh-validation refuse|warn|off]
                     [--theme dark|light] [--width <px>] [--height <px>] [--ssaa 1|2] [--frames <n>] [--fps <n>] [--explode <factor>] [--azimuth <deg>] [--elevation <deg>]
                     [--view front|top|right|left|back|bottom|iso] [--four-views] [--sheet-size A4|A3|ANSI-B|...] [--orientation landscape|portrait] [--no-hidden-lines]
                     [--break-start <mm> --break-end <mm> [--break-gap <mm>] [--break-orientation vertical|horizontal] [--break-style zigzag|curved|straight] [--break-view <id>]] [--break <json>]
      Export evaluated part/assembly/drawing or zero-browser 3D studio PBR PNG / 360° turntable (.png strip or .mp4) to a deterministic artifact.

  barocss-cad export-variants <file.bcad> --out-dir <dir> [--format step|stl|3mf|dxf|pdf|glb|svg] [--formats <csv>] [--rows <csv>] [--filter <text>]
                              [--template '{design}_{configName}_{rowId}.{ext}'] [--design <name>] [--fail-fast] [--no-verify] [--verify-mode refuse|warn]
      Batch-export all or filtered configuration rows across formats and emit deterministic manifest.json & variants.csv reports.

  barocss-cad export-snapshot <file.bcad> [--out <path>]
      Emit deterministic typed JSON geometry snapshot per body (volume, area, bbox, topology, hashes, refusals).

  barocss-cad export-script <file.bcad> [--format json|js|cli] [--out <path>] [--no-commands]
      Export parameters, sketches, features, materials, and assembly hierarchy into a deterministic replayable script.

  barocss-cad replay-script <script.json|script.js|-> [-o <out.bcad>] [--doc <base.bcad>] [--step <out.step>] [--stl <out.stl>] [--check] [--dry-run]
      Replay a deterministic JSON timeline script or JS build script headlessly with Safe Save validation.

  barocss-cad run-script <command-script.json|-> [-o <out.bcad>] [--doc <base.bcad>] [--dry-run]
      Execute a declarative JSON Command Script (schemaVersion: 1) through the unified CadCommandRegistry with atomic rollback.

  barocss-cad design-forms <file.bcad> [--form <id>]
      Inspect embedded declarative JSON design forms (designForms) with prefilled values and visibility.

  barocss-cad apply-design-form <file.bcad> --form <id> --values <json|@file> [-o <out.bcad>] [--no-topology-check]
      Validate and batch-apply values to an embedded design form with strict Safe Save persistence.

  barocss-cad export-command-script <file.bcad> [--out <path>] [--name <title>] [--step <out.step>]
      Reverse-export a parametric .bcad timeline into a reproducible JSON Command Script (schemaVersion: 1).

  barocss-cad commands [--schemas] [--group <name>] [--id <id>] [--out <path>]
      Emit machine-readable JSON Schemas for modeling, assembly, inspection, and MCP commands.

  barocss-cad spec [domain] [--id <cmd>] [--json]
      Emit the ultra-compact BaroCAD DSL specification (<= 1,000 tokens default) or drill down by domain (assembly|sheet|drawing|cae|queries|export|modeling|sketch) or command --id.

  barocss-cad eval <script|doc.bcad|-> [--json] [--doc <base.bcad>] [--out <out.bcad>] [--step <out.step>] [--stl <out.stl>] [--glb <out.glb>] [--drawing-svg <out.svg>] [--allow-interference] [--no-warm] [--state <file>]
      Single-pass evaluation with strict B-Rep topology metrics, step-delta semantic hints, failureSignature, optional single-pass exports, and automatic warm session serve routing.
      With --json, streams NDJSON lines: {"kind":"body",...} -> {"kind":"hint",...} -> {"kind":"verdict",...}.
      Exit codes: 0 passed, 1 refused/invalid/error, 2 usage, 3 hard requirement fail.

  barocss-cad run <script.js|script.json|-> [-o <out.bcad>] [--doc <base.bcad>] [--step <out.step>] [--stl <out.stl>] [--check] [--dry-run]
      Evaluate a parametric build script or timeline script headlessly.

  barocss-cad mcp [--structured] [--tools core|full] [--compact] [--param-check off|warn|strict] [--allow-dir <dir>]... [--doc <file.bcad>] [--workspace <dir>] [--bridge-url <url>] [--step-log <file.jsonl>] [--plugin <path-or-specifier>]...
      Run stdio JSON-RPC 2.0 MCP server (initialize, tools/list, tools/call; default --tools core exposes 10 core tools + discovered --plugin tools).

  barocss-cad mcp --print-config [--client claude|codex|cursor|all] [--command <bin>] [--doc <file.bcad>] [--workspace <dir>]
      Print ready-to-paste MCP client configuration snippets for Claude Code, Cursor, and OpenAI Codex.

  barocss-cad init [--client claude|codex|copilot|all] [--scope user|project] [--workflows] [--workspace <dir>] [--doc <file.bcad>] [--bridge-url <url>] [--dry-run]
      Install official barocss-cad SKILL.md (plus optional outcome workflow skills) and register stdio MCP server for Claude Code, OpenAI Codex, and/or GitHub Copilot.

  barocss-cad studio [file.bcad|workspaceDir] [--port <n>] [--host <addr>] [--static-dir <dist>]
      Run standalone bi-directional SSE Live CAD Studio bridge for instant MCP sync & selection handoff.

  barocss-cad plugin init <name> [--dir <out>] [--category <features|parts|frames|sheet-metal|dfm|drawings>] [--force]
      Scaffold a standalone zero-clone @barocss/cad/plugin v2 repository with tests and CI workflow.

  barocss-cad plugin verify [dir] [--json] [--manifest-out <file>] [--entry-url <url>]
      Verify manifest, license, security rules, <= 250 KB bundle, sha384 SRI, and isolated SPI v2 runtime checks.

  barocss-cad plugin dev [dir] [--port 4173] [--host 127.0.0.1]
      Start a CORS local ESM dev server serving /plugin.mjs & /manifest.json for live Studio testing.

  barocss-cad plugin inspect <dir|file.zip>
      Inspect a sandboxed WASM plugin without compiling or executing code, printing manifest, permissions, budgets, UI slots, approvalHash, and archiveHash.

  barocss-cad plugin install <dir|file.zip> [--dry-run] [--approval-hash <sha256>] [--archive-hash <sha256>]
      Dry-run inspect or verify explicit content-hash approval for a sandboxed WASM plugin package.

  barocss-cad plugin check <dir|file.zip> [--json]
      Inspect a sandboxed WASM plugin manifest, permissions, budgets, UI slots, and static WASM safety without executing code.

  barocss-cad plugin test <dir|file.zip> [--json]
      Run a sandboxed WASM plugin test suite headlessly against an isolated scratch document with single-step Undo/Redo verification.

  barocss-cad plugin run <dir|file.zip> <entryId> --approval-hash <sha256> --archive-hash <sha256> [--input <json>] [--doc <in.bcad>] [-o <out.bcad>]
      Execute an approved sandboxed WASM plugin entry in an atomic scratch transaction against a document.

  barocss-cad cache save <file.bcad> -o <out.bcad> --cache embedded|store|none [--cache-dir <dir>] [--format bcadpack|zip] [--commit <sha>]
      Save a document using trusted lossless warm cache separation (embedded / local content-addressed store / none).

  barocss-cad cache inspect <file.bcad> [--cache-dir <dir>] [--commit <sha>]
      Open a document using embedded -> local store -> cold rebuild lookup and report cache adoption & preserved plugins/<plugin-id>/ entries.

  barocss-cad session serve [--doc <file.bcad>] [--workspace <dir>] [--port 4380] [--host 127.0.0.1] [--state <file>] [--tools core|full] [--param-check warn|strict|off]
      Start a shared warm loopback Streamable HTTP MCP session daemon (Bearer token + DNS rebinding guard + FIFO + revision conflict detection).

  barocss-cad session status [--state <file>]
      Query status and current document.revision of a running warm session daemon.

  barocss-cad session stop [--state <file>]
      Gracefully stop a running warm session daemon and clean its 0o600 descriptor.
`;

function writeOut(data: unknown, pretty = true): void {
  process.stdout.write(`${pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data)}\n`);
}

function writeErr(message: string): void {
  process.stderr.write(`${message}\n`);
}

function getFlagValue(argv: readonly string[], names: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    for (const flag of names) {
      if (arg === flag && i + 1 < argv.length) return argv[i + 1];
      if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

function getFlagValues(argv: readonly string[], names: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    for (const flag of names) {
      if (arg === flag && i + 1 < argv.length) {
        out.push(argv[i + 1]);
        i++;
        break;
      }
      if (arg.startsWith(`${flag}=`)) {
        out.push(arg.slice(flag.length + 1));
        break;
      }
    }
  }
  return out;
}

function firstPositional(argv: readonly string[], valueFlags: ReadonlySet<string>): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (valueFlags.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') continue;
    return arg;
  }
  return undefined;
}

async function readAllStdin(): Promise<string> {
  let out = '';
  for await (const chunk of process.stdin) {
    out += chunk;
  }
  return out;
}

async function handleSpec(argv: readonly string[]): Promise<number> {
  const valueFlags = new Set(['--id']);
  const domain = firstPositional(argv, valueFlags);
  const id = getFlagValue(argv, ['--id']);
  const asJson = argv.includes('--json');

  try {
    const rendered = renderDslSpec({
      ...(domain !== undefined ? { domain } : {}),
      ...(id !== undefined ? { id } : {}),
      json: asJson,
    });
    if (asJson) {
      writeOut(rendered);
    } else {
      process.stdout.write(`${rendered.text}\n`);
    }
    return 0;
  } catch (err) {
    const refusal = toCliRefusal(err, 'SPEC_ERROR');
    if (asJson) {
      writeOut({ ok: false, refusal });
    } else {
      writeErr(refusal.message);
    }
    return 1;
  }
}

async function handleEval(argv: readonly string[]): Promise<number> {
  const valueFlags = new Set([
    '--doc',
    '-o',
    '--out',
    '--step',
    '--stl',
    '--glb',
    '--drawing-svg',
    '--state',
  ]);
  const target = firstPositional(argv, valueFlags);
  if (!target) {
    writeErr(
      'usage: barocss-cad eval <script|doc.bcad|-> [--json] [--doc <base.bcad>] [-o|--out <out.bcad>] [--step <out.step>] [--stl <out.stl>] [--glb <out.glb>] [--drawing-svg <out.svg>] [--allow-interference] [--no-warm] [--state <file>]',
    );
    return 2;
  }

  const asJson = argv.includes('--json');
  const allowInterference = argv.includes('--allow-interference');
  const noWarm = argv.includes('--no-warm');
  const statePath = getFlagValue(argv, ['--state']);
  const basePath = getFlagValue(argv, ['--doc']);

  const outBcad = getFlagValue(argv, ['-o', '--out']);
  const outStep = getFlagValue(argv, ['--step']);
  const outStl = getFlagValue(argv, ['--stl']);
  const outGlb = getFlagValue(argv, ['--glb']);
  const outSvg = getFlagValue(argv, ['--drawing-svg']);
  const hasExports = Boolean(outBcad || outStep || outStl || outGlb || outSvg);
  const exportsTarget: EvalExportTargets | undefined = hasExports
    ? {
        ...(outBcad ? { out: resolve(outBcad) } : {}),
        ...(outStep ? { step: resolve(outStep) } : {}),
        ...(outStl ? { stl: resolve(outStl) } : {}),
        ...(outGlb ? { glb: resolve(outGlb) } : {}),
        ...(outSvg ? { drawingSvg: resolve(outSvg) } : {}),
      }
    : undefined;

  const emitFailure = (refusal: ReturnType<typeof toCliRefusal>): number => {
    const verdict = {
      kind: 'verdict' as const,
      schema: 'barocss-cad-eval' as const,
      version: 1 as const,
      ok: false,
      exitCode: 1 as const,
      revision: '',
      digest: '',
      elapsedMs: 0,
      evalPassCount: 0,
      routedVia: 'in-process' as const,
      bodyCount: 0,
      hintCount: 0,
      interferingPairs: [],
      minClearanceMm: null,
      requirements: { present: false, ok: true, hardFail: false, passCount: 0, failCount: 0, unknownCount: 0 },
      failureSignature: refusal.code,
      refusals: [refusal],
      wrote: [],
    };
    if (asJson) {
      process.stdout.write(`${JSON.stringify(verdict)}\n`);
    } else {
      writeOut({ ok: false, refusal });
    }
    return 1;
  };

  let source: string | undefined;
  let doc: StudioDoc | undefined;

  const isBcadFile = target !== '-' && target.toLowerCase().endsWith('.bcad');
  if (isBcadFile) {
    const loaded = await loadBcadDocument(target);
    if (!loaded.ok) return emitFailure(loaded.refusal);
    doc = loaded.doc;
  } else {
    try {
      source = target === '-' ? await readAllStdin() : readFileSync(resolve(target), 'utf8');
    } catch (err) {
      return emitFailure(toCliRefusal(err, 'SCRIPT_READ_ERROR'));
    }
    if (basePath) {
      const loaded = await loadBcadDocument(basePath);
      if (!loaded.ok) return emitFailure(loaded.refusal);
      doc = loaded.doc;
    }
  }

  // Transparent warm-daemon auto-routing when `session serve` is running locally (#4927)
  if (!noWarm) {
    const warmRes = await tryEvalViaWarmSession(
      {
        ...(source !== undefined ? { source } : {}),
        ...(doc !== undefined ? { doc } : {}),
        allowAssembly: true,
        allowInterference,
        ...(exportsTarget ? { exports: exportsTarget } : {}),
      },
      { ...(statePath ? { descriptorPath: statePath } : {}) },
    );
    if (warmRes.routed) {
      if (asJson) {
        process.stdout.write(warmRes.ndjson);
      } else {
        writeOut({
          bodies: warmRes.bodies,
          hints: warmRes.hints,
          verdict: warmRes.verdict,
          warmRoundTripMs: warmRes.roundTripMs,
        });
      }
      return warmRes.verdict.exitCode;
    }
  }

  try {
    const res = await evaluateSinglePass({
      ...(source !== undefined ? { source } : {}),
      ...(doc !== undefined ? { doc } : {}),
      allowAssembly: true,
      allowInterference,
      ...(exportsTarget ? { exports: exportsTarget } : {}),
      routedVia: 'in-process',
    });
    if (asJson) {
      process.stdout.write(res.ndjson);
    } else {
      writeOut({
        bodies: res.bodies,
        hints: res.hints,
        verdict: res.verdict,
      });
    }
    return res.verdict.exitCode;
  } catch (err) {
    return emitFailure(toCliRefusal(err, 'EVAL_FAILED'));
  }
}

async function handleRun(argv: readonly string[]): Promise<number> {
  const valueFlags = new Set(['-o', '--out', '--doc', '--step', '--stl']);
  const scriptPath = firstPositional(argv, valueFlags);
  if (!scriptPath) {
    writeErr('usage: barocss-cad run <script.js|-> [-o out.bcad] [--doc base.bcad] [--step out.step] [--stl out.stl] [--check] [--dry-run]');
    return 2;
  }

  let source: string;
  try {
    source = scriptPath === '-' ? await readAllStdin() : readFileSync(resolve(scriptPath), 'utf8');
  } catch (error) {
    writeOut({ ok: false, refusal: toCliRefusal(error, 'SCRIPT_READ_ERROR') });
    return 1;
  }

  const basePath = getFlagValue(argv, ['--doc']);
  let baseDoc: StudioDoc = emptyDoc();
  if (basePath) {
    const loaded = await loadBcadDocument(basePath);
    if (!loaded.ok) {
      writeOut({ ok: false, refusal: loaded.refusal });
      return 1;
    }
    baseDoc = loaded.doc;
  }

  const dryRun = argv.includes('--dry-run');
  const startEv = evaluateDoc(baseDoc, 0, 8, false);
  const startBodies = startEv.ok ? startEv.bodies : [];
  const evaluate = async (d: StudioDoc): Promise<EvalResult | null> => evaluateDoc(d, 0, 8, false);

  let isTimelineJson = false;
  const trimmed = source.trimStart();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(source) as { schema?: unknown };
      isTimelineJson = parsed?.schema === TIMELINE_SCRIPT_SCHEMA;
    } catch {
      isTimelineJson = false;
    }
  }

  let nextDoc: StudioDoc;
  if (isTimelineJson) {
    try {
      const replayed = await replayTimelineScript(source, evaluate, { baseDoc, format: 'json' });
      nextDoc = replayed.doc;
    } catch (error) {
      writeOut({ ok: false, refusal: toCliRefusal(error, 'SCRIPT_REFUSED') });
      return 1;
    }
  } else {
    const outcome = await dispatchTool(
      {
        doc: baseDoc,
        bodies: startBodies,
        turns: [],
        turnBase: baseDoc,
      },
      'run_script',
      { source, dryRun },
      evaluate,
    );
    const body = JSON.parse(outcome.content) as Record<string, unknown>;
    if (outcome.isError) {
      const msg = typeof body.error === 'string' ? body.error : 'Script execution refused.';
      writeOut({
        ok: false,
        refusal: toCliRefusal(new Error(msg), 'SCRIPT_REFUSED'),
        ...(typeof body.line === 'number' ? { line: body.line, col: body.col } : {}),
      });
      return 1;
    }
    nextDoc = outcome.state.doc;
  }

  const wrote: string[] = [];
  if (!dryRun) {
    try {
      const outBcad = getFlagValue(argv, ['-o', '--out']);
      if (outBcad) wrote.push((await saveBcadDocumentSafe(outBcad, nextDoc)).path);
      const outStep = getFlagValue(argv, ['--step']);
      if (outStep) wrote.push(exportDocument(nextDoc, { format: 'step', out: outStep }).out);
      const outStl = getFlagValue(argv, ['--stl']);
      if (outStl) wrote.push(exportDocument(nextDoc, { format: 'stl', out: outStl }).out);
    } catch (error) {
      writeOut({ ok: false, refusal: toCliRefusal(error, 'EXPORT_ERROR') });
      return 1;
    }
  }

  const checkReport = argv.includes('--check') ? await checkDocument(nextDoc) : undefined;
  writeOut({
    schema: 'barocss-cad-run',
    version: 1,
    ok: checkReport ? checkReport.ok : true,
    ...(dryRun ? { dryRun: true } : {}),
    revision: revisionOf(nextDoc),
    digest: digestOf(nextDoc),
    wrote,
    ...(checkReport ? { check: checkReport } : {}),
  });
  return checkReport ? checkReport.exitCode : 0;
}

function parseAuditCliFlags(
  args: readonly string[],
): { options: AssemblyStructureAuditOptions } | { error: string } {
  const failOnRaw = getFlagValue(args, ['--fail-on'])?.toLowerCase();
  let failOnSeverity: AuditSeverity | undefined;
  if (failOnRaw !== undefined) {
    if (failOnRaw !== 'info' && failOnRaw !== 'warning' && failOnRaw !== 'error') {
      return { error: `invalid --fail-on "${failOnRaw}" (expected info | warning | error)` };
    }
    failOnSeverity = failOnRaw;
  }
  const posTolRaw = getFlagValue(args, ['--pos-tol']);
  let posTolMm: number | undefined;
  if (posTolRaw !== undefined) {
    const trimmed = posTolRaw.trim();
    const n = Number(trimmed);
    if (trimmed.length === 0 || !Number.isFinite(n) || n < 0) {
      return { error: `invalid --pos-tol "${posTolRaw}" (expected finite number >= 0)` };
    }
    posTolMm = n;
  }
  const rotTolRaw = getFlagValue(args, ['--rot-tol']);
  let rotTolDeg: number | undefined;
  if (rotTolRaw !== undefined) {
    const trimmed = rotTolRaw.trim();
    const n = Number(trimmed);
    if (trimmed.length === 0 || !Number.isFinite(n) || n < 0) {
      return { error: `invalid --rot-tol "${rotTolRaw}" (expected finite number >= 0)` };
    }
    rotTolDeg = n;
  }
  const allowlistPath = getFlagValue(args, ['--allowlist']);
  let allowlist: readonly AuditAllowlistEntry[] | undefined;
  if (allowlistPath !== undefined) {
    const absPath = resolve(allowlistPath);
    if (!existsSync(absPath)) {
      return { error: `allowlist file not found: ${allowlistPath}` };
    }
    try {
      const parsed = JSON.parse(readFileSync(absPath, 'utf8'));
      allowlist = parseAuditAllowlistJson(parsed);
    } catch (error) {
      return { error: `invalid allowlist JSON (${allowlistPath}): ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return {
    options: {
      ...(failOnSeverity ? { failOnSeverity } : {}),
      ...(posTolMm !== undefined ? { posTolMm } : {}),
      ...(rotTolDeg !== undefined ? { rotTolDeg } : {}),
      ...(allowlist ? { allowlist } : {}),
    },
  };
}

/** Main CLI entrypoint for `barocss-cad`. Returns POSIX process exit code. */
export async function runCli(argv: readonly string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    process.stdout.write(`${CLI_USAGE}\n`);
    return 0;
  }

  if (sub === 'check') {
    const valueFlags = new Set<string>(['--design-rules-config', '--tolerance-stack', '--fail-on', '--allowlist', '--pos-tol', '--rot-tol']);
    const file = firstPositional(rest, valueFlags);
    const strict = rest.includes('--strict');
    const enableDesignRulesFlag = rest.includes('--design-rules');
    const designRulesConfigPath = getFlagValue(rest, ['--design-rules-config']);
    const toleranceStackRaw = getFlagValue(rest, ['--tolerance-stack']);
    const enableAudit = rest.includes('--audit');
    if (!file) {
      writeErr('usage: barocss-cad check <file.bcad> [--strict] [--design-rules] [--design-rules-config <rules.json>] [--tolerance-stack <mm>] [--audit [--fail-on info|warning|error] [--allowlist <file.json>]]');
      return 2;
    }
    let designRules: boolean | DocDesignRulesOptions | undefined;
    if (enableDesignRulesFlag || designRulesConfigPath !== undefined || toleranceStackRaw !== undefined) {
      let configObj: Record<string, unknown> = {};
      if (designRulesConfigPath !== undefined) {
        const absCfg = resolve(designRulesConfigPath);
        if (!existsSync(absCfg)) {
          writeOut({
            schema: 'barocss-cad-check',
            version: 1,
            ok: false,
            exitCode: 1,
            file,
            refusals: [{ code: 'FILE_NOT_FOUND', message: `Design rules config not found: ${absCfg}` }],
          });
          return 1;
        }
        try {
          const parsedCfg = JSON.parse(readFileSync(absCfg, 'utf8'));
          if (!parsedCfg || typeof parsedCfg !== 'object' || Array.isArray(parsedCfg)) {
            throw new Error('Design rules config JSON must be an object.');
          }
          configObj = parsedCfg as Record<string, unknown>;
        } catch (err) {
          writeOut({
            schema: 'barocss-cad-check',
            version: 1,
            ok: false,
            exitCode: 1,
            file,
            refusals: [toCliRefusal(err, 'INVALID_JSON')],
          });
          return 1;
        }
      }
      if (toleranceStackRaw !== undefined) {
        const stackMm = Number(toleranceStackRaw);
        if (!Number.isFinite(stackMm) || stackMm < 0) {
          writeErr(`Invalid --tolerance-stack "${toleranceStackRaw}": expected non-negative finite number (mm).`);
          return 2;
        }
        configObj = { ...configObj, defaultToleranceStackMm: stackMm };
      }
      designRules = Object.keys(configObj).length > 0 ? (configObj as unknown as DocDesignRulesOptions) : true;
    }
    let auditOpt: boolean | AssemblyStructureAuditOptions | undefined;
    if (enableAudit) {
      const parsed = parseAuditCliFlags(rest);
      if ('error' in parsed) {
        writeErr(parsed.error);
        return 2;
      }
      auditOpt = parsed.options;
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ schema: 'barocss-cad-check', version: 1, ok: false, exitCode: 1, file, refusals: [loaded.refusal] });
      return 1;
    }
    const report = await checkDocument(loaded.doc, loaded.path, {
      strict,
      surface: 'cli',
      ...(designRules !== undefined ? { designRules } : {}),
      ...(auditOpt ? { audit: auditOpt } : {}),
    });
    writeOut(report);
    return report.exitCode;
  }

  if (sub === 'audit') {
    const auditValueFlags = new Set(['--fail-on', '--allowlist', '--pos-tol', '--rot-tol']);
    const file = firstPositional(rest, auditValueFlags);
    if (!file) {
      writeErr('usage: barocss-cad audit <file.bcad> [--fail-on info|warning|error] [--allowlist <file.json>] [--pos-tol <mm>] [--rot-tol <deg>]');
      return 2;
    }
    const parsed = parseAuditCliFlags(rest);
    if ('error' in parsed) {
      writeErr(parsed.error);
      return 2;
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({
        schema: 'barocss-assembly-structure-audit',
        version: 1,
        readOnly: true,
        passed: false,
        exitCode: 1,
        file,
        refusals: [loaded.refusal],
      });
      return 1;
    }
    const report = auditAssemblyStructure(loaded.doc, parsed.options);
    writeOut({ ...report, file: loaded.path });
    return report.exitCode;
  }

  if (sub === 'procurement') {
    const action = rest[0];
    const actionArgs = rest.slice(1);
    const valueFlags = new Set(['--format', '-f', '--currency', '--out', '-o']);
    const positionals: string[] = [];
    for (let i = 0; i < actionArgs.length; i++) {
      const tok = actionArgs[i];
      if (valueFlags.has(tok)) {
        i++;
        continue;
      }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }

    const formatRaw = getFlagValue(actionArgs, ['--format', '-f'])?.toLowerCase();
    let format: ProcurementManifestFormat | undefined;
    if (formatRaw !== undefined) {
      if (formatRaw !== 'json' && formatRaw !== 'csv' && formatRaw !== 'markdown') {
        writeErr(`Invalid --format "${formatRaw}" (expected json | csv | markdown).`);
        return 2;
      }
      format = formatRaw;
    }
    const currency = getFlagValue(actionArgs, ['--currency']);
    const outPath = getFlagValue(actionArgs, ['--out', '-o']);
    const includeMade = !actionArgs.includes('--no-made');

    if (action !== 'export' && action !== 'summary' && action !== 'sync') {
      writeErr('usage: barocss-cad procurement <export|summary|sync> <doc.bcad> [manifest.json|csv|md] [--format json|csv|markdown] [--currency <ISO>] [-o|--out <path>]');
      return 2;
    }

    const docFile = positionals[0];
    if (!docFile) {
      writeErr(`usage: barocss-cad procurement ${action} <doc.bcad>${action === 'sync' ? ' <manifest.json|csv|md>' : ''}`);
      return 2;
    }
    const loaded = await loadBcadDocument(docFile);
    if (!loaded.ok) {
      writeOut({ schema: 'barocss-procurement-cli', version: 1, command: action, ok: false, file: docFile, refusals: [loaded.refusal] });
      return 1;
    }

    try {
      const panel = bomPanelDataOf(loaded.doc, (d) => evaluateDoc(d, 0, 8, false), 'part');
      if (action === 'summary') {
        const summary = summarizeProcurement(
          { doc: loaded.doc, bom: panel.bom, made: includeMade ? panel.made : undefined },
          { ...(currency ? { defaultCurrency: currency } : {}) },
        );
        writeOut({
          schema: 'barocss-procurement-cli',
          version: 1,
          command: 'summary',
          ok: true,
          file: loaded.path,
          summary,
        });
        return 0;
      }

      if (action === 'export') {
        const exported = exportProcurementManifest(
          { doc: loaded.doc, bom: panel.bom, made: includeMade ? panel.made : undefined },
          {
            format: format ?? 'json',
            includeMade,
            ...(currency ? { defaultCurrency: currency } : {}),
          },
        );
        let wrote: string | undefined;
        if (outPath) {
          wrote = writeAtomicBytes(outPath, new TextEncoder().encode(exported.text)).path;
        }
        writeOut({
          schema: 'barocss-procurement-cli',
          version: 1,
          command: 'export',
          ok: true,
          file: loaded.path,
          format: exported.format,
          filename: exported.filename,
          sha256: exported.sha256,
          textSha256: exported.textSha256,
          summary: exported.manifest.summary,
          ...(wrote ? { wrote } : { text: exported.text }),
        });
        return 0;
      }

      // action === 'sync'
      const manifestPath = positionals[1];
      if (!manifestPath) {
        writeErr('usage: barocss-cad procurement sync <doc.bcad> <manifest.json|csv|md> [--format json|csv|markdown] [-o|--out <out.bcad>] [--dry-run]');
        return 2;
      }
      const absManifest = resolve(manifestPath);
      if (!existsSync(absManifest)) {
        writeOut({
          schema: 'barocss-procurement-cli',
          version: 1,
          command: 'sync',
          ok: false,
          file: loaded.path,
          refusals: [{ code: 'FILE_NOT_FOUND', message: `Manifest file not found: ${manifestPath}` }],
        });
        return 1;
      }
      const manifestRaw = readFileSync(absManifest, 'utf8');
      const dryRun = actionArgs.includes('--dry-run');
      const failOnConflict = actionArgs.includes('--fail-on-conflict');
      const synced = syncProcurementManifest(loaded.doc, panel, manifestRaw, {
        ...(format ? { format } : {}),
        includeMade,
        ...(currency ? { defaultCurrency: currency } : {}),
        verifyDigest: actionArgs.includes('--verify-digest'),
        pruneOrphaned: actionArgs.includes('--prune-orphaned'),
        overwriteNewer: actionArgs.includes('--overwrite-newer'),
      });
      let wrote: string | undefined;
      if (outPath && !dryRun && !(failOnConflict && synced.receipt.hasConflicts)) {
        const saved = await saveBcadDocumentSafe(outPath, synced.doc);
        wrote = saved.path;
      }
      const ok = !(failOnConflict && synced.receipt.hasConflicts);
      writeOut({
        schema: 'barocss-procurement-cli',
        version: 1,
        command: 'sync',
        ok,
        file: loaded.path,
        manifestFile: absManifest,
        ...(dryRun ? { dryRun: true } : {}),
        ...(wrote ? { wrote } : {}),
        receipt: synced.receipt,
        summary: synced.summary,
      });
      return ok ? 0 : 1;
    } catch (error) {
      writeOut({
        schema: 'barocss-procurement-cli',
        version: 1,
        command: action,
        ok: false,
        file: loaded.path,
        refusals: [toCliRefusal(error, 'PROCUREMENT_ERROR')],
      });
      return 1;
    }
  }

  if (sub === 'export') {
    const valueFlags = new Set([
      '--format', '-f', '--out', '-o', '--body', '--sheet', '--name', '--collision-mode',
      '--verify-mode', '--mesh-validation',
      '--theme', '--width', '--height', '--ssaa', '--frames', '--fps', '--explode', '--azimuth', '--elevation',
      '--view', '--sheet-size', '--orientation',
      '--break', '--break-start', '--break-end', '--break-gap', '--break-orientation', '--break-style', '--break-view',
    ]);
    const file = firstPositional(rest, valueFlags);
    const formatRaw = getFlagValue(rest, ['--format', '-f'])?.toLowerCase();
    const outPath = getFlagValue(rest, ['--out', '-o']);
    const body = getFlagValue(rest, ['--body']);
    const sheetRaw = getFlagValue(rest, ['--sheet']);
    const name = getFlagValue(rest, ['--name']);
    const collisionModeRaw = getFlagValue(rest, ['--collision-mode'])?.toLowerCase();
    const noVerify = rest.includes('--no-verify');
    const verifyModeRaw = getFlagValue(rest, ['--verify-mode'])?.toLowerCase();
    const meshValidationRaw = getFlagValue(rest, ['--mesh-validation'])?.toLowerCase();
    const themeRaw = getFlagValue(rest, ['--theme'])?.toLowerCase();
    const widthRaw = getFlagValue(rest, ['--width']);
    const heightRaw = getFlagValue(rest, ['--height']);
    const ssaaRaw = getFlagValue(rest, ['--ssaa']);
    const framesRaw = getFlagValue(rest, ['--frames']);
    const fpsRaw = getFlagValue(rest, ['--fps']);
    const explodeRaw = getFlagValue(rest, ['--explode']);
    const azimuthRaw = getFlagValue(rest, ['--azimuth']);
    const elevationRaw = getFlagValue(rest, ['--elevation']);
    const viewRaw = getFlagValue(rest, ['--view'])?.toLowerCase();
    const fourViews = rest.includes('--four-views');
    const sheetSizeRaw = getFlagValue(rest, ['--sheet-size'])?.toUpperCase();
    const orientationRaw = getFlagValue(rest, ['--orientation'])?.toLowerCase();
    const noHiddenLines = rest.includes('--no-hidden-lines');
    const breakJsonRaw = getFlagValue(rest, ['--break']);
    const breakStartRaw = getFlagValue(rest, ['--break-start']);
    const breakEndRaw = getFlagValue(rest, ['--break-end']);
    const breakGapRaw = getFlagValue(rest, ['--break-gap']);
    const breakOrientRaw = getFlagValue(rest, ['--break-orientation'])?.toLowerCase();
    const breakStyleRaw = getFlagValue(rest, ['--break-style'])?.toLowerCase();
    const breakViewRaw = getFlagValue(rest, ['--break-view'])?.toLowerCase();

    if (!file || !formatRaw || !outPath) {
      writeErr('usage: barocss-cad export <file.bcad> --format step|stl|glb|svg|dxf|pdf|png|turntable --out <path>');
      return 2;
    }
    if (!EXPORT_FORMATS.includes(formatRaw as ExportFormat)) {
      writeErr(`Unsupported --format "${formatRaw}". Expected one of: ${EXPORT_FORMATS.join(', ')}.`);
      return 2;
    }
    let sheet: number | undefined;
    if (sheetRaw !== undefined) {
      sheet = Number(sheetRaw);
      if (!Number.isInteger(sheet) || sheet < 1) {
        writeErr(`Invalid --sheet "${sheetRaw}" (expected positive integer).`);
        return 2;
      }
    }
    if (viewRaw !== undefined && !isValidDrawingView(viewRaw)) {
      writeErr(`Invalid --view "${viewRaw}". Expected front, back, top, bottom, right, left, or iso.`);
      return 2;
    }
    if (sheetSizeRaw !== undefined && !isValidSheetSizeName(sheetSizeRaw)) {
      writeErr(`Invalid --sheet-size "${sheetSizeRaw}". Expected A4..A0 or ANSI-A..ANSI-D.`);
      return 2;
    }
    if (orientationRaw !== undefined && orientationRaw !== 'landscape' && orientationRaw !== 'portrait') {
      writeErr(`Invalid --orientation "${orientationRaw}". Expected landscape or portrait.`);
      return 2;
    }
    if (verifyModeRaw !== undefined && verifyModeRaw !== 'refuse' && verifyModeRaw !== 'warn') {
      writeErr(`Invalid --verify-mode "${verifyModeRaw}". Expected refuse or warn.`);
      return 2;
    }
    if (meshValidationRaw !== undefined && meshValidationRaw !== 'refuse' && meshValidationRaw !== 'warn' && meshValidationRaw !== 'off') {
      writeErr(`Invalid --mesh-validation "${meshValidationRaw}". Expected refuse, warn, or off.`);
      return 2;
    }
    if (themeRaw !== undefined && themeRaw !== 'dark' && themeRaw !== 'light') {
      writeErr(`Invalid --theme "${themeRaw}". Expected dark or light.`);
      return 2;
    }
    const parseOptInt = (raw: string | undefined, flag: string, min: number, max: number): number | 'err' | undefined => {
      if (raw === undefined) return undefined;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min || n > max) {
        writeErr(`Invalid ${flag} "${raw}" (expected integer in ${min}..${max}).`);
        return 'err';
      }
      return n;
    };
    const parseOptFloat = (raw: string | undefined, flag: string, min?: number): number | 'err' | undefined => {
      if (raw === undefined) return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n) || (min !== undefined && n < min)) {
        writeErr(`Invalid ${flag} "${raw}" (expected finite number${min !== undefined ? ` >= ${min}` : ''}).`);
        return 'err';
      }
      return n;
    };
    const width = parseOptInt(widthRaw, '--width', 32, 4096);
    const height = parseOptInt(heightRaw, '--height', 32, 4096);
    const ssaa = parseOptInt(ssaaRaw, '--ssaa', 1, 2);
    const frames = parseOptInt(framesRaw, '--frames', 2, 120);
    const fps = parseOptInt(fpsRaw, '--fps', 1, 60);
    const explode = parseOptFloat(explodeRaw, '--explode', 0);
    const azimuthDeg = parseOptFloat(azimuthRaw, '--azimuth');
    const elevationDeg = parseOptFloat(elevationRaw, '--elevation');
    if (
      width === 'err' || height === 'err' || ssaa === 'err' || frames === 'err' || fps === 'err'
      || explode === 'err' || azimuthDeg === 'err' || elevationDeg === 'err'
    ) {
      return 2;
    }

    let breakView: ExportBreakViewOptions | undefined;
    if (breakJsonRaw !== undefined || breakStartRaw !== undefined || breakEndRaw !== undefined) {
      try {
        if (breakJsonRaw !== undefined) {
          breakView = parseBreakViewOptions(JSON.parse(breakJsonRaw));
        } else {
          if (breakStartRaw === undefined || breakEndRaw === undefined) {
            writeErr('Both --break-start and --break-end are required when specifying a break view.');
            return 2;
          }
          const rawObj: Record<string, unknown> = {
            start: Number(breakStartRaw),
            end: Number(breakEndRaw),
            ...(breakGapRaw !== undefined ? { gap: Number(breakGapRaw) } : {}),
            ...(breakOrientRaw !== undefined ? { orientation: breakOrientRaw } : {}),
            ...(breakStyleRaw !== undefined ? { style: breakStyleRaw } : {}),
            ...(breakViewRaw !== undefined ? { viewId: breakViewRaw } : {}),
          };
          breakView = parseBreakViewOptions(rawObj);
        }
      } catch (err) {
        writeErr(err instanceof Error ? err.message : String(err));
        return 2;
      }
    }

    if (formatRaw === 'usd' && file.toLowerCase().endsWith('.barocad')) {
      try {
        const collisionMode = validateCliCollisionMode(collisionModeRaw, '--collision-mode');
        const resolved = await resolveRobotAssembly({ docPath: resolve(file) });
        const usdReport = exportRobotUsdFromAssembly(resolved, {
          ...(name ? { name } : {}),
          ...(collisionMode ? { collisionMode } : {}),
          out: resolve(outPath),
        });
        writeOut({
          schema: 'barocss-cad-export',
          version: 1,
          ok: true,
          format: 'usd',
          out: usdReport.out,
          bytes: usdReport.bytes,
          sha256: usdReport.usdaSha256,
          metadata: {
            collisionMode: usdReport.collisionMode,
            linkCount: usdReport.linkCount,
            jointCount: usdReport.jointCount,
            collisionPrimCount: usdReport.collisionPrimCount,
            multiConvexHullCount: usdReport.multiConvexHullCount,
            notes: usdReport.notes,
          },
        });
        return 0;
      } catch (error) {
        writeOut({ schema: 'barocss-cad-export', version: 1, ok: false, refusal: toCliRefusal(error, 'EXPORT_FAILED') });
        return 1;
      }
    }

    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ schema: 'barocss-cad-export', version: 1, ok: false, refusal: loaded.refusal });
      return 1;
    }
    try {
      const collisionMode = validateCliCollisionMode(collisionModeRaw, '--collision-mode');
      const result = exportDocument(loaded.doc, {
        format: formatRaw as ExportFormat,
        out: outPath,
        ...(body ? { body } : {}),
        ...(sheet !== undefined ? { sheet } : {}),
        ...(name ? { name } : {}),
        ...(collisionMode ? { collisionMode } : {}),
        ...(noVerify ? { verify: false } : {}),
        ...(verifyModeRaw === 'refuse' || verifyModeRaw === 'warn' ? { verifyMode: verifyModeRaw } : {}),
        ...(meshValidationRaw === 'refuse' || meshValidationRaw === 'warn' || meshValidationRaw === 'off' ? { meshValidationMode: meshValidationRaw } : {}),
        ...(themeRaw === 'dark' || themeRaw === 'light' ? { theme: themeRaw } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(ssaa === 1 || ssaa === 2 ? { ssaa } : {}),
        ...(frames !== undefined ? { frames } : {}),
        ...(fps !== undefined ? { fps } : {}),
        ...(explode !== undefined ? { explode } : {}),
        ...(azimuthDeg !== undefined ? { azimuthDeg } : {}),
        ...(elevationDeg !== undefined ? { elevationDeg } : {}),
        ...(viewRaw && isValidDrawingView(viewRaw) ? { view: viewRaw } : {}),
        ...(fourViews ? { fourViews: true } : {}),
        ...(sheetSizeRaw && isValidSheetSizeName(sheetSizeRaw) ? { sheetSize: sheetSizeRaw } : {}),
        ...(orientationRaw === 'landscape' || orientationRaw === 'portrait' ? { orientation: orientationRaw } : {}),
        ...(noHiddenLines ? { hiddenLines: false } : {}),
        ...(breakView ? { breakView } : {}),
      });
      writeOut(result);
      return 0;
    } catch (error) {
      writeOut({ schema: 'barocss-cad-export', version: 1, ok: false, refusal: toCliRefusal(error, 'EXPORT_FAILED') });
      return 1;
    }
  }

  if (sub === 'export-snapshot') {
    const valueFlags = new Set(['--out', '-o']);
    const file = firstPositional(rest, valueFlags);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    if (!file) {
      writeErr('usage: barocss-cad export-snapshot <file.bcad> [--out <path>]');
      return 2;
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ schema: 'barocss-cad-snapshot', version: 1, ok: false, file, refusals: [loaded.refusal] });
      return 1;
    }
    const snapshot = buildDocSnapshot(loaded.doc, loaded.path);
    if (outPath) {
      writeAtomicBytes(outPath, `${JSON.stringify(snapshot, null, 2)}\n`);
    }
    writeOut(snapshot);
    return snapshot.ok ? 0 : 1;
  }

  if (sub === 'export-script') {
    const valueFlags = new Set(['--format', '-f', '--out', '-o', '--out-doc']);
    const file = firstPositional(rest, valueFlags);
    const formatRaw = (getFlagValue(rest, ['--format', '-f']) ?? 'json').toLowerCase();
    const outPath = getFlagValue(rest, ['--out', '-o']);
    const outDocPath = getFlagValue(rest, ['--out-doc']);
    const preferCommands = !rest.includes('--no-commands');
    if (!file) {
      writeErr('usage: barocss-cad export-script <file.bcad> [--format json|js|cli] [--out <path>] [--no-commands]');
      return 2;
    }
    if (formatRaw !== 'json' && formatRaw !== 'js' && formatRaw !== 'cli') {
      writeErr(`Unsupported --format "${formatRaw}". Expected json, js, or cli.`);
      return 2;
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ schema: 'barocss-cad-export-script', version: 1, ok: false, file, refusal: loaded.refusal });
      return 1;
    }
    try {
      const result = exportTimelineScript(loaded.doc, {
        format: formatRaw as TimelineScriptFormat,
        preferCommands,
        sourceFile: loaded.path,
        ...(outDocPath ? { outDocPath } : {}),
      });
      if (outPath) {
        writeAtomicBytes(outPath, result.text);
        writeOut({
          schema: 'barocss-cad-export-script',
          version: 1,
          ok: true,
          format: result.format,
          out: resolve(outPath),
          sha256: result.sha256,
          metadata: result.metadata,
        });
      } else {
        process.stdout.write(result.text);
      }
      return 0;
    } catch (error) {
      writeOut({ schema: 'barocss-cad-export-script', version: 1, ok: false, refusal: toCliRefusal(error, 'EXPORT_SCRIPT_FAILED') });
      return 1;
    }
  }

  if (sub === 'commands') {
    const group = getFlagValue(rest, ['--group']);
    const id = getFlagValue(rest, ['--id']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    const pretty = rest.includes('--pretty');
    const schemasFlag = rest.includes('--schemas') || rest.length === 0 || Boolean(group) || Boolean(id);
    if (!schemasFlag) {
      writeErr('usage: barocss-cad commands --schemas [--group <name>] [--id <id>] [--pretty] [--out <path>]');
      return 2;
    }
    const catalog = buildCommandsSchemas({ ...(group ? { group } : {}), ...(id ? { id } : {}) });
    if (outPath) {
      writeAtomicBytes(outPath, `${pretty ? JSON.stringify(catalog, null, 2) : JSON.stringify(catalog)}\n`);
    }
    writeOut(catalog, pretty);
    return 0;
  }

  if (sub === 'mcp') {
    const docPath = getFlagValue(rest, ['--doc']);
    const workspaceDir = getFlagValue(rest, ['--workspace']);
    const bridgeUrl = getFlagValue(rest, ['--bridge-url']);
    const stepLogPath = getFlagValue(rest, ['--step-log']);
    if (rest.includes('--print-config')) {
      const clientRaw = (getFlagValue(rest, ['--client']) ?? 'all').toLowerCase();
      if (clientRaw !== 'claude' && clientRaw !== 'codex' && clientRaw !== 'cursor' && clientRaw !== 'all') {
        writeErr(`Unsupported --client "${clientRaw}". Expected claude, codex, cursor, or all.`);
        return 2;
      }
      const command = getFlagValue(rest, ['--command']);
      const report = buildMcpPrintConfig({
        client: clientRaw as McpConfigClient,
        ...(command ? { command } : {}),
        ...(docPath ? { docPath } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
        ...(bridgeUrl ? { bridgeUrl } : {}),
      });
      writeOut(report);
      return 0;
    }
    const structured = rest.includes('--structured') || true;
    const pluginSpecifiers = getFlagValues(rest, ['--plugin']);
    const allowedDirs = getFlagValues(rest, ['--allow-dir']);
    const compact = rest.includes('--compact');
    const toolsRaw = rest.includes('--all-tools')
      ? 'full'
      : (getFlagValue(rest, ['--tools']) ?? 'core').toLowerCase();
    if (toolsRaw !== 'core' && toolsRaw !== 'full') {
      writeErr(`Unsupported --tools "${toolsRaw}". Expected core or full.`);
      return 2;
    }
    const paramCheckRaw = (getFlagValue(rest, ['--param-check']) ?? 'warn').toLowerCase();
    if (paramCheckRaw !== 'off' && paramCheckRaw !== 'warn' && paramCheckRaw !== 'strict') {
      writeErr(`Unsupported --param-check "${paramCheckRaw}". Expected off, warn, or strict.`);
      return 2;
    }
    return serveStructuredMcp({
      structured,
      toolExposure: toolsRaw,
      compact,
      paramCheck: paramCheckRaw,
      ...(docPath ? { docPath } : {}),
      ...(workspaceDir ? { workspaceDir } : {}),
      ...(allowedDirs.length > 0 ? { allowedDirs } : {}),
      ...(bridgeUrl ? { bridgeUrl } : {}),
      ...(stepLogPath ? { stepLogPath } : {}),
      ...(pluginSpecifiers.length > 0 ? { pluginSpecifiers } : {}),
    });
  }

  if (sub === 'init') {
    const clientsRaw = getFlagValue(rest, ['--client', '--clients']);
    const clients = parseInitClients(clientsRaw);
    if (!clients) {
      writeErr(`Unsupported --client "${clientsRaw ?? ''}". Expected claude, codex, copilot, comma-separated list, or all.`);
      return 2;
    }
    const scopeRaw = (getFlagValue(rest, ['--scope']) ?? 'user').toLowerCase();
    if (scopeRaw !== 'user' && scopeRaw !== 'project') {
      writeErr(`Unsupported --scope "${scopeRaw}". Expected user or project.`);
      return 2;
    }
    const homeDir = getFlagValue(rest, ['--home']);
    const projectDir = getFlagValue(rest, ['--project']);
    const workspaceDir = getFlagValue(rest, ['--workspace']);
    const docPath = getFlagValue(rest, ['--doc']);
    const bridgeUrl = getFlagValue(rest, ['--bridge-url']);
    const command = getFlagValue(rest, ['--command']);
    const includeWorkflows = rest.includes('--workflows') || rest.includes('--include-workflows');
    const dryRun = rest.includes('--dry-run');
    try {
      const report = installCadSkillAndMcp({
        clients,
        scope: scopeRaw as InitScope,
        ...(homeDir ? { homeDir } : {}),
        ...(projectDir ? { projectDir } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
        ...(docPath ? { docPath } : {}),
        ...(bridgeUrl ? { bridgeUrl } : {}),
        ...(command ? { command } : {}),
        ...(includeWorkflows ? { includeWorkflows } : {}),
        dryRun,
      });
      writeOut(report);
      return 0;
    } catch (error) {
      writeOut({ schema: 'barocss-cad-init', version: 1, ok: false, refusal: toCliRefusal(error, 'INIT_FAILED') });
      return 1;
    }
  }

  if (sub === 'studio') {
    const valueFlags = new Set(['--port', '-p', '--host', '--static-dir', '--workspace', '--doc']);
    const target = firstPositional(rest, valueFlags);
    const portRaw = getFlagValue(rest, ['--port', '-p']);
    const host = getFlagValue(rest, ['--host']) ?? '127.0.0.1';
    const staticDir = getFlagValue(rest, ['--static-dir']);
    let docPath = getFlagValue(rest, ['--doc']);
    let workspaceDir = getFlagValue(rest, ['--workspace']);

    if (target) {
      const absTarget = resolve(target);
      if (existsSync(absTarget) && statSync(absTarget).isDirectory()) {
        workspaceDir = workspaceDir ?? absTarget;
      } else {
        docPath = docPath ?? absTarget;
      }
    }

    let port = 52024;
    if (portRaw !== undefined) {
      port = Number(portRaw);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        writeErr(`Invalid --port "${portRaw}" (expected integer 0..65535).`);
        return 2;
      }
    }

    let handle;
    try {
      handle = await startStudioBridgeServer({
        host,
        port,
        ...(docPath ? { docPath } : {}),
        ...(workspaceDir ? { workspaceDir } : {}),
        ...(staticDir ? { staticDir } : {}),
      });
    } catch (error) {
      writeOut({
        schema: 'barocss-cad-studio-bridge',
        version: 1,
        ok: false,
        refusal: toCliRefusal(error, 'STUDIO_BRIDGE_FAILED'),
      });
      return 1;
    }
    writeOut({
      schema: 'barocss-cad-studio-bridge',
      version: 1,
      ok: true,
      url: handle.url,
      docPath: handle.docPath,
      workspaceDir: handle.workspaceDir,
      sseStream: `${handle.url}/api/mcp-live-doc/stream`,
      selectionEndpoint: `${handle.url}/api/mcp-live-selection`,
    });

    await new Promise<void>(resolveStop => {
      const shutdown = () => {
        void handle.close().then(() => resolveStop());
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return 0;
  }

  if (sub === 'plugin') {
    const action = rest[0];
    const subRest = rest.slice(1);
    if (!action || action === '--help' || action === '-h') {
      writeErr(
        'usage:\n  barocss-cad plugin init <name> [--dir <out>] [--category <cat>] [--force]\n  barocss-cad plugin verify [dir] [--json] [--manifest-out <file>] [--entry-url <url>]\n  barocss-cad plugin dev [dir] [--port 4173] [--host 127.0.0.1]\n  barocss-cad plugin inspect <dir|file.zip>\n  barocss-cad plugin install <dir|file.zip> [--dry-run] [--approval-hash <sha256>] [--archive-hash <sha256>]\n  barocss-cad plugin check <dir|file.zip> [--json]\n  barocss-cad plugin test <dir|file.zip> [--json]\n  barocss-cad plugin run <dir|file.zip> <entryId> --approval-hash <sha256> --archive-hash <sha256> [--input <json>] [--doc <in.bcad>] [-o <out.bcad>]',
      );
      return action ? 0 : 2;
    }

    if (action === 'init') {
      const valueFlags = new Set(['--dir', '-d', '--category', '-c']);
      const name = firstPositional(subRest, valueFlags);
      if (!name) {
        writeErr('usage: barocss-cad plugin init <name> [--dir <out>] [--category <cat>] [--force]');
        return 2;
      }
      const targetDir = getFlagValue(subRest, ['--dir', '-d']);
      const category = getFlagValue(subRest, ['--category', '-c']);
      const force = subRest.includes('--force');
      try {
        const report = initCadPlugin({
          name,
          ...(targetDir ? { targetDir } : {}),
          ...(category ? { category } : {}),
          force,
        });
        writeOut({ schema: 'barocss-cad-plugin-init', version: 1, ...report });
        return 0;
      } catch (error) {
        writeOut({
          schema: 'barocss-cad-plugin-init',
          version: 1,
          ok: false,
          refusal: toCliRefusal(error, 'PLUGIN_INIT_FAILED'),
        });
        return 1;
      }
    }

    if (action === 'verify') {
      const valueFlags = new Set(['--manifest-out', '--entry-url', '--timeout']);
      const dir = firstPositional(subRest, valueFlags) ?? '.';
      const manifestOut = getFlagValue(subRest, ['--manifest-out']);
      const entryUrl = getFlagValue(subRest, ['--entry-url']);
      const timeoutRaw = getFlagValue(subRest, ['--timeout']);
      const jsonMode = subRest.includes('--json');
      const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
        writeErr(`Invalid --timeout "${timeoutRaw}" (expected positive ms)`);
        return 2;
      }
      const report = await verifyCadPlugin({
        dir,
        ...(manifestOut ? { manifestOut } : {}),
        ...(entryUrl ? { entryUrl } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      if (jsonMode) {
        writeOut({ schema: 'barocss-cad-plugin-verify', schemaVersion: 1, ...report });
      } else {
        const status = report.ok ? 'PASS' : 'FAIL';
        process.stdout.write(
          `[plugin verify] ${status} | id=${report.pluginId ?? 'unknown'} | bytes=${report.bundleBytes} | sha384=${report.sha384 ?? 'n/a'} | staticScan=${report.staticScanMode}\n`,
        );
        process.stdout.write(`  note: ${report.staticScanNotice}\n`);
        if (report.manifestOutPath) {
          process.stdout.write(`  manifest written: ${report.manifestOutPath}\n`);
        }
        for (const err of report.errors) {
          process.stderr.write(`  - ${err}\n`);
        }
      }
      return report.ok ? 0 : 1;
    }

    if (action === 'dev') {
      const valueFlags = new Set(['--port', '-p', '--host']);
      const dir = firstPositional(subRest, valueFlags) ?? '.';
      const portRaw = getFlagValue(subRest, ['--port', '-p']);
      const host = getFlagValue(subRest, ['--host']) ?? '127.0.0.1';
      let port = 4173;
      if (portRaw !== undefined) {
        port = Number(portRaw);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          writeErr(`Invalid --port "${portRaw}" (expected integer 0..65535).`);
          return 2;
        }
      }
      try {
        const handle = await startPluginDevServer({ dir, port, host });
        process.stdout.write(`Open in BaroCSS Studio → ${handle.studioDevUrl}\n`);
        writeOut({
          schema: 'barocss-cad-plugin-dev',
          version: 1,
          ok: true,
          url: handle.url,
          pluginUrl: handle.pluginUrl,
          manifestUrl: handle.manifestUrl,
          studioDevUrl: handle.studioDevUrl,
        });
        await new Promise<void>((resolveStop) => {
          const shutdown = () => {
            void handle.close().then(() => resolveStop());
          };
          process.once('SIGINT', shutdown);
          process.once('SIGTERM', shutdown);
        });
        return 0;
      } catch (error) {
        writeOut({
          schema: 'barocss-cad-plugin-dev',
          version: 1,
          ok: false,
          refusal: toCliRefusal(error, 'PLUGIN_DEV_FAILED'),
        });
        return 1;
      }
    }

    if (action === 'inspect') {
      const target = firstPositional(subRest, new Set()) ?? '.';
      try {
        const loaded = loadWasmPluginArchiveFromPath(target);
        const inspection = await inspectWasmPluginArchive(loaded.archiveBytes);
        writeOut({ schema: 'barocss-cad-wasm-plugin-inspect', version: 1, ok: true, ...inspection });
        return 0;
      } catch (error) {
        const err = error instanceof WasmPluginError
          ? { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }
          : toCliRefusal(error, 'PLUGIN_INSPECT_FAILED');
        writeOut({ schema: 'barocss-cad-wasm-plugin-inspect', version: 1, ok: false, refusal: err });
        return 1;
      }
    }

    if (action === 'install') {
      const valueFlags = new Set(['--approval-hash', '--archive-hash']);
      const target = firstPositional(subRest, valueFlags) ?? '.';
      const dryRun = subRest.includes('--dry-run');
      const approvalHash = getFlagValue(subRest, ['--approval-hash']);
      const archiveHash = getFlagValue(subRest, ['--archive-hash']);
      const hasAnyApproval = approvalHash !== undefined || archiveHash !== undefined;
      if (hasAnyApproval && (!approvalHash?.trim() || !archiveHash?.trim())) {
        writeOut({
          schema: 'barocss-cad-wasm-plugin-install',
          version: 1,
          ok: false,
          refusal: {
            code: 'VALUE',
            message: 'plugin install requires BOTH non-empty --approval-hash and --archive-hash to approve a plugin.',
          },
        });
        return 1;
      }
      try {
        const loaded = loadWasmPluginArchiveFromPath(target);
        const store = new WasmPluginApprovalStore();
        const res = await store.install(loaded.archiveBytes, {
          dryRun,
          ...(hasAnyApproval ? { approve: { approvalHash: approvalHash!.trim(), archiveHash: archiveHash!.trim() } } : {}),
        });
        writeOut({
          schema: 'barocss-cad-wasm-plugin-install',
          version: 1,
          ok: true,
          dryRun: res.dryRun,
          installed: res.installed,
          approved: res.approved,
          pluginId: res.inspection.pluginId,
          approvalHash: res.inspection.approvalHash,
          archiveHash: res.inspection.archiveHash,
          grantedCommandGroups: res.record?.grantedCommandGroups ?? [],
          uiSlots: res.inspection.uiSlots,
        });
        return 0;
      } catch (error) {
        const err = error instanceof WasmPluginError
          ? { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }
          : toCliRefusal(error, 'PLUGIN_INSTALL_FAILED');
        writeOut({ schema: 'barocss-cad-wasm-plugin-install', version: 1, ok: false, refusal: err });
        return 1;
      }
    }

    if (action === 'run') {
      const valueFlags = new Set(['--approval-hash', '--archive-hash', '--input', '--doc', '-o', '--out']);
      const positionals: string[] = [];
      for (let i = 0; i < subRest.length; i++) {
        const tok = subRest[i];
        if (valueFlags.has(tok)) {
          i++;
          continue;
        }
        if (tok.startsWith('-')) continue;
        positionals.push(tok);
      }
      const target = positionals[0];
      const entryId = positionals[1];
      const approvalHash = getFlagValue(subRest, ['--approval-hash']);
      const archiveHash = getFlagValue(subRest, ['--archive-hash']);
      const inputRaw = getFlagValue(subRest, ['--input']);
      const docFile = getFlagValue(subRest, ['--doc']);
      const outFile = getFlagValue(subRest, ['-o', '--out']);
      if (!target || !entryId || !approvalHash || !archiveHash) {
        writeErr(
          'usage: barocss-cad plugin run <dir|file.zip> <entryId> --approval-hash <sha256> --archive-hash <sha256> [--input <json>] [--doc <in.bcad>] [-o <out.bcad>]',
        );
        return 2;
      }
      try {
        let input: Record<string, unknown> = {};
        if (inputRaw !== undefined) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(inputRaw);
          } catch (parseErr) {
            writeOut({
              schema: 'barocss-cad-wasm-plugin-run',
              version: 1,
              ok: false,
              refusal: {
                code: 'VALUE',
                message: `--input must be a valid JSON object: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
              },
            });
            return 1;
          }
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            writeOut({
              schema: 'barocss-cad-wasm-plugin-run',
              version: 1,
              ok: false,
              refusal: {
                code: 'VALUE',
                message: '--input must be a plain JSON object (arrays, primitives, and null are not allowed).',
              },
            });
            return 1;
          }
          input = parsed as Record<string, unknown>;
        }
        const loaded = loadWasmPluginArchiveFromPath(target);
        const store = new WasmPluginApprovalStore();
        const installed = await store.install(loaded.archiveBytes, {
          approve: { approvalHash, archiveHash },
        });
        let baseDoc = emptyDoc();
        if (docFile) {
          const loadedDoc = await loadBcadDocument(docFile);
          if (!loadedDoc.ok) {
            writeOut({ schema: 'barocss-cad-wasm-plugin-run', version: 1, ok: false, refusal: loadedDoc.refusal });
            return 1;
          }
          baseDoc = loadedDoc.doc;
        }
        const approvedDirs = installed.record?.grantedDirs ?? [];
        const readAllowedFile = createAllowedFileReader(loaded.baseDir, approvedDirs);
        const tx = await runWasmPluginTransaction(
          baseDoc,
          store,
          {
            pluginId: installed.inspection.pluginId,
            entryId,
            input,
            archiveBytes: loaded.archiveBytes,
          },
          { ...(readAllowedFile ? { readAllowedFile } : {}) },
        );
        if (!tx.ok) {
          writeOut({
            schema: 'barocss-cad-wasm-plugin-run',
            version: 1,
            ok: false,
            refusal: tx.error.toJSON(),
          });
          return 1;
        }
        let savedPath: string | null = null;
        if (outFile) {
          const saved = await saveBcadDocumentSafe(outFile, tx.doc);
          savedPath = saved.path;
        }
        writeOut({
          schema: 'barocss-cad-wasm-plugin-run',
          version: 1,
          ok: true,
          pluginId: installed.inspection.pluginId,
          entryId,
          adopted: true,
          addedNodes: tx.addedNodes,
          modifiedNodes: tx.modifiedNodes,
          bodyCount: tx.bodyCount,
          output: tx.execution.output,
          metrics: tx.execution.metrics,
          savedPath,
        });
        return 0;
      } catch (error) {
        const err = error instanceof WasmPluginError
          ? { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }
          : toCliRefusal(error, 'PLUGIN_RUN_FAILED');
        writeOut({ schema: 'barocss-cad-wasm-plugin-run', version: 1, ok: false, refusal: err });
        return 1;
      }
    }

    if (action === 'check') {
      const target = firstPositional(subRest, new Set()) ?? '.';
      const jsonMode = subRest.includes('--json');
      const report = await checkWasmPluginPackage(target);
      if (jsonMode) {
        writeOut({ schema: 'barocss-cad-wasm-plugin-check', version: 1, ...report });
      } else {
        const status = report.ok ? 'PASS' : 'FAIL';
        process.stdout.write(
          `[plugin check] ${status} | id=${report.pluginId ?? 'unknown'} | approvalHash=${report.approvalHash ?? 'n/a'} | archiveHash=${report.archiveHash ?? 'n/a'}\n`,
        );
        for (const issue of report.issues) {
          process.stderr.write(`  - [${issue.code}] ${issue.message}\n`);
        }
      }
      return report.ok ? 0 : 1;
    }

    if (action === 'test') {
      const target = firstPositional(subRest, new Set()) ?? '.';
      const jsonMode = subRest.includes('--json');
      const report = await testWasmPluginPackage(target);
      if (jsonMode) {
        writeOut({ schema: 'barocss-cad-wasm-plugin-test', version: 1, ...report });
      } else {
        const status = report.ok ? 'PASS' : 'FAIL';
        process.stdout.write(
          `[plugin test] ${status} | id=${report.pluginId ?? 'unknown'} | passed=${report.passed} failed=${report.failed}\n`,
        );
        for (const c of report.cases) {
          const mark = c.ok ? 'PASS' : 'FAIL';
          process.stdout.write(`  - ${mark} ${c.name} (${c.entryId})${c.message ? `: ${c.message}` : ''}\n`);
        }
      }
      return report.ok ? 0 : 1;
    }

    writeErr(`Unknown plugin subcommand "${action}". Expected init, verify, dev, inspect, install, check, test, or run.`);
    return 2;
  }

async function handleCommandScriptRun(argv: readonly string[]): Promise<number> {
  const inputArg = firstPositional(argv, new Set(['-o', '--out', '--doc']));
  if (!inputArg) {
    writeErr('Usage: barocss-cad run-script <command-script.json|-> [-o <out.bcad>] [--doc <base.bcad>] [--dry-run]');
    return 2;
  }
  let rawText: string;
  if (inputArg === '-') {
    rawText = readFileSync(0, 'utf8');
  } else {
    const absPath = resolve(inputArg);
    if (!existsSync(absPath)) {
      writeOut({ ok: false, refusal: { code: 'FILE_NOT_FOUND', message: `Command script not found: ${absPath}` } });
      return 1;
    }
    rawText = readFileSync(absPath, 'utf8');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    writeOut({ ok: false, refusal: toCliRefusal(err, 'INVALID_JSON') });
    return 1;
  }

  let initialDoc: StudioDoc = emptyDoc();
  const basePath = getFlagValue(argv, ['--doc']);
  if (basePath) {
    const loaded = await loadBcadDocument(basePath);
    if (!loaded.ok) {
      writeOut({ ok: false, refusal: loaded.refusal });
      return 1;
    }
    initialDoc = loaded.doc;
  }

  const dryRun = argv.includes('--dry-run');
  const result = runCommandScript(parsed, {
    initialDoc,
    registry: cadCommandRegistry,
    dryRun,
  });

  if (!result.ok) {
    writeOut({
      ok: false,
      dryRun: result.dryRun,
      rolledBack: result.rolledBack,
      failedStepIndex: result.failedStepIndex,
      failedCommandId: result.failedCommandId,
      refusal: result.refusal,
      steps: result.steps,
    });
    return 1;
  }

  const wrote: string[] = [];
  if (!dryRun) {
    try {
      for (const art of result.artifacts) {
        if (art.out) {
          if (art.text !== undefined) {
            wrote.push(writeAtomicBytes(art.out, art.text).path);
          } else if (art.bytesBase64 !== undefined) {
            wrote.push(writeAtomicBytes(art.out, Buffer.from(art.bytesBase64, 'base64')).path);
          }
        }
      }
      const outBcad = getFlagValue(argv, ['-o', '--out']);
      if (outBcad) {
        wrote.push((await saveBcadDocumentSafe(outBcad, result.doc)).path);
      }
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'EXPORT_ERROR') });
      return 1;
    }
  }

  writeOut({
    ok: true,
    dryRun: result.dryRun,
    totalSteps: result.totalSteps,
    completedSteps: result.completedSteps,
    revisionBefore: result.revisionBefore,
    revisionAfter: result.revisionAfter,
    digest: digestOf(result.doc),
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
  });
  return 0;
}

async function handleExportCommandScript(argv: readonly string[]): Promise<number> {
  const filePath = firstPositional(argv, new Set(['-o', '--out', '--name', '--step']));
  if (!filePath) {
    writeErr('Usage: barocss-cad export-command-script <file.bcad> [--out <path>] [--name <title>] [--step <out.step>]');
    return 2;
  }
  const loaded = await loadBcadDocument(filePath);
  if (!loaded.ok) {
    writeOut({ ok: false, refusal: loaded.refusal });
    return 1;
  }
  const name = getFlagValue(argv, ['--name']);
  const stepOut = getFlagValue(argv, ['--step']);
  const exported = exportDocumentToCommandScript(loaded.doc, {
    ...(name ? { name } : {}),
    ...(stepOut ? { includeExportStep: { name: name ?? 'part', out: stepOut } } : {}),
  });
  const text = `${JSON.stringify(exported.script, null, 2)}\n`;
  const outPath = getFlagValue(argv, ['-o', '--out']);
  let savedPath: string | null = null;
  if (outPath) {
    savedPath = writeAtomicBytes(outPath, text).path;
  }
  writeOut({
    ok: true,
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: exported.script.schemaVersion,
    commandCount: exported.script.commands.length,
    unsupportedNodes: exported.unsupportedNodes,
    warnings: exported.warnings,
    out: savedPath,
    script: exported.script,
  });
  return 0;
}

  if (sub === 'session') {
    const action = rest[0];
    const subRest = rest.slice(1);
    const statePath = getFlagValue(subRest, ['--state']) ?? defaultSessionDescriptorPath();

    if (action === 'status') {
      const probed = await probeWarmSessionDaemon(statePath);
      if (!probed.running) {
        writeOut({ ok: false, running: false, statePath: resolve(statePath), reason: probed.reason });
        return 1;
      }
      writeOut({
        ok: true,
        running: true,
        statePath: resolve(statePath),
        url: probed.descriptor.url,
        mcpUrl: probed.descriptor.mcpUrl,
        sessionId: probed.descriptor.sessionId,
        pid: probed.descriptor.pid,
        health: probed.health,
      });
      return 0;
    }

    if (action === 'stop') {
      const stopped = await stopWarmSessionDaemon(statePath);
      writeOut({ ...stopped, statePath: resolve(statePath) });
      return stopped.ok ? 0 : 1;
    }

    if (action === 'serve') {
      const host = getFlagValue(subRest, ['--host']) ?? '127.0.0.1';
      const portRaw = getFlagValue(subRest, ['--port']);
      const port = portRaw !== undefined ? Number(portRaw) : 4380;
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        writeErr(`Invalid --port "${String(portRaw)}". Expected 0..65535.`);
        return 2;
      }
      const docPath = getFlagValue(subRest, ['--doc']);
      const workspaceDir = getFlagValue(subRest, ['--workspace']);
      const toolsRaw = getFlagValue(subRest, ['--tools']);
      const toolExposure = toolsRaw === 'full' ? 'full' : 'core';
      const paramCheckRaw = getFlagValue(subRest, ['--param-check']);
      const paramCheck = paramCheckRaw === 'strict' || paramCheckRaw === 'off' ? paramCheckRaw : 'warn';
      const idleTtlRaw = getFlagValue(subRest, ['--idle-ttl-ms']);
      const idleTtlMs = idleTtlRaw !== undefined ? Number(idleTtlRaw) : undefined;
      try {
        const handle = await startWarmMcpHttpSession({
          host,
          port,
          descriptorPath: statePath,
          ...(docPath ? { docPath } : {}),
          ...(workspaceDir ? { workspaceDir } : {}),
          toolExposure,
          paramCheck,
          ...(idleTtlMs !== undefined && Number.isFinite(idleTtlMs) && idleTtlMs > 0 ? { idleTtlMs } : {}),
        });
        writeOut({
          ok: true,
          running: true,
          pid: process.pid,
          url: handle.url,
          mcpUrl: handle.mcpUrl,
          sessionId: handle.sessionId,
          descriptorPath: handle.descriptorPath,
        });
        await new Promise<void>(resolveStop => {
          const onSig = () => {
            void handle.close().finally(() => resolveStop());
          };
          process.once('SIGINT', onSig);
          process.once('SIGTERM', onSig);
        });
        return 0;
      } catch (err) {
        writeOut({ ok: false, refusal: toCliRefusal(err, 'SESSION_SERVE_FAILED') });
        return 1;
      }
    }

    writeErr(`Unknown session subcommand "${String(action ?? '')}". Expected serve, status, or stop.`);
    return 2;
  }

  if (sub === 'run-script') {
    return handleCommandScriptRun(rest);
  }

  if (sub === 'design-forms') {
    const file = firstPositional(rest, new Set(['--form']));
    if (!file) {
      writeErr('Usage: barocss-cad design-forms <file.bcad> [--form <id>]');
      return 2;
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ ok: false, refusal: loaded.refusal });
      return 1;
    }
    const formId = getFlagValue(rest, ['--form']);
    const forms = listDesignForms(loaded.doc, formId ? { formId } : undefined);
    writeOut({
      ok: true,
      file: loaded.path,
      revision: revisionOf(loaded.doc),
      digest: digestOf(loaded.doc),
      count: forms.length,
      forms,
    });
    return 0;
  }

  if (sub === 'apply-design-form') {
    const file = firstPositional(rest, new Set(['--form', '--values', '-o', '--out']));
    const formId = getFlagValue(rest, ['--form']);
    const valuesArg = getFlagValue(rest, ['--values']);
    const outPath = getFlagValue(rest, ['-o', '--out']);
    const noTopoCheck = rest.includes('--no-topology-check');
    if (!file || !formId || !valuesArg) {
      writeErr('Usage: barocss-cad apply-design-form <file.bcad> --form <id> --values <json|@file> [-o <out.bcad>]');
      return 2;
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ ok: false, refusal: loaded.refusal });
      return 1;
    }
    let parsedValues: unknown;
    try {
      const jsonText = valuesArg.startsWith('@')
        ? readFileSync(resolve(valuesArg.slice(1)), 'utf8')
        : valuesArg;
      parsedValues = JSON.parse(jsonText);
    } catch (err) {
      writeOut({
        ok: false,
        refusal: {
          code: 'VALUE',
          message: `Failed to parse --values JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
      return 1;
    }
    if (!parsedValues || typeof parsedValues !== 'object' || Array.isArray(parsedValues)) {
      writeOut({ ok: false, refusal: { code: 'VALUE', message: '--values must be a JSON object.' } });
      return 1;
    }
    const applied = applyDesignForm(loaded.doc, formId, parsedValues as Readonly<Record<string, unknown>>, {
      validateTopology: !noTopoCheck,
      evaluate: true,
    });
    if (!applied.ok) {
      writeOut({
        ok: false,
        formId,
        refusal: { code: applied.code, message: applied.message, details: { issues: applied.issues } },
      });
      return 1;
    }
    const dest = outPath ? resolve(outPath) : loaded.path;
    let saved: Awaited<ReturnType<typeof saveBcadDocumentSafe>>;
    try {
      saved = await saveBcadDocumentSafe(dest, applied.doc);
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'SAFE_SAVE_FAILED') });
      return 1;
    }
    writeOut({
      ok: true,
      formId: applied.formId,
      out: saved.path,
      bytes: saved.bytes,
      sha256: saved.sha256,
      revision: revisionOf(applied.doc),
      digest: digestOf(applied.doc),
      appliedFields: applied.appliedFields,
      changedParameters: applied.changedParameters,
      parameters: applied.doc.parameters,
      values: applied.values,
      visibility: applied.visibility,
      ...(applied.bodyCount !== undefined ? { bodyCount: applied.bodyCount } : {}),
    });
    return 0;
  }

  if (sub === 'export-variants') {
    const valueFlags = new Set([
      '--out-dir',
      '-o',
      '--format',
      '--formats',
      '--rows',
      '--filter',
      '--template',
      '--design',
      '--verify-mode',
      '--quality',
    ]);
    const file = firstPositional(rest, valueFlags);
    const outDir = getFlagValue(rest, ['--out-dir', '-o']);
    const formatFlags = getFlagValues(rest, ['--format', '--formats']);
    const rowFlags = getFlagValues(rest, ['--rows']);
    const filter = getFlagValue(rest, ['--filter']);
    const template = getFlagValue(rest, ['--template']) ?? DEFAULT_VARIANT_FILENAME_TEMPLATE;
    const design = getFlagValue(rest, ['--design']);
    const verifyModeRaw = getFlagValue(rest, ['--verify-mode']);
    const qualityRaw = getFlagValue(rest, ['--quality']);
    const failFast = rest.includes('--fail-fast');
    const noVerify = rest.includes('--no-verify');

    if (!file || !outDir) {
      writeErr('Usage: barocss-cad export-variants <file.bcad> --out-dir <dir> [--format step|stl|3mf|dxf|pdf] [--formats <csv>] [--rows <csv>] [--filter <text>] [--template <tpl>]');
      return 2;
    }
    if (verifyModeRaw !== undefined && verifyModeRaw !== 'refuse' && verifyModeRaw !== 'warn') {
      writeOut({ ok: false, refusal: { code: 'VALUE', message: `--verify-mode must be "refuse" or "warn" (got "${verifyModeRaw}").` } });
      return 1;
    }
    let quality: number | undefined;
    if (qualityRaw !== undefined) {
      quality = Number(qualityRaw);
      if (!Number.isInteger(quality) || quality < 1 || quality > 64) {
        writeOut({ ok: false, refusal: { code: 'VALUE', message: `--quality must be an integer in [1, 64] (got "${qualityRaw}").` } });
        return 1;
      }
    }
    const loaded = await loadBcadDocument(file);
    if (!loaded.ok) {
      writeOut({ ok: false, refusal: loaded.refusal });
      return 1;
    }
    try {
      const formats = parseVariantExportFormats(formatFlags.length > 0 ? formatFlags : undefined);
      const rowIds = rowFlags
        .flatMap(entry => entry.split(','))
        .map(s => s.trim())
        .filter(Boolean);
      if (rowFlags.length > 0 && rowIds.length === 0) {
        writeOut({
          ok: false,
          refusal: {
            code: 'VALUE',
            message: '--rows must specify at least one non-empty configuration selector.',
          },
        });
        return 1;
      }
      const manifest = await exportVariants(loaded.doc, {
        outDir,
        formats,
        ...(rowIds.length > 0 ? { rowIds } : {}),
        ...(filter ? { filter } : {}),
        template,
        ...(design ? { design } : {}),
        failFast,
        ...(noVerify ? { verify: false } : {}),
        ...(verifyModeRaw ? { verifyMode: verifyModeRaw } : {}),
        ...(quality !== undefined ? { quality } : {}),
      });
      writeOut({ ok: manifest.allPassed, ...manifest });
      return manifest.allPassed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'EXPORT_VARIANTS_FAILED') });
      return 1;
    }
  }

  if (sub === 'cache') {
    const action = rest[0];
    const subArgs = rest.slice(1);
    const valueFlags = new Set(['-o', '--out', '--cache', '--cache-dir', '--format', '--commit']);
    const file = firstPositional(subArgs, valueFlags);
    const cacheDir = getFlagValue(subArgs, ['--cache-dir']) ?? defaultTrustedCacheStoreDir();
    const commitSha = getFlagValue(subArgs, ['--commit']);
    const trustIdentity = commitSha ? { buildCommitSha: commitSha } : undefined;

    if (action === 'save') {
      const outPath = getFlagValue(subArgs, ['-o', '--out']) ?? file;
      const cacheModeRaw = getFlagValue(subArgs, ['--cache']) ?? 'store';
      const fmtRaw = getFlagValue(subArgs, ['--format']) ?? 'bcadpack';
      if (!file || !outPath) {
        writeErr('Usage: barocss-cad cache save <file.bcad> [-o <out.bcad>] [--cache embedded|store|none] [--cache-dir <dir>] [--format bcadpack|zip]');
        return 2;
      }
      if (!isValidCacheSaveMode(cacheModeRaw)) {
        writeOut({ ok: false, refusal: { code: 'VALUE', message: `--cache must be "embedded", "store", or "none" (got "${cacheModeRaw}").` } });
        return 1;
      }
      if (fmtRaw !== 'bcadpack' && fmtRaw !== 'zip') {
        writeOut({ ok: false, refusal: { code: 'VALUE', message: `--format must be "bcadpack" or "zip" (got "${fmtRaw}").` } });
        return 1;
      }
      const loaded = await loadBcadDocument(file);
      if (!loaded.ok) {
        writeOut({ ok: false, refusal: loaded.refusal });
        return 1;
      }
      try {
        const store = cacheModeRaw === 'store' ? new FileSystemTrustedCacheStore(cacheDir) : undefined;
        const saved = fmtRaw === 'zip'
          ? await saveDesignContainerZipWithTrustedCache(loaded.doc, { cache: cacheModeRaw as CacheSaveMode, cacheStore: store, trustIdentity })
          : await saveStudioFileWithTrustedCache(loaded.doc, { cache: cacheModeRaw as CacheSaveMode, cacheStore: store, trustIdentity });
        const written = writeAtomicBytes(outPath, saved.bytes);
        writeOut({
          ok: true,
          out: written.path,
          bytes: written.bytes,
          fileSha256: written.sha256,
          cacheMode: saved.cacheMode,
          containerFormat: saved.containerFormat,
          cachedBodyCount: saved.cachedBodyCount,
          adoptable: saved.adoptable,
          trustKey: saved.trustKey,
          pluginEntries: saved.pluginEntries,
        });
        return 0;
      } catch (err) {
        writeOut({ ok: false, refusal: toCliRefusal(err, 'CACHE_SAVE_FAILED') });
        return 1;
      }
    }

    if (action === 'inspect') {
      if (!file) {
        writeErr('Usage: barocss-cad cache inspect <file.bcad> [--cache-dir <dir>] [--commit <sha>]');
        return 2;
      }
      const abs = resolve(file);
      if (!existsSync(abs)) {
        writeOut({ ok: false, refusal: { code: 'DOCUMENT_NOT_FOUND', message: `Document file does not exist: ${file}` } });
        return 1;
      }
      try {
        const buf = readFileSync(abs);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        const store = new FileSystemTrustedCacheStore(cacheDir);
        const opened = await openDesignContainerWithTrustedCache(bytes, { cacheStore: store, trustIdentity });
        if (!opened.ok) {
          writeOut({ ok: false, refusal: { code: 'INVALID_DOCUMENT', message: opened.error } });
          return 1;
        }
        writeOut({
          ok: true,
          path: abs,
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
        return 0;
      } catch (err) {
        writeOut({ ok: false, refusal: toCliRefusal(err, 'CACHE_INSPECT_FAILED') });
        return 1;
      }
    }

    writeErr('Usage: barocss-cad cache <save|inspect> <file.bcad> [options]');
    return 2;
  }

  if (sub === 'export-command-script') {
    return handleExportCommandScript(rest);
  }

  if (sub === 'compare-bodies') {
    const valueFlags = new Set([
      '--body-a',
      '--body-b',
      '--tolerance',
      '--spacing',
      '--max-points',
      '--segments',
      '--cluster-radius-factor',
      '--out',
      '-o',
    ]);
    const positionals: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (valueFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const fileA = positionals[0];
    const fileB = positionals[1];
    if (!fileA || !fileB) {
      writeErr('Usage: barocss-cad compare-bodies <fileA.bcad|step> <fileB.bcad|step> [--body-a <key>] [--body-b <key>] [--tolerance <mm>] [--spacing <mm>] [--max-points <n>] [--no-boolean-volume] [--out <path>]');
      return 2;
    }
    const bodyA = getFlagValue(rest, ['--body-a']);
    const bodyB = getFlagValue(rest, ['--body-b']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    const toleranceRaw = getFlagValue(rest, ['--tolerance']);
    const spacingRaw = getFlagValue(rest, ['--spacing']);
    const maxPointsRaw = getFlagValue(rest, ['--max-points']);
    const segmentsRaw = getFlagValue(rest, ['--segments']);
    const clusterFactorRaw = getFlagValue(rest, ['--cluster-radius-factor']);
    const noBooleanVolume = rest.includes('--no-boolean-volume');

    const parseOptNum = (raw: string | undefined, name: string): number | undefined => {
      if (raw === undefined) return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        throw new Error(`${name} must be a finite number (got "${raw}").`);
      }
      return n;
    };

    try {
      const tolerance = parseOptNum(toleranceRaw, '--tolerance');
      const spacing = parseOptNum(spacingRaw, '--spacing');
      const maxPoints = parseOptNum(maxPointsRaw, '--max-points');
      const segmentsPerQuarter = parseOptNum(segmentsRaw, '--segments');
      const clusterRadiusFactor = parseOptNum(clusterFactorRaw, '--cluster-radius-factor');

      const loadedA = await loadBodyFromFile(fileA, bodyA);
      const loadedB = await loadBodyFromFile(fileB, bodyB);
      const report = runBodyComparison(loadedA, loadedB, {
        ...(tolerance !== undefined ? { tolerance } : {}),
        ...(spacing !== undefined ? { spacing } : {}),
        ...(maxPoints !== undefined ? { maxPoints } : {}),
        ...(segmentsPerQuarter !== undefined ? { segmentsPerQuarter } : {}),
        ...(clusterRadiusFactor !== undefined ? { clusterRadiusFactor } : {}),
        ...(noBooleanVolume ? { measureRegionVolume: false } : {}),
      });
      const payload = { ok: true, ...report };
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8'));
      }
      writeOut(payload);
      return 0;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'COMPARE_BODIES_FAILED') });
      return 1;
    }
  }

  if (sub === 'bom-sourcing') {
    const actionRaw = rest[0];
    const actionMap: Record<string, BomSourcingRequest['action']> = {
      add: 'add_record',
      compare: 'compare_specs',
      status: 'status',
      'export-csv': 'export_csv',
      approve: 'approve',
      reject: 'reject',
    };
    const action = actionRaw ? actionMap[actionRaw] : undefined;
    if (!action) {
      writeErr('Usage: barocss-cad bom-sourcing <add|compare|status|export-csv|approve|reject> --ledger <ledger.json> [--record <record.json>] [--lines <lines.json>] [--required-specs <specs.json>] [--part <partId>] [--currency <ISO>] [--record-id <id>] [--actor <user>] [--reason <text>] [--now <iso>] [--out <path>]');
      return 2;
    }
    const ledgerPath = getFlagValue(rest, ['--ledger']);
    const recordPath = getFlagValue(rest, ['--record']);
    const linesPath = getFlagValue(rest, ['--lines']);
    const requiredSpecsPath = getFlagValue(rest, ['--required-specs']);
    const statedSpecsPath = getFlagValue(rest, ['--stated-specs']);
    const partId = getFlagValue(rest, ['--part']);
    const targetCurrency = getFlagValue(rest, ['--currency']);
    const recordId = getFlagValue(rest, ['--record-id']);
    const actor = getFlagValue(rest, ['--actor']);
    const reason = getFlagValue(rest, ['--reason']);
    const now = getFlagValue(rest, ['--now']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    try {
      const readJsonFlag = (p: string | undefined): unknown => (p ? JSON.parse(readFileSync(resolve(p), 'utf8')) : undefined);
      const result = executeBomSourcingAction({
        action,
        surface: 'cli',
        ...(ledgerPath ? { ledgerPath } : {}),
        ...(recordPath ? { record: readJsonFlag(recordPath) as BomSourcingRequest['record'] } : {}),
        ...(linesPath ? { lines: readJsonFlag(linesPath) as BomSourcingRequest['lines'] } : {}),
        ...(requiredSpecsPath ? { requiredSpecs: readJsonFlag(requiredSpecsPath) as BomSourcingRequest['requiredSpecs'] } : {}),
        ...(statedSpecsPath ? { statedSpecs: readJsonFlag(statedSpecsPath) as BomSourcingRequest['statedSpecs'] } : {}),
        ...(partId ? { partId } : {}),
        ...(targetCurrency ? { targetCurrency } : {}),
        ...(recordId ? { recordId } : {}),
        ...(actor ? { actor, actorRole: 'user' } : {}),
        ...(reason ? { reason } : {}),
        ...(now ? { now, decidedAt: now } : {}),
        ...(outPath && action === 'export_csv' ? { outCsvPath: outPath } : {}),
      });
      if (outPath && action !== 'export_csv') {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(result, null, 2) + '\n', 'utf8'));
      }
      writeOut(result);
      return 0;
    } catch (err) {
      if (err instanceof SourcingApprovalError) {
        writeOut({ ok: false, refusal: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
        return 1;
      }
      writeOut({ ok: false, refusal: toCliRefusal(err, 'BOM_SOURCING_FAILED') });
      return 1;
    }
  }

  if (sub === 'readiness') {
    const valueFlags = new Set(['--unit', '--body', '--min-wall', '--out', '-o']);
    const positionals: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (valueFlags.has(tok)) { i += 1; continue; }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const targetPath = positionals[0];
    if (!targetPath) {
      writeErr('Usage: barocss-cad readiness <file.bcad|stl|obj> [--unit mm|cm|m|in] [--body <key>] [--min-wall <mm>] [--strict] [--no-brep] [--no-mesh] [--no-dfm] [--no-export] [--out <report.json>]');
      return 2;
    }
    const unit = getFlagValue(rest, ['--unit']);
    const body = getFlagValue(rest, ['--body']);
    const minWallRaw = getFlagValue(rest, ['--min-wall']);
    const outReport = getFlagValue(rest, ['--out', '-o']);
    const strict = rest.includes('--strict');
    try {
      let minWallMM: number | undefined;
      if (minWallRaw !== undefined) {
        const n = Number(minWallRaw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--min-wall must be a positive finite number in mm (got "${minWallRaw}").`);
        }
        minWallMM = n;
      }
      const report = await evaluateFileManufacturingReadiness(targetPath, {
        ...(unit ? { unit } : {}),
        ...(body ? { body } : {}),
        ...(minWallMM !== undefined ? { minWallMM } : {}),
        strict,
        runBrep: !rest.includes('--no-brep'),
        runMesh: !rest.includes('--no-mesh'),
        runDfm: !rest.includes('--no-dfm'),
        runExport: !rest.includes('--no-export'),
      });
      const payload = { ok: report.ready, ...report };
      if (outReport) {
        writeAtomicBytes(resolve(outReport), Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8'));
      }
      writeOut(payload);
      return report.ready ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'READINESS_FAILED') });
      return 1;
    }
  }

  if (sub === 'mesh-check') {
    const valueFlags = new Set(['--unit', '--out', '-o']);
    const positionals: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (valueFlags.has(tok)) { i += 1; continue; }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const meshPath = positionals[0];
    if (!meshPath) {
      writeErr('Usage: barocss-cad mesh-check <file.stl|obj> [--unit mm|cm|m|in] [--strict] [--out <report.json>]');
      return 2;
    }
    const unit = getFlagValue(rest, ['--unit']);
    const outReport = getFlagValue(rest, ['--out', '-o']);
    const strict = rest.includes('--strict');
    try {
      const report = checkMeshFile(meshPath, { ...(unit ? { unit } : {}), strict });
      const payload = { ok: report.passed, ...report };
      if (outReport) {
        writeAtomicBytes(resolve(outReport), Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8'));
      }
      writeOut(payload);
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'MESH_CHECK_FAILED') });
      return 1;
    }
  }

  if (sub === 'mesh-repair') {
    const valueFlags = new Set(['--unit', '--out', '-o', '--floater-min-fraction', '--weld-distance']);
    const positionals: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (valueFlags.has(tok)) { i += 1; continue; }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const meshPath = positionals[0];
    const outPath = getFlagValue(rest, ['--out', '-o']);
    if (!meshPath || !outPath) {
      writeErr('Usage: barocss-cad mesh-repair <file.stl|obj> --out <repaired.stl|obj> [--unit mm|cm|m|in] [--strict] [--no-weld] [--no-degenerate] [--no-fins] [--no-orient] [--no-fill] [--no-floaters] [--floater-min-fraction <f>] [--weld-distance <mm>]');
      return 2;
    }
    const unit = getFlagValue(rest, ['--unit']);
    const strict = rest.includes('--strict');
    const floaterFracRaw = getFlagValue(rest, ['--floater-min-fraction']);
    const weldDistRaw = getFlagValue(rest, ['--weld-distance']);
    try {
      let floaterMinFraction: number | undefined;
      if (floaterFracRaw !== undefined) {
        const n = Number(floaterFracRaw);
        if (!Number.isFinite(n) || n < 0 || n > 1) {
          throw new Error(`--floater-min-fraction must be a number in [0, 1] (got "${floaterFracRaw}").`);
        }
        floaterMinFraction = n;
      }
      let weldDistance: number | undefined;
      if (weldDistRaw !== undefined) {
        const n = Number(weldDistRaw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--weld-distance must be a positive finite number in mm (got "${weldDistRaw}").`);
        }
        weldDistance = n;
      }
      const steps: MeshRepairSteps = {
        weld: !rest.includes('--no-weld'),
        degenerate: !rest.includes('--no-degenerate'),
        fins: !rest.includes('--no-fins'),
        orient: !rest.includes('--no-orient'),
        fill: !rest.includes('--no-fill'),
        floaters: rest.includes('--no-floaters') ? false : { minFraction: floaterMinFraction ?? 0.01 },
        ...(weldDistance !== undefined ? { weldDistance } : {}),
      };
      const report = repairMeshFileToPath(meshPath, outPath, {
        ...(unit ? { unit } : {}),
        strict,
        steps,
      });
      writeOut({ ok: report.passed, ...report });
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'MESH_REPAIR_FAILED') });
      return 1;
    }
  }

  if (sub === 'mesh-quad-gate') {
    const valueFlags = new Set(['--unit', '--out', '-o', '--weld-distance', '--max-dihedral-deg']);
    const positionals: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (valueFlags.has(tok)) { i += 1; continue; }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const meshPath = positionals[0];
    if (!meshPath) {
      writeErr('Usage: barocss-cad mesh-quad-gate <file.stl|obj> [--unit mm|cm|m|in] [--auto-repair] [--out <quad.obj>] [--weld-distance <mm>] [--max-dihedral-deg <deg>]');
      return 2;
    }
    const unit = getFlagValue(rest, ['--unit']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    const autoRepair = rest.includes('--auto-repair');
    const weldDistRaw = getFlagValue(rest, ['--weld-distance']);
    const maxDihedralRaw = getFlagValue(rest, ['--max-dihedral-deg']);
    try {
      let weldDistance: number | undefined;
      if (weldDistRaw !== undefined) {
        const n = Number(weldDistRaw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--weld-distance must be a positive finite number in mm (got "${weldDistRaw}").`);
        }
        weldDistance = n;
      }
      let maxDihedralDeg: number | undefined;
      if (maxDihedralRaw !== undefined) {
        const n = Number(maxDihedralRaw);
        if (!Number.isFinite(n) || n < 0 || n >= 180) {
          throw new Error(`--max-dihedral-deg must be a finite number in [0, 180) (got "${maxDihedralRaw}").`);
        }
        maxDihedralDeg = n;
      }
      const report = quadGateMeshFile(meshPath, {
        ...(unit ? { unit } : {}),
        autoRepair,
        ...(outPath ? { out: outPath } : {}),
        ...(weldDistance !== undefined ? { weldDistance } : {}),
        ...(maxDihedralDeg !== undefined ? { maxDihedralDeg } : {}),
      });
      writeOut({ ok: report.passed, ...report });
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'MESH_QUAD_GATE_FAILED') });
      return 1;
    }
  }

  if (sub === 'continuum') {
    const action = rest[0];
    const valueFlags = new Set(['--tensions', '--displacements', '--spool-angles', '--target', '--rotation', '--obstacles', '--format', '--name']);
    const positionals: string[] = [];
    for (let i = 1; i < rest.length; i++) {
      const tok = rest[i];
      if (valueFlags.has(tok)) { i += 1; continue; }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const docPath = positionals[0];
    if (!action || !['fk', 'ik', 'interference', 'export'].includes(action) || !docPath) {
      writeErr('Usage: barocss-cad continuum <fk|ik|interference|export> <doc.bcad|json> [--tensions <json>] [--displacements <json>] [--spool-angles <json>] [--target <x,y,z>] [--rotation <rx,ry,rz>] [--obstacles <json>] [--format urdf|mjcf|sdf|usd]');
      return 2;
    }
    try {
      const absPath = resolve(docPath);
      if (!existsSync(absPath)) {
        writeOut({ ok: false, refusal: { code: CONTINUUM_REFUSAL_CODES.INVALID_INPUT, message: `File not found: ${docPath}` } });
        return 1;
      }
      const parsed = JSON.parse(readFileSync(absPath, 'utf8')) as StudioDoc & { continuum?: ContinuumMechanismSpec };
      const spec = parsed.robot?.continuum ?? parsed.continuum;
      if (!spec) {
        writeOut({ ok: false, refusal: { code: CONTINUUM_REFUSAL_CODES.INVALID_SPEC, message: `No robot.continuum declaration in ${docPath}` } });
        return 1;
      }
      const parseJsonFlag = (flag: string): unknown => {
        const raw = getFlagValue(rest, [flag]);
        return raw !== undefined ? JSON.parse(raw) : undefined;
      };
      const poseInput: ContinuumPoseInput = {
        ...(parseJsonFlag('--tensions') !== undefined ? { tensionsN: parseJsonFlag('--tensions') as Record<string, number> } : {}),
        ...(parseJsonFlag('--displacements') !== undefined ? { displacementsMm: parseJsonFlag('--displacements') as Record<string, number> } : {}),
        ...(parseJsonFlag('--spool-angles') !== undefined ? { spoolAnglesDeg: parseJsonFlag('--spool-angles') as Record<string, number> } : {}),
      };
      if (action === 'fk') {
        const fk = evaluateContinuumFk(spec, poseInput);
        if (!fk.ok) {
          writeOut({ ok: false, schema: CONTINUUM_REPORT_SCHEMA, action, refusal: { code: fk.code, message: fk.message }, violations: fk.violations });
          return 1;
        }
        writeOut({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: fk });
        return 0;
      }
      if (action === 'ik') {
        const targetRaw = getFlagValue(rest, ['--target']);
        if (!targetRaw) {
          writeErr('Usage: barocss-cad continuum ik <doc.bcad|json> --target <x,y,z> [--rotation <rx,ry,rz>]');
          return 2;
        }
        const pos = targetRaw.split(',').map(Number);
        const rotRaw = getFlagValue(rest, ['--rotation']);
        const rot = rotRaw ? rotRaw.split(',').map(Number) : undefined;
        const target: ContinuumIkTarget = {
          positionMm: pos as unknown as readonly [number, number, number],
          ...(rot ? { rotationDeg: rot as unknown as readonly [number, number, number], mode: 'pose' as const } : { mode: 'position' as const }),
        };
        const ik = solveContinuumIk(spec, target);
        if (!ik.ok) {
          writeOut({ ok: false, schema: CONTINUUM_REPORT_SCHEMA, action, refusal: { code: ik.code, message: ik.message }, result: ik });
          return 1;
        }
        writeOut({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: ik });
        return 0;
      }
      if (action === 'interference') {
        const obstacles = (parseJsonFlag('--obstacles') as ContinuumObstacle[] | undefined) ?? [];
        const rep = checkContinuumInterference(spec, poseInput, obstacles);
        if (!rep.ok) {
          writeOut({ ok: false, schema: CONTINUUM_REPORT_SCHEMA, action, refusal: { code: rep.code, message: rep.message }, violations: rep.violations });
          return 1;
        }
        writeOut({ ok: rep.clear, schema: CONTINUUM_REPORT_SCHEMA, action, result: rep });
        return rep.clear ? 0 : 1;
      }
      const fmt = (getFlagValue(rest, ['--format']) ?? 'mjcf').toLowerCase();
      if (fmt !== 'urdf' && fmt !== 'mjcf' && fmt !== 'sdf' && fmt !== 'usd') {
        writeErr(`Invalid --format "${fmt}" (expected urdf | mjcf | sdf | usd)`);
        return 2;
      }
      if (fmt === 'mjcf') {
        const name = getFlagValue(rest, ['--name']) ?? 'continuum_robot';
        const mjcf = exportContinuumMjcf(spec, name);
        if (!mjcf.ok) {
          writeOut({ ok: false, schema: CONTINUUM_REPORT_SCHEMA, action, refusal: { code: mjcf.code, message: mjcf.message }, violations: mjcf.violations });
          return 1;
        }
        writeOut({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: mjcf });
        return 0;
      }
      const audit = auditContinuumExportHonesty(spec, fmt);
      writeOut({ ok: true, schema: CONTINUUM_REPORT_SCHEMA, action, result: audit });
      return 0;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, CONTINUUM_REFUSAL_CODES.INVALID_INPUT) });
      return 1;
    }
  }

  if (sub === 'pcb' || sub === 'pcb-import' || sub === 'pcb-fit-check' || sub === 'pcb-revision-diff') {
    const pcbArgs = sub === 'pcb'
      ? rest
      : [sub === 'pcb-import' ? 'import' : sub === 'pcb-fit-check' ? 'fit-check' : 'diff', ...rest];
    const pcbSub = pcbArgs[0];
    const pcbRest = pcbArgs.slice(1);
    const valueFlags = new Set(['--out', '-o', '--name', '--current-rev', '--candidate-rev', '--tolerance', '--manifest']);
    const positionals: string[] = [];
    for (let i = 0; i < pcbRest.length; i++) {
      const tok = pcbRest[i];
      if (valueFlags.has(tok)) { i += 1; continue; }
      if (tok.startsWith('-')) continue;
      positionals.push(tok);
    }
    const outPath = getFlagValue(pcbRest, ['--out', '-o']);
    try {
      if (pcbSub === 'import') {
        const boardPath = positionals[0];
        if (!boardPath) {
          writeOut({ ok: false, refusal: { code: PCB_REFUSAL_CODES.CLI_MISSING_ARG, message: 'pcb import requires a .kicad_pcb file path.' } });
          return 2;
        }
        const name = getFlagValue(pcbRest, ['--name']) ?? boardPath;
        const source = readFileSync(resolve(boardPath), 'utf8');
        const res = runPcbImport({ source, options: { fileName: name } });
        if (!res.ok) {
          writeOut(res);
          return 1;
        }
        if (outPath) {
          writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(res.doc, null, 2) + '\n', 'utf8'));
        }
        writeOut({ ...res, ...(outPath ? { out: resolve(outPath) } : {}) });
        return 0;
      }
      if (pcbSub === 'fit-check') {
        const [docPath, specPath] = positionals;
        if (!docPath || !specPath) {
          writeOut({ ok: false, refusal: { code: PCB_REFUSAL_CODES.CLI_MISSING_ARG, message: 'pcb fit-check requires <doc.bcad|json> <fit-spec.json> paths.' } });
          return 2;
        }
        const loaded = await loadBcadDocument(resolve(docPath), { writeBackupOnMigrate: false });
        if (!loaded.ok) {
          writeOut(loaded);
          return 1;
        }
        const loadedDoc = loaded.doc;
        const fitSpec = JSON.parse(readFileSync(resolve(specPath), 'utf8'));
        const manifestFlag = getFlagValue(pcbRest, ['--manifest']);
        const manifest = manifestFlag ? JSON.parse(readFileSync(resolve(manifestFlag), 'utf8')) : undefined;
        const res = runPcbFitCheck({
          doc: loadedDoc,
          fitSpec,
          ...(manifest !== undefined ? { manifest } : {}),
          ...(pcbRest.includes('--evaluate') ? { evaluateBodies: true } : {}),
        });
        if (!res.ok) {
          writeOut(res);
          return 1;
        }
        if (outPath) {
          writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(res, null, 2) + '\n', 'utf8'));
        }
        writeOut({ ...res, ...(outPath ? { out: resolve(outPath) } : {}) });
        return res.status === 'fail' ? 1 : 0;
      }
      if (pcbSub === 'diff') {
        const [curPath, candPath] = positionals;
        if (!curPath || !candPath) {
          writeOut({ ok: false, refusal: { code: PCB_REFUSAL_CODES.CLI_MISSING_ARG, message: 'pcb diff requires <current.bcad|json> <candidate.bcad|json> paths.' } });
          return 2;
        }
        const loadedCur = await loadBcadDocument(resolve(curPath), { writeBackupOnMigrate: false });
        if (!loadedCur.ok) {
          writeOut(loadedCur);
          return 1;
        }
        const loadedCand = await loadBcadDocument(resolve(candPath), { writeBackupOnMigrate: false });
        if (!loadedCand.ok) {
          writeOut(loadedCand);
          return 1;
        }
        const currentDoc = loadedCur.doc;
        const candidateDoc = loadedCand.doc;
        const currentRevision = getFlagValue(pcbRest, ['--current-rev']);
        const candidateRevision = getFlagValue(pcbRest, ['--candidate-rev']);
        const tolRaw = getFlagValue(pcbRest, ['--tolerance']);
        let toleranceMM: number | undefined;
        if (tolRaw !== undefined) {
          const n = Number(tolRaw);
          if (!Number.isFinite(n) || n <= 0) {
            writeOut({ ok: false, refusal: { code: PCB_REFUSAL_CODES.REVISION_DIFF_FAILED, message: `--tolerance must be a positive number in mm (got "${tolRaw}").` } });
            return 1;
          }
          toleranceMM = n;
        }
        const res = runPcbRevisionDiff({
          currentDoc,
          candidateDoc,
          ...(currentRevision ? { currentRevision } : {}),
          ...(candidateRevision ? { candidateRevision } : {}),
          ...(toleranceMM !== undefined ? { toleranceMM } : {}),
        });
        if (!res.ok) {
          writeOut(res);
          return 1;
        }
        if (outPath) {
          writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(res, null, 2) + '\n', 'utf8'));
        }
        writeOut({ ...res, ...(outPath ? { out: resolve(outPath) } : {}) });
        return 0;
      }
      const fallback = executePcbCliCommand(pcbArgs, { readTextFile: p => readFileSync(resolve(p), 'utf8') });
      writeOut(fallback);
      return fallback.ok ? 0 : 2;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, PCB_REFUSAL_CODES.CLI_MISSING_ARG) });
      return 1;
    }
  }

  if (sub === 'assembly') {
    const asmSub = rest[0];
    if (!asmSub) {
      writeOut({
        ok: false,
        refusal: {
          code: ASSEMBLY_ROBOT_REFUSAL_CODES.CLI_MISSING_ARG,
          message: 'assembly requires a subcommand (list, check-interference, joint-reach, bom, explode, export).',
        },
      });
      return 2;
    }
    const asmRest = rest.slice(1);
    const valueFlags = new Set(['--doc', '--out', '-o', '--min-clearance', '--target', '--format', '--factor']);
    const docArg = getFlagValue(asmRest, ['--doc']) ?? firstPositional(asmRest, valueFlags);
    const outPath = getFlagValue(asmRest, ['--out', '-o']);
    try {
      let state = createEmptyAssemblyRobotState();
      let deps: ReturnType<typeof createStudioDocAssemblyRobotSession>['deps'] | undefined;
      if (docArg) {
        const loaded = await loadBcadDocument(resolve(docArg), { writeBackupOnMigrate: false });
        if (!loaded.ok) {
          writeOut(loaded);
          return 1;
        }
        const session = createStudioDocAssemblyRobotSession(loaded.doc);
        state = session.state;
        deps = session.deps;
      }
      const toolArgs: Record<string, unknown> = {
        ...(asmRest.includes('--summary') ? { summary: true } : {}),
        ...(asmRest.includes('--dof-free-only') ? { dof_free_only: true } : {}),
      };
      const minClearanceRaw = getFlagValue(asmRest, ['--min-clearance']);
      if (minClearanceRaw !== undefined) toolArgs.minClearanceMm = Number(minClearanceRaw);
      const factorRaw = getFlagValue(asmRest, ['--factor']);
      if (factorRaw !== undefined) toolArgs.factor = Number(factorRaw);
      const formatRaw = getFlagValue(asmRest, ['--format']);
      if (formatRaw !== undefined) toolArgs.format = formatRaw;
      const targetRaw = getFlagValue(asmRest, ['--target']);
      if (targetRaw !== undefined) {
        toolArgs.target = targetRaw.split(',').map((s) => Number(s.trim()));
      }
      const outcome = executeAssemblyRobotCli(`assembly ${asmSub}`, toolArgs, state, deps);
      if (outPath && outcome.ok) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(outcome, null, 2) + '\n', 'utf8'));
      }
      writeOut(outcome);
      if (!outcome.ok) return 1;
      const probeStatus = (outcome.data as { status?: string }).status;
      if (probeStatus === 'FAIL' || (asmRest.includes('--strict') && probeStatus === 'NOT_RUN')) {
        return 1;
      }
      return 0;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, ASSEMBLY_ROBOT_REFUSAL_CODES.CLI_MISSING_ARG) });
      return 1;
    }
  }

  if (sub === 'ticket') {
    const ticketSub = rest[0];
    if (!ticketSub) {
      writeOut({
        ok: false,
        refusal: {
          code: OPERATOR_TICKET_REFUSAL_CODES.CLI_MISSING_ARG,
          message: 'ticket requires a subcommand (issue, list, get, template, start, collect, verdict, overdue, expire, cancel).',
        },
      });
      return 2;
    }
    const tRest = rest.slice(1);
    const valueFlags = new Set([
      '--doc', '--store', '--out', '-o', '--template-out', '--id', '--action', '--part', '--instance',
      '--point', '--datum', '--face', '--edge', '--feature', '--axis', '--coords', '--instruction',
      '--expected', '--unit', '--tolerance', '--min', '--max', '--due', '--issued-at', '--by',
      '--temp-c', '--bed-temp-c', '--force-n', '--torque-nm', '--speed-mms', '--voltage-v', '--pressure-bar',
      '--status', '--effective-status', '--verdict', '--now', '--input', '--measured', '--outcome',
      '--note', '--reason', '--instrument', '--at',
    ]);
    const docArg = getFlagValue(tRest, ['--doc']) ?? firstPositional(tRest, valueFlags);
    const storeFlag = getFlagValue(tRest, ['--store']);
    const outPath = getFlagValue(tRest, ['--out', '-o']);
    try {
      let doc: StudioDoc | undefined;
      let resolvedDocPath: string | undefined;
      if (docArg) {
        resolvedDocPath = resolve(docArg);
        const loaded = await loadBcadDocument(resolvedDocPath, { writeBackupOnMigrate: false });
        if (!loaded.ok) {
          writeOut(loaded);
          return 1;
        }
        doc = loaded.doc;
      }
      const tickets = storeFlag
        ? loadOperatorTicketStore(storeFlag)
        : doc?.operatorTickets ?? [];

      const persistUpdate = async (
        nextDoc: StudioDoc | undefined,
        nextTickets: readonly import('@barocss/cad-model/api').OperatorTicket[],
      ): Promise<{ savedPath: string | null; storePath: string | null }> => {
        if (storeFlag) {
          return { savedPath: null, storePath: saveOperatorTicketStore(storeFlag, nextTickets) };
        }
        const dest = outPath ? resolve(outPath) : resolvedDocPath;
        if (nextDoc && dest) {
          await saveBcadDocumentSafe(dest, nextDoc);
          return { savedPath: dest, storePath: null };
        }
        return { savedPath: null, storePath: null };
      };

      if (ticketSub === 'issue') {
        const action = getFlagValue(tRest, ['--action']) as OperatorTicketActionKind | undefined;
        const pointId = getFlagValue(tRest, ['--point']);
        const instruction = getFlagValue(tRest, ['--instruction']);
        const expectedRaw = getFlagValue(tRest, ['--expected']);
        if (!action || !pointId || !instruction || expectedRaw === undefined) {
          writeOut({
            ok: false,
            refusal: {
              code: OPERATOR_TICKET_REFUSAL_CODES.CLI_MISSING_ARG,
              message: 'ticket issue requires --action, --point, --instruction, and --expected.',
            },
          });
          return 2;
        }
        let expected: OperatorExpectedInput;
        if (expectedRaw === 'true' || expectedRaw === 'false') {
          expected = { kind: 'boolean', value: expectedRaw === 'true' };
        } else {
          const tolRaw = getFlagValue(tRest, ['--tolerance']);
          const minRaw = getFlagValue(tRest, ['--min']);
          const maxRaw = getFlagValue(tRest, ['--max']);
          expected = {
            kind: 'numeric',
            value: Number(expectedRaw),
            unit: getFlagValue(tRest, ['--unit']) ?? 'mm',
            ...(tolRaw !== undefined ? { tolerance: Number(tolRaw) } : {}),
            ...(minRaw !== undefined ? { min: Number(minRaw) } : {}),
            ...(maxRaw !== undefined ? { max: Number(maxRaw) } : {}),
          };
        }
        const coordsRaw = getFlagValue(tRest, ['--coords']);
        const point: OperatorMeasurementPoint = {
          id: pointId,
          ...(getFlagValue(tRest, ['--datum']) ? { datum: getFlagValue(tRest, ['--datum'])! } : {}),
          ...(getFlagValue(tRest, ['--face']) ? { face: getFlagValue(tRest, ['--face'])! } : {}),
          ...(getFlagValue(tRest, ['--edge']) ? { edge: getFlagValue(tRest, ['--edge'])! } : {}),
          ...(getFlagValue(tRest, ['--feature']) ? { featureId: getFlagValue(tRest, ['--feature'])! } : {}),
          ...(getFlagValue(tRest, ['--axis']) ? { axis: getFlagValue(tRest, ['--axis']) as 'x' | 'y' | 'z' } : {}),
          ...(coordsRaw
            ? {
                coordinatesMM: coordsRaw.split(',').map(s => Number(s.trim())) as unknown as [number, number, number],
              }
            : {}),
        };
        const opParams: Record<string, number> = {};
        const optNum = (flag: string, key: keyof OperatorOperatingParams) => {
          const raw = getFlagValue(tRest, [flag]);
          if (raw !== undefined) opParams[key] = Number(raw);
        };
        optNum('--temp-c', 'temperatureC');
        optNum('--bed-temp-c', 'bedTemperatureC');
        optNum('--force-n', 'forceN');
        optNum('--torque-nm', 'torqueNm');
        optNum('--speed-mms', 'probeSpeedMmS');
        optNum('--voltage-v', 'voltageV');
        optNum('--pressure-bar', 'pressureBar');

        const byId = getFlagValue(tRest, ['--by']);
        const issued = runIssueOperatorTicket({
          ...(doc ? { doc } : {}),
          existingTickets: tickets,
          input: {
            ...(getFlagValue(tRest, ['--id']) ? { id: getFlagValue(tRest, ['--id'])! } : {}),
            action,
            ...(doc ? { doc } : {}),
            ...(getFlagValue(tRest, ['--part']) ? { partId: getFlagValue(tRest, ['--part'])! } : {}),
            ...(getFlagValue(tRest, ['--instance']) ? { instanceId: getFlagValue(tRest, ['--instance'])! } : {}),
            measurementPoint: point,
            instruction,
            expected,
            ...(Object.keys(opParams).length > 0 ? { operatingParams: opParams as OperatorOperatingParams } : {}),
            ...(getFlagValue(tRest, ['--due']) ? { dueAt: getFlagValue(tRest, ['--due'])! } : {}),
            ...(getFlagValue(tRest, ['--issued-at']) ? { issuedAt: getFlagValue(tRest, ['--issued-at'])! } : {}),
            ...(byId ? { issuedBy: { kind: 'agent', id: byId } } : {}),
          },
        });
        const saved = await persistUpdate(issued.nextDoc, issued.nextTickets);
        const templateOut = getFlagValue(tRest, ['--template-out']);
        const templatePath = templateOut
          ? writeOperatorCollectionTemplate(templateOut, issued.ticket).path
          : null;
        writeOut({
          ok: true,
          ticket: issued.ticket,
          template: issued.template,
          ...saved,
          templatePath,
        });
        return 0;
      }

      if (ticketSub === 'list') {
        const res = runListOperatorTickets({
          tickets,
          ...(doc ? { currentDoc: doc } : {}),
          ...(getFlagValue(tRest, ['--status'])
            ? { status: getFlagValue(tRest, ['--status']) as OperatorTicketStatus }
            : {}),
          ...(getFlagValue(tRest, ['--effective-status'])
            ? { effectiveStatus: getFlagValue(tRest, ['--effective-status']) as OperatorTicketStatus }
            : {}),
          ...(getFlagValue(tRest, ['--action'])
            ? { action: getFlagValue(tRest, ['--action']) as OperatorTicketActionKind }
            : {}),
          ...(getFlagValue(tRest, ['--part']) ? { partId: getFlagValue(tRest, ['--part'])! } : {}),
          ...(getFlagValue(tRest, ['--instance']) ? { instanceId: getFlagValue(tRest, ['--instance'])! } : {}),
          ...(getFlagValue(tRest, ['--verdict'])
            ? { verdictStatus: getFlagValue(tRest, ['--verdict']) as never }
            : {}),
          ...(tRest.includes('--overdue') ? { overdueOnly: true } : {}),
          ...(tRest.includes('--stale') ? { staleOnly: true } : {}),
          ...(getFlagValue(tRest, ['--now']) ? { now: getFlagValue(tRest, ['--now'])! } : {}),
        });
        writeOut(res);
        return 0;
      }

      if (ticketSub === 'get' || ticketSub === 'template' || ticketSub === 'verdict') {
        const ticketId = getFlagValue(tRest, ['--id']);
        if (!ticketId) {
          writeOut({
            ok: false,
            refusal: {
              code: OPERATOR_TICKET_REFUSAL_CODES.CLI_MISSING_ARG,
              message: `ticket ${ticketSub} requires --id <ticketId>.`,
            },
          });
          return 2;
        }
        const res = runGetOperatorTicket({
          tickets,
          ticketId,
          ...(doc ? { currentDoc: doc } : {}),
          ...(getFlagValue(tRest, ['--now']) ? { now: getFlagValue(tRest, ['--now'])! } : {}),
          includeTemplate: ticketSub === 'template',
        });
        if (ticketSub === 'template') {
          const templatePath = outPath
            ? writeOperatorCollectionTemplate(outPath, res.ticket).path
            : null;
          writeOut({ ok: true, template: res.template, templatePath });
          return 0;
        }
        if (ticketSub === 'verdict') {
          const payload = { ok: true, verdictReport: res.verdictReport, trace: res.trace };
          if (outPath) {
            writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8'));
          }
          writeOut(payload);
          const vs = res.verdictReport.verdictStatus;
          if (vs === 'fail' || vs === 'out_of_tolerance') return 1;
          if (tRest.includes('--strict') && vs !== 'pass') return 1;
          return 0;
        }
        writeOut(res);
        return 0;
      }

      if (ticketSub === 'collect') {
        const inputPath = getFlagValue(tRest, ['--input']);
        let ticketId = getFlagValue(tRest, ['--id']) ?? '';
        let collectInput: Parameters<typeof runCollectOperatorTicket>[0]['input'];
        if (inputPath) {
          const submission = readOperatorCollectionFile(inputPath);
          if (!ticketId) ticketId = submission.ticketId;
          else if (ticketId !== submission.ticketId) {
            writeOut({
              ok: false,
              refusal: {
                code: OPERATOR_TICKET_REFUSAL_CODES.PIN_MISMATCH,
                message: `--id ("${ticketId}") does not match collection file ticketId ("${submission.ticketId}").`,
              },
            });
            return 1;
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
          const measuredRaw = getFlagValue(tRest, ['--measured']);
          const outcome = (getFlagValue(tRest, ['--outcome']) ?? 'completed') as OperatorExecutionOutcome;
          if (!ticketId || (outcome === 'completed' && measuredRaw === undefined)) {
            writeOut({
              ok: false,
              refusal: {
                code: OPERATOR_TICKET_REFUSAL_CODES.CLI_MISSING_ARG,
                message: 'ticket collect requires --input <measurement.json> OR (--id <ticketId> and --measured <value>).',
              },
            });
            return 2;
          }
          const measuredValue =
            measuredRaw === undefined
              ? undefined
              : measuredRaw === 'true' || measuredRaw === 'false'
                ? measuredRaw === 'true'
                : Number(measuredRaw);
          const attachments: OperatorAttachment[] = [];
          for (let i = 0; i < tRest.length; i++) {
            if (tRest[i] === '--attach' && tRest[i + 1]) {
              const p = tRest[i + 1];
              attachments.push({ name: p.split('/').pop() || p, kind: 'file', path: p });
              i += 1;
            }
          }
          collectInput = {
            collectedBy: { kind: 'human', id: getFlagValue(tRest, ['--by']) ?? 'operator' },
            ...(getFlagValue(tRest, ['--at']) ? { collectedAt: getFlagValue(tRest, ['--at'])! } : {}),
            executionOutcome: outcome,
            ...(measuredValue !== undefined ? { measuredValue } : {}),
            ...(getFlagValue(tRest, ['--unit']) ? { measuredUnit: getFlagValue(tRest, ['--unit'])! } : {}),
            ...(getFlagValue(tRest, ['--instrument']) ? { instrument: getFlagValue(tRest, ['--instrument'])! } : {}),
            ...(getFlagValue(tRest, ['--note']) ? { notes: getFlagValue(tRest, ['--note'])! } : {}),
            attachments,
          };
        }
        const res = runCollectOperatorTicket({
          ...(doc ? { doc } : {}),
          tickets,
          ticketId,
          input: collectInput,
        });
        const saved = await persistUpdate(res.nextDoc, res.nextTickets);
        writeOut({
          ok: true,
          ticket: res.ticket,
          verdictReport: res.verdictReport,
          trace: res.trace,
          ...saved,
        });
        return 0;
      }

      if (ticketSub === 'start' || ticketSub === 'overdue' || ticketSub === 'expire' || ticketSub === 'cancel') {
        const ticketId = getFlagValue(tRest, ['--id']);
        if (!ticketId) {
          writeOut({
            ok: false,
            refusal: {
              code: OPERATOR_TICKET_REFUSAL_CODES.CLI_MISSING_ARG,
              message: `ticket ${ticketSub} requires --id <ticketId>.`,
            },
          });
          return 2;
        }
        const byId = getFlagValue(tRest, ['--by']);
        const res = runTransitionOperatorTicket({
          ...(doc ? { doc } : {}),
          tickets,
          ticketId,
          transition: ticketSub as OperatorTicketTransitionKind,
          ...(byId ? { actor: { kind: ticketSub === 'start' ? 'human' : 'agent', id: byId } } : {}),
          ...(getFlagValue(tRest, ['--reason']) ? { reason: getFlagValue(tRest, ['--reason'])! } : {}),
          ...(getFlagValue(tRest, ['--note']) ? { note: getFlagValue(tRest, ['--note'])! } : {}),
          ...(getFlagValue(tRest, ['--at']) ? { at: getFlagValue(tRest, ['--at'])! } : {}),
        });
        const saved = await persistUpdate(res.nextDoc, res.nextTickets);
        writeOut({
          ok: true,
          ticket: res.ticket,
          verdictReport: res.verdictReport,
          trace: res.trace,
          ...saved,
        });
        return 0;
      }

      writeOut({
        ok: false,
        refusal: {
          code: OPERATOR_TICKET_REFUSAL_CODES.CLI_UNKNOWN_SUBCOMMAND,
          message: `Unknown ticket subcommand "${ticketSub}".`,
        },
      });
      return 2;
    } catch (err) {
      writeOut({ ok: false, refusal: toOperatorTicketRefusal(err) });
      return 1;
    }
  }

  if (sub === 'robot-sequence') {
    const seqSub = rest[0];
    if (seqSub !== 'declare' && seqSub !== 'verify') {
      writeOut({
        ok: false,
        refusal: {
          code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
          message: 'robot-sequence requires a subcommand: declare | verify.',
        },
      });
      return 2;
    }
    const seqRest = rest.slice(1);
    const valueFlags = new Set(['--sequence', '--sequence-id', '--workcell', '--samples', '--out', '-o']);
    const positionals: string[] = [];
    for (let i = 0; i < seqRest.length; i++) {
      const tok = seqRest[i];
      if (valueFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (!tok.startsWith('-')) positionals.push(tok);
    }
    const outPath = getFlagValue(seqRest, ['--out', '-o']);
    try {
      if (seqSub === 'declare') {
        const docPath = positionals[0];
        const seqPath = getFlagValue(seqRest, ['--sequence']) ?? positionals[1];
        if (!docPath || !seqPath) {
          writeOut({
            ok: false,
            refusal: {
              code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
              message: 'robot-sequence declare requires <doc.bcad> <sequence.json> (or --sequence <sequence.json>).',
            },
          });
          return 2;
        }
        const loaded = existsSync(resolve(docPath))
          ? await loadBcadDocument(resolve(docPath), { writeBackupOnMigrate: false })
          : { ok: true as const, doc: emptyDoc() };
        if (!loaded.ok) {
          writeOut(loaded);
          return 1;
        }
        const sequence = JSON.parse(readFileSync(resolve(seqPath), 'utf8')) as CooperativeTaskSequence;
        const declared = declareCooperativeSequence(loaded.doc, sequence);
        if (!declared.ok) {
          writeOut({ ok: false, refusal: declared.refusal });
          return 1;
        }
        const targetPath = resolve(outPath ?? docPath);
        await saveBcadDocumentSafe(targetPath, declared.doc);
        writeOut({
          ok: true,
          sequenceId: declared.sequence.id,
          stepCount: declared.sequence.steps.length,
          robots: [...new Set(declared.sequence.steps.map(s => s.robot))],
          revision: revisionOf(declared.doc),
          out: targetPath,
        });
        return 0;
      }

      // verify
      const docPath = positionals[0];
      const seqPath = getFlagValue(seqRest, ['--sequence']);
      const seqId = getFlagValue(seqRest, ['--sequence-id']);
      const workcellPath = getFlagValue(seqRest, ['--workcell']);
      if (!workcellPath) {
        writeOut({
          ok: false,
          refusal: {
            code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
            message: 'robot-sequence verify requires --workcell <workcell.json>.',
          },
        });
        return 2;
      }
      let sequence: CooperativeTaskSequence | undefined;
      if (seqPath) {
        sequence = JSON.parse(readFileSync(resolve(seqPath), 'utf8')) as CooperativeTaskSequence;
      } else if (docPath) {
        const loaded = await loadBcadDocument(resolve(docPath), { writeBackupOnMigrate: false });
        if (!loaded.ok) {
          writeOut(loaded);
          return 1;
        }
        const stored = readRobot(loaded.doc.robot).cooperativeSequences ?? [];
        sequence = seqId ? stored.find(s => s.id === seqId) : stored[0];
        if (!sequence) {
          writeOut({
            ok: false,
            refusal: {
              code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.SEQUENCE_NOT_FOUND,
              message: `No cooperative sequence ${seqId ? `"${seqId}"` : ''} found in ${docPath}.`,
            },
          });
          return 1;
        }
      } else {
        writeOut({
          ok: false,
          refusal: {
            code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE,
            message: 'robot-sequence verify requires <doc.bcad> (with declared sequence) or --sequence <sequence.json>.',
          },
        });
        return 2;
      }
      const workcell = JSON.parse(readFileSync(resolve(workcellPath), 'utf8')) as CooperativeWorkcellSpec;
      const samplesRaw = getFlagValue(seqRest, ['--samples']);
      const samplesPerStep = samplesRaw !== undefined ? Number(samplesRaw) : undefined;
      if (samplesPerStep !== undefined && (!Number.isInteger(samplesPerStep) || samplesPerStep < 2 || samplesPerStep > 64)) {
        writeOut({
          ok: false,
          refusal: {
            code: COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE,
            message: `--samples must be an integer between 2 and 64 (got "${samplesRaw}").`,
          },
        });
        return 2;
      }
      const report = verifyCooperativeSequence(sequence, workcell, {
        ...(samplesPerStep !== undefined ? { samplesPerStep } : {}),
        ...(seqRest.includes('--concurrent') ? { allowConcurrentIndependentSteps: true } : {}),
      });
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
      }
      writeOut({ ...report, ...(outPath ? { out: resolve(outPath) } : {}) });
      return report.ok ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE) });
      return 1;
    }
  }

  if (sub === 'robot') {
    const robotSub = rest[0]?.trim().toLowerCase() ?? '';
    const robotRest = rest.slice(1);
    const robotValueFlags = new Set([
      '--collision-mode', '--name', '--mode', '--token', '--waypoints', '--duration', '--dt', '--profile', '--out', '-o',
    ]);
    const target = robotRest.find((a, idx) => !a.startsWith('-') && (idx === 0 || !robotValueFlags.has(robotRest[idx - 1])));
    const outPath = getFlagValue(robotRest, ['--out', '-o']);
    try {
      if (robotSub === 'export-usd' || robotSub === 'export_usd') {
        if (!target) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'robot export-usd requires <file.barocad|file.bcad|file.urdf|file.xml>.' } });
          return 2;
        }
        const collisionMode = validateCliCollisionMode(getFlagValue(robotRest, ['--collision-mode']), '--collision-mode');
        const name = getFlagValue(robotRest, ['--name']);
        const resolved = await resolveRobotAssembly({ docPath: resolve(target) });
        const report = exportRobotUsdFromAssembly(resolved, {
          ...(name ? { name } : {}),
          ...(collisionMode ? { collisionMode } : {}),
          ...(outPath ? { out: resolve(outPath) } : {}),
        });
        writeOut(report);
        return 0;
      }
      if (robotSub === 'annotate-review' || robotSub === 'annotate_review' || robotSub === 'robot_annotate') {
        if (!target) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'robot annotate-review requires <file.barocad|file.bcad|file.urdf|file.xml>.' } });
          return 2;
        }
        const mode = (getFlagValue(robotRest, ['--mode']) ?? 'propose').trim();
        const resolved = await resolveRobotAssembly({ docPath: resolve(target) });
        if (mode === 'propose') {
          const proposal = proposeRobotAnnotationReview(resolved);
          if (outPath) writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(proposal, null, 2) + '\n', 'utf8'));
          writeOut(proposal);
          return 0;
        }
        if (mode === 'verify_motion') {
          const token = getFlagValue(robotRest, ['--token']);
          const wpRaw = getFlagValue(robotRest, ['--waypoints']);
          const waypoints = wpRaw
            ? (JSON.parse(wpRaw.startsWith('@') ? readFileSync(resolve(wpRaw.slice(1)), 'utf8') : wpRaw) as Record<string, number>[])
            : undefined;
          const durationRaw = getFlagValue(robotRest, ['--duration']);
          const dtRaw = getFlagValue(robotRest, ['--dt']);
          const profileRaw = getFlagValue(robotRest, ['--profile']);
          const verified = verifyExternalMotionClip(resolved, {
            ...(token ? { approvedReviewToken: token } : {}),
            ...(waypoints ? { waypoints } : {}),
            ...(durationRaw !== undefined ? { durationS: Number(durationRaw) } : {}),
            ...(dtRaw !== undefined ? { dtS: Number(dtRaw) } : {}),
            ...(profileRaw === 'trapezoid' || profileRaw === 's-curve' ? { profile: profileRaw } : {}),
          });
          if (outPath) writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(verified, null, 2) + '\n', 'utf8'));
          writeOut(verified);
          return verified.passed ? 0 : 1;
        }
        writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: `robot annotate-review --mode must be "propose" or "verify_motion" (got "${mode}").` } });
        return 2;
      }
      writeOut({
        ok: false,
        refusal: { code: 'INVALID_PARAMS', message: `Unknown robot subcommand "${robotSub}". Expected one of: export-usd, annotate-review.` },
      });
      return 2;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'ROBOT_CLI_FAILED') });
      return 1;
    }
  }

  if (sub === 'cam') {
    const camSub = rest[0]?.trim().toLowerCase() ?? '';
    const camRest = rest.slice(1);
    const camValueFlags = new Set([
      '--machine', '--dialect', '--part', '--body', '--tier', '--release-tier',
      '--step-out', '--html-out', '--gcode', '--stock-step', '--pocket-depth',
      '--clearance', '--relief-radius', '--out', '-o', '--report-out',
    ]);
    const target = camRest.find((a, idx) => !a.startsWith('-') && (idx === 0 || !camValueFlags.has(camRest[idx - 1])));
    const machine = getFlagValue(camRest, ['--machine']);
    const dialect = getFlagValue(camRest, ['--dialect']) as 'fanuc' | 'grbl' | 'linuxcnc' | undefined;
    const partName = getFlagValue(camRest, ['--part']);
    const body = getFlagValue(camRest, ['--body']);
    const outPath = getFlagValue(camRest, ['--out', '-o']);
    const reportOut = getFlagValue(camRest, ['--report-out']);
    const baseWorkpiece = {
      ...(target ? { docPath: resolve(target) } : {}),
      ...(partName ? { partName } : {}),
      ...(body ? { body } : {}),
    };

    try {
      if (camSub === 'plan' || camSub === 'cam_plan') {
        if (!target) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'cam plan requires <file.barocad|file.bcad>.' } });
          return 2;
        }
        const report = await runCamPlanForWorkpiece({
          ...baseWorkpiece,
          ...(machine ? { machine } : {}),
          ...(dialect ? { dialect } : {}),
        });
        if (outPath) writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
        writeOut(report);
        return report.validation.ok ? 0 : 1;
      }
      if (camSub === 'soft-jaw' || camSub === 'soft_jaw' || camSub === 'cam_soft_jaw') {
        if (!target) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'cam soft-jaw requires <file.barocad|file.bcad>.' } });
          return 2;
        }
        const stepOut = getFlagValue(camRest, ['--step-out']);
        const htmlOut = getFlagValue(camRest, ['--html-out']);
        const pocketDepthRaw = getFlagValue(camRest, ['--pocket-depth']);
        const clearanceRaw = getFlagValue(camRest, ['--clearance']);
        const reliefRaw = getFlagValue(camRest, ['--relief-radius']);
        const report = await runCamSoftJawForWorkpiece({
          ...baseWorkpiece,
          ...(machine ? { machineId: machine } : {}),
          ...(dialect ? { postDialect: dialect } : {}),
          ...(pocketDepthRaw !== undefined ? { pocketStepDepthMM: Number(pocketDepthRaw) } : {}),
          ...(clearanceRaw !== undefined ? { radialClearanceMM: Number(clearanceRaw) } : {}),
          ...(reliefRaw !== undefined ? { cornerReliefRadiusMM: Number(reliefRaw) } : {}),
          ...(stepOut ? { stepOut: resolve(stepOut) } : {}),
          ...(htmlOut ? { htmlOut: resolve(htmlOut) } : {}),
        });
        if (reportOut || outPath) {
          writeAtomicBytes(resolve((reportOut ?? outPath)!), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
        }
        writeOut(report);
        return report.brep.valid ? 0 : 1;
      }
      if (camSub === 'simulate-stock' || camSub === 'simulate_stock' || camSub === 'cam_simulate_stock') {
        if (!target) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'cam simulate-stock requires <file.barocad|file.bcad>.' } });
          return 2;
        }
        const stockStepRaw = getFlagValue(camRest, ['--stock-step']);
        const report = await runCamSimulateStockForWorkpiece({
          ...baseWorkpiece,
          ...(machine ? { machine } : {}),
          ...(dialect ? { dialect } : {}),
          ...(stockStepRaw !== undefined ? { stockStepMM: Number(stockStepRaw) } : {}),
        });
        if (outPath) writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
        writeOut(report);
        return report.passed ? 0 : 1;
      }
      if (camSub === 'backplot' || camSub === 'cam_backplot') {
        const gcodePath = getFlagValue(camRest, ['--gcode']);
        if (!target && !gcodePath) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'cam backplot requires <file.barocad|file.bcad> or --gcode <file.nc>.' } });
          return 2;
        }
        const report = await runCamBackplot({
          ...baseWorkpiece,
          ...(gcodePath ? { gcodePath: resolve(gcodePath) } : {}),
          ...(machine ? { machine } : {}),
          ...(dialect ? { dialect } : {}),
        });
        if (outPath) writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
        writeOut(report);
        return report.passed ? 0 : 1;
      }
      if (camSub === 'emit-gcode' || camSub === 'emit_gcode' || camSub === 'cam_emit_gcode') {
        if (!target) {
          writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'cam emit-gcode requires <file.barocad|file.bcad>.' } });
          return 2;
        }
        const tierRaw = getFlagValue(camRest, ['--tier', '--release-tier']) as CamReleaseTier | undefined;
        const verifyFlag = camRest.includes('--verify')
          ? true
          : camRest.includes('--no-verify')
            ? false
            : undefined;
        const report = await runCamEmitGCodeForWorkpiece({
          ...baseWorkpiece,
          ...(machine ? { machine } : {}),
          ...(dialect ? { dialect } : {}),
          ...(tierRaw ? { releaseTier: tierRaw } : {}),
          ...(verifyFlag !== undefined ? { verify: verifyFlag } : {}),
          ...(outPath ? { out: resolve(outPath) } : {}),
        });
        if (reportOut) writeAtomicBytes(resolve(reportOut), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
        writeOut(report);
        return 0;
      }
      writeOut({
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: `Unknown cam subcommand "${camSub}". Expected one of: plan, soft-jaw, simulate-stock, backplot, emit-gcode.`,
        },
      });
      return 2;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'CAM_FAILED') });
      return 1;
    }
  }

  if (sub === 'inspect-part') {
    const target = rest.find((a, idx) => !a.startsWith('-') && (idx === 0 || !['--script', '--part', '--body', '--vol-rel-err-max', '--out', '-o'].includes(rest[idx - 1])));
    const scriptPath = getFlagValue(rest, ['--script']);
    const partName = getFlagValue(rest, ['--part']);
    const bodyId = getFlagValue(rest, ['--body']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    const volRelErrMaxRaw = getFlagValue(rest, ['--vol-rel-err-max']);
    const volRelErrMax = volRelErrMaxRaw !== undefined ? Number(volRelErrMaxRaw) : undefined;
    try {
      let doc: StudioDoc | undefined;
      let source: string | undefined;
      if (scriptPath) {
        source = readFileSync(resolve(scriptPath), 'utf8');
      } else if (target) {
        const abs = resolve(target);
        if (abs.endsWith('.barocad')) {
          source = readFileSync(abs, 'utf8');
        } else {
          const loaded = await loadBcadDocument(abs, { writeBackupOnMigrate: false });
          if (!loaded.ok) {
            writeOut({ ok: false, refusal: loaded.refusal });
            return 1;
          }
          doc = loaded.doc;
        }
      } else {
        writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'inspect-part requires <file.bcad|file.barocad> or --script <file.barocad>.' } });
        return 2;
      }
      const report = await inspectPart({
        ...(doc ? { doc } : {}),
        ...(source ? { source } : {}),
        ...(partName ? { partName } : {}),
        ...(bodyId ? { bodyId } : {}),
        ...(volRelErrMax !== undefined ? { volRelErrMax } : {}),
        surface: 'cli',
      });
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
      }
      writeOut(report);
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'INSPECT_PART_FAILED') });
      return 1;
    }
  }

  if (sub === 'measure-joints') {
    const target = rest.find((a, idx) => !a.startsWith('-') && (idx === 0 || !['--pairs', '--max-air-gap', '--max-overlap', '--out', '-o'].includes(rest[idx - 1])));
    const outPath = getFlagValue(rest, ['--out', '-o']);
    if (!target) {
      writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'measure-joints requires <file.bcad>.' } });
      return 2;
    }
    try {
      const loaded = await loadBcadDocument(resolve(target), { writeBackupOnMigrate: false });
      if (!loaded.ok) {
        writeOut({ ok: false, refusal: loaded.refusal });
        return 1;
      }
      const pairsRaw = getFlagValue(rest, ['--pairs']);
      let pairs: JointPairSpec[] | undefined;
      if (pairsRaw) {
        const text = pairsRaw.startsWith('@') ? readFileSync(resolve(pairsRaw.slice(1)), 'utf8') : pairsRaw;
        pairs = JSON.parse(text) as JointPairSpec[];
      }
      const maxAirGapRaw = getFlagValue(rest, ['--max-air-gap']);
      const maxOverlapRaw = getFlagValue(rest, ['--max-overlap']);
      const report = measureJoints({
        doc: loaded.doc,
        ...(pairs ? { pairs } : {}),
        ...(maxAirGapRaw !== undefined ? { maxAirGapMm: Number(maxAirGapRaw), defaultMaxAirGapMm: Number(maxAirGapRaw) } : {}),
        ...(maxOverlapRaw !== undefined ? { defaultMaxOverlapMm3: Number(maxOverlapRaw) } : {}),
        surface: 'cli',
      });
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
      }
      writeOut(report);
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'MEASURE_JOINTS_FAILED') });
      return 1;
    }
  }

  if (sub === 'knolling-catalog') {
    const target = rest.find((a, idx) => !a.startsWith('-') && (idx === 0 || !['--columns', '--padding', '--tile-px', '--view', '--sheet-out', '--doc-out', '--out', '-o'].includes(rest[idx - 1])));
    const columnsRaw = getFlagValue(rest, ['--columns']);
    const paddingRaw = getFlagValue(rest, ['--padding']);
    const tilePxRaw = getFlagValue(rest, ['--tile-px']);
    const viewRaw = getFlagValue(rest, ['--view']);
    const sheetOut = getFlagValue(rest, ['--sheet-out']);
    const docOut = getFlagValue(rest, ['--doc-out']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    if (!target) {
      writeOut({ ok: false, refusal: { code: 'INVALID_PARAMS', message: 'knolling-catalog requires <file.barocad|file.bcad>.' } });
      return 2;
    }
    try {
      const report = await generateKnollingCatalog({
        docPath: resolve(target),
        ...(columnsRaw !== undefined ? { columns: Number(columnsRaw) } : {}),
        ...(paddingRaw !== undefined ? { paddingMm: Number(paddingRaw) } : {}),
        ...(tilePxRaw !== undefined ? { tilePx: Number(tilePxRaw) } : {}),
        ...(viewRaw ? { view: viewRaw as Parameters<typeof generateKnollingCatalog>[0]['view'] } : {}),
        ...(sheetOut ? { sheetOut: resolve(sheetOut) } : {}),
        ...(docOut ? { docOut: resolve(docOut) } : {}),
      });
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
      }
      writeOut(report);
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'KNOLLING_CATALOG_FAILED') });
      return 1;
    }
  }

  if (sub === 'compare-crops') {
    const rtPath = getFlagValue(rest, ['--rt']);
    const ptPath = getFlagValue(rest, ['--pt']);
    const refPath = getFlagValue(rest, ['--ref']);
    const roisRaw = getFlagValue(rest, ['--rois']);
    const coordMode = getFlagValue(rest, ['--coord-mode', '--coords']) as CropCoordinateMode | undefined;
    const maxLumaRaw = getFlagValue(rest, ['--max-luma-diff']);
    const maxHfRaw = getFlagValue(rest, ['--max-hf-ratio']);
    const contactSheetOut = getFlagValue(rest, ['--contact-sheet', '--contact-sheet-out']);
    const edgeOverlayOut = getFlagValue(rest, ['--edge-overlay-out', '--edge-overlay']);
    const outPath = getFlagValue(rest, ['--out', '-o']);
    if (!rtPath || !ptPath || !roisRaw) {
      writeOut({
        ok: false,
        refusal: {
          code: 'INVALID_PARAMS',
          message: 'compare-crops requires --rt <png> --pt <png> --rois <json|@file>.',
        },
      });
      return 2;
    }
    try {
      const roisText = roisRaw.startsWith('@') ? readFileSync(resolve(roisRaw.slice(1)), 'utf8') : roisRaw;
      const rois = JSON.parse(roisText) as CropRoiSpec[];
      const report = await compareImageCrops({
        rtBytes: readFileSync(resolve(rtPath)),
        ptBytes: readFileSync(resolve(ptPath)),
        ...(refPath ? { refBytes: readFileSync(resolve(refPath)) } : {}),
        rois,
        ...(coordMode ? { coordinateMode: coordMode } : {}),
        excludeBackground: rest.includes('--no-exclude-bg')
          ? false
          : rest.includes('--mask') || rest.includes('--exclude-background'),
        ...(maxLumaRaw !== undefined ? { maxLumaDiff: Number(maxLumaRaw) } : {}),
        ...(maxHfRaw !== undefined ? { maxHfRatio: Number(maxHfRaw) } : {}),
        ...(contactSheetOut ? { contactSheetOut: resolve(contactSheetOut) } : {}),
        ...(edgeOverlayOut ? { edgeOverlayOut: resolve(edgeOverlayOut) } : {}),
      });
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
      }
      writeOut(report);
      return report.passed ? 0 : 1;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'COMPARE_CROPS_FAILED') });
      return 1;
    }
  }

  if (sub === 'query-limits') {
    const outPath = getFlagValue(rest, ['--out', '-o']);
    try {
      const queryStr = getFlagValue(rest, ['--query', '-q']);
      const domainStr = getFlagValue(rest, ['--domain']) as KernelLimitDomain | undefined;
      const statusStr = getFlagValue(rest, ['--status']) as KernelLimitStatus | undefined;
      const report = queryKernelLimits({
        ...(queryStr !== undefined ? { query: queryStr } : {}),
        ...(domainStr !== undefined ? { domain: domainStr } : {}),
        ...(statusStr !== undefined ? { status: statusStr } : {}),
      });
      if (outPath) {
        writeAtomicBytes(resolve(outPath), Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8'));
      }
      writeOut(report);
      return 0;
    } catch (err) {
      writeOut({ ok: false, refusal: toCliRefusal(err, 'QUERY_LIMITS_FAILED') });
      return 1;
    }
  }

  if (sub === 'spec') {
    return handleSpec(rest);
  }

  if (sub === 'eval') {
    return handleEval(rest);
  }

  if (sub === 'run' || sub === 'replay-script') {
    return handleRun(rest);
  }

  writeErr(`Unknown subcommand "${sub}". Run "barocss-cad --help" for usage.`);
  return 2;
}
