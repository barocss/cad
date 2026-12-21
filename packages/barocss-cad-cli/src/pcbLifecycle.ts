import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { importKicadPcbDocument, type KicadPcbDocumentOptions } from '@barocss/cad-model/io/kicadPcb';
import {
  checkPcbEnclosureFit,
  parsePcbEnclosureFitSpec,
  type PcbEnclosureFitReport,
  type PcbEnclosureFitSpec,
  type PcbFitCheckStatus,
} from '@barocss/cad-model/io/pcbEnclosureFit';
import {
  evaluateStepAssemblyBodies,
  parsePcbStepManifest,
  type PcbStepManifest,
} from '@barocss/cad-model/io/pcbStepCheck';
import {
  comparePcbRevisions,
  type ComparePcbRevisionsInput,
  type PcbRevisionDiffReport,
} from '@barocss/cad-model/io/pcbRevision';
import { CliRefusalError, toCliRefusal, type CliRefusal } from './refusal.ts';

export const PCB_REFUSAL_CODES = {
  IMPORT_EMPTY_SOURCE: 'PCB_IMPORT_EMPTY_SOURCE',
  IMPORT_INVALID_FORMAT: 'PCB_IMPORT_INVALID_FORMAT',
  FIT_INVALID_SPEC: 'PCB_FIT_INVALID_SPEC',
  FIT_NO_PCB_DATA: 'PCB_FIT_NO_PCB_DATA',
  REVISION_DIFF_FAILED: 'PCB_REVISION_DIFF_FAILED',
  TOOL_UNKNOWN: 'PCB_TOOL_UNKNOWN',
  CLI_UNKNOWN_SUBCOMMAND: 'PCB_CLI_UNKNOWN_SUBCOMMAND',
  CLI_MISSING_ARG: 'PCB_CLI_MISSING_ARG',
} as const;

export type PcbRefusalCode = (typeof PCB_REFUSAL_CODES)[keyof typeof PCB_REFUSAL_CODES];

export const PCB_LIFECYCLE_TOOL_NAMES = [
  'pcb_import',
  'pcb_fit_check',
  'pcb_revision_diff',
] as const;

export type PcbLifecycleToolName = (typeof PCB_LIFECYCLE_TOOL_NAMES)[number];

export interface PcbMcpToolDescriptor {
  readonly name: PcbLifecycleToolName;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}

export const PCB_LIFECYCLE_TOOLS: readonly PcbMcpToolDescriptor[] = [
  {
    name: 'pcb_import',
    description: 'Import a KiCad .kicad_pcb file text or disk path into a StudioDoc PCB state with standardized refusal codes.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        source: { type: 'string', description: 'Raw .kicad_pcb file content (provide `source` or `path`).' },
        path: { type: 'string', description: 'Path to a .kicad_pcb file on disk (provide `source` or `path`).' },
        name: { type: 'string', description: 'Optional display name for the imported PCB document.' },
        out: { type: 'string', description: 'Optional output .bcad / .json path to write the imported StudioDoc.' },
      },
    },
  },
  {
    name: 'pcb_fit_check',
    description: 'Check PCB-to-enclosure fit and separate numeric pass/fail checks from untested items.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        doc: { type: 'object', description: 'StudioDoc containing PCB data and enclosure geometry (or pass `docPath`).' },
        docPath: { type: 'string', description: 'Optional path to a .bcad / .json StudioDoc file on disk.' },
        fitSpec: { type: 'object', description: 'PcbEnclosureFitSpec JSON specification (or pass `fitSpecPath`).' },
        fitSpecPath: { type: 'string', description: 'Optional path to a PcbEnclosureFitSpec JSON file on disk.' },
        manifest: { type: 'object', description: 'Optional PcbStepManifest JSON object for populated component verification.' },
        manifestPath: { type: 'string', description: 'Optional path to a PcbStepManifest JSON file on disk.' },
        rootBodies: { type: 'array', description: 'Optional evaluated root BodyResult list.' },
        evaluateBodies: { type: 'boolean', description: 'When true, evaluate root and instance B-Rep bodies from `doc` before checking fit.' },
        out: { type: 'string', description: 'Optional output JSON path to write the fit report.' },
      },
    },
  },
  {
    name: 'pcb_revision_diff',
    description: 'Compare two PCB StudioDoc revisions and report board, hole, and component deltas.',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        currentDoc: { type: 'object', description: 'Baseline StudioDoc (or pass `currentPath`).' },
        currentPath: { type: 'string', description: 'Optional path to baseline .bcad / .json StudioDoc.' },
        candidateDoc: { type: 'object', description: 'Candidate StudioDoc revision (or pass `candidatePath`).' },
        candidatePath: { type: 'string', description: 'Optional path to candidate .bcad / .json StudioDoc.' },
        currentRevision: { type: 'string', description: 'Optional baseline revision label.' },
        candidateRevision: { type: 'string', description: 'Optional candidate revision label.' },
        toleranceMM: { type: 'number', description: 'Optional geometric comparison tolerance in mm.' },
        out: { type: 'string', description: 'Optional output JSON path to write the diff report.' },
      },
    },
  },
];

