import { existsSync } from 'node:fs';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import { nodeIndexOf } from '@barocss/cad-model/doc/ids';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { applyInlineParamDefinition, parseInlineParamDefinition } from '@barocss/cad-model/engine/inlineParameter';
import { dispatchTool } from '@barocss/cad-agent/tools';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { buildEvidenceReport, classifyMcpEvidenceEnvelope, type EvidenceCheckInput } from '@barocss/cad';
import { checkDocument } from '../check.ts';
import { evaluateDocDesignRules, type DocDesignRulesOptions } from '../designRules.ts';
import { executeBomSourcingAction, type BomSourcingAction, type BomSourcingRequest } from '../bomSourcing.ts';
import { SourcingApprovalError } from '@barocss/cad-model/api';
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
} from '../export.ts';
import { normalizeMcpFeatures } from '../mcpNormalize.ts';
import { buildCommandsSchemas } from '../schemas.ts';
import { buildDocSnapshot } from '../snapshot.ts';
import { loadBcadDocument, saveBcadDocumentSafe, toCliRefusal } from '../refusal.ts';
import {
  type McpSession,
  type McpToolCallResult,
  statDiskMeta,
  commitSessionDoc,
  finalizeSessionDoc,
  evalForSession,
  makeSessionBaseState,
  toolOk,
  toolRefusal,
  isRecord,
  DIRECT_REVISION_COMMANDS,
  resolvePartScope,
  checkExpectedRevision,
  toOutcomeRefusal,
  scopePath,
  resolveTargetDoc,
} from './sessionHelpers.ts';

export async function handleDocExportTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
  cliPackageVersion: string,
): Promise<McpToolCallResult | null> {
  const evaluate = evalForSession();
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
      sdkVersion: cliPackageVersion,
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
      sdkVersion: cliPackageVersion,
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
    const { bytes, triangles, bodyTriangleCounts } = buildDocumentStlBytes(target.doc, {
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
    const meshValidation = validateBinaryStlMesh(bytes, {
      policy,
      sha256,
      ...(bodyTriangleCounts.length > 1 ? { bodyTriangleCounts } : {}),
    });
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
      ...(typeof args.collisionMode === 'string' ? { collisionMode: args.collisionMode as 'box' | 'convex_hull' | 'multi_convex' | 'exact_mesh' } : {}),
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
    default:
      return null;
  }
}
