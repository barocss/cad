import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  OPERATOR_TICKET_ACTION_KINDS,
  OPERATOR_TICKET_ERROR_CODES,
  OPERATOR_TICKET_LEDGER_SCHEMA,
  OPERATOR_TICKET_STATUSES,
  OperatorTicketError,
  appendOperatorTicketToDoc,
  cancelOperatorTicket,
  collectOperatorTicketResult,
  createOperatorCollectionTemplate,
  createOperatorTicketLedger,
  evaluateOperatorTicketVerdict,
  expireOperatorTicket,
  findOperatorTicket,
  issueOperatorTicket,
  listOperatorTickets,
  markOperatorTicketOverdue,
  parseOperatorCollectionSubmission,
  reconstructOperatorTicketTrace,
  startOperatorTicket,
  upsertOperatorTicketInDoc,
  verifyOperatorTicketIntegrity,
  type CollectOperatorTicketInput,
  type IssueOperatorTicketInput,
  type OperatorAttachment,
  type OperatorCollectionTemplate,
  type OperatorExecutionOutcome,
  type OperatorExpectedInput,
  type OperatorMeasurementPoint,
  type OperatorOperatingParams,
  type OperatorSafetyLimits,
  type OperatorTicket,
  type OperatorTicketActionKind,
  type OperatorTicketActor,
  type OperatorTicketLedger,
  type OperatorTicketStatus,
  type OperatorTicketTraceReconstruction,
  type OperatorTicketVerdictReport,
  type OperatorTicketVerdictReportStatus,
} from '@barocss/cad-model/api';
import { CliRefusalError, toCliRefusal, writeAtomicBytes, type CliRefusal } from './refusal.ts';

export const OPERATOR_TICKET_MCP_TOOL_NAMES = [
  'ticket_issue',
  'ticket_list',
  'ticket_get',
  'ticket_collect',
  'ticket_verdict',
  'ticket_transition',
] as const;

export type OperatorTicketMcpToolName = (typeof OPERATOR_TICKET_MCP_TOOL_NAMES)[number];

export const OPERATOR_TICKET_REFUSAL_CODES = {
  ...OPERATOR_TICKET_ERROR_CODES,
  CLI_UNKNOWN_SUBCOMMAND: 'TICKET_CLI_UNKNOWN_SUBCOMMAND',
  CLI_MISSING_ARG: 'TICKET_CLI_MISSING_ARG',
  STORE_INVALID: 'TICKET_STORE_INVALID',
  INPUT_FILE_NOT_FOUND: 'TICKET_INPUT_FILE_NOT_FOUND',
  INPUT_FILE_INVALID: 'TICKET_INPUT_FILE_INVALID',
} as const;

export type OperatorTicketRefusalCode =
  (typeof OPERATOR_TICKET_REFUSAL_CODES)[keyof typeof OPERATOR_TICKET_REFUSAL_CODES];

export function toOperatorTicketRefusal(error: unknown, fallbackCode = 'TICKET_OPERATION_FAILED'): CliRefusal {
  if (error instanceof OperatorTicketError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details || error.safetyReport
        ? {
            details: {
              ...(error.details ?? {}),
              ...(error.safetyReport ? { safetyReport: error.safetyReport } : {}),
            },
          }
        : {}),
    };
  }
  return toCliRefusal(error, fallbackCode);
}

/** Read a standalone ticket ledger JSON file (`barocss.operator-ticket-ledger/v1` or raw array). */
export function loadOperatorTicketStore(storePath: string): OperatorTicket[] {
  const abs = resolve(storePath);
  if (!existsSync(abs)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new CliRefusalError({
      code: OPERATOR_TICKET_REFUSAL_CODES.STORE_INVALID,
      message: `Failed to parse operator ticket store JSON at ${abs}: ${err instanceof Error ? err.message : String(err)}`,
      details: { path: abs },
    });
  }
  if (Array.isArray(parsed)) {
    return parsed as OperatorTicket[];
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as OperatorTicketLedger).tickets)
  ) {
    return [...(parsed as OperatorTicketLedger).tickets];
  }
  throw new CliRefusalError({
    code: OPERATOR_TICKET_REFUSAL_CODES.STORE_INVALID,
    message: `Operator ticket store at ${abs} must be a "${OPERATOR_TICKET_LEDGER_SCHEMA}" object or ticket array.`,
    details: { path: abs },
  });
}