export interface PcbImportInput {
  readonly source: string;
  readonly options?: KicadPcbDocumentOptions;
}

export interface PcbImportResult {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly summary: {
    readonly boardName: string;
    readonly nodeCount: number;
    readonly instanceCount: number;
    readonly hasPcbState: boolean;
  };
}

export interface PcbFitCheckInput {
  readonly doc: StudioDoc;
  readonly fitSpec: PcbEnclosureFitSpec | string | unknown;
  readonly manifest?: PcbStepManifest | string | unknown;
  readonly evaluateBodies?: boolean;
  readonly rootBodies?: readonly BodyResult[];
  readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
}

export interface PcbFitCheckResult {
  readonly ok: true;
  readonly status: PcbFitCheckStatus;
  readonly report: PcbEnclosureFitReport;
  readonly counts: {
    readonly pass: number;
    readonly fail: number;
    readonly untested: number;
  };
  readonly untested: {
    readonly reasons: readonly string[];
    readonly missingManifestComponents: readonly string[];
    readonly neverReportedAsPass: true;
  };
}

export interface PcbRevisionDiffInput extends ComparePcbRevisionsInput {}

export interface PcbRevisionDiffResult {
  readonly ok: true;
  readonly report: PcbRevisionDiffReport;
  readonly summary: {
    readonly holeChanges: number;
    readonly componentChanges: number;
    readonly ambiguityCount: number;
  };
}

export interface PcbRefusalResult {
  readonly ok: false;
  readonly refusal: CliRefusal;
}

export type PcbLifecycleOutcome<T> = T | PcbRefusalResult;

function makeRefusal(code: PcbRefusalCode, message: string, details?: Record<string, unknown>): PcbRefusalResult {
  return {
    ok: false,
    refusal: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };
}

/** Import `.kicad_pcb` text into a `StudioDoc` with standardized refusal handling. */
export function runPcbImport(input: PcbImportInput): PcbLifecycleOutcome<PcbImportResult> {
  if (typeof input?.source !== 'string' || input.source.trim().length === 0) {
    return makeRefusal(
      PCB_REFUSAL_CODES.IMPORT_EMPTY_SOURCE,
      'KiCad PCB source text is empty or missing.',
    );
  }
  try {
    const built = importKicadPcbDocument(input.source, input.options ?? {});
    const doc = built.doc;
    return {
      ok: true,
      doc,
      summary: {
        boardName: input.options?.fileName ?? 'PCB',
        nodeCount: doc.nodes.length,
        instanceCount: doc.instances?.length ?? 0,
        hasPcbState: Boolean((doc as { pcb?: unknown }).pcb || doc.pcbFitBinding || doc.nodes.length > 0),
      },
    };
  } catch (error) {
    const refusal = toCliRefusal(error, PCB_REFUSAL_CODES.IMPORT_INVALID_FORMAT);
    return makeRefusal(
      PCB_REFUSAL_CODES.IMPORT_INVALID_FORMAT,
      refusal.message,
    );
  }
}

