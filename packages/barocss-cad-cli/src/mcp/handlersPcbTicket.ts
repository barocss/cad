import { existsSync, readFileSync } from 'node:fs';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { loadBcadDocument, saveBcadDocumentSafe, toCliRefusal, writeAtomicBytes } from '../refusal.ts';
import { PCB_REFUSAL_CODES, handlePcbLifecycleTool, runPcbFitCheck } from '../pcbLifecycle.ts';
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
} from '../operatorTicketLifecycle.ts';
import {
  type McpSession,
  type McpToolCallResult,
  toolOk,
  toolRefusal,
  isRecord,
  scopePath,
} from './sessionHelpers.ts';

export async function handlePcbTicketTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult | null> {
  switch (name) {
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
    default:
      return null;
  }
}