/** Atomically write a standalone ticket ledger JSON file. */
export function saveOperatorTicketStore(
  storePath: string,
  tickets: readonly OperatorTicket[],
  updatedAt = new Date().toISOString(),
): string {
  const abs = resolve(storePath);
  const ledger = createOperatorTicketLedger(tickets, updatedAt);
  writeAtomicBytes(abs, Buffer.from(JSON.stringify(ledger, null, 2) + '\n', 'utf8'));
  return abs;
}

/** Read and validate a human operator's JSON collection submission file from disk. */
export function readOperatorCollectionFile(filePath: string) {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    throw new CliRefusalError({
      code: OPERATOR_TICKET_REFUSAL_CODES.INPUT_FILE_NOT_FOUND,
      message: `Operator collection input file not found: ${abs}`,
      details: { path: abs },
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new CliRefusalError({
      code: OPERATOR_TICKET_REFUSAL_CODES.INPUT_FILE_INVALID,
      message: `Failed to parse operator collection JSON at ${abs}: ${err instanceof Error ? err.message : String(err)}`,
      details: { path: abs },
    });
  }
  return parseOperatorCollectionSubmission(parsed);
}

/** Write a human-friendly JSON collection template for a ticket to disk. */
export function writeOperatorCollectionTemplate(filePath: string, ticket: OperatorTicket): {
  readonly path: string;
  readonly template: OperatorCollectionTemplate;
} {
  const abs = resolve(filePath);
  const template = createOperatorCollectionTemplate(ticket);
  writeAtomicBytes(abs, Buffer.from(JSON.stringify(template, null, 2) + '\n', 'utf8'));
  return { path: abs, template };
}

export interface IssueTicketOperationOptions {
  readonly doc?: StudioDoc;
  readonly existingTickets?: readonly OperatorTicket[];
  readonly input: IssueOperatorTicketInput;
}

export interface IssueTicketOperationResult {
  readonly ok: true;
  readonly ticket: OperatorTicket;
  readonly nextDoc?: StudioDoc;
  readonly nextTickets: readonly OperatorTicket[];
  readonly template: OperatorCollectionTemplate;
}

export function runIssueOperatorTicket(options: IssueTicketOperationOptions): IssueTicketOperationResult {
  const ticket = issueOperatorTicket({
    ...options.input,
    ...(options.doc && !options.input.doc ? { doc: options.doc } : {}),
  });
  const baseList = options.existingTickets ?? options.doc?.operatorTickets ?? [];
  if (baseList.some(t => t.id === ticket.id)) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.DUPLICATE_TICKET_ID,
      `Operator ticket "${ticket.id}" already exists.`,
      { details: { ticketId: ticket.id } },
    );
  }
  const nextDoc = options.doc ? appendOperatorTicketToDoc(options.doc, ticket) : undefined;
  const nextTickets = [...baseList, ticket];
  return {
    ok: true,
    ticket,
    ...(nextDoc ? { nextDoc } : {}),
    nextTickets,
    template: createOperatorCollectionTemplate(ticket),
  };
}

export interface ListTicketsOperationOptions {
  readonly tickets: readonly OperatorTicket[];
  readonly currentDoc?: StudioDoc;
  readonly currentDesignRevision?: string;
  readonly status?: OperatorTicketStatus;
  readonly effectiveStatus?: OperatorTicketStatus;
  readonly action?: OperatorTicketActionKind;
  readonly partId?: string;
  readonly instanceId?: string;
  readonly designRevision?: string;
  readonly verdictStatus?: OperatorTicketVerdictReportStatus;
  readonly overdueOnly?: boolean;
  readonly staleOnly?: boolean;
  readonly now?: string;
}

export interface ListTicketsOperationResult {
  readonly ok: true;
  readonly total: number;
  readonly tickets: readonly {
    readonly ticket: OperatorTicket;
    readonly verdictReport: OperatorTicketVerdictReport;
  }[];
  readonly counts: {
    readonly issued: number;
    readonly in_progress: number;
    readonly collected: number;
    readonly overdue: number;
    readonly expired: number;
    readonly cancelled: number;
    readonly stale: number;
  };
}