/**
 * Execute PCB-to-enclosure fit verification and strictly separate untested items
 * from pass/fail counts so untested items are never reported as `pass`.
 */
export function runPcbFitCheck(input: PcbFitCheckInput): PcbLifecycleOutcome<PcbFitCheckResult> {
  if (!input?.doc || typeof input.doc !== 'object') {
    return makeRefusal(
      PCB_REFUSAL_CODES.FIT_NO_PCB_DATA,
      'A valid StudioDoc object is required for pcb_fit_check.',
    );
  }

  let parsedSpec: PcbEnclosureFitSpec;
  try {
    parsedSpec = parsePcbEnclosureFitSpec(input.fitSpec);
  } catch (error) {
    const refusal = toCliRefusal(error, PCB_REFUSAL_CODES.FIT_INVALID_SPEC);
    return makeRefusal(PCB_REFUSAL_CODES.FIT_INVALID_SPEC, refusal.message);
  }

  let parsedManifest: PcbStepManifest | undefined;
  if (input.manifest !== undefined && input.manifest !== null) {
    try {
      parsedManifest = parsePcbStepManifest(input.manifest);
    } catch (error) {
      const refusal = toCliRefusal(error, PCB_REFUSAL_CODES.FIT_INVALID_SPEC);
      return makeRefusal(PCB_REFUSAL_CODES.FIT_INVALID_SPEC, refusal.message);
    }
  }

  try {
    const evaluated = input.evaluateBodies && !input.rootBodies && !input.instanceBodies
      ? evaluateStepAssemblyBodies(input.doc)
      : {
          rootBodies: input.rootBodies ?? [],
          instanceBodies: input.instanceBodies ?? new Map(),
        };
    const report = checkPcbEnclosureFit(
      input.doc,
      evaluated,
      parsedSpec,
      parsedManifest,
    );

    const passCount = report.summary.holesPass + report.summary.portsPass + report.summary.plugsPass;
    const failCount = report.summary.holesFail + report.summary.portsFail + report.summary.plugsFail + report.summary.clashes;
    const untestedCount =
      report.summary.holesUntested +
      report.summary.portsUntested +
      report.summary.plugsUntested +
      report.summary.untestedPairs;

    // Never collapse untested items into pass.
    let status: PcbFitCheckStatus = report.fitStatus;
    if (status === 'pass' && (untestedCount > 0 || report.untestedReasons.length > 0)) {
      status = 'untested';
    }

    return {
      ok: true,
      status,
      report,
      counts: {
        pass: passCount,
        fail: failCount,
        untested: untestedCount,
      },
      untested: {
        reasons: [...report.untestedReasons],
        missingManifestComponents: [...report.missingManifestComponents],
        neverReportedAsPass: true,
      },
    };
  } catch (error) {
    const refusal = toCliRefusal(error, PCB_REFUSAL_CODES.FIT_INVALID_SPEC);
    return makeRefusal(PCB_REFUSAL_CODES.FIT_INVALID_SPEC, refusal.message);
  }
}

/** Compare two PCB `StudioDoc` revisions and return structured deltas. */
export function runPcbRevisionDiff(input: PcbRevisionDiffInput): PcbLifecycleOutcome<PcbRevisionDiffResult> {
  if (!input?.currentDoc || !input?.candidateDoc) {
    return makeRefusal(
      PCB_REFUSAL_CODES.REVISION_DIFF_FAILED,
      'Both currentDoc and candidateDoc are required for pcb_revision_diff.',
    );
  }
  try {
    const report = comparePcbRevisions(input);
    return {
      ok: true,
      report,
      summary: {
        holeChanges: report.holes.length,
        componentChanges: report.components.length,
        ambiguityCount: report.ambiguities.length,
      },
    };
  } catch (error) {
    const refusal = toCliRefusal(error, PCB_REFUSAL_CODES.REVISION_DIFF_FAILED);
    return makeRefusal(PCB_REFUSAL_CODES.REVISION_DIFF_FAILED, refusal.message);
  }
}

