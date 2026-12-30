import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { applyDesignForm, listDesignForms } from '@barocss/cad-model/engine/designForms';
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
import { pickViewRay, type ViewPickCustomCamera, type ViewPickPreset } from '@barocss/cad-model/app/viewPick';
import { cadCommandRegistry } from '@barocss/cad-model/commands/commandRegistry';
import {
  COMMAND_SCRIPT_SCHEMA,
  exportDocumentToCommandScript,
  runCommandScript,
  type ExportCommandScriptOptions,
} from '@barocss/cad-model/commands/commandScript';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { exportVariants, parseVariantExportFormats } from '../exportVariants.ts';
import { STRUCTURED_MCP_TOOLS } from '../schemas.ts';
import { listDomainSkills, readDomainSkill, readMasterSkillIndex } from '../skills.ts';
import { CliRefusalError, toCliRefusal, writeAtomicBytes, type CliRefusal } from '../refusal.ts';
import { discoverPluginMcpTools } from '../mcp-plugins.ts';
import { validateToolArguments } from '../mcpHardening.ts';
import { cancelRenderJob, exportRenderJobPng, getRenderJobStatus, startRenderJob } from '../renderJobs.ts';
import {
  type McpSession,
  type McpToolCallResult,
  type McpInnerToolDispatcher,
  BUILTIN_TOOL_NAMES,
  makeChatState,
  commitSessionDoc,
  toolOk,
  toolRefusal,
  isRecord,
  readOptionalVec3,
  applyScopedPartDoc,
  resolvePartScope,
  checkExpectedRevision,
  scopePath,
  resolveTargetDoc,
} from './sessionHelpers.ts';

export async function handleScriptsFormsBatchTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
  dispatchInner: McpInnerToolDispatcher,
): Promise<McpToolCallResult | null> {
  switch (name) {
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

        const res = await dispatchInner(session, stepTool, stepArgs);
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
    default:
      return null;
  }
}