export function runListOperatorTickets(options: ListTicketsOperationOptions): ListTicketsOperationResult {
  const filtered = listOperatorTickets(options.tickets, {
    ...(options.status ? { status: options.status } : {}),
    ...(options.effectiveStatus ? { effectiveStatus: options.effectiveStatus } : {}),
    ...(options.action ? { action: options.action } : {}),
    ...(options.partId ? { partId: options.partId } : {}),
    ...(options.instanceId ? { instanceId: options.instanceId } : {}),
    ...(options.designRevision ? { designRevision: options.designRevision } : {}),
    ...(options.verdictStatus ? { verdictStatus: options.verdictStatus } : {}),
    ...(options.overdueOnly ? { overdueOnly: true } : {}),
    ...(options.staleOnly ? { staleOnly: true } : {}),
    ...(options.currentDoc ? { currentDoc: options.currentDoc } : {}),
    ...(options.currentDesignRevision ? { currentDesignRevision: options.currentDesignRevision } : {}),
    ...(options.now ? { now: options.now } : {}),
  });

  const counts = {
    issued: 0,
    in_progress: 0,
    collected: 0,
    overdue: 0,
    expired: 0,
    cancelled: 0,
    stale: 0,
  };

  const rows = filtered.map(ticket => {
    const verdictReport = evaluateOperatorTicketVerdict(ticket, {
      ...(options.currentDoc ? { currentDoc: options.currentDoc } : {}),
      ...(options.currentDesignRevision ? { currentDesignRevision: options.currentDesignRevision } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
    counts[verdictReport.effectiveStatus] += 1;
    if (verdictReport.staleAgainstCurrentRevision) counts.stale += 1;
    return { ticket, verdictReport };
  });

  return {
    ok: true,
    total: rows.length,
    tickets: rows,
    counts,
  };
}

export interface GetTicketOperationResult {
  readonly ok: true;
  readonly ticket: OperatorTicket;
  readonly verdictReport: OperatorTicketVerdictReport;
  readonly trace: OperatorTicketTraceReconstruction;
  readonly template?: OperatorCollectionTemplate;
}

export function runGetOperatorTicket(options: {
  readonly tickets: readonly OperatorTicket[];
  readonly ticketId: string;
  readonly currentDoc?: StudioDoc;
  readonly currentDesignRevision?: string;
  readonly now?: string;
  readonly includeTemplate?: boolean;
}): GetTicketOperationResult {
  const ticket = findOperatorTicket(options.tickets, options.ticketId);
  if (!ticket) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.TICKET_NOT_FOUND,
      `Operator ticket "${options.ticketId}" not found.`,
      { details: { ticketId: options.ticketId } },
    );
  }
  const evalOpts = {
    ...(options.currentDoc ? { currentDoc: options.currentDoc } : {}),
    ...(options.currentDesignRevision ? { currentDesignRevision: options.currentDesignRevision } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
  return {
    ok: true,
    ticket,
    verdictReport: evaluateOperatorTicketVerdict(ticket, evalOpts),
    trace: reconstructOperatorTicketTrace(ticket, evalOpts),
    ...(options.includeTemplate ? { template: createOperatorCollectionTemplate(ticket) } : {}),
  };
}

export interface CollectTicketOperationResult {
  readonly ok: true;
  readonly ticket: OperatorTicket;
  readonly verdictReport: OperatorTicketVerdictReport;
  readonly trace: OperatorTicketTraceReconstruction;
  readonly nextDoc?: StudioDoc;
  readonly nextTickets: readonly OperatorTicket[];
}

export function runCollectOperatorTicket(options: {
  readonly doc?: StudioDoc;
  readonly tickets: readonly OperatorTicket[];
  readonly ticketId: string;
  readonly input: CollectOperatorTicketInput;
  readonly now?: string;
}): CollectTicketOperationResult {
  const existing = findOperatorTicket(options.tickets, options.ticketId);
  if (!existing) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.TICKET_NOT_FOUND,
      `Operator ticket "${options.ticketId}" not found.`,
      { details: { ticketId: options.ticketId } },
    );
  }
  const updated = collectOperatorTicketResult(existing, options.input);
  const nextTickets = options.tickets.map(t => (t.id === updated.id ? updated : t));
  const nextDoc = options.doc ? upsertOperatorTicketInDoc(options.doc, updated) : undefined;
  const evalOpts = {
    ...(nextDoc ? { currentDoc: nextDoc } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
  return {
    ok: true,
    ticket: updated,
    verdictReport: evaluateOperatorTicketVerdict(updated, evalOpts),
    trace: reconstructOperatorTicketTrace(updated, evalOpts),
    ...(nextDoc ? { nextDoc } : {}),
    nextTickets,
  };
}

export type OperatorTicketTransitionKind = 'start' | 'overdue' | 'expire' | 'cancel';

export function runTransitionOperatorTicket(options: {
  readonly doc?: StudioDoc;
  readonly tickets: readonly OperatorTicket[];
  readonly ticketId: string;
  readonly transition: OperatorTicketTransitionKind;
  readonly actor?: OperatorTicketActor;
  readonly reason?: string;
  readonly note?: string;
  readonly at?: string;
}): CollectTicketOperationResult {
  const existing = findOperatorTicket(options.tickets, options.ticketId);
  if (!existing) {
    throw new OperatorTicketError(
      OPERATOR_TICKET_ERROR_CODES.TICKET_NOT_FOUND,
      `Operator ticket "${options.ticketId}" not found.`,
      { details: { ticketId: options.ticketId } },
    );
  }
  let updated: OperatorTicket;
  switch (options.transition) {
    case 'start':
      updated = startOperatorTicket(existing, {
        ...(options.actor ? { startedBy: options.actor } : {}),
        ...(options.at ? { startedAt: options.at } : {}),
        ...(options.note ? { note: options.note } : {}),
      });
      break;
    case 'overdue':
      updated = markOperatorTicketOverdue(existing, {
        ...(options.actor ? { actor: options.actor } : {}),
        ...(options.at ? { at: options.at } : {}),
        ...(options.reason ? { reason: options.reason } : {}),
      });
      break;
    case 'expire':
      updated = expireOperatorTicket(existing, {
        ...(options.actor ? { actor: options.actor } : {}),
        ...(options.at ? { at: options.at } : {}),
        ...(options.reason ? { reason: options.reason } : {}),
      });
      break;
    case 'cancel':
      updated = cancelOperatorTicket(existing, {
        by: options.actor ?? { kind: 'agent', id: 'cad-agent' },
        reason: options.reason ?? 'Cancelled by operator/agent',
        ...(options.at ? { at: options.at } : {}),
      });
      break;
    default:
      throw new OperatorTicketError(
        OPERATOR_TICKET_ERROR_CODES.INVALID_TRANSITION,
        `Unsupported ticket transition "${String(options.transition)}".`,
      );
  }
  const nextTickets = options.tickets.map(t => (t.id === updated.id ? updated : t));
  const nextDoc = options.doc ? upsertOperatorTicketInDoc(options.doc, updated) : undefined;
  const evalOpts = {
    ...(nextDoc ? { currentDoc: nextDoc } : {}),
    ...(options.at ? { now: options.at } : {}),
  };
  return {
    ok: true,
    ticket: updated,
    verdictReport: evaluateOperatorTicketVerdict(updated, evalOpts),
    trace: reconstructOperatorTicketTrace(updated, evalOpts),
    ...(nextDoc ? { nextDoc } : {}),
    nextTickets,
  };
}

export {
  OPERATOR_TICKET_ACTION_KINDS,
  OPERATOR_TICKET_STATUSES,
  verifyOperatorTicketIntegrity,
  type OperatorAttachment,
  type OperatorExecutionOutcome,
  type OperatorExpectedInput,
  type OperatorMeasurementPoint,
  type OperatorOperatingParams,
  type OperatorSafetyLimits,
  type OperatorTicket,
  type OperatorTicketActionKind,
  type OperatorTicketActor,
  type OperatorTicketStatus,
  type OperatorTicketTraceReconstruction,
  type OperatorTicketVerdictReport,
};