/** Dispatch MCP tool invocations for the PCB lifecycle tool family. */
export function handlePcbLifecycleTool(
  name: string,
  args: Record<string, unknown>,
): PcbLifecycleOutcome<PcbImportResult | PcbFitCheckResult | PcbRevisionDiffResult> {
  switch (name) {
    case 'pcb_import':
      return runPcbImport({
        source: String(args.source ?? ''),
        options: typeof args.name === 'string' ? { fileName: args.name } : undefined,
      });
    case 'pcb_fit_check':
      return runPcbFitCheck({
        doc: args.doc as StudioDoc,
        fitSpec: args.fitSpec,
        rootBodies: Array.isArray(args.rootBodies) ? (args.rootBodies as BodyResult[]) : undefined,
      });
    case 'pcb_revision_diff':
      return runPcbRevisionDiff({
        currentDoc: args.currentDoc as StudioDoc,
        candidateDoc: args.candidateDoc as StudioDoc,
        currentRevision: typeof args.currentRevision === 'string' ? args.currentRevision : undefined,
        candidateRevision: typeof args.candidateRevision === 'string' ? args.candidateRevision : undefined,
        toleranceMM: typeof args.toleranceMM === 'number' ? args.toleranceMM : undefined,
      });
    default:
      return makeRefusal(
        PCB_REFUSAL_CODES.TOOL_UNKNOWN,
        `Unknown PCB lifecycle tool: ${name}`,
      );
  }
}

export interface PcbCliDeps {
  readonly readTextFile: (filePath: string) => string;
}

/** Execute CLI-equivalent commands: `pcb import`, `pcb fit-check`, `pcb diff`. */
export function executePcbCliCommand(
  argv: readonly string[],
  deps: PcbCliDeps,
): PcbLifecycleOutcome<PcbImportResult | PcbFitCheckResult | PcbRevisionDiffResult> {
  const [subcommand, ...rest] = argv;
  if (!subcommand) {
    return makeRefusal(
      PCB_REFUSAL_CODES.CLI_UNKNOWN_SUBCOMMAND,
      'Missing PCB subcommand. Expected one of: import, fit-check, diff.',
    );
  }
  try {
    switch (subcommand) {
      case 'import': {
        const filePath = rest[0];
        if (!filePath) {
          throw new CliRefusalError({ code: PCB_REFUSAL_CODES.CLI_MISSING_ARG, message: 'pcb import requires a .kicad_pcb file path.' });
        }
        const source = deps.readTextFile(filePath);
        return runPcbImport({ source, options: { fileName: filePath } });
      }
      case 'fit-check': {
        const [docPath, specPath] = rest;
        if (!docPath || !specPath) {
          throw new CliRefusalError({
            code: PCB_REFUSAL_CODES.CLI_MISSING_ARG,
            message: 'pcb fit-check requires <doc.json> <fit-spec.json> paths.',
          });
        }
        const doc = JSON.parse(deps.readTextFile(docPath)) as StudioDoc;
        const fitSpec = JSON.parse(deps.readTextFile(specPath));
        return runPcbFitCheck({ doc, fitSpec });
      }
      case 'diff': {
        const [currentPath, candidatePath] = rest;
        if (!currentPath || !candidatePath) {
          throw new CliRefusalError({
            code: PCB_REFUSAL_CODES.CLI_MISSING_ARG,
            message: 'pcb diff requires <current.json> <candidate.json> paths.',
          });
        }
        const currentDoc = JSON.parse(deps.readTextFile(currentPath)) as StudioDoc;
        const candidateDoc = JSON.parse(deps.readTextFile(candidatePath)) as StudioDoc;
        return runPcbRevisionDiff({ currentDoc, candidateDoc });
      }
      default:
        return makeRefusal(
          PCB_REFUSAL_CODES.CLI_UNKNOWN_SUBCOMMAND,
          `Unknown PCB subcommand: ${subcommand}. Expected one of: import, fit-check, diff.`,
        );
    }
  } catch (error) {
    if (error instanceof CliRefusalError) {
      return { ok: false, refusal: error.refusal };
    }
    const refusal = toCliRefusal(error, PCB_REFUSAL_CODES.CLI_MISSING_ARG);
    return { ok: false, refusal };
  }
}
